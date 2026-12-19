/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { EventEmitter } from 'events';
import Queue from '../core/queue/Queue.js';
import DatabaseQueueDriver from '../core/queue/drivers/DatabaseQueueDriver.js';
import SyncQueueDriver from '../core/queue/drivers/SyncQueueDriver.js';
import Scheduler from '../core/queue/Scheduler.js';
import WorkerPool from '../core/queue/WorkerPool.js';
import Config from '../core/support/Config.js';
import Request from '../core/http/Request.js';
import RequestContext from '../core/http/RequestContext.js';
import { reqBridge, getWorkerState, dbDriverOps } from './_internals.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-queue-'));
Config.register('app', { basePath: tmpDir });

after(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  Config.register('app', {});
});

function makeLogger() {
  return { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
}

async function waitFor(predicate, timeoutMs = 3000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return predicate();
}

describe('queue request tracking rollback', () => {
  function trackedQueue() {
    const q = new Queue(null, { logger: makeLogger() });
    const req = new Request(null, null);
    reqBridge.ensureCold(req).trackingJobs = [];
    return { q, req, trackingJobs: reqBridge.getCold(req).trackingJobs };
  }

  it('rolls back the tracking entry when dispatch returns false sync', async () => {
    const { q, req, trackingJobs } = trackedQueue();
    q.driver().dispatch = () => false;

    let result;
    RequestContext.run(req, () => {
      result = q.dispatch('SyncFalseJob', {});
    });

    assert.equal(result, false);
    assert.equal(trackingJobs.length, 0);
    await q.close();
  });

  it('rolls back the tracking entry when dispatch resolves false', async () => {
    const { q, req, trackingJobs } = trackedQueue();
    q.driver().dispatch = async () => false;

    let result;
    RequestContext.run(req, () => {
      result = q.dispatch('AsyncFalseJob', {});
    });
    assert.equal(await result, false);
    assert.equal(trackingJobs.length, 0);
    await q.close();
  });

  it('rolls back the tracking entry when dispatch rejects', async () => {
    const { q, req, trackingJobs } = trackedQueue();
    q.driver().dispatch = async () => { throw new Error('insert failed'); };

    let result;
    RequestContext.run(req, () => {
      result = q.dispatch('RejectJob', {});
    });
    await assert.rejects(result, /insert failed/);
    assert.equal(trackingJobs.length, 0);
    await q.close();
  });

  it('rolls back the tracking entry when dispatch throws sync', async () => {
    const { q, req, trackingJobs } = trackedQueue();
    q.driver().dispatch = () => { throw new Error('driver closed'); };

    assert.throws(() => {
      RequestContext.run(req, () => {
        q.dispatch('ThrowJob', {});
      });
    }, /driver closed/);
    assert.equal(trackingJobs.length, 0);
    await q.close();
  });

  it('preserves the resolved value for a foreign thenable driver result', async () => {
    const { q, req, trackingJobs } = trackedQueue();
    q.driver().dispatch = () => ({
      then(onOk) { onOk(false); }
    });

    let result;
    RequestContext.run(req, () => {
      result = q.dispatch('ThenableJob', {});
    });

    assert.equal(await result, false);
    assert.equal(trackingJobs.length, 0);
    await q.close();
  });

  it('keeps the tracking entry when dispatch succeeds', async () => {
    const { q, req, trackingJobs } = trackedQueue();
    q.driver().dispatch = () => true;

    let result;
    RequestContext.run(req, () => {
      result = q.dispatch('GoodJob', { id: 1 });
    });

    assert.equal(result, true);
    assert.equal(trackingJobs.length, 1);
    assert.equal(trackingJobs[0].name, 'GoodJob');
    await q.close();
  });
});

describe('database queue worker timeouts', () => {
  function mockDb() {
    return {
      driverName: 'sqlite',
      table: () => ({
        where: () => ({
          update: async () => 1,
          delete: async () => 1
        }),
        insert: async () => 1
      })
    };
  }

  class MockWorker extends EventEmitter {
    constructor() {
      super();
      this.terminateCalls = 0;
      this.threadId = 999;
    }

    postMessage() {}
    unref() {}
    ref() {}
    terminate() {
      this.terminateCalls++;
      return Promise.resolve(0);
    }
  }

  it('terminates a worker whose job times out', async () => {
    const driver = new DatabaseQueueDriver(null, { db: mockDb(), logger: makeLogger(), pollInterval: 60000 });
    const worker = new MockWorker();
    getWorkerState(worker).ready = true;
    driver.pool.createWorker = () => worker;

    dbDriverOps(driver).runReservedJob({
      id: 11,
      attempts: 1,
      queue: 'default',
      payload: JSON.stringify({ jobName: 'SlowJob', payload: {}, options: { timeout: 50, tries: 1 } })
    }, () => {});

    assert.ok(await waitFor(() => worker.terminateCalls === 1));
    assert.equal(driver.pool.workers.has(worker), false);
    await driver.close();
  });

  it('terminates a worker whose bootstrap times out', async () => {
    const driver = new DatabaseQueueDriver(null, { db: mockDb(), logger: makeLogger(), pollInterval: 60000, bootstrapTimeout: 50 });
    const worker = new MockWorker();
    driver.pool.createWorker = () => worker;

    dbDriverOps(driver).runReservedJob({
      id: 12,
      attempts: 1,
      queue: 'default',
      payload: JSON.stringify({ jobName: 'SlowBootJob', payload: {}, options: { tries: 1 } })
    }, () => {});

    assert.ok(await waitFor(() => worker.terminateCalls === 1));
    assert.equal(driver.pool.workers.has(worker), false);
    await driver.close();
  });
});

describe('sync queue timeout abandonment', () => {
  function writeJob(name, body) {
    const jobsDir = path.join(tmpDir, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });
    fs.writeFileSync(path.join(jobsDir, `${name}.js`), body);
    return jobsDir;
  }

  it('returns at the timeout while the handler keeps running detached', async () => {
    const jobsDir = writeJob('AbandonedSyncJob', `export default class AbandonedSyncJob {
  async handle() {
    AbandonedSyncJob.active++;
    await new Promise((resolve) => setTimeout(resolve, 200));
    AbandonedSyncJob.active--;
    AbandonedSyncJob.settled = true;
  }
}
AbandonedSyncJob.active = 0;
AbandonedSyncJob.settled = false;`);

    const driver = new SyncQueueDriver({ basePath: tmpDir }, { logger: makeLogger() });
    const failed = [];
    driver.on('job:failed', (data) => failed.push(data));

    const start = Date.now();
    const res = await driver.dispatch('AbandonedSyncJob', {}, { timeout: 30 });
    const elapsed = Date.now() - start;

    assert.equal(res, false);
    assert.ok(elapsed < 150, `dispatch returned at timeout, took ${elapsed}ms`);
    assert.equal(failed.length, 1);
    assert.match(failed[0].error.message, /timed out after 30ms/);

    const { default: AbandonedSyncJob } = await import(path.join(jobsDir, 'AbandonedSyncJob.js'));
    assert.equal(AbandonedSyncJob.active, 1);
    assert.equal(AbandonedSyncJob.settled, false);
    assert.ok(await waitFor(() => AbandonedSyncJob.settled === true));
    assert.equal(AbandonedSyncJob.active, 0);
    await driver.close();
  });

  it('contains a rejection from the detached handler after the timeout', async () => {
    const jobsDir = writeJob('AbandonedThrowJob', `export default class AbandonedThrowJob {
  async handle() {
    await new Promise((resolve) => setTimeout(resolve, 150));
    AbandonedThrowJob.settled = true;
    throw new Error('late boom');
  }
}
AbandonedThrowJob.settled = false;`);

    const driver = new SyncQueueDriver({ basePath: tmpDir }, { logger: makeLogger() });
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      const start = Date.now();
      const res = await driver.dispatch('AbandonedThrowJob', {}, { timeout: 30 });
      assert.equal(res, false);
      assert.ok(Date.now() - start < 150);

      const { default: AbandonedThrowJob } = await import(path.join(jobsDir, 'AbandonedThrowJob.js'));
      assert.ok(await waitFor(() => AbandonedThrowJob.settled === true));
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual(unhandled, []);
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
      await driver.close();
    }
  });
});

