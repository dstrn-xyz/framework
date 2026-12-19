/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { Worker, isMainThread } from 'worker_threads';
import { fileURLToPath } from 'url';
import path from 'path';
import Config from '../support/Config.js';
import { resolveBasePath } from '../support/BasePath.js';
import { needsSqliteFlag, sqliteFlagArgs } from '../support/SqliteFlag.js';
import RequestContext from '../http/RequestContext.js';
import { createStateAccessors } from '../support/StateRecord.js';
import { resolveQueueConfig, positiveInt, nonNegativeInt } from './QueueConfig.js';

export const SYM_WORKER_STATE = Symbol('workerState');

const workerStateAccessors = createStateAccessors(SYM_WORKER_STATE, () => ({
  ready: false,
  currentJob: null,
  currentJobName: null,
  currentDbJob: null,
  terminated: false,
  jobTimeout: null,
  bootstrapTimeout: null,
  pendingTimeout: null,
  pendingJob: null
}));

export function getWorkerState(worker) {
  if (!worker || typeof worker !== 'object') return null;
  return workerStateAccessors.ensure(worker);
}

export default class WorkerPool {
  static #dir = path.dirname(fileURLToPath(import.meta.url));

  #workerScript;
  #maxWorkers;

  get maxWorkers() { return this.#maxWorkers; }
  set maxWorkers(value) {
    // a non numeric or negative limit would read as unbounded capacity so invalid writes keep the current limit
    this.#maxWorkers = nonNegativeInt(value, this.#maxWorkers ?? 4);
  }

  constructor(app = null, options = {}) {
    this.app = app;
    this.options = options;
    this.logger = options.logger || app?.logger || console;
    this.maxWorkers = nonNegativeInt(options.maxWorkers ?? resolveQueueConfig('maxWorkers'), 4);
    this.defaultTimeout = positiveInt(options.timeout ?? resolveQueueConfig('timeout'), 60000);
    this.bootstrapTimeout = positiveInt(options.bootstrapTimeout ?? resolveQueueConfig('bootstrapTimeout'), 30000);
    this.shutdownTimeout = positiveInt(options.shutdownTimeout ?? resolveQueueConfig('shutdownTimeout'), 30000);
    this.workers = new Set();
    this.idleWorkers = [];
    this.#workerScript = path.join(WorkerPool.#dir, 'JobWorker.js');
  }

  get size() {
    return this.workers.size;
  }

  get isAtCapacity() {
    return this.workers.size >= this.maxWorkers;
  }

  getStatus() {
    const activeJobs = [];
    for (const worker of this.workers) {
      const state = worker[SYM_WORKER_STATE] ?? null;
      if (state?.currentJobName) {
        activeJobs.push(state.currentJobName);
      }
    }
    return {
      maxWorkers: this.maxWorkers,
      activeWorkers: activeJobs.length,
      idleWorkers: this.idleWorkers.length,
      totalWorkers: this.workers.size,
      activeJobs
    };
  }

  createWorker() {
    if (!isMainThread) return null;
    // creation runs inside an empty request context so the synchronous main thread setup sees no request state
    return RequestContext.run(undefined, () => {
      const cwd = resolveBasePath([this.app?.basePath, Config.get('app.basePath')]);
      // sqlite workers get the experimental flag the parent lacks when the node version requires it for node:sqlite
      const workerOptions = needsSqliteFlag() && !process.execArgv.includes('--experimental-sqlite')
        ? { execArgv: [...sqliteFlagArgs(), ...process.execArgv], workerData: { cwd } }
        : { workerData: { cwd } };
      const worker = new Worker(this.#workerScript, workerOptions);
      getWorkerState(worker).ready = false;
      // idle workers stay unrefed and only ref while acquired, so a parked pool never keeps the process alive
      worker.unref();
      return worker;
    });
  }

  acquireWorker(createFn = null) {
    if (this.maxWorkers === 0) return null;
    if (this.isAtCapacity) {
      return null;
    }
    if (this.idleWorkers.length > 0) {
      const worker = this.idleWorkers.pop();
      this.workers.add(worker);
      worker.ref();
      return worker;
    }
    const worker = typeof createFn === 'function' ? createFn() : this.createWorker();
    if (!worker) return null;
    this.workers.add(worker);
    worker.ref();
    return worker;
  }

  releaseWorker(worker) {
    this.clearTimers(worker);
    const state = getWorkerState(worker);
    if (state) {
      state.currentJob = null;
      state.currentJobName = null;
      state.currentDbJob = null;
    }
    this.workers.delete(worker);
    worker.unref();
    this.idleWorkers.push(worker);
  }

  removeWorker(worker) {
    this.clearTimers(worker);
    const state = getWorkerState(worker);
    if (state) {
      state.currentJob = null;
      state.currentJobName = null;
      state.currentDbJob = null;
    }
    this.workers.delete(worker);
    const idleIdx = this.idleWorkers.indexOf(worker);
    if (idleIdx !== -1) {
      this.idleWorkers.splice(idleIdx, 1);
    }
    if (state && !state.terminated) {
      state.terminated = true;
      try { worker.terminate(); } catch {}
    } else if (!state) {
      try { worker.terminate(); } catch {}
    }
    worker.unref();
  }

  clearTimers(worker) {
    const state = worker && typeof worker === 'object' ? worker[SYM_WORKER_STATE] ?? null : null;
    if (!state) return;
    if (state.jobTimeout) {
      clearTimeout(state.jobTimeout);
      state.jobTimeout = null;
    }
    if (state.bootstrapTimeout) {
      clearTimeout(state.bootstrapTimeout);
      state.bootstrapTimeout = null;
    }
    state.pendingTimeout = null;
    state.pendingJob = null;
  }

  startBootstrapTimeout(worker, onTimeout) {
    const state = getWorkerState(worker);
    if (state.bootstrapTimeout) clearTimeout(state.bootstrapTimeout);
    const timeout = positiveInt(this.bootstrapTimeout, 30000);
    state.bootstrapTimeout = setTimeout(() => {
      onTimeout(timeout);
    }, timeout);
    if (state.bootstrapTimeout.unref) state.bootstrapTimeout.unref();
  }

  startJobTimeout(worker, timeout, onTimeout) {
    const state = getWorkerState(worker);
    if (state.jobTimeout) clearTimeout(state.jobTimeout);
    const effectiveTimeout = positiveInt(timeout, this.defaultTimeout);
    state.jobTimeout = setTimeout(() => {
      onTimeout(effectiveTimeout);
    }, effectiveTimeout);
    if (state.jobTimeout.unref) state.jobTimeout.unref();
  }

  relaySocketMessage(msg) {
    const router = this.app?.socketRouter;
    if (!router) return;

    const action = msg.action;
    if (action === 'broadcast') {
      router.broadcast(msg.event, msg.data);
    } else if (action === 'setState') {
      router.setState(msg.target, msg.state);
    } else if (action === 'liveNotify') {
      router.liveNotify(msg.table, msg.actionName, msg.changedData);
    } else if (action === 'toUser') {
      router.toUser(msg.userId, msg.event, msg.data);
    } else if (action === 'toUserState') {
      router.toUserState(msg.userId, msg.target, msg.state);
    } else if (action === 'toUsers') {
      router.toUsers(msg.userIds, msg.event, msg.data);
    } else if (action === 'toUsersState') {
      router.toUsersState(msg.userIds, msg.target, msg.state);
    } else if (action === 'toSession') {
      router.toSession(msg.sessionId, msg.event, msg.data);
    } else if (action === 'toSessionState') {
      router.toSessionState(msg.sessionId, msg.target, msg.state);
    } else if (action === 'toGuardUser') {
      router.toGuardUser(msg.guardName, msg.userId, msg.event, msg.data);
    } else if (action === 'toGuardUserState') {
      router.toGuardUserState(msg.guardName, msg.userId, msg.target, msg.state);
    } else if (action === 'toGuardUsers') {
      router.toGuardUsers(msg.guardName, msg.userIds, msg.event, msg.data);
    } else if (action === 'toGuardUsersState') {
      router.toGuardUsersState(msg.guardName, msg.userIds, msg.target, msg.state);
    } else if (action === 'revokeUser') {
      router.revokeUser(msg.userId, msg.guardName);
    } else if (action === 'to') {
      try {
        router.to(msg.socketId, msg.event, msg.data);
      } catch (err) {
        this.logger.error(`[socket] relay to() error for ${msg.socketId}: ${err?.message ?? String(err)}`);
      }
    }
  }

  async close(shutdownTimeout = null, onWorkerExit = null) {
    const timeout = shutdownTimeout ?? this.shutdownTimeout;
    const allWorkers = [...this.workers, ...this.idleWorkers];

    await Promise.all(
      allWorkers.map((worker) => new Promise((resolve) => {
        this.clearTimers(worker);
        if (worker.threadId <= 0) {
          this.workers.delete(worker);
          resolve();
          return;
        }

        let forceTimer = null;
        let settled = false;
        const cleanupWorker = () => {
          if (settled) return;
          settled = true;
          if (forceTimer) {
            clearTimeout(forceTimer);
            forceTimer = null;
          }
          this.workers.delete(worker);
          resolve();
        };

        forceTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          const state = worker[SYM_WORKER_STATE] ?? null;
          const currentJob = state?.currentJob || null;
          if (state) {
            state.currentJob = null;
            state.currentJobName = null;
          }
          if (typeof onWorkerExit === 'function') {
            try { onWorkerExit(worker, currentJob); } catch {}
          }
          try {
            worker.terminate().then(resolve, resolve);
          } catch {
            resolve();
          }
        }, timeout);

        worker.once('exit', cleanupWorker);

        try {
          worker.ref();
          worker.postMessage({ action: 'drain' });
        } catch {
          worker.removeListener('exit', cleanupWorker);
          if (forceTimer) {
            clearTimeout(forceTimer);
            forceTimer = null;
          }
          try { worker.terminate().then(resolve, resolve); } catch { resolve(); }
        }
      }))
    );

    this.workers.clear();
    this.idleWorkers = [];
  }
}