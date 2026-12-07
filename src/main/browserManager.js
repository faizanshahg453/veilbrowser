const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFile, execFileSync } = require('child_process');
const { promisify } = require('util');
const { pipeline } = require('stream/promises');
const { unzipFileAsync } = require('./zipUtil');
const { resolveContainedPath, validateRemoteUrl } = require('./securityUtils');

const execFileAsync = promisify(execFile);

const CHROME_VERSION_RE = /^\d+(?:\.\d+){1,4}$/;
const ALLOWED_CHROME_HOSTS = [
  'googlechromelabs.github.io',
  'storage.googleapis.com',
  'edgedl.me.gvt1.com',
  'redirector.gvt1.com'
];
const BROWSER_CACHE_TTL_MS = 60 * 1000;
const _exeVersionCache = new Map();

function validateChromeVersion(version) {
  const s = String(version ?? '').trim();
  if (!CHROME_VERSION_RE.test(s)) {
    throw new Error(`Invalid Chrome version identifier: ${version}`);
  }
  return s;
}

/**
 * Fast local lookup: Chromium browsers on Windows keep a `<major>.<minor>.<build>.<patch>`
 * subdirectory next to the executable, avoiding slow PowerShell startup in common cases.
 */
function inferSiblingVersionDir(exePath) {
  try {
    const dir = path.dirname(exePath);
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const match = entries.find((d) => d.isDirectory() && /^\d+\.\d+\.\d+\.\d+$/.test(d.name));
    if (match) return match.name;
    // Chrome for Testing places version as parent folder name (e.g., .../135.0.7049.42/chrome-win64/chrome.exe)
    const grandParent = path.basename(path.dirname(dir));
    if (/^\d+\.\d+\.\d+\.\d+$/.test(grandParent)) return grandParent;
  } catch (_) {}
  return '';
}

function getExeVersion(exePath) {
  if (!exePath || !fs.existsSync(exePath)) return '';
  try {
    const st = fs.statSync(exePath);
    const cacheKey = `${exePath}::${st.mtimeMs}::${st.size}`;
    if (_exeVersionCache.has(cacheKey)) return _exeVersionCache.get(cacheKey);
    let ver = inferSiblingVersionDir(exePath);
    if (!ver && process.platform === 'win32') {
      const out = execFileSync('powershell.exe', [
        '-NoProfile', '-Command',
        `(Get-Item -LiteralPath '${exePath.replace(/'/g, "''")}').VersionInfo.ProductVersion`
      ], { encoding: 'utf8', timeout: 4000, windowsHide: true });
      ver = out.trim();
    }
    _exeVersionCache.set(cacheKey, ver);
    return ver;
  } catch { return ''; }
}

async function getExeVersionAsync(exePath) {
  if (!exePath) return '';
  try {
    const st = await fs.promises.stat(exePath);
    const cacheKey = `${exePath}::${st.mtimeMs}::${st.size}`;
    if (_exeVersionCache.has(cacheKey)) return _exeVersionCache.get(cacheKey);
    let ver = inferSiblingVersionDir(exePath);
    if (!ver && process.platform === 'win32') {
      const { stdout } = await execFileAsync('powershell.exe', [
        '-NoProfile', '-Command',
        `(Get-Item -LiteralPath '${exePath.replace(/'/g, "''")}').VersionInfo.ProductVersion`
      ], { encoding: 'utf8', timeout: 4000, windowsHide: true });
      ver = String(stdout || '').trim();
    }
    _exeVersionCache.set(cacheKey, ver);
    return ver;
  } catch { return ''; }
}

