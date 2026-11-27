const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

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

function downloadBuffer(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 Chrome/133.0.0.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return downloadBuffer(res.headers.location).then(resolve, reject);
      }
      if (res.statusCode !== 200) return reject(new Error(`Web Store returned HTTP ${res.statusCode}`));
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject);
  });
}

function extractZipFromCrx(buf) {
  // CRX3 magic: "Cr24" (0x43, 0x72, 0x32, 0x34)
  if (buf.length > 16 && buf.slice(0, 4).toString('ascii') === 'Cr24') {
    const version = buf.readUInt32LE(4);
    if (version === 3) {
      const headerSize = buf.readUInt32LE(8);
      return buf.subarray(12 + headerSize);
    }
    if (version === 2) {
      const pubLen = buf.readUInt32LE(8);
      const sigLen = buf.readUInt32LE(12);
      return buf.subarray(16 + pubLen + sigLen);
    }
  }
  return buf;
}

function unzipBufferToDir(zipBuf, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  const tmpZip = path.join(targetDir, '_ext_tmp.zip');
  fs.writeFileSync(tmpZip, zipBuf);
  try {
    execFileSync('powershell.exe', [
      '-NoProfile', '-Command',
      `Expand-Archive -Force -LiteralPath '${tmpZip.replace(/'/g, "''")}' -DestinationPath '${targetDir.replace(/'/g, "''")}'`
    ], { timeout: 60000 });
  } finally {
    if (fs.existsSync(tmpZip)) fs.unlinkSync(tmpZip);
  }
}

async function installFromWebStore(baseDir, idOrUrl, fallbackName = '') {
  const extId = extractExtId(idOrUrl);
  if (!extId) throw new Error('Invalid Chrome Web Store URL or extension ID');

  const crxUrl = `https://clients2.google.com/service/update2/crx?response=redirect&prodversion=133.0.0.0&acceptformat=crx2,crx3&x=id%3D${extId}%26uc`;
  const crxBuf = await downloadBuffer(crxUrl);
  const zipBuf = extractZipFromCrx(crxBuf);

  const extDir = path.join(baseDir, 'extensions', extId);
  if (fs.existsSync(extDir)) fs.rmSync(extDir, { recursive: true, force: true });
  unzipBufferToDir(zipBuf, extDir);

  let name = fallbackName || extId;
  let version = '1.0.0';
  const manifestPath = path.join(extDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (m.name && !m.name.startsWith('__MSG_')) name = m.name;
      if (m.version) version = m.version;
    } catch (_) {}
  }

  return { extId, name, version, path: extDir, source: 'Web Store' };
}

function installFromArchive(baseDir, filePath) {
  const rawBuf = fs.readFileSync(filePath);
  const zipBuf = extractZipFromCrx(rawBuf);
  const baseName = path.basename(filePath, path.extname(filePath));
  const extDir = path.join(baseDir, 'extensions', `${baseName}_${Date.now()}`);
  unzipBufferToDir(zipBuf, extDir);

  let name = baseName;
  let version = '1.0.0';
  const manifestPath = path.join(extDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (m.name && !m.name.startsWith('__MSG_')) name = m.name;
      if (m.version) version = m.version;
    } catch (_) {}
  }
  return { name, version, path: extDir, source: path.extname(filePath).toUpperCase() };
}

module.exports = {
  CATALOG_EXTENSIONS,
  extractExtId,
  extractZipFromCrx,
  installFromWebStore,
  installFromArchive
};
