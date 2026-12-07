const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFile, execFileSync } = require('child_process');

const BADGE_PALETTE = [
  '#059669', // GoLogin emerald green
  '#2563EB', // royal blue
  '#7C3AED', // vivid violet
  '#DB2777', // rose magenta
  '#EA580C', // warm orange
  '#0891B2', // cyan teal
  '#4F46E5', // indigo
  '#16A34A', // leaf green
  '#DC2626', // crimson red
  '#9333EA', // purple
  '#0D9488', // teal
  '#D97706', // amber
];

let warmPromise = null;

/**
 * Resolve path to unpacked main asset (handles dev mode and packaged app.asar).
 */
function resolveMainAssetPath(filename) {
  let filePath = path.join(__dirname, filename);
  if (filePath.includes('app.asar') && !filePath.includes('app.asar.unpacked')) {
    const unpacked = filePath.replace('app.asar', 'app.asar.unpacked');
    if (fs.existsSync(unpacked)) {
      filePath = unpacked;
    }
  }
  return filePath;
}

function resolvePsScriptPath() {
  return resolveMainAssetPath('taskbarBadge.ps1');
}

function resolveCsSourcePath() {
  return resolveMainAssetPath('VeliIconHelper.cs');
}

function findCscPath() {
  if (process.platform !== 'win32') return null;
  const winDir = process.env.SystemRoot || 'C:\\Windows';
  const candidates = [
    path.join(winDir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(winDir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
  ];
  return candidates.find(p => fs.existsSync(p)) || null;
}

function getHelperExePath(cacheDir) {
  const dir = cacheDir || path.join(os.tmpdir(), 'veli-antidetect-browser');
  return path.join(dir, 'veli-icon-helper-v2.exe');
}

function needsHelperCompile(helperExe, csPath) {
  if (!fs.existsSync(helperExe)) return true;
  try {
    const exeStat = fs.statSync(helperExe);
    const csStat = fs.statSync(csPath);
    return exeStat.size < 2048 || csStat.mtimeMs > exeStat.mtimeMs;
  } catch {
    return true;
  }
}

function replaceHelperBinary(tmpExe, helperExe) {
  if (!fs.existsSync(tmpExe)) return fs.existsSync(helperExe) ? helperExe : null;
  try {
    if (fs.existsSync(helperExe)) {
      fs.unlinkSync(helperExe);
    }
    fs.renameSync(tmpExe, helperExe);
  } catch (_) {
    // Active helper process holds an executable lock; discard tmp cleanly and retry later
    try { if (fs.existsSync(tmpExe)) fs.unlinkSync(tmpExe); } catch (_) {}
  }
  return fs.existsSync(helperExe) ? helperExe : null;
}

/**
 * Compile VeliIconHelper.cs once to veli-icon-helper-v2.exe so launch-time stamping
 * starts in ~15ms with zero PowerShell or Add-Type startup latency.
 */
function ensureIconHelperBinarySync(cacheDir) {
  if (process.platform !== 'win32') return null;
  const csPath = resolveCsSourcePath();
  const csc = findCscPath();
  if (!csc || !fs.existsSync(csPath)) return null;

  const helperExe = getHelperExePath(cacheDir);
  if (!needsHelperCompile(helperExe, csPath)) return helperExe;

  const tmpExe = `${helperExe}.${process.pid}.${Date.now()}.sync.tmp.exe`;
  try {
    fs.mkdirSync(path.dirname(helperExe), { recursive: true });
    execFileSync(csc, [
      '/nologo',
      '/target:winexe',
      '/optimize+',
      `/out:${tmpExe}`,
      '/reference:System.Drawing.dll',
      csPath
    ], { stdio: 'ignore', timeout: 15000, windowsHide: true });
    return replaceHelperBinary(tmpExe, helperExe);
  } catch {
    try { if (fs.existsSync(tmpExe)) fs.unlinkSync(tmpExe); } catch (_) {}
    return fs.existsSync(helperExe) ? helperExe : null;
  }
}

/**
 * Asynchronously pre-compile veli-icon-helper-v2.exe in the background without stalling main thread.
 */
function warmTaskbarIconHelper(cacheDir) {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const csPath = resolveCsSourcePath();
  const csc = findCscPath();
  if (!csc || !fs.existsSync(csPath)) return Promise.resolve(null);
  const helperExe = getHelperExePath(cacheDir);
  if (!needsHelperCompile(helperExe, csPath)) return Promise.resolve(helperExe);
  if (warmPromise) return warmPromise;

  const tmpExe = `${helperExe}.${process.pid}.${Date.now()}.async.tmp.exe`;
  warmPromise = new Promise((resolve) => {
    try {
      fs.mkdirSync(path.dirname(helperExe), { recursive: true });
      execFile(csc, [
        '/nologo',
        '/target:winexe',
        '/optimize+',
        `/out:${tmpExe}`,
        '/reference:System.Drawing.dll',
        csPath
      ], { timeout: 20000, windowsHide: true }, () => {
        const result = replaceHelperBinary(tmpExe, helperExe);
        warmPromise = null;
        resolve(result);
      });
    } catch {
      try { if (fs.existsSync(tmpExe)) fs.unlinkSync(tmpExe); } catch (_) {}
      warmPromise = null;
      resolve(fs.existsSync(helperExe) ? helperExe : null);
    }
  });
  return warmPromise;
}

/**
 * Derive a deterministic palette color from profileId unless a valid hex color is given.
 */
function pickBadgeColor(profileId, customColor) {
  if (typeof customColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(customColor.trim())) {
    return customColor.trim();
  }
  const str = String(profileId || 'veli');
  let hash = 0;
  for (let i = 0; i < str.length; i += 1) {
    hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  }
  const idx = Math.abs(hash) % BADGE_PALETTE.length;
  return BADGE_PALETTE[idx];
}

/**
 * Format profile name or custom badgeText into 2 short crisp lines (up to 4 chars each)
 * mirroring GoLogin's signature tile badge (e.g., "Katherine" -> "Kat" / "heri", "TikTok US" -> "TikT" / "US").
 */
function formatBadgeLines(profileName, customText) {
  const raw = String(customText || '').trim();
  if (raw) {
    const explicitLines = raw.split(/\r?\n|\s*\/\s*|\s+/).filter(Boolean);
    if (explicitLines.length >= 2) {
      return {
        line1: explicitLines[0].slice(0, 4),
        line2: explicitLines[1].slice(0, 4),
      };
    }
    const single = explicitLines[0] || '';
    if (single.length <= 4) {
      return { line1: single, line2: '' };
    }
    return {
      line1: single.slice(0, 3),
      line2: single.slice(3, 7),
    };
  }

  const name = String(profileName || 'Veli').trim();
  if (!name) return { line1: 'Veli', line2: '' };

  const words = name.split(/[\s\-_|.]+/).filter(Boolean);
  if (words.length >= 2) {
    return {
      line1: words[0].slice(0, 4),
      line2: words[1].slice(0, 4),
    };
  }

  const clean = words[0] || name;
  if (clean.length <= 4) {
    return { line1: clean, line2: '' };
  }
  if (clean.length <= 6) {
    return { line1: clean.slice(0, 3), line2: clean.slice(3, 6) };
  }
  return { line1: clean.slice(0, 3), line2: clean.slice(3, 7) };
}

/**
 * Pre-generate or refresh taskbar.ico before spawning Chrome so the stamp helper has zero image-render delay.
 */
function ensureProfileTaskbarIco({ profileDir, profileId, profileName, badgeText, badgeColor, cacheDir }) {
  if (process.platform !== 'win32' || !profileDir || !profileId) return null;
  const iconPath = path.join(profileDir, 'taskbar.ico');
  const metaPath = path.join(profileDir, 'taskbar.meta.json');
  const { line1, line2 } = formatBadgeLines(profileName, badgeText);
  const colorHex = pickBadgeColor(profileId, badgeColor);
  const sig = JSON.stringify({ line1, line2, colorHex });

  try {
    if (fs.existsSync(iconPath) && fs.existsSync(metaPath) && fs.readFileSync(metaPath, 'utf8') === sig) {
      return { iconPath, line1, line2, colorHex };
    }
  } catch (_) {}

  const helperExe = ensureIconHelperBinarySync(cacheDir);
  try {
    if (helperExe) {
      execFileSync(helperExe, ['gen', iconPath, line1, line2, colorHex], { stdio: 'ignore', timeout: 5000, windowsHide: true });
    } else {
      execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', resolvePsScriptPath(),
        '-IconPath', iconPath,
        '-Line1', line1,
        '-Line2', line2,
        '-ColorHex', colorHex,
        '-TargetPid', '0'
      ], { stdio: 'ignore', timeout: 8000, windowsHide: true });
    }
    fs.writeFileSync(metaPath, sig, 'utf8');
  } catch (_) {}
  return { iconPath, line1, line2, colorHex };
}

