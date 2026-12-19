/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import QueueDriver, { emitDriverEvent, writeDriverStatus } from './QueueDriver.js';
import WorkerPool, { getWorkerState } from '../WorkerPool.js';
import RequestContext from '../../http/RequestContext.js';
import DiagnosticError from '../../diagnostics/DiagnosticError.js';
import makeSchema from '../../database/Schema.js';
import { getActiveApp } from '../../support/RuntimeRegistry.js';
import { resolveQueueConfig, positiveInt, delayToMs } from '../QueueConfig.js';
import { redact } from '../../support/Redact.js';
import DriverBase from '../../database/Driver.js';

export const SYM_RESERVE_JOB = Symbol('reserveJob');
export const SYM_RUN_RESERVED_JOB = Symbol('runReservedJob');
export const SYM_RUN_RESERVED_JOB_ASYNC = Symbol('runReservedJobAsync');
export const SYM_HANDLE_SUCCESS = Symbol('handleSuccess');
export const SYM_HANDLE_JOB_FAILURE = Symbol('handleJobFailure');
export const SYM_POLL = Symbol('poll');
export const SYM_SET_IDLE_POLLS = Symbol('setIdlePolls');
export const SYM_MISSING_TABLE_WARNED = Symbol('missingTableWarned');
export const SYM_TABLE_CHECKED = Symbol('tableChecked');
export const SYM_IS_WORKER = Symbol('isWorker');

function redactFailedPayload(rawPayload) {
  // live jobs.payload stays verbatim because retries execute from it, only the failed_jobs copy is redacted for storage
  try {
    return JSON.stringify(redact(JSON.parse(rawPayload), new WeakSet(), 0, { maxDepth: 8, maxKeys: 500, maxArray: 500 }));
  } catch {
    return '[unparseable payload redacted]';
  }
}

