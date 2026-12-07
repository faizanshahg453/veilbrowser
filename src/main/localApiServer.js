const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { alignFingerprintToGeo, generateFingerprint, OS_PRESETS, PLATFORMS, TIMEZONES } = require('./fingerprintGenerator');
const { checkProxy, rotateProxyIp } = require('./proxyBridge');
const { installRecommendedChromium } = require('./browserManager');
const { exportCookiesViaCdp, injectCookiesViaCdp, parseCookiesInput } = require('./cookieManager');
const { parseAccountBatch } = require('./accountParser');
const { WarmupRunner } = require('./warmupRunner');
const { AutoLoginRunner } = require('./autoLoginRunner');
const { AutoPublisherRunner } = require('./autoPublisher');
const { AutoDmRunner } = require('./autoDmRunner');
const { TeamManager } = require('./teamManager');
const { JobQueue } = require('./jobQueue');
const {
  validateSafeId,
  assertPublicHttpUrl,
  validateLocalFile,
  timingSafeTokenEqual,
  sanitizePlainObject
} = require('./securityUtils');

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

function decodeSafeParam(raw, label = 'ID') {
  let decoded;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw httpError(400, `Malformed ${label}`);
  }
  try {
    return validateSafeId(decoded, label);
  } catch (err) {
    throw httpError(400, err.message);
  }
}

function redactAccountSummary(account) {
  if (!account) return null;
  return {
    email: account.email || '',
    username: account.username || '',
    hasPassword: Boolean(account.hasPassword || account.password),
    hasTotp: Boolean(account.hasTotp || account.totpSecret),
    password: (account.hasPassword || account.password) ? '********' : '',
    totpSecret: (account.hasTotp || account.totpSecret) ? '********' : '',
    updatedAt: account.updatedAt || null
  };
}

function redactProfileDetail(profile) {
  if (!profile) return null;
  const copy = { ...profile };
  delete copy.accountVault;
  delete copy.pendingCookies;
  return copy;
}

class LocalApiServer {
  constructor(store, launcher, onStoreChange = null, runners = {}) {
    this.store = store;
    this.launcher = launcher;
    this.onStoreChange = typeof onStoreChange === 'function' ? onStoreChange : null;
    this.runners = runners || {};
    this.server = null;
    this.port = store.settings.localApiPort || 45777;
  }

  _getRunner(key) {
    if (this.runners[key]) return this.runners[key];
    if (key === 'warmupRunner') this.runners.warmupRunner = new WarmupRunner(this.store, this.launcher);
    else if (key === 'autoLoginRunner') this.runners.autoLoginRunner = new AutoLoginRunner(this.store, this.launcher);
    else if (key === 'autoPublisher') this.runners.autoPublisher = new AutoPublisherRunner(this.store, this.launcher);
    else if (key === 'autoDmRunner') {
      const dataDir = this.store?.baseDir || path.resolve(__dirname, '..', '..', 'data');
      this.runners.autoDmRunner = new AutoDmRunner(dataDir, this.store, this.launcher);
    } else if (key === 'teamManager') {
      const dataDir = this.store?.baseDir || path.resolve(__dirname, '..', '..', 'data');
      this.runners.teamManager = new TeamManager(dataDir, this.store, this.runners.cloudSync || null);
    } else if (key === 'jobQueue') {
      const dataDir = this.store?.baseDir || path.resolve(__dirname, '..', '..', 'data');
      this.runners.jobQueue = new JobQueue(dataDir, {
        warmupRunner: this._getRunner('warmupRunner'),
        autoLoginRunner: this._getRunner('autoLoginRunner'),
        autoPublisher: this._getRunner('autoPublisher'),
        autoDmRunner: this._getRunner('autoDmRunner')
      });
    }
    return this.runners[key];
  }

  _notifyStoreChange(action, profileId = null) {
    if (this.onStoreChange) {
      try { this.onStoreChange({ action, profileId }); } catch (_) {}
    }
  }

