'use strict';

const fs = require('fs');
const path = require('path');
const dns = require('dns');
const net = require('net');
const crypto = require('crypto');

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
let _tmpSeq = 0;

/**
 * Validate an identifier used in filenames, directories, URLs, or S3 keys.
 */
function validateSafeId(id, label = 'ID') {
  const s = String(id ?? '').trim();
  if (!SAFE_ID_RE.test(s)) {
    throw new Error(`Invalid ${label}: must match ${SAFE_ID_RE}`);
  }
  return s;
}

/**
 * Resolve path segments inside baseDir and throw if traversal escapes baseDir.
 */
function resolveContainedPath(baseDir, ...segments) {
  const root = path.resolve(baseDir);
  const resolved = path.resolve(root, ...segments);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`Path escapes allowed directory: ${segments.join('/')}`);
  }
  return resolved;
}

/**
 * Normalize an IPv4/IPv6 literal (stripping brackets and IPv4-mapped ::ffff: prefix).
 */
function normalizeIp(host) {
  let h = String(host || '').trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.startsWith('::ffff:')) h = h.slice(7);
  return h;
}

function isLoopbackHost(host) {
  const h = normalizeIp(host);
  return h === 'localhost' || h === '::1' || h === '127.0.0.1' || /^127\.\d+\.\d+\.\d+$/.test(h);
}

/**
 * Return true if hostname/IP belongs to loopback, link-local, or private/internal ranges.
 */
function isPrivateOrInternalIp(rawHost) {
  const h = normalizeIp(rawHost);
  if (!h) return true;
  if (isLoopbackHost(h)) return true;
  if (h === '::' || h === '0.0.0.0') return true;

  const ipVer = net.isIP(h);
  if (ipVer === 4) {
    const parts = h.split('.').map(Number);
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }
  if (ipVer === 6) {
    const first = h.split(':')[0] || '';
    if (h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('ff')) {
      return true;
    }
    if (!first && h === '::1') return true;
    return false;
  }
  if (h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) {
    return true;
  }
  return false;
}

/**
 * Validate a remote HTTP/HTTPS URL, requiring HTTPS unless explicitly on loopback.
 */
