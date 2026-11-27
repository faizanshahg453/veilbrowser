const http = require('http');
const { EventEmitter } = require('events');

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

async function getCdpWs(port) {
  for (let i = 0; i < 15; i++) {
    try {
      const url = await new Promise((resolve, reject) => {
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
      if (url) return url;
    } catch (_) {}
    await sleep(350);
  }
  return null;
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

    const pool = customUrls.length
      ? customUrls
      : (WARMUP_PRESETS[preset] || WARMUP_PRESETS.general);

    this.running = true;
    this.stopRequested = false;
    this._emitProgress({ running: true, current: 0, total: ids.length, message: 'Starting session warm-up...' });

    try {
      for (let i = 0; i < ids.length; i++) {
        if (this.stopRequested) break;
        const pid = ids[i];
        const prof = this.store.getById(pid);
        if (!prof) continue;

        this._emitProgress({ current: i + 1, message: `[${i + 1}/${ids.length}] Launching ${prof.name}...` });
        const launchRes = await this.launcher.launch(pid, { enableCdp: true });
        const debugPort = launchRes?.cdpPort || 0;

        const wsUrl = await getCdpWs(debugPort);
        if (wsUrl && typeof WebSocket !== 'undefined') {
          const ws = new WebSocket(wsUrl);
          await new Promise(res => { ws.onopen = res; ws.onerror = res; setTimeout(res, 2000); });

          const count = Math.min(Number(pagesPerProfile) || 3, pool.length);
          const shuffled = [...pool].sort(() => Math.random() - 0.5).slice(0, count);

          let msgId = 10;
          for (const targetUrl of shuffled) {
            if (this.stopRequested) break;
            this._emitProgress({ message: `[${i + 1}/${ids.length}] ${prof.name} → ${targetUrl}` });
            if (ws.readyState === 1) {
              ws.send(JSON.stringify({ id: msgId++, method: 'Page.navigate', params: { url: targetUrl } }));
            }
            await sleep(2500);

            // Natural scroll & dwell
            const steps = Math.max(2, Math.floor((Number(dwellSeconds) || 6) / 2));
            for (let s = 0; s < steps; s++) {
              if (this.stopRequested) break;
              if (ws.readyState === 1) {
                const dy = 180 + Math.floor(Math.random() * 320);
                ws.send(JSON.stringify({
                  id: msgId++,
                  method: 'Runtime.evaluate',
                  params: { expression: `window.scrollBy({ top: ${dy}, behavior: 'smooth' })` }
                }));
              }
              await sleep(1800);
            }
          }
          try { ws.close(); } catch (_) {}
        }

        await this.launcher.stop(pid);
        await sleep(600);
      }

      this._emitProgress({
        running: false,
        message: this.stopRequested ? 'Warm-up stopped by user.' : `Warm-up complete (${ids.length} profiles).`
      });
    } finally {
      this.running = false;
      this.stopRequested = false;
    }
    return this.progress;
  }
}

module.exports = { WarmupRunner, WARMUP_PRESETS };
