const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');

class SelectorRegistry {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'platform_selectors.json');
    this.overrides = this._load();
  }

  _load() {
    if (!fs.existsSync(this.filePath)) {
      return { login: {}, publish: {}, dm: {} };
    }
    try {
      const data = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      return {
        login: data.login || {},
        publish: data.publish || {},
        dm: data.dm || {}
      };
    } catch {
      return { login: {}, publish: {}, dm: {} };
    }
  }

  _save() {
    fs.mkdirSync(this.dataDir, { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.overrides, null, 2), 'utf8');
    fs.renameSync(tmp, this.filePath);
  }

  reload() {
    this.overrides = this._load();
    return this.overrides;
  }

  getStrategy(kind, platform, defaults = {}) {
    const base = defaults[platform] || {};
    const custom = this.overrides?.[kind]?.[platform] || {};
    return { ...base, ...custom };
  }

  setOverride(kind, platform, patch = {}) {
    if (!['login', 'publish', 'dm'].includes(kind)) {
      throw new Error(`Invalid selector kind: ${kind}`);
    }
    if (!this.overrides[kind]) this.overrides[kind] = {};
    this.overrides[kind][platform] = {
      ...(this.overrides[kind][platform] || {}),
      ...patch
    };
    this._save();
    return this.overrides[kind][platform];
  }

  async syncFromUrl(url) {
    const client = String(url).startsWith('https:') ? https : http;
    const raw = await new Promise((resolve, reject) => {
      client.get(url, { timeout: 10000 }, (res) => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
        let body = '';
        res.on('data', d => (body += d));
        res.on('end', () => resolve(body));
      }).on('error', reject);
    });
    const parsed = JSON.parse(raw);
    this.overrides = {
      login: { ...this.overrides.login, ...(parsed.login || {}) },
      publish: { ...this.overrides.publish, ...(parsed.publish || {}) },
      dm: { ...this.overrides.dm, ...(parsed.dm || {}) }
    };
    this._save();
    return this.overrides;
  }
}

module.exports = { SelectorRegistry };
