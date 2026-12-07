const { app, BrowserWindow, ipcMain, dialog, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { ProfileStore } = require('./profileStore');
const { BrowserLauncher, findDefaultBrowserPathAsync } = require('./browserLauncher');
const { LocalApiServer } = require('./localApiServer');
const { SyncManager } = require('./syncManager');
const { WarmupRunner } = require('./warmupRunner');
const { AutoLoginRunner } = require('./autoLoginRunner');
const { AutoPublisherRunner } = require('./autoPublisher');
const { AutoDmRunner } = require('./autoDmRunner');
const { AppLogger } = require('./logger');
const { AppUpdater } = require('./updater');
const { SelectorRegistry } = require('./selectorRegistry');
const { parseAccountBatch } = require('./accountParser');
const { generateTotp } = require('./totp');
const { CloudSyncManager } = require('./cloudSync');
const { TeamManager } = require('./teamManager');
const { JobQueue } = require('./jobQueue');
const { parseCookiesInput, injectCookiesViaCdp, exportCookiesViaCdp } = require('./cookieManager');
const { validateChromeVersion, detectInstalledBrowsersAsync, listDownloadedBuilds, fetchAvailableChromeBuilds, downloadChromeBuild, installRecommendedChromium, deleteChromeBuild, isRestrictedConsumerChrome } = require('./browserManager');
const { validateLocalFile } = require('./securityUtils');
const { CATALOG_EXTENSIONS, installFromWebStore, installFromArchive } = require('./extensionManager');
const { generateFingerprint, alignFingerprintToGeo, OS_PRESETS, TIMEZONES, PLATFORMS } = require('./fingerprintGenerator');
const { checkProxy, rotateProxyIp } = require('./proxyBridge');

let mainWindow = null;
let store = null;
let launcher = null;
let apiServer = null;
let syncManager = null;
let warmupRunner = null;
let autoLoginRunner = null;
let autoPublisher = null;
let autoDmRunner = null;
let cloudSync = null;
let teamManager = null;
let jobQueue = null;
let logger = null;
let updater = null;
let selectorRegistry = null;
let isQuitting = false;

// Low-RAM optimizations for the Electron manager UI itself
if (process.platform === 'win32') {
  app.setAppUserModelId('com.veilbrowser.app');
}
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  isQuitting = true;
  app.exit(0);
}
app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});
const isLowRamHost = os.totalmem() <= 4.5 * 1024 * 1024 * 1024;
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('js-flags', `--max-old-space-size=${isLowRamHost ? 160 : 256}`);
app.commandLine.appendSwitch('renderer-process-limit', '1');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('disk-cache-size', '10485760');
app.commandLine.appendSwitch('media-cache-size', '1048576');

function getDataDir() {
  return app.isPackaged
    ? path.join(app.getPath('userData'), 'data')
    : path.join(app.getAppPath(), 'data');
}

