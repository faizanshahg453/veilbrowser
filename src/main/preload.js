const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  if (typeof cb !== 'function') {
    throw new TypeError(`Listener for "${channel}" must be a function`);
  }
  const handler = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('api', {
  listProfiles: (query) => ipcRenderer.invoke('profiles:list', query),
  getProfile: (id) => ipcRenderer.invoke('profiles:get', id),
  createProfile: (input) => ipcRenderer.invoke('profiles:create', input),
  bulkCreateProfiles: (input) => ipcRenderer.invoke('profiles:bulkCreate', input),
  updateProfile: (id, patch) => ipcRenderer.invoke('profiles:update', { id, patch }),
  bulkUpdateProfiles: (ids, action) => ipcRenderer.invoke('profiles:bulkUpdate', { ids, action }),
  getProfileAccount: (id) => ipcRenderer.invoke('profiles:getAccount', id),
  setProfileAccount: (id, account) => ipcRenderer.invoke('profiles:setAccount', { id, account }),
  getProfileTotp: (id) => ipcRenderer.invoke('profiles:getTotp', id),
  cloneProfile: (id) => ipcRenderer.invoke('profiles:clone', id),
  deleteProfile: (id) => ipcRenderer.invoke('profiles:delete', id),
  launchProfile: (id) => ipcRenderer.invoke('profiles:launch', id),
  stopProfile: (id) => ipcRenderer.invoke('profiles:stop', id),
  stopAllProfiles: () => ipcRenderer.invoke('profiles:stopAll'),
  importProfiles: () => ipcRenderer.invoke('profiles:import'),

  createFolder: (name) => ipcRenderer.invoke('folders:create', name),
  deleteFolder: (name) => ipcRenderer.invoke('folders:delete', name),

  listTrash: () => ipcRenderer.invoke('trash:list'),
  restoreProfile: (id) => ipcRenderer.invoke('trash:restore', id),
  permanentDeleteProfile: (id) => ipcRenderer.invoke('trash:permanentDelete', id),
  emptyTrash: () => ipcRenderer.invoke('trash:empty'),

  listProxies: () => ipcRenderer.invoke('proxies:list'),
  addProxies: (lines) => ipcRenderer.invoke('proxies:add', lines),
  checkProxyPoolItem: (id) => ipcRenderer.invoke('proxies:checkItem', id),
  testAllProxies: () => ipcRenderer.invoke('proxies:testAll'),
  deleteFailedProxies: () => ipcRenderer.invoke('proxies:deleteFailed'),
  deleteProxyPoolItem: (id) => ipcRenderer.invoke('proxies:delete', id),
  checkProxy: (rawProxy) => ipcRenderer.invoke('proxy:check', rawProxy),
  getUnusedProxy: () => ipcRenderer.invoke('proxies:getUnused'),
  rotateProxyIp: (opts) => ipcRenderer.invoke('proxies:rotate', opts),

  listExtensions: () => ipcRenderer.invoke('extensions:list'),
  getExtensionCatalog: () => ipcRenderer.invoke('extensions:catalog'),
  installWebStoreExtension: (idOrUrl, fallbackName) => ipcRenderer.invoke('extensions:installWebStore', { idOrUrl, fallbackName }),
  pickExtensionArchive: () => ipcRenderer.invoke('extensions:pickArchive'),
  pickExtensionFolder: () => ipcRenderer.invoke('extensions:pickFolder'),
  toggleExtension: (id) => ipcRenderer.invoke('extensions:toggle', id),
  deleteExtension: (id) => ipcRenderer.invoke('extensions:delete', id),

  getInstalledBrowsers: (forceRefresh = false) => ipcRenderer.invoke('browsers:installed', Boolean(forceRefresh)),
  getAvailableChromeBuilds: () => ipcRenderer.invoke('browsers:available'),
  downloadChromeBuild: (version, url) => ipcRenderer.invoke('browsers:download', { version, url }),
  installRecommendedChromium: () => ipcRenderer.invoke('browsers:installRecommended'),
  deleteChromeBuild: (version) => ipcRenderer.invoke('browsers:deleteBuild', version),

  listSyncGroups: () => ipcRenderer.invoke('sync:groups'),
  createSyncGroup: (input) => ipcRenderer.invoke('sync:createGroup', input),
  deleteSyncGroup: (id) => ipcRenderer.invoke('sync:deleteGroup', id),
  getSyncStatus: () => ipcRenderer.invoke('sync:status'),
  startSync: (opts) => ipcRenderer.invoke('sync:start', opts),
  stopSync: () => ipcRenderer.invoke('sync:stop'),

  getWarmupStatus: () => ipcRenderer.invoke('warmup:status'),
  startWarmup: (opts) => ipcRenderer.invoke('warmup:start', opts),
  stopWarmup: () => ipcRenderer.invoke('warmup:stop'),
  onWarmupProgress: (cb) => subscribe('warmup:progress', cb),

  getAutoLoginStatus: () => ipcRenderer.invoke('autologin:status'),
  parseAccountBatch: (rawText, defaultPlatform) => ipcRenderer.invoke('autologin:parse', { rawText, defaultPlatform }),
  startAutoLogin: (opts) => ipcRenderer.invoke('autologin:start', opts),
  stopAutoLogin: () => ipcRenderer.invoke('autologin:stop'),
  generateTotp: (secret) => ipcRenderer.invoke('autologin:totp', secret),
  onAutoLoginProgress: (cb) => subscribe('autologin:progress', cb),

  getAutoPublishStatus: () => ipcRenderer.invoke('autopublish:status'),
  pickPublishMedia: () => ipcRenderer.invoke('autopublish:pickMedia'),
  startAutoPublish: (opts) => ipcRenderer.invoke('autopublish:start', opts),
  stopAutoPublish: () => ipcRenderer.invoke('autopublish:stop'),
  onAutoPublishProgress: (cb) => subscribe('autopublish:progress', cb),

  getAutoDmStatus: () => ipcRenderer.invoke('autodm:status'),
  getAutoDmPlatforms: () => ipcRenderer.invoke('autodm:platforms'),
  getAutoDmHistory: () => ipcRenderer.invoke('autodm:history'),
  clearAutoDmHistory: () => ipcRenderer.invoke('autodm:clearHistory'),
  startAutoDm: (opts) => ipcRenderer.invoke('autodm:start', opts),
  stopAutoDm: () => ipcRenderer.invoke('autodm:stop'),
  onAutoDmProgress: (cb) => subscribe('autodm:progress', cb),

  importCookies: (profileId, rawText) => ipcRenderer.invoke('cookies:import', { profileId, rawText }),
  exportCookies: (profileId) => ipcRenderer.invoke('cookies:export', profileId),

  generateFingerprint: (opts) => ipcRenderer.invoke('fingerprint:generate', opts),
  alignFingerprintToGeo: (fingerprint, geo) => ipcRenderer.invoke('fingerprint:alignGeo', { fingerprint, geo }),
  getPresets: () => ipcRenderer.invoke('fingerprint:presets'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (next) => ipcRenderer.invoke('settings:save', next),
  getLocalApiInfo: () => ipcRenderer.invoke('localApi:info'),
  toggleLocalApi: () => ipcRenderer.invoke('localApi:toggle'),
  testCloudSync: (cfg) => ipcRenderer.invoke('cloud:test', cfg),
  pushProfileToCloud: (id) => ipcRenderer.invoke('cloud:push', id),
  pullProfileFromCloud: (id) => ipcRenderer.invoke('cloud:pull', id),
  pullAllFromCloud: () => ipcRenderer.invoke('cloud:pullAll'),
  onProfileStatus: (cb) => subscribe('profile:status', cb),
  onProfilesChanged: (cb) => subscribe('profiles:changed', cb),

  getUpdaterStatus: () => ipcRenderer.invoke('updater:status'),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),
  onUpdaterStatus: (cb) => subscribe('updater:status', cb),
  syncSelectors: (url) => ipcRenderer.invoke('selectors:sync', url),
  readLogs: () => ipcRenderer.invoke('logs:read'),
  getSystemStats: () => ipcRenderer.invoke('system:stats'),
  pruneInactiveCaches: (maxAgeDays) => ipcRenderer.invoke('system:pruneCache', maxAgeDays),
  listTeamLocks: () => ipcRenderer.invoke('team:locks'),
  unlockProfile: (profileId) => ipcRenderer.invoke('team:unlock', profileId),
  readTeamAudit: (limit) => ipcRenderer.invoke('team:audit', limit),
  listJobs: (limit) => ipcRenderer.invoke('jobs:list', limit),
  enqueueJob: (opts) => ipcRenderer.invoke('jobs:enqueue', opts),
  cancelJob: (jobId) => ipcRenderer.invoke('jobs:cancel', jobId),
  onJobUpdate: (cb) => subscribe('jobs:update', cb)
});
