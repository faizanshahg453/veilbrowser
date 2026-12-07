const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const net = require('net');
const { execFile } = require('child_process');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const { startProxyBridge, checkProxy, rotateProxyIp } = require('./proxyBridge');
const { writeProfileExtension, buildInjectScript } = require('./extensionBuilder');
const { alignFingerprintToGeo, alignFingerprintToBrowser, DEFAULT_TIMEZONE, PLATFORMS } = require('./fingerprintGenerator');
const {
  detectInstalledBrowsers,
  detectInstalledBrowsersAsync,
  getExeVersion,
  getExeVersionAsync,
  listDownloadedBuilds,
  isRestrictedConsumerChrome
} = require('./browserManager');
const { injectCookiesViaCdp } = require('./cookieManager');
const { applyTaskbarBadge, ensureProfileTaskbarIcoAsync, warmTaskbarIconHelper } = require('./taskbarIcon');
const { getRemovableCachePaths } = require('./profileStore');
const { validateNavigationUrl } = require('./securityUtils');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function applyCdpEmulation(port, fp) {
  if (typeof WebSocket === 'undefined') return [];
  const openSockets = [];
  for (let attempt = 0; attempt < 15; attempt++) {
    try {
      const targets = await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/json`, { timeout: 3000 }, (res) => {
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`CDP HTTP ${res.statusCode}`));
          }
          let data = '';
          res.on('data', d => (data += d));
          res.on('error', reject);
          res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(e); } });
        });
        req.on('timeout', () => req.destroy(new Error('CDP /json timed out')));
        req.on('error', reject);
      });
      const pages = targets.filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
      if (!pages.length) throw new Error('No page yet');

      const injectSource = buildInjectScript(fp);
      for (const page of pages) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((res) => {
          let settled = false;
          let waitTimer = null;
          let openTimer = null;
          const finish = () => {
            if (settled) return;
            settled = true;
            if (waitTimer) clearTimeout(waitTimer);
            if (openTimer) clearTimeout(openTimer);
            res();
          };
          waitTimer = setTimeout(() => {
            if (!settled) {
              try { ws.close(); } catch (_) {}
              finish();
            }
          }, 2000);
          ws.onopen = () => {
            if (settled) {
              try { ws.close(); } catch (_) {}
              return;
            }
            openSockets.push(ws);
            let id = 1;
            const send = (method, params = {}) => ws.send(JSON.stringify({ id: id++, method, params }));
            send('Page.addScriptToEvaluateOnNewDocument', { source: injectSource });
            if (fp.timezone && fp.timezone !== 'auto') {
              send('Emulation.setTimezoneOverride', { timezoneId: fp.timezone });
            }
            if (fp.locale) {
              send('Emulation.setLocaleOverride', { locale: fp.locale });
            }
            const uaParams = {
              userAgent: fp.userAgent,
              acceptLanguage: (fp.languages || ['en-US']).join(','),
              platform: fp.platform
            };
            if (fp.userAgentData) {
              uaParams.userAgentMetadata = {
                brands: fp.userAgentData.brands,
                fullVersionList: fp.userAgentData.brands,
                platform: fp.userAgentData.platform,
                platformVersion: fp.userAgentData.platformVersion || '',
                architecture: fp.userAgentData.architecture || 'x86',
                bitness: fp.userAgentData.bitness || '64',
                model: fp.userAgentData.model || '',
                mobile: Boolean(fp.userAgentData.mobile)
              };
            }
            send('Emulation.setUserAgentOverride', uaParams);
            if (fp.geolocation && fp.geolocationMode !== 'block') {
              send('Emulation.setGeolocationOverride', {
                latitude: fp.geolocation.latitude,
                longitude: fp.geolocation.longitude,
                accuracy: fp.geolocation.accuracy || 25
              });
            }
            if (fp.mobile) {
              send('Emulation.setTouchEmulationEnabled', {
                enabled: true,
                maxTouchPoints: Number(fp.hardware?.maxTouchPoints || 5)
              });
            }
            // Keep CDP session open so session-scoped overrides & addScriptToEvaluateOnNewDocument persist!
            openTimer = setTimeout(finish, 200);
          };
          ws.onerror = finish;
          ws.onclose = finish;
        });
      }
      return openSockets;
    } catch {
      await new Promise(r => setTimeout(r, 300));
    }
  }
  return openSockets;
}

function buildCamoufoxEnv(fp) {
  const cfg = {
    'navigator.userAgent': fp.userAgent,
    'navigator.platform': fp.platform,
    'navigator.hardwareConcurrency': Number(fp.hardware?.hardwareConcurrency || 8),
    'navigator.deviceMemory': Number(fp.hardware?.deviceMemory || 8),
    'screen.width': Number(fp.screen?.width || 1920),
    'screen.height': Number(fp.screen?.height || 1080),
    'webGl:vendor': fp.webgl?.vendor || '',
    'webGl:renderer': fp.webgl?.renderer || '',
    'timezone': fp.timezone || DEFAULT_TIMEZONE,
    'locale:language': (fp.locale || 'en-US').split('-')[0]
  };
  if (fp.geolocation) {
    cfg['geolocation:latitude'] = fp.geolocation.latitude;
    cfg['geolocation:longitude'] = fp.geolocation.longitude;
  }
  const raw = JSON.stringify(cfg);
  const env = { ...process.env };
  const chunkSize = 2000;
  for (let i = 0; i * chunkSize < raw.length; i++) {
    env[`CAMOU_CONFIG_${i + 1}`] = raw.slice(i * chunkSize, (i + 1) * chunkSize);
  }
  return env;
}

async function findDefaultBrowserPathAsync(engine = 'chromium', baseDir = '') {
  if (engine === 'chromium' && baseDir) {
    try {
      const downloaded = listDownloadedBuilds(baseDir);
      if (downloaded.length) return downloaded[downloaded.length - 1].path;
    } catch (_) {}
  }
  const installed = await detectInstalledBrowsersAsync();
  const match = installed.find(b => b.engine === engine);
  return match ? match.path : '';
}

function writeFirefoxUserJs(userDataDir, fp, bridge) {
  const lines = [
    `user_pref("general.useragent.override", ${JSON.stringify(fp.userAgent)});`,
    `user_pref("media.peerconnection.enabled", false);`,
    `user_pref("privacy.resistFingerprinting", false);`,
    `user_pref("intl.accept_languages", ${JSON.stringify((fp.languages || ['en-US']).join(','))});`
  ];
  if (bridge) {
    lines.push(`user_pref("network.proxy.type", 1);`);
    lines.push(`user_pref("network.proxy.http", "127.0.0.1");`);
    lines.push(`user_pref("network.proxy.http_port", ${bridge.port});`);
    lines.push(`user_pref("network.proxy.ssl", "127.0.0.1");`);
    lines.push(`user_pref("network.proxy.ssl_port", ${bridge.port});`);
    lines.push(`user_pref("network.proxy.socks_remote_dns", true);`);
    lines.push(`user_pref("network.dns.disableIPv6", true);`);
  }
  fs.writeFileSync(path.join(userDataDir, 'user.js'), lines.join('\n'), 'utf8');
}

function cleanProfileCache(userDataDir) {
  if (!userDataDir || !fs.existsSync(userDataDir)) return;
  for (const dir of getRemovableCachePaths(userDataDir)) {
    try {
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {}
  }
}

function findDefaultBrowserPath(engine = 'chromium', baseDir = '') {
  if (engine === 'chromium' && baseDir) {
    try {
      const downloaded = listDownloadedBuilds(baseDir);
      if (downloaded.length) return downloaded[downloaded.length - 1].path;
    } catch (_) {}
  }
  const installed = detectInstalledBrowsers();
  const match = installed.find(b => b.engine === engine);
  return match ? match.path : '';
}

async function cleanOrphanedSingletonLocksAsync(userDataDir) {
  if (!userDataDir || !fs.existsSync(userDataDir)) return;
  const pidFile = path.join(userDataDir, '.veli.pid');
  if (fs.existsSync(pidFile)) {
    try {
      const oldPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      if (Number.isInteger(oldPid) && oldPid > 0) {
        if (process.platform === 'win32') {
          await new Promise((res) => execFile('taskkill', ['/PID', String(oldPid), '/T', '/F'], { timeout: 2500, windowsHide: true }, () => res()));
        } else {
          try { process.kill(oldPid, 'SIGKILL'); } catch (_) {}
        }
      }
    } catch (_) {}
    try { fs.unlinkSync(pidFile); } catch (_) {}
  } else if (process.platform === 'win32' && fs.existsSync(path.join(userDataDir, 'lockfile'))) {
    // Boundary-safe PowerShell check using exact --user-data-dir= path match (avoids prefix collisions like prof_1 matching prof_10)
    const escapedRegex = userDataDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "''");
    await new Promise((res) => {
      execFile('powershell.exe', [
        '-NoProfile', '-Command',
        `Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe' OR Name='brave.exe'" | Where-Object { $_.CommandLine -match '--user-data-dir="?${escapedRegex}(?:"|\\s|$)' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`
      ], { timeout: 3000, windowsHide: true }, () => res());
    });
  }
  for (const name of ['SingletonLock', 'SingletonSocket', 'SingletonCookie', 'lockfile']) {
    const p = path.join(userDataDir, name);
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch (_) {}
  }
}