function createWindow() {
  const iconPath = path.join(__dirname, '..', '..', 'assets', 'icon.ico');
  mainWindow = new BrowserWindow({
    width: 1420,
    height: 900,
    minWidth: 640,
    minHeight: 540,
    backgroundColor: '#0b0e12',
    title: 'VeilBrowser',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  const dataDir = getDataDir();
  logger = new AppLogger(dataDir);
  logger.installGlobalHandlers();
  logger.info('main', `VeilBrowser starting (packaged=${app.isPackaged}, version=${app.getVersion()})`);

  selectorRegistry = new SelectorRegistry(dataDir);
  store = new ProfileStore(dataDir);
  cloudSync = new CloudSyncManager(store);
  teamManager = new TeamManager(dataDir, store, cloudSync);
  launcher = new BrowserLauncher(store, teamManager);
  syncManager = new SyncManager(dataDir, store, launcher);
  warmupRunner = new WarmupRunner(store, launcher);
  autoLoginRunner = new AutoLoginRunner(store, launcher, selectorRegistry);
  autoPublisher = new AutoPublisherRunner(store, launcher, selectorRegistry);
  autoDmRunner = new AutoDmRunner(dataDir, store, launcher, selectorRegistry);
  jobQueue = new JobQueue(dataDir, { warmupRunner, autoLoginRunner, autoPublisher, autoDmRunner });
  updater = new AppUpdater({ isPackaged: app.isPackaged, version: app.getVersion(), logger });

  updater.on('status', (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('updater:status', payload);
    }
  });

  apiServer = new LocalApiServer(
    store,
    launcher,
    (payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('profiles:changed', payload);
      }
    },
    { warmupRunner, autoLoginRunner, autoPublisher, autoDmRunner, teamManager, jobQueue, cloudSync }
  );

  jobQueue.on('update', (job) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('jobs:update', job);
    }
  });

  warmupRunner.on('progress', (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('warmup:progress', payload);
    }
  });

  autoLoginRunner.on('progress', (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('autologin:progress', payload);
      if (!payload.running) {
        mainWindow.webContents.send('profiles:changed', { action: 'autologin' });
      }
    }
  });

  autoPublisher.on('progress', (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('autopublish:progress', payload);
      if (!payload.running) {
        mainWindow.webContents.send('profiles:changed', { action: 'autopublish' });
      }
    }
  });

  autoDmRunner.on('progress', (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('autodm:progress', payload);
    }
  });

  if (store.settings.localApiEnabled) {
    await apiServer.start(store.settings.localApiPort).catch((err) => {
      logger?.warn('main', `LocalApiServer failed to start: ${err.message}`);
    });
  }

  launcher.on('status', (payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('profile:status', payload);
    }
    if (payload.status === 'stopped' && store.settings.cloudSyncEnabled && store.settings.cloudSyncAuto && cloudSync) {
      cloudSync.pushProfile(payload.profileId).catch((err) => {
        logger?.warn('cloudSync', `Auto-push failed for ${payload.profileId}: ${err.message}`);
      });
    }
  });

  createWindow();
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    logger?.error('renderer', 'Render process gone', details);
    if (mainWindow && !mainWindow.isDestroyed() && !isQuitting && details?.reason !== 'clean-exit') {
      dialog.showMessageBox(mainWindow, {
        type: 'error',
        title: 'VeilBrowser Renderer Crashed',
        message: 'The UI process stopped unexpectedly. Reload window?',
        buttons: ['Reload', 'Close']
      }).then((r) => {
        if (r.response === 0 && mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.reload();
        }
      }).catch(() => {});
    }
  });
  if (listDownloadedBuilds(dataDir).length === 0) {
    findDefaultBrowserPathAsync('chromium', dataDir).then((def) => {
      if (!def || isRestrictedConsumerChrome(def)) {
        logger?.info('main', 'Consumer Chrome blocks --load-extension; installing Chrome for Testing in background...');
        return installRecommendedChromium(dataDir).then((b) => {
          logger?.info('main', `Chrome for Testing ready: ${b?.version || 'ok'}`);
        });
      }
      return null;
    }).catch((err) => {
      logger?.warn('main', `Background Chrome for Testing install skipped: ${err.message}`);
    });
  }
  if (app.isPackaged && store.settings.autoCheckUpdates !== false) {
    setTimeout(() => updater.checkForUpdates(store.settings.updateFeedUrl).catch(() => {}), 4000);
  }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

