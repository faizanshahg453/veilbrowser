const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { generateFingerprint } = require('./fingerprintGenerator');
const { encryptSecret, decryptSecret } = require('./vaultCrypto');
const { generateTotp } = require('./totp');
const { validateSafeId, resolveContainedPath, atomicWriteFileSync, atomicWriteFileAsync } = require('./securityUtils');

function getRemovableCachePaths(udd) {
  if (!udd) return [];
  return [
    path.join(udd, 'Default', 'Cache'),
    path.join(udd, 'Default', 'Code Cache'),
    path.join(udd, 'Default', 'GPUCache'),
    path.join(udd, 'Default', 'DawnGraphiteCache'),
    path.join(udd, 'Default', 'DawnWebGPUCache'),
    path.join(udd, 'Default', 'Shared Dictionary'),
    path.join(udd, 'Default', 'Service Worker', 'CacheStorage'),
    path.join(udd, 'Default', 'Service Worker', 'ScriptCache'),
    path.join(udd, 'GrShaderCache'),
    path.join(udd, 'ShaderCache'),
    path.join(udd, 'GraphiteDawnCache'),
    path.join(udd, 'Crashpad'),
    path.join(udd, 'BrowserMetrics'),
    path.join(udd, 'component_crx_cache'),
    path.join(udd, 'optimization_guide_model_store'),
    path.join(udd, 'WasmTtsEngine'),
    path.join(udd, 'OnDeviceHeadSuggestModel'),
    path.join(udd, 'Subresource Filter'),
    path.join(udd, 'Safe Browsing'),
    path.join(udd, 'ZxcvbnData'),
    path.join(udd, 'CertificateRevocation'),
    path.join(udd, 'PKIMetadata'),
    path.join(udd, 'Crowd Deny'),
    path.join(udd, 'MEIPreload'),
    path.join(udd, 'FirstPartySetsPreloaded'),
    path.join(udd, 'PrivacySandboxAttestationsPreloaded'),
    path.join(udd, 'TpcdMetadata'),
    path.join(udd, 'hyphen-data'),
    path.join(udd, 'pnacl')
  ];
}