function ensureProfilePreferences(userDataDir, fp, profile = {}) {
  try {
    const defDir = path.join(userDataDir, 'Default');
    fs.mkdirSync(defDir, { recursive: true });
    const prefPath = path.join(defDir, 'Preferences');
    let prefs = {};
    if (fs.existsSync(prefPath)) {
      try { prefs = JSON.parse(fs.readFileSync(prefPath, 'utf8')) || {}; } catch { prefs = {}; }
    }
    prefs.profile = { ...(prefs.profile || {}), exit_type: 'Normal', exited_cleanly: true };
    prefs.session = { ...(prefs.session || {}), restore_on_startup: profile?.restoreLastSession ? 1 : 5 };
    prefs.dns_over_https = { ...(prefs.dns_over_https || {}), mode: 'off' };
    prefs.net = { ...(prefs.net || {}), network_prediction_options: 2 };
    prefs.webrtc = {
      ...(prefs.webrtc || {}),
      ip_handling_policy: 'disable_non_proxied_udp',
      multiple_routes_enabled: false,
      nonproxied_udp_enabled: false
    };
    const langs = Array.isArray(fp?.languages) && fp.languages.length ? fp.languages.join(',') : (fp?.locale || 'en-US');
    prefs.intl = { ...(prefs.intl || {}), accept_languages: langs };
    fs.writeFileSync(prefPath, JSON.stringify(prefs), 'utf8');
  } catch (_) {}
}