  _readJsonBody(req) {
    const ctype = String(req.headers['content-type'] || '').toLowerCase().trim();
    if (ctype && !ctype.includes('application/json') && !ctype.includes('+json')) {
      return Promise.reject(httpError(415, 'Content-Type must be application/json'));
    }
    return new Promise((resolve, reject) => {
      const chunks = [];
      let totalBytes = 0;
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      req.on('data', (chunk) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buf.length;
        if (totalBytes > 2 * 1024 * 1024) {
          fail(httpError(413, 'Request body too large'));
          req.destroy();
          return;
        }
        chunks.push(buf);
      });
      req.on('end', () => {
        if (settled) return;
        settled = true;
        const raw = Buffer.concat(chunks).toString('utf8');
        if (!raw.trim()) return resolve({});
        try {
          resolve(sanitizePlainObject(JSON.parse(raw)));
        } catch {
          reject(httpError(400, 'Invalid JSON body'));
        }
      });
      req.on('error', (err) => fail(httpError(400, err.message)));
    });
  }

  isRunning() {
    return Boolean(this.server);
  }

  getInfo() {
    return {
      running: this.isRunning(),
      port: this.port,
      baseUrl: `http://127.0.0.1:${this.port}`,
      token: this.store?.settings?.localApiToken || ''
    };
  }

  _isAuthorized(req) {
    const expected = this.store?.settings?.localApiToken;
    // Fail closed if API token is missing or cleared
    if (!expected) return false;
    const auth = String(req.headers['authorization'] || '');
    const apiKey = String(req.headers['x-api-key'] || '');
    const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    return timingSafeTokenEqual(apiKey, expected) || timingSafeTokenEqual(bearer, expected);
  }

  _isLocalHost(req) {
    const rawHost = String(req.headers['host'] || '').trim();
    if (!rawHost) return false;
    try {
      const parsed = new URL(`http://${rawHost}`);
      const hostname = parsed.hostname.toLowerCase();
      return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
    } catch {
      return false;
    }
  }

  start(port = this.port) {
    if (this.server) return Promise.resolve(this.getInfo());
    this.port = port === 0 ? 0 : (Number(port) || 45777);

    this.server = http.createServer(async (req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');

      try {
        if (!this._isLocalHost(req)) {
          res.statusCode = 403;
          return res.end(JSON.stringify({ ok: false, error: 'Forbidden host' }));
        }
        if (!this._isAuthorized(req)) {
          res.statusCode = 401;
          return res.end(JSON.stringify({ ok: false, error: 'Unauthorized: provide X-API-Key or Bearer token' }));
        }

        let url;
        try {
          url = new URL(req.url, `http://127.0.0.1:${this.port}`);
        } catch {
          res.statusCode = 400;
          return res.end(JSON.stringify({ ok: false, error: 'Malformed request URL' }));
        }
        const pathname = url.pathname;

        if (req.method === 'GET' && pathname === '/api/health') {
          const running = this.launcher.getAllRunningInfo ? this.launcher.getAllRunningInfo() : [];
          return res.end(JSON.stringify({ ok: true, runningProfiles: this.launcher.getRunningIds(), running }));
        }

        if (req.method === 'GET' && pathname === '/api/running') {
          const running = this.launcher.getAllRunningInfo
            ? this.launcher.getAllRunningInfo()
            : this.launcher.getRunningIds().map(id => ({ profileId: id, cdpPort: null }));
          return res.end(JSON.stringify({ ok: true, items: running }));
        }

        if (req.method === 'GET' && pathname === '/api/profiles') {
          const page = Math.max(1, Number(url.searchParams.get('page')) || 1);
          const pageSize = Math.min(1000, Math.max(1, Number(url.searchParams.get('pageSize')) || 100));
          const search = url.searchParams.get('search') || '';
          const folder = url.searchParams.get('folder') || '';
          const runningIds = new Set(this.launcher.getRunningIds());
          const list = this.store.list({ page, pageSize, search, folder, runningIds });
          const items = list.items.map((p) => {
            const runInfo = this.launcher.getRunningInfo ? this.launcher.getRunningInfo(p.id) : null;
            return { ...p, running: runningIds.has(p.id), cdpPort: runInfo?.cdpPort || null };
          });
          return res.end(JSON.stringify({ ok: true, total: list.total, page: list.page, totalPages: list.totalPages, items }));
        }

        if (req.method === 'POST' && pathname === '/api/profiles') {
          const input = await this._readJsonBody(req);
          if (input.id !== undefined) {
            input.id = decodeSafeParam(String(input.id), 'profileId');
          }
          delete input.browserBuildPath;
          delete input.deletedAt;
          if (input.autoMatchProxy && input.proxy && String(input.proxy).trim()) {
            const geo = await checkProxy(String(input.proxy).trim()).catch(() => null);
            if (geo && geo.ok) {
              const baseFp = input.fingerprint || generateFingerprint(input.osPreset || 'random', { deviceId: input.deviceId });
              input.fingerprint = alignFingerprintToGeo(baseFp, geo);
            }
          }
          const profile = this.store.create(input);
          this._notifyStoreChange('create', profile.id);
          return res.end(JSON.stringify({ ok: true, profile }));
        }

        if (req.method === 'POST' && pathname === '/api/profiles/quick') {
          const profile = this.store.create({});
          this._notifyStoreChange('create', profile.id);
          return res.end(JSON.stringify({ ok: true, profile }));
        }

        if (req.method === 'POST' && pathname === '/api/profiles/bulk-update') {
          const body = await this._readJsonBody(req);
          if (!Array.isArray(body.ids)) {
            res.statusCode = 400;
            return res.end(JSON.stringify({ ok: false, error: 'ids array is required' }));
          }
          const result = this.store.bulkUpdate(body.ids, body.action || body);
          this._notifyStoreChange('bulk_update');
          return res.end(JSON.stringify({ ok: true, ...result }));
        }

        const profileMatch = pathname.match(/^\/api\/profiles\/([^/]+)$/);
        if (profileMatch) {
          const profileId = decodeSafeParam(profileMatch[1], 'profileId');
          if (req.method === 'GET') {
            const profile = this.store.getById(profileId);
            if (!profile) {
              res.statusCode = 404;
              return res.end(JSON.stringify({ ok: false, error: `Profile not found: ${profileId}` }));
            }
            const runInfo = this.launcher.getRunningInfo ? this.launcher.getRunningInfo(profileId) : null;
            return res.end(JSON.stringify({ ok: true, profile: redactProfileDetail(profile), running: Boolean(runInfo), runInfo }));
          }
          if (req.method === 'PATCH') {
            const patch = await this._readJsonBody(req);
            delete patch.id;
            delete patch.browserBuildPath;
            const updated = this.store.update(profileId, patch);
            if (!updated) {
              res.statusCode = 404;
              return res.end(JSON.stringify({ ok: false, error: `Profile not found: ${profileId}` }));
            }
            this._notifyStoreChange('update', profileId);
            return res.end(JSON.stringify({ ok: true, profile: redactProfileDetail(updated) }));
          }
          if (req.method === 'DELETE') {
            await this.launcher.stop(profileId);
            const deleted = this.store.delete(profileId);
            if (!deleted) {
              res.statusCode = 404;
              return res.end(JSON.stringify({ ok: false, error: `Profile not found: ${profileId}` }));
            }
            this._notifyStoreChange('delete', profileId);
            return res.end(JSON.stringify({ ok: true, deleted: true }));
          }
        }

        const startMatch = pathname.match(/^\/api\/profiles\/([^/]+)\/start$/);
        if (req.method === 'POST' && startMatch) {
          const profileId = decodeSafeParam(startMatch[1], 'profileId');
          const opts = await this._readJsonBody(req);
          const result = await this.launcher.launch(profileId, opts);
          return res.end(JSON.stringify(result));
        }

        const stopMatch = pathname.match(/^\/api\/profiles\/([^/]+)\/stop$/);
        if (req.method === 'POST' && stopMatch) {
          const profileId = decodeSafeParam(stopMatch[1], 'profileId');
          const result = await this.launcher.stop(profileId);
          return res.end(JSON.stringify(result));
        }

        const cookiesMatch = pathname.match(/^\/api\/profiles\/([^/]+)\/cookies$/);
        if (cookiesMatch) {
          const profileId = decodeSafeParam(cookiesMatch[1], 'profileId');
          const runInfo = this.launcher.getRunningInfo ? this.launcher.getRunningInfo(profileId) : null;
          if (!runInfo || !runInfo.cdpPort) {
            res.statusCode = 400;
            return res.end(JSON.stringify({ ok: false, error: 'Profile must be running with CDP enabled to access cookies' }));
          }
          if (req.method === 'GET') {
            const cookies = await exportCookiesViaCdp(runInfo.cdpPort);
            return res.end(JSON.stringify({ ok: true, cookies }));
          }
          if (req.method === 'POST') {
            const body = await this._readJsonBody(req);
            const raw = typeof body.cookies === 'string' ? body.cookies : JSON.stringify(body.cookies || []);
            const parsed = parseCookiesInput(raw);
            const count = await injectCookiesViaCdp(runInfo.cdpPort, parsed);
            return res.end(JSON.stringify({ ok: true, injected: count }));
          }
        }

        if (req.method === 'GET' && pathname === '/api/presets') {
          return res.end(JSON.stringify({
            ok: true,
            platforms: PLATFORMS,
            osPresets: Object.entries(OS_PRESETS).map(([key, val]) => ({
              key,
              label: val.label,
              devices: (val.devices || []).map(d => ({
                id: d.id,
                label: d.label,
                cpu: d.cpu,
                cores: d.cores,
                memory: d.memory,
                gpu: d.gpu?.renderer || '',
                resolution: d.resolution
              }))
            })),
            timezones: TIMEZONES.map(t => t.tz)
          }));
        }

        if (req.method === 'GET' && pathname === '/api/proxies') {
          return res.end(JSON.stringify({ ok: true, items: this.store.listProxies() }));
        }
        if (req.method === 'POST' && pathname === '/api/proxies') {
          const body = await this._readJsonBody(req);
          const lines = Array.isArray(body.proxies)
            ? body.proxies
            : String(body.proxies || body.proxy || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
          const added = this.store.addProxies(lines);
          this._notifyStoreChange('proxy_add');
          return res.end(JSON.stringify({ ok: true, added, total: this.store.listProxies().length }));
        }

        if (req.method === 'POST' && pathname === '/api/proxies/check') {
          const body = await this._readJsonBody(req);
          if (!body.proxy) {
            res.statusCode = 400;
            return res.end(JSON.stringify({ ok: false, error: 'Missing proxy field' }));
          }
          const result = await checkProxy(String(body.proxy).trim());
          return res.end(JSON.stringify({ ok: true, result }));
        }
        if (req.method === 'GET' && pathname === '/api/proxies/unused') {
          return res.end(JSON.stringify({ ok: true, proxy: this.store.getUnusedProxy() }));
        }
        if (req.method === 'POST' && pathname === '/api/proxies/rotate') {
          const body = await this._readJsonBody(req);
          let urlStr = body.changeIpUrl || '';
          if (!urlStr && body.id) {
            const found = this.store.listProxies().find(p => p.id === body.id);
            urlStr = found?.changeIpUrl || '';
          }
          const parsedUrl = await assertPublicHttpUrl(urlStr, { allowLoopback: true });
          if (Number(parsedUrl.port) === Number(this.port)) {
            throw httpError(400, 'Cannot target VeilBrowser local API port');
          }
          const result = await rotateProxyIp(urlStr);
          return res.end(JSON.stringify({ ok: true, result }));
        }

        const acctMatch = pathname.match(/^\/api\/profiles\/([^/]+)\/account$/);
        if (acctMatch) {
          const profileId = decodeSafeParam(acctMatch[1], 'profileId');
          if (req.method === 'GET') {
            const account = this.store.getProfileAccount(profileId);
            if (!account) {
              res.statusCode = 404;
              return res.end(JSON.stringify({ ok: false, error: `Profile not found: ${profileId}` }));
            }
            return res.end(JSON.stringify({ ok: true, account: redactAccountSummary(account) }));
          }
          if (req.method === 'POST') {
            const body = await this._readJsonBody(req);
            const account = this.store.setProfileAccount(profileId, body);
            if (!account) {
              res.statusCode = 404;
              return res.end(JSON.stringify({ ok: false, error: `Profile not found: ${profileId}` }));
            }
            this._notifyStoreChange('update', profileId);
            return res.end(JSON.stringify({ ok: true, account: redactAccountSummary(account) }));
          }
        }
        const totpMatch = pathname.match(/^\/api\/profiles\/([^/]+)\/totp$/);
        if (req.method === 'GET' && totpMatch) {
          const profileId = decodeSafeParam(totpMatch[1], 'profileId');
          const totp = this.store.getProfileTotp(profileId);
          if (!totp || !totp.code) {
            res.statusCode = 404;
            return res.end(JSON.stringify({ ok: false, error: `No 2FA secret configured for profile: ${profileId}` }));
          }
          return res.end(JSON.stringify({ ok: true, ...totp }));
        }
        if (req.method === 'POST' && pathname === '/api/browsers/install-recommended') {
          const dataDir = this.store?.baseDir || path.resolve(__dirname, '..', '..', 'data');
          const build = await installRecommendedChromium(dataDir);
          return res.end(JSON.stringify({ ok: true, build }));
        }

        // Folders
        if (req.method === 'GET' && pathname === '/api/folders') {
          return res.end(JSON.stringify({ ok: true, items: this.store.listFolders() }));
        }
        if (req.method === 'POST' && pathname === '/api/folders') {
          const body = await this._readJsonBody(req);
          if (!body.name || !String(body.name).trim()) {
            res.statusCode = 400;
            return res.end(JSON.stringify({ ok: false, error: 'Folder name is required' }));
          }
          const folders = this.store.createFolder(String(body.name).trim());
          this._notifyStoreChange('folder_create');
          return res.end(JSON.stringify({ ok: true, items: folders }));
        }
        const folderMatch = pathname.match(/^\/api\/folders\/([^/]+)$/);
        if (req.method === 'DELETE' && folderMatch) {
          let name;
          try { name = decodeURIComponent(folderMatch[1]); } catch { throw httpError(400, 'Malformed folder name'); }
          const folders = this.store.deleteFolder(name);
          this._notifyStoreChange('folder_delete');
          return res.end(JSON.stringify({ ok: true, items: folders }));
        }

        // Automation Runners
        if (req.method === 'GET' && pathname === '/api/automation/status') {
          return res.end(JSON.stringify({
            ok: true,
            warmup: this._getRunner('warmupRunner').getStatus(),
            autoLogin: this._getRunner('autoLoginRunner').getStatus(),
            autoPublish: this._getRunner('autoPublisher').getStatus(),
            autoDm: this._getRunner('autoDmRunner').getStatus()
          }));
        }

        if (req.method === 'POST' && pathname === '/api/publish') {
          const body = await this._readJsonBody(req);
          const runner = this._getRunner('autoPublisher');
          if (body.background) {
            runner.start(body).catch((err) => console.error('[LocalAPI] publish error:', err.message));
            return res.end(JSON.stringify({ ok: true, background: true, status: runner.getStatus() }));
          }
          const result = await runner.start(body);
          this._notifyStoreChange('autopublish');
          return res.end(JSON.stringify({ ok: true, result }));
        }

        if (req.method === 'POST' && pathname === '/api/autodm') {
          const body = await this._readJsonBody(req);
          const runner = this._getRunner('autoDmRunner');
          if (body.background) {
            runner.start(body).catch((err) => console.error('[LocalAPI] autodm error:', err.message));
            return res.end(JSON.stringify({ ok: true, background: true, status: runner.getStatus() }));
          }
          const result = await runner.start(body);
          return res.end(JSON.stringify({ ok: true, result }));
        }

        if (req.method === 'GET' && pathname === '/api/autodm/history') {
          const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100));
          const items = this._getRunner('autoDmRunner').getHistory(limit);
          return res.end(JSON.stringify({ ok: true, items }));
        }

        if (req.method === 'POST' && pathname === '/api/warmup') {
          const body = await this._readJsonBody(req);
          const runner = this._getRunner('warmupRunner');
          if (body.background) {
            runner.start(body).catch((err) => console.error('[LocalAPI] warmup error:', err.message));
            return res.end(JSON.stringify({ ok: true, background: true, status: runner.getStatus() }));
          }
          const result = await runner.start(body);
          return res.end(JSON.stringify({ ok: true, result }));
        }

        if (req.method === 'POST' && pathname === '/api/autologin') {
          const body = await this._readJsonBody(req);
          const runner = this._getRunner('autoLoginRunner');
          let accounts = body.accounts;
          if (!Array.isArray(accounts) && body.filePath) {
            const { resolved } = await validateLocalFile(body.filePath, {
              allowedExts: ['.txt', '.json'],
              maxBytes: 5 * 1024 * 1024
            });
            const rawText = await fs.promises.readFile(resolved, 'utf8');
            accounts = parseAccountBatch(rawText, body.defaultPlatform || 'auto');
          } else if (!Array.isArray(accounts) && body.rawText) {
            accounts = parseAccountBatch(body.rawText, body.defaultPlatform || 'auto');
          }
          const opts = { ...body, accounts };
          if (body.background) {
            runner.start(opts).catch((err) => console.error('[LocalAPI] autologin error:', err.message));
            return res.end(JSON.stringify({ ok: true, background: true, status: runner.getStatus() }));
          }
          const result = await runner.start(opts);
          this._notifyStoreChange('autologin');
          return res.end(JSON.stringify({ ok: true, result }));
        }

        // System Scale Diagnostics & Cache Retention
        if (req.method === 'GET' && pathname === '/api/system/stats') {
          const resources = this.launcher.getResourceStats
            ? this.launcher.getResourceStats()
            : {
                freeMemMb: Math.round(os.freemem() / (1024 * 1024)),
                totalMemMb: Math.round(os.totalmem() / (1024 * 1024)),
                cpus: os.cpus()?.length || 2,
                runningCount: this.launcher.getRunningIds ? this.launcher.getRunningIds().length : 0
              };
          const storage = this.store.getStorageStats ? this.store.getStorageStats() : null;
          return res.end(JSON.stringify({ ok: true, resources, storage }));
        }
        if (req.method === 'POST' && pathname === '/api/system/prune-cache') {
          const body = await this._readJsonBody(req);
          const runningIds = new Set(this.launcher.getRunningIds());
          const maxAgeDays = Math.max(0, Number.isFinite(Number(body.maxAgeDays)) ? Number(body.maxAgeDays) : 14);
          const result = this.store.pruneInactiveCaches
            ? await this.store.pruneInactiveCaches({ maxAgeDays, runningIds })
            : { cleanedProfiles: 0, freedBytes: 0, freedMb: 0 };
          return res.end(JSON.stringify({ ok: true, ...result }));
        }

        // Team Locks & Audit Log
        if (req.method === 'GET' && pathname === '/api/team/locks') {
          const tm = this._getRunner('teamManager');
          return res.end(JSON.stringify({ ok: true, actor: tm.getActor(), items: tm.listLocks() }));
        }
        if (req.method === 'POST' && pathname === '/api/team/unlock') {
          const body = await this._readJsonBody(req);
          if (!body.profileId) {
            res.statusCode = 400;
            return res.end(JSON.stringify({ ok: false, error: 'profileId is required' }));
          }
          const safeProfileId = decodeSafeParam(String(body.profileId), 'profileId');
          const tm = this._getRunner('teamManager');
          const result = await tm.releaseLock(safeProfileId, { force: true });
          return res.end(JSON.stringify(result));
        }
        if (req.method === 'GET' && pathname === '/api/team/audit') {
          const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100));
          const tm = this._getRunner('teamManager');
          return res.end(JSON.stringify({ ok: true, items: tm.readAudit(limit) }));
        }

        // Persistent Background Job Queue
        if (req.method === 'GET' && pathname === '/api/jobs') {
          const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit')) || 100));
          const jq = this._getRunner('jobQueue');
          return res.end(JSON.stringify({ ok: true, items: jq.listJobs(limit) }));
        }
        if (req.method === 'POST' && pathname === '/api/jobs') {
          const body = await this._readJsonBody(req);
          const jq = this._getRunner('jobQueue');
          const job = jq.enqueue(body);
          this._getRunner('teamManager').recordAudit('job:enqueue', job.id, { type: job.type });
          return res.end(JSON.stringify({ ok: true, job }));
        }
        const jobCancelMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/cancel$/);
        if (req.method === 'POST' && jobCancelMatch) {
          const jobId = decodeSafeParam(jobCancelMatch[1], 'jobId');
          const jq = this._getRunner('jobQueue');
          const job = jq.cancel(jobId);
          if (!job) {
            res.statusCode = 404;
            return res.end(JSON.stringify({ ok: false, error: 'Job not found' }));
          }
          return res.end(JSON.stringify({ ok: true, job }));
        }

        res.statusCode = 404;
        res.end(JSON.stringify({ ok: false, error: 'Not found' }));
      } catch (err) {
        res.statusCode = err?.statusCode || 500;
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });

    return new Promise((resolve, reject) => {
      this.server.on('error', (err) => {
        this.server = null;
        reject(err);
      });
      this.server.listen(this.port, '127.0.0.1', () => {
        this.port = this.server.address().port;
        resolve(this.getInfo());
      });
    });
  }

  stop() {
    if (!this.server) return Promise.resolve(this.getInfo());
    const srv = this.server;
    return new Promise((resolve) => {
      srv.close(() => {
        this.server = null;
        resolve(this.getInfo());
      });
      if (typeof srv.closeAllConnections === 'function') {
        try { srv.closeAllConnections(); } catch (_) {}
      }
    });
  }
}

module.exports = { LocalApiServer };