function validateRemoteUrl(rawUrl, options = {}) {
  const {
    allowHttpLoopback = true,
    allowHttpAnywhere = false,
    allowedHosts = null
  } = options;
  const s = String(rawUrl || '').trim();
  if (!s) throw new Error('URL is required');
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    throw new Error(`Invalid URL: ${s}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  if (parsed.protocol === 'http:' && !allowHttpAnywhere) {
    if (!(allowHttpLoopback && isLoopbackHost(parsed.hostname))) {
      throw new Error('HTTPS is required for non-local URLs');
    }
  }
  if (Array.isArray(allowedHosts) && allowedHosts.length > 0) {
    const host = parsed.hostname.toLowerCase();
    const ok = allowedHosts.some((allowed) => {
      const a = String(allowed).toLowerCase();
      return host === a || host.endsWith('.' + a);
    });
    if (!ok) throw new Error(`Host not in allowlist: ${parsed.hostname}`);
  }
  return parsed;
}

/**
 * Guard against SSRF: block private, link-local (169.254.169.254), and internal targets,
 * verifying DNS resolution when hostname is not already an IP literal.
 */
async function assertPublicHttpUrl(rawUrl, options = {}) {
  const { allowLoopback = false } = options;
  const parsed = validateRemoteUrl(rawUrl, {
    allowHttpLoopback: allowLoopback,
    allowHttpAnywhere: true
  });
  const host = normalizeIp(parsed.hostname);
  if (allowLoopback && isLoopbackHost(host)) {
    return parsed;
  }
  if (isPrivateOrInternalIp(host)) {
    throw new Error(`Blocked private or internal target host: ${parsed.hostname}`);
  }
  if (!net.isIP(host)) {
    const records = await dns.promises.lookup(host, { all: true }).catch(() => []);
    for (const rec of records) {
      if (isPrivateOrInternalIp(rec.address)) {
        throw new Error(`Target host resolved to blocked internal IP: ${rec.address}`);
      }
    }
  }
  return parsed;
}

/**
 * Validate a browser startup/navigation URL to prevent CLI flag injection or file:// / chrome:// URIs.
 */
function validateNavigationUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) return null;
  if (s.startsWith('-')) {
    throw new Error(`Disallowed CLI-like startup URL: ${s}`);
  }
  if (s.toLowerCase() === 'about:blank') return 'about:blank';
  let parsed;
  try {
    parsed = new URL(s);
  } catch {
    throw new Error(`Invalid navigation URL: ${s}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Disallowed navigation URL protocol: ${parsed.protocol}`);
  }
  return parsed.toString();
}

/**
 * Validate a local filesystem path for batch account/asset imports (blocks UNC SMB paths and oversized files).
 */
async function validateLocalFile(rawPath, options = {}) {
  const {
    allowedExts = ['.txt', '.json'],
    maxBytes = 5 * 1024 * 1024,
    allowedBaseDirs = null
  } = options;
  const p = String(rawPath || '').trim();
  if (!p || p.includes('\0')) throw new Error('Invalid file path');
  if (/^(\\\\|\/\/)/.test(p)) {
    throw new Error('Network UNC paths are not allowed');
  }
  const resolved = path.resolve(p);
  if (Array.isArray(allowedBaseDirs) && allowedBaseDirs.length > 0) {
    const insideAllowed = allowedBaseDirs.some((base) => {
      const root = path.resolve(base);
      return resolved === root || resolved.startsWith(root + path.sep);
    });
    if (!insideAllowed) {
      throw new Error(`File path is outside allowed directories: ${resolved}`);
    }
  }
  const ext = path.extname(resolved).toLowerCase();
  if (Array.isArray(allowedExts) && allowedExts.length > 0 && !allowedExts.includes(ext)) {
    throw new Error(`Unsupported file extension: ${ext || '(none)'}`);
  }
  const stat = await fs.promises.stat(resolved);
  if (!stat.isFile()) throw new Error(`Not a regular file: ${resolved}`);
  if (stat.size > maxBytes) {
    throw new Error(`File exceeds maximum allowed size (${maxBytes} bytes)`);
  }
  return { resolved, size: stat.size };
}

/**
 * Constant-time token comparison using SHA-256 digests to prevent length/prefix timing leaks.
 */
function timingSafeTokenEqual(provided, expected) {
  const a = String(provided ?? '');
  const b = String(expected ?? '');
  if (!a || !b) return false;
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * Filter plain objects and drop prototype-pollution keys (__proto__, constructor, prototype).
 */
function sanitizePlainObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!UNSAFE_OBJECT_KEYS.has(k)) {
      out[k] = v;
    }
  }
  return out;
}

function uniqueTmpPath(filePath) {
  _tmpSeq = (_tmpSeq + 1) % 1000000;
  return `${filePath}.${process.pid}.${_tmpSeq}.${crypto.randomBytes(3).toString('hex')}.tmp`;
}

/**
 * Write a file atomically using a unique temporary file so concurrent writers never collide.
 */
function atomicWriteFileSync(filePath, content, encoding = 'utf8') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = uniqueTmpPath(filePath);
  try {
    fs.writeFileSync(tmp, content, encoding);
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (_) {}
    throw err;
  }
}

async function atomicWriteFileAsync(filePath, content, encoding = 'utf8') {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
  const tmp = uniqueTmpPath(filePath);
  try {
    await fs.promises.writeFile(tmp, content, encoding);
    await fs.promises.rename(tmp, filePath);
  } catch (err) {
    try { await fs.promises.unlink(tmp); } catch (_) {}
    throw err;
  }
}

module.exports = {
  SAFE_ID_RE,
  UNSAFE_OBJECT_KEYS,
  validateSafeId,
  resolveContainedPath,
  normalizeIp,
  isLoopbackHost,
  isPrivateOrInternalIp,
  validateRemoteUrl,
  assertPublicHttpUrl,
  validateNavigationUrl,
  validateLocalFile,
  timingSafeTokenEqual,
  sanitizePlainObject,
  atomicWriteFileSync,
  atomicWriteFileAsync
};
