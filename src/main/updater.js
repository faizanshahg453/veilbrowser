const { EventEmitter } = require('events');
const { validateRemoteUrl } = require('./securityUtils');

class AppUpdater extends EventEmitter {
  constructor({ isPackaged = false, version = '1.0.0', logger = null, autoUpdater = null } = {}) {
    super();
    this.isPackaged = Boolean(isPackaged);
    this.version = version;
    this.logger = logger;
    this._autoUpdater = autoUpdater;
    this._installing = false;
    this.status = {
      state: 'idle',
      currentVersion: version,
      availableVersion: '',
      percent: 0,
      message: 'Up to date'
    };
    this._wired = false;
  }

  _getUpdater() {
    if (this._autoUpdater) return this._autoUpdater;
    try {
      const { autoUpdater } = require('electron-updater');
      this._autoUpdater = autoUpdater;
      return autoUpdater;
    } catch {
      return null;
    }
  }

  _setStatus(patch) {
    this.status = { ...this.status, ...patch };
    this.emit('status', this.status);
  }

  getStatus() {
    return this.status;
  }

  isInstalling() {
    return this._installing;
  }

  _wireEvents(updater) {
    if (this._wired || !updater || typeof updater.on !== 'function') return;
    this._wired = true;
    updater.autoDownload = false;

    updater.on('checking-for-update', () => {
      this._setStatus({ state: 'checking', message: 'Checking for updates...' });
    });
    updater.on('update-available', (info) => {
      const ver = info?.version || 'new';
      this.logger?.info('updater', `Update available: ${ver}`);
      this._setStatus({ state: 'available', availableVersion: ver, message: `Update v${ver} available` });
    });
    updater.on('update-not-available', () => {
      this._setStatus({ state: 'up-to-date', availableVersion: '', message: `VeilBrowser v${this.version} is up to date` });
    });
    updater.on('download-progress', (prog) => {
      const pct = Math.round(Number(prog?.percent) || 0);
      this._setStatus({ state: 'downloading', percent: pct, message: `Downloading update (${pct}%)...` });
    });
    updater.on('update-downloaded', (info) => {
      const ver = info?.version || this.status.availableVersion;
      this.logger?.info('updater', `Update downloaded: ${ver}`);
      this._setStatus({ state: 'downloaded', percent: 100, availableVersion: ver, message: `v${ver} ready — click Install & Restart` });
    });
    updater.on('error', (err) => {
      const msg = err?.message || 'Update check failed';
      this.logger?.warn('updater', msg);
      this._setStatus({ state: 'error', message: msg });
    });
  }

  async checkForUpdates(feedUrl = '') {
    if (!this.isPackaged) {
      this._setStatus({ state: 'dev', message: `Dev mode (v${this.version}) — auto-updater activates in installed builds` });
      return this.status;
    }
    const updater = this._getUpdater();
    if (!updater) {
      this._setStatus({ state: 'error', message: 'electron-updater unavailable' });
      return this.status;
    }
    this._wireEvents(updater);
    try {
      if (feedUrl && String(feedUrl).trim()) {
        const parsed = validateRemoteUrl(feedUrl, { allowHttpLoopback: true });
        updater.setFeedURL({ provider: 'generic', url: parsed.toString() });
      }
      await updater.checkForUpdates();
    } catch (err) {
      this._setStatus({ state: 'error', message: err.message });
    }
    return this.status;
  }

  async downloadUpdate() {
    if (!this.isPackaged) return this.status;
    if (this.status.state === 'downloading' || this.status.state === 'downloaded') {
      return this.status;
    }
    const updater = this._getUpdater();
    if (!updater) {
      this._setStatus({ state: 'error', message: 'electron-updater unavailable' });
      return this.status;
    }
    this._wireEvents(updater);
    try {
      await updater.downloadUpdate();
    } catch (err) {
      this._setStatus({ state: 'error', message: err.message });
    }
    return this.status;
  }

  quitAndInstall() {
    if (!this.isPackaged) return false;
    if (this.status.state !== 'downloaded') return false;
    const updater = this._getUpdater();
    if (!updater) return false;
    try {
      this._installing = true;
      updater.quitAndInstall();
      return true;
    } catch (err) {
      this._installing = false;
      this._setStatus({ state: 'error', message: err.message });
      return false;
    }
  }
}

module.exports = { AppUpdater };