function ensureProfileBookmarks(userDataDir, profile = {}) {
  const list = Array.isArray(profile.bookmarks) ? profile.bookmarks.filter(b => b && b.url) : [];
  if (!list.length) return;
  try {
    const defDir = path.join(userDataDir, 'Default');
    fs.mkdirSync(defDir, { recursive: true });
    const bmPath = path.join(defDir, 'Bookmarks');
    const nowWin = String((Date.now() + 11644473600000) * 1000);
    const children = list.map((b, i) => ({
      date_added: nowWin,
      date_last_used: '0',
      id: String(10 + i),
      name: String(b.name || b.url),
      type: 'url',
      url: String(b.url)
    }));
    const doc = {
      checksum: '',
      roots: {
        bookmark_bar: { children, date_added: nowWin, date_modified: nowWin, id: '1', name: 'Bookmarks bar', type: 'folder' },
        other: { children: [], date_added: nowWin, date_modified: '0', id: '2', name: 'Other bookmarks', type: 'folder' },
        synced: { children: [], date_added: nowWin, date_modified: '0', id: '3', name: 'Mobile bookmarks', type: 'folder' }
      },
      version: 1
    };
    fs.writeFileSync(bmPath, JSON.stringify(doc, null, 2), 'utf8');
  } catch (_) {}
}

class BrowserLauncher extends EventEmitter {
  constructor(profileStore, teamManager = null) {
    super();
    this.store = profileStore;
    this.teamManager = teamManager;
    this.running = new Map();
    this.launching = new Set();
    this._launchPromises = new Map();
    this._abortedLaunches = new Set();
    this._stopping = new Map();
    this._cacheCleanTimers = new Map();
    if (process.platform === 'win32') {
      setImmediate(() => { warmTaskbarIconHelper(this.store?.baseDir).catch(() => {}); });
    }
  }

  _cancelPendingCacheClean(profileId) {
    const timer = this._cacheCleanTimers.get(profileId);
    if (timer) {
      clearTimeout(timer);
      this._cacheCleanTimers.delete(profileId);
    }
  }

