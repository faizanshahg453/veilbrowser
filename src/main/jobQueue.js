const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { atomicWriteFileSync } = require('./securityUtils');

const MAX_RETAINED_JOBS = 500;

class JobQueue extends EventEmitter {
  constructor(baseDir, runners = {}) {
    super();
    this.baseDir = baseDir;
    this.runners = runners;
    this.queuePath = path.join(baseDir, 'jobs_queue.json');
    this.jobs = this._loadJobs();
    this.runningCount = 0;
    this.maxConcurrent = 1;
    this._draining = false;
    this._retryTimer = null;
    this._stopped = false;

    if (this.jobs.some(j => j.status === 'queued')) {
      setImmediate(() => this._drain());
    }
  }

  _loadJobs() {
    if (!fs.existsSync(this.queuePath)) return [];
    try {
      const list = JSON.parse(fs.readFileSync(this.queuePath, 'utf8'));
      if (!Array.isArray(list)) return [];
      // Recover any jobs left in 'running' state after an abrupt crash
      return list.map(j => (j.status === 'running' ? { ...j, status: 'queued', nextRunAt: 0 } : j));
    } catch { return []; }
  }

  _saveJobs() {
    try {
      // Never drop active queued/running jobs when pruning old completed history
      const active = this.jobs.filter(j => j.status === 'queued' || j.status === 'running');
      const terminal = this.jobs.filter(j => j.status !== 'queued' && j.status !== 'running');
      const keepTerminal = Math.max(0, MAX_RETAINED_JOBS - active.length);
      const trimmedTerminal = terminal.slice(0, keepTerminal);
      const toSave = this.jobs.filter(j => active.includes(j) || trimmedTerminal.includes(j));
      this.jobs = toSave;
      atomicWriteFileSync(this.queuePath, JSON.stringify(toSave, null, 2), 'utf8');
    } catch (err) {
      this.emit('error', err);
    }
  }

  listJobs(limit = 100) {
    return this.jobs.slice(0, Math.min(MAX_RETAINED_JOBS, Math.max(1, Number(limit) || 100)));
  }

  enqueue({ type, payload = {}, priority = 0, maxRetries = 1 }) {
    const allowed = ['warmup', 'autologin', 'autopublish', 'autodm'];
    if (!allowed.includes(type)) {
      throw new Error(`Unsupported job type: ${type}`);
    }
    const job = {
      id: `job_${crypto.randomBytes(5).toString('hex')}`,
      type,
      payload,
      priority: Number(priority) || 0,
      maxRetries: Math.max(0, Number(maxRetries) || 0),
      attempts: 0,
      status: 'queued',
      cancelRequested: false,
      nextRunAt: 0,
      error: null,
      result: null,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null
    };
    this.jobs.unshift(job);
    this._saveJobs();
    this.emit('update', job);
    setImmediate(() => this._drain());
    return job;
  }

  cancel(jobId) {
    const job = this.jobs.find(j => j.id === jobId);
    if (!job) return null;
    if (job.status === 'queued') {
      job.status = 'cancelled';
      job.finishedAt = new Date().toISOString();
      this._saveJobs();
      this.emit('update', job);
    } else if (job.status === 'running') {
      job.cancelRequested = true;
      this._saveJobs();
      this.emit('update', job);
    }
    return job;
  }

  clearCompleted() {
    this.jobs = this.jobs.filter(j => j.status === 'queued' || j.status === 'running');
    this._saveJobs();
    return this.jobs.length;
  }

  shutdown() {
    this._stopped = true;
    if (this._retryTimer) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
  }

  async _executeJob(job) {
    const runnerMap = {
      warmup: this.runners.warmupRunner,
      autologin: this.runners.autoLoginRunner,
      autopublish: this.runners.autoPublisher,
      autodm: this.runners.autoDmRunner
    };
    const runner = runnerMap[job.type];
    if (!runner || typeof runner.start !== 'function') {
      throw new Error(`Runner unavailable for job type "${job.type}"`);
    }
    return runner.start(job.payload || {});
  }

  _runOne(next) {
    next.status = 'running';
    next.attempts += 1;
    next.startedAt = new Date().toISOString();
    this.runningCount++;
    this._saveJobs();
    this.emit('update', next);

    Promise.resolve()
      .then(() => this._executeJob(next))
      .then((res) => {
        if (next.cancelRequested) {
          next.status = 'cancelled';
          next.finishedAt = new Date().toISOString();
        } else {
          next.result = res;
          next.status = 'completed';
          next.finishedAt = new Date().toISOString();
          next.error = null;
        }
      })
      .catch((err) => {
        if (next.cancelRequested) {
          next.status = 'cancelled';
          next.finishedAt = new Date().toISOString();
        } else if (next.attempts <= next.maxRetries) {
          const base = Number(this.retryBaseDelayMs) || 40;
          const backoffMs = Math.min(30000, base * (4 ** (next.attempts - 1)));
          next.status = 'queued';
          next.nextRunAt = Date.now() + backoffMs;
          next.error = err.message;
        } else {
          next.status = 'failed';
          next.error = err.message;
          next.finishedAt = new Date().toISOString();
        }
      })
      .finally(() => {
        this.runningCount = Math.max(0, this.runningCount - 1);
        this._saveJobs();
        this.emit('update', next);
        if (!this._stopped) setImmediate(() => this._drain());
      });
  }

  _drain() {
    if (this._stopped || this._draining) return;
    this._draining = true;
    try {
      while (this.runningCount < this.maxConcurrent) {
        const now = Date.now();
        const ready = this.jobs
          .filter(j => j.status === 'queued' && (!j.nextRunAt || j.nextRunAt <= now))
          .sort((a, b) => b.priority - a.priority || a.createdAt.localeCompare(b.createdAt))[0];
        if (!ready) break;
        this._runOne(ready);
      }

      // Schedule next wake-up for any delayed retry jobs
      const delayed = this.jobs.filter(j => j.status === 'queued' && j.nextRunAt > Date.now());
      if (delayed.length > 0 && !this._retryTimer) {
        const soonest = Math.min(...delayed.map(j => j.nextRunAt));
        const waitMs = Math.max(25, soonest - Date.now());
        this._retryTimer = setTimeout(() => {
          this._retryTimer = null;
          this._drain();
        }, waitMs);
        if (typeof this._retryTimer.unref === 'function') this._retryTimer.unref();
      }
    } finally {
      this._draining = false;
    }
  }
}

module.exports = { JobQueue };
