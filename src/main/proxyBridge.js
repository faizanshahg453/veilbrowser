const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const dns = require('dns');
const { URL } = require('url');
const { assertPublicHttpUrl } = require('./securityUtils');

const ENDPOINT_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_ENDPOINT_CACHE = 500;
const MAX_EXIT_DNS_CACHE = 1000;
const MAX_HTTP_TUNNEL_HDR_BYTES = 32768;
const endpointCache = new Map();
const endpointInflight = new Map();

function setBoundedCache(map, key, value, maxEntries) {
  if (map.size >= maxEntries) {
    const now = Date.now();
    for (const [k, v] of map.entries()) {
      if (v && v.expiresAt && v.expiresAt <= now) map.delete(k);
    }
    while (map.size >= maxEntries) {
      const oldestKey = map.keys().next().value;
      if (oldestKey === undefined) break;
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

function parseAuthorityHostPort(authority, defaultPort = 443) {
  const s = String(authority || '').trim();
  const bracketEnd = s.lastIndexOf(']');
  const colonIdx = s.lastIndexOf(':');
  if (colonIdx > bracketEnd && colonIdx > 0) {
    const rawHost = s.slice(0, colonIdx).replace(/^\[|\]$/g, '');
    const port = Number(s.slice(colonIdx + 1)) || defaultPort;
    return { targetHost: rawHost, targetPort: port };
  }
  return { targetHost: s.replace(/^\[|\]$/g, ''), targetPort: defaultPort };
}

function attachSocketCleanup(socket, listeners) {
  for (const [ev, fn] of Object.entries(listeners)) {
    if (typeof fn === 'function') socket.removeListener(ev, fn);
  }
}

function tuneSocket(socket) {
  if (!socket || socket.destroyed) return socket;
  try { socket.setNoDelay(true); } catch (_) {}
  try { socket.setKeepAlive(true, 15000); } catch (_) {}
  return socket;
}

function clearProxyEndpointCache() {
  endpointCache.clear();
}

function parseProxy(raw) {
  if (!raw || !raw.trim()) return null;
  let str = raw.trim();

  if (!str.includes('://')) {
    if (!str.startsWith('[')) {
      const parts = str.split(':');
      if (parts.length === 4) {
        const port = Number(parts[1]);
        if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
        return { protocol: 'http', host: parts[0], port, username: parts[2], password: parts[3] };
      }
      if (parts.length === 2) {
        const port = Number(parts[1]);
        if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
        return { protocol: 'http', host: parts[0], port, username: '', password: '' };
      }
    }
    str = 'http://' + str;
  }

  let u;
  try {
    u = new URL(str);
  } catch {
    return null;
  }
  const proto = u.protocol.replace(':', '').toLowerCase();
  const defaultPort = proto === 'https' ? 443 : (proto.startsWith('socks') ? 1080 : 80);
  const port = u.port ? Number(u.port) : defaultPort;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return {
    protocol: proto,
    host,
    port,
    username: decodeURIComponent(u.username || ''),
    password: decodeURIComponent(u.password || '')
  };
}

function probeTcpRtt(address, port, family, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const sock = net.connect({ host: address, port, family: family || undefined });
    tuneSocket(sock);
    let settled = false;
    const done = (err) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      if (err) reject(err);
      else resolve({ address, family: family || net.isIP(address) || 4, rttMs: Math.max(1, Date.now() - t0) });
    };
    sock.setTimeout(timeoutMs, () => done(new Error('TCP probe timeout')));
    sock.once('connect', () => done(null));
    sock.once('error', done);
  });
}

/**
 * Resolve proxy hostname (IPv4 preferred) and race multi-A records to pick & cache the lowest-RTT IP.
 * Eliminates per-socket OS dns.lookup overhead, libuv threadpool queueing, and IPv6 Happy Eyeballs stalls.
 */