export default class DatabaseQueueDriver extends QueueDriver {
  [SYM_RESERVE_JOB]() { return this.#reserveJob(); }
  [SYM_RUN_RESERVED_JOB](jobRow, onComplete) { return this.#runReservedJob(jobRow, onComplete); }
  [SYM_RUN_RESERVED_JOB_ASYNC](jobRow) { return this.#runReservedJobAsync(jobRow); }
  [SYM_HANDLE_SUCCESS](jobInfo, duration) { return this.#handleSuccess(jobInfo, duration); }
  [SYM_HANDLE_JOB_FAILURE](jobInfo, error, jobConfig) { return this.#handleJobFailure(jobInfo, error, jobConfig); }
  [SYM_POLL]() { return this.#poll(); }
  [SYM_SET_IDLE_POLLS](val) { this.#idlePolls = val; }
  get [SYM_MISSING_TABLE_WARNED]() { return this.#missingTableWarned; }
  get [SYM_TABLE_CHECKED]() { return this.#tableChecked; }
  get [SYM_IS_WORKER]() { return this.#isWorker; }

  #queueName;
  #queueFilterSql;
  #queueOrderSql;
  #queueParams;
  #pollingTimer;
  #closed;
  #closing;
  #closePromise;
  #isPolling;
  #idlePolls;
  #missingTableWarned;
  #tableChecked;
  #tableCheckPromise;
  #isWorker;
  #statusThrottleTimer;
  #supportsSkipLocked;
  #rollbackKeys;

  constructor(app = null, options = {}) {
    super(app, options);
    this.#queueName = options.queue || resolveQueueConfig('queue', '*');
    this.#queueFilterSql = '';
    this.#queueOrderSql = '';
    this.#queueParams = [];
    this.#rebuildQueueFilter();
    this.pollInterval = positiveInt(options.pollInterval ?? resolveQueueConfig('pollInterval'), 1000);
    this.retryAfter = positiveInt(options.retryAfter ?? resolveQueueConfig('retryAfter'), 90000);
    this.pool = new WorkerPool(app, options);
    this.#pollingTimer = null;
    this.#closed = false;
    this.#closing = false;
    this.#closePromise = null;
    this.#isPolling = false;
    this.#idlePolls = 0;
    this.#missingTableWarned = false;
    this.#tableChecked = false;
    this.#tableCheckPromise = null;
    this.#isWorker = Boolean(options.worker || options.isWorker || resolveQueueConfig('worker'));
    this.#statusThrottleTimer = null;
    this.#rollbackKeys = new Map();

    if (this.#isWorker) {
      this.#startPolling();
    }
  }

  get queueName() {
    return this.#queueName;
  }

  set queueName(val) {
    this.#queueName = val;
    this.#rebuildQueueFilter();
  }

  #rebuildQueueFilter() {
    this.#queueFilterSql = '';
    this.#queueOrderSql = '';
    this.#queueParams = [];
    if (!this.#queueName || this.#queueName === '*') return;

    const queues = Array.isArray(this.#queueName)
      ? this.#queueName
      : (typeof this.#queueName === 'string' && this.#queueName.includes(',')
        ? this.#queueName.split(',').map(s => s.trim()).filter(Boolean)
        : [this.#queueName]);

    if (queues.length > 1) {
      this.#queueFilterSql = `AND queue IN (${queues.map(() => '?').join(', ')})`;
      this.#queueParams = queues;
      const caseClauses = queues.map((q, idx) => `WHEN '${String(q).replace(/'/g, "''")}' THEN ${idx + 1}`).join(' ');
      this.#queueOrderSql = `CASE queue ${caseClauses} ELSE ${queues.length + 1} END ASC, `;
    } else if (queues.length === 1) {
      this.#queueFilterSql = 'AND queue = ?';
      this.#queueParams = [queues[0]];
    }
  }

  #isAlreadyExistsError(err) {
    const msg = err?.message?.toLowerCase() || '';
    return msg.includes('already exists') || msg.includes('duplicate table');
  }

  async ensureTable() {
    if (this.#tableChecked) return;
    if (this.#tableCheckPromise) return this.#tableCheckPromise;
    this.#tableCheckPromise = (async () => {
      const db = this.db;
      if (!db) return;
      const schema = makeSchema(db);

      let jobsOk = false;
      try {
        const exists = typeof schema.hasTable === 'function' ? await schema.hasTable('jobs').catch(() => false) : false;
        if (!exists) {
          await schema.create('jobs', (table) => {
            table.bigIncrements('id');
            table.string('queue').notNullable().index();
            table.text('payload').notNullable();
            table.integer('attempts').defaultTo(0);
            table.bigInteger('reserved_at').nullable().index();
            table.bigInteger('available_at').notNullable().index();
            table.bigInteger('created_at').notNullable();
          });
        }
        jobsOk = true;
      } catch (err) {
        if (this.#isAlreadyExistsError(err)) {
          jobsOk = true;
        }
      }

      let failedJobsOk = false;
      try {
        const exists = typeof schema.hasTable === 'function' ? await schema.hasTable('failed_jobs').catch(() => false) : false;
        if (!exists) {
          await schema.create('failed_jobs', (table) => {
            table.bigIncrements('id');
            table.string('queue').notNullable().index();
            table.text('payload').notNullable();
            table.text('exception').notNullable();
            table.bigInteger('failed_at').notNullable();
          });
        }
        failedJobsOk = true;
      } catch (err) {
        if (this.#isAlreadyExistsError(err)) {
          failedJobsOk = true;
        }
      }

      if (jobsOk && failedJobsOk) {
        this.#tableChecked = true;
      }
    })().finally(() => {
      this.#tableCheckPromise = null;
    });
    return this.#tableCheckPromise;
  }

  async init() {
    await this.ensureTable();
    return this;
  }

  start() {
    this.#isWorker = true;
    this.#persistStatus(false, true);
    this.#startPolling();
    return this;
  }

  getStatusSnapshot(stopped = false) {
    return {
      pid: stopped ? null : process.pid,
      driver: 'database',
      queue: this.queueName,
      running: this.#isWorker && !this.#closed && !stopped,
      stopped,
      ...this.pool.getStatus(),
      updatedAt: Date.now()
    };
  }

  #persistStatus(stopped = false, immediate = false) {
    if (stopped || immediate || this.#closed) {
      if (this.#statusThrottleTimer) {
        clearTimeout(this.#statusThrottleTimer);
        this.#statusThrottleTimer = null;
      }
      // immediate writes pass sync so a reader sees the snapshot at once instead of after the async write lands
      writeDriverStatus(this, this.getStatusSnapshot(stopped), true);
      return;
    }
    if (this.#statusThrottleTimer) return;
    this.#statusThrottleTimer = setTimeout(() => {
      this.#statusThrottleTimer = null;
      writeDriverStatus(this, this.getStatusSnapshot(false), false);
    }, 500);
    if (typeof this.#statusThrottleTimer.unref === 'function') {
      this.#statusThrottleTimer.unref();
    }
  }

  get maxWorkers() {
    return this.pool.maxWorkers;
  }

  set maxWorkers(val) {
    this.pool.maxWorkers = val;
  }

  get defaultTimeout() {
    return this.pool.defaultTimeout;
  }

  get bootstrapTimeout() {
    return this.pool.bootstrapTimeout;
  }

  get shutdownTimeout() {
    return this.pool.shutdownTimeout;
  }

  get db() {
    return this.options.db || this.app?.db || getActiveApp()?.db || null;
  }

  #startPolling() {
    if (this.#closed || this.#closing) return;
    this.#schedulePoll(100);
  }

  #isMissingTableError(err) {
    const msg = err?.message?.toLowerCase() || '';
    return msg.includes('no such table') ||
      msg.includes("doesn't exist") ||
      msg.includes('does not exist') ||
      msg.includes('undefined_table');
  }

  #schedulePoll(delay = this.pollInterval) {
    if (this.#closed || this.#closing || !this.#isWorker) return;
    if (this.#pollingTimer) clearTimeout(this.#pollingTimer);

    this.#pollingTimer = setTimeout(() => {
      this.#poll().catch((err) => {
        if (this.#isMissingTableError(err)) {
          if (!this.#missingTableWarned) {
            this.#missingTableWarned = true;
            this.logger.warn('[job] [database] jobs table not found, database queue paused until migrations run');
          }
          this.#schedulePoll(10000);
          return;
        }
        this.logger.error(`[job] [database] poll error: ${err.message}`);
        this.#schedulePoll(this.pollInterval);
      });
    }, delay);
  }

  async #poll() {
    if (this.#closed || this.#closing || this.#isPolling) return;
    // a full pool reserves nothing, leaving jobs available for other processes to claim instead of hoarding them locally
    if (this.pool.isAtCapacity) {
      this.#schedulePoll(this.pollInterval);
      return;
    }

    this.#isPolling = true;
    try {
      const reservedJob = await this.#reserveJob();
      if (!reservedJob) {
        this.#idlePolls = (this.#idlePolls || 0) + 1;
        // idle polling backs off after three empty polls so an empty queue costs bounded queries instead of a fixed interval forever
        const multiplier = this.#idlePolls > 3 ? 2 : 1;
        const maxDelay = Math.max(this.pollInterval * 5, 5000);
        const idleDelay = Math.min(this.pollInterval * multiplier, maxDelay);
        this.#schedulePoll(idleDelay);
        return;
      }

      this.#idlePolls = 0;
      this.#runReservedJob(reservedJob).catch((err) => {
        this.logger.error(`[job] [database] poll error: ${err.message}`);
      });
      if (!this.pool.isAtCapacity) {
        this.#schedulePoll(0);
      } else {
        this.#schedulePoll(this.pollInterval);
      }
    } finally {
      this.#isPolling = false;
    }
  }

  async #reserveJob() {
    const db = this.db;
    if (!db) return null;

    await this.ensureTable();

    const now = Date.now();
    // reservations older than retryAfter reclaim automatically, which is also what allows a still running long job to be reserved a second time
    const reclaimCutoff = now - this.retryAfter;
    const driverName = db.driverName || 'sqlite';

    const queueFilterSql = this.#queueFilterSql;
    const queueParams = this.#queueParams;

    if (driverName === 'pgsql') {
      const cteSql = `WITH next_job AS (
        SELECT id FROM jobs
        WHERE (reserved_at IS NULL OR reserved_at <= ?)
          AND available_at <= ?
          ${queueFilterSql}
        ORDER BY ${this.#queueOrderSql}id ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE jobs
      SET reserved_at = ?, attempts = attempts + 1
      FROM next_job
      WHERE jobs.id = next_job.id
      RETURNING jobs.*`;

      try {
        const rows = await db.query(cteSql, [reclaimCutoff, now, ...queueParams, now]);
        if (Array.isArray(rows) && rows.length > 0) {
          const row = rows[0];
          row.id = Number(row.id);
          return row;
        }
        return null;
      } catch (err) {
        if (this.#isMissingTableError(err)) {
          if (!this.#missingTableWarned) {
            this.#missingTableWarned = true;
            this.logger.warn('[job] [database] jobs table not found, database queue paused until migrations run');
          }
          return null;
        }
        this.logger.error(`[job] [database] reservation failed: ${err.message}`);
        return null;
      }
    }

    if (driverName === 'sqlite') {
      // sqlite claims in one atomic update returning statement, so no lock clause is needed under its single writer model
      const sqliteSql = `UPDATE jobs SET reserved_at = ?, attempts = attempts + 1
        WHERE id = (
          SELECT id FROM jobs
          WHERE (reserved_at IS NULL OR reserved_at <= ?)
            AND available_at <= ?
            ${queueFilterSql}
          ORDER BY ${this.#queueOrderSql}id ASC
          LIMIT 1
        )
        RETURNING *`;

      try {
        const rows = await db.query(sqliteSql, [now, reclaimCutoff, now, ...queueParams]);
        if (Array.isArray(rows) && rows.length > 0) {
          const row = rows[0];
          row.id = Number(row.id);
          return row;
        }
        return null;
      } catch (err) {
        if (this.#isMissingTableError(err)) {
          if (!this.#missingTableWarned) {
            this.#missingTableWarned = true;
            this.logger.warn('[job] [database] jobs table not found, database queue paused until migrations run');
          }
          return null;
        }
        this.logger.error(`[job] [database] reservation failed: ${err.message}`);
        return null;
      }
    }

    if (driverName === 'mysql') {
      try {
        return await db.transaction(async (tx) => {
          const rows = await this.#selectMySqlJob(tx, reclaimCutoff, now, queueFilterSql, queueParams);
          if (!Array.isArray(rows) || rows.length === 0) return null;
          const jobRow = rows[0];
          jobRow.id = Number(jobRow.id);
          await tx.query('UPDATE jobs SET reserved_at = ?, attempts = attempts + 1 WHERE id = ?', [now, jobRow.id]);
          jobRow.reserved_at = now;
          jobRow.attempts = (jobRow.attempts || 0) + 1;
          return jobRow;
        });
      } catch (err) {
        if (this.#isMissingTableError(err)) {
          if (!this.#missingTableWarned) {
            this.#missingTableWarned = true;
            this.logger.warn('[job] [database] jobs table not found, database queue paused until migrations run');
          }
          return null;
        }
        this.logger.error(`[job] [database] reservation failed: ${err.message}`);
        return null;
      }
    }

    this.logger.error(`[job] [database] unsupported database driver "${driverName}" for queue reservation`);
    return null;
  }

  async #selectMySqlJob(tx, reclaimCutoff, now, queueFilterSql, queueParams) {
    const useSkipLocked = this.#supportsSkipLocked !== false;
    const lockClause = useSkipLocked ? 'FOR UPDATE SKIP LOCKED' : 'FOR UPDATE';
    const selectSql = `SELECT * FROM jobs
      WHERE (reserved_at IS NULL OR reserved_at <= ?)
        AND available_at <= ?
        ${queueFilterSql}
      ORDER BY ${this.#queueOrderSql}id ASC
      LIMIT 1
      ${lockClause}`;

    try {
      const res = await tx.query(selectSql, [reclaimCutoff, now, ...queueParams]);
      if (Array.isArray(res) && Array.isArray(res[0])) return res[0];
      return Array.isArray(res) ? res : [];
    } catch (queryErr) {
      if (!useSkipLocked || (!queryErr.message?.includes('syntax') && !queryErr.message?.includes('SKIP LOCKED'))) {
        throw queryErr;
      }
      this.#supportsSkipLocked = false;
      const fallbackSql = `SELECT * FROM jobs
        WHERE (reserved_at IS NULL OR reserved_at <= ?)
          AND available_at <= ?
          ${queueFilterSql}
        ORDER BY ${this.#queueOrderSql}id ASC
        LIMIT 1
        FOR UPDATE`;
      const res = await tx.query(fallbackSql, [reclaimCutoff, now, ...queueParams]);
      if (Array.isArray(res) && Array.isArray(res[0])) return res[0];
      return Array.isArray(res) ? res : [];
    }
  }

  #completeOnce(jobInfo, value) {
    if (typeof jobInfo?.onComplete !== 'function') return;
    const complete = jobInfo.onComplete;
    jobInfo.onComplete = null;
    complete(value);
  }

  async #rollbackReservation(jobInfo) {
    const key = `${jobInfo.dbId}:${jobInfo.attempts || 1}`;
    const inFlight = this.#rollbackKeys.get(key);
    // concurrent callers share the one in flight rollback instead of completing before it lands
    if (inFlight) return inFlight;
    // a missing db stores no entry so a later call that has a db can still roll back
    if (!this.db) return;
    const promise = (async () => {
      try {
        const rollbackAttempts = Math.max(0, (jobInfo.attempts || 1) - 1);
        await this.db.table('jobs').where('id', jobInfo.dbId).update({ reserved_at: null, attempts: rollbackAttempts });
      } catch (err) {
        this.logger.error(`[job] [database] failed to rollback reservation: ${err.message}`);
      }
    })();
    this.#rollbackKeys.set(key, promise);
    const evict = () => {
      if (this.#rollbackKeys.get(key) === promise) this.#rollbackKeys.delete(key);
    };
    promise.then(evict, evict);
    return promise;
  }

  async #runReservedJob(jobRow, onComplete = null) {
    const worker = this.#getOrSpawnWorker();
    if (!worker) {
      await this.#rollbackReservation({ dbId: Number(jobRow.id), attempts: jobRow.attempts });
      // requeued is distinct from ran and failed so callers can tell a spawn failure from a job failure
      if (typeof onComplete === 'function') onComplete('requeued');
      return;
    }

    let jobData;
    try {
      jobData = JSON.parse(jobRow.payload);
    } catch (e) {
      jobData = { jobName: 'UnknownJob', payload: {}, options: {} };
    }

    const { jobName, payload, options = {} } = jobData;
    const jobInfo = {
      dbId: Number(jobRow.id),
      attempts: jobRow.attempts,
      queue: jobRow.queue,
      rawPayload: jobRow.payload,
      jobName,
      payload,
      options,
      onComplete
    };

    const ws = getWorkerState(worker);
    ws.currentDbJob = jobInfo;
    ws.currentJob = jobInfo;
    ws.currentJobName = jobName;

    const timeout = positiveInt(options.timeout, this.defaultTimeout);
    if (ws.ready === false) {
      ws.pendingJob = jobInfo;
      ws.pendingTimeout = timeout;
      this.#startBootstrapTimeout(worker, jobInfo);
    } else {
      this.#startJobTimeout(worker, jobInfo, timeout);
    }

    worker.postMessage({
      action: 'run',
      jobName,
      payload,
      options: { ...options, attempt: jobRow.attempts }
    });
    this.#persistStatus();
  }

  #runReservedJobAsync(jobRow) {
    return new Promise((resolve, reject) => {
      this.#runReservedJob(jobRow, resolve).catch(reject);
    });
  }

