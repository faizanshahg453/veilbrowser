const fs = require('fs');
const path = require('path');
const https = require('https');
const { unzipBuffer, unzipBufferAsync } = require('./zipUtil');
const { validateRemoteUrl, resolveContainedPath, validateLocalFile } = require('./securityUtils');

const MAX_EXTENSION_BYTES = 100 * 1024 * 1024;
const ALLOWED_CWS_HOSTS = ['clients2.google.com', 'clients2.googleusercontent.com', 'lh3.googleusercontent.com'];

const CATALOG_EXTENSIONS = [
  { id: 'cclelndahbckbenkjhflpdbgdldlbecc', name: 'Get cookies.txt LOCALLY', category: 'Cookies', desc: 'Export cookies as Netscape format locally', color: '#f59e0b', short: 'CK' },
  { id: 'hlkenndednhfkekhgcdicdfddnkalmdm', name: 'Cookie-Editor', category: 'Cookies', desc: 'View, edit, import and export cookies', color: '#d97706', short: 'CE' },
  { id: 'nngceckbapebfimnlniiiahkandclblb', name: 'Bitwarden', category: 'Passwords', desc: 'Open-source password manager', color: '#175ddc', short: 'BW' },
  { id: 'aeblfdkhhhdcdjpifhhbdiojplfjncoa', name: '1Password', category: 'Passwords', desc: 'Password manager and autofill', color: '#0a64bc', short: '1P' },
  { id: 'pachckjkecffpdphbpmfolblodfkgbhl', name: 'vidIQ Vision', category: 'YouTube', desc: 'YouTube channel analytics & SEO', color: '#0066ff', short: 'vQ' },
  { id: 'mhkhmbddkmdggbhaaaodilponhnccicb', name: 'TubeBuddy', category: 'YouTube', desc: 'YouTube channel management tools', color: '#ef4444', short: 'TB' },
  { id: 'nffaoalbilbmmfgbnbgppjihopabppdk', name: 'Video Speed Controller', category: 'YouTube', desc: 'Control HTML5 video playback speed', color: '#dc2626', short: 'VS' },
  { id: 'ddkjiahejlhfcafbddmgiahcphecmpfh', name: 'uBlock Origin Lite', category: 'Browsing', desc: 'Lightweight ad and tracker blocker', color: '#991b1b', short: 'uB' },
  { id: 'eimadpbcbfnmbkopoojfekhnkhdbieeh', name: 'Dark Reader', category: 'Browsing', desc: 'Dark mode on every website', color: '#1e293b', short: 'DR' },
  { id: 'aapbdbdomjkkjkaonfhkkikfgjllcleb', name: 'Google Translate', category: 'Browsing', desc: 'Translate pages and selected text', color: '#2563eb', short: 'GT' },
  { id: 'kbfnbcaeplbcioakkpcpgfkobkghlhen', name: 'Grammarly', category: 'Writing', desc: 'Grammar and writing assistant', color: '#15c39a', short: 'Gr' },
  { id: 'neebplgakaahbhdphmkckjjcegoiijjo', name: 'Keepa', category: 'Shopping', desc: 'Amazon price history tracker', color: '#0284c7', short: 'Kp' },
  { id: 'dhdgffkkebhmkfjojejmpbldmpobfkfo', name: 'Tampermonkey', category: 'Tools', desc: 'Run custom userscripts', color: '#18181b', short: 'TM' }
];

function extractExtId(input) {
  const s = String(input || '').trim();
  const match = s.match(/([a-p]{32})/i);
  return match ? match[1].toLowerCase() : '';
}

