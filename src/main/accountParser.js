const { parseCookiesInput } = require('./cookieManager');

function extractTrailingJson(line) {
  // Scan candidate embedded JSON cookie arrays/objects (`[{...}]` or `{"cookies":...}`)
  // starting at the line beginning or right after a field separator (`|`, `;`, whitespace).
  const regex = /(?:^|[|;\s])(\[\s*\{|\{\s*")/g;
  let match;
  while ((match = regex.exec(line)) !== null) {
    const jsonIdx = match.index + match[0].length - match[1].length;
    const jsonPart = line.slice(jsonIdx).trim().replace(/[|;]+$/, '');
    try {
      const cookies = parseCookiesInput(jsonPart);
      if (cookies.length > 0) {
        return { head: line.slice(0, jsonIdx).replace(/[|;\s]+$/, ''), cookies };
      }
    } catch (_) {}
  }
  return { head: line, cookies: [] };
}

const COOKIE_DOMAIN_PLATFORM_MAP = [
  ['facebook.com', 'facebook'],
  ['instagram.com', 'instagram'],
  ['youtube.com', 'youtube'],
  ['mail.google.com', 'gmail'],
  ['google.com', 'google'],
  ['pinterest.com', 'pinterest'],
  ['tiktok.com', 'tiktok'],
  ['x.com', 'x'],
  ['twitter.com', 'x'],
  ['linkedin.com', 'linkedin'],
  ['snapchat.com', 'snapchat'],
  ['reddit.com', 'reddit'],
  ['threads.net', 'threads'],
  ['telegram.org', 'telegram'],
  ['whatsapp.com', 'whatsapp'],
  ['discord.com', 'discord'],
  ['twitch.tv', 'twitch'],
  ['quora.com', 'quora'],
  ['tumblr.com', 'tumblr'],
  ['medium.com', 'medium'],
  ['bsky.app', 'bluesky'],
  ['vimeo.com', 'vimeo'],
  ['soundcloud.com', 'soundcloud'],
  ['rumble.com', 'rumble'],
  ['kick.com', 'kick'],
  ['spotify.com', 'spotify'],
  ['amazon.', 'amazon'],
  ['ebay.', 'ebay'],
  ['etsy.com', 'etsy'],
  ['shopify.com', 'shopify'],
  ['aliexpress.', 'aliexpress'],
  ['paypal.com', 'paypal'],
  ['fiverr.com', 'fiverr'],
  ['upwork.com', 'upwork'],
  ['yahoo.com', 'yahoo'],
  ['wordpress.com', 'wordpress'],
  ['github.com', 'github'],
  ['live.com', 'outlook'],
  ['outlook.com', 'outlook']
];

function domainMatches(cookieDomain, pattern) {
  const host = String(cookieDomain || '').trim().replace(/^\.+/, '').toLowerCase();
  if (!host) return false;
  if (pattern.endsWith('.')) {
    const stem = pattern.slice(0, -1);
    return host.startsWith(stem + '.') || host.includes('.' + stem + '.');
  }
  return host === pattern || host.endsWith('.' + pattern);
}

function detectPlatformFromFields(account, defaultPlatform = 'auto') {
  if (defaultPlatform && defaultPlatform !== 'auto') return defaultPlatform;
  const idLower = String(account.username || account.email || '').toLowerCase();
  if (account.oauthRefreshToken || /@(outlook|hotmail|live|msn)\./.test(idLower)) return 'outlook';
  if (Array.isArray(account.cookies) && account.cookies.length) {
    for (const [domainPart, plat] of COOKIE_DOMAIN_PLATFORM_MAP) {
      if (account.cookies.some(c => domainMatches(c.domain, domainPart))) {
        return plat;
      }
    }
  }
  if (/@gmail\.com$/i.test(idLower)) return 'gmail';
  if (/^\d{8,}$/.test(String(account.username || '').trim())) return 'facebook';
  return 'facebook';
}

function isLikelyBase32Secret(val) {
  const s = String(val || '').replace(/[\s\-=]+/g, '').toUpperCase();
  return s.length >= 16 && /^[A-Z2-7]+$/.test(s);
}

function parseAccountLine(rawLine, defaultPlatform = 'auto') {
  const trimmed = String(rawLine || '').trim();
  if (!trimmed || trimmed.startsWith('#')) return null;

  const { head, cookies } = extractTrailingJson(trimmed);
  const sep = head.includes('|') ? '|' : (head.includes(';') ? ';' : ':');
  const parts = head.split(sep).map(p => p.trim());

  const acc = {
    username: parts[0] || '',
    password: parts[1] || '',
    twoFactorSecret: '',
    email: '',
    emailPassword: '',
    oauthRefreshToken: '',
    oauthClientId: '',
    cookies,
    proxy: '',
    platform: ''
  };

  if (!acc.username && !acc.cookies.length) return null;

  // Outlook OAuth2 format: email|password|refresh_token|client_id(|proxy)
  const looksLikeOutlook =
    defaultPlatform === 'outlook' ||
    /@(outlook|hotmail|live|msn)\./i.test(acc.username) ||
    (parts[2] && parts[2].length > 40 && parts[3] && /^[0-9a-f-]{20,}$/i.test(parts[3]));

  if (looksLikeOutlook) {
    if (parts[2] && parts[2].length > 30) {
      acc.oauthRefreshToken = parts[2];
      acc.oauthClientId = parts[3] || '';
      if (parts[4]) acc.proxy = parts[4];
    } else if (isLikelyBase32Secret(parts[2])) {
      acc.twoFactorSecret = parts[2];
    }
    acc.email = acc.username;
    acc.platform = detectPlatformFromFields(acc, defaultPlatform);
    return acc;
  }

  // Facebook / Social format:
  // id|pass|2fa|email|emailPass|cookies
  // id|pass|2fa|cookies
  // id|pass|email|emailPass
  // id|pass
  if (parts.length >= 3 && parts[2]) {
    if (parts[2].includes('@') && !isLikelyBase32Secret(parts[2])) {
      acc.email = parts[2];
      acc.emailPassword = parts[3] || '';
    } else {
      acc.twoFactorSecret = parts[2];
      if (parts[3] && parts[3].includes('@')) {
        acc.email = parts[3];
        acc.emailPassword = parts[4] || '';
      }
    }
  }

  acc.platform = detectPlatformFromFields(acc, defaultPlatform);
  return acc;
}

function parseAccountBatch(rawText, defaultPlatform = 'auto') {
  const str = String(rawText || '').trim();
  if (!str) return [];

  if (str.startsWith('[')) {
    try {
      const arr = JSON.parse(str);
      if (Array.isArray(arr)) {
        const parsed = [];
        for (const item of arr) {
          if (!item || typeof item !== 'object') continue;
          let cookies = [];
          try {
            cookies = Array.isArray(item.cookies)
              ? parseCookiesInput(JSON.stringify(item.cookies))
              : (typeof item.cookies === 'string' ? parseCookiesInput(item.cookies) : []);
          } catch (_) {
            cookies = [];
          }
          const acc = {
            username: String(item.username || item.id || item.email || ''),
            password: String(item.password || item.pass || ''),
            twoFactorSecret: String(item.twoFactorSecret || item.twoFa || item['2fa'] || ''),
            email: String(item.email || ''),
            emailPassword: String(item.emailPassword || item.emailPass || ''),
            oauthRefreshToken: String(item.oauthRefreshToken || item.refreshToken || item.token || ''),
            oauthClientId: String(item.oauthClientId || item.clientId || ''),
            cookies,
            proxy: String(item.proxy || ''),
            platform: String(item.platform || '')
          };
          acc.platform = detectPlatformFromFields(acc, defaultPlatform);
          if (acc.username || acc.cookies.length > 0) parsed.push(acc);
        }
        return parsed;
      }
    } catch (_) {}
  }

  const lines = str.split(/\r?\n/);
  const accounts = [];
  for (const line of lines) {
    const parsed = parseAccountLine(line, defaultPlatform);
    if (parsed) accounts.push(parsed);
  }
  return accounts;
}

module.exports = {
  parseAccountLine,
  parseAccountBatch,
  detectPlatformFromFields
};
