const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { promisify } = require('util');
const { zipDir, unzipBufferAsync } = require('./zipUtil');
const { SAFE_ID_RE, validateSafeId, validateRemoteUrl, sanitizePlainObject } = require('./securityUtils');

const scryptAsync = promisify(crypto.scrypt);
const MAGIC = Buffer.from('ADB1', 'ascii');
const MAX_S3_RESPONSE_BYTES = 256 * 1024 * 1024;
const SAFE_SYNC_PROFILE_KEYS = new Set([
  'name', 'notes', 'tags', 'folder', 'platform', 'statusLabel',
  'startUrl', 'startupPages', 'osPreset', 'engine', 'proxy', 'autoMatchProxy',
  'fingerprint', 'badgeText', 'badgeColor', 'createdAt', 'lastUsedAt',
  'accountVault', 'pendingCookies'
]);

const SESSION_ITEMS = [
  'Cookies',
  'Cookies-journal',
  'Cookies-wal',
  'Cookies-shm',
  path.join('Network', 'Cookies'),
  path.join('Network', 'Cookies-journal'),
  path.join('Network', 'Cookies-wal'),
  path.join('Network', 'Cookies-shm'),
  'Preferences',
  'Secure Preferences',
  'Login Data',
  'Login Data-journal',
  'Login Data-wal',
  'Login Data-shm',
  'Web Data',
  'Web Data-journal',
  'Web Data-wal',
  'Web Data-shm',
  'Local Storage',
  'IndexedDB',
  'Session Storage',
  'Extension State'
];

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function decodeXmlText(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function sanitizeSyncedProfileMeta(raw) {
  const clean = sanitizePlainObject(raw);
  const out = {};
  for (const [k, v] of Object.entries(clean)) {
    if (SAFE_SYNC_PROFILE_KEYS.has(k)) {
      out[k] = v;
    }
  }
  return out;
}

function encryptBuffer(plainBuf, password) {
  if (!password) return plainBuf;
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(password, salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, salt, iv, tag, encrypted]);
}

function decryptBuffer(buf, password) {
  if (buf.length >= 4 && buf.subarray(0, 4).equals(MAGIC)) {
    if (!password) throw new Error('Cloud archive is encrypted. Enter your Encryption Password in Settings.');
    if (buf.length < 48) throw new Error('Corrupt encrypted cloud archive');
    const salt = buf.subarray(4, 20);
    const iv = buf.subarray(20, 32);
    const tag = buf.subarray(32, 48);
    const ciphertext = buf.subarray(48);
    const key = crypto.scryptSync(password, salt, 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }
  if (password) {
    throw new Error('Rejected unencrypted cloud archive while Encryption Password is configured');
  }
  return buf;
}

async function encryptBufferAsync(plainBuf, password) {
  if (!password) throw new Error('Encryption Password is required before uploading profile sessions to Cloud Sync');
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = await scryptAsync(password, salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, salt, iv, tag, encrypted]);
}