let shutdownCleaned = false;
app.on('before-quit', (e) => {
  if (shutdownCleaned) return;
  isQuitting = true;
  e.preventDefault();

  const stopAllCleanup = (async () => {
    try { warmupRunner?.stop(); } catch (_) {}
    try { autoLoginRunner?.stop(); } catch (_) {}
    try { autoPublisher?.stop(); } catch (_) {}
    try { autoDmRunner?.stop(); } catch (_) {}
    try { jobQueue?.shutdown(); } catch (_) {}
    if (syncManager) await syncManager.stopSync().catch(() => {});
    if (launcher) await launcher.stopAll().catch(() => {});
    if (store) store.flushPendingSaves();
    if (apiServer) await apiServer.stop().catch(() => {});
    logger?.flushSync();
  })();

  const timeoutGuard = new Promise((res) => setTimeout(() => res('timeout'), 4500));
  Promise.race([stopAllCleanup, timeoutGuard]).finally(() => {
    shutdownCleaned = true;
    app.quit();
  });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// Profiles
ipcMain.handle('profiles:list', (_e, query) => {
  const runningIds = new Set(launcher.getRunningIds());
  const res = store.list({ ...query, runningIds });
  res.items = res.items.map(p => ({ ...p, running: runningIds.has(p.id) }));
  res.runningCount = runningIds.size;
  res.proxyCount = store.listProxies().length;
  res.extensionCount = store.listExtensions().length;
  return res;
});

ipcMain.handle('profiles:create', async (_e, input) => {
  const globalTz = store.settings.defaultTimezone || 'auto';
  const wantAutoGeo = input && input.proxy && input.proxy.trim() &&
    (input.autoMatchProxy === true || (input.autoMatchProxy !== false && globalTz === 'auto'));
  if (wantAutoGeo) {
    const geo = await checkProxy(input.proxy.trim()).catch(() => null);
    if (geo && geo.ok) {
      const baseFp = input.fingerprint || generateFingerprint(input.osPreset || 'random');
      input.fingerprint = alignFingerprintToGeo(baseFp, geo);
    }
  }
  return store.create(input);
});

ipcMain.handle('profiles:bulkCreate', async (_e, input) => {
  const created = store.bulkCreate(input);
  if (input && input.autoMatchProxy && Array.isArray(input.proxies) && input.proxies.length > 0) {
    const uniqueProxies = Array.from(new Set(input.proxies.map(p => p.trim()).filter(Boolean)));
    const geoMap = new Map();
    const concurrency = 4;
    for (let i = 0; i < uniqueProxies.length; i += concurrency) {
      const batch = uniqueProxies.slice(i, i + concurrency);
      await Promise.all(batch.map(async (px) => {
        const geo = await checkProxy(px).catch(() => ({ ok: false }));
        if (geo && geo.ok) geoMap.set(px, geo);
      }));
    }
    for (const prof of created) {
      const geo = geoMap.get(prof.proxy);
      if (geo) store.update(prof.id, { fingerprint: alignFingerprintToGeo(prof.fingerprint, geo) }, { deferSave: true });
    }
    store.flushPendingSaves();
  }
  return created;
});

ipcMain.handle('profiles:get', (_e, id) => store.getById(id));
ipcMain.handle('profiles:update', async (_e, { id, patch }) => {
  if (patch && patch.autoMatchProxy !== false && patch.proxy && String(patch.proxy).trim()) {
    const existing = store.getById(id);
    const nextProxy = String(patch.proxy).trim();
    const proxyChanged = existing && nextProxy !== String(existing.proxy || '').trim();
    const needsAutoTz = proxyChanged || patch.fingerprint?.timezone === 'auto' ||
      (patch.fingerprint?.timezone === 'Asia/Karachi' && !patch.fingerprint?.geolocation);
    if (needsAutoTz) {
      const geo = await checkProxy(nextProxy).catch(() => null);
      if (geo && geo.ok) {
        const baseFp = patch.fingerprint || existing?.fingerprint || generateFingerprint('random');
        patch = { ...patch, fingerprint: alignFingerprintToGeo(baseFp, geo) };
      }
    }
  }
  return store.update(id, patch);
});
ipcMain.handle('profiles:bulkUpdate', (_e, { ids, action }) => store.bulkUpdate(ids, action));
ipcMain.handle('profiles:getAccount', (_e, id) => store.getProfileAccount(id));
ipcMain.handle('profiles:setAccount', (_e, { id, account }) => store.setProfileAccount(id, account));
ipcMain.handle('profiles:getTotp', (_e, id) => store.getProfileTotp(id));
ipcMain.handle('profiles:clone', (_e, id) => store.clone(id));
ipcMain.handle('profiles:delete', async (_e, id) => { await launcher.stop(id); return store.delete(id); });
ipcMain.handle('profiles:launch', (_e, id) => launcher.launch(id));
ipcMain.handle('profiles:stop', (_e, id) => launcher.stop(id));
ipcMain.handle('profiles:stopAll', () => launcher.stopAll());

ipcMain.handle('profiles:import', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Profiles JSON',
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['openFile']
  });
  if (res.canceled || !res.filePaths.length) return { canceled: true, count: 0 };
  const { resolved } = await validateLocalFile(res.filePaths[0], {
    allowedExts: ['.json'],
    maxBytes: 25 * 1024 * 1024
  });
  const raw = JSON.parse(await fs.promises.readFile(resolved, 'utf8'));
  const items = Array.isArray(raw) ? raw : (raw && typeof raw === 'object' && Array.isArray(raw.profiles) ? raw.profiles : []);
  const created = store.importProfiles(items);
  return { canceled: false, count: created.length };
});