async function resolveBestProxyEndpoint(proxy, { forceRefresh = false } = {}) {
  const key = `${proxy.host}:${proxy.port}`;
  const now = Date.now();
  if (!forceRefresh) {
    const cached = endpointCache.get(key);
    if (cached && cached.expiresAt > now) return cached;
  }
  if (endpointInflight.has(key)) return endpointInflight.get(key);

  const task = (async () => {
    try {
      const ipVer = net.isIP(proxy.host);
      let candidates = [];
      if (ipVer) {
        candidates = [{ address: proxy.host, family: ipVer }];
      } else {
        try {
          candidates = await dns.promises.lookup(proxy.host, { family: 4, all: true });
        } catch (_) {}
        if (!candidates.length) {
          candidates = await dns.promises.lookup(proxy.host, { all: true }).catch(() => []);
        }
      }

      if (!candidates.length) {
        return { address: proxy.host, family: 0, gatewayLatencyMs: null, expiresAt: Date.now() + 30000 };
      }

      const unique = [];
      const seen = new Set();
      for (const c of candidates) {
        if (c.address && !seen.has(c.address)) {
          seen.add(c.address);
          unique.push(c);
          if (unique.length >= 4) break;
        }
      }

      // Race probes across candidate IPs; settle shortly after the first reply to prefer lowest RTT without waiting for dead IPs.
      const winner = await new Promise((resolve) => {
        let best = null;
        let finished = 0;
        let graceTimer = null;
        const finish = (entry) => {
          if (graceTimer) clearTimeout(graceTimer);
          resolve(entry);
        };
        unique.forEach((cand) => {
          probeTcpRtt(cand.address, proxy.port, cand.family, 2500).then((res) => {
            finished += 1;
            if (!best || res.rttMs < best.rttMs) best = res;
            if (unique.length === 1 || finished === unique.length) {
              finish(best);
            } else if (!graceTimer) {
              graceTimer = setTimeout(() => finish(best), 40);
            }
          }, () => {
            finished += 1;
            if (finished === unique.length) finish(best);
          });
        });
      });

      const resolved = winner
        ? { address: winner.address, family: winner.family, gatewayLatencyMs: winner.rttMs, expiresAt: Date.now() + ENDPOINT_CACHE_TTL_MS }
        : { address: unique[0].address, family: unique[0].family, gatewayLatencyMs: null, expiresAt: Date.now() + 30000 };

      setBoundedCache(endpointCache, key, resolved, MAX_ENDPOINT_CACHE);
      return resolved;
    } finally {
      endpointInflight.delete(key);
    }
  })();

  endpointInflight.set(key, task);
  return task;
}

function invalidateEndpointCache(proxy) {
  endpointCache.delete(`${proxy.host}:${proxy.port}`);
}

function openTcpToProxy(proxy, endpoint) {
  const host = endpoint?.address || proxy.host;
  const opts = { host, port: proxy.port };
  if (endpoint?.family) opts.family = endpoint.family;
  const sock = net.connect(opts);
  tuneSocket(sock);
  return sock;
}

/**
 * Open and authenticate a SOCKS5 TCP socket up to the ready-for-CONNECT state.
 * Can be pooled ahead of time so browser connections skip TCP SYN + Greeting + Auth (3 RTTs).
 */
