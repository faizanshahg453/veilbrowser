const http = require('http');

function parseNetscapeCookies(text) {
  const cookies = [];
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const parts = line.split('\t');
    if (parts.length < 7) continue;
    const [domain, , path, secure, expires, name, value] = parts;
    cookies.push({
      name: name.trim(),
      value: value.trim(),
      domain: domain.trim(),
      path: path.trim() || '/',
      secure: secure.trim().toUpperCase() === 'TRUE',
      httpOnly: false,
      expires: Number(expires) > 0 ? Number(expires) : undefined
    });
  }
  return cookies;
}

function parseCookiesInput(rawText) {
  const str = String(rawText || '').trim();
  if (!str) return [];
  if (str.startsWith('[') || str.startsWith('{')) {
    const parsed = JSON.parse(str);
    const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed.cookies) ? parsed.cookies : []);
    return arr
      .filter(c => c && c.name && c.domain)
      .map(c => ({
        name: String(c.name),
        value: String(c.value ?? ''),
        domain: String(c.domain),
        path: String(c.path || '/'),
        secure: Boolean(c.secure),
        httpOnly: Boolean(c.httpOnly),
        sameSite: c.sameSite === 'Strict' || c.sameSite === 'Lax' || c.sameSite === 'None' ? c.sameSite : undefined,
        expires: typeof c.expirationDate === 'number' ? c.expirationDate : (typeof c.expires === 'number' ? c.expires : undefined)
      }));
  }
  return parseNetscapeCookies(str);
}

async function fetchCdpWsUrl(port) {
  return new Promise((resolve, reject) => {
    http.get(`http://127.0.0.1:${port}/json`, (res) => {
      let data = '';
      res.on('data', d => (data += d));
      res.on('end', () => {
        try {
          const pages = JSON.parse(data).filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
          resolve(pages[0]?.webSocketDebuggerUrl || null);
        } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

async function injectCookiesViaCdp(port, cookies) {
  if (!cookies || !cookies.length || typeof WebSocket === 'undefined') return 0;
  const wsUrl = await fetchCdpWsUrl(port);
  if (!wsUrl) return 0;

  return new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    ws.onopen = () => {
      ws.send(JSON.stringify({ id: 1, method: 'Network.setCookies', params: { cookies } }));
    };
    ws.onmessage = () => {
      try { ws.close(); } catch (_) {}
      resolve(cookies.length);
    };
    ws.onerror = () => resolve(0);
    setTimeout(() => { try { ws.close(); } catch (_) {} resolve(cookies.length); }, 1500);
  });
}

async function exportCookiesViaCdp(port) {
  if (typeof WebSocket === 'undefined') throw new Error('WebSocket unavailable');
  const wsUrl = await fetchCdpWsUrl(port);
  if (!wsUrl) throw new Error('Profile browser is not reachable via CDP');

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    ws.onopen = () => {
      ws.send(JSON.stringify({ id: 1, method: 'Network.getAllCookies' }));
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.id === 1) {
          ws.close();
          resolve(msg.result?.cookies || []);
        }
      } catch (e) { reject(e); }
    };
    ws.onerror = () => reject(new Error('Failed to read cookies from running browser'));
    setTimeout(() => reject(new Error('Timed out reading cookies')), 4000);
  });
}

module.exports = {
  parseCookiesInput,
  injectCookiesViaCdp,
  exportCookiesViaCdp
};
