const http = require('http');
const { EventEmitter } = require('events');
const crypto = require('crypto');
const { validateNavigationUrl } = require('./securityUtils');

const WARMUP_PRESETS = {
  general: [
    'https://www.wikipedia.org',
    'https://www.bbc.com/news',
    'https://www.weather.com',
    'https://www.reuters.com',
    'https://www.cnn.com',
    'https://github.com/explore'
  ],
  tech: [
    'https://news.ycombinator.com',
    'https://techcrunch.com',
    'https://www.theverge.com',
    'https://www.wired.com',
    'https://arstechnica.com'
  ],
  lifestyle: [
    'https://www.amazon.com',
    'https://www.ebay.com',
    'https://www.etsy.com',
    'https://www.imdb.com',
    'https://www.nationalgeographic.com'
  ]
};

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function shufflePool(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

async function getCdpWs(port) {
  if (!port) return null;
  for (let i = 0; i < 15; i++) {
    try {
      const url = await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/json`, (res) => {
          let data = '';
          res.on('data', d => (data += d));
          res.on('end', () => {
            try {
              const pages = JSON.parse(data).filter(t => t.type === 'page' && t.webSocketDebuggerUrl);
              resolve(pages[0]?.webSocketDebuggerUrl || null);
            } catch (e) { reject(e); }
          });
        });
        req.setTimeout(2500, () => req.destroy(new Error('CDP /json timeout')));
        req.on('error', reject);
      });
      if (url) return url;
    } catch (_) {}
    await sleep(350);
  }
  return null;
}

async function openWs(wsUrl, timeoutMs = 4000) {
  if (!wsUrl || typeof WebSocket === 'undefined') return null;
  return new Promise((resolve) => {
    let settled = false;
    let ws;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!ok && ws) {
        try { ws.close(); } catch (_) {}
      }
      resolve(ok ? ws : null);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    try {
      ws = new WebSocket(wsUrl);
      ws.onopen = () => finish(true);
      ws.onerror = () => finish(false);
    } catch (_) {
      finish(false);
    }
  });
}

class WarmupRunner extends EventEmitter {
  constructor(store, launcher) {
    super();
    this.store = store;
    this.launcher = launcher;
    this.running = false;
    this.stopRequested = false;
    this.progress = { running: false, current: 0, total: 0, message: 'Idle' };
  }

  getStatus() {
    return this.progress;
  }

  _emitProgress(patch) {
    this.progress = { ...this.progress, ...patch };
    this.emit('progress', this.progress);
  }

  stop() {
    this.stopRequested = true;
    this._emitProgress({ message: 'Stopping warm-up...' });
  }

  async start({ profileIds = [], preset = 'general', customUrls = [], pagesPerProfile = 3, dwellSeconds = 6 }) {
    if (this.running) throw new Error('Warm-up is already running');
    const ids = Array.from(new Set(profileIds)).filter(Boolean);
    if (!ids.length) throw new Error('Select at least 1 profile to warm up');

    const rawPool = Array.isArray(customUrls) && customUrls.length
      ? customUrls
      : (WARMUP_PRESETS[preset] || WARMUP_PRESETS.general);

    const pool = [];
    for (const u of rawPool) {
      try {
        pool.push(validateNavigationUrl(String(u).trim()));
      } catch (_) {}
    }
    if (!pool.length) {
      throw new Error('No valid HTTP/HTTPS warm-up URLs provided');
    }

    this.running = true;
    this.stopRequested = false;
    this._emitProgress({ running: true, current: 0, total: ids.length, message: 'Starting session warm-up...' });

    try {
      let stoppedEarly = false;
      for (let i = 0; i < ids.length; i++) {
        if (this.stopRequested) {
          stoppedEarly = true;
          break;
        }
        const pid = ids[i];
        const prof = this.store.getById(pid);
        if (!prof) continue;

        this._emitProgress({ current: i + 1, message: `[${i + 1}/${ids.length}] Launching ${prof.name}...` });
        let ws = null;
        try {
          const launchRes = await this.launcher.launch(pid, { enableCdp: true });
          const debugPort = launchRes?.cdpPort || 0;
          const wsUrl = await getCdpWs(debugPort);
          ws = await openWs(wsUrl);

          if (ws) {
            const requestedCount = Number(pagesPerProfile);
            const count = Math.max(1, Math.min(Number.isFinite(requestedCount) && requestedCount > 0 ? requestedCount : 3, pool.length));
            const chosen = shufflePool(pool).slice(0, count);

            let msgId = 10;
            for (const targetUrl of chosen) {
              if (this.stopRequested) {
                stoppedEarly = true;
                break;
              }
              this._emitProgress({ message: `[${i + 1}/${ids.length}] ${prof.name} → ${targetUrl}` });
              if (ws.readyState === 1) {
                ws.send(JSON.stringify({ id: msgId++, method: 'Page.navigate', params: { url: targetUrl } }));
              }
              await sleep(2500);

              // Natural scroll & dwell
              const dwell = Number.isFinite(Number(dwellSeconds)) && Number(dwellSeconds) > 0 ? Number(dwellSeconds) : 6;
              const steps = Math.max(2, Math.floor(dwell / 2));
              for (let s = 0; s < steps; s++) {
                if (this.stopRequested) {
                  stoppedEarly = true;
                  break;
                }
                if (ws.readyState === 1) {
                  const dy = 180 + crypto.randomInt(0, 320);
                  ws.send(JSON.stringify({
                    id: msgId++,
                    method: 'Runtime.evaluate',
                    params: { expression: `window.scrollBy({ top: ${dy}, behavior: 'smooth' })` }
                  }));
                }
                await sleep(1800);
              }
              if (this.stopRequested) break;
            }
          }
        } finally {
          if (ws) {
            try { ws.close(); } catch (_) {}
          }
          await this.launcher.stop(pid).catch(() => {});
        }
        if (this.stopRequested) {
          stoppedEarly = true;
          break;
        }
        await sleep(600);
      }

      this._emitProgress({
        running: false,
        message: stoppedEarly || this.stopRequested ? 'Warm-up stopped by user.' : `Warm-up complete (${ids.length} profiles).`
      });
    } finally {
      this.running = false;
      this.stopRequested = false;
    }
    return this.progress;
  }
}

module.exports = { WarmupRunner, WARMUP_PRESETS };
