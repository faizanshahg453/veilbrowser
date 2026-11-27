const crypto = require('crypto');

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function extractSecretFromInput(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  if (str.toLowerCase().startsWith('otpauth://')) {
    try {
      const u = new URL(str);
      const sec = u.searchParams.get('secret');
      if (sec) return sec.trim();
    } catch (_) {}
  }
  return str;
}

function decodeBase32(input) {
  const clean = extractSecretFromInput(input)
    .toUpperCase()
    .replace(/[\s\-=]+/g, '');
  if (!clean) throw new Error('Empty 2FA secret');

  let bits = 0;
  let value = 0;
  const bytes = [];

  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) {
      throw new Error(`Invalid Base32 character in 2FA secret: ${clean[i]}`);
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotp(secret, { step = 30, digits = 6, timestamp = Date.now() } = {}) {
  const key = decodeBase32(secret);
  const counter = Math.floor(timestamp / 1000 / step);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  counterBuf.writeUInt32BE(counter >>> 0, 4);

  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  const mod = Math.pow(10, digits);
  return String(code % mod).padStart(digits, '0');
}

module.exports = {
  decodeBase32,
  generateTotp
};