async function decryptBufferAsync(buf, password) {
  if (buf.length >= 4 && buf.subarray(0, 4).equals(MAGIC)) {
    if (!password) throw new Error('Cloud archive is encrypted. Enter your Encryption Password in Settings.');
    if (buf.length < 48) throw new Error('Corrupt encrypted cloud archive');
    const salt = buf.subarray(4, 20);
    const iv = buf.subarray(20, 32);
    const tag = buf.subarray(32, 48);
    const ciphertext = buf.subarray(48);
    const key = await scryptAsync(password, salt, 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }
  if (password) {
    throw new Error('Rejected unencrypted cloud archive while Encryption Password is configured');
  }
  return buf;
}

function encodeS3Path(p) {
  return p.split('/').map(seg => encodeURIComponent(seg)).join('/');
}

function s3Request(cfg, { method = 'GET', key = '', query = '', body = Buffer.alloc(0) }) {
  const endpoint = String(cfg.endpoint || '').trim().replace(/\/+$/, '');
  const bucket = String(cfg.bucket || '').trim();
  const region = String(cfg.region || 'auto').trim() || 'auto';
  const accessKey = String(cfg.accessKey || '').trim();
  const secretKey = String(cfg.secretKey || '').trim();

  if (!endpoint || !bucket || !accessKey || !secretKey) {
    return Promise.reject(new Error('Cloud Sync is not configured (Endpoint, Bucket, Access Key, and Secret Key required).'));
  }

  let u;
  try {
    u = validateRemoteUrl(endpoint, { allowHttpLoopback: true });
  } catch (err) {
    return Promise.reject(err);
  }

  const cleanKey = key.replace(/^\/+/, '');
  const basePath = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '');
  const canonicalUri = encodeS3Path(`${basePath}/${bucket}${cleanKey ? '/' + cleanKey : ''}`);
  const canonicalQuery = query || '';

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(body);

  const hostHeader = u.host;
  const canonicalHeaders =
    `host:${hostHeader}\n` +
    `x-amz-content-sha256:${payloadHash}\n` +
    `x-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join('\n');

  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    sha256Hex(canonicalRequest)
  ].join('\n');

  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, 's3');
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  const reqPath = canonicalQuery ? `${canonicalUri}?${canonicalQuery}` : canonicalUri;
  const transport = u.protocol === 'http:' ? http : https;

  return new Promise((resolve, reject) => {
    const req = transport.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'http:' ? 80 : 443),
      method,
      path: reqPath,
      headers: {
        Host: hostHeader,
        'x-amz-date': amzDate,
        'x-amz-content-sha256': payloadHash,
        Authorization: authorization,
        ...(body.length ? { 'Content-Length': body.length } : {})
      },
      timeout: 30000
    }, (res) => {
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total > MAX_S3_RESPONSE_BYTES) {
          res.destroy();
          return reject(new Error('Cloud response exceeds maximum allowed size'));
        }
        chunks.push(c);
      });
      res.on('error', reject);
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (res.statusCode >= 200 && res.statusCode < 300) {
          resolve({ status: res.statusCode, body: buf });
        } else {
          const msg = buf.toString('utf8').slice(0, 300);
          reject(new Error(`S3/R2 HTTP ${res.statusCode}: ${msg || 'Request failed'}`));
        }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Cloud request timed out')); });
    req.on('error', reject);
    if (body.length) req.write(body);
    req.end();
  });
}

async function copyEntryAsync(src, dest) {
  const stat = await fs.promises.stat(src);
  if (stat.isDirectory()) {
    await fs.promises.cp(src, dest, { recursive: true, force: true });
  } else {
    await fs.promises.mkdir(path.dirname(dest), { recursive: true });
    await fs.promises.copyFile(src, dest);
  }
}

class CloudSyncManager {
  constructor(store) {
    this.store = store;
  }

  _getConfig() {
    const s = this.store.settings || {};
    return {
      enabled: Boolean(s.cloudSyncEnabled),
      endpoint: s.cloudSyncEndpoint || '',
      region: s.cloudSyncRegion || 'auto',
      bucket: s.cloudSyncBucket || '',
      accessKey: s.cloudSyncAccessKey || '',
      secretKey: s.cloudSyncSecretKey || '',
      password: s.cloudSyncPassword || ''
    };
  }

  async testConnection(overrideCfg = null) {
    const cfg = overrideCfg || this._getConfig();
    const res = await s3Request(cfg, { method: 'GET', query: 'list-type=2&max-keys=1' });
    return { ok: true, status: res.status };
  }

  async listCloudProfileIds() {
    const cfg = this._getConfig();
    const ids = [];
    let continuationToken = '';
    for (let page = 0; page < 100; page++) {
      const query = continuationToken
        ? `continuation-token=${encodeURIComponent(continuationToken)}&list-type=2&prefix=profiles%2F`
        : 'list-type=2&prefix=profiles%2F';
      const res = await s3Request(cfg, { method: 'GET', query });
      const xml = res.body.toString('utf8');
      const re = /<Key>profiles\/([^<]+)\.adb<\/Key>/g;
      let m;
      while ((m = re.exec(xml)) !== null) {
        const candidate = decodeXmlText(m[1]).trim();
        if (SAFE_ID_RE.test(candidate)) {
          ids.push(candidate);
        }
      }
      const truncated = /<IsTruncated>\s*true\s*<\/IsTruncated>/i.test(xml);
      const nextMatch = xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/);
      if (!truncated || !nextMatch) break;
      continuationToken = decodeXmlText(nextMatch[1]);
    }
    return ids;
  }

  async pushProfile(profileId) {
    const safeId = validateSafeId(profileId, 'profileId');
    const cfg = this._getConfig();
    const profile = this.store.getById(safeId);
    if (!profile) throw new Error(`Profile not found: ${safeId}`);

    const tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'adb-push-'));
    try {
      const stageDir = path.join(tmpRoot, 'stage');
      await fs.promises.mkdir(stageDir, { recursive: true });
      await fs.promises.writeFile(path.join(stageDir, 'meta.json'), JSON.stringify(profile), 'utf8');

      const defaultSrc = path.join(this.store.getUserDataDir(safeId), 'Default');
      if (fs.existsSync(defaultSrc)) {
        const defaultDest = path.join(stageDir, 'user_data', 'Default');
        for (const rel of SESSION_ITEMS) {
          const srcItem = path.join(defaultSrc, rel);
          if (fs.existsSync(srcItem)) {
            await copyEntryAsync(srcItem, path.join(defaultDest, rel));
          }
        }
      }

      const zipPath = path.join(tmpRoot, 'profile.zip');
      zipDir(stageDir, zipPath);
      const rawZip = await fs.promises.readFile(zipPath);
      const payload = await encryptBufferAsync(rawZip, cfg.password);

      await s3Request(cfg, {
        method: 'PUT',
        key: `profiles/${safeId}.adb`,
        body: payload
      });
      return { ok: true, profileId: safeId, bytes: payload.length };
    } finally {
      await fs.promises.rm(tmpRoot, { recursive: true, force: true });
    }
  }

  async pullProfile(profileId) {
    const safeId = validateSafeId(profileId, 'profileId');
    const cfg = this._getConfig();
    const res = await s3Request(cfg, { method: 'GET', key: `profiles/${safeId}.adb` });
    const zipBuf = await decryptBufferAsync(res.body, cfg.password);

    const tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'adb-pull-'));
    try {
      const extractDir = path.join(tmpRoot, 'extracted');
      await unzipBufferAsync(zipBuf, extractDir);

      const metaPath = path.join(extractDir, 'meta.json');
      if (!fs.existsSync(metaPath)) throw new Error('Invalid cloud archive: missing meta.json');
      const rawMeta = JSON.parse(await fs.promises.readFile(metaPath, 'utf8'));
      const remoteProfile = sanitizeSyncedProfileMeta(rawMeta);

      const existing = this.store.getById(safeId);
      if (existing) {
        this.store.update(safeId, remoteProfile);
      } else {
        this.store.create({ ...remoteProfile, id: safeId });
      }

      const pulledUserData = path.join(extractDir, 'user_data', 'Default');
      if (fs.existsSync(pulledUserData)) {
        const targetDefault = path.join(this.store.getUserDataDir(safeId), 'Default');
        await fs.promises.mkdir(targetDefault, { recursive: true });
        await fs.promises.cp(pulledUserData, targetDefault, { recursive: true, force: true });
      }
      return { ok: true, profileId: safeId };
    } finally {
      await fs.promises.rm(tmpRoot, { recursive: true, force: true });
    }
  }

  async pullAllFromCloud() {
    const ids = await this.listCloudProfileIds();
    const pulled = [];
    for (const id of ids) {
      await this.pullProfile(id);
      pulled.push(id);
    }
    return { ok: true, count: pulled.length, ids: pulled };
  }

  async putJson(key, data) {
    const cfg = this._getConfig();
    const body = Buffer.from(JSON.stringify(data), 'utf8');
    await s3Request(cfg, { method: 'PUT', key, body });
    return { ok: true, key };
  }

  async getJson(key) {
    const cfg = this._getConfig();
    try {
      const res = await s3Request(cfg, { method: 'GET', key });
      return JSON.parse(res.body.toString('utf8'));
    } catch (err) {
      if (String(err.message).includes('HTTP 404')) return null;
      throw err;
    }
  }

  async deleteKey(key) {
    const cfg = this._getConfig();
    try {
      await s3Request(cfg, { method: 'DELETE', key });
    } catch (err) {
      if (!String(err.message).includes('HTTP 404')) throw err;
    }
    return { ok: true, key };
  }
}

module.exports = { CloudSyncManager, encryptBuffer, decryptBuffer, s3Request };