// Folders
ipcMain.handle('folders:create', (_e, name) => store.createFolder(name));
ipcMain.handle('folders:delete', (_e, name) => store.deleteFolder(name));

// Trash / Recycle Bin
ipcMain.handle('trash:list', () => store.listTrash());
ipcMain.handle('trash:restore', (_e, id) => store.restore(id));
ipcMain.handle('trash:permanentDelete', (_e, id) => store.permanentDelete(id));
ipcMain.handle('trash:empty', () => store.emptyTrash());

// Proxy Pool
ipcMain.handle('proxies:list', () => store.listProxies());
ipcMain.handle('proxies:add', (_e, lines) => store.addProxies(lines));
ipcMain.handle('proxies:checkItem', async (_e, id) => {
  const px = store.listProxies().find(p => p.id === id);
  if (!px) return null;
  const res = await checkProxy(px.raw);
  return store.updateProxy(id, {
    status: res.ok ? 'ok' : 'fail',
    ip: res.ip || '',
    country: res.country || '',
    countryCode: res.countryCode || '',
    timezone: res.timezone || '',
    latencyMs: res.latencyMs || null,
    exitLatencyMs: res.exitLatencyMs || null
  });
});
ipcMain.handle('proxies:delete', (_e, id) => store.deleteProxy(id));
ipcMain.handle('proxies:deleteFailed', () => store.deleteFailedProxies());
ipcMain.handle('proxies:testAll', async () => {
  const all = store.listProxies();
  const concurrency = 8;
  for (let i = 0; i < all.length; i += concurrency) {
    const batch = all.slice(i, i + concurrency);
    await Promise.all(batch.map(async (px) => {
      const res = await checkProxy(px.raw).catch((err) => ({ ok: false, error: err.message }));
      store.updateProxy(px.id, {
        status: res.ok ? 'ok' : 'fail',
        ip: res.ip || '',
        country: res.country || '',
        countryCode: res.countryCode || '',
        timezone: res.timezone || '',
        latencyMs: res.latencyMs || null,
        exitLatencyMs: res.exitLatencyMs || null
      });
    }));
  }
  return store.listProxies();
});
ipcMain.handle('proxy:check', (_e, rawProxy) => checkProxy(rawProxy));
ipcMain.handle('proxies:getUnused', () => store.getUnusedProxy());
ipcMain.handle('proxies:rotate', async (_e, { id, changeIpUrl }) => {
  let targetUrl = changeIpUrl || '';
  if (!targetUrl && id) {
    const px = store.listProxies().find(p => p.id === id);
    targetUrl = px?.changeIpUrl || '';
  }
  return rotateProxyIp(targetUrl);
});

