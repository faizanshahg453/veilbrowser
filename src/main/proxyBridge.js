const http = require('http');
const net = require('net');
const tls = require('tls');
const { URL } = require('url');

function parseProxy(raw) {
  if (!raw || !raw.trim()) return null;
  let str = raw.trim();

  if (!str.includes('://')) {
    const parts = str.split(':');
    if (parts.length === 4) {
      return { protocol: 'http', host: parts[0], port: Number(parts[1]), username: parts[2], password: parts[3] };
    }
    if (parts.length === 2) {
      return { protocol: 'http', host: parts[0], port: Number(parts[1]), username: '', password: '' };
    }
    str = 'http://' + str;
  }

  const u = new URL(str);
  return {
    protocol: u.protocol.replace(':', '').toLowerCase(),
    host: u.hostname,
    port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80),
    username: decodeURIComponent(u.username || ''),
    password: decodeURIComponent(u.password || '')
  };
}

function connectSocks5(proxy, targetHost, targetPort) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxy.port, proxy.host);
    let stage = 'greeting';
    let buffer = Buffer.alloc(0);

    const cleanup = (err) => { socket.destroy(); reject(err); };
    socket.setTimeout(15000, () => cleanup(new Error('SOCKS5 connection timeout')));
    socket.on('error', reject);

    socket.on('connect', () => {
      const hasAuth = Boolean(proxy.username || proxy.password);
      socket.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
    });

    const sendConnect = () => {
      stage = 'connect';
      const hostBuf = Buffer.from(targetHost, 'utf8');
      if (hostBuf.length > 255) {
        return cleanup(new Error('SOCKS5 target hostname exceeds 255 bytes'));
      }
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(targetPort, 0);
      socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf]));
    };

    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (stage === 'greeting') {
        if (buffer.length < 2) return;
        const method = buffer[1];
        buffer = buffer.subarray(2);
        if (method === 0xff) return cleanup(new Error('SOCKS5 no acceptable auth method'));
        if (method === 0x02) {
          stage = 'auth';
          const uBuf = Buffer.from(proxy.username || '', 'utf8');
          const pBuf = Buffer.from(proxy.password || '', 'utf8');
          socket.write(Buffer.concat([Buffer.from([0x01, uBuf.length]), uBuf, Buffer.from([pBuf.length]), pBuf]));
        } else {
          sendConnect();
        }
      } else if (stage === 'auth') {
        if (buffer.length < 2) return;
        const status = buffer[1];
        buffer = buffer.subarray(2);
        if (status !== 0x00) return cleanup(new Error('SOCKS5 authentication failed'));
        sendConnect();
      } else if (stage === 'connect') {
        if (buffer.length < 4) return;
        const rep = buffer[1];
        const atyp = buffer[3];
        let needed = 4;
        if (atyp === 0x01) needed = 10;
        else if (atyp === 0x03) {
          if (buffer.length < 5) return;
          needed = 5 + buffer[4] + 2;
        } else if (atyp === 0x04) needed = 22;

        if (buffer.length < needed) return;
        if (rep !== 0x00) return cleanup(new Error(`SOCKS5 connect failed with code ${rep}`));
        socket.removeAllListeners('data');
        socket.setTimeout(0);
        resolve({ socket, leftover: buffer.subarray(needed) });
      }
    });
  });
}

