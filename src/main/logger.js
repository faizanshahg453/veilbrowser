const fs = require('fs');
const path = require('path');

class AppLogger {
  constructor(dataDir, { maxBytes = 1024 * 1024 } = {}) {
    this.logsDir = path.join(dataDir, 'logs');
    this.logPath = path.join(this.logsDir, 'veilbrowser.log');
    this.maxBytes = maxBytes;
    fs.mkdirSync(this.logsDir, { recursive: true });
  }

  _rotateIfNeeded() {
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

  write(level, scope, message, meta = null) {
    try {
      this._rotateIfNeeded();
      const ts = new Date().toISOString();
      const extra = meta ? ` ${typeof meta === 'string' ? meta : JSON.stringify(meta)}` : '';
      const line = `[${ts}] [${String(level || 'INFO').toUpperCase()}] [${scope || 'app'}] ${message}${extra}\n`;
      fs.appendFileSync(this.logPath, line, 'utf8');
    } catch (_) {}
  }

  info(scope, msg, meta) { this.write('INFO', scope, msg, meta); }
  warn(scope, msg, meta) { this.write('WARN', scope, msg, meta); }
  error(scope, msg, meta) { this.write('ERROR', scope, msg, meta); }

  readRecent(maxLines = 150) {
    if (!fs.existsSync(this.logPath)) return '';
    try {
      const lines = fs.readFileSync(this.logPath, 'utf8').split(/\r?\n/).filter(Boolean);
      return lines.slice(-Math.max(1, maxLines)).join('\n');
    } catch {
      return '';
    }
  }

  installGlobalHandlers() {
    if (this._installed) return;
    this._installed = true;
    process.on('uncaughtException', (err) => {
      this.error('uncaughtException', err?.stack || err?.message || String(err));
    });
    process.on('unhandledRejection', (reason) => {
      const msg = reason instanceof Error ? (reason.stack || reason.message) : String(reason);
      this.error('unhandledRejection', msg);
    });
  }
}

module.exports = { AppLogger };