function openPreAuthSocks5(proxy, endpoint) {
  return new Promise((resolve, reject) => {
    const socket = openTcpToProxy(proxy, endpoint);
    let stage = 'greeting';
    let buffer = Buffer.alloc(0);
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      attachSocketCleanup(socket, { data: onData, error: onError, close: onClose, timeout: onTimeout, end: onClose });
      socket.setTimeout(0);
      socket.destroy();
      reject(err);
    };
    const onError = (err) => {
      invalidateEndpointCache(proxy);
      fail(err);
    };
    const onClose = () => fail(new Error('SOCKS5 socket closed during handshake'));
    const onTimeout = () => fail(new Error('SOCKS5 handshake timeout'));

    socket.setTimeout(12000);
    socket.once('timeout', onTimeout);
    socket.once('error', onError);
    socket.once('close', onClose);
    socket.once('end', onClose);

    socket.once('connect', () => {
      const hasAuth = Boolean(proxy.username || proxy.password);
      socket.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
    });

    const onData = (chunk) => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      if (stage === 'greeting') {
        if (buffer.length < 2) return;
        const method = buffer[1];
        buffer = buffer.subarray(2);
        if (method === 0xff) return fail(new Error('SOCKS5 no acceptable auth method'));
        if (method === 0x02) {
          stage = 'auth';
          const uBuf = Buffer.from(proxy.username || '', 'utf8');
          const pBuf = Buffer.from(proxy.password || '', 'utf8');
          if (uBuf.length > 255 || pBuf.length > 255) {
            return fail(new Error('SOCKS5 username/password exceeds 255-byte protocol limit'));
          }
          socket.write(Buffer.concat([Buffer.from([0x01, uBuf.length]), uBuf, Buffer.from([pBuf.length]), pBuf]));
        } else {
          settled = true;
          attachSocketCleanup(socket, { data: onData, error: onError, close: onClose, timeout: onTimeout, end: onClose });
          socket.setTimeout(0);
          resolve({ socket, leftover: buffer });
        }
      } else if (stage === 'auth') {
        if (buffer.length < 2) return;
        const status = buffer[1];
        buffer = buffer.subarray(2);
        if (status !== 0x00) return fail(new Error('SOCKS5 authentication failed'));
        settled = true;
        attachSocketCleanup(socket, { data: onData, error: onError, close: onClose, timeout: onTimeout, end: onClose });
        socket.setTimeout(0);
        resolve({ socket, leftover: buffer });
      }
    };
    socket.on('data', onData);
  });
}

function sendSocks5Connect(socket, initialBuf, targetHost, targetPort) {
  return new Promise((resolve, reject) => {
    if (!targetHost || /[\r\n\s]/.test(targetHost) || !Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
      return reject(new Error('Invalid CONNECT target host or port'));
    }
    let buffer = initialBuf && initialBuf.length ? initialBuf : Buffer.alloc(0);
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      attachSocketCleanup(socket, { data: onData, error: onError, close: onClose, timeout: onTimeout });
      socket.setTimeout(0);
      socket.destroy();
      reject(err);
    };

    const onError = (err) => fail(err);
    const onClose = () => fail(new Error('SOCKS5 socket closed before CONNECT reply'));
    const onTimeout = () => fail(new Error('SOCKS5 CONNECT timeout'));

    const onData = (chunk) => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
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
      if (rep !== 0x00) return fail(new Error(`SOCKS5 connect failed with code ${rep}`));

      settled = true;
      attachSocketCleanup(socket, { data: onData, error: onError, close: onClose, timeout: onTimeout });
      socket.setTimeout(0);
      resolve({ socket, leftover: buffer.subarray(needed) });
    };

    socket.setTimeout(15000);
    socket.once('timeout', onTimeout);
    socket.once('error', onError);
    socket.once('close', onClose);
    socket.on('data', onData);

    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort, 0);
    const hostBuf = Buffer.from(targetHost, 'utf8');
    if (hostBuf.length > 255) return fail(new Error('SOCKS5 target hostname exceeds 255 bytes'));
    socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf]));
  });
}

async function connectSocks5(proxy, targetHost, targetPort, endpoint = null) {
  const ep = endpoint || await resolveBestProxyEndpoint(proxy);
  const { socket, leftover } = await openPreAuthSocks5(proxy, ep);
  return sendSocks5Connect(socket, leftover, targetHost, targetPort);
}

/**
 * Connect through a SOCKS4 / SOCKS4a proxy cleanly with TCP_NODELAY.
 */