// Extensions Pool & Catalog
ipcMain.handle('extensions:list', () => store.listExtensions());
ipcMain.handle('extensions:catalog', () => CATALOG_EXTENSIONS);
ipcMain.handle('extensions:installWebStore', async (_e, { idOrUrl, fallbackName }) => {
  const dataDir = getDataDir();
  const res = await installFromWebStore(dataDir, idOrUrl, fallbackName);
  return store.addExtension(res.path, res.name, { extId: res.extId, version: res.version, source: res.source });
});
ipcMain.handle('extensions:pickArchive', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Select .crx or .zip Extension',
    filters: [{ name: 'Extension Archive', extensions: ['crx', 'zip'] }],
    properties: ['openFile']
  });
  if (res.canceled || !res.filePaths.length) return null;
  const dataDir = getDataDir();
  const info = await installFromArchive(dataDir, res.filePaths[0]);
  return store.addExtension(info.path, info.name, { version: info.version, source: info.source });
});
ipcMain.handle('extensions:pickFolder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Unpacked Chrome Extension Folder',
    properties: ['openDirectory']
  });
  if (res.canceled || !res.filePaths.length) return null;
  return store.addExtension(res.filePaths[0]);
});
ipcMain.handle('extensions:toggle', (_e, id) => store.toggleExtension(id));
ipcMain.handle('extensions:delete', (_e, id) => store.deleteExtension(id));

// Browser Versions (Chrome, Brave, Edge, Firefox, Chrome for Testing)
ipcMain.handle('browsers:installed', async (_e, forceRefresh = false) => {
  const dataDir = getDataDir();
  return {
    installed: await detectInstalledBrowsersAsync(Boolean(forceRefresh)),
    downloaded: listDownloadedBuilds(dataDir)
  };
});
ipcMain.handle('browsers:available', () => fetchAvailableChromeBuilds());
ipcMain.handle('browsers:download', (_e, { version, url } = {}) => {
  const dataDir = getDataDir();
  const safeVersion = validateChromeVersion(version);
  return downloadChromeBuild(dataDir, safeVersion, url);
});
ipcMain.handle('browsers:installRecommended', () => installRecommendedChromium(getDataDir()));
ipcMain.handle('browsers:deleteBuild', (_e, version) => {
  const dataDir = getDataDir();
  const safeVersion = validateChromeVersion(version);
  return deleteChromeBuild(dataDir, safeVersion);
});

// Sync Groups & Run with Sync
ipcMain.handle('sync:groups', () => syncManager.listGroups());
ipcMain.handle('sync:createGroup', (_e, input) => syncManager.createGroup(input));
ipcMain.handle('sync:deleteGroup', (_e, id) => syncManager.deleteGroup(id));
ipcMain.handle('sync:status', () => syncManager.getStatus());
ipcMain.handle('sync:start', (_e, { profileIds, leaderId }) => {
  const workArea = screen.getPrimaryDisplay().workArea;
  return syncManager.startSync({ profileIds, leaderId, workArea });
});
ipcMain.handle('sync:stop', () => syncManager.stopSync());

// Warm-Up & Cookies
ipcMain.handle('warmup:status', () => warmupRunner.getStatus());
ipcMain.handle('warmup:start', (_e, opts) => {
  warmupRunner.start(opts).catch((err) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('warmup:progress', {
        running: false,
        message: `Warm-up error: ${err.message}`
      });
    }
  });
  return warmupRunner.getStatus();
});
ipcMain.handle('warmup:stop', () => {
  warmupRunner.stop();
  return warmupRunner.getStatus();
});