class ProfileStore {
  constructor(baseDir) {
    this.baseDir = baseDir;
    this.profilesDir = path.join(baseDir, 'profiles');
    this.indexPath = path.join(baseDir, 'profiles_index.json');
    this.walPath = path.join(baseDir, 'profiles_wal.ndjson');
    this.foldersPath = path.join(baseDir, 'folders.json');
    this.proxiesPath = path.join(baseDir, 'proxies_pool.json');
    this.extensionsPath = path.join(baseDir, 'extensions_pool.json');
    this.settingsPath = path.join(baseDir, 'settings.json');

    fs.mkdirSync(this.profilesDir, { recursive: true });
    this.profiles = this._loadJson(this.indexPath, []);
    this.profileMap = new Map();
    this._searchCache = new Map();
    this._walDirty = false;
    this._walSeq = 0;
    this._compacting = false;
    this._rebuildIndex();
    this._replayWal();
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
    const serialized = pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data);
    atomicWriteFileSync(filePath, serialized, 'utf8');
    if (filePath === this.indexPath) {
      if (this._saveTimer) {
        clearTimeout(this._saveTimer);
        this._saveTimer = null;
      }
      this._walSeq++;
      this._walDirty = false;
      try { if (fs.existsSync(this.walPath)) fs.unlinkSync(this.walPath); } catch (_) {}
    }
  }

  _replayWal() {
    if (!fs.existsSync(this.walPath)) return;
    let raw = '';
    try {
      raw = fs.readFileSync(this.walPath, 'utf8');
    } catch { return; }
    if (!raw.trim()) return;
    const lines = raw.split(/\r?\n/);
    let replayed = 0;
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        if (rec.op === 'prepend' && rec.summary?.id) {
          const existing = this.profileMap.get(rec.summary.id);
          if (existing) {
            this.profiles[existing.index] = rec.summary;
          } else {
            this.profiles.unshift(rec.summary);
            this._rebuildIndex();
          }
          replayed++;
        } else if (rec.op === 'upsert' && rec.summary?.id) {
          const existing = this.profileMap.get(rec.summary.id);
          if (existing) {
            this.profiles[existing.index] = rec.summary;
            this.profileMap.set(rec.summary.id, { item: rec.summary, index: existing.index });
            this._searchCache.set(rec.summary.id, this._buildSearchString(rec.summary));
          } else {
            this.profiles.unshift(rec.summary);
            this._rebuildIndex();
          }
          replayed++;
        } else if (rec.op === 'remove' && rec.id) {
          const existing = this.profileMap.get(rec.id);
          if (existing) {
            this.profiles.splice(existing.index, 1);
            this._rebuildIndex();
          }
          replayed++;
        }
      } catch (_) {}
    }
    if (replayed > 0) {
      this._rebuildIndex();
      this._saveJson(this.indexPath, this.profiles);
      try { fs.unlinkSync(this.walPath); } catch (_) {}
    }
  }

  _appendWal(record) {
    try {
      this._walSeq++;
      fs.appendFileSync(this.walPath, JSON.stringify(record) + '\n', 'utf8');
      this._walDirty = true;
      this._scheduleSaveIndex();
    } catch (_) {
      this._saveJson(this.indexPath, this.profiles);
    }
  }

  _scheduleSaveIndex() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      this._compactIndexAsync();
    }, 1200);
  }

  async _compactIndexAsync() {
    if (this._compacting || !this._walDirty) return;
    this._compacting = true;
    let needsFollowUp = false;
    try {
      const seqBefore = this._walSeq;
      const snapshot = JSON.stringify(this.profiles);
      if (fs.existsSync(this.indexPath)) {
        try { await fs.promises.copyFile(this.indexPath, `${this.indexPath}.bak`); } catch (_) {}
      }
      await atomicWriteFileAsync(this.indexPath, snapshot, 'utf8');
      // Only truncate WAL if no newer WAL records arrived while compacting
      if (this._walSeq === seqBefore) {
        this._walDirty = false;
        if (fs.existsSync(this.walPath)) {
          try { await fs.promises.truncate(this.walPath, 0); } catch (_) {}
        }
      } else {
        needsFollowUp = true;
      }
    } catch (_) {
    } finally {
      this._compacting = false;
      if (needsFollowUp) {
        this._scheduleSaveIndex();
      }
    }
  }

  flushPendingSaves() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    if (this._walDirty || fs.existsSync(this.walPath)) {
      this._saveJson(this.indexPath, this.profiles);
    }
  }

  _serializeSettingsForDisk(settings) {
    const out = { ...settings };
    for (const secretField of ['cloudSyncSecretKey', 'cloudSyncPassword']) {
      if (out[secretField]) {
        try { out[secretField] = encryptSecret(this.baseDir, out[secretField]); } catch (_) {}
      }
    }
    return out;
  }

  _decryptSettingsFromDisk(loaded) {
    const out = { ...loaded };
    for (const secretField of ['cloudSyncSecretKey', 'cloudSyncPassword']) {
      if (out[secretField]) {
        try { out[secretField] = decryptSecret(this.baseDir, out[secretField]); } catch { out[secretField] = ''; }
      }
    }
    return out;
  }

  _loadSettings() {
    const isLowRamPc = os.totalmem() <= 4.5 * 1024 * 1024 * 1024;
    const defaults = {
      browserPath: '',
      defaultStartUrl: 'https://browserleaks.com/canvas',
      defaultTimezone: 'auto',
      localApiEnabled: true,
      localApiPort: 45777,
      localApiToken: '',
      lowRamMode: isLowRamPc,
      autoCleanCache: true,
      autoThrottleRam: true,
      maxConcurrentProfiles: isLowRamPc ? 2 : 0,
      cloudSyncEnabled: false,
      cloudSyncEndpoint: '',
      cloudSyncRegion: 'auto',
      cloudSyncBucket: '',
      cloudSyncAccessKey: '',
      cloudSyncSecretKey: '',
      cloudSyncPassword: '',
      cloudSyncAuto: true,
      teamMemberId: '',
      teamMemberName: os.hostname() || 'Operator',
      teamRole: 'admin',
      lockLeaseMinutes: 30,
      autoCheckUpdates: true,
      updateFeedUrl: '',
      selectorSyncUrl: ''
    };
    const rawLoaded = this._loadJson(this.settingsPath, {});
    const loaded = { ...defaults, ...this._decryptSettingsFromDisk(rawLoaded) };
    let needsPersist = false;
    if (!loaded.localApiToken) {
      loaded.localApiToken = crypto.randomBytes(24).toString('hex');
      needsPersist = true;
    }
    if (!loaded.teamMemberId) {
      loaded.teamMemberId = `usr_${crypto.randomBytes(6).toString('hex')}`;
      needsPersist = true;
    }
    if (needsPersist) {
      this._saveJson(this.settingsPath, this._serializeSettingsForDisk(loaded), true);
    }
    return loaded;
  }

  saveSettings(nextSettings) {
    this.settings = { ...this.settings, ...nextSettings };
    this._saveJson(this.settingsPath, this._serializeSettingsForDisk(this.settings), true);
    return this.settings;
  }

  getProfileDir(id) {
    const safeId = validateSafeId(id, 'profileId');
    return resolveContainedPath(this.profilesDir, safeId);
  }
  getProfileJsonPath(id) { return path.join(this.getProfileDir(id), 'profile.json'); }
  getUserDataDir(id) { return path.join(this.getProfileDir(id), 'user_data'); }
  getExtensionDir(id) { return path.join(this.getProfileDir(id), 'extension'); }

  _toSummary(profile) {
    const fp = profile.fingerprint || {};
    const { pendingCookies, accountVault, ...rest } = profile;
    return {
      ...rest,
      hasAccountVault: Boolean(accountVault && (accountVault.email || accountVault.username || accountVault.totpSecretEnc)),
      fingerprint: {
        osPreset: fp.osPreset || 'windows11',
        osLabel: fp.osLabel || fp.osPreset || 'Unknown',
        deviceProfileId: fp.deviceProfileId || '',
        deviceLabel: fp.deviceLabel || '',
        timezone: fp.timezone || ''
      }
    };
  }

  _writeProfileDetail(id, profile) {
    const dir = this.getProfileDir(id);
    fs.mkdirSync(dir, { recursive: true });
    const detail = {
      fingerprint: profile.fingerprint || null,
      pendingCookies: Array.isArray(profile.pendingCookies) ? profile.pendingCookies : [],
      accountVault: profile.accountVault || null
    };
    atomicWriteFileSync(this.getProfileJsonPath(id), JSON.stringify(detail), 'utf8');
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
    const counts = new Map();
    for (let i = 0; i < this.profiles.length; i++) {
      const p = this.profiles[i];
      if (p.deletedAt) continue;
      const fname = p.folder || p.group || 'Ungrouped';
      counts.set(fname, (counts.get(fname) || 0) + 1);
    }
    return this.folders.map(name => ({
      name,
      count: counts.get(name) || 0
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
    const hasFolder = Boolean(targetFolder && targetFolder !== 'all');
    const hasOs = Boolean(osFilter && osFilter !== 'all');
    const q = search && search.trim() ? search.trim().toLowerCase() : '';

    let activeTotal = 0;
    let trashCount = 0;
    const folderCounts = new Map();
    const filtered = [];

    for (let i = 0; i < this.profiles.length; i++) {
      const p = this.profiles[i];
      if (p.deletedAt) {
        trashCount++;
        continue;
      }
      activeTotal++;
      const fname = p.folder || p.group || 'Ungrouped';
      folderCounts.set(fname, (folderCounts.get(fname) || 0) + 1);

      if (hasFolder && fname !== targetFolder) continue;
      if (hasOs && !(p.fingerprint?.osPreset || '').startsWith(osFilter)) continue;
      if (statusFilter === 'running' && !runningIds.has(p.id)) continue;
      if (statusFilter === 'stopped' && runningIds.has(p.id)) continue;
      if (q && !(this._searchCache.get(p.id) || this._buildSearchString(p)).includes(q)) continue;
      filtered.push(p);
    }

    const safePageSize = Math.min(Math.max(1, Number(pageSize) || 50), 1000);
    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / safePageSize));
    const safePage = Math.min(Math.max(1, Number(page) || 1), totalPages);
    const start = (safePage - 1) * safePageSize;
    const items = filtered.slice(start, start + safePageSize);

    return {
      items,
      total,
      activeTotal,
      trashCount,
      page: safePage,
      pageSize: safePageSize,
      totalPages,
      folders: this.folders.map(name => ({ name, count: folderCounts.get(name) || 0 })),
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
      pendingCookies: detail.pendingCookies || summary.pendingCookies || [],
      accountVault: detail.accountVault || null
    };
  }

  create(input = {}) {
    const id = input.id !== undefined
      ? validateSafeId(input.id, 'profileId')
      : `prof_${crypto.randomBytes(6).toString('hex')}`;
    const folder = input.folder || input.group || 'Ungrouped';
    if (!this.folders.includes(folder)) {
      this.folders.push(folder);
      this._saveJson(this.foldersPath, this.folders);
    }

    const defaultTz = (this.settings.defaultTimezone && this.settings.defaultTimezone !== 'auto')
      ? this.settings.defaultTimezone
      : undefined;
    const fingerprint = input.fingerprint || generateFingerprint(input.osPreset || 'random', { timezone: input.timezone || defaultTz, deviceId: input.deviceId });
    const tags = Array.isArray(input.tags)
      ? input.tags
      : String(input.tags || '').split(',').map(s => s.trim()).filter(Boolean);

    const autoMatch = input.autoMatchProxy !== undefined
      ? Boolean(input.autoMatchProxy)
      : (!defaultTz);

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
      autoMatchProxy: autoMatch,
      timezonePinned: Boolean(input.timezonePinned),
      startUrl: input.startUrl || this.settings.defaultStartUrl,
      startupPages: Array.isArray(input.startupPages) ? input.startupPages : (input.startUrl ? [input.startUrl] : []),
      windowTitle: input.windowTitle || '',
      windowMode: input.windowMode || 'auto',
      pageZoom: Number(input.pageZoom) || 100,
      restoreLastSession: Boolean(input.restoreLastSession),
      bookmarks: Array.isArray(input.bookmarks) ? input.bookmarks : [],
      badgeText: typeof input.badgeText === 'string' ? input.badgeText.trim() : '',
      badgeColor: typeof input.badgeColor === 'string' ? input.badgeColor.trim() : '',
      notes: input.notes || '',
      fingerprint,
      accountVault: input.accountVault || null,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      deletedAt: null
    };

    fs.mkdirSync(this.getUserDataDir(id), { recursive: true });
    fs.mkdirSync(this.getExtensionDir(id), { recursive: true });
    this._writeProfileDetail(id, profile);
    const summary = this._toSummary(profile);
    this.profiles.unshift(summary);
    this._rebuildIndex();
    this._appendWal({ op: 'prepend', summary });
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

    const needsDetailRead = patch.fingerprint !== undefined || patch.pendingCookies !== undefined || patch.accountVault !== undefined;
    const currentBase = needsDetailRead ? this.getById(id) : this.profiles[idx];
    const next = { ...currentBase, ...patch, id };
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

    if (needsDetailRead) {
      this._writeProfileDetail(id, next);
    }
    const summary = this._toSummary(next);
    this.profiles[idx] = summary;
    this.profileMap.set(id, { item: summary, index: idx });
    this._searchCache.set(id, this._buildSearchString(summary));
    this._appendWal({ op: 'upsert', summary });
    if (!deferSave) {
      // WAL already makes the update crash-safe in O(1); async compaction runs via _scheduleSaveIndex
    }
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
      autoMatchProxy: src.autoMatchProxy !== undefined ? Boolean(src.autoMatchProxy) : true,
      timezonePinned: Boolean(src.timezonePinned),
      startUrl: src.startUrl,
      startupPages: Array.isArray(src.startupPages) ? [...src.startupPages] : undefined,
      windowTitle: src.windowTitle || '',
      windowMode: src.windowMode || 'auto',
      pageZoom: src.pageZoom || 100,
      restoreLastSession: Boolean(src.restoreLastSession),
      bookmarks: Array.isArray(src.bookmarks) ? src.bookmarks.map(b => ({ ...b })) : [],
      badgeText: src.badgeText || '',
      badgeColor: src.badgeColor || '',
      notes: src.notes,
      fingerprint: clonedFp,
      osPreset: src.fingerprint?.osPreset || 'random'
    });
  }

  // Soft-delete to Recycle Bin
  delete(id) {
    const entry = this.profileMap.get(id);
    const idx = entry ? entry.index : this.profiles.findIndex(p => p.id === id);
    if (idx === -1) return false;
    this.profiles[idx].deletedAt = new Date().toISOString();
    this._appendWal({ op: 'upsert', summary: this.profiles[idx] });
    return true;
  }

  restore(id) {
    const entry = this.profileMap.get(id);
    const idx = entry ? entry.index : this.profiles.findIndex(p => p.id === id);
    if (idx === -1) return false;
    this.profiles[idx].deletedAt = null;
    this._appendWal({ op: 'upsert', summary: this.profiles[idx] });
    return true;
  }

  permanentDelete(id) {
    const entry = this.profileMap.get(id);
    const idx = entry ? entry.index : this.profiles.findIndex(p => p.id === id);
    if (idx === -1) return false;
    this.profiles.splice(idx, 1);
    this._rebuildIndex();
    this._appendWal({ op: 'remove', id });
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
    const looksLikeProxyEndpoint = (s) => /^(https?|socks[45]?):\/\//i.test(s) || /^[\w.-]+:\d{2,5}(:|$)/i.test(s);
    for (const entry of lines) {
      let clean = '';
      let changeIpUrl = '';
      let name = '';
      let externalId = '';
      if (entry && typeof entry === 'object') {
        clean = String(entry.raw || entry.proxy || '').trim();
        changeIpUrl = String(entry.changeIpUrl || '').trim();
        name = String(entry.name || entry.customName || '').trim();
        externalId = String(entry.externalId || '').trim();
      } else {
        const str = String(entry || '').trim();
        const parts = str.split('|').map(s => s.trim()).filter(Boolean);
        if (parts.length >= 2 && !looksLikeProxyEndpoint(parts[0]) && looksLikeProxyEndpoint(parts[1])) {
          name = parts[0];
          clean = parts[1];
          changeIpUrl = parts[2] || '';
        } else if (parts.length >= 2 && /^https?:\/\//i.test(parts[1])) {
          clean = parts[0];
          changeIpUrl = parts[1];
          name = parts[2] || '';
        } else {
          clean = str;
        }
      }
      if (!clean) continue;
      if (externalId && this.proxies.some(p => p.externalId === externalId)) continue;
      if (this.proxies.some(p => p.raw === clean && (p.name || '') === name)) continue;
      const item = {
        id: `px_${crypto.randomBytes(5).toString('hex')}`,
        name,
        ...(externalId ? { externalId } : {}),
        raw: clean,
        changeIpUrl,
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

  getUnusedProxy() {
    const used = new Set(this.profiles.filter(p => !p.deletedAt && p.proxy).map(p => p.proxy.trim()));
    const available = this.proxies.filter(px => !used.has(px.raw.trim()));
    return available.find(px => px.status === 'ok') || available.find(px => px.status !== 'fail') || available[0] || null;
  }

  // --- Bulk Profile Operations ---
  bulkUpdate(ids = [], action = {}) {
    const targetIds = Array.from(new Set(ids)).filter(Boolean);
    if (!targetIds.length) return { updated: 0, profiles: [] };
    const { type } = action;
    const updated = [];

    let unusedQueue = [];
    if (type === 'assignProxies' && action.mode === 'unused') {
      const used = new Set(this.profiles.filter(p => !p.deletedAt && p.proxy).map(p => p.proxy.trim()));
      const okPool = this.proxies.filter(px => !used.has(px.raw.trim()) && px.status === 'ok');
      const otherPool = this.proxies.filter(px => !used.has(px.raw.trim()) && px.status !== 'fail' && px.status !== 'ok');
      unusedQueue = [...okPool, ...otherPool];
    }

    for (let i = 0; i < targetIds.length; i++) {
      const id = targetIds[i];
      const existing = type === 'refreshFingerprint' ? this.getById(id) : this.profileMap.get(id)?.item;
      if (!existing) continue;
      let patch = null;

      if (type === 'moveFolder' && action.folder) {
        patch = { folder: String(action.folder).trim(), group: String(action.folder).trim() };
      } else if (type === 'addTags') {
        const add = Array.isArray(action.tags) ? action.tags : String(action.tags || '').split(',').map(s => s.trim()).filter(Boolean);
        patch = { tags: Array.from(new Set([...(existing.tags || []), ...add])) };
      } else if (type === 'removeTags') {
        const rem = new Set(Array.isArray(action.tags) ? action.tags : String(action.tags || '').split(',').map(s => s.trim()).filter(Boolean));
        patch = { tags: (existing.tags || []).filter(t => !rem.has(t)) };
      } else if (type === 'refreshFingerprint') {
        const curFp = existing.fingerprint || {};
        const nextFp = generateFingerprint(action.osPreset || curFp.osPreset || 'random', {
          timezone: curFp.timezone || undefined,
          deviceId: action.deviceId || undefined
        });
        if (curFp.locale) nextFp.locale = curFp.locale;
        if (Array.isArray(curFp.languages) && curFp.languages.length) nextFp.languages = curFp.languages;
        if (curFp.geolocation) nextFp.geolocation = curFp.geolocation;
        patch = { fingerprint: nextFp };
      } else if (type === 'assignProxies') {
        if (action.mode === 'unused') {
          if (unusedQueue.length) {
            const picked = unusedQueue.shift();
            patch = { proxy: picked.raw };
          }
        } else if (Array.isArray(action.proxies) && action.proxies.length) {
          patch = { proxy: String(action.proxies[i % action.proxies.length]).trim() };
        } else if (typeof action.proxy === 'string') {
          patch = { proxy: action.proxy.trim() };
        }
      } else if (type === 'setRestoreTabs') {
        patch = { restoreLastSession: Boolean(action.restoreLastSession) };
      } else if (type === 'setBookmarks' && Array.isArray(action.bookmarks)) {
        patch = { bookmarks: action.bookmarks };
      } else if (type === 'setBadge') {
        patch = {
          ...(action.badgeText !== undefined ? { badgeText: String(action.badgeText || '').trim() } : {}),
          ...(action.badgeColor !== undefined ? { badgeColor: String(action.badgeColor || '').trim() } : {})
        };
      }

      if (patch) {
        const res = this.update(id, patch, { deferSave: true });
        if (res) updated.push(res);
      }
    }
    this._scheduleSaveIndex();
    return { updated: updated.length, ids: updated.map(p => p.id) };
  }

  // --- Encrypted Per-Profile Account & 2FA Vault ---
  setProfileAccount(id, account = {}) {
    const prof = this.getById(id);
    if (!prof) return null;
    const prev = prof.accountVault || {};
    const passwordEnc = account.password !== undefined
      ? (account.password ? encryptSecret(this.baseDir, account.password) : '')
      : (prev.passwordEnc || '');
    const totpSecretEnc = account.totpSecret !== undefined
      ? (account.totpSecret ? encryptSecret(this.baseDir, account.totpSecret) : '')
      : (prev.totpSecretEnc || '');
    const nextVault = {
      email: account.email !== undefined ? String(account.email).trim() : (prev.email || ''),
      username: account.username !== undefined ? String(account.username).trim() : (prev.username || ''),
      passwordEnc,
      totpSecretEnc,
      updatedAt: new Date().toISOString()
    };
    this.update(id, { accountVault: nextVault });
    return this.getProfileAccount(id);
  }

  getProfileAccount(id) {
    const prof = this.getById(id);
    if (!prof) return null;
    const v = prof.accountVault || {};
    let password = '';
    let totpSecret = '';
    try { if (v.passwordEnc) password = decryptSecret(this.baseDir, v.passwordEnc); } catch (_) {}
    try { if (v.totpSecretEnc) totpSecret = decryptSecret(this.baseDir, v.totpSecretEnc); } catch (_) {}
    return {
      profileId: id,
      email: v.email || '',
      username: v.username || '',
      hasPassword: Boolean(v.passwordEnc),
      password,
      hasTotp: Boolean(v.totpSecretEnc),
      totpSecret,
      updatedAt: v.updatedAt || null
    };
  }

  getProfileTotp(id) {
    const acct = this.getProfileAccount(id);
    if (!acct) throw new Error(`Profile not found: ${id}`);
    if (!acct.totpSecret) throw new Error('No 2FA / TOTP secret configured for this profile');
    const code = generateTotp(acct.totpSecret);
    const remainingSeconds = 30 - (Math.floor(Date.now() / 1000) % 30);
    return { profileId: id, code, remainingSeconds };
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

  // --- Import / Export & Cache Retention ---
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

  _dirSizeBytes(dir) {
    if (!fs.existsSync(dir)) return 0;
    let total = 0;
    try {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const ent of entries) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) total += this._dirSizeBytes(full);
        else {
          try { total += fs.statSync(full).size; } catch (_) {}
        }
      }
    } catch (_) {}
    return total;
  }

  pruneInactiveCaches({ maxAgeDays = 14, runningIds = new Set() } = {}) {
    const cutoff = Date.now() - Math.max(0, Number(maxAgeDays) || 0) * 86400000;
    let cleanedProfiles = 0;
    let freedBytes = 0;
    for (const p of this.profiles) {
      if (runningIds.has(p.id)) continue;
      const last = p.lastUsedAt ? new Date(p.lastUsedAt).getTime() : 0;
      if (maxAgeDays > 0 && last > cutoff) continue;
      const udd = this.getUserDataDir(p.id);
      if (!fs.existsSync(udd)) continue;
      const cacheDirs = getRemovableCachePaths(udd);
      let removedAny = false;
      for (const d of cacheDirs) {
        if (fs.existsSync(d)) {
          freedBytes += this._dirSizeBytes(d);
          try { fs.rmSync(d, { recursive: true, force: true }); removedAny = true; } catch (_) {}
        }
      }
      if (removedAny) cleanedProfiles++;
    }
    return { cleanedProfiles, freedBytes, freedMb: Number((freedBytes / (1024 * 1024)).toFixed(2)) };
  }

  getStorageStats() {
    let activeCount = 0;
    let trashCount = 0;
    for (const p of this.profiles) {
      if (p.deletedAt) trashCount++;
      else activeCount++;
    }
    return {
      activeCount,
      trashCount,
      totalCount: this.profiles.length,
      foldersCount: this.folders.length,
      walDirty: Boolean(this._walDirty),
      walExists: fs.existsSync(this.walPath)
    };
  }
}

module.exports = { ProfileStore, getRemovableCachePaths };