function downloadBuffer(url, redirectsLeft = 5) {
  let parsedUrl;
  try {
    parsedUrl = validateRemoteUrl(url, { allowHttpLoopback: false });
  } catch (err) {
    return Promise.reject(err);
  }
  return new Promise((resolve, reject) => {
    const req = https.get(parsedUrl.toString(), { headers: { 'User-Agent': 'Mozilla/5.0 Chrome/133.0.0.0' }, timeout: 30000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('Too many Web Store redirects'));
        const nextUrl = new URL(res.headers.location, parsedUrl).toString();
        return downloadBuffer(nextUrl, redirectsLeft - 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Web Store returned HTTP ${res.statusCode}`));
      }
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total > MAX_EXTENSION_BYTES) {
          res.destroy();
          return reject(new Error('Extension package exceeds 100 MB size limit'));
        }
        chunks.push(c);
      });
      res.on('error', reject);
      res.on('end', () => {
        if (!res.complete) return reject(new Error('Incomplete extension download stream'));
        resolve(Buffer.concat(chunks));
      });
    });
    req.on('timeout', () => req.destroy(new Error('Web Store download timed out')));
    req.on('error', reject);
  });
}

function extractZipFromCrx(buf) {
  // CRX2/CRX3 magic: "Cr24" (0x43, 0x72, 0x32, 0x34)
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'Cr24') {
    const version = buf.readUInt32LE(4);
    if (version === 3) {
      const headerSize = buf.readUInt32LE(8);
      const start = 12 + headerSize;
      if (start >= buf.length) throw new Error('Corrupt CRX3 archive header');
      return buf.subarray(start);
    }
    if (version === 2) {
      if (buf.length < 16) throw new Error('Corrupt CRX2 archive header');
      const pubLen = buf.readUInt32LE(8);
      const sigLen = buf.readUInt32LE(12);
      const start = 16 + pubLen + sigLen;
      if (start >= buf.length) throw new Error('Corrupt CRX2 archive payload');
      return buf.subarray(start);
    }
    throw new Error(`Unsupported CRX version: ${version}`);
  }
  return buf;
}

function readManifestMeta(extDir, fallbackName) {
  let name = fallbackName;
  let version = '1.0.0';
  const manifestPath = path.join(extDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (m.name && !m.name.startsWith('__MSG_')) name = m.name;
      if (m.version) version = m.version;
    } catch (_) {}
  }
  return { name, version };
}

async function installFromWebStore(baseDir, idOrUrl, fallbackName = '') {
  const extId = extractExtId(idOrUrl);
  if (!extId) throw new Error('Invalid Chrome Web Store URL or extension ID');

  const crxUrl = `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=133.0.0.0&acceptformat=crx2,crx3&x=id%3D${extId}%26uc`;
  validateRemoteUrl(crxUrl, { allowHttpLoopback: false, allowedHosts: ALLOWED_CWS_HOSTS });
  const crxBuf = await downloadBuffer(crxUrl);
  const zipBuf = extractZipFromCrx(crxBuf);

  const extensionsRoot = resolveContainedPath(baseDir, 'extensions');
  const extDir = resolveContainedPath(extensionsRoot, extId);
  const stagingDir = resolveContainedPath(extensionsRoot, `_staging_${extId}_${Date.now()}`);

  try {
    await unzipBufferAsync(zipBuf, stagingDir, { maxTotalBytes: MAX_EXTENSION_BYTES * 2 });
    if (fs.existsSync(extDir)) await fs.promises.rm(extDir, { recursive: true, force: true });
    await fs.promises.rename(stagingDir, extDir);
  } catch (err) {
    try { await fs.promises.rm(stagingDir, { recursive: true, force: true }); } catch (_) {}
    throw err;
  }

  const { name, version } = readManifestMeta(extDir, fallbackName || extId);
  return { extId, name, version, path: extDir, source: 'Web Store' };
}

async function installFromArchive(baseDir, filePath) {
  const { resolved } = await validateLocalFile(filePath, {
    allowedExts: ['.zip', '.crx'],
    maxBytes: MAX_EXTENSION_BYTES
  });
  const rawBuf = await fs.promises.readFile(resolved);
  const zipBuf = extractZipFromCrx(rawBuf);
  const rawBase = path.basename(resolved, path.extname(resolved)).replace(/[^a-zA-Z0-9._-]/g, '_') || 'extension';
  const extensionsRoot = resolveContainedPath(baseDir, 'extensions');
  const extDir = resolveContainedPath(extensionsRoot, `${rawBase}_${Date.now()}`);
  try {
    await unzipBufferAsync(zipBuf, extDir, { maxTotalBytes: MAX_EXTENSION_BYTES * 2 });
  } catch (err) {
    try { await fs.promises.rm(extDir, { recursive: true, force: true }); } catch (_) {}
    throw err;
  }
  const { name, version } = readManifestMeta(extDir, rawBase);
  return { name, version, path: extDir, source: path.extname(resolved).toUpperCase() };
}

module.exports = {
  CATALOG_EXTENSIONS,
  extractExtId,
  extractZipFromCrx,
  installFromWebStore,
  installFromArchive
};