// Auto-Login Batch Runner (Facebook Cookie+2FA, Outlook OAuth2, Social)
ipcMain.handle('autologin:status', () => autoLoginRunner.getStatus());
ipcMain.handle('autologin:parse', (_e, { rawText, defaultPlatform }) => {
  const accounts = parseAccountBatch(rawText, defaultPlatform || 'auto');
  return {
    count: accounts.length,
    preview: accounts.slice(0, 20).map(a => ({
      username: a.username,
      platform: a.platform,
      has2fa: Boolean(a.twoFactorSecret),
      hasCookies: Boolean(a.cookies?.length),
      hasOAuth: Boolean(a.oauthRefreshToken)
    }))
  };
});
ipcMain.handle('autologin:start', (_e, opts = {}) => {
  const accounts = Array.isArray(opts.accounts)
    ? opts.accounts
    : parseAccountBatch(opts.rawText || '', opts.defaultPlatform || 'auto');
  const proxies = String(opts.proxiesText || '')
    .split(/\r?\n/)
    .map(s => s.trim())
    .filter(Boolean);
  autoLoginRunner.start({ ...opts, accounts, proxies }).catch((err) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('autologin:progress', {
        running: false,
        message: `Auto-Login error: ${err.message}`
      });
    }
  });
  return autoLoginRunner.getStatus();
});
ipcMain.handle('autologin:stop', () => {
  autoLoginRunner.stop();
  return autoLoginRunner.getStatus();
});
ipcMain.handle('autologin:totp', (_e, secret) => generateTotp(secret));

// Auto-Publish Multi-Platform Content Runner
ipcMain.handle('autopublish:status', () => autoPublisher.getStatus());
ipcMain.handle('autopublish:pickMedia', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Media Files (Video, Image, or Carousel Images)',
    filters: [
      { name: 'Media Files', extensions: ['mp4', 'mov', 'webm', 'mkv', 'png', 'jpg', 'jpeg', 'webp', 'gif'] }
    ],
    properties: ['openFile', 'multiSelections']
  });
  if (res.canceled) return [];
  return res.filePaths || [];
});
ipcMain.handle('autopublish:start', (_e, opts = {}) => {
  autoPublisher.start(opts).catch((err) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('autopublish:progress', {
        running: false,
        message: `Auto-Publish error: ${err.message}`
      });
    }
  });
  return autoPublisher.getStatus();
});
ipcMain.handle('autopublish:stop', () => {
  autoPublisher.stop();
  return autoPublisher.getStatus();
});

// Auto-DM Lead Magnet Runner
ipcMain.handle('autodm:status', () => autoDmRunner.getStatus());
ipcMain.handle('autodm:platforms', () => autoDmRunner.getPlatformCapabilities());
ipcMain.handle('autodm:history', () => autoDmRunner.getHistory(100));
ipcMain.handle('autodm:clearHistory', () => autoDmRunner.clearHistory());
ipcMain.handle('autodm:start', (_e, opts = {}) => {
  autoDmRunner.start(opts).catch((err) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('autodm:progress', {
        running: false,
        message: `Auto-DM error: ${err.message}`
      });
    }
  });
  return autoDmRunner.getStatus();
});
ipcMain.handle('autodm:stop', () => {
  autoDmRunner.stop();
  return autoDmRunner.getStatus();
});

ipcMain.handle('cookies:import', async (_e, { profileId, rawText }) => {
  const cookies = parseCookiesInput(rawText);
  if (!cookies.length) throw new Error('No valid cookies found (use JSON array or Netscape cookies.txt)');
  const entry = launcher.running.get(profileId);
  if (entry && entry.cdpPort) {
    await injectCookiesViaCdp(entry.cdpPort, cookies);
  } else {
    store.update(profileId, { pendingCookies: cookies });
  }
  return { count: cookies.length };
});

ipcMain.handle('cookies:export', async (_e, profileId) => {
  const entry = launcher.running.get(profileId);
  if (!entry || !entry.cdpPort) {
    throw new Error('Live cookie export requires launching this profile with Automation/CDP enabled (manual launches keep CDP off for maximum Google/platform stealth).');
  }
  return exportCookiesViaCdp(entry.cdpPort);
});