async function ensureProfileTaskbarIcoAsync({ profileDir, profileId, profileName, badgeText, badgeColor, cacheDir }) {
  if (process.platform !== 'win32' || !profileDir || !profileId) return null;
  const iconPath = path.join(profileDir, 'taskbar.ico');
  const metaPath = path.join(profileDir, 'taskbar.meta.json');
  const { line1, line2 } = formatBadgeLines(profileName, badgeText);
  const colorHex = pickBadgeColor(profileId, badgeColor);
  const sig = JSON.stringify({ line1, line2, colorHex });

  try {
    if (fs.existsSync(iconPath) && fs.existsSync(metaPath) && await fs.promises.readFile(metaPath, 'utf8') === sig) {
      return { iconPath, line1, line2, colorHex };
    }
  } catch (_) {}

  const helperExe = await warmTaskbarIconHelper(cacheDir);
  const runAsync = (bin, binArgs, timeout) => new Promise((resolve) => {
    execFile(bin, binArgs, { timeout, windowsHide: true }, () => resolve());
  });
  try {
    if (helperExe) {
      await runAsync(helperExe, ['gen', iconPath, line1, line2, colorHex], 5000);
    } else {
      await runAsync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', resolvePsScriptPath(),
        '-IconPath', iconPath,
        '-Line1', line1,
        '-Line2', line2,
        '-ColorHex', colorHex,
        '-TargetPid', '0'
      ], 8000);
    }
    await fs.promises.writeFile(metaPath, sig, 'utf8');
  } catch (_) {}
  return { iconPath, line1, line2, colorHex };
}