function connectHttpTunnel(proxy, targetHost, targetPort) {
  return new Promise((resolve, reject) => {
    const socket = proxy.protocol === 'https'
      ? tls.connect({ host: proxy.host, port: proxy.port, servername: proxy.host })
      : net.connect(proxy.port, proxy.host);
    let headerBuf = '';

    socket.setTimeout(15000, () => { socket.destroy(); reject(new Error('HTTP proxy tunnel timeout')); });
    socket.on('error', reject);

    const onReady = () => {
      let req = `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n`;
      if (proxy.username || proxy.password) {
        req += `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}\r\n`;
      }
      socket.write(req + '\r\n');
    };

    if (proxy.protocol === 'https') socket.on('secureConnect', onReady);
    else socket.on('connect', onReady);

    socket.on('data', (chunk) => {
      headerBuf += chunk.toString('latin1');
      const idx = headerBuf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      const statusLine = headerBuf.slice(0, headerBuf.indexOf('\r\n'));
      const match = statusLine.match(/HTTP\/\d\.\d\s+(\d+)/);
      const code = match ? Number(match[1]) : 0;
      if (code < 200 || code >= 300) {
        socket.destroy();
        return reject(new Error(`Upstream proxy rejected CONNECT: ${statusLine}`));
      }
      socket.removeAllListeners('data');
      socket.setTimeout(0);
      resolve({ socket, leftover: Buffer.from(headerBuf.slice(idx + 4), 'latin1') });
    });
  });
}

function startProxyBridge(proxyConfig) {
  const proxy = typeof proxyConfig === 'string' ? parseProxy(proxyConfig) : proxyConfig;
  if (!proxy || !proxy.host || !proxy.port) return Promise.resolve(null);

  const activeSockets = new Set();
  const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 32 });
  const server = http.createServer(async (req, res) => {
    req.on('error', () => {});
    try {
      const targetUrl = new URL(req.url);
      const targetPort = Number(targetUrl.port) || (targetUrl.protocol === 'https:' ? 443 : 80);

      if (proxy.protocol === 'socks5' || proxy.protocol === 'socks5h') {
        const { socket } = await connectSocks5(proxy, targetUrl.hostname, targetPort);
        activeSockets.add(socket);
        socket.on('close', () => activeSockets.delete(socket));
        let rawReq = `${req.method} ${targetUrl.pathname}${targetUrl.search} HTTP/1.1\r\n`;
        for (const [k, v] of Object.entries(req.headers)) {
          if (k.toLowerCase() !== 'proxy-connection') rawReq += `${k}: ${v}\r\n`;
        }
        socket.write(rawReq + 'Connection: close\r\n\r\n');
        socket.on('error', () => { try { res.socket?.destroy(); } catch (_) {} });
        res.socket?.on('error', () => { try { socket.destroy(); } catch (_) {} });
        req.pipe(socket);
        socket.pipe(res.socket);
      } else {
        const headers = { ...req.headers };
        if (proxy.username || proxy.password) {
          headers['proxy-authorization'] = `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}`;
        }
        const upstreamReq = http.request({
          host: proxy.host, port: proxy.port, method: req.method, path: req.url, headers, agent: httpAgent
        }, (upstreamRes) => {
          if (!res.headersSent) res.writeHead(upstreamRes.statusCode, upstreamRes.headers);
          upstreamRes.pipe(res);
        });
        upstreamReq.on('error', () => {
          try {
            if (!res.headersSent) res.writeHead(502);
            if (!res.writableEnded) res.end('Upstream proxy error');
          } catch (_) {}
        });
        req.pipe(upstreamReq);
      }
    } catch {
      try {
        if (!res.headersSent) res.writeHead(502);
        if (!res.writableEnded) res.end('Proxy bridge error');
      } catch (_) {}
    }
  });

  server.on('connection', (sock) => {
    activeSockets.add(sock);
    sock.on('close', () => activeSockets.delete(sock));
  });

  server.on('connect', async (req, clientSocket, head) => {
    const colonIdx = req.url.lastIndexOf(':');
    const rawHost = colonIdx > 0 ? req.url.slice(0, colonIdx) : req.url;
    const targetHost = rawHost.replace(/^\[|\]$/g, '');
    const targetPort = colonIdx > 0 ? (Number(req.url.slice(colonIdx + 1)) || 443) : 443;
    try {
      const { socket: upstreamSocket, leftover } =
        proxy.protocol === 'socks5' || proxy.protocol === 'socks5h'
          ? await connectSocks5(proxy, targetHost, targetPort)
          : await connectHttpTunnel(proxy, targetHost, targetPort);

      activeSockets.add(upstreamSocket);
      const cleanupPair = () => {
        activeSockets.delete(upstreamSocket);
        try { clientSocket.destroy(); } catch (_) {}
        try { upstreamSocket.destroy(); } catch (_) {}
      };
      upstreamSocket.on('error', cleanupPair);
      upstreamSocket.on('close', () => {
        activeSockets.delete(upstreamSocket);
        try { clientSocket.destroy(); } catch (_) {}
      });
      clientSocket.on('error', cleanupPair);
      clientSocket.on('close', () => { try { upstreamSocket.destroy(); } catch (_) {} });

      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) upstreamSocket.write(head);
      if (leftover && leftover.length) clientSocket.write(leftover);
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    } catch {
      try {
        clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        clientSocket.destroy();
      } catch (_) {}
    }
  });

  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        port: addr.port,
        url: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise((res) => {
          httpAgent.destroy();
          for (const sock of activeSockets) {
            try { sock.destroy(); } catch (_) {}
          }
          activeSockets.clear();
          server.close(res);
        })
      });
    });
  });
}

