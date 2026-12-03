const fs = require('fs');
const path = require('path');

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
      const tmp = `${this.locksPath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.locks), 'utf8');
      fs.renameSync(tmp, this.locksPath);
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
    if (!fs.existsSync(this.auditPath)) return [];
    try {
      const lines = fs.readFileSync(this.auditPath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
      return lines.slice(-Math.max(1, limit)).reverse().map(l => {
        try { return JSON.parse(l); } catch { return null; }
      }).filter(Boolean);
    } catch { return []; }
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

  async acquireLock(profileId) {
    this.assertPermission('launch');
    this._pruneExpiredLocks();
    const actor = this.getActor();
    const leaseMs = Math.max(1, Number(this.store?.settings?.lockLeaseMinutes) || 30) * 60000;
    const now = Date.now();

    const localExisting = this.locks[profileId];
    if (localExisting && localExisting.ownerId !== actor.id) {
      throw new Error(`Profile "${profileId}" is currently locked by ${localExisting.ownerName} until ${localExisting.expiresAt}`);
    }

    if (this.cloudSync && this.store?.settings?.cloudSyncEnabled) {
      const remoteKey = `locks/${profileId}.lock.json`;
      const remote = await this.cloudSync.getJson(remoteKey).catch(() => null);
      if (remote && remote.ownerId !== actor.id && new Date(remote.expiresAt).getTime() > now) {
        throw new Error(`Profile "${profileId}" is locked in Cloud Workspace by ${remote.ownerName}`);
      }
      const lock = {
        profileId,
        ownerId: actor.id,
        ownerName: actor.name,
        acquiredAt: new Date(now).toISOString(),
        expiresAt: new Date(now + leaseMs).toISOString()
      };
      await this.cloudSync.putJson(remoteKey, lock).catch(() => {});
      this.locks[profileId] = lock;
      this._saveLocks();
      this.recordAudit('lock:acquire', profileId, { cloud: true });
      return lock;
    }

    const lock = {
      profileId,
      ownerId: actor.id,
      ownerName: actor.name,
      acquiredAt: new Date(now).toISOString(),
      expiresAt: new Date(now + leaseMs).toISOString()
    };
    this.locks[profileId] = lock;
    this._saveLocks();
    return lock;
  }

  async releaseLock(profileId, { force = false } = {}) {
    if (force) this.assertPermission('unlock');
    const actor = this.getActor();
    const existing = this.locks[profileId];
    if (existing && !force && existing.ownerId !== actor.id) {
      throw new Error(`Cannot release lock held by ${existing.ownerName}`);
    }
    delete this.locks[profileId];
    this._saveLocks();
    if (this.cloudSync && this.store?.settings?.cloudSyncEnabled) {
      await this.cloudSync.deleteKey(`locks/${profileId}.lock.json`).catch(() => {});
    }
    if (force) this.recordAudit('lock:force_release', profileId);
    return { ok: true, profileId };
  }
}

module.exports = { TeamManager, ROLE_PERMISSIONS };