  _scheduleCacheClean(profileId, userDataDir) {
    if (!this.store?.settings?.autoCleanCache || !userDataDir) return;
    this._cancelPendingCacheClean(profileId);
    const timer = setTimeout(() => {
      this._cacheCleanTimers.delete(profileId);
      if (!this.running.has(profileId) && !this.launching.has(profileId)) {
        cleanProfileCache(userDataDir);
      }
    }, 400);
    if (typeof timer.unref === 'function') timer.unref();
    this._cacheCleanTimers.set(profileId, timer);
  }

  getResourceStats() {
    const freeMemMb = Math.round(os.freemem() / (1024 * 1024));
    const totalMemMb = Math.round(os.totalmem() / (1024 * 1024));
    const cpus = os.cpus()?.length || 2;
    const recommendedMaxConcurrent = Math.max(1, Math.floor((totalMemMb - 1500) / 450));
    return {
      freeMemMb,
      totalMemMb,
      cpus,
      runningCount: this.running.size,
      recommendedMaxConcurrent
    };
  }

  getRunningIds() { return Array.from(this.running.keys()); }
  isRunning(profileId) { return this.running.has(profileId); }

  getRunningInfo(profileId) {
    const entry = this.running.get(profileId);
    if (!entry) return null;
    return {
      profileId,
      pid: entry.process?.pid || null,
      cdpPort: entry.cdpPort || null,
      proxyPort: entry.bridge ? entry.bridge.port : null,
      startedAt: entry.startedAt
    };
  }

  getAllRunningInfo() {
    const list = [];
    for (const id of this.running.keys()) {
      list.push(this.getRunningInfo(id));
    }
    return list;
  }

  async launch(profileId, launchOpts = {}) {
    if (this.running.has(profileId)) {
      const existing = this.running.get(profileId);
      return { ok: true, alreadyRunning: true, cdpPort: existing.cdpPort || null };
    }
    if (this.launching.has(profileId)) {
      return { ok: true, alreadyRunning: true };
    }
    this._cancelPendingCacheClean(profileId);
    this._abortedLaunches.delete(profileId);

    const maxConcurrent = Number(this.store?.settings?.maxConcurrentProfiles) || 0;
    if (maxConcurrent > 0 && this.running.size >= maxConcurrent && !launchOpts.ignoreLimit) {
      throw new Error(`Max concurrent profiles (${maxConcurrent}) reached for Low-RAM protection. Stop a running profile first or adjust the limit in Settings.`);
    }
    if (this.store?.settings?.autoThrottleRam && this.running.size > 0 && !launchOpts.ignoreLimit) {
      const freeMb = Math.round(os.freemem() / (1024 * 1024));
      if (freeMb < 512) {
        throw new Error(`Low free RAM (${freeMb} MB remaining). Stop a running profile before launching another to prevent system slowdown.`);
      }
    }
    if (this.teamManager) {
      await this.teamManager.acquireLock(profileId);
    }
    this.launching.add(profileId);
    const launchPromise = (async () => {
      try {
        return await this._launchInternal(profileId, launchOpts);
      } catch (err) {
        if (this.teamManager) await this.teamManager.releaseLock(profileId).catch(() => {});
        throw err;
      } finally {
        this.launching.delete(profileId);
        this._launchPromises.delete(profileId);
        this._abortedLaunches.delete(profileId);
      }
    })();
    this._launchPromises.set(profileId, launchPromise);
    return launchPromise;
  }