function queryGeoThroughBridge(bridgePort, reqOpts) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: bridgePort,
      method: 'GET',
      path: reqOpts.path,
      headers: { Host: reqOpts.host },
      timeout: 12000
    }, (res) => {
      let body = '';
      res.on('data', d => (body += d));
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch { reject(new Error('Invalid JSON from IP check service')); }
      });
    });
    req.on('timeout', () => { req.destroy(); reject(new Error('Proxy check timed out')); });
    req.on('error', reject);
    req.end();
  });
}

async function checkProxy(rawProxy) {
  const parsed = parseProxy(rawProxy);
  if (!parsed) return { ok: false, error: 'Invalid proxy format' };

  let bridge = null;
  const start = Date.now();
  try {
    bridge = await startProxyBridge(parsed);
    let geo = null;

    // Primary: ip-api.com
    try {
      const r1 = await queryGeoThroughBridge(bridge.port, {
        host: 'ip-api.com',
        path: 'http://ip-api.com/json/?fields=status,country,countryCode,city,timezone,query,isp,lat,lon'
      });
      if (r1 && r1.status === 'success') {
        geo = {
          ok: true,
          ip: r1.query || '',
          country: r1.country || '',
          countryCode: r1.countryCode || '',
          city: r1.city || '',
          timezone: r1.timezone || '',
          isp: r1.isp || '',
          lat: typeof r1.lat === 'number' ? r1.lat : null,
          lon: typeof r1.lon === 'number' ? r1.lon : null
        };
      }
    } catch (_) {}

    // Fallback: ipwho.is (no API key, prevents ip-api 45/min rate-limit blocks)
    if (!geo) {
      const r2 = await queryGeoThroughBridge(bridge.port, {
        host: 'ipwho.is',
        path: 'http://ipwho.is/'
      });
      if (r2 && r2.success) {
        geo = {
          ok: true,
          ip: r2.ip || '',
          country: r2.country || '',
          countryCode: r2.country_code || '',
          city: r2.city || '',
          timezone: r2.timezone?.id || '',
          isp: r2.connection?.isp || '',
          lat: typeof r2.latitude === 'number' ? r2.latitude : null,
          lon: typeof r2.longitude === 'number' ? r2.longitude : null
        };
      }
    }

    if (!geo) {
      return { ok: false, latencyMs: Date.now() - start, error: 'Proxy check failed across geo providers' };
    }
    return { ...geo, latencyMs: Date.now() - start };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - start, error: err.message };
  } finally {
    if (bridge) await bridge.close();
  }
}

module.exports = { parseProxy, startProxyBridge, checkProxy };