function getBrowserCandidates() {
  if (process.platform === 'win32') {
    return [
      { id: 'chrome', name: 'Google Chrome', engine: 'chromium', path: path.join(process.env['ProgramFiles'] || '', 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { id: 'chrome-x86', name: 'Google Chrome (x86)', engine: 'chromium', path: path.join(process.env['ProgramFiles(x86)'] || '', 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { id: 'chrome-local', name: 'Google Chrome (User)', engine: 'chromium', path: path.join(process.env['LOCALAPPDATA'] || '', 'Google', 'Chrome', 'Application', 'chrome.exe') },
      { id: 'brave', name: 'Brave Browser', engine: 'chromium', path: path.join(process.env['ProgramFiles'] || '', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') },
      { id: 'brave-local', name: 'Brave Browser (User)', engine: 'chromium', path: path.join(process.env['LOCALAPPDATA'] || '', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe') },
      { id: 'edge', name: 'Microsoft Edge', engine: 'chromium', path: path.join(process.env['ProgramFiles(x86)'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
      { id: 'edge64', name: 'Microsoft Edge', engine: 'chromium', path: path.join(process.env['ProgramFiles'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
      { id: 'firefox', name: 'Mozilla Firefox', engine: 'firefox', path: path.join(process.env['ProgramFiles'] || '', 'Mozilla Firefox', 'firefox.exe') },
      { id: 'firefox-x86', name: 'Mozilla Firefox (x86)', engine: 'firefox', path: path.join(process.env['ProgramFiles(x86)'] || '', 'Mozilla Firefox', 'firefox.exe') },
      { id: 'camoufox', name: 'Camoufox (C++ Stealth)', engine: 'camoufox', path: path.join(process.env['LOCALAPPDATA'] || '', 'camoufox', 'camoufox', 'Cache', 'camoufox.exe') }
    ];
  }
  if (process.platform === 'darwin') {
    return [
      { id: 'chrome', name: 'Google Chrome', engine: 'chromium', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
      { id: 'brave', name: 'Brave Browser', engine: 'chromium', path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' },
      { id: 'edge', name: 'Microsoft Edge', engine: 'chromium', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
      { id: 'firefox', name: 'Mozilla Firefox', engine: 'firefox', path: '/Applications/Firefox.app/Contents/MacOS/firefox' }
    ];
  }
  return [
    { id: 'chrome', name: 'Google Chrome', engine: 'chromium', path: '/usr/bin/google-chrome' },
    { id: 'brave', name: 'Brave Browser', engine: 'chromium', path: '/usr/bin/brave-browser' },
    { id: 'firefox', name: 'Mozilla Firefox', engine: 'firefox', path: '/usr/bin/firefox' }
  ];
}

let _cachedBrowsers = null;
let _cachedAt = 0;

function detectInstalledBrowsers(forceRefresh = false) {
  if (_cachedBrowsers && !forceRefresh && (Date.now() - _cachedAt) < BROWSER_CACHE_TTL_MS) {
    return _cachedBrowsers;
  }
  const seenPaths = new Set();
  const found = [];
  for (const c of getBrowserCandidates()) {
    if (c.path && fs.existsSync(c.path) && !seenPaths.has(c.path.toLowerCase())) {
      seenPaths.add(c.path.toLowerCase());
      found.push({
        ...c,
        version: getExeVersion(c.path),
        installed: true
      });
    }
  }
  _cachedBrowsers = found;
  _cachedAt = Date.now();
  return found;
}

async function detectInstalledBrowsersAsync(forceRefresh = false) {
  if (_cachedBrowsers && !forceRefresh && (Date.now() - _cachedAt) < BROWSER_CACHE_TTL_MS) {
    return _cachedBrowsers;
  }
  const seenPaths = new Set();
  const candidates = [];
  for (const c of getBrowserCandidates()) {
    if (!c.path || seenPaths.has(c.path.toLowerCase())) continue;
    try {
      await fs.promises.access(c.path, fs.constants.F_OK);
      seenPaths.add(c.path.toLowerCase());
      candidates.push(c);
    } catch (_) {}
  }
  const found = await Promise.all(candidates.map(async (c) => ({
    ...c,
    version: await getExeVersionAsync(c.path),
    installed: true
  })));
  _cachedBrowsers = found;
  _cachedAt = Date.now();
  return found;
}

function getBuildsDir(baseDir) {
  const dir = path.join(baseDir, 'browser-builds');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function resolveDownloadedExe(versionDir) {
  const candidates = process.platform === 'win32'
    ? [path.join(versionDir, 'chrome-win64', 'chrome.exe')]
    : process.platform === 'darwin'
      ? [
          path.join(versionDir, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
          path.join(versionDir, 'chrome-mac-x64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing')
        ]
      : [path.join(versionDir, 'chrome-linux64', 'chrome')];
  return candidates.find((p) => fs.existsSync(p)) || '';
}

function listDownloadedBuilds(baseDir) {
  const dir = getBuildsDir(baseDir);
  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory());
  const builds = [];
  for (const ent of entries) {
    if (!CHROME_VERSION_RE.test(ent.name)) continue;
    const versionDir = path.join(dir, ent.name);
    const exePath = resolveDownloadedExe(versionDir);
    if (exePath) {
      builds.push({
        id: `cft_${ent.name}`,
        name: `Chrome for Testing ${ent.name}`,
        version: ent.name,
        engine: 'chromium',
        path: exePath,
        downloaded: true
      });
    }
  }
  return builds;
}

function fetchJson(url, redirectsLeft = 5) {
  let parsedUrl;
  try {
    parsedUrl = validateRemoteUrl(url, { allowHttpLoopback: false, allowedHosts: ALLOWED_CHROME_HOSTS });
  } catch (err) {
    return Promise.reject(err);
  }
  return new Promise((resolve, reject) => {
    const req = https.get(parsedUrl.toString(), { headers: { 'User-Agent': 'VeilBrowser/1.0' }, timeout: 15000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('Too many redirects'));
        const nextUrl = new URL(res.headers.location, parsedUrl).toString();
        return fetchJson(nextUrl, redirectsLeft - 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let data = '';
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 8 * 1024 * 1024) {
          res.destroy();
          return reject(new Error('JSON response too large'));
        }
        data += c;
      });
      res.on('error', reject);
      res.on('end', () => {
        if (!res.complete) return reject(new Error('Truncated JSON response'));
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Request timed out fetching metadata')));
    req.on('error', reject);
  });
}

function downloadFile(url, destPath, redirectsLeft = 5) {
  let parsedUrl;
  try {
    parsedUrl = validateRemoteUrl(url, { allowHttpLoopback: false, allowedHosts: ALLOWED_CHROME_HOSTS });
  } catch (err) {
    return Promise.reject(err);
  }
  return new Promise((resolve, reject) => {
    const req = https.get(parsedUrl.toString(), { headers: { 'User-Agent': 'VeilBrowser/1.0' }, timeout: 120000 }, async (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirectsLeft <= 0) return reject(new Error('Too many download redirects'));
        const nextUrl = new URL(res.headers.location, parsedUrl).toString();
        return downloadFile(nextUrl, destPath, redirectsLeft - 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`Download failed: HTTP ${res.statusCode}`));
      }
      const file = fs.createWriteStream(destPath);
      try {
        await pipeline(res, file);
        if (!res.complete) throw new Error('Incomplete download stream');
        resolve(destPath);
      } catch (err) {
        try { await fs.promises.unlink(destPath); } catch (_) {}
        reject(err);
      }
    });
    req.on('timeout', () => req.destroy(new Error('Download timed out')));
    req.on('error', reject);
  });
}

async function fetchAvailableChromeBuilds() {
  const data = await fetchJson('https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json');
  const channels = data.channels || {};
  const list = [];
  const platformKey = process.platform === 'win32'
    ? 'win64'
    : process.platform === 'darwin'
      ? (process.arch === 'arm64' ? 'mac-arm64' : 'mac-x64')
      : 'linux64';
  for (const channelName of ['Canary', 'Dev', 'Beta', 'Stable']) {
    const ch = channels[channelName];
    if (!ch) continue;
    const dl = (ch.downloads?.chrome || []).find(d => d.platform === platformKey)
      || (ch.downloads?.chrome || []).find(d => d.platform === 'win64');
    if (dl) {
      list.push({
        channel: channelName,
        milestone: ch.version.split('.')[0],
        version: ch.version,
        url: dl.url
      });
    }
  }
  return list;
}

function getIcaclsArgs(targetDir) {
  return [
    targetDir,
    '/grant',
    '*S-1-15-2-1:(OI)(CI)(RX)',
    '*S-1-15-2-2:(OI)(CI)(RX)',
    '*S-1-5-32-545:(OI)(CI)(RX)',
    '*S-1-15-3-1024-3424233489-972189580-2057154623-747635277-1604371224-316187997-3786583170-1043257646:(OI)(CI)(RX)',
    '*S-1-15-3-1024-2302894289-466761758-1166120688-1039016420-2430351297-4240214049-4028510897-3317428798:(OI)(CI)(RX)',
    '/T', '/C', '/Q'
  ];
}

function grantWindowsBrowserAcl(targetDir) {
  if (process.platform !== 'win32' || !targetDir || !fs.existsSync(targetDir)) return false;
  try {
    execFileSync('icacls', getIcaclsArgs(targetDir), { stdio: 'ignore', timeout: 30000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function grantWindowsBrowserAclAsync(targetDir) {
  if (process.platform !== 'win32' || !targetDir) return false;
  try {
    await fs.promises.access(targetDir);
    await execFileAsync('icacls', getIcaclsArgs(targetDir), { timeout: 30000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

function isRestrictedConsumerChrome(exePath) {
  if (!exePath) return false;
  if (!/[/\\]Google[/\\]Chrome[/\\]Application[/\\]chrome\.exe$/i.test(exePath)) return false;
  const ver = getExeVersion(exePath);
  const major = Number(String(ver || '').split('.')[0] || 0);
  return major >= 137;
}

async function downloadChromeBuild(baseDir, version, url) {
  const safeVersion = validateChromeVersion(version);
  validateRemoteUrl(url, { allowHttpLoopback: false, allowedHosts: ALLOWED_CHROME_HOSTS });

  const buildsDir = getBuildsDir(baseDir);
  const targetDir = resolveContainedPath(buildsDir, safeVersion);
  await fs.promises.mkdir(targetDir, { recursive: true });
  const zipPath = path.join(targetDir, 'chrome.zip');

  try {
    await downloadFile(url, zipPath);
    await unzipFileAsync(zipPath, targetDir);
    if (process.platform === 'win32') {
      await grantWindowsBrowserAclAsync(targetDir);
    }
  } catch (err) {
    try { await fs.promises.rm(targetDir, { recursive: true, force: true }); } catch (_) {}
    throw err;
  } finally {
    try { await fs.promises.unlink(zipPath); } catch (_) {}
  }
  return listDownloadedBuilds(baseDir).find(b => b.version === safeVersion);
}

function deleteChromeBuild(baseDir, version) {
  const safeVersion = validateChromeVersion(version);
  const buildsDir = getBuildsDir(baseDir);
  const targetDir = resolveContainedPath(buildsDir, safeVersion);
  if (fs.existsSync(targetDir)) {
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
  return true;
}

async function installRecommendedChromium(baseDir) {
  const builds = await fetchAvailableChromeBuilds();
  const stable = builds.find(b => b.channel === 'Stable') || builds[0];
  if (!stable) throw new Error('No Stable Chrome for Testing build available');
  const existing = listDownloadedBuilds(baseDir).find(b => b.version === stable.version);
  if (existing) return { ...existing, alreadyInstalled: true };
  return downloadChromeBuild(baseDir, stable.version, stable.url);
}

module.exports = {
  getExeVersion,
  getExeVersionAsync,
  detectInstalledBrowsers,
  detectInstalledBrowsersAsync,
  listDownloadedBuilds,
  fetchAvailableChromeBuilds,
  downloadChromeBuild,
  installRecommendedChromium,
  deleteChromeBuild,
  grantWindowsBrowserAcl,
  grantWindowsBrowserAclAsync,
  isRestrictedConsumerChrome,
  validateChromeVersion
};