  #createWorker() {
    const worker = this.pool.createWorker();
    if (!worker) return null;
    this.#setupWorkerEvents(worker);
    return worker;
  }

  #getOrSpawnWorker() {
    return this.pool.acquireWorker(() => this.#createWorker());
  }

  #setupWorkerEvents(worker) {
    const ws = getWorkerState(worker);
    worker.on('message', (msg) => RequestContext.run(undefined, () => {
      if (ws.terminated) return;

      if (msg?.__dfw_socket) {
        this.pool.relaySocketMessage(msg);
        return;
      }

      if (msg?.__dfw_job && msg.action === 'dispatch') {
        this.dispatch(msg.jobName, msg.payload, msg.options).catch((err) => {
          this.logger.error(`[job] [database] worker dispatch error: ${err.message}`);
        });
        return;
      }

      if (msg?.type === 'ready') {
        if (ws.bootstrapTimeout) {
          clearTimeout(ws.bootstrapTimeout);
          ws.bootstrapTimeout = null;
        }
        ws.ready = true;
        if (this.#closing || this.#closed) {
          ws.pendingJob = null;
          ws.pendingTimeout = null;
          return;
        }
        if (ws.pendingJob && ws.pendingTimeout) {
          const pendingJob = ws.pendingJob;
          const pendingTimeout = ws.pendingTimeout;
          ws.pendingJob = null;
          ws.pendingTimeout = null;
          this.#startJobTimeout(worker, pendingJob, pendingTimeout);
        }
        return;
      }

      if (msg?.success !== undefined) {
        this.pool.clearTimers(worker);
        const jobInfo = ws.currentDbJob;
        ws.currentDbJob = null;
        ws.currentJobName = null;

        if (msg.success) {
          this.pool.releaseWorker(worker);
          this.#persistStatus();
          this.#handleSuccess(jobInfo, msg.duration);
        } else {
          this.#handleJobFailure(jobInfo, msg.error, msg.jobConfig);
          if (msg.isTimeout) {
            this.pool.removeWorker(worker);
            this.#persistStatus();
            if (!this.#closing && !this.#closed) {
              this.#schedulePoll(0);
            }
            return;
          }
          this.pool.releaseWorker(worker);
          this.#persistStatus();
        }

        if (!this.#closing && !this.#closed) {
          this.#schedulePoll(0);
        }
      }
    }));

    worker.on('error', (err) => {
      this.logger.error(`[job] [database] worker error: ${err.message}`);
    });

    worker.on('exit', (code) => {
      const jobInfo = ws.currentDbJob;
      this.pool.removeWorker(worker);

      if (jobInfo && !this.#closed) {
        this.#handleJobFailure(jobInfo, new Error(`worker exited with code ${code}`));
      }
      if (!this.#closing && !this.#closed) {
        this.#schedulePoll(0);
      }
    });
  }

  #startBootstrapTimeout(worker, jobInfo) {
    this.pool.startBootstrapTimeout(worker, (timeout) => {
      this.logger.error(`[job] [${jobInfo.jobName}] worker bootstrap timed out after ${timeout}ms`);
      this.pool.removeWorker(worker);
      this.#handleJobFailure(jobInfo, new Error(`worker bootstrap timed out after ${timeout}ms`));
    });
  }

  #startJobTimeout(worker, jobInfo, timeout) {
    this.pool.startJobTimeout(worker, timeout, (dur) => {
      this.logger.error(`[job] [${jobInfo.jobName}] timed out after ${dur}ms`);
      this.pool.removeWorker(worker);
      this.#handleJobFailure(jobInfo, new Error(`job timed out after ${dur}ms`));
    });
  }

  async #handleSuccess(jobInfo, duration) {
    if (!jobInfo) return;
    let deleted = false;
    try {
      await this.db.table('jobs').where('id', jobInfo.dbId).delete();
      deleted = true;
      this.logger.info(`[job] [${jobInfo.jobName}] completed in ${duration}ms`);
      emitDriverEvent(this, 'job:completed', { job: jobInfo, duration }, jobInfo.jobName);
    } catch (err) {
      this.logger.error(`[job] failed to delete completed job: ${err.message}`);
    } finally {
      this.#completeOnce(jobInfo, deleted);
    }
  }

  #hasRealTransaction() {
    if (typeof this.db?.transaction !== 'function') return false;
    const driver = this.db.driver;
    // the base Driver transaction is an empty stub, so identity against it means no transaction will run
    if (driver && driver.transaction === DriverBase.prototype.transaction) return false;
    return true;
  }

  async #recordFailedJob(jobInfo, errStr) {
    const failedPayload = redactFailedPayload(jobInfo.rawPayload);
    const exception = String(errStr).slice(0, 2000);
    const deleteJob = () => this.db.table('jobs').where('id', jobInfo.dbId).delete();
    const insertFailed = () => this.db.table('failed_jobs').insert({
      queue: jobInfo.queue,
      payload: failedPayload,
      exception,
      failed_at: Date.now()
    });
    if (this.#hasRealTransaction()) {
      await this.db.transaction(async () => {
        await deleteJob();
        await insertFailed();
      });
    } else {
      // without transaction support the failed record lands first so a failure cannot lose the job silently
      await insertFailed();
      await deleteJob();
    }
  }

  async #handleJobFailure(jobInfo, error, jobConfig = null) {
    if (!jobInfo) return;
    if (!this.db) {
      // without a db the reservation cannot be updated, so complete as requeued instead of leaving --once awaiters pending forever
      this.#completeOnce(jobInfo, 'requeued');
      return;
    }
    if (this.#closing) {
      // during close an interrupted job rolls back to the queue instead of landing in failed_jobs
      await this.#rollbackReservation(jobInfo);
      this.#completeOnce(jobInfo, 'requeued');
      return;
    }
    const rawTries = jobInfo.options?.retry ?? jobInfo.options?.tries ?? jobConfig?.tries ?? 1;
    const maxTries = positiveInt(rawTries, 1);
    const attempts = jobInfo.attempts || 1;

    try {
      if (attempts < maxTries) {
        const backoff = positiveInt(jobInfo.options?.backoff ?? jobConfig?.backoff ?? 1000, 1000);
        const delay = Math.min(backoff * Math.pow(2, attempts - 1), 2147483647);
        const nextAvailable = Date.now() + delay;

        await this.db.table('jobs').where('id', jobInfo.dbId).update({
          reserved_at: null,
          available_at: nextAvailable
        });
        const errStr = error?.message || String(error);
        if (typeof this.logger?.warn === 'function') {
          this.logger.warn(`[job] [${jobInfo.jobName}] attempt ${attempts} failed, retrying in ${delay}ms: ${errStr}`);
        } else if (typeof this.logger?.info === 'function') {
          this.logger.info(`[job] [${jobInfo.jobName}] attempt ${attempts} failed, retrying in ${delay}ms: ${errStr}`);
        } else {
          console.warn(`[job] [${jobInfo.jobName}] attempt ${attempts} failed, retrying in ${delay}ms: ${errStr}`);
        }
        emitDriverEvent(this, 'job:retry', {
          job: { jobName: jobInfo.jobName, payload: jobInfo.payload, options: jobInfo.options },
          error,
          attempt: attempts,
          delay
        }, jobInfo.jobName);
        // rescheduled is distinct from ran-failed so --once reporting can say the job was preserved for retry
        this.#completeOnce(jobInfo, 'rescheduled');
        return;
      }

      const errStr = error?.stack || error?.message || String(error);
      try {
        await this.#recordFailedJob(jobInfo, errStr);
      } catch (recordErr) {
        this.logger.error(`[job] failed to record failed job: ${recordErr.message}`);
      } finally {
        this.logger.error(`[job] [${jobInfo.jobName}] failed permanently after ${attempts} attempts`);
        try {
          this.emit('job:failed', {
            job: { jobName: jobInfo.jobName, payload: jobInfo.payload, options: jobInfo.options },
            error,
            attempts
          });
        } catch (emitErr) {
          this.logger.error(`[job] [${jobInfo.jobName}] error in job:failed listener: ${emitErr?.message || emitErr}`);
        }
      }
    } catch (err) {
      this.logger.error(`[job] failed to update failed job status: ${err.message}`);
    } finally {
      this.#completeOnce(jobInfo, false);
    }
  }

  async dispatch(jobName, payload = {}, options = {}) {
    if (this.#closed || this.#closing) return false;
    const db = this.db;
    if (!db) {
      throw new DiagnosticError('database connection unavailable for database queue driver', {
        for: 'queue.driver',
        received: 'no database instance',
        expected: 'initialized db connection',
        tip: 'ensure database is configured and available in app'
      });
    }

    await this.ensureTable();

    const delayMs = delayToMs(options?.delay);
    const now = Date.now();
    const availableAt = now + delayMs;
    let defaultQueue = 'default';
    if (this.queueName && this.queueName !== '*') {
      if (Array.isArray(this.queueName)) {
        defaultQueue = this.queueName[0] || 'default';
      } else if (typeof this.queueName === 'string') {
        defaultQueue = this.queueName.split(',')[0].trim() || 'default';
      }
    }
    const queueName = options?.queue || defaultQueue;

    try {
      const payloadStr = JSON.stringify({ jobName, payload, options });
      await db.table('jobs').insert({
        queue: queueName,
        payload: payloadStr,
        attempts: 0,
        reserved_at: null,
        available_at: availableAt,
        created_at: now
      });

      this.#idlePolls = 0;
      this.#missingTableWarned = false;
      if (this.#isWorker) {
        this.#schedulePoll(0);
      }
      return true;
    } catch (err) {
      this.logger.error(`[job] [database] failed to insert job: ${err.message}`);
      return false;
    }
  }

  close(shutdownTimeout = null) {
    if (this.#closed) return Promise.resolve();
    if (this.#closing) return this.#closePromise;
    this.#closing = true;
    if (this.#pollingTimer) clearTimeout(this.#pollingTimer);

    this.#closePromise = (async () => {
      const rollbacks = [];
      await this.pool.close(shutdownTimeout ?? this.shutdownTimeout, (worker, jobInfo) => {
        const dbJob = jobInfo || getWorkerState(worker)?.currentDbJob;
        if (dbJob?.dbId && this.db) {
          rollbacks.push(this.#rollbackReservation(dbJob).then(() => {
            this.#completeOnce(dbJob, 'requeued');
          }));
        }
      });
      await Promise.allSettled(rollbacks);
      this.#closing = false;
      this.#closed = true;
      this.#persistStatus(true);
    })();

    return this.#closePromise;
  }
}