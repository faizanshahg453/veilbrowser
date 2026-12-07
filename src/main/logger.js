const fs = require('fs');
const path = require('path');
const util = require('util');

function formatMeta(meta) {
  if (!meta) return '';
  if (typeof meta === 'string') return ` ${meta}`;
  if (meta instanceof Error) return ` ${meta.stack || meta.message}`;
  try {
    return ` ${JSON.stringify(meta, (_k, v) => (v instanceof Error ? (v.stack || v.message) : typeof v === 'bigint' ? v.toString() : v))}`;
  } catch {
    return ` ${util.inspect(meta, { depth: 3, breakLength: Infinity })}`;
  }
}

class AppLogger {
  constructor(dataDir, { maxBytes = 1024 * 1024 } = {}) {
    this.logsDir = path.join(dataDir, 'logs');
    this.logPath = path.join(this.logsDir, 'veilbrowser.log');
    this.maxBytes = maxBytes;
    this._pending = [];
    this._flushing = false;
    try {
      fs.mkdirSync(this.logsDir, { recursive: true });
    } catch (_) {}
  }

  _rotateIfNeededSync() {
    try {
      if (!fs.existsSync(this.logPath)) return;
      const stat = fs.statSync(this.logPath);
      if (stat.size >= this.maxBytes) {
        const prev = `${this.logPath}.1`;
        if (fs.existsSync(prev)) fs.unlinkSync(prev);
        fs.renameSync(this.logPath, prev);
      }
    } catch (_) {}
  }

  async _flushQueue() {
    if (this._flushing || !this._pending.length) return;
    this._flushing = true;
    try {
      while (this._pending.length) {
        const batch = this._pending.splice(0, 64).join('');
        this._rotateIfNeededSync();
        await fs.promises.mkdir(this.logsDir, { recursive: true });
        await fs.promises.appendFile(this.logPath, batch, 'utf8');
      }
    } catch (_) {
    } finally {
      this._flushing = false;
      if (this._pending.length) setImmediate(() => this._flushQueue());
    }
  }

  writeSync(level, scope, message, meta = null) {
    try {
      this._rotateIfNeededSync();
      const ts = new Date().toISOString();
      const line = `[${ts}] [${String(level || 'INFO').toUpperCase()}] [${scope || 'app'}] ${message}${formatMeta(meta)}\n`;
      fs.mkdirSync(this.logsDir, { recursive: true });
      fs.appendFileSync(this.logPath, line, 'utf8');
    } catch (_) {}
  }

  write(level, scope, message, meta = null) {
    this.writeSync(level, scope, message, meta);
  }

  info(scope, msg, meta) { this.write('INFO', scope, msg, meta); }
  warn(scope, msg, meta) { this.write('WARN', scope, msg, meta); }
  error(scope, msg, meta) { this.write('ERROR', scope, msg, meta); }

  flushSync() {
    if (!this._pending.length) return;
    try {
      this._rotateIfNeededSync();
      fs.mkdirSync(this.logsDir, { recursive: true });
      fs.appendFileSync(this.logPath, this._pending.splice(0).join(''), 'utf8');
    } catch (_) {}
  }

  readRecent(maxLines = 150) {
    this.flushSync();
    if (!fs.existsSync(this.logPath)) return '';
    try {
      const lines = fs.readFileSync(this.logPath, 'utf8').split(/\r?\n/).filter(Boolean);
      return lines.slice(-Math.max(1, maxLines)).join('\n');
    } catch {
      return '';
    }
  }

  installGlobalHandlers(onFatal = null) {
    if (this._installed) return;
    this._installed = true;
    process.on('uncaughtException', (err) => {
      this.writeSync('ERROR', 'uncaughtException', err?.stack || err?.message || String(err));
      if (typeof onFatal === 'function') {
        try { onFatal(err); } catch (_) {}
      }
    });
    process.on('unhandledRejection', (reason) => {
      const msg = reason instanceof Error ? (reason.stack || reason.message) : String(reason);
      this.error('unhandledRejection', msg);
    });
  }
}

module.exports = { AppLogger };