async function connectSocks4(proxy, targetHost, targetPort, endpoint = null) {
  const ep = endpoint || await resolveBestProxyEndpoint(proxy);
  return new Promise((resolve, reject) => {
    const socket = openTcpToProxy(proxy, ep);
    let buffer = Buffer.alloc(0);
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      attachSocketCleanup(socket, { data: onData, error: onError, close: onClose, timeout: onTimeout, end: onClose });
      socket.setTimeout(0);
      socket.destroy();
      reject(err);
    };

    const onError = (err) => {
      invalidateEndpointCache(proxy);
      fail(err);
    };
    const onClose = () => fail(new Error('SOCKS4 socket closed before connect reply'));
    const onTimeout = () => fail(new Error('SOCKS4 connection timeout'));

    socket.setTimeout(15000);
    socket.once('timeout', onTimeout);
    socket.once('error', onError);
    socket.once('close', onClose);
    socket.once('end', onClose);

    socket.once('connect', () => {
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(targetPort, 0);
      const userBuf = Buffer.from(proxy.username || '', 'utf8');
      if (net.isIPv4(targetHost)) {
        const octets = targetHost.split('.').map(n => Number(n));
        socket.write(Buffer.concat([Buffer.from([0x04, 0x01]), portBuf, Buffer.from(octets), userBuf, Buffer.from([0x00])]));
      } else {
        // SOCKS4a domain forwarding
        const hostBuf = Buffer.from(targetHost, 'utf8');
        socket.write(Buffer.concat([Buffer.from([0x04, 0x01]), portBuf, Buffer.from([0x00, 0x00, 0x00, 0x01]), userBuf, Buffer.from([0x00]), hostBuf, Buffer.from([0x00])]));
      }
    });

    const onData = (chunk) => {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      if (buffer.length < 8) return;
      const cd = buffer[1];
      if (cd !== 0x5a) return fail(new Error(`SOCKS4 connect rejected with code ${cd}`));
      settled = true;
      attachSocketCleanup(socket, { data: onData, error: onError, close: onClose, timeout: onTimeout, end: onClose });
      socket.setTimeout(0);
      resolve({ socket, leftover: buffer.subarray(8) });
    };
    socket.on('data', onData);
  });
}

async function connectHttpTunnel(proxy, targetHost, targetPort, endpoint = null, tlsSessionState = null) {
  if (!targetHost || /[\r\n\s]/.test(targetHost) || !Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
    throw new Error('Invalid CONNECT target host or port');
  }
  const ep = endpoint || await resolveBestProxyEndpoint(proxy);
  return new Promise((resolve, reject) => {
    const isHttps = proxy.protocol === 'https';
    let socket;
    if (isHttps) {
      socket = tls.connect({
        host: ep.address || proxy.host,
        port: proxy.port,
        family: ep.family || undefined,
        servername: proxy.host,
        ALPNProtocols: ['http/1.1'],
        session: tlsSessionState?.session || undefined
      });
      if (tlsSessionState) {
        socket.on('session', (sess) => { tlsSessionState.session = sess; });
      }
    } else {
      socket = openTcpToProxy(proxy, ep);
    }
    tuneSocket(socket);

    let headerBuf = '';
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      attachSocketCleanup(socket, { data: onData, error: onError, close: onClose, timeout: onTimeout, end: onClose });
      socket.setTimeout(0);
      socket.destroy();
      reject(err);
    };
    const onError = (err) => {
      invalidateEndpointCache(proxy);
      fail(err);
    };
    const onClose = () => fail(new Error('HTTP proxy socket closed during CONNECT handshake'));
    const onTimeout = () => fail(new Error('HTTP proxy tunnel timeout'));

    socket.setTimeout(15000);
    socket.once('timeout', onTimeout);
    socket.once('error', onError);
    socket.once('close', onClose);
    socket.once('end', onClose);

    const onReady = () => {
      const hostFmt = net.isIPv6(targetHost) ? `[${targetHost}]` : targetHost;
      let req = `CONNECT ${hostFmt}:${targetPort} HTTP/1.1\r\nHost: ${hostFmt}:${targetPort}\r\nProxy-Connection: keep-alive\r\n`;
      if (proxy.username || proxy.password) {
        req += `Proxy-Authorization: Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}\r\n`;
      }
      socket.write(req + '\r\n');
    };

    if (isHttps) socket.once('secureConnect', onReady);
    else socket.once('connect', onReady);

    const onData = (chunk) => {
      headerBuf += chunk.toString('latin1');
      if (headerBuf.length > MAX_HTTP_TUNNEL_HDR_BYTES) {
        return fail(new Error('HTTP proxy CONNECT response header too large'));
      }
      const idx = headerBuf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      const statusLine = headerBuf.slice(0, headerBuf.indexOf('\r\n'));
      const match = statusLine.match(/HTTP\/\d\.\d\s+(\d+)/);
      const code = match ? Number(match[1]) : 0;
      if (code < 200 || code >= 300) {
        return fail(new Error(`Upstream proxy rejected CONNECT: ${statusLine}`));
      }
      settled = true;
      attachSocketCleanup(socket, { data: onData, error: onError, close: onClose, timeout: onTimeout, end: onClose });
      socket.setTimeout(0);
      resolve({ socket, leftover: Buffer.from(headerBuf.slice(idx + 4), 'latin1') });
    };
    socket.on('data', onData);
  });
}

