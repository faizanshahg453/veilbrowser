const http = require('http');

function normalizeSameSite(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'strict') return 'Strict';
  if (s === 'lax') return 'Lax';
  if (s === 'none' || s === 'no_restriction') return 'None';
  return undefined;
}

function parseNetscapeCookies(text) {
  const cookies = [];
  const lines = String(text || '').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let rawLine = line;
    let httpOnly = false;
    if (trimmed.startsWith('#HttpOnly_')) {
      httpOnly = true;
      rawLine = trimmed.slice('#HttpOnly_'.length);
    } else if (trimmed.startsWith('#')) {
      continue;
    }
    const parts = rawLine.split('\t');
    if (parts.length < 7) continue;
    const [domain, , path, secure, expires, name, value] = parts;
    cookies.push({
      name: name.trim(),
      value: value.trim(),
      domain: domain.trim(),
      path: path.trim() || '/',
      secure: secure.trim().toUpperCase() === 'TRUE',
      httpOnly,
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
        sameSite: normalizeSameSite(c.sameSite),
        expires: typeof c.expirationDate === 'number' ? c.expirationDate : (typeof c.expires === 'number' ? c.expires : undefined)
      }));
  }
  return parseNetscapeCookies(str);
}

async function fetchCdpWsUrl(port) {
  return new Promise((resolve, reject) => {
    const req = http.get(`http://127.0.0.1:${port}/json`, { timeout: 4000 }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`CDP endpoint returned HTTP ${res.statusCode}`));
      }
      let data = '';
      res.on('data', d => (data += d));
      res.on('error', reject);
      res.on('end', () => {
        try {
          const pages = JSON.parse(data).filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
          resolve(pages[0]?.webSocketDebuggerUrl || null);
        } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Timed out contacting browser CDP endpoint')));
    req.on('error', reject);
  });
}

async function injectCookiesViaCdp(port, cookies) {
  if (!cookies || !cookies.length || typeof WebSocket === 'undefined') return 0;
  const wsUrl = await fetchCdpWsUrl(port);
  if (!wsUrl) return 0;

  return new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    let timer = null;
    const finish = (count) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { ws.close(); } catch (_) {}
      resolve(count);
    };
    timer = setTimeout(() => finish(0), 2500);
    ws.onopen = () => {
      try {
        ws.send(JSON.stringify({ id: 1, method: 'Network.setCookies', params: { cookies } }));
      } catch {
        finish(0);
      }
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.id !== 1) return;
        finish(msg.error ? 0 : cookies.length);
      } catch (_) {}
    };
    ws.onerror = () => finish(0);
    ws.onclose = () => finish(0);
  });
}

async function exportCookiesViaCdp(port) {
  if (typeof WebSocket === 'undefined') throw new Error('WebSocket unavailable');
  const wsUrl = await fetchCdpWsUrl(port);
  if (!wsUrl) throw new Error('Profile browser is not reachable via CDP');

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settled = false;
    let timer = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      try { ws.close(); } catch (_) {}
    };
    const succeed = (val) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    timer = setTimeout(() => fail(new Error('Timed out reading cookies')), 4000);
    ws.onopen = () => {
      try {
        ws.send(JSON.stringify({ id: 1, method: 'Network.getAllCookies' }));
      } catch (e) {
        fail(e);
      }
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.id !== 1) return;
        if (msg.error) return fail(new Error(msg.error.message || 'CDP cookie read error'));
        succeed(msg.result?.cookies || []);
      } catch (e) {
        fail(e);
      }
    };
    ws.onerror = () => fail(new Error('Failed to read cookies from running browser'));
    ws.onclose = () => {
      if (!settled) fail(new Error('CDP connection closed while reading cookies'));
    };
  });
}

module.exports = {
  parseCookiesInput,
  injectCookiesViaCdp,
  exportCookiesViaCdp
};