/**
 * Stamp the running browser window (pre-visibility via native helper) with its own AppUserModelID and badge HICON.
 */
function applyTaskbarBadge({ profileDir, profileId, profileName, badgeText, badgeColor, pid = 0, cacheDir, helperExe: precompiledExe = null }) {
  if (process.platform !== 'win32') return null;
  if (!profileDir || !profileId) return null;

  const iconPath = path.join(profileDir, 'taskbar.ico');
  const { line1, line2 } = formatBadgeLines(profileName, badgeText);
  const colorHex = pickBadgeColor(profileId, badgeColor);
  const appId = `VeliBrowser.Profile.${String(profileId).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  const displayName = String(profileName || 'Veli Profile').slice(0, 64);
  const helperExe = precompiledExe || (fs.existsSync(getHelperExePath(cacheDir)) ? getHelperExePath(cacheDir) : ensureIconHelperBinarySync(cacheDir));

  let child;
  if (helperExe) {
    child = spawn(helperExe, [
      'stamp',
      iconPath,
      line1,
      line2,
      colorHex,
      appId,
      displayName,
      String(Number(pid) || 0)
    ], {
      detached: false,
      stdio: 'ignore',
      windowsHide: true
    });
  } else {
    child = spawn('powershell.exe', [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy', 'Bypass',
      '-File', resolvePsScriptPath(),
      '-IconPath', iconPath,
      '-Line1', line1,
      '-Line2', line2,
      '-ColorHex', colorHex,
      '-AppId', appId,
      '-DisplayName', displayName,
      '-TargetPid', String(Number(pid) || 0),
    ], {
      detached: false,
      stdio: 'ignore',
      windowsHide: true,
    });
  }

  child.on('error', () => {
    // Non-fatal: browser works normally with default icon if helper cannot spawn
  });

  return { child, iconPath, line1, line2, colorHex, appId };
}

module.exports = {
  BADGE_PALETTE,
  pickBadgeColor,
  formatBadgeLines,
  ensureIconHelperBinarySync,
  warmTaskbarIconHelper,
  ensureProfileTaskbarIco,
  ensureProfileTaskbarIcoAsync,
  applyTaskbarBadge,
  resolvePsScriptPath,
  resolveCsSourcePath
};