async function startProxyBridge(proxyConfig, options = {}) {
  const proxy = typeof proxyConfig === 'string' ? parseProxy(proxyConfig) : proxyConfig;
  if (!proxy || !proxy.host || !proxy.port) return null;

  const isSocks5 = proxy.protocol === 'socks5' || proxy.protocol === 'socks5h';
  const isSocks4 = proxy.protocol === 'socks4' || proxy.protocol === 'socks4a';
  const warmPoolSize = isSocks5 ? (Number.isFinite(options.warmPoolSize) ? options.warmPoolSize : 3) : 0;
  const useExitDoh = options.exitDns !== false && proxy.host !== '127.0.0.1' && proxy.host !== 'localhost';
  const tlsSessionState = { session: null };
  const dohTlsSession = { session: null };
  const exitDnsCache = new Map();
  const exitDnsInflight = new Map();
  let dohCooldownUntil = 0;

  // Pre-resolve fastest endpoint right away (typically cached from checkProxy or resolves once before Chrome hits the bridge)
  let cachedEndpoint = null;
  const getEndpoint = async () => {
    if (cachedEndpoint && cachedEndpoint.expiresAt > Date.now()) return cachedEndpoint;
    cachedEndpoint = await resolveBestProxyEndpoint(proxy);
    return cachedEndpoint;
  };
  await getEndpoint().catch(() => null);

  const activeSockets = new Set();
  const warmPool = [];
  let closed = false;
  let replenishing = 0;

  const removeFromWarmPool = (item) => {
    const idx = warmPool.indexOf(item);
    if (idx !== -1) warmPool.splice(idx, 1);
  };

  const replenishWarmPool = () => {
    if (closed || !isSocks5 || warmPoolSize <= 0) return;
    while (warmPool.length + replenishing < warmPoolSize) {
      replenishing += 1;
      getEndpoint()
        .then((ep) => openPreAuthSocks5(proxy, ep))
        .then(({ socket, leftover }) => {
          replenishing = Math.max(0, replenishing - 1);
          if (closed || !socket.writable) {
            try { socket.destroy(); } catch (_) {}
            return;
          }
          const entry = { socket, leftover, createdAt: Date.now() };
          const onIdleDead = () => {
            removeFromWarmPool(entry);
            try { socket.destroy(); } catch (_) {}
          };
          entry.onIdleDead = onIdleDead;
          socket.once('error', onIdleDead);
          socket.once('close', onIdleDead);
          socket.once('end', onIdleDead);
          warmPool.push(entry);
        })
        .catch(() => {
          replenishing = Math.max(0, replenishing - 1);
        });
    }
  };

  if (warmPoolSize > 0) replenishWarmPool();

  const openSocks5WithPool = async (targetHost, targetPort) => {
    const now = Date.now();
    while (warmPool.length) {
      const item = warmPool.shift();
      item.socket.removeListener('error', item.onIdleDead);
      item.socket.removeListener('close', item.onIdleDead);
      item.socket.removeListener('end', item.onIdleDead);
      if (!item.socket.writable || (now - item.createdAt) > 20000) {
        try { item.socket.destroy(); } catch (_) {}
        continue;
      }
      replenishWarmPool();
      try {
        return await sendSocks5Connect(item.socket, item.leftover, targetHost, targetPort);
      } catch (_) {
        try { item.socket.destroy(); } catch (__) {}
      }
    }
    replenishWarmPool();
    const ep = await getEndpoint();
    return connectSocks5(proxy, targetHost, targetPort, ep);
  };

  const openRawTunnelSocket = async (targetHost, targetPort) => {
    if (isSocks5) return openSocks5WithPool(targetHost, targetPort);
    const ep = await getEndpoint();
    if (isSocks4) return connectSocks4(proxy, targetHost, targetPort, ep);
    return connectHttpTunnel(proxy, targetHost, targetPort, ep, tlsSessionState);
  };

  const dohAgent = new https.Agent({ keepAlive: true, maxSockets: 2, keepAliveMsecs: 25000 });
  dohAgent.createConnection = (_opts, cb) => {
    openRawTunnelSocket('1.1.1.1', 443).then(({ socket, leftover }) => {
      if (closed) {
        try { socket.destroy(); } catch (_) {}
        return cb(new Error('Proxy bridge closed'));
      }
      socket.on('error', () => {});
      activeSockets.add(socket);
      socket.on('close', () => activeSockets.delete(socket));
      if (leftover && leftover.length) socket.unshift(leftover);
      const tlsSock = tls.connect({
        socket,
        servername: 'cloudflare-dns.com',
        ALPNProtocols: ['http/1.1'],
        session: dohTlsSession.session || undefined
      });
      tlsSock.on('session', (sess) => { dohTlsSession.session = sess; });
      tlsSock.on('error', () => {});
      cb(null, tlsSock);
    }, cb);
  };

  // Resolve hostnames through Cloudflare DoH *inside the proxy exit tunnel* so DNS comes from the proxy's country rather than an out-of-country gateway.
  const resolveExitHost = async (targetHost) => {
    if (!useExitDoh || !targetHost || net.isIP(targetHost)) return targetHost;
    if (targetHost === 'localhost' || /\.(local|localhost|internal)$/i.test(targetHost)) return targetHost;
    const now = Date.now();
    if (now < dohCooldownUntil) return targetHost;
    const cached = exitDnsCache.get(targetHost);
    if (cached && cached.expiresAt > now) return cached.ip;
    if (exitDnsInflight.has(targetHost)) return exitDnsInflight.get(targetHost);

    const task = new Promise((resolve) => {
      const req = https.get({
        host: 'cloudflare-dns.com',
        path: `/dns-query?name=${encodeURIComponent(targetHost)}&type=A`,
        headers: { Accept: 'application/dns-json' },
        agent: dohAgent,
        timeout: 4500
      }, (res) => {
        let raw = '';
        res.on('data', (c) => { if (raw.length < 16384) raw += c; });
        res.on('error', () => resolve(targetHost));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw);
            const ans = Array.isArray(parsed?.Answer) ? parsed.Answer.find(a => a.type === 1 && net.isIPv4(a.data)) : null;
            if (ans && ans.data) {
              const ttl = Math.min(300, Math.max(30, Number(ans.TTL) || 120));
              setBoundedCache(exitDnsCache, targetHost, { ip: ans.data, expiresAt: Date.now() + ttl * 1000 }, MAX_EXIT_DNS_CACHE);
              return resolve(ans.data);
            }
          } catch (_) {}
          resolve(targetHost);
        });
      });
      req.on('timeout', () => {
        req.destroy();
        dohCooldownUntil = Date.now() + 30000;
        resolve(targetHost);
      });
      req.on('error', () => {
        dohCooldownUntil = Date.now() + 60000;
        resolve(targetHost);
      });
    }).finally(() => {
      exitDnsInflight.delete(targetHost);
    });
    exitDnsInflight.set(targetHost, task);
    return task;
  };

  const openTunnelSocket = async (targetHost, targetPort) => {
    const resolvedDest = await resolveExitHost(targetHost);
    try {
      return await openRawTunnelSocket(resolvedDest, targetPort);
    } catch (err) {
      if (resolvedDest !== targetHost) {
        exitDnsCache.delete(targetHost);
        return openRawTunnelSocket(targetHost, targetPort);
      }
      throw err;
    }
  };

  const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 128, maxFreeSockets: 32, keepAliveMsecs: 30000 });
  httpAgent.createConnection = (opts, cb) => {
    getEndpoint().then((ep) => {
      if (closed) return cb(new Error('Proxy bridge closed'));
      if (proxy.protocol === 'https') {
        const s = tls.connect({
          host: ep.address || proxy.host,
          port: proxy.port,
          family: ep.family || undefined,
          servername: proxy.host,
          ALPNProtocols: ['http/1.1'],
          session: tlsSessionState.session || undefined
        });
        s.on('session', (sess) => { tlsSessionState.session = sess; });
        s.on('error', () => {});
        tuneSocket(s);
        activeSockets.add(s);
        s.on('close', () => activeSockets.delete(s));
        cb(null, s);
      } else {
        const s = openTcpToProxy(proxy, ep);
        s.on('error', () => {});
        activeSockets.add(s);
        s.on('close', () => activeSockets.delete(s));
        cb(null, s);
      }
    }, cb);
  };

  const socksHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 128, maxFreeSockets: 32, keepAliveMsecs: 20000 });
  socksHttpAgent.createConnection = (opts, cb) => {
    const targetHost = opts.host || opts.hostname;
    const targetPort = Number(opts.port) || 80;
    openTunnelSocket(targetHost, targetPort).then(({ socket, leftover }) => {
      if (closed) {
        try { socket.destroy(); } catch (_) {}
        return cb(new Error('Proxy bridge closed'));
      }
      socket.on('error', () => {});
      activeSockets.add(socket);
      socket.on('close', () => activeSockets.delete(socket));
      if (leftover && leftover.length) socket.unshift(leftover);
      cb(null, socket);
    }, cb);
  };

  const server = http.createServer(async (req, res) => {
    req.on('error', () => {});
    try {
      const targetUrl = new URL(req.url);
      const targetPort = Number(targetUrl.port) || (targetUrl.protocol === 'https:' ? 443 : 80);

      let upstreamReq;
      if (isSocks5 || isSocks4) {
        const headers = { ...req.headers };
        delete headers['proxy-connection'];
        upstreamReq = http.request({
          host: targetUrl.hostname,
          port: targetPort,
          method: req.method,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          headers,
          agent: socksHttpAgent
        }, (upstreamRes) => {
          upstreamRes.on('error', () => { try { res.destroy(); } catch (_) {} });
          if (!res.headersSent) res.writeHead(upstreamRes.statusCode, upstreamRes.headers);
          upstreamRes.pipe(res);
        });
      } else {
        const headers = { ...req.headers };
        if (proxy.username || proxy.password) {
          headers['proxy-authorization'] = `Basic ${Buffer.from(`${proxy.username}:${proxy.password}`).toString('base64')}`;
        }
        upstreamReq = http.request({
          host: proxy.host,
          port: proxy.port,
          method: req.method,
          path: req.url,
          headers,
          agent: httpAgent
        }, (upstreamRes) => {
          upstreamRes.on('error', () => { try { res.destroy(); } catch (_) {} });
          if (!res.headersSent) res.writeHead(upstreamRes.statusCode, upstreamRes.headers);
          upstreamRes.pipe(res);
        });
      }
      upstreamReq.on('error', () => {
        try {
          if (!res.headersSent) res.writeHead(502);
          if (!res.writableEnded) res.end('Upstream proxy error');
        } catch (_) {}
      });
      req.on('aborted', () => { try { upstreamReq.destroy(); } catch (_) {} });
      res.on('close', () => { if (!res.writableFinished) try { upstreamReq.destroy(); } catch (_) {} });
      req.pipe(upstreamReq);
    } catch {
      try {
        if (!res.headersSent) res.writeHead(502);
        if (!res.writableEnded) res.end('Proxy bridge error');
      } catch (_) {}
    }
  });

  server.on('connection', (sock) => {
    tuneSocket(sock);
    sock.on('error', () => {});
    activeSockets.add(sock);
    sock.on('close', () => activeSockets.delete(sock));
  });

  server.on('connect', async (req, clientSocket, head) => {
    tuneSocket(clientSocket);
    let clientGone = false;
    const onClientEarlyAbort = () => { clientGone = true; try { clientSocket.destroy(); } catch (_) {} };
    clientSocket.on('error', onClientEarlyAbort);
    clientSocket.once('close', () => { clientGone = true; });
    const { targetHost, targetPort } = parseAuthorityHostPort(req.url, 443);
    try {
      const { socket: upstreamSocket, leftover } = await openTunnelSocket(targetHost, targetPort);
      if (closed || clientGone || clientSocket.destroyed || !clientSocket.writable) {
        try { upstreamSocket.destroy(); } catch (_) {}
        return;
      }
      clientSocket.removeListener('error', onClientEarlyAbort);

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
        if (!clientSocket.destroyed && clientSocket.writable) {
          clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        }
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
          closed = true;
          httpAgent.destroy();
          socksHttpAgent.destroy();
          dohAgent.destroy();
          for (const item of warmPool) {
            try { item.socket.destroy(); } catch (_) {}
          }
          warmPool.length = 0;
          for (const sock of activeSockets) {
            try { sock.destroy(); } catch (_) {}
          }
          activeSockets.clear();
          if (typeof server.closeAllConnections === 'function') {
            try { server.closeAllConnections(); } catch (_) {}
          }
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
      timeout: 8000
    }, (res) => {
      let body = '';
      res.on('data', (d) => {
        if (body.length + d.length > 65536) {
          res.destroy();
          return reject(new Error('Geo check response too large'));
        }
        body += d;
      });
      res.on('error', reject);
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
    const endpoint = await resolveBestProxyEndpoint(parsed, { forceRefresh: true }).catch(() => null);
    bridge = await startProxyBridge(parsed, { warmPoolSize: 0, exitDns: false });
    const geoStart = Date.now();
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

    // Fallback: ipwho.is (prevents ip-api 45/min rate-limit blocks)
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

    const exitLatencyMs = Math.max(1, Date.now() - geoStart);
    const gatewayLatencyMs = endpoint?.gatewayLatencyMs || exitLatencyMs;

    if (!geo) {
      return { ok: false, latencyMs: Math.max(1, Date.now() - start), error: 'Proxy check failed across geo providers' };
    }
    return {
      ...geo,
      latencyMs: gatewayLatencyMs,
      gatewayLatencyMs,
      exitLatencyMs
    };
  } catch (err) {
    return { ok: false, latencyMs: Math.max(1, Date.now() - start), error: err.message };
  } finally {
    if (bridge) await bridge.close();
  }
}

async function rotateProxyIp(changeIpUrl) {
  const raw = String(changeIpUrl || '').trim();
  if (!raw) throw new Error('No changeIpUrl configured for this proxy');
  const u = await assertPublicHttpUrl(raw, { allowLoopback: true });
  const start = Date.now();
  const transport = u.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      reject(err);
    };
    const req = transport.get(u.toString(), { timeout: 15000 }, (res) => {
      let body = '';
      res.on('data', (d) => {
        if (body.length < 2000) body += d;
        if (body.length >= 16384) {
          res.destroy();
        }
      });
      res.on('error', fail);
      res.on('end', () => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 400,
          status: res.statusCode,
          body: body.trim().slice(0, 2000),
          latencyMs: Date.now() - start
        });
      });
    });
    const deadline = setTimeout(() => {
      req.destroy(new Error('IP rotation request exceeded overall deadline'));
    }, 15000);
    req.on('timeout', () => { req.destroy(new Error('IP rotation request timed out')); });
    req.on('error', fail);
  });
}

module.exports = {
  parseProxy,
  startProxyBridge,
  checkProxy,
  rotateProxyIp,
  resolveBestProxyEndpoint,
  clearProxyEndpointCache
};
