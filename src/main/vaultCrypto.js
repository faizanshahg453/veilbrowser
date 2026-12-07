const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const _keyCache = new Map();

function getElectronSafeStorage() {
  try {
    const electron = require('electron');
    if (electron && electron.safeStorage && electron.safeStorage.isEncryptionAvailable()) {
      return electron.safeStorage;
    }
  } catch (_) {}
  return null;
}

function getOrCreateLocalKey(baseDir) {
  const dir = path.resolve(baseDir || process.cwd());
  if (_keyCache.has(dir)) return _keyCache.get(dir);
  fs.mkdirSync(dir, { recursive: true });
  const keyPath = path.join(dir, '.vault.key');
  if (fs.existsSync(keyPath)) {
    const raw = fs.readFileSync(keyPath, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(raw)) {
      const buf = Buffer.from(raw, 'hex');
      _keyCache.set(dir, buf);
      return buf;
    }
    throw new Error('Corrupt .vault.key format; refusing to overwrite existing key');
  }
  const key = crypto.randomBytes(32);
  try {
    fs.writeFileSync(keyPath, key.toString('hex'), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    _keyCache.set(dir, key);
    return key;
  } catch (err) {
    if (err && err.code === 'EEXIST') {
      const raw = fs.readFileSync(keyPath, 'utf8').trim();
      if (/^[0-9a-f]{64}$/i.test(raw)) {
        const buf = Buffer.from(raw, 'hex');
        _keyCache.set(dir, buf);
        return buf;
      }
    }
    throw err;
  }
}

function encryptSecret(baseDir, plainText) {
  const str = String(plainText ?? '');
  if (!str) return '';
  const safeStorage = getElectronSafeStorage();
  if (safeStorage) {
    return 'dpapi:' + safeStorage.encryptString(str).toString('base64');
  }
  const key = getOrCreateLocalKey(baseDir);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(str, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return 'gcm1:' + Buffer.concat([iv, tag, enc]).toString('base64');
}

function decryptSecret(baseDir, token) {
  const str = String(token ?? '');
  if (!str) return '';
  if (str.startsWith('dpapi:')) {
    const safeStorage = getElectronSafeStorage();
    if (!safeStorage) throw new Error('DPAPI safeStorage unavailable to decrypt secret outside Electron');
    return safeStorage.decryptString(Buffer.from(str.slice(6), 'base64'));
  }
  if (str.startsWith('gcm1:')) {
    const buf = Buffer.from(str.slice(5), 'base64');
    if (buf.length < 28) {
      throw new Error('Corrupt gcm1 secret payload');
    }
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const ciphertext = buf.subarray(28);
    const key = getOrCreateLocalKey(baseDir);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  }
  // Legacy plaintext compatibility for pre-encryption vaults
  return str;
}

module.exports = { encryptSecret, decryptSecret };
