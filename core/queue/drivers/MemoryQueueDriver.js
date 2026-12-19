/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import QueueDriver, { emitDriverEvent, writeDriverStatus } from './QueueDriver.js';
import WorkerPool, { getWorkerState } from '../WorkerPool.js';
import Request from '../../http/Request.js';
import RequestContext from '../../http/RequestContext.js';
import { initRequestJobContext } from '../../http/RequestState.js';
import { delayToMs, positiveInt } from '../QueueConfig.js';

export const SYM_CREATE_WORKER = Symbol('createWorker');
export const SYM_SETUP_WORKER_EVENTS = Symbol('setupWorkerEvents');
export const SYM_SEND_JOB_TO_WORKER = Symbol('sendJobToWorker');
export const SYM_HANDLE_FAILURE = Symbol('handleFailure');
export const SYM_DRAIN_NEXT = Symbol('drainNext');
export const SYM_PENDING_RETRIES = Symbol('pendingRetries');
export const SYM_CLOSED = Symbol('closed');

export default class MemoryQueueDriver extends QueueDriver {
  [SYM_CREATE_WORKER]() { return this.#createWorker(); }
  [SYM_SETUP_WORKER_EVENTS](worker) { return this.#setupWorkerEvents(worker); }
  [SYM_SEND_JOB_TO_WORKER](worker, item) { return this.#sendJobToWorker(worker, item); }
  [SYM_HANDLE_FAILURE](jobInfo, error, jobConfig) { return this.#handleFailure(jobInfo, error, jobConfig); }
  [SYM_DRAIN_NEXT]() { return this.#drainNext(); }
  get [SYM_PENDING_RETRIES]() { return this.#pendingRetries; }
  get [SYM_CLOSED]() { return this.#closed; }

  #pendingRetries;
  #closing;
  #closed;
  #closePromise;
  #statusThrottleTimer;

  constructor(app = null, options = {}) {
    super(app, options);
    this.jobsQueue = [];
    this.#pendingRetries = new Map();
    this.#closing = false;
    this.#closed = false;
    this.#closePromise = null;
    this.#statusThrottleTimer = null;
    this.pool = new WorkerPool(app, options);
    this.workers = this.pool.workers;
    this.idleWorkers = this.pool.idleWorkers;
  }

  get maxWorkers() {
    return this.pool.maxWorkers;
  }

  set maxWorkers(val) {
    const previous = this.pool.maxWorkers;
    this.pool.maxWorkers = val;
    if (this.pool.maxWorkers > previous && !this.#closing && !this.#closed && this.jobsQueue.length > 0) {
      this.#drainNext();
    }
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

  #logWithContext(trackingId, fn) {
    const ctx = new Request(null, this.app);
    initRequestJobContext(ctx, trackingId || null, false);
    RequestContext.runSync(ctx, fn);
  }

  #logDispatch(item) {
    this.#logWithContext(item.options?.trackingId, () => {
      if (item.options?.log) {
        this.logger.info(`[job] dispatched job: ${item.jobName}`);
      } else {
        this.logger.debug(`[job] dispatched job: ${item.jobName}`);
      }
    });
  }

  #createWorker() {
    const worker = this.pool.createWorker();
    if (!worker) return null;
    this.#setupWorkerEvents(worker);
    return worker;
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
        // relayed dispatch errors such as invalid delays are logged here so a worker dispatched sub job cannot crash the main process
        try {
          this.dispatch(msg.jobName, msg.payload, msg.options);
        } catch (err) {
          this.logger.error(`[job] [memory] worker dispatch error for ${msg.jobName}: ${err.message}`);
        }
        return;
      }

      if (msg?.type === 'ready') {
        if (ws.bootstrapTimeout) {
          clearTimeout(ws.bootstrapTimeout);
          ws.bootstrapTimeout = null;
        }
        ws.ready = true;
        if (this.#closing || this.#closed) {
          ws.pendingTimeout = null;
          return;
        }
        if (ws.currentJob && ws.pendingTimeout) {
          const pending = ws.pendingTimeout;
          ws.pendingTimeout = null;
          this.#startJobTimeout(worker, ws.currentJobName, pending);
        }
        return;
      }

      if (msg?.success !== undefined) {
        this.pool.clearTimers(worker);

        const currentJob = ws.currentJob;
        ws.currentJob = null;
        ws.currentJobName = null;

        const trackingId = currentJob?.options?.trackingId || null;
        const log = Boolean(currentJob?.options?.log);

        if (msg.success) {
          this.#logWithContext(trackingId, () => {
            if (log) {
              this.logger.info(`[job] [${msg.jobName}] completed in ${msg.duration}ms`);
            } else {
              this.logger.debug(`[job] [${msg.jobName}] completed in ${msg.duration}ms`);
            }
          });
          emitDriverEvent(this, 'job:completed', {
            job: currentJob,
            duration: msg.duration
          }, msg.jobName);
        } else {
          try {
            if (currentJob) {
              this.#handleFailure(currentJob, msg.error, msg.jobConfig);
            } else {
              const errorInfo = msg.error?.stack || msg.error?.message || 'unknown error';
              this.#logWithContext(trackingId, () => {
                this.logger.error(`[job] [${msg.jobName}] failed after ${msg.duration}ms:\n${errorInfo}`);
              });
            }
          } finally {
            if (msg.isTimeout) {
              this.pool.removeWorker(worker);
              if (!this.#closing && !this.#closed && this.jobsQueue.length > 0) {
                this.#drainNext();
              }
              return;
            }
          }
        }