describe('paused worker pool', () => {
  it('does not hand out idle workers while maxWorkers is 0', () => {
    const pool = new WorkerPool(null, { maxWorkers: 0, logger: makeLogger() });
    let refCalls = 0;
    const idle = { ref: () => { refCalls++; }, unref: () => {} };
    pool.idleWorkers.push(idle);

    assert.equal(pool.acquireWorker(), null);
    assert.equal(refCalls, 0);
    assert.equal(pool.idleWorkers.length, 1);
    assert.equal(pool.idleWorkers[0], idle);
  });

  it('hands out idle workers again once capacity returns', () => {
    const pool = new WorkerPool(null, { maxWorkers: 0, logger: makeLogger() });
    const idle = { ref: () => {}, unref: () => {} };
    pool.idleWorkers.push(idle);

    pool.maxWorkers = 1;
    assert.equal(pool.acquireWorker(), idle);
  });
});

describe('scheduler run result', () => {
  it('resolves false when skipped because the task is already running and true when it executes', async () => {
    const s = new Scheduler(null, { logger: makeLogger(), commandsPath: null });
    try {
      let runs = 0;
      const fn = async () => {
        runs++;
        await new Promise((resolve) => setTimeout(resolve, 40));
      };
      s.command(fn).every(5000);

      const first = s.run(fn);
      const skipped = await s.run(fn);
      assert.equal(skipped, false);
      assert.equal(await first, true);
      assert.equal(runs, 1);
      assert.equal(await s.run(fn), true);
      assert.equal(runs, 2);
    } finally {
      s.stop();
    }
  });
});
