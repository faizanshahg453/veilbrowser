const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const {
  UNSAFE_OBJECT_KEYS,
  validateRemoteUrl,
  sanitizePlainObject,
  atomicWriteFileSync
} = require('./securityUtils');

const ALLOWED_KINDS = ['login', 'publish', 'dm'];
const URL_STRATEGY_FIELDS = new Set(['loginUrl', 'composeUrl', 'notificationsUrl', 'dmComposeUrl']);
const MAX_SELECTOR_BYTES = 1024 * 1024; // 1 MB

function sanitizeStrategyPatch(patch, baseStrategy = null) {
  const clean = sanitizePlainObject(patch);
  const out = {};
  for (const [k, v] of Object.entries(clean)) {
    if (URL_STRATEGY_FIELDS.has(k)) {
      if (typeof v !== 'string' || !v.trim()) continue;
      let parsed;
      try {
        parsed = new URL(v.trim());
      } catch {
        continue;
      }
      if (parsed.protocol !== 'https:') continue;
      // Prevent remote override feeds from hijacking login/DM targets to an unrelated phishing host
      if (baseStrategy && baseStrategy[k]) {
        try {
          const baseHost = new URL(baseStrategy[k]).hostname.toLowerCase();
          const newHost = parsed.hostname.toLowerCase();
          if (newHost !== baseHost && !newHost.endsWith('.' + baseHost)) {
            continue;
          }
        } catch {
          continue;
        }
      }
      out[k] = parsed.toString();
      continue;
    }
    if (typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number') {
      out[k] = v;
    } else if (Array.isArray(v) && v.every((item) => typeof item === 'string')) {
      out[k] = [...v];
    }
  }
  return out;
}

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
      const out = { login: {}, publish: {}, dm: {} };
      for (const kind of ALLOWED_KINDS) {
        const rawGroup = sanitizePlainObject(data?.[kind]);
        for (const [platform, patch] of Object.entries(rawGroup)) {
          if (!UNSAFE_OBJECT_KEYS.has(platform)) {
            out[kind][platform] = sanitizeStrategyPatch(patch);
          }
        }
      }
      return out;
    } catch {
      return { login: {}, publish: {}, dm: {} };
    }
  }

  _save() {
    atomicWriteFileSync(this.filePath, JSON.stringify(this.overrides, null, 2), 'utf8');
  }

  reload() {
    this.overrides = this._load();
    return this.overrides;
  }

  getStrategy(kind, platform, defaults = {}) {
    const base = defaults[platform] || {};
    const rawCustom = !UNSAFE_OBJECT_KEYS.has(platform) ? (this.overrides?.[kind]?.[platform] || {}) : {};
    const custom = sanitizeStrategyPatch(rawCustom, base);
    return { ...base, ...custom };
  }

  setOverride(kind, platform, patch = {}) {
    if (!ALLOWED_KINDS.includes(kind)) {
      throw new Error(`Invalid selector kind: ${kind}`);
    }
    const platKey = String(platform || '').trim();
    if (!platKey || UNSAFE_OBJECT_KEYS.has(platKey)) {
      throw new Error(`Invalid platform key: ${platKey}`);
    }
    if (!this.overrides[kind]) this.overrides[kind] = {};
    this.overrides[kind][platKey] = {
      ...(this.overrides[kind][platKey] || {}),
      ...sanitizeStrategyPatch(patch)
    };
    this._save();
    return this.overrides[kind][platKey];
  }

  async syncFromUrl(url) {
    const parsedUrl = validateRemoteUrl(url, { allowHttpLoopback: true });
    const client = parsedUrl.protocol === 'https:' ? https : http;
    const raw = await new Promise((resolve, reject) => {
      const req = client.get(parsedUrl.toString(), { timeout: 10000 }, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        const chunks = [];
        let total = 0;
        res.on('data', (d) => {
          total += d.length;
          if (total > MAX_SELECTOR_BYTES) {
            res.destroy();
            return reject(new Error('Selector registry payload exceeds 1 MB limit'));
          }
          chunks.push(d);
        });
        res.on('error', reject);
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      });
      req.on('timeout', () => req.destroy(new Error('Selector sync request timed out')));
      req.on('error', reject);
    });

    const parsed = JSON.parse(raw);
    for (const kind of ALLOWED_KINDS) {
      const incoming = sanitizePlainObject(parsed?.[kind]);
      const nextGroup = { ...(this.overrides[kind] || {}) };
      for (const [platform, patch] of Object.entries(incoming)) {
        if (!UNSAFE_OBJECT_KEYS.has(platform)) {
          nextGroup[platform] = {
            ...(nextGroup[platform] || {}),
            ...sanitizeStrategyPatch(patch)
          };
        }
      }
      this.overrides[kind] = nextGroup;
    }
    this._save();
    return this.overrides;
  }
}

module.exports = { SelectorRegistry };