  async _launchInternal(profileId, launchOpts = {}) {
    const profile = this.store.getById(profileId);
    if (!profile) throw new Error(`Profile not found: ${profileId}`);

    const engine = profile.browserEngine || 'chromium';
    const downloadedBuilds = engine === 'chromium' && this.store?.baseDir ? listDownloadedBuilds(this.store.baseDir) : [];
    const preferredCftPath = downloadedBuilds.length ? downloadedBuilds[downloadedBuilds.length - 1].path : '';
    let browserPath =
      (profile.browserBuildPath && fs.existsSync(profile.browserBuildPath) ? profile.browserBuildPath : '') ||
      (engine === 'chromium' && this.store.settings.browserPath && fs.existsSync(this.store.settings.browserPath) ? this.store.settings.browserPath : '') ||
      await findDefaultBrowserPathAsync(engine, this.store?.baseDir);
    // Google Chrome 137+ disables --load-extension; automatically prefer installed Chrome for Testing unless profile explicitly pinned a build
    if (engine === 'chromium' && !profile.browserBuildPath && preferredCftPath && isRestrictedConsumerChrome(browserPath)) {
      browserPath = preferredCftPath;
    }

    if (!browserPath || !fs.existsSync(browserPath)) {
      throw new Error(`No ${engine} browser binary found. Install it or select a build in Browser versions.`);
    }

    const userDataDir = this.store.getUserDataDir(profileId);
    const extensionDir = this.store.getExtensionDir(profileId);
    await fs.promises.mkdir(userDataDir, { recursive: true });
    if (engine === 'chromium') {
      await cleanOrphanedSingletonLocksAsync(userDataDir);
    }

    let activeProfile = profile;
    const rawProxy = (profile.proxy || '').trim();
    const globalTz = this.store?.settings?.defaultTimezone || 'auto';
    const hostTz = (() => {
      try { return Intl.DateTimeFormat().resolvedOptions().timeZone || DEFAULT_TIMEZONE; } catch { return DEFAULT_TIMEZONE; }
    })();
    let bridge = null;
    let child = null;
    let badgeHandle = null;
    let cdpSockets = [];

    const abortAndCleanup = async () => {
      for (const s of cdpSockets) { try { s.close(); } catch (_) {} }
      if (badgeHandle?.child) { try { badgeHandle.child.kill(); } catch (_) {} }
      if (child) { try { child.kill(); } catch (_) {} }
      if (bridge) { await bridge.close().catch(() => {}); bridge = null; }
      try { fs.unlinkSync(path.join(userDataDir, '.veli.pid')); } catch (_) {}
    };

    try {
      if (rawProxy) {
        if (launchOpts.rotateIp) {
          const poolItem = (this.store.listProxies() || []).find(p => p.raw === rawProxy && p.changeIpUrl);
          if (poolItem?.changeIpUrl) {
            await rotateProxyIp(poolItem.changeIpUrl).catch(() => {});
          }
        }
        if (!launchOpts.skipProxyCheck) {
          const geo = await checkProxy(rawProxy).catch((err) => ({ ok: false, error: err.message }));
          if (!geo || !geo.ok) {
            throw new Error(`Proxy is not working (${geo?.error || 'Connection failed'}). Profile launch blocked to prevent IP leak.`);
          }
          if (globalTz !== 'auto' && !activeProfile.timezonePinned) {
            if (activeProfile.fingerprint?.timezone !== globalTz) {
              const nextFp = { ...activeProfile.fingerprint, timezone: globalTz };
              activeProfile = this.store.update(profileId, { fingerprint: nextFp }) || { ...activeProfile, fingerprint: nextFp };
            }
          } else if ((globalTz === 'auto' && activeProfile.autoMatchProxy !== false) || activeProfile.fingerprint?.timezone === 'auto') {
            const aligned = alignFingerprintToGeo(activeProfile.fingerprint, geo);
            const changed = aligned.timezone !== activeProfile.fingerprint?.timezone ||
              aligned.locale !== activeProfile.fingerprint?.locale ||
              JSON.stringify(aligned.geolocation) !== JSON.stringify(activeProfile.fingerprint?.geolocation);
            if (changed) {
              activeProfile = this.store.update(profileId, { fingerprint: aligned }) || { ...activeProfile, fingerprint: aligned };
            }
          }
        } else if (globalTz !== 'auto' && !activeProfile.timezonePinned) {
          if (activeProfile.fingerprint?.timezone !== globalTz) {
            const nextFp = { ...activeProfile.fingerprint, timezone: globalTz };
            activeProfile = this.store.update(profileId, { fingerprint: nextFp }) || { ...activeProfile, fingerprint: nextFp };
          }
        } else if ((globalTz === 'auto' && activeProfile.autoMatchProxy !== false) || activeProfile.fingerprint?.timezone === 'auto') {
          const poolItem = (this.store.listProxies() || []).find(p => p.raw === rawProxy && p.timezone);
          if (poolItem) {
            const aligned = alignFingerprintToGeo(activeProfile.fingerprint, {
              timezone: poolItem.timezone,
              countryCode: poolItem.countryCode
            });
            activeProfile = this.store.update(profileId, { fingerprint: aligned }) || { ...activeProfile, fingerprint: aligned };
          }
        }
        if (this._abortedLaunches.has(profileId)) throw new Error('Launch cancelled by stop request');
        bridge = await startProxyBridge(rawProxy);
        if (!bridge) {
          throw new Error('Invalid proxy configuration. Profile launch blocked to prevent IP leak.');
        }
      } else if (!activeProfile.timezonePinned) {
        const targetDirectTz = globalTz !== 'auto' ? globalTz : (activeProfile.fingerprint?.timezone === 'auto' ? hostTz : null);
        if (targetDirectTz && activeProfile.fingerprint?.timezone !== targetDirectTz) {
          const nextFp = { ...activeProfile.fingerprint, timezone: targetDirectTz };
          activeProfile = this.store.update(profileId, { fingerprint: nextFp }) || { ...activeProfile, fingerprint: nextFp };
        }
      }

      if (this._abortedLaunches.has(profileId)) throw new Error('Launch cancelled by stop request');

      const rawFp = activeProfile.fingerprint || {};
      const browserVer = await getExeVersionAsync(browserPath);
      const fp = engine === 'chromium'
        ? alignFingerprintToBrowser(rawFp, browserVer)
        : rawFp;
      const hasPrevSession = activeProfile.restoreLastSession && fs.existsSync(path.join(userDataDir, 'Default', 'Sessions'));
      const rawPages = Array.isArray(activeProfile.startupPages) && activeProfile.startupPages.length
        ? activeProfile.startupPages.filter(Boolean)
        : (activeProfile.startUrl && activeProfile.startUrl.trim() ? [activeProfile.startUrl.trim()] : []);
      const pages = rawPages.map((u) => validateNavigationUrl(u)).filter(Boolean);
      if (!pages.length && !hasPrevSession && activeProfile.platform) {
        const plat = PLATFORMS.find(p => p.id === activeProfile.platform);
        if (plat) pages.push(plat.url);
      }

      let args = [];
      let spawnEnv = { ...process.env };
      if (fp.timezone && fp.timezone !== 'auto') {
        spawnEnv.TZ = fp.timezone;
      }
      const needsCdp = Boolean(
        launchOpts.enableCdp ||
        launchOpts.debugPort ||
        (Array.isArray(activeProfile.pendingCookies) && activeProfile.pendingCookies.length > 0)
      );
      let cdpPort = launchOpts.debugPort || 0;

      if (engine === 'firefox' || engine === 'camoufox') {
        writeFirefoxUserJs(userDataDir, fp, bridge);
        args = ['-no-remote', '-profile', userDataDir];
        if (pages.length) args.push('--', ...pages);
        if (engine === 'camoufox') spawnEnv = buildCamoufoxEnv(fp);
      } else {
        ensureProfilePreferences(userDataDir, fp, activeProfile);
        ensureProfileBookmarks(userDataDir, activeProfile);
        if (needsCdp && !cdpPort) cdpPort = await getFreePort();
        writeProfileExtension(extensionDir, fp);
        const allLibraryExts = this.store.listExtensions();
        const selectedExts = Array.isArray(activeProfile.extensionIds)
          ? allLibraryExts.filter(e => activeProfile.extensionIds.includes(e.id))
          : allLibraryExts.filter(e => e.enabled);
        const extraExts = selectedExts
          .filter(e => e.path && fs.existsSync(e.path))
          .map(e => e.path);
        const allExtensions = [extensionDir, ...extraExts].join(',');

        const screenW = Number(fp.screen?.width) || 1920;
        const screenH = Number(fp.screen?.height) || 1080;
        const availW = Number(fp.screen?.availWidth) || screenW;
        const availH = Number(fp.screen?.availHeight) || screenH;
        const winW = launchOpts.windowBounds
          ? launchOpts.windowBounds.width
          : (fp.mobile ? screenW : Math.max(800, availW - 40));
        const winH = launchOpts.windowBounds
          ? launchOpts.windowBounds.height
          : (fp.mobile ? screenH : Math.max(600, availH - 40));

        args = [
          `--user-data-dir=${userDataDir}`,
          `--load-extension=${allExtensions}`,
          `--user-agent=${fp.userAgent}`,
          `--lang=${fp.locale || 'en-US'}`,
          `--window-size=${winW},${winH}`,
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-background-networking',
          '--disable-component-update',
          '--disable-sync',
          '--no-pings',
          '--disable-breakpad',
          '--disable-crash-reporter',
          '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'
        ];
        if (cdpPort) {
          args.push(`--remote-debugging-port=${cdpPort}`);
        }
        const disabledFeatures = [
          'OptimizationHints',
          'OptimizationGuideModelDownloading',
          'OptimizationTargetPrediction',
          'MediaRouter',
          'DialMediaRouteProvider',
          'CalculateNativeWinOcclusion',
          'SpareRendererForSitePerProcess'
        ];
        if (this.store?.settings?.lowRamMode) {
          args.push(
            '--enable-low-end-device-mode',
            '--process-per-site',
            '--renderer-process-limit=2',
            '--disk-cache-size=16777216',
            '--media-cache-size=8388608',
            '--disable-gpu-shader-disk-cache',
            '--js-flags=--max-old-space-size=256'
          );
          disabledFeatures.push('BackForwardCache', 'Translate');
        } else {
          args.push(
            '--disk-cache-size=25165824',
            '--media-cache-size=12582912'
          );
        }
        if (process.platform === 'win32' && browserPath && !/\\Program Files( \(x86\))?\\/i.test(browserPath)) {
          disabledFeatures.push('NetworkServiceSandbox');
        }
        if (bridge) {
          disabledFeatures.push('AsyncDns');
        }
        if (disabledFeatures.length) {
          args.push(`--disable-features=${disabledFeatures.join(',')}`);
        }
        if (launchOpts.windowBounds) {
          args.push(`--window-position=${launchOpts.windowBounds.x},${launchOpts.windowBounds.y}`);
        }
        if (bridge) {
          args.push(`--proxy-server=${bridge.url}`, '--disable-quic');
        }
        args.push('--disable-infobars');
        if (activeProfile.windowMode === 'maximized' && !launchOpts.windowBounds) args.push('--start-maximized');
        if (activeProfile.pageZoom && Number(activeProfile.pageZoom) !== 100) {
          args.push(`--force-device-scale-factor=${(Number(activeProfile.pageZoom) / 100).toFixed(2)}`);
        }
        if (pages.length) args.push('--', ...pages);
      }

      let helperExe = null;
      if (process.platform === 'win32') {
        try {
          helperExe = await warmTaskbarIconHelper(this.store?.baseDir);
          await ensureProfileTaskbarIcoAsync({
            profileDir: userDataDir,
            profileId,
            profileName: activeProfile.name,
            badgeText: activeProfile.badgeText,
            badgeColor: activeProfile.badgeColor,
            cacheDir: this.store?.baseDir
          });
        } catch (_) {}
      }

      if (this._abortedLaunches.has(profileId)) throw new Error('Launch cancelled by stop request');

      let earlyExited = false;
      let earlyError = null;
      child = spawn(browserPath, args, { detached: false, stdio: 'ignore', env: spawnEnv });
      if (child.pid) {
        try { fs.writeFileSync(path.join(userDataDir, '.veli.pid'), String(child.pid), 'utf8'); } catch (_) {}
      }

      const cleanup = async (err) => {
        const entry = this.running.get(profileId);
        if (!entry) return;
        this.running.delete(profileId);
        if (entry.badgeChild) { try { entry.badgeChild.kill(); } catch (_) {} }
        for (const s of entry.cdpSockets || []) { try { s.close(); } catch (_) {} }
        if (entry.bridge) await entry.bridge.close().catch(() => {});
        try { fs.unlinkSync(path.join(userDataDir, '.veli.pid')); } catch (_) {}
        if (this.teamManager) {
          await this.teamManager.releaseLock(profileId).catch(() => {});
          this.teamManager.recordAudit('profile:stop', profileId, { reason: err ? err.message : 'exit' });
        }
        this._scheduleCacheClean(profileId, entry.userDataDir);
        this.emit('status', { profileId, status: 'stopped', error: err ? err.message : undefined });
      };

      child.once('exit', () => {
        if (this.running.has(profileId)) {
          cleanup();
        } else {
          earlyExited = true;
        }
      });
      child.once('error', (err) => {
        if (this.running.has(profileId)) {
          cleanup(err);
        } else {
          earlyExited = true;
          earlyError = err;
        }
      });

      if (process.platform === 'win32' && child.pid) {
        try {
          badgeHandle = applyTaskbarBadge({
            profileDir: userDataDir,
            profileId,
            profileName: activeProfile.name,
            badgeText: activeProfile.badgeText,
            badgeColor: activeProfile.badgeColor,
            pid: child.pid,
            cacheDir: this.store?.baseDir,
            helperExe
          });
        } catch (_) {}
      }

      if (engine === 'chromium' && cdpPort) {
        if (launchOpts.enableCdp || launchOpts.debugPort) {
          cdpSockets = await applyCdpEmulation(cdpPort, fp);
        }
        if (Array.isArray(activeProfile.pendingCookies) && activeProfile.pendingCookies.length) {
          try {
            const injected = await injectCookiesViaCdp(cdpPort, activeProfile.pendingCookies);
            if (injected > 0) {
              this.store.update(profileId, { pendingCookies: [] });
            }
          } catch (err) {
            this.emit('status', { profileId, status: 'warning', error: `Pending cookie injection failed: ${err.message}` });
          }
        }
      }

      if (earlyExited || this._abortedLaunches.has(profileId)) {
        throw earlyError || new Error('Browser process exited unexpectedly during startup');
      }

      this.running.set(profileId, {
        process: child,
        badgeChild: badgeHandle?.child || null,
        bridge,
        cdpPort,
        cdpSockets,
        userDataDir,
        startedAt: new Date().toISOString()
      });
      this.store.update(profileId, { lastUsedAt: new Date().toISOString() }, { deferSave: true });
      if (this.teamManager) this.teamManager.recordAudit('profile:launch', profileId, { engine, hasProxy: Boolean(bridge) });
      this.emit('status', { profileId, status: 'running' });

      return { ok: true, pid: child.pid, proxyPort: bridge ? bridge.port : null, cdpPort };
    } catch (err) {
      await abortAndCleanup();
      throw err;
    }
  }