// Fingerprint & Settings & Local API
ipcMain.handle('fingerprint:generate', (_e, { osPreset, timezone, deviceId }) => generateFingerprint(osPreset, { timezone, deviceId }));
ipcMain.handle('fingerprint:alignGeo', (_e, { fingerprint, geo }) => alignFingerprintToGeo(fingerprint, geo));
ipcMain.handle('fingerprint:presets', () => ({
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
ipcMain.handle('settings:get', async () => ({
  ...store.settings,
  detectedBrowserPath: await findDefaultBrowserPathAsync('chromium', getDataDir())
}));
ipcMain.handle('settings:save', (_e, next) => store.saveSettings(next));
ipcMain.handle('localApi:info', () => {
  const info = apiServer.getInfo();
  const dataDir = getDataDir().replace(/\\/g, '/');
  const mcpConfig = app.isPackaged
    ? {
        command: process.execPath.replace(/\\/g, '/'),
        args: [path.join(process.resourcesPath, 'app.asar.unpacked', 'src', 'mcp', 'server.js').replace(/\\/g, '/')],
        env: { ELECTRON_RUN_AS_NODE: '1', ADB_DATA_DIR: dataDir }
      }
    : {
        command: 'node',
        args: [path.join(app.getAppPath(), 'src', 'mcp', 'server.js').replace(/\\/g, '/')],
        env: { ADB_DATA_DIR: dataDir }
      };
  return { ...info, dataDir, mcpConfig };
});
ipcMain.handle('localApi:toggle', async () => {
  if (apiServer.isRunning()) {
    const res = await apiServer.stop();
    store.saveSettings({ localApiEnabled: false });
    return res;
  }
  const info = await apiServer.start(store.settings.localApiPort);
  store.saveSettings({ localApiEnabled: true });
  return info;
});

// Cloud Sync (S3 / Cloudflare R2)
ipcMain.handle('cloud:test', (_e, cfg) => cloudSync.testConnection(cfg));
ipcMain.handle('cloud:push', (_e, profileId) => cloudSync.pushProfile(profileId));
ipcMain.handle('cloud:pull', (_e, profileId) => cloudSync.pullProfile(profileId));
ipcMain.handle('cloud:pullAll', () => cloudSync.pullAllFromCloud());

// Updates, Hot-Reload Selectors & Diagnostic Logs
ipcMain.handle('updater:status', () => updater.getStatus());
ipcMain.handle('updater:check', () => updater.checkForUpdates(store.settings.updateFeedUrl));
ipcMain.handle('updater:download', () => updater.downloadUpdate());
ipcMain.handle('updater:install', () => updater.quitAndInstall());
ipcMain.handle('selectors:sync', (_e, url) => selectorRegistry.syncFromUrl(url || store.settings.selectorSyncUrl));
ipcMain.handle('logs:read', () => ({ logPath: logger.logPath, recent: logger.readRecent(150) }));

// Scale Diagnostics, Cache Retention, Team Locks & Job Queue
ipcMain.handle('system:stats', () => ({
  resources: launcher.getResourceStats(),
  storage: store.getStorageStats()
}));
ipcMain.handle('system:pruneCache', (_e, maxAgeDays = 14) => {
  const safeDays = Math.max(0, Number.isFinite(Number(maxAgeDays)) ? Number(maxAgeDays) : 14);
  return store.pruneInactiveCaches({ maxAgeDays: safeDays, runningIds: new Set(launcher.getRunningIds()) });
});
ipcMain.handle('team:locks', () => ({ actor: teamManager.getActor(), items: teamManager.listLocks() }));
ipcMain.handle('team:unlock', (_e, profileId) => teamManager.releaseLock(profileId, { force: true }));
ipcMain.handle('team:audit', (_e, limit = 100) => teamManager.readAudit(limit));
ipcMain.handle('jobs:list', (_e, limit = 100) => jobQueue.listJobs(limit));
ipcMain.handle('jobs:enqueue', (_e, opts) => {
  const job = jobQueue.enqueue(opts);
  teamManager.recordAudit('job:enqueue', job.id, { type: job.type });
  return job;
});
ipcMain.handle('jobs:cancel', (_e, jobId) => jobQueue.cancel(jobId));
