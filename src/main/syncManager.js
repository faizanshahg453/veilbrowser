const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const { atomicWriteFileSync } = require('./securityUtils');

class SyncManager {
  constructor(baseDir, store, launcher) {
    this.baseDir = baseDir;
    this.store = store;
    this.launcher = launcher;
    this.groupsPath = path.join(baseDir, 'sync_groups.json');
    this.groups = this._loadGroups();
    this.activeSession = null;
  }

  _loadGroups() {
    if (!fs.existsSync(this.groupsPath)) return [];
    try { return JSON.parse(fs.readFileSync(this.groupsPath, 'utf8')) || []; } catch { return []; }
  }

  _saveGroups() {
    atomicWriteFileSync(this.groupsPath, JSON.stringify(this.groups, null, 2), 'utf8');
  }

  listGroups() { return this.groups; }

  createGroup({ name, profileIds = [], leaderId = '', layout = 'grid' }) {
    const cleanIds = Array.from(new Set(profileIds));
    const group = {
      id: `sg_${crypto.randomBytes(5).toString('hex')}`,
      name: String(name || 'Sync Group').trim(),
      profileIds: cleanIds,
      leaderId: leaderId || cleanIds[0] || '',
      layout,
      createdAt: new Date().toISOString()
    };
    this.groups.unshift(group);
    this._saveGroups();
    return group;
  }

  deleteGroup(id) {
    this.groups = this.groups.filter(g => g.id !== id);
    this._saveGroups();
    return true;
  }

  getStatus() {
    if (!this.activeSession) return { active: false };
    return {
      active: true,
      leaderId: this.activeSession.leaderId,
      followerIds: this.activeSession.followerIds,
      mirroredEvents: this.activeSession.mirroredEvents
    };
  }

  _computeTiles(count, workArea) {
    const cols = count <= 2 ? count : (count <= 4 ? 2 : 3);
    const rows = Math.ceil(count / cols);
    const w = Math.floor(workArea.width / cols);
    const h = Math.floor(workArea.height / rows);
    const tiles = [];
    for (let i = 0; i < count; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      tiles.push({
        x: workArea.x + col * w,
        y: workArea.y + row * h,
        width: w,
        height: h
      });
    }
    return tiles;
  }

  async _fetchCdpTarget(port) {
    if (!port || Number(port) <= 0) return null;
    return new Promise((resolve, reject) => {
      const req = http.get(`http://127.0.0.1:${port}/json`, { timeout: 3000 }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`CDP HTTP ${res.statusCode}`));
        }
        let data = '';
        res.on('data', d => (data += d));
        res.on('error', reject);
        res.on('end', () => {
          try {
            const pages = JSON.parse(data).filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
            resolve(pages[0] || null);
          } catch (e) { reject(e); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('CDP /json timed out')));
      req.on('error', reject);
    });
  }

  async startSync({ profileIds = [], leaderId = '', workArea = { x: 0, y: 0, width: 1920, height: 1040 } }) {
    await this.stopSync();
    const ids = Array.from(new Set(profileIds)).filter(Boolean);
    if (ids.length < 2) throw new Error('Select at least 2 profiles to Run with Sync');

    const leader = ids.includes(leaderId) ? leaderId : ids[0];
    const followers = ids.filter(id => id !== leader);
    const ordered = [leader, ...followers];
    const tiles = this._computeTiles(ordered.length, workArea);

    const ports = new Map();
    const launchedIds = [];
    try {
      for (let i = 0; i < ordered.length; i++) {
        const pid = ordered[i];
        const res = await this.launcher.launch(pid, {
          enableCdp: true,
          windowBounds: tiles[i],
          ignoreLimit: true
        });
        launchedIds.push(pid);
        ports.set(pid, res?.cdpPort || 0);
      }
    } catch (err) {
      await Promise.all(launchedIds.map(pid => this.launcher.stop(pid).catch(() => {})));
      throw err;
    }

    const session = {
      leaderId: leader,
      followerIds: followers,
      ports,
      mirroredEvents: 0,
      pollTimer: null,
      attachTimer: null,
      followerSockets: [],
      stopped: false
    };
    this.activeSession = session;

    session.attachTimer = setTimeout(() => {
      session.attachTimer = null;
      this._attachCdpMirror(session).catch(() => {});
    }, 2200);
    return this.getStatus();
  }

  async _attachCdpMirror(session = this.activeSession) {
    if (!session || session.stopped || this.activeSession !== session || typeof WebSocket === 'undefined') return;
    const { leaderId, followerIds, ports } = session;

    let leaderTarget = null;
    try { leaderTarget = await this._fetchCdpTarget(ports.get(leaderId)); } catch { return; }
    if (!leaderTarget || session.stopped || this.activeSession !== session) return;

    const followerSockets = [];
    for (const fid of followerIds) {
      if (session.stopped || this.activeSession !== session) break;
      try {
        const ft = await this._fetchCdpTarget(ports.get(fid));
        if (session.stopped || this.activeSession !== session) break;
        if (ft) {
          const ws = new WebSocket(ft.webSocketDebuggerUrl);
          ws.onerror = () => {};
          followerSockets.push(ws);
        }
      } catch (_) {}
    }

    if (session.stopped || this.activeSession !== session) {
      for (const ws of followerSockets) { try { ws.close(); } catch (_) {} }
      return;
    }

    session.followerSockets = followerSockets;
    let lastUrl = leaderTarget.url;

    const pollNext = async () => {
      if (session.stopped || this.activeSession !== session) return;
      try {
        const cur = await this._fetchCdpTarget(ports.get(leaderId));
        if (cur && cur.url && cur.url !== lastUrl && cur.url.startsWith('http')) {
          lastUrl = cur.url;
          session.mirroredEvents++;
          const msg = JSON.stringify({ id: Date.now(), method: 'Page.navigate', params: { url: lastUrl } });
          for (const ws of session.followerSockets) {
            if (ws.readyState === 1) ws.send(msg);
          }
        }
      } catch (_) {}
      if (!session.stopped && this.activeSession === session) {
        session.pollTimer = setTimeout(pollNext, 900);
      }
    };
    session.pollTimer = setTimeout(pollNext, 900);
  }

  async stopSync() {
    const session = this.activeSession;
    if (!session) return { active: false };
    session.stopped = true;
    this.activeSession = null;
    if (session.attachTimer) clearTimeout(session.attachTimer);
    if (session.pollTimer) clearTimeout(session.pollTimer);
    if (session.followerSockets) {
      for (const ws of session.followerSockets) {
        try { ws.close(); } catch (_) {}
      }
    }
    const allIds = [session.leaderId, ...session.followerIds];
    await Promise.all(allIds.map(id => this.launcher.stop(id).catch(() => {})));
    return { active: false };
  }
}

module.exports = { SyncManager };