  async stop(profileId) {
    if (this._stopping.has(profileId)) return this._stopping.get(profileId);
    const stopPromise = (async () => {
      if (this.launching.has(profileId)) {
        this._abortedLaunches.add(profileId);
        const pendingLaunch = this._launchPromises.get(profileId);
        if (pendingLaunch) {
          await pendingLaunch.catch(() => {});
        }
      }
      const entry = this.running.get(profileId);
      if (!entry) return { ok: true, alreadyStopped: true };
      this.running.delete(profileId);
      if (entry.badgeChild) { try { entry.badgeChild.kill(); } catch (_) {} }
      for (const s of entry.cdpSockets || []) { try { s.close(); } catch (_) {} }
      try { entry.process.kill(); } catch (_) {}
      if (entry.process?.pid) {
        const pid = entry.process.pid;
        await new Promise((resolve) => {
          let settled = false;
          const finish = () => { if (!settled) { settled = true; resolve(); } };
          const timer = setTimeout(() => {
            try {
              process.kill(pid, 0);
              if (process.platform === 'win32') {
                execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => finish());
              } else {
                try { entry.process.kill('SIGKILL'); } catch (_) {}
                finish();
              }
            } catch (_) {
              finish();
            }
          }, 550);
          if (typeof entry.process.once === 'function') {
            entry.process.once('exit', () => { clearTimeout(timer); finish(); });
          } else {
            clearTimeout(timer);
            finish();
          }
        });
      }
      try { fs.unlinkSync(path.join(entry.userDataDir, '.veli.pid')); } catch (_) {}
      if (entry.bridge) await entry.bridge.close().catch(() => {});
      if (this.teamManager) {
        await this.teamManager.releaseLock(profileId).catch(() => {});
        this.teamManager.recordAudit('profile:stop', profileId, { reason: 'manual_stop' });
      }
      this._scheduleCacheClean(profileId, entry.userDataDir);
      this.emit('status', { profileId, status: 'stopped' });
      return { ok: true };
    })().finally(() => {
      this._stopping.delete(profileId);
    });
    this._stopping.set(profileId, stopPromise);
    return stopPromise;
  }

  async stopAll() {
    const ids = Array.from(new Set([...this.getRunningIds(), ...Array.from(this.launching)]));
    await Promise.all(ids.map(id => this.stop(id)));
  }
}

module.exports = { BrowserLauncher, findDefaultBrowserPath, ensureProfilePreferences, ensureProfileBookmarks };
