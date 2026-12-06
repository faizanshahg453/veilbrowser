const fs = require('fs');
const path = require('path');
const https = require('https');
const { execFileSync } = require('child_process');

const _exeVersionCache = new Map();

function getExeVersion(exePath) {
  if (!exePath || !fs.existsSync(exePath)) return '';
  try {
    const st = fs.statSync(exePath);
    const cacheKey = `${exePath}::${st.mtimeMs}::${st.size}`;
    if (_exeVersionCache.has(cacheKey)) return _exeVersionCache.get(cacheKey);
    let ver = '';
    if (process.platform === 'win32') {
      const out = execFileSync('powershell.exe', [
        '-NoProfile', '-Command',
        `(Get-Item -LiteralPath '${exePath.replace(/'/g, "''")}').VersionInfo.ProductVersion`
      ], { encoding: 'utf8', timeout: 4000 });
      ver = out.trim();
    }
    _exeVersionCache.set(cacheKey, ver);
    return ver;
  } catch { return ''; }
}

let _cachedBrowsers = null;

function detectInstalledBrowsers(forceRefresh = false) {
  if (_cachedBrowsers && !forceRefresh) return _cachedBrowsers;
  const candidates = process.platform === 'win32'
    ? [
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
      ]
    : process.platform === 'darwin'
      ? [
          { id: 'chrome', name: 'Google Chrome', engine: 'chromium', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
          { id: 'brave', name: 'Brave Browser', engine: 'chromium', path: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' },
          { id: 'edge', name: 'Microsoft Edge', engine: 'chromium', path: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
          { id: 'firefox', name: 'Mozilla Firefox', engine: 'firefox', path: '/Applications/Firefox.app/Contents/MacOS/firefox' }
        ]
      : [
          { id: 'chrome', name: 'Google Chrome', engine: 'chromium', path: '/usr/bin/google-chrome' },
          { id: 'brave', name: 'Brave Browser', engine: 'chromium', path: '/usr/bin/brave-browser' },
          { id: 'firefox', name: 'Mozilla Firefox', engine: 'firefox', path: '/usr/bin/firefox' }
        ];

  const seenPaths = new Set();
  const found = [];
  for (const c of candidates) {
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
  return found;
}

function getBuildsDir(baseDir) {
  const dir = path.join(baseDir, 'browser-builds');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function listDownloadedBuilds(baseDir) {
  const dir = getBuildsDir(baseDir);
  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory());
  const builds = [];
  for (const ent of entries) {
    const versionDir = path.join(dir, ent.name);
    const exeWin = path.join(versionDir, 'chrome-win64', 'chrome.exe');
    const exePath = fs.existsSync(exeWin) ? exeWin : '';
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

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'AntiDetectBrowser/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetchJson(res.headers.location).then(resolve, reject);
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
      let data = '';
      res.on('data', c => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

function downloadFile(url, destPath) {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(destPath);
    https.get(url, { headers: { 'User-Agent': 'AntiDetectBrowser/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        file.close();
        fs.unlinkSync(destPath);
        return downloadFile(res.headers.location, destPath).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        file.close();
        return reject(new Error(`Download failed: HTTP ${res.statusCode}`));
      }
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve(destPath)));
    }).on('error', (err) => {
      file.close();
      reject(err);
    });
  });
}

async function fetchAvailableChromeBuilds() {
  const data = await fetchJson('https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json');
  const channels = data.channels || {};
  const list = [];
  for (const channelName of ['Canary', 'Dev', 'Beta', 'Stable']) {
    const ch = channels[channelName];
    if (!ch) continue;
    const win64 = (ch.downloads?.chrome || []).find(d => d.platform === 'win64');
    if (win64) {
      list.push({
        channel: channelName,
        milestone: ch.version.split('.')[0],
        version: ch.version,
        url: win64.url
      });
    }
  }
  return list;
}

function grantWindowsBrowserAcl(targetDir) {
  if (process.platform !== 'win32' || !targetDir || !fs.existsSync(targetDir)) return false;
  try {
    execFileSync('icacls', [
      targetDir,
      '/grant',
      '*S-1-15-2-1:(OI)(CI)(RX)',
      '*S-1-15-2-2:(OI)(CI)(RX)',
      '*S-1-5-32-545:(OI)(CI)(RX)',
      '*S-1-15-3-1024-3424233489-972189580-2057154623-747635277-1604371224-316187997-3786583170-1043257646:(OI)(CI)(RX)',
      '*S-1-15-3-1024-2302894289-466761758-1166120688-1039016420-2430351297-4240214049-4028510897-3317428798:(OI)(CI)(RX)',
      '/T', '/C', '/Q'
    ], { stdio: 'ignore', timeout: 30000, windowsHide: true });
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
  const buildsDir = getBuildsDir(baseDir);
  const targetDir = path.join(buildsDir, version);
  fs.mkdirSync(targetDir, { recursive: true });
  const zipPath = path.join(targetDir, 'chrome.zip');

  await downloadFile(url, zipPath);
  if (process.platform === 'win32') {
    execFileSync('powershell.exe', [
      '-NoProfile', '-Command',
      `Expand-Archive -Force -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${targetDir.replace(/'/g, "''")}'`
    ], { timeout: 180000 });
    grantWindowsBrowserAcl(buildsDir);
  }
  fs.unlinkSync(zipPath);
  return listDownloadedBuilds(baseDir).find(b => b.version === version);
}

function deleteChromeBuild(baseDir, version) {
  const targetDir = path.join(getBuildsDir(baseDir), version);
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
  detectInstalledBrowsers,
  listDownloadedBuilds,
  fetchAvailableChromeBuilds,
  downloadChromeBuild,
  installRecommendedChromium,
  deleteChromeBuild,
  grantWindowsBrowserAcl,
  isRestrictedConsumerChrome
};