        this.pool.releaseWorker(worker);
        this.#persistStatus();

        if (this.#closing || this.#closed) return;

        if (this.jobsQueue.length > 0) {
          this.#drainNext();
        }
      }
    }));

    worker.on('error', (err) => RequestContext.run(undefined, () => {
      const jobName = ws.currentJobName || 'unknown';
      const trackingId = ws.currentJob?.options?.trackingId || null;
      this.#logWithContext(trackingId, () => {
        this.logger.error(`[job] [${jobName}] worker crash:`, err);
      });
    }));

    worker.on('exit', (code) => RequestContext.run(undefined, () => {
      const job = ws.currentJob;
      ws.currentJob = null;
      ws.currentJobName = null;
      this.pool.removeWorker(worker);

      if (this.#closed) return;

      if (job) {
        const trackingId = job.options?.trackingId || null;
        this.#logWithContext(trackingId, () => {
          if (code !== 0) {
            this.logger.error(`[job] [${job.jobName}] worker exited with code ${code}`);
          } else {
            this.logger.error(`[job] [${job.jobName}] worker exited unexpectedly before completing job`);
          }
        });
        this.#handleFailure(job, new Error(`worker exited with code ${code}`));
      }
      if (!this.#closing && this.jobsQueue.length > 0) {
        this.#drainNext();
      }
    }));
  }

  #terminateTimedOutWorker(worker, jobName, logMessage, errorMessage = logMessage) {
    const ws = getWorkerState(worker);
    const trackingId = ws.currentJob?.options?.trackingId || null;
    this.#logWithContext(trackingId, () => {
      this.logger.error(`[job] [${jobName}] ${logMessage}`);
    });
    const currentJob = ws.currentJob;
    ws.currentJob = null;
    ws.currentJobName = null;
    this.pool.removeWorker(worker);
    if (currentJob) {
      this.#handleFailure(currentJob, new Error(errorMessage));
    }
  }

  #startBootstrapTimeout(worker, jobName) {
    this.pool.startBootstrapTimeout(worker, (timeout) => {
      this.#terminateTimedOutWorker(worker, jobName, `worker bootstrap timed out after ${timeout}ms`);
    });
  }

  #startJobTimeout(worker, jobName, timeout) {
    this.pool.startJobTimeout(worker, timeout, (dur) => {
      this.#terminateTimedOutWorker(worker, jobName, `timed out after ${dur}ms`, `job timed out after ${dur}ms`);
    });
  }

  #sendJobToWorker(worker, item) {
    const { jobName, payload, options = {} } = item;
    const rawTries = options.retry ?? options.tries;
    const tries = rawTries !== undefined ? positiveInt(rawTries, 1) : undefined;
    const timeout = positiveInt(options.timeout, this.defaultTimeout);
    const attempt = positiveInt(options.attempt, 1);
    const backoff = options.backoff !== undefined ? positiveInt(options.backoff, 1000) : undefined;

    const normalizedOptions = { ...options, attempt };
    if (options.timeout !== undefined) normalizedOptions.timeout = positiveInt(options.timeout, 0);
    if (tries !== undefined) normalizedOptions.tries = tries;
    if (backoff !== undefined) normalizedOptions.backoff = backoff;

    const ws = getWorkerState(worker);
    ws.currentJob = { jobName, payload, options: normalizedOptions };
    ws.currentJobName = jobName;

    if (ws.ready === false) {
      ws.pendingTimeout = timeout;
      this.#startBootstrapTimeout(worker, jobName);
    } else {
      ws.pendingTimeout = null;
      this.#startJobTimeout(worker, jobName, timeout);
    }

    try {
      worker.postMessage({ action: 'run', jobName, payload, options: normalizedOptions });
    } catch (err) {
      const failedJob = ws.currentJob;
      this.pool.removeWorker(worker);
      if (failedJob) {
        this.#handleFailure(failedJob, err);
      }
      if (!this.#closing && !this.#closed && this.jobsQueue.length > 0) {
        this.#drainNext();
      }
    }
  }

  #handleFailure(jobInfo, error, jobConfig = null) {
    if (this.#closed) return;
    const { jobName, payload, options = {} } = jobInfo;
    const rawTries = options.retry ?? options.tries ?? jobConfig?.tries ?? 1;
    const rawTimeout = options.timeout ?? jobConfig?.timeout ?? this.defaultTimeout;
    const rawAttempt = options.attempt ?? 1;
    const rawBackoff = options.backoff ?? jobConfig?.backoff ?? 1000;

    const tries = positiveInt(rawTries, 1);
    const timeout = positiveInt(rawTimeout, this.defaultTimeout);
    const attempt = positiveInt(rawAttempt, 1);
    const backoff = positiveInt(rawBackoff, 1000);

    if (!this.#closing && attempt < tries) {
      const delay = Math.min(backoff * Math.pow(2, attempt - 1), 2147483647);
      const retryJob = {
        jobName,
        payload,
        options: { ...options, tries, timeout, backoff, attempt: attempt + 1 }
      };
      const errStr = error?.message || String(error);
      this.#logWithContext(options?.trackingId, () => {
        if (typeof this.logger?.warn === 'function') {
          this.logger.warn(`[job] [${jobName}] attempt ${attempt} failed, retrying in ${delay}ms: ${errStr}`);
        } else if (typeof this.logger?.info === 'function') {
          this.logger.info(`[job] [${jobName}] attempt ${attempt} failed, retrying in ${delay}ms: ${errStr}`);
        } else {
          console.warn(`[job] [${jobName}] attempt ${attempt} failed, retrying in ${delay}ms: ${errStr}`);
        }
      });
      emitDriverEvent(this, 'job:retry', {
        job: { jobName, payload, options },
        error,
        attempt,
        delay
      }, jobName);
      const timer = setTimeout(() => {
        this.#pendingRetries.delete(timer);
        if (this.#closed || this.#closing) return;
        RequestContext.run(undefined, () => {
          this.dispatch(jobName, payload, retryJob.options);
        });
      }, delay);
      if (timer.unref) timer.unref();
      this.#pendingRetries.set(timer, retryJob);
      return;
    }

    let normalizedError = error;
    if (normalizedError && !(normalizedError instanceof Error)) {
      const message = typeof normalizedError === 'string'
        ? normalizedError
        : (normalizedError.message || 'unknown error');
      const err = new Error(message);
      if (typeof normalizedError === 'object') {
        if (normalizedError.stack) err.stack = normalizedError.stack;
        if (normalizedError.name) err.name = normalizedError.name;
      }
      normalizedError = err;
    }

    const errorInfo = normalizedError?.stack || normalizedError?.message || 'unknown error';
    const trackingId = options?.trackingId || null;
    this.#logWithContext(trackingId, () => {
      this.logger.error(`[job] [${jobName}] failed permanently after ${attempt} attempts:\n${errorInfo}`);
      try {
        this.emit('job:failed', {
          job: { jobName, payload, options },
          error: normalizedError,
          attempts: attempt
        });
      } catch (emitErr) {
        const emitInfo = emitErr?.stack || emitErr?.message || 'unknown error';
        this.logger.error(`[job] [${jobName}] error in job:failed listener:\n${emitInfo}`);
      }
    });
  }

  #drainNext() {
    while (this.jobsQueue.length > 0 && this.workers.size < this.maxWorkers) {
      const next = this.jobsQueue.shift();
      const worker = this.pool.acquireWorker(() => this.#createWorker());
      if (!worker) {
        this.jobsQueue.unshift(next);
        break;
      }
      this.#logDispatch(next);
      this.#sendJobToWorker(worker, next);
    }
  }

  dispatch(jobName, payload = {}, options = {}) {
    if (this.#closed || this.#closing) return false;

    const delayMs = delayToMs(options?.delay);
    if (delayMs > 0) {
      const delayedOptions = { ...(options || {}), delay: 0 };
      const timer = setTimeout(() => {
        this.#pendingRetries.delete(timer);
        if (this.#closed || this.#closing) return;
        RequestContext.run(undefined, () => {
          this.dispatch(jobName, payload, delayedOptions);
        });
      }, delayMs);
      if (timer.unref) timer.unref();
      this.#pendingRetries.set(timer, { jobName, payload, options: delayedOptions });
      return true;
    }

    const item = options && typeof options === 'object' && Object.keys(options).length > 0
      ? { jobName, payload, options }
      : { jobName, payload };

    if (this.jobsQueue.length > 0) {
      this.jobsQueue.push(item);
      this.#drainNext();
      this.#persistStatus();
      return true;
    }

    const worker = this.pool.acquireWorker(() => this.#createWorker());
    if (!worker) {
      // queued counts as accepted so false only means closed or rejected
      this.jobsQueue.push(item);
      return true;
    }

    this.#logDispatch(item);
    this.#sendJobToWorker(worker, item);
    this.#persistStatus();
    return true;
  }

  getStatusSnapshot(stopped = false) {
    return {
      pid: stopped ? null : process.pid,
      driver: 'memory',
      queue: 'default',
      running: !this.#closed && !stopped,
      stopped,
      pending: this.jobsQueue.length,
      retries: this.#pendingRetries.size,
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

  close(shutdownTimeout = null) {
    if (this.#closed) return Promise.resolve();
    if (this.#closing) return this.#closePromise;
    this.#closing = true;

    this.#closePromise = (async () => {
      for (const [timer, pending] of this.#pendingRetries) {
        clearTimeout(timer);
        try {
          this.emit('job:failed', {
            job: pending,
            error: new Error('job cancelled due to queue shutdown'),
            attempts: pending.options?.attempt ?? 0
          });
        } catch (emitErr) {
          this.logger.warn(`[job] error in job:failed listener during shutdown: ${emitErr?.message || emitErr}`);
        }
      }
      this.#pendingRetries.clear();

      await this.pool.close(shutdownTimeout ?? this.shutdownTimeout, (worker, currentJob) => {
        if (currentJob) {
          this.#handleFailure(currentJob, new Error('worker terminated during shutdown'));
        }
      });

      for (const pending of this.jobsQueue) {
        try {
          this.emit('job:failed', {
            job: pending,
            error: new Error('job cancelled due to queue shutdown'),
            attempts: pending.options?.attempt ?? 0
          });
        } catch (emitErr) {
          this.logger.warn(`[job] error in job:failed listener during shutdown: ${emitErr?.message || emitErr}`);
        }
      }

      this.jobsQueue = [];
      this.workers.clear();
      this.idleWorkers = [];
      this.#closing = false;
      this.#closed = true;
      this.#persistStatus(true);
    })();

    return this.#closePromise;
  }
}