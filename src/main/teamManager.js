const fs = require('fs');
const path = require('path');
const { validateSafeId, atomicWriteFileSync } = require('./securityUtils');

const ROLE_PERMISSIONS = {
  admin: new Set(['read', 'launch', 'edit', 'create', 'delete', 'sync', 'settings', 'unlock']),
  operator: new Set(['read', 'launch', 'edit', 'create', 'sync']),
  viewer: new Set(['read'])
};

class TeamManager {
  constructor(baseDir, store, cloudSync = null) {
    this.baseDir = baseDir;
    this.store = store;
    this.cloudSync = cloudSync;
    this.locksPath = path.join(baseDir, 'profile_locks.json');
    this.auditPath = path.join(baseDir, 'audit_log.ndjson');
    this.locks = this._loadLocks();
    this._lockQueues = new Map();
  }

  _loadLocks() {
    if (!fs.existsSync(this.locksPath)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.locksPath, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch { return {}; }
  }

  _saveLocks() {
    try {
      atomicWriteFileSync(this.locksPath, JSON.stringify(this.locks), 'utf8');
    } catch (_) {}
  }

  getActor() {
    const s = this.store?.settings || {};
    return {
      id: s.teamMemberId || 'local',
      name: s.teamMemberName || 'Operator',
      role: ROLE_PERMISSIONS[s.teamRole] ? s.teamRole : 'admin'
    };
  }

  hasPermission(permission) {
    const actor = this.getActor();
    const set = ROLE_PERMISSIONS[actor.role] || ROLE_PERMISSIONS.admin;
    return set.has(permission);
  }

  assertPermission(permission) {
    if (!this.hasPermission(permission)) {
      const actor = this.getActor();
      throw new Error(`Permission denied for role "${actor.role}" (requires "${permission}")`);
    }
  }

  recordAudit(action, targetId = '', meta = {}) {
    const actor = this.getActor();
    const entry = {
      ts: new Date().toISOString(),
      actorId: actor.id,
      actorName: actor.name,
      role: actor.role,
      action,
      targetId: targetId || '',
      meta
    };
    try {
      fs.mkdirSync(path.dirname(this.auditPath), { recursive: true });
      if (fs.existsSync(this.auditPath)) {
        const st = fs.statSync(this.auditPath);
        if (st.size > 5 * 1024 * 1024) {
          const rot = `${this.auditPath}.1`;
          if (fs.existsSync(rot)) fs.unlinkSync(rot);
          fs.renameSync(this.auditPath, rot);
        }
      }
      fs.appendFileSync(this.auditPath, JSON.stringify(entry) + '\n', 'utf8');
    } catch (_) {}
    return entry;
  }

  readAudit(limit = 100) {
    const cap = Math.max(1, Number(limit) || 100);
    const parseLines = (filePath) => {
      if (!fs.existsSync(filePath)) return [];
      try {
        return fs.readFileSync(filePath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
      } catch {
        return [];
      }
    };
    const currentLines = parseLines(this.auditPath);
    let combined = currentLines;
    if (combined.length < cap) {
      const prevLines = parseLines(`${this.auditPath}.1`);
      if (prevLines.length) {
        combined = prevLines.concat(currentLines);
      }
    }
    return combined.slice(-cap).reverse().map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }).filter(Boolean);
  }

  _pruneExpiredLocks() {
    const now = Date.now();
    let changed = false;
    for (const [pid, lock] of Object.entries(this.locks)) {
      if (!lock || (lock.expiresAt && new Date(lock.expiresAt).getTime() <= now)) {
        delete this.locks[pid];
        changed = true;
      }
    }
    if (changed) this._saveLocks();
  }

  listLocks() {
    this._pruneExpiredLocks();
    return Object.values(this.locks);
  }

  getLock(profileId) {
    this._pruneExpiredLocks();
    return this.locks[profileId] || null;
  }

  async _withProfileMutex(profileId, fn) {
    const prev = this._lockQueues.get(profileId) || Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => {});
    this._lockQueues.set(profileId, tail);
    try {
      return await next;
    } finally {
      if (this._lockQueues.get(profileId) === tail) {
        this._lockQueues.delete(profileId);
      }
    }
  }

  async acquireLock(profileId) {
    const safeId = validateSafeId(profileId, 'profileId');
    this.assertPermission('launch');

    return this._withProfileMutex(safeId, async () => {
      this._pruneExpiredLocks();
      const actor = this.getActor();
      const leaseMs = Math.max(1, Number(this.store?.settings?.lockLeaseMinutes) || 30) * 60000;
      const now = Date.now();

      const localExisting = this.locks[safeId];
      if (localExisting && localExisting.ownerId !== actor.id) {
        throw new Error(`Profile "${safeId}" is currently locked by ${localExisting.ownerName} until ${localExisting.expiresAt}`);
      }

      const lock = {
        profileId: safeId,
        ownerId: actor.id,
        ownerName: actor.name,
        acquiredAt: new Date(now).toISOString(),
        expiresAt: new Date(now + leaseMs).toISOString()
      };

      if (this.cloudSync && this.store?.settings?.cloudSyncEnabled) {
        const remoteKey = `locks/${safeId}.lock.json`;
        const remote = await this.cloudSync.getJson(remoteKey);
        if (remote && remote.ownerId !== actor.id && new Date(remote.expiresAt).getTime() > now) {
          throw new Error(`Profile "${safeId}" is locked in Cloud Workspace by ${remote.ownerName}`);
        }
        await this.cloudSync.putJson(remoteKey, lock);
        this.locks[safeId] = lock;
        this._saveLocks();
        this.recordAudit('lock:acquire', safeId, { cloud: true });
        return lock;
      }

      this.locks[safeId] = lock;
      this._saveLocks();
      this.recordAudit('lock:acquire', safeId, { cloud: false });
      return lock;
    });
  }

  async releaseLock(profileId, { force = false } = {}) {
    const safeId = validateSafeId(profileId, 'profileId');
    if (force) this.assertPermission('unlock');

    return this._withProfileMutex(safeId, async () => {
      const actor = this.getActor();
      const existing = this.locks[safeId];
      if (existing && !force && existing.ownerId !== actor.id) {
        throw new Error(`Cannot release lock held by ${existing.ownerName}`);
      }
      delete this.locks[safeId];
      this._saveLocks();
      if (this.cloudSync && this.store?.settings?.cloudSyncEnabled) {
        await this.cloudSync.deleteKey(`locks/${safeId}.lock.json`).catch(() => {});
      }
      if (force) this.recordAudit('lock:force_release', safeId);
      return { ok: true, profileId: safeId };
    });
  }
}

module.exports = { TeamManager, ROLE_PERMISSIONS };
