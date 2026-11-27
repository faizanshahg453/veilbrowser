const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');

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
    fs.writeFileSync(this.groupsPath, JSON.stringify(this.groups, null, 2), 'utf8');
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
    return new Promise((resolve, reject) => {
      http.get(`http://127.0.0.1:${port}/json`, (res) => {
        let data = '';
        res.on('data', d => (data += d));
        res.on('end', () => {
          try {
            const pages = JSON.parse(data).filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
            resolve(pages[0] || null);
          } catch (e) { reject(e); }
        });
      }).on('error', reject);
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

    for (let i = 0; i < ordered.length; i++) {
      const pid = ordered[i];
      const res = await this.launcher.launch(pid, {
        enableCdp: true,
        windowBounds: tiles[i],
        ignoreLimit: true
      });
      ports.set(pid, res?.cdpPort || 0);
    }

    this.activeSession = {
      leaderId: leader,
      followerIds: followers,
      ports,
      mirroredEvents: 0,
      pollTimer: null
    };

    // Connect CDP mirror loop (mirrors navigation URL & scroll/click hooks)
    setTimeout(() => this._attachCdpMirror().catch(() => {}), 2200);
    return this.getStatus();
  }

  async _attachCdpMirror() {
    if (!this.activeSession || typeof WebSocket === 'undefined') return;
    const { leaderId, followerIds, ports } = this.activeSession;

    let leaderTarget = null;
    try { leaderTarget = await this._fetchCdpTarget(ports.get(leaderId)); } catch { return; }
    if (!leaderTarget) return;

    const followerSockets = [];
    for (const fid of followerIds) {
      try {
        const ft = await this._fetchCdpTarget(ports.get(fid));
        if (ft) {
          const ws = new WebSocket(ft.webSocketDebuggerUrl);
          followerSockets.push(ws);
        }
      } catch (_) {}
    }

    let lastUrl = leaderTarget.url;
    this.activeSession.pollTimer = setInterval(async () => {
      if (!this.activeSession) return;
      try {
        const cur = await this._fetchCdpTarget(ports.get(leaderId));
        if (cur && cur.url && cur.url !== lastUrl && cur.url.startsWith('http')) {
          lastUrl = cur.url;
          this.activeSession.mirroredEvents++;
          const msg = JSON.stringify({ id: Date.now(), method: 'Page.navigate', params: { url: lastUrl } });
          for (const ws of followerSockets) {
            if (ws.readyState === 1) ws.send(msg);
          }
        }
      } catch (_) {}
    }, 900);

    this.activeSession.followerSockets = followerSockets;
  }

  async stopSync() {
    if (!this.activeSession) return { active: false };
    if (this.activeSession.pollTimer) clearInterval(this.activeSession.pollTimer);
    if (this.activeSession.followerSockets) {
      for (const ws of this.activeSession.followerSockets) {
        try { ws.close(); } catch (_) {}
      }
    }
    const allIds = [this.activeSession.leaderId, ...this.activeSession.followerIds];
    this.activeSession = null;
    await Promise.all(allIds.map(id => this.launcher.stop(id).catch(() => {})));
    return { active: false };
  }
}

module.exports = { SyncManager };
