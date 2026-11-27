const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { generateFingerprint } = require('./fingerprintGenerator');

class ProfileStore {
  constructor(baseDir) {
    this.baseDir = baseDir;
    this.profilesDir = path.join(baseDir, 'profiles');
    this.indexPath = path.join(baseDir, 'profiles_index.json');
    this.foldersPath = path.join(baseDir, 'folders.json');
    this.proxiesPath = path.join(baseDir, 'proxies_pool.json');
    this.extensionsPath = path.join(baseDir, 'extensions_pool.json');
    this.settingsPath = path.join(baseDir, 'settings.json');

    fs.mkdirSync(this.profilesDir, { recursive: true });
    this.profiles = this._loadJson(this.indexPath, []);
    this.profileMap = new Map();
    this._searchCache = new Map();
    this._rebuildIndex();
    this.folders = this._loadJson(this.foldersPath, ['Ungrouped']);
    if (!this.folders.includes('Ungrouped')) this.folders.unshift('Ungrouped');
    this.proxies = this._loadJson(this.proxiesPath, []);
    this.extensions = this._loadJson(this.extensionsPath, []);
    this.settings = this._loadSettings();
  }

  _buildSearchString(p) {
    return [
      p.name,
      p.folder || p.group || '',
      (p.tags || []).join(' '),
      p.notes || '',
      p.proxy || '',
      p.fingerprint?.osLabel || ''
    ].join('\0').toLowerCase();
  }

  _rebuildIndex() {
    this.profileMap.clear();
    this._searchCache.clear();
    for (let i = 0; i < this.profiles.length; i++) {
      const p = this.profiles[i];
      this.profileMap.set(p.id, { item: p, index: i });
      this._searchCache.set(p.id, this._buildSearchString(p));
    }
  }

  _loadJson(filePath, fallback) {
    if (!fs.existsSync(filePath)) return fallback;
    try {
      const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return data ?? fallback;
    } catch { return fallback; }
  }

