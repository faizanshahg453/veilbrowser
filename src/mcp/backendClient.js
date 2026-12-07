const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const { ProfileStore } = require('../main/profileStore');
const { BrowserLauncher } = require('../main/browserLauncher');
const { WarmupRunner } = require('../main/warmupRunner');
const { AutoLoginRunner } = require('../main/autoLoginRunner');
const { AutoPublisherRunner } = require('../main/autoPublisher');
const { AutoDmRunner } = require('../main/autoDmRunner');
const { parseAccountBatch } = require('../main/accountParser');
const { alignFingerprintToGeo, generateFingerprint, OS_PRESETS, PLATFORMS, TIMEZONES } = require('../main/fingerprintGenerator');
const { checkProxy, rotateProxyIp } = require('../main/proxyBridge');
const { installRecommendedChromium } = require('../main/browserManager');
const { parseCookiesInput, injectCookiesViaCdp, exportCookiesViaCdp } = require('../main/cookieManager');
const { TeamManager } = require('../main/teamManager');
const { JobQueue } = require('../main/jobQueue');
const { validateLocalFile } = require('../main/securityUtils');
const cdp = require('./cdpClient');

class BackendClient {
  constructor(options = {}) {
    this.dataDir = options.dataDir || process.env.ADB_DATA_DIR || path.resolve(__dirname, '..', '..', 'data');
    this.apiUrlOverride = options.apiUrl || process.env.ADB_API_URL || '';
    this.apiTokenOverride = options.apiToken || process.env.ADB_API_TOKEN || '';
    this.store = null;
    this.launcher = null;
    this.teamManager = null;
    this.jobQueue = null;
    this._runners = {};
    this._cdpPortCache = new Map();
    this._remoteCache = { value: null, checkedAt: 0 };
    this._remoteCheckPromise = null;
    this._remoteCacheTtlMs = options.remoteCacheTtlMs ?? 2500;
    this._httpAgent = new http.Agent({ keepAlive: true, maxSockets: 16 });
    this._httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 16 });
  }

  _readSettings() {
    const settingsPath = path.join(this.dataDir, 'settings.json');
    if (!fs.existsSync(settingsPath)) return {};
    try {
      return JSON.parse(fs.readFileSync(settingsPath, 'utf8')) || {};
    } catch {
      return {};
    }
  }

  _getRemoteConfig() {
    const settings = this._readSettings();
    const port = settings.localApiPort || 45777;
    const baseUrl = (this.apiUrlOverride || `http://127.0.0.1:${port}`).replace(/\/+$/, '');
    const token = this.apiTokenOverride || settings.localApiToken || '';
    return { baseUrl, token };
  }

  _httpJson(method, reqPath, body = null, timeoutMs = 15000) {
    const { baseUrl, token } = this._getRemoteConfig();
    const target = new URL(reqPath, baseUrl);
    return new Promise((resolve, reject) => {
      const payload = body !== null ? JSON.stringify(body) : null;
      const headers = { 'Content-Type': 'application/json' };
      if (token) headers['X-API-Key'] = token;
      if (payload !== null) headers['Content-Length'] = Buffer.byteLength(payload);

      const isHttps = target.protocol === 'https:';
      const transport = isHttps ? https : http;
      const req = transport.request(
        {
          hostname: target.hostname,
          port: target.port || (isHttps ? 443 : 80),
          path: target.pathname + target.search,
          method,
          headers,
          agent: isHttps ? this._httpsAgent : this._httpAgent
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => { raw += c; });
          res.on('end', () => {
            let parsed;
            try {
              parsed = JSON.parse(raw);
            } catch {
              return reject(new Error(`Invalid JSON from LocalApiServer (${res.statusCode}): ${raw}`));
            }
            if (res.statusCode >= 400 || parsed.ok === false) {
              return reject(new Error(parsed.error || `HTTP ${res.statusCode}`));
            }
            resolve(parsed);
          });
        }
      );
      req.on('error', (err) => {
        this._remoteCache = { value: null, checkedAt: 0 };
        reject(err);
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error('LocalApiServer request timed out')));
      if (payload !== null) req.write(payload);
      req.end();
    });
  }

  async _isRemoteAvailable() {
    // Once standalone ProfileStore is initialized, keep using it to prevent split-brain concurrent writes
    if (this.store) return false;
    const now = Date.now();
    if (this._remoteCache.value !== null && now - this._remoteCache.checkedAt < this._remoteCacheTtlMs) {
      return this._remoteCache.value;
    }
    if (this._remoteCheckPromise) return this._remoteCheckPromise;
    this._remoteCheckPromise = (async () => {
      try {
        await this._httpJson('GET', '/api/health', null, 2000);
        this._remoteCache = { value: true, checkedAt: Date.now() };
        return true;
      } catch {
        this._remoteCache = { value: false, checkedAt: Date.now() };
        return false;
      } finally {
        this._remoteCheckPromise = null;
      }
    })();
    return this._remoteCheckPromise;
  }

  _ensureLocal() {
    if (!this.store) {
      this.store = new ProfileStore(this.dataDir);
      this.teamManager = new TeamManager(this.dataDir, this.store);
      this.launcher = new BrowserLauncher(this.store, this.teamManager);
    }
  }

  _getJobQueue() {
    this._ensureLocal();
    if (!this.jobQueue) {
      this.jobQueue = new JobQueue(this.dataDir, {
        warmupRunner: this._getLocalRunner('warmupRunner'),
        autoLoginRunner: this._getLocalRunner('autoLoginRunner'),
        autoPublisher: this._getLocalRunner('autoPublisher'),
        autoDmRunner: this._getLocalRunner('autoDmRunner')
      });
    }
    return this.jobQueue;
  }

  _getLocalRunner(key) {
    this._ensureLocal();
    if (this._runners[key]) return this._runners[key];
    if (key === 'warmupRunner') this._runners.warmupRunner = new WarmupRunner(this.store, this.launcher);
    else if (key === 'autoLoginRunner') this._runners.autoLoginRunner = new AutoLoginRunner(this.store, this.launcher);
    else if (key === 'autoPublisher') this._runners.autoPublisher = new AutoPublisherRunner(this.store, this.launcher);
    else if (key === 'autoDmRunner') this._runners.autoDmRunner = new AutoDmRunner(this.dataDir, this.store, this.launcher);
    return this._runners[key];
  }

  invalidateCdpPort(profileId) {
    if (profileId) this._cdpPortCache.delete(profileId);
  }

  async listProfiles({ page = 1, pageSize = 50, search = '', folder = '' } = {}) {
    if (await this._isRemoteAvailable()) {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        ...(search ? { search } : {}),
        ...(folder ? { folder } : {})
      });
      return this._httpJson('GET', `/api/profiles?${qs.toString()}`);
    }
    this._ensureLocal();
    const runningIds = new Set(this.launcher.getRunningIds());
    const list = this.store.list({ page, pageSize, search, folder, runningIds });
    const items = list.items.map((p) => {
      const runInfo = this.launcher.getRunningInfo(p.id);
      return { ...p, running: runningIds.has(p.id), cdpPort: runInfo?.cdpPort || null };
    });
    return { ok: true, total: list.total, page: list.page, totalPages: list.totalPages, items };
  }

  async getProfile(profileId) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('GET', `/api/profiles/${encodeURIComponent(profileId)}`);
    }
    this._ensureLocal();
    const profile = this.store.getById(profileId);
    if (!profile) throw new Error(`Profile not found: ${profileId}`);
    const runInfo = this.launcher.getRunningInfo(profileId);
    return { ok: true, profile, running: Boolean(runInfo), runInfo };
  }

  async createProfile(input = {}) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('POST', '/api/profiles', input, 30000);
    }
    this._ensureLocal();
    const data = { ...input };
    if (data.autoMatchProxy && data.proxy && String(data.proxy).trim()) {
      const geo = await checkProxy(String(data.proxy).trim()).catch(() => null);
      if (geo && geo.ok) {
        const baseFp = data.fingerprint || generateFingerprint(data.osPreset || 'random', { deviceId: data.deviceId });
        data.fingerprint = alignFingerprintToGeo(baseFp, geo);
      }
    }
    const profile = this.store.create(data);
    return { ok: true, profile };
  }

  async updateProfile(profileId, patch = {}) {
    const nextPatch = { ...patch };
    if (await this._isRemoteAvailable()) {
      if ((nextPatch.osPreset || nextPatch.deviceId) && !nextPatch.fingerprint) {
        const current = await this.getProfile(profileId);
        const curFp = current?.profile?.fingerprint || {};
        nextPatch.fingerprint = generateFingerprint(nextPatch.osPreset || curFp.osPreset || 'random', {
          timezone: curFp.timezone,
          deviceId: nextPatch.deviceId
        });
      }
      return this._httpJson('PATCH', `/api/profiles/${encodeURIComponent(profileId)}`, nextPatch);
    }
    this._ensureLocal();
    const current = this.store.getById(profileId);
    if (!current) throw new Error(`Profile not found: ${profileId}`);
    if ((nextPatch.osPreset || nextPatch.deviceId) && !nextPatch.fingerprint) {
      nextPatch.fingerprint = generateFingerprint(nextPatch.osPreset || current.fingerprint?.osPreset || 'random', {
        timezone: current.fingerprint?.timezone,
        deviceId: nextPatch.deviceId
      });
    }
    if (nextPatch.autoMatchProxy !== false && nextPatch.proxy && String(nextPatch.proxy).trim() !== String(current.proxy || '').trim()) {
      const geo = await checkProxy(String(nextPatch.proxy).trim()).catch(() => null);
      if (geo && geo.ok) {
        nextPatch.fingerprint = alignFingerprintToGeo(nextPatch.fingerprint || current.fingerprint || generateFingerprint('random'), geo);
      }
    }
    const updated = this.store.update(profileId, nextPatch);
    if (!updated) throw new Error(`Profile not found: ${profileId}`);
    return { ok: true, profile: updated };
  }

  async deleteProfile(profileId) {
    this.invalidateCdpPort(profileId);
    if (await this._isRemoteAvailable()) {
      return this._httpJson('DELETE', `/api/profiles/${encodeURIComponent(profileId)}`);
    }
    this._ensureLocal();
    await this.launcher.stop(profileId);
    const deleted = this.store.delete(profileId);
    if (!deleted) throw new Error(`Profile not found: ${profileId}`);
    return { ok: true, deleted: true };
  }

  async launchProfile(profileId, opts = {}) {
    const launchOpts = { enableCdp: true, ...opts };
    let res;
    if (await this._isRemoteAvailable()) {
      res = await this._httpJson('POST', `/api/profiles/${encodeURIComponent(profileId)}/start`, launchOpts, 30000);
    } else {
      this._ensureLocal();
      res = await this.launcher.launch(profileId, launchOpts);
    }

    let tabs = [];
    if (res.cdpPort) {
      try {
        tabs = await cdp.waitForCdpReady(res.cdpPort, 10000);
        this._cdpPortCache.set(profileId, res.cdpPort);
      } catch (_) {
        this._cdpPortCache.delete(profileId);
      }
    }
    return { ...res, profileId, tabs };
  }

  async stopProfile(profileId) {
    this.invalidateCdpPort(profileId);
    if (await this._isRemoteAvailable()) {
      return this._httpJson('POST', `/api/profiles/${encodeURIComponent(profileId)}/stop`, {});
    }
    this._ensureLocal();
    return this.launcher.stop(profileId);
  }

  async listRunningProfiles() {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('GET', '/api/running');
    }
    this._ensureLocal();
    return { ok: true, items: this.launcher.getAllRunningInfo() };
  }

  async getCdpPort(profileId, forceRefresh = false) {
    if (!forceRefresh && this._cdpPortCache.has(profileId)) {
      return this._cdpPortCache.get(profileId);
    }
    const info = await this.getProfile(profileId);
    if (!info.running || !info.runInfo) {
      this._cdpPortCache.delete(profileId);
      throw new Error(`Profile "${profileId}" is not running. Call launch_profile first.`);
    }
    if (!info.runInfo.cdpPort) {
      this._cdpPortCache.delete(profileId);
      throw new Error(`Profile "${profileId}" is running without CDP enabled (or uses a non-Chromium engine). Stop and re-launch it via launch_profile.`);
    }
    this._cdpPortCache.set(profileId, info.runInfo.cdpPort);
    return info.runInfo.cdpPort;
  }

  async getCookies(profileId) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('GET', `/api/profiles/${encodeURIComponent(profileId)}/cookies`);
    }
    const cdpPort = await this.getCdpPort(profileId);
    const cookies = await exportCookiesViaCdp(cdpPort);
    return { ok: true, cookies };
  }

  async setCookies(profileId, cookiesInput) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('POST', `/api/profiles/${encodeURIComponent(profileId)}/cookies`, { cookies: cookiesInput });
    }
    const cdpPort = await this.getCdpPort(profileId);
    const raw = typeof cookiesInput === 'string' ? cookiesInput : JSON.stringify(cookiesInput || []);
    const parsed = parseCookiesInput(raw);
    const count = await injectCookiesViaCdp(cdpPort, parsed);
    return { ok: true, injected: count };
  }

  async listProxies() {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('GET', '/api/proxies');
    }
    this._ensureLocal();
    return { ok: true, items: this.store.listProxies() };
  }

  async checkProxyConnection(proxy) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('POST', '/api/proxies/check', { proxy }, 20000);
    }
    const result = await checkProxy(String(proxy).trim());
    return { ok: true, result };
  }

  async listFolders() {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('GET', '/api/folders');
    }
    this._ensureLocal();
    return { ok: true, items: this.store.listFolders() };
  }

  async createFolder(name) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('POST', '/api/folders', { name });
    }
    this._ensureLocal();
    return { ok: true, items: this.store.createFolder(name) };
  }

  async deleteFolder(name) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('DELETE', `/api/folders/${encodeURIComponent(name)}`);
    }
    this._ensureLocal();
    return { ok: true, items: this.store.deleteFolder(name) };
  }

  async getAutomationStatus() {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('GET', '/api/automation/status');
    }
    return {
      ok: true,
      warmup: this._getLocalRunner('warmupRunner').getStatus(),
      autoLogin: this._getLocalRunner('autoLoginRunner').getStatus(),
      autoPublish: this._getLocalRunner('autoPublisher').getStatus(),
      autoDm: this._getLocalRunner('autoDmRunner').getStatus()
    };
  }

  async publishPost(opts = {}) {
    if (await this._isRemoteAvailable()) {
      const timeout = opts.background ? 15000 : 300000;
      return this._httpJson('POST', '/api/publish', opts, timeout);
    }
    const runner = this._getLocalRunner('autoPublisher');
    if (opts.background) {
      runner.start(opts).catch(() => {});
      return { ok: true, background: true, status: runner.getStatus() };
    }
    return { ok: true, result: await runner.start(opts) };
  }

  async runAutoDm(opts = {}) {
    if (await this._isRemoteAvailable()) {
      const timeout = opts.background ? 15000 : 300000;
      return this._httpJson('POST', '/api/autodm', opts, timeout);
    }
    const runner = this._getLocalRunner('autoDmRunner');
    if (opts.background) {
      runner.start(opts).catch(() => {});
      return { ok: true, background: true, status: runner.getStatus() };
    }
    return { ok: true, result: await runner.start(opts) };
  }

  async getDmHistory(limit = 100) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('GET', `/api/autodm/history?limit=${encodeURIComponent(String(limit))}`);
    }
    return { ok: true, items: this._getLocalRunner('autoDmRunner').getHistory(limit) };
  }

  async runWarmup(opts = {}) {
    if (await this._isRemoteAvailable()) {
      const timeout = opts.background ? 15000 : 300000;
      return this._httpJson('POST', '/api/warmup', opts, timeout);
    }
    const runner = this._getLocalRunner('warmupRunner');
    if (opts.background) {
      runner.start(opts).catch(() => {});
      return { ok: true, background: true, status: runner.getStatus() };
    }
    return { ok: true, result: await runner.start(opts) };
  }

  async runAutoLoginFromFile(opts = {}) {
    if (!opts.filePath) throw new Error('filePath is required');
    const { resolved } = await validateLocalFile(opts.filePath, {
      allowedExts: ['.txt', '.json'],
      maxBytes: 5 * 1024 * 1024
    });

    if (await this._isRemoteAvailable()) {
      const timeout = opts.background ? 15000 : 300000;
      return this._httpJson('POST', '/api/autologin', { ...opts, filePath: resolved }, timeout);
    }
    const rawText = await fs.promises.readFile(resolved, 'utf8');
    const accounts = parseAccountBatch(rawText, opts.defaultPlatform || 'auto');
    const runner = this._getLocalRunner('autoLoginRunner');
    const payload = { ...opts, accounts };
    if (opts.background) {
      runner.start(payload).catch((err) => console.error('[BackendClient] autologin error:', err.message));
      return { ok: true, background: true, status: runner.getStatus() };
    }
    return { ok: true, result: await runner.start(payload) };
  }

  async getPresets() {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('GET', '/api/presets');
    }
    return {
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
    };
  }

  async addProxies(proxies) {
    const lines = Array.isArray(proxies)
      ? proxies
      : String(proxies || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (await this._isRemoteAvailable()) {
      return this._httpJson('POST', '/api/proxies', { proxies: lines });
    }
    this._ensureLocal();
    const added = this.store.addProxies(lines);
    return { ok: true, added, total: this.store.listProxies().length };
  }

  async getSystemStats() {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('GET', '/api/system/stats');
    }
    this._ensureLocal();
    return {
      ok: true,
      resources: this.launcher.getResourceStats(),
      storage: this.store.getStorageStats()
    };
  }

  async pruneCache(maxAgeDays = 14) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('POST', '/api/system/prune-cache', { maxAgeDays });
    }
    this._ensureLocal();
    return {
      ok: true,
      ...this.store.pruneInactiveCaches({ maxAgeDays, runningIds: new Set(this.launcher.getRunningIds()) })
    };
  }

  async listTeamLocks() {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('GET', '/api/team/locks');
    }
    this._ensureLocal();
    return { ok: true, actor: this.teamManager.getActor(), items: this.teamManager.listLocks() };
  }

  async unlockProfile(profileId) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('POST', '/api/team/unlock', { profileId });
    }
    this._ensureLocal();
    return this.teamManager.releaseLock(profileId, { force: true });
  }

  async getTeamAudit(limit = 100) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('GET', `/api/team/audit?limit=${encodeURIComponent(String(limit))}`);
    }
    this._ensureLocal();
    return { ok: true, items: this.teamManager.readAudit(limit) };
  }

  async listJobs(limit = 100) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('GET', `/api/jobs?limit=${encodeURIComponent(String(limit))}`);
    }
    return { ok: true, items: this._getJobQueue().listJobs(limit) };
  }

  async enqueueJob(opts = {}) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('POST', '/api/jobs', opts);
    }
    const job = this._getJobQueue().enqueue(opts);
    return { ok: true, job };
  }

  async cancelJob(jobId) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('POST', `/api/jobs/${encodeURIComponent(jobId)}/cancel`, {});
    }
    const job = this._getJobQueue().cancel(jobId);
    if (!job) throw new Error(`Job not found: ${jobId}`);
    return { ok: true, job };
  }

  async bulkUpdateProfiles(ids = [], action = {}) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('POST', '/api/profiles/bulk-update', { ids, action });
    }
    this._ensureLocal();
    return { ok: true, ...this.store.bulkUpdate(ids, action) };
  }

  async rotateProxyIp({ id, changeIpUrl } = {}) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('POST', '/api/proxies/rotate', { id, changeIpUrl }, 20000);
    }
    this._ensureLocal();
    let url = changeIpUrl || '';
    if (!url && id) {
      const found = this.store.listProxies().find(p => p.id === id);
      url = found?.changeIpUrl || '';
    }
    const result = await rotateProxyIp(url);
    return { ok: true, result };
  }

  async setProfileAccount(profileId, account = {}) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('POST', `/api/profiles/${encodeURIComponent(profileId)}/account`, account);
    }
    this._ensureLocal();
    const res = this.store.setProfileAccount(profileId, account);
    if (!res) throw new Error(`Profile not found: ${profileId}`);
    return {
      ok: true,
      account: {
        ...res,
        password: res.hasPassword ? '********' : '',
        totpSecret: res.hasTotp ? '********' : ''
      }
    };
  }

  async getProfileTotp(profileId) {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('GET', `/api/profiles/${encodeURIComponent(profileId)}/totp`);
    }
    this._ensureLocal();
    return { ok: true, ...this.store.getProfileTotp(profileId) };
  }

  async installRecommendedBrowser() {
    if (await this._isRemoteAvailable()) {
      return this._httpJson('POST', '/api/browsers/install-recommended', {}, 240000);
    }
    this._ensureLocal();
    const build = await installRecommendedChromium(this.dataDir);
    return { ok: true, build };
  }

  async shutdown() {
    for (const runner of Object.values(this._runners)) {
      if (runner && typeof runner.stop === 'function') {
        try { runner.stop(); } catch (_) {}
      }
    }
    if (this.jobQueue && typeof this.jobQueue.shutdown === 'function') {
      try { this.jobQueue.shutdown(); } catch (_) {}
    }
    if (this.launcher) {
      await this.launcher.stopAll().catch(() => {});
    }
    if (this.store) {
      this.store.flushPendingSaves();
    }
    if (this._httpAgent) {
      this._httpAgent.destroy();
    }
    if (this._httpsAgent) {
      this._httpsAgent.destroy();
    }
  }
}

module.exports = { BackendClient };
