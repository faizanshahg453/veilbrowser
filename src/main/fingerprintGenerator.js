const crypto = require('crypto');

const PLATFORMS = [
  { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com', color: '#FF0000', short: 'YT' },
  { id: 'facebook', name: 'Facebook', url: 'https://www.facebook.com', color: '#1877F2', short: 'f' },
  { id: 'instagram', name: 'Instagram', url: 'https://www.instagram.com', color: '#E4405F', short: 'IG' },
  { id: 'gmail', name: 'Gmail', url: 'https://mail.google.com', color: '#EA4335', short: 'M' },
  { id: 'google', name: 'Google', url: 'https://www.google.com', color: '#4285F4', short: 'G' },
  { id: 'pinterest', name: 'Pinterest', url: 'https://www.pinterest.com', color: '#BD081C', short: 'P' },
  { id: 'tiktok', name: 'TikTok', url: 'https://www.tiktok.com', color: '#010101', short: 'TT' },
  { id: 'x', name: 'X / Twitter', url: 'https://x.com', color: '#111111', short: 'X' },
  { id: 'linkedin', name: 'LinkedIn', url: 'https://www.linkedin.com', color: '#0A66C2', short: 'in' },
  { id: 'snapchat', name: 'Snapchat', url: 'https://www.snapchat.com', color: '#FFFC00', short: 'SC', darkText: true },
  { id: 'reddit', name: 'Reddit', url: 'https://www.reddit.com', color: '#FF4500', short: 'R' },
  { id: 'threads', name: 'Threads', url: 'https://www.threads.net', color: '#101010', short: '@' },
  { id: 'telegram', name: 'Telegram', url: 'https://web.telegram.org', color: '#26A5E4', short: 'TG' },
  { id: 'whatsapp', name: 'WhatsApp', url: 'https://web.whatsapp.com', color: '#25D366', short: 'WA' },
  { id: 'discord', name: 'Discord', url: 'https://discord.com', color: '#5865F2', short: 'DC' },
  { id: 'twitch', name: 'Twitch', url: 'https://www.twitch.tv', color: '#9146FF', short: 'TW' },
  { id: 'quora', name: 'Quora', url: 'https://www.quora.com', color: '#B92B27', short: 'Q' },
  { id: 'tumblr', name: 'Tumblr', url: 'https://www.tumblr.com', color: '#35465C', short: 't' },
  { id: 'medium', name: 'Medium', url: 'https://medium.com', color: '#12100E', short: 'Me' },
  { id: 'bluesky', name: 'Bluesky', url: 'https://bsky.app', color: '#0285FF', short: 'BS' },
  { id: 'vimeo', name: 'Vimeo', url: 'https://vimeo.com', color: '#1AB7EA', short: 'V' },
  { id: 'soundcloud', name: 'SoundCloud', url: 'https://soundcloud.com', color: '#FF5500', short: 'SC' },
  { id: 'rumble', name: 'Rumble', url: 'https://rumble.com', color: '#85C742', short: 'RB' },
  { id: 'kick', name: 'Kick', url: 'https://kick.com', color: '#53FC18', short: 'K', darkText: true },
  { id: 'spotify', name: 'Spotify', url: 'https://open.spotify.com', color: '#1DB954', short: 'SP' },
  { id: 'amazon', name: 'Amazon', url: 'https://www.amazon.com', color: '#FF9900', short: 'a', darkText: true },
  { id: 'ebay', name: 'eBay', url: 'https://www.ebay.com', color: '#E53238', short: 'eb' },
  { id: 'etsy', name: 'Etsy', url: 'https://www.etsy.com', color: '#F1641E', short: 'E' },
  { id: 'shopify', name: 'Shopify', url: 'https://www.shopify.com', color: '#7AB55C', short: 'S' },
  { id: 'aliexpress', name: 'AliExpress', url: 'https://www.aliexpress.com', color: '#FF4747', short: 'AE' },
  { id: 'paypal', name: 'PayPal', url: 'https://www.paypal.com', color: '#003087', short: 'PP' },
  { id: 'fiverr', name: 'Fiverr', url: 'https://www.fiverr.com', color: '#1DBF73', short: 'fi' },
  { id: 'upwork', name: 'Upwork', url: 'https://www.upwork.com', color: '#14A800', short: 'Up' },
  { id: 'outlook', name: 'Outlook', url: 'https://outlook.live.com', color: '#0078D4', short: 'O' },
  { id: 'yahoo', name: 'Yahoo', url: 'https://mail.yahoo.com', color: '#6001D2', short: 'Y!' },
  { id: 'wordpress', name: 'WordPress', url: 'https://wordpress.com', color: '#21759B', short: 'W' },
  { id: 'github', name: 'GitHub', url: 'https://github.com', color: '#24292E', short: 'GH' }
];

const OS_PRESETS = {
  windows11: {
    label: 'Windows 11',
    platform: 'Win32',
    uaPlatform: 'Windows',
    uaPlatformVersion: '15.0.0',
    mobile: false,
    maxTouchPoints: 0,
    chromeVersions: ['131.0.0.0', '132.0.0.0', '133.0.0.0', '134.0.0.0'],
    resolutions: [
      { width: 1920, height: 1080, dpr: 1 },
      { width: 2560, height: 1440, dpr: 1 },
      { width: 1536, height: 864, dpr: 1.25 },
      { width: 1366, height: 768, dpr: 1 },
      { width: 1680, height: 1050, dpr: 1 }
    ],
    gpus: [
      { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
      { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
      { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 770 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
      { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 6700 XT Direct3D11 vs_5_0 ps_5_0, D3D11)' }
    ],
    cpuCores: [4, 6, 8, 12, 16],
    memories: [8, 16, 32],
    fonts: ['Arial', 'Arial Black', 'Bahnschrift', 'Calibri', 'Cambria', 'Cambria Math', 'Consolas', 'Georgia', 'Segoe UI', 'Tahoma', 'Trebuchet MS', 'Verdana']
  },
  windows10: {
    label: 'Windows 10',
    platform: 'Win32',
    uaPlatform: 'Windows',
    uaPlatformVersion: '10.0.0',
    mobile: false,
    maxTouchPoints: 0,
    chromeVersions: ['130.0.0.0', '131.0.0.0', '132.0.0.0', '133.0.0.0'],
    resolutions: [
      { width: 1920, height: 1080, dpr: 1 },
      { width: 1366, height: 768, dpr: 1 },
      { width: 1440, height: 900, dpr: 1 }
    ],
    gpus: [
      { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1060 6GB Direct3D11 vs_5_0 ps_5_0, D3D11)' },
      { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) HD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)' }
    ],
    cpuCores: [4, 6, 8],
    memories: [8, 16],
    fonts: ['Arial', 'Calibri', 'Cambria', 'Consolas', 'Georgia', 'Segoe UI', 'Tahoma', 'Verdana']
  },
  macos_arm: {
    label: 'macOS Apple Silicon',
    platform: 'MacIntel',
    uaPlatform: 'macOS',
    uaPlatformVersion: '14.6.0',
    mobile: false,
    maxTouchPoints: 0,
    chromeVersions: ['131.0.0.0', '132.0.0.0', '133.0.0.0', '134.0.0.0'],
    resolutions: [
      { width: 1440, height: 900, dpr: 2 },
      { width: 1512, height: 982, dpr: 2 },
      { width: 1728, height: 1117, dpr: 2 }
    ],
    gpus: [
      { vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)' },
      { vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)' }
    ],
    cpuCores: [8, 10, 12],
    memories: [8, 16, 24, 32],
    fonts: ['SF Pro Text', 'Helvetica Neue', 'Arial', 'Avenir', 'Menlo', 'Monaco', 'Times New Roman']
  },
  macos_intel: {
    label: 'macOS Intel',
    platform: 'MacIntel',
    uaPlatform: 'macOS',
    uaPlatformVersion: '13.6.0',
    mobile: false,
    maxTouchPoints: 0,
    chromeVersions: ['130.0.0.0', '131.0.0.0', '132.0.0.0'],
    resolutions: [
      { width: 1440, height: 900, dpr: 2 },
      { width: 1680, height: 1050, dpr: 2 }
    ],
    gpus: [
      { vendor: 'Google Inc. (Intel Inc.)', renderer: 'ANGLE (Intel Inc., Intel(R) Iris(TM) Plus Graphics 655, OpenGL 4.1)' }
    ],
    cpuCores: [4, 8, 12],
    memories: [8, 16],
    fonts: ['Helvetica Neue', 'Arial', 'Menlo', 'Monaco', 'Georgia']
  },
  android_mobile: {
    label: 'Android Mobile',
    platform: 'Linux armv8l',
    osVersion: '14',
    uaPlatform: 'Android',
    uaPlatformVersion: '14.0.0',
    mobile: true,
    maxTouchPoints: 5,
    chromeVersions: ['131.0.0.0', '132.0.0.0', '133.0.0.0'],
    deviceModels: ['Pixel 8', 'Pixel 9 Pro', 'SM-S928B', 'OnePlus 12'],
    resolutions: [
      { width: 412, height: 915, dpr: 2.625 },
      { width: 393, height: 873, dpr: 2.75 }
    ],
    gpus: [
      { vendor: 'Qualcomm', renderer: 'Adreno (TM) 750' },
      { vendor: 'ARM', renderer: 'Mali-G715' }
    ],
    cpuCores: [8],
    memories: [8, 12],
    fonts: ['Roboto', 'Noto Sans', 'Droid Sans']
  }
};

const DEFAULT_TIMEZONE = 'Asia/Karachi';

const TIMEZONES = [
  { tz: 'Asia/Karachi', locale: 'en-PK', languages: ['en-PK', 'en-US', 'en'] },
  { tz: 'America/New_York', locale: 'en-US', languages: ['en-US', 'en'] },
  { tz: 'America/Chicago', locale: 'en-US', languages: ['en-US', 'en'] },
  { tz: 'America/Los_Angeles', locale: 'en-US', languages: ['en-US', 'en'] },
  { tz: 'Europe/London', locale: 'en-GB', languages: ['en-GB', 'en'] },
  { tz: 'Europe/Berlin', locale: 'de-DE', languages: ['de-DE', 'de', 'en'] },
  { tz: 'Europe/Paris', locale: 'fr-FR', languages: ['fr-FR', 'fr', 'en'] },
  { tz: 'Asia/Dubai', locale: 'en-AE', languages: ['en-US', 'en', 'ar'] },
  { tz: 'Asia/Singapore', locale: 'en-SG', languages: ['en-SG', 'en'] },
  { tz: 'Australia/Sydney', locale: 'en-AU', languages: ['en-AU', 'en'] }
];

const COUNTRY_LOCALES = {
  PK: { locale: 'en-PK', languages: ['en-PK', 'en-US', 'en'] },
  US: { locale: 'en-US', languages: ['en-US', 'en'] },
  GB: { locale: 'en-GB', languages: ['en-GB', 'en'] },
  CA: { locale: 'en-CA', languages: ['en-CA', 'en-US', 'en'] },
  AU: { locale: 'en-AU', languages: ['en-AU', 'en'] },
  DE: { locale: 'de-DE', languages: ['de-DE', 'de', 'en'] },
  FR: { locale: 'fr-FR', languages: ['fr-FR', 'fr', 'en'] },
  NL: { locale: 'nl-NL', languages: ['nl-NL', 'nl', 'en'] },
  ES: { locale: 'es-ES', languages: ['es-ES', 'es', 'en'] },
  IT: { locale: 'it-IT', languages: ['it-IT', 'it', 'en'] },
  AE: { locale: 'en-AE', languages: ['en-US', 'en', 'ar'] },
  SG: { locale: 'en-SG', languages: ['en-SG', 'en'] },
  IN: { locale: 'en-IN', languages: ['en-IN', 'en'] },
  BR: { locale: 'pt-BR', languages: ['pt-BR', 'pt', 'en'] },
  JP: { locale: 'ja-JP', languages: ['ja-JP', 'ja', 'en'] }
};

function pick(arr) {
  return arr[crypto.randomInt(0, arr.length)];
}

function buildUserAgent(presetKey, preset, chromeVersion, deviceModel) {
  if (presetKey === 'windows11' || presetKey === 'windows10') {
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
  }
  if (presetKey === 'macos_arm' || presetKey === 'macos_intel') {
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
  }
  return `Mozilla/5.0 (Linux; Android ${preset.osVersion || '14'}; ${deviceModel}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Mobile Safari/537.36`;
}

function resolveTimezoneInfo(timezone, countryCode) {
  const tz = timezone && timezone !== 'auto' ? timezone : DEFAULT_TIMEZONE;
  const known = TIMEZONES.find(t => t.tz === tz);
  if (countryCode && COUNTRY_LOCALES[countryCode.toUpperCase()]) {
    const loc = COUNTRY_LOCALES[countryCode.toUpperCase()];
    return { tz, locale: loc.locale, languages: loc.languages };
  }
  if (known) return known;
  return { tz, locale: 'en-US', languages: ['en-US', 'en'] };
}

function generateFingerprint(presetKey = 'random', options = {}) {
  const hostDefaults = process.platform === 'win32'
    ? ['windows11', 'windows11', 'windows10']
    : process.platform === 'darwin'
      ? ['macos_arm', 'macos_intel']
      : ['windows11', 'windows10', 'macos_arm', 'macos_intel'];
  const resolvedKey = presetKey === 'random' || !OS_PRESETS[presetKey]
    ? pick(hostDefaults)
    : presetKey;

  const preset = OS_PRESETS[resolvedKey];
  const chromeVersion = pick(preset.chromeVersions);
  const majorVersion = chromeVersion.split('.')[0];
  const resolution = pick(preset.resolutions);
  const gpu = pick(preset.gpus);
  const deviceModel = preset.deviceModels ? pick(preset.deviceModels) : '';
  const tzInfo = resolveTimezoneInfo(options.timezone || DEFAULT_TIMEZONE, options.countryCode);

  const seed = crypto.randomBytes(4).readUInt32BE(0);
  const userAgent = buildUserAgent(resolvedKey, preset, chromeVersion, deviceModel);
  const taskbarOffset = preset.mobile ? 0 : (resolvedKey.startsWith('macos') ? 25 : 40);

  return {
    osPreset: resolvedKey,
    osLabel: preset.label,
    seed,
    userAgent,
    platform: preset.platform,
    mobile: preset.mobile,
    deviceModel,
    doNotTrack: null,
    userAgentData: {
      brands: [
        { brand: 'Not(A:Brand', version: '99' },
        { brand: 'Google Chrome', version: majorVersion },
        { brand: 'Chromium', version: majorVersion }
      ],
      mobile: preset.mobile,
      platform: preset.uaPlatform,
      platformVersion: preset.uaPlatformVersion,
      architecture: resolvedKey === 'macos_arm' ? 'arm' : (preset.mobile ? 'arm' : 'x86'),
      bitness: '64',
      model: deviceModel
    },
    screen: {
      width: resolution.width,
      height: resolution.height,
      availWidth: resolution.width,
      availHeight: resolution.height - taskbarOffset,
      colorDepth: 24,
      pixelDepth: 24,
      devicePixelRatio: resolution.dpr
    },
    hardware: {
      hardwareConcurrency: pick(preset.cpuCores),
      deviceMemory: pick(preset.memories),
      maxTouchPoints: preset.maxTouchPoints
    },
    webgl: {
      vendor: gpu.vendor,
      renderer: gpu.renderer,
      imageMode: 'real'
    },
    canvas: { mode: 'noise', noiseLevel: 2 },
    audio: { mode: 'noise' },
    clientRects: { mode: 'noise' },
    svg: { mode: 'noise' },
    media: {
      microphones: 1,
      cameras: 1,
      speakers: 1,
      batteryCharging: false,
      batteryLevel: Number((0.45 + (crypto.randomInt(0, 50) / 100)).toFixed(2)),
      rtt: pick([50, 100, 150, 200]),
      downlink: Number((3.5 + (crypto.randomInt(0, 65) / 10)).toFixed(2))
    },
    webrtc: { mode: 'disable_non_proxied_udp' },
    timezone: tzInfo.tz,
    locale: tzInfo.locale,
    languages: tzInfo.languages,
    geolocationMode: 'proxy',
    geolocation: options.geolocation || null,
    fontsMode: 'custom',
    fonts: preset.fonts
  };
}

function alignFingerprintToGeo(fingerprint, geo) {
  if (!fingerprint || !geo) return fingerprint;
  const tzInfo = resolveTimezoneInfo(geo.timezone || fingerprint.timezone, geo.countryCode);
  return {
    ...fingerprint,
    timezone: tzInfo.tz,
    locale: tzInfo.locale,
    languages: tzInfo.languages,
    geolocation: (typeof geo.lat === 'number' && typeof geo.lon === 'number')
      ? { latitude: geo.lat, longitude: geo.lon, accuracy: 25 }
      : fingerprint.geolocation || null
  };
}

function alignFingerprintToBrowser(fingerprint, browserVersion) {
  if (!fingerprint || !browserVersion) return fingerprint;
  const match = String(browserVersion).match(/^(\d+)\./);
  if (!match) return fingerprint;
  const actualMajor = match[1];
  const fullVer = `${actualMajor}.0.0.0`;
  const updated = { ...fingerprint };
  if (typeof updated.userAgent === 'string' && /Chrome\/\d+\.\d+\.\d+\.\d+/.test(updated.userAgent)) {
    updated.userAgent = updated.userAgent.replace(/Chrome\/\d+\.\d+\.\d+\.\d+/, `Chrome/${fullVer}`);
  }
  if (updated.userAgentData && Array.isArray(updated.userAgentData.brands)) {
    updated.userAgentData = {
      ...updated.userAgentData,
      fullVersion: browserVersion,
      brands: updated.userAgentData.brands.map(b =>
        (b.brand === 'Google Chrome' || b.brand === 'Chromium')
          ? { ...b, version: actualMajor }
          : b
      )
    };
  }
  return updated;
}

module.exports = {
  PLATFORMS,
  OS_PRESETS,
  TIMEZONES,
  DEFAULT_TIMEZONE,
  generateFingerprint,
  alignFingerprintToGeo,
  alignFingerprintToBrowser
};
