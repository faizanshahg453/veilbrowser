const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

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
  }

  _loadJobs() {
    if (!fs.existsSync(this.queuePath)) return [];
    try {
      const list = JSON.parse(fs.readFileSync(this.queuePath, 'utf8'));
      if (!Array.isArray(list)) return [];
      // Recover any jobs left in 'running' state after an abrupt crash
      return list.map(j => (j.status === 'running' ? { ...j, status: 'queued' } : j));
    } catch { return []; }
  }

  _saveJobs() {
    try {
      const tmp = `${this.queuePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.jobs.slice(0, 500), null, 2), 'utf8');
      fs.renameSync(tmp, this.queuePath);
    } catch (_) {}
  }

  listJobs(limit = 100) {
    return this.jobs.slice(0, Math.max(1, limit));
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
    }
    return job;
  }

  clearCompleted() {
    this.jobs = this.jobs.filter(j => j.status === 'queued' || j.status === 'running');
    this._saveJobs();
    return this.jobs.length;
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

  async _drain() {
    if (this._draining) return;
    this._draining = true;
    try {
      while (this.runningCount < this.maxConcurrent) {
        const next = this.jobs
          .filter(j => j.status === 'queued')
          .sort((a, b) => b.priority - a.priority || a.createdAt.localeCompare(b.createdAt))[0];
        if (!next) break;

        next.status = 'running';
        next.attempts += 1;
        next.startedAt = new Date().toISOString();
        this.runningCount++;
        this._saveJobs();
        this.emit('update', next);

        try {
          next.result = await this._executeJob(next);
          next.status = 'completed';
          next.finishedAt = new Date().toISOString();
          next.error = null;
        } catch (err) {
          if (next.attempts <= next.maxRetries) {
            next.status = 'queued';
            next.error = err.message;
          } else {
            next.status = 'failed';
            next.error = err.message;
            next.finishedAt = new Date().toISOString();
          }
        } finally {
          this.runningCount = Math.max(0, this.runningCount - 1);
          this._saveJobs();
          this.emit('update', next);
        }
      }
    } finally {
      this._draining = false;
    }
  }
}

module.exports = { JobQueue };