  _saveJson(filePath, data, pretty = false) {
    if (fs.existsSync(filePath)) {
      try { fs.copyFileSync(filePath, `${filePath}.bak`); } catch (_) {}
    }
    const tmp = `${filePath}.tmp`;
    const serialized = pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data);
    fs.writeFileSync(tmp, serialized, 'utf8');
    fs.renameSync(tmp, filePath);
  }

  _scheduleSaveIndex() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this._saveJson(this.indexPath, this.profiles);
    }, 800);
  }

  flushPendingSaves() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
      this._saveJson(this.indexPath, this.profiles);
    }
  }

  _loadSettings() {
    const isLowRamPc = os.totalmem() <= 4.5 * 1024 * 1024 * 1024;
    const defaults = {
      browserPath: '',
      defaultStartUrl: 'https://browserleaks.com/canvas',
      localApiEnabled: true,
      localApiPort: 45777,
      localApiToken: '',
      lowRamMode: isLowRamPc,
      autoCleanCache: true,
      maxConcurrentProfiles: isLowRamPc ? 2 : 0,
      cloudSyncEnabled: false,
      cloudSyncEndpoint: '',
      cloudSyncRegion: 'auto',
      cloudSyncBucket: '',
      cloudSyncAccessKey: '',
      cloudSyncSecretKey: '',
      cloudSyncPassword: '',
      cloudSyncAuto: true,
      autoCheckUpdates: true,
      updateFeedUrl: '',
      selectorSyncUrl: ''
    };
    const loaded = { ...defaults, ...this._loadJson(this.settingsPath, {}) };
    if (!loaded.localApiToken) {
      loaded.localApiToken = crypto.randomBytes(24).toString('hex');
      this._saveJson(this.settingsPath, loaded, true);
    }
    return loaded;
  }

  saveSettings(nextSettings) {
    this.settings = { ...this.settings, ...nextSettings };
    this._saveJson(this.settingsPath, this.settings, true);
    return this.settings;
  }

  getProfileDir(id) { return path.join(this.profilesDir, id); }
  getProfileJsonPath(id) { return path.join(this.profilesDir, id, 'profile.json'); }
  getUserDataDir(id) { return path.join(this.profilesDir, id, 'user_data'); }
  getExtensionDir(id) { return path.join(this.profilesDir, id, 'extension'); }

  _toSummary(profile) {
    const fp = profile.fingerprint || {};
    const { pendingCookies, ...rest } = profile;
    return {
      ...rest,
      fingerprint: {
        osPreset: fp.osPreset || 'windows11',
        osLabel: fp.osLabel || fp.osPreset || 'Unknown',
        timezone: fp.timezone || ''
      }
    };
  }

  _writeProfileDetail(id, profile) {
    const dir = this.getProfileDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const detail = {
      fingerprint: profile.fingerprint || null,
      pendingCookies: Array.isArray(profile.pendingCookies) ? profile.pendingCookies : []
    };
    fs.writeFileSync(this.getProfileJsonPath(id), JSON.stringify(detail), 'utf8');
  }

  _readProfileDetail(id) {
    const detailPath = this.getProfileJsonPath(id);
    if (!fs.existsSync(detailPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(detailPath, 'utf8'));
    } catch { return null; }
  }

  // --- Folders ---
  listFolders() {
    const active = this.profiles.filter(p => !p.deletedAt);
    return this.folders.map(name => ({
      name,
      count: active.filter(p => (p.folder || p.group || 'Ungrouped') === name).length
    }));
  }

  createFolder(name) {
    const clean = String(name || '').trim();
    if (!clean) return this.listFolders();
    if (!this.folders.includes(clean)) {
      this.folders.push(clean);
      this._saveJson(this.foldersPath, this.folders);
    }
    return this.listFolders();
  }

  deleteFolder(name) {
    if (name === 'Ungrouped') return this.listFolders();
    this.folders = this.folders.filter(f => f !== name);
    this.profiles.forEach(p => {
      if ((p.folder || p.group) === name) {
        p.folder = 'Ungrouped';
        p.group = 'Ungrouped';
      }
    });
    this._saveJson(this.foldersPath, this.folders);
    this._saveJson(this.indexPath, this.profiles);
    return this.listFolders();
  }

  // --- Profiles ---
  list({ search = '', folder = 'all', group = '', osFilter = 'all', statusFilter = 'all', runningIds = new Set(), page = 1, pageSize = 50 } = {}) {
    const targetFolder = group || folder;
    let filtered = this.profiles.filter(p => !p.deletedAt);

    if (targetFolder && targetFolder !== 'all') {
      filtered = filtered.filter(p => (p.folder || p.group || 'Ungrouped') === targetFolder);
    }
    if (osFilter && osFilter !== 'all') {
      filtered = filtered.filter(p => (p.fingerprint?.osPreset || '').startsWith(osFilter));
    }
    if (statusFilter === 'running') {
      filtered = filtered.filter(p => runningIds.has(p.id));
    } else if (statusFilter === 'stopped') {
      filtered = filtered.filter(p => !runningIds.has(p.id));
    }
    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      filtered = filtered.filter(p => (this._searchCache.get(p.id) || this._buildSearchString(p)).includes(q));
    }

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(Math.max(1, page), totalPages);
    const start = (safePage - 1) * pageSize;
    const items = filtered.slice(start, start + pageSize);

    const activeTotal = this.profiles.filter(p => !p.deletedAt).length;
    const trashCount = this.profiles.filter(p => Boolean(p.deletedAt)).length;

    return {
      items,
      total,
      activeTotal,
      trashCount,
      page: safePage,
      pageSize,
      totalPages,
      folders: this.listFolders(),
      groups: this.folders
    };
  }

  listTrash() {
    return this.profiles.filter(p => Boolean(p.deletedAt));
  }

  getById(id) {
    const entry = this.profileMap.get(id);
    const summary = entry ? entry.item : this.profiles.find(p => p.id === id);
    if (!summary) return null;
    const detail = this._readProfileDetail(id);
    if (!detail) return summary;
    return {
      ...summary,
      fingerprint: detail.fingerprint || summary.fingerprint,
      pendingCookies: detail.pendingCookies || summary.pendingCookies || []
    };
  }

  create(input = {}) {
    const id = input.id || `prof_${crypto.randomBytes(6).toString('hex')}`;
    const folder = input.folder || input.group || 'Ungrouped';
    if (!this.folders.includes(folder)) {
      this.folders.push(folder);
      this._saveJson(this.foldersPath, this.folders);
    }

    const fingerprint = input.fingerprint || generateFingerprint(input.osPreset || 'random', { timezone: input.timezone });
    const tags = Array.isArray(input.tags)
      ? input.tags
      : String(input.tags || '').split(',').map(s => s.trim()).filter(Boolean);

    const profile = {
      id,
      name: input.name || `Profile ${this.profiles.filter(p => !p.deletedAt).length + 1}`,
      folder,
      group: folder,
      platform: input.platform || '',
      browserEngine: input.browserEngine || 'chromium',
      browserBuildPath: input.browserBuildPath || '',
      extensionIds: Array.isArray(input.extensionIds)
        ? input.extensionIds
        : this.extensions.filter(e => e.enabled).map(e => e.id),
      statusLabel: input.statusLabel || '',
      tags,
      proxy: input.proxy || '',
      startUrl: input.startUrl || this.settings.defaultStartUrl,
      startupPages: Array.isArray(input.startupPages) ? input.startupPages : (input.startUrl ? [input.startUrl] : []),
      windowTitle: input.windowTitle || '',
      windowMode: input.windowMode || 'auto',
      pageZoom: Number(input.pageZoom) || 100,
      notes: input.notes || '',
      fingerprint,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      deletedAt: null
    };

    fs.mkdirSync(this.getUserDataDir(id), { recursive: true });
    fs.mkdirSync(this.getExtensionDir(id), { recursive: true });
    this._writeProfileDetail(id, profile);
    this.profiles.unshift(this._toSummary(profile));
    this._rebuildIndex();
    this._saveJson(this.indexPath, this.profiles);
    return profile;
  }

  bulkCreate({ count = 10, namePattern = 'Profile {n}', firstNumber = 1, prefix = '', folder = 'Ungrouped', group = '', osPreset = 'random', platform = '', statusLabel = '', proxies = [], startUrl = '', windowTitlePattern = '', tags = [], extensionIds } = {}) {
    const targetFolder = group || folder || 'Ungrouped';
    if (!this.folders.includes(targetFolder)) {
      this.folders.push(targetFolder);
      this._saveJson(this.foldersPath, this.folders);
    }

    const safeCount = Math.min(Math.max(1, Number(count) || 1), 1000);
    const startNum = Number(firstNumber) || 1;
    const pattern = prefix ? `${prefix} {n}` : (namePattern || 'Profile {n}');
    const created = [];
    const cleanTags = Array.isArray(tags)
      ? tags
      : String(tags || '').split(',').map(s => s.trim()).filter(Boolean);

    for (let i = 0; i < safeCount; i++) {
      const n = startNum + i;
      const id = `prof_${crypto.randomBytes(6).toString('hex')}`;
      const proxy = proxies.length ? proxies[i % proxies.length] : '';
      const resolvedName = pattern.includes('{n}') ? pattern.replace(/\{n\}/g, String(n)) : `${pattern} ${n}`;
      const resolvedTitle = windowTitlePattern ? windowTitlePattern.replace(/\{n\}/g, String(n)) : '';
      const profile = {
        id,
        name: resolvedName,
        folder: targetFolder,
        group: targetFolder,
        platform,
        browserEngine: 'chromium',
        browserBuildPath: '',
        extensionIds: Array.isArray(extensionIds)
          ? extensionIds
          : this.extensions.filter(e => e.enabled).map(e => e.id),
        statusLabel,
        tags: cleanTags,
        proxy,
        startUrl: startUrl || '',
        startupPages: startUrl ? [startUrl] : [],
        windowTitle: resolvedTitle,
        windowMode: 'auto',
        pageZoom: 100,
        notes: '',
        fingerprint: generateFingerprint(osPreset),
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
        deletedAt: null
      };
      fs.mkdirSync(this.getUserDataDir(id), { recursive: true });
      fs.mkdirSync(this.getExtensionDir(id), { recursive: true });
      this._writeProfileDetail(id, profile);
      created.push(profile);
    }

    const summaries = created.map(p => this._toSummary(p)).reverse();
    this.profiles = [...summaries, ...this.profiles];
    this._rebuildIndex();
    this._saveJson(this.indexPath, this.profiles);
    return created;
  }

  update(id, patch = {}, { deferSave = false } = {}) {
    const entry = this.profileMap.get(id);
    const idx = entry ? entry.index : this.profiles.findIndex(p => p.id === id);
    if (idx === -1) return null;

    const currentFull = this.getById(id);
    const next = { ...currentFull, ...patch, id };
    if (patch.folder || patch.group) {
      const f = patch.folder || patch.group;
      next.folder = f;
      next.group = f;
      if (!this.folders.includes(f)) {
        this.folders.push(f);
        this._saveJson(this.foldersPath, this.folders);
      }
    }
    if (typeof patch.tags === 'string') {
      next.tags = patch.tags.split(',').map(s => s.trim()).filter(Boolean);
    }

    if (patch.fingerprint !== undefined || patch.pendingCookies !== undefined || !fs.existsSync(this.getProfileJsonPath(id))) {
      this._writeProfileDetail(id, next);
    }
    const summary = this._toSummary(next);
    this.profiles[idx] = summary;
    this.profileMap.set(id, { item: summary, index: idx });
    this._searchCache.set(id, this._buildSearchString(summary));
    if (deferSave) this._scheduleSaveIndex();
    else this._saveJson(this.indexPath, this.profiles);
    return next;
  }

  clone(id) {
    const src = this.getById(id);
    if (!src) return null;
    const clonedFp = src.fingerprint
      ? { ...JSON.parse(JSON.stringify(src.fingerprint)), seed: crypto.randomBytes(4).readUInt32BE(0) }
      : undefined;
    return this.create({
      name: `${src.name} (Copy)`,
      folder: src.folder || src.group || 'Ungrouped',
      platform: src.platform || '',
      browserEngine: src.browserEngine || 'chromium',
      browserBuildPath: src.browserBuildPath || '',
      extensionIds: Array.isArray(src.extensionIds) ? [...src.extensionIds] : undefined,
      statusLabel: src.statusLabel || '',
      tags: [...(src.tags || [])],
      proxy: src.proxy,
      startUrl: src.startUrl,
      startupPages: Array.isArray(src.startupPages) ? [...src.startupPages] : undefined,
      windowTitle: src.windowTitle || '',
      windowMode: src.windowMode || 'auto',
      pageZoom: src.pageZoom || 100,
      notes: src.notes,
      fingerprint: clonedFp,
      osPreset: src.fingerprint?.osPreset || 'random'
    });
  }

  // Soft-delete to Recycle Bin
  delete(id) {
    const idx = this.profiles.findIndex(p => p.id === id);
    if (idx === -1) return false;
    this.profiles[idx].deletedAt = new Date().toISOString();
    this._saveJson(this.indexPath, this.profiles);
    return true;
  }

  restore(id) {
    const idx = this.profiles.findIndex(p => p.id === id);
    if (idx === -1) return false;
    this.profiles[idx].deletedAt = null;
    this._saveJson(this.indexPath, this.profiles);
    return true;
  }

  permanentDelete(id) {
    const entry = this.profileMap.get(id);
    const idx = entry ? entry.index : this.profiles.findIndex(p => p.id === id);
    if (idx === -1) return false;
    this.profiles.splice(idx, 1);
    this._rebuildIndex();
    this._saveJson(this.indexPath, this.profiles);
    const dir = this.getProfileDir(id);
    if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    return true;
  }

  emptyTrash() {
    const trashed = this.profiles.filter(p => Boolean(p.deletedAt));
    trashed.forEach(p => {
      const dir = this.getProfileDir(p.id);
      if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
    });
    this.profiles = this.profiles.filter(p => !p.deletedAt);
    this._rebuildIndex();
    this._saveJson(this.indexPath, this.profiles);
    return trashed.length;
  }

  // --- Proxy Pool ---
  listProxies() { return this.proxies; }

  addProxies(lines = []) {
    const added = [];
    for (const raw of lines) {
      const clean = String(raw || '').trim();
      if (!clean) continue;
      if (this.proxies.some(p => p.raw === clean)) continue;
      const item = {
        id: `px_${crypto.randomBytes(5).toString('hex')}`,
        raw: clean,
        status: 'untested',
        ip: '',
        country: '',
        countryCode: '',
        timezone: '',
        latencyMs: null,
        createdAt: new Date().toISOString()
      };
      this.proxies.unshift(item);
      added.push(item);
    }
    this._saveJson(this.proxiesPath, this.proxies);
    return added;
  }

  updateProxy(id, patch) {
    const idx = this.proxies.findIndex(p => p.id === id);
    if (idx === -1) return null;
    this.proxies[idx] = { ...this.proxies[idx], ...patch, id };
    this._saveJson(this.proxiesPath, this.proxies);
    return this.proxies[idx];
  }

  deleteProxy(id) {
    this.proxies = this.proxies.filter(p => p.id !== id);
    this._saveJson(this.proxiesPath, this.proxies);
    return true;
  }

  deleteFailedProxies() {
    const before = this.proxies.length;
    this.proxies = this.proxies.filter(p => p.status !== 'fail');
    this._saveJson(this.proxiesPath, this.proxies);
    return before - this.proxies.length;
  }

  // --- Extensions Pool ---
  listExtensions() { return this.extensions; }

  addExtension(dirPath, customName = '', meta = {}) {
    const cleanPath = String(dirPath || '').trim();
    if (!cleanPath || !fs.existsSync(cleanPath)) {
      throw new Error('Extension folder does not exist');
    }
    let name = customName || path.basename(cleanPath);
    let version = meta.version || '1.0.0';
    const manifestPath = path.join(cleanPath, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      try {
        const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (m.name && !m.name.startsWith('__MSG_')) name = m.name;
        if (m.version) version = m.version;
      } catch (_) {}
    }
    const item = {
      id: meta.extId || `ext_${crypto.randomBytes(5).toString('hex')}`,
      name,
      version,
      source: meta.source || 'Folder',
      path: cleanPath,
      enabled: true,
      createdAt: new Date().toISOString()
    };
    this.extensions = this.extensions.filter(e => e.id !== item.id);
    this.extensions.unshift(item);
    this._saveJson(this.extensionsPath, this.extensions);
    return item;
  }

  toggleExtension(id) {
    const idx = this.extensions.findIndex(e => e.id === id);
    if (idx === -1) return null;
    this.extensions[idx].enabled = !this.extensions[idx].enabled;
    this._saveJson(this.extensionsPath, this.extensions);
    return this.extensions[idx];
  }

  deleteExtension(id) {
    this.extensions = this.extensions.filter(e => e.id !== id);
    this._saveJson(this.extensionsPath, this.extensions);
    return true;
  }

  // --- Import / Export ---
  importProfiles(items = []) {
    const created = [];
    for (const item of items) {
      created.push(this.create({
        name: item.name,
        folder: item.folder || item.group || 'Ungrouped',
        tags: item.tags || [],
        proxy: item.proxy || '',
        startUrl: item.startUrl || '',
        notes: item.notes || '',
        osPreset: item.osPreset || 'random'
      }));
    }
    return created;
  }
}

module.exports = { ProfileStore };
