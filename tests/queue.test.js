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
import Queue from '../core/queue/Queue.js';
import WorkerPool from '../core/queue/WorkerPool.js';
import Config from '../core/support/Config.js';
import Request from '../core/http/Request.js';
import RequestContext from '../core/http/RequestContext.js';
import { EventEmitter } from 'events';
import { pathToFileURL } from 'url';
import { reqBridge, getWorkerState, memoryDriverOps } from './_internals.js';

const tmpQueueDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-queue-'));
Config.register('app', { basePath: tmpQueueDir });
after(() => {
  try { fs.rmSync(tmpQueueDir, { recursive: true, force: true }); } catch { }
  Config.register('app', {});
});

function makeLogger() {
  const logs = [];
  return {
    debug: (m) => logs.push({ level: 'debug', m }),
    info: (m) => logs.push({ level: 'info', m }),
    warn: (m) => logs.push({ level: 'warn', m }),
    error: (m) => logs.push({ level: 'error', m }),
    logs
  };
}

describe('Queue', () => {
  it('constructs with defaults', () => {
    const q = new Queue();
    assert.equal(q.maxWorkers, 4);
    assert.equal(q.jobsQueue.length, 0);
    assert.equal(q.workers.size, 0);
  });

  it('constructs from app instance directly via constructor injection', () => {
    const mockApp = { logger: makeLogger(), basePath: tmpQueueDir };
    const q = new Queue(mockApp);
    assert.equal(q.app, mockApp);
    assert.equal(q.logger, mockApp.logger);
  });

  it('constructs with custom logger', () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });
    assert.equal(q.logger, logger);
  });

  it('queues jobs when worker limit is reached', () => {
    const q = new Queue();
    q.maxWorkers = 0;
    q.dispatch('TestJob', { a: 1 });
    q.dispatch('TestJob', { a: 2 });
    assert.equal(q.jobsQueue.length, 2);
    assert.deepEqual(q.jobsQueue[0], { jobName: 'TestJob', payload: { a: 1 } });
    assert.deepEqual(q.jobsQueue[1], { jobName: 'TestJob', payload: { a: 2 } });
  });

  it('handles null options safely during dispatch', () => {
    const q = new Queue();
    q.maxWorkers = 0;
    assert.doesNotThrow(() => {
      q.dispatch('TestJob', { a: 1 }, null);
    });
    assert.equal(q.jobsQueue.length, 1);
  });

  it('dequeues jobs when a worker slot becomes free', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });
    q.maxWorkers = 1;

    q.dispatch('NonExistentJobA', {});
    q.dispatch('NonExistentJobB', {});

    assert.equal(q.jobsQueue.length, 1);
    assert.equal(q.workers.size, 1);

    const drained = await waitFor(() => q.workers.size === 0, 5000);
    assert.ok(drained, 'expected worker to free up within timeout');
    assert.equal(q.jobsQueue.length, 0, 'expected queued job to be picked up');
  });

  it('tracks worker count correctly', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });
    q.maxWorkers = 2;

    q.dispatch('NonExistentJobC', {});
    assert.equal(q.workers.size, 1);

    const drained = await waitFor(() => q.workers.size === 0, 5000);
    assert.ok(drained, 'expected worker to free up within timeout');
  });

  it('logs errors for failed jobs', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });

    q.dispatch('NonExistentJobThatFails', { __fail: true });

    const logged = await waitFor(() => logger.logs.some(l => l.level === 'error'), 5000);
    assert.ok(logged, 'expected an error log entry for failed job');
  });

  it('keeps worker alive and reusable after job failure', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });

    q.dispatch('NonExistentJobThatFails', {});

    const logged = await waitFor(() => logger.logs.some(l => l.level === 'error'), 5000);
    assert.ok(logged, 'expected an error log entry for failed job');

    const workerIdle = await waitFor(() => q.idleWorkers.length > 0, 5000);
    assert.ok(workerIdle, 'expected failed job worker to be recycled to idle pool');
    assert.equal(q.workers.size, 0);
  });

  it('relays socket broadcast, setState, and liveNotify from job worker to app socket router', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const testJobPath = path.join(jobsDir, 'TestSocketRelayJob.js');

    fs.writeFileSync(
      testJobPath,
      `export default class TestSocketRelayJob {
  async handle(payload) {
    Socket.broadcast('relay:event', { msg: 'hello' });
    Socket.setState('#app', { active: true });
    Socket.liveNotify('items', 'insert', { id: 99 });
    Socket.toUser(42, 'user:event', { direct: true });
    Socket.toUsers([1, 2], 'users:event', { group: true });
    Socket.toSession('sess-1', 'session:event', { sid: true });
  }
}`
    );

    const broadcasts = [];
    const states = [];
    const liveNotifies = [];
    const toUsers = [];
    const toUsersMulti = [];
    const toSessions = [];

    const mockApp = {
      socketRouter: {
        broadcast: (event, data) => broadcasts.push({ event, data }),
        setState: (target, state) => states.push({ target, state }),
        liveNotify: (table, actionName, changedData) => liveNotifies.push({ table, actionName, changedData }),
        toUser: (userId, event, data) => toUsers.push({ userId, event, data }),
        toUsers: (userIds, event, data) => toUsersMulti.push({ userIds, event, data }),
        toSession: (sessionId, event, data) => toSessions.push({ sessionId, event, data })
      }
    };

    const logger = makeLogger();
    const q = new Queue(mockApp, { logger });

    try {
      q.dispatch('TestSocketRelayJob', {});

      const completed = await waitFor(
        () => broadcasts.length > 0 && states.length > 0 && liveNotifies.length > 0 && toUsers.length > 0 && toUsersMulti.length > 0 && toSessions.length > 0,
        5000
      );
      assert.ok(completed, 'expected socket events to be relayed to socketRouter');

      assert.deepEqual(broadcasts[0], { event: 'relay:event', data: { msg: 'hello' } });
      assert.deepEqual(states[0], { target: '#app', state: { active: true } });
      assert.deepEqual(liveNotifies[0], { table: 'items', actionName: 'insert', changedData: { id: 99 } });
      assert.deepEqual(toUsers[0], { userId: 42, event: 'user:event', data: { direct: true } });
      assert.deepEqual(toUsersMulti[0], { userIds: ['1', '2'], event: 'users:event', data: { group: true } });
      assert.deepEqual(toSessions[0], { sessionId: 'sess-1', event: 'session:event', data: { sid: true } });

      const drained = await waitFor(() => q.workers.size === 0, 5000);
      assert.ok(drained, 'expected worker to finish');
    } finally {
      if (fs.existsSync(testJobPath)) fs.unlinkSync(testJobPath);
      if (fs.existsSync(jobsDir) && fs.readdirSync(jobsDir).length === 0) {
        fs.rmdirSync(jobsDir);
      }
    }
  });

  it('does not prewarm workers on instantiation', () => {
    const q = new Queue();
    assert.equal(q.idleWorkers.length, 0);
    assert.equal(q.workers.size, 0);
  });

  it('reuses persistent worker across sequential jobs', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const jobPath = path.join(jobsDir, 'EchoJob.js');

    fs.writeFileSync(
      jobPath,
      `export default class EchoJob {
  async handle(payload) {
    return payload;
  }
}`
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });

    try {
      q.dispatch('EchoJob', { run: 1 });
      const doneFirst = await waitFor(() => q.workers.size === 0 && q.idleWorkers.length === 1, 5000);
      assert.ok(doneFirst, 'first job finished and returned to idle pool');

      const idleWorker = q.idleWorkers[0];

      q.dispatch('EchoJob', { run: 2 });
      assert.equal(q.idleWorkers.length, 0);
      assert.equal(q.workers.size, 1);
      assert.ok(q.workers.has(idleWorker), 'reused same idle worker');

      const doneSecond = await waitFor(() => q.workers.size === 0 && q.idleWorkers.length === 1, 5000);
      assert.ok(doneSecond, 'second job finished and returned to idle pool');

      await q.close();
      assert.equal(q.idleWorkers.length, 0);
      assert.equal(q.workers.size, 0);
    } finally {
      if (fs.existsSync(jobPath)) fs.unlinkSync(jobPath);
      if (fs.existsSync(jobsDir) && fs.readdirSync(jobsDir).length === 0) {
        fs.rmdirSync(jobsDir);
      }
    }
  });

  it('does not recursively spawn worker pools inside worker threads', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const jobPath = path.join(jobsDir, 'CheckNoRecursionJob.js');
    const outPath = path.join(jobsDir, 'check_result.json');

    const registryUrl = pathToFileURL(path.resolve('core/support/RuntimeRegistry.js')).href;
    fs.writeFileSync(
      jobPath,
      `import fs from 'fs';
import { getActiveApp } from '${registryUrl}';
export default class CheckNoRecursionJob {
  async handle() {
    const app = getActiveApp();
    fs.writeFileSync('${outPath}', JSON.stringify({
      hasQueueOnApp: Boolean(app && app.queue)
    }));
  }
}`
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });

    try {
      q.dispatch('CheckNoRecursionJob', {});

      const completed = await waitFor(() => fs.existsSync(outPath) && q.workers.size === 0 && q.idleWorkers.length === 1, 5000);
      assert.ok(completed, 'job executed and worker returned to idle pool');
      const data = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      assert.equal(data.hasQueueOnApp, false);
      assert.equal(q.idleWorkers.length, 1);
      assert.equal(q.workers.size, 0);

      await q.close();
    } finally {
      if (fs.existsSync(jobPath)) fs.unlinkSync(jobPath);
      if (fs.existsSync(outPath)) fs.unlinkSync(outPath);
      if (fs.existsSync(jobsDir) && fs.readdirSync(jobsDir).length === 0) {
        fs.rmdirSync(jobsDir);
      }
    }
  });

  it('enforces class level timeout and retries according to tries', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const jobPath = path.join(jobsDir, 'TimeoutRetryJob.js');
    const attemptsPath = path.join(jobsDir, 'timeout_attempts.json');

    fs.writeFileSync(
      jobPath,
      `import fs from 'fs';
export default class TimeoutRetryJob {
  static timeout = 50;
  static tries = 2;
  static backoff = 20;

  async handle(payload) {
    let attempts = 0;
    try {
      attempts = JSON.parse(fs.readFileSync('${attemptsPath}', 'utf8')).count;
    } catch {}
    attempts++;
    fs.writeFileSync('${attemptsPath}', JSON.stringify({ count: attempts }));
    if (attempts === 1) {
      await new Promise(r => setTimeout(r, 200));
    }
  }
}`
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });

    try {
      q.dispatch('TimeoutRetryJob', {});

      const completed = await waitFor(() => {
        try {
          return JSON.parse(fs.readFileSync(attemptsPath, 'utf8')).count >= 2;
        } catch {
          return false;
        }
      }, 5000);
      assert.ok(completed, 'job timed out and retried on second attempt');
    } finally {
      await q.close();
      if (fs.existsSync(jobPath)) fs.unlinkSync(jobPath);
      if (fs.existsSync(attemptsPath)) fs.unlinkSync(attemptsPath);
      if (fs.existsSync(jobsDir) && fs.readdirSync(jobsDir).length === 0) {
        fs.rmdirSync(jobsDir);
      }
    }
  });

  it('tracks pending retry timers and clears them on close', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });

    memoryDriverOps(q.driver()).handleFailure(
      { jobName: 'RetryTestJob', payload: { a: 1 }, options: { tries: 3, timeout: 1000, attempt: 1, backoff: 10000 } },
      new Error('temporary glitch')
    );

    assert.equal(memoryDriverOps(q.driver()).getPendingRetries().size, 1);
    await q.close();
    assert.equal(memoryDriverOps(q.driver()).getPendingRetries().size, 0);
  });

  it('caps exponential backoff retry delay at 32 bit signed int max', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });

    let recordedDelay = null;
    const origSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = (fn, delay) => {
      recordedDelay = delay;
      return origSetTimeout(fn, 100000);
    };

    try {
      memoryDriverOps(q.driver()).handleFailure(
        { jobName: 'OverflowJob', payload: {}, options: { tries: 50, attempt: 40, backoff: 1000 } },
        new Error('exponential failure')
      );
      assert.equal(recordedDelay, 2147483647);
    } finally {
      globalThis.setTimeout = origSetTimeout;
      await q.close();
    }
  });

  it('emits job:failed event when retry attempts are exhausted', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });

    let failurePayload = null;
    q.on('job:failed', (event) => {
      failurePayload = event;
    });

    const fatalErr = new Error('permanent crash');
    memoryDriverOps(q.driver()).handleFailure(
      { jobName: 'FatalTestJob', payload: { orderId: 77 }, options: { tries: 2, timeout: 1000, attempt: 2, backoff: 10 } },
      fatalErr
    );

    assert.ok(failurePayload);
    assert.equal(failurePayload.job.jobName, 'FatalTestJob');
    assert.deepEqual(failurePayload.job.payload, { orderId: 77 });
    assert.equal(failurePayload.error, fatalErr);
    assert.equal(failurePayload.attempts, 2);

    await q.close();
  });

  it('normalizes string errors when emitting job:failed', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });

    let failurePayload = null;
    q.on('job:failed', (event) => {
      failurePayload = event;
    });

    memoryDriverOps(q.driver()).handleFailure(
      { jobName: 'StringErrorJob', payload: {}, options: { tries: 1, attempt: 1 } },
      'primitive error message'
    );

    assert.ok(failurePayload);
    assert.equal(failurePayload.error instanceof Error, true);
    assert.equal(failurePayload.error.message, 'primitive error message');

    await q.close();
  });

  it('cancels active worker jobs on close without scheduling retries', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const worker = memoryDriverOps(q.driver()).createWorker();
    q.workers.add(worker);
    worker.__currentJob = {
      jobName: 'ShutdownJob',
      payload: {},
      options: { tries: 3, timeout: 5000, attempt: 1, backoff: 100 }
    };

    await q.close();
    assert.equal(memoryDriverOps(q.driver()).getPendingRetries().size, 0);
    assert.equal(memoryDriverOps(q.driver()).isClosed(), true);
  });

  it('catches and logs errors thrown inside job:failed listener', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });

    q.on('job:failed', () => {
      throw new Error('listener crash');
    });

    assert.doesNotThrow(() => {
      memoryDriverOps(q.driver()).handleFailure(
        { jobName: 'CrashJob', payload: {}, options: { tries: 1, timeout: 1000, attempt: 1, backoff: 10 } },
        new Error('initial fail')
      );
    });

    assert.ok(logger.logs.some(l => l.level === 'error' && l.m.includes('listener crash')));
    await q.close();
  });

  it('preserves pending jobs during graceful shutdown signal and clears on completion', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });
    q.maxWorkers = 0;
    q.dispatch('PendingShutdownJob', { a: 1 });
    q.dispatch('PendingShutdownJob', { a: 2 });
    assert.equal(q.jobsQueue.length, 2);

    let failedEvents = [];
    q.on('job:failed', (ev) => failedEvents.push(ev));

    const closePromise = q.close();
    assert.equal(q.jobsQueue.length, 2);

    await closePromise;
    assert.equal(q.jobsQueue.length, 0);
    assert.equal(failedEvents.length, 2);
    assert.ok(failedEvents[0].error.message.includes('queue shutdown'));
  });

  it('allows in progress jobs to complete before worker exits during graceful shutdown', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const jobPath = path.join(jobsDir, 'GracefulJob.js');
    fs.writeFileSync(
      jobPath,
      `export default class GracefulJob {
  async handle(payload) {
    await new Promise(resolve => setTimeout(resolve, 60));
    return 'ok';
  }
}`
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });

    try {
      q.dispatch('GracefulJob', { step: 'drain' });
      await waitFor(() => q.workers.size === 1, 5000);

      await q.close(2000);
      assert.equal(q.workers.size, 0);
      assert.ok(logger.logs.some(l => l.m.includes('completed in')));
    } finally {
      if (fs.existsSync(jobPath)) fs.unlinkSync(jobPath);
      if (fs.existsSync(jobsDir) && fs.readdirSync(jobsDir).length === 0) {
        fs.rmdirSync(jobsDir);
      }
    }
  });

  it('emits job:failed when workers exceed shutdown timeout and are force killed', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const jobPath = path.join(jobsDir, 'InfiniteJob.js');
    fs.writeFileSync(
      jobPath,
      `export default class InfiniteJob {
  async handle() {
    await new Promise(() => {});
  }
}`
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    let failedEvent = null;
    q.on('job:failed', (ev) => { failedEvent = ev; });

    try {
      q.dispatch('InfiniteJob', {});
      await waitFor(() => q.workers.size === 1, 5000);

      await q.close(100);
      assert.ok(failedEvent);
      assert.equal(failedEvent.job.jobName, 'InfiniteJob');
      assert.ok(failedEvent.error.message.includes('worker terminated during shutdown'));
    } finally {
      if (fs.existsSync(jobPath)) fs.unlinkSync(jobPath);
      if (fs.existsSync(jobsDir) && fs.readdirSync(jobsDir).length === 0) {
        fs.rmdirSync(jobsDir);
      }
    }
  });

  it('ensures no jobs are silently dropped on shutdown', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });
    q.maxWorkers = 0;
    q.dispatch('JobAlpha', { id: 101 });
    q.dispatch('JobBeta', { id: 102 });

    const dropped = [];
    q.on('job:failed', (ev) => dropped.push(ev.job.jobName));

    await q.close();
    assert.deepEqual(dropped, ['JobAlpha', 'JobBeta']);
  });

  it('emits job:failed for jobs pending retry when queue shuts down', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });
    memoryDriverOps(q.driver()).handleFailure({ jobName: 'RetryJob', payload: { id: 1 }, options: { tries: 3, attempt: 1, backoff: 5000 } }, new Error('initial failure'));
    assert.equal(memoryDriverOps(q.driver()).getPendingRetries().size, 1);

    const dropped = [];
    q.on('job:failed', (ev) => dropped.push(ev.job.jobName));

    await q.close();
    assert.equal(memoryDriverOps(q.driver()).getPendingRetries().size, 0);
    assert.deepEqual(dropped, ['RetryJob']);
  });

  it('invokes failure handler exactly once when a job times out', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const jobPath = path.join(jobsDir, 'TimeoutSingleJob.js');
    fs.writeFileSync(
      jobPath,
      `export default class TimeoutSingleJob {
  async handle() {
    await new Promise(() => {});
  }
}`
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const failedEvents = [];
    q.on('job:failed', (ev) => failedEvents.push(ev));

    try {
      q.dispatch('TimeoutSingleJob', {}, { timeout: 60, tries: 1 });
      await waitFor(() => failedEvents.length === 1, 5000);
      await new Promise(r => setTimeout(r, 100));
      assert.equal(failedEvents.length, 1);
      assert.ok(failedEvents[0].error.message.includes('job timed out after 60ms'));
      await q.close();
    } finally {
      if (fs.existsSync(jobPath)) fs.unlinkSync(jobPath);
      if (fs.existsSync(jobsDir) && fs.readdirSync(jobsDir).length === 0) {
        fs.rmdirSync(jobsDir);
      }
    }
  });

  it('discards incoming messages from terminating worker and does not assign new jobs', async () => {
    const { EventEmitter } = await import('events');
    const logger = makeLogger();
    const q = new Queue(null, { logger });
    q.jobsQueue = [{ jobName: 'QueuedJob', payload: {} }];
    let sentToWorker = false;
    q._sendJobToWorker = () => { sentToWorker = true; };

    class MockWorker extends EventEmitter {
      unref() {}
      ref() {}
    }
    const mockWorker = new MockWorker();
    getWorkerState(mockWorker).terminated = true;

    memoryDriverOps(q.driver()).setupWorkerEvents(mockWorker);
    mockWorker.emit('message', { success: true, jobName: 'OldJob', duration: 10 });

    assert.equal(sentToWorker, false);
    assert.equal(q.jobsQueue.length, 1);
    assert.equal(q.idleWorkers.includes(mockWorker), false);
  });

  it('memoizes close promise when invoked concurrently', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });
    q.maxWorkers = 0;
    q.dispatch('ConcurrentJob', { id: 1 });

    const failedEvents = [];
    q.on('job:failed', (ev) => failedEvents.push(ev));

    const p1 = q.close();
    const p2 = q.close();
    assert.strictEqual(p1, p2);

    await Promise.all([p1, p2]);
    assert.equal(failedEvents.length, 1);
  });

  it('preserves queued jobs when worker creation fails during queue drain', () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });
    q.maxWorkers = 4;
    q.jobsQueue = [
      { jobName: 'Job1', payload: { id: 1 } },
      { jobName: 'Job2', payload: { id: 2 } },
      { jobName: 'Job3', payload: { id: 3 } }
    ];
    q.pool.createWorker = () => null;

    memoryDriverOps(q.driver()).drainNext();

    assert.equal(q.jobsQueue.length, 3);
    assert.equal(q.jobsQueue[0].jobName, 'Job1');
    assert.equal(q.jobsQueue[1].jobName, 'Job2');
    assert.equal(q.jobsQueue[2].jobName, 'Job3');
  });

  it('handles jobs throwing non Error primitive values gracefully', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const jobPath = path.join(jobsDir, 'PrimitiveThrowJob.js');
    fs.writeFileSync(
      jobPath,
      'export default class PrimitiveThrowJob { async handle() { throw "primitive failure"; } }'
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const failedEvents = [];
    q.on('job:failed', (ev) => failedEvents.push(ev));

    try {
      q.dispatch('PrimitiveThrowJob', {}, { tries: 1 });
      await waitFor(() => failedEvents.length === 1, 5000);
      assert.equal(failedEvents.length, 1);
      assert.equal(failedEvents[0].error.message, 'primitive failure');
      await q.close();
    } finally {
      if (fs.existsSync(jobPath)) fs.unlinkSync(jobPath);
      if (fs.existsSync(jobsDir) && fs.readdirSync(jobsDir).length === 0) {
        fs.rmdirSync(jobsDir);
      }
    }
  });

  it('handles jobs throwing plain object values without message property', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const jobPath = path.join(jobsDir, 'PlainObjectThrowJob.js');
    fs.writeFileSync(
      jobPath,
      'export default class PlainObjectThrowJob { async handle() { throw { code: "ERR_CUSTOM", status: 400 }; } }'
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const failedEvents = [];
    q.on('job:failed', (ev) => failedEvents.push(ev));

    try {
      q.dispatch('PlainObjectThrowJob', {}, { tries: 1 });
      await waitFor(() => failedEvents.length === 1, 5000);
      assert.equal(failedEvents.length, 1);
      assert.equal(failedEvents[0].error.message, '{"code":"ERR_CUSTOM","status":400}');
      await q.close();
    } finally {
      if (fs.existsSync(jobPath)) fs.unlinkSync(jobPath);
      if (fs.existsSync(jobsDir) && fs.readdirSync(jobsDir).length === 0) {
        fs.rmdirSync(jobsDir);
      }
    }
  });

  it('handles non cloneable job dispatch payloads without crashing', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const failedEvents = [];
    q.on('job:failed', (ev) => failedEvents.push(ev));

    const circular = {};
    circular.self = circular;

    try {
      q.dispatch('AnyJob', circular, { tries: 1 });
      await waitFor(() => failedEvents.length === 1, 2000);
      assert.equal(failedEvents.length, 1);
      assert.ok(failedEvents[0].error);
      assert.equal(q.workers.size, 0);
      await q.close();
    } finally {
      await q.close();
    }
  });

  it('parses string retry options and terminates retries properly', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const jobPath = path.join(jobsDir, 'FailingRetryJob.js');
    fs.writeFileSync(
      jobPath,
      'export default class FailingRetryJob { async handle() { throw new Error("retry failed"); } }'
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const failedEvents = [];
    q.on('job:failed', (ev) => failedEvents.push(ev));

    try {
      q.dispatch('FailingRetryJob', {}, { tries: '2', attempt: '1', backoff: '10' });
      const completed = await waitFor(() => failedEvents.length === 1, 5000);
      assert.ok(completed);
      assert.equal(failedEvents[0].attempts, 2);
    } finally {
      await q.close();
      if (fs.existsSync(jobPath)) fs.unlinkSync(jobPath);
    }
  });

  it('reads instance retry properties from job class when dispatch options are omitted', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const jobPath = path.join(jobsDir, 'ClassRetryJob.js');
    fs.writeFileSync(
      jobPath,
      'export default class ClassRetryJob { tries = 2; backoff = 10; async handle() { throw new Error("class retry"); } }'
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const failedEvents = [];
    q.on('job:failed', (ev) => failedEvents.push(ev));

    try {
      q.dispatch('ClassRetryJob', {});
      const completed = await waitFor(() => failedEvents.length === 1, 5000);
      assert.ok(completed);
      assert.equal(failedEvents[0].attempts, 2);
    } finally {
      await q.close();
      if (fs.existsSync(jobPath)) fs.unlinkSync(jobPath);
    }
  });

  it('reads static retry properties from job class when dispatch options are omitted', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const jobPath = path.join(jobsDir, 'StaticRetryJob.js');
    fs.writeFileSync(
      jobPath,
      'export default class StaticRetryJob { static tries = 2; static backoff = 10; async handle() { throw new Error("static retry"); } }'
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const failedEvents = [];
    q.on('job:failed', (ev) => failedEvents.push(ev));

    try {
      q.dispatch('StaticRetryJob', {});
      const completed = await waitFor(() => failedEvents.length === 1, 5000);
      assert.ok(completed);
      assert.equal(failedEvents[0].attempts, 2);
    } finally {
      await q.close();
      if (fs.existsSync(jobPath)) fs.unlinkSync(jobPath);
    }
  });

  it('retries job based on static retry alias on the class', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const jobPath = path.join(jobsDir, 'StaticRetryAliasJob.js');
    fs.writeFileSync(
      jobPath,
      'export default class StaticRetryAliasJob { static retry = 2; static backoff = 10; async handle() { throw new Error("static retry alias"); } }'
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const failedEvents = [];
    q.on('job:failed', (ev) => failedEvents.push(ev));

    try {
      q.dispatch('StaticRetryAliasJob', {});
      const completed = await waitFor(() => failedEvents.length === 1, 5000);
      assert.ok(completed);
      assert.equal(failedEvents[0].attempts, 2);
    } finally {
      await q.close();
      if (fs.existsSync(jobPath)) fs.unlinkSync(jobPath);
    }
  });

  it('drains queued jobs when a preceding dispatch fails with serialization error', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const jobPath = path.join(jobsDir, 'ValidQueuedJob.js');
    fs.writeFileSync(
      jobPath,
      'export default class ValidQueuedJob { async handle() { return "ok"; } }'
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    q.maxWorkers = 1;
    const failedEvents = [];
    q.on('job:failed', (ev) => failedEvents.push(ev));

    const circular = {};
    circular.self = circular;

    try {
      q.dispatch('AnyJob', circular, { tries: 1 });
      q.dispatch('ValidQueuedJob', {});
      await waitFor(() => failedEvents.length === 1, 3000);
      assert.equal(failedEvents.length, 1);
      const drained = await waitFor(() => q.jobsQueue.length === 0, 3000);
      assert.ok(drained);
      await q.close();
    } finally {
      if (fs.existsSync(jobPath)) fs.unlinkSync(jobPath);
    }
  });

  it('fails and terminates a worker that exceeds bootstrapTimeout before becoming ready', async () => {
    const { EventEmitter } = await import('events');
    const logger = makeLogger();
    const q = new Queue(null, { logger, bootstrapTimeout: 40 });
    const failedEvents = [];
    q.on('job:failed', (ev) => failedEvents.push(ev));

    let terminated = false;
    class HangingWorker extends EventEmitter {
      constructor() {
        super();
        this.threadId = 42;
        this.__ready = false;
      }
      postMessage() {}
      unref() {}
      ref() {}
      terminate() {
        terminated = true;
        this.emit('exit', 1);
        return Promise.resolve(1);
      }
    }

    q.pool.createWorker = () => new HangingWorker();

    q.dispatch('StuckBootstrapJob', {}, { timeout: 5000, tries: 1 });
    await waitFor(() => failedEvents.length === 1, 2000);

    assert.equal(terminated, true);
    assert.equal(q.workers.size, 0);
    assert.equal(failedEvents.length, 1);
    assert.ok(failedEvents[0].error.message.includes('worker bootstrap timed out after 40ms'));
    await q.close();
  });

  it('clears pending bootstrap timers during close and ignores late ready events', async () => {
    const { EventEmitter } = await import('events');
    const logger = makeLogger();
    const q = new Queue(null, { logger, bootstrapTimeout: 5000, shutdownTimeout: 500 });
    const failedEvents = [];
    q.on('job:failed', (ev) => failedEvents.push(ev));

    let workerRef = null;
    class SlowBootWorker extends EventEmitter {
      constructor() {
        super();
        this.threadId = 77;
        this.__ready = false;
      }
      postMessage(msg) {
        if (msg.action === 'drain') {
          setTimeout(() => {
            this.emit('message', { type: 'ready' });
            setTimeout(() => {
              this.emit('message', { success: true, jobName: 'DrainingJob', duration: 50 });
              this.emit('exit', 0);
            }, 50);
          }, 15);
        }
      }
      unref() {}
      ref() {}
      terminate() {
        this.emit('exit', 1);
        return Promise.resolve(1);
      }
    }

    q.pool.createWorker = () => {
      workerRef = new SlowBootWorker();
      return workerRef;
    };

    q.dispatch('DrainingJob', {}, { timeout: 10, tries: 1 });
    await q.close();

    assert.equal(workerRef.__bootstrapTimeout ?? null, null);
    assert.equal(workerRef.__jobTimeout ?? null, null);
    assert.equal(workerRef.__pendingTimeout ?? null, null);
    assert.equal(failedEvents.length, 0);
  });

  it('propagates tracking id from active request context to job options', () => {
    const q = new Queue();
    q.maxWorkers = 0;
    const fakeReq = new Request(null, null);
    reqBridge.initJobContext(fakeReq, 'req-uuid-abc-123', false);
    RequestContext.run(fakeReq, () => {
      q.dispatch('TestJob', { a: 1 });
    });
    assert.equal(q.jobsQueue.length, 1);
    assert.equal(q.jobsQueue[0].options.trackingId, 'req-uuid-abc-123');
  });

  it('preserves explicitly passed tracking id and request id in dispatch options', () => {
    const q = new Queue();
    q.maxWorkers = 0;
    q.dispatch('TestJob', { a: 1 }, { trackingId: 'custom-track-id' });
    assert.equal(q.jobsQueue[0].options.trackingId, 'custom-track-id');

    q.dispatch('TestJob', { a: 2 }, { requestId: 'custom-req-id' });
    assert.equal(q.jobsQueue[1].options.trackingId, 'custom-req-id');
  });

  it('leaves tracking id null for standalone jobs without request context', () => {
    const q = new Queue();
    q.maxWorkers = 0;
    q.dispatch('TestJob', { a: 1 });
    assert.equal(q.jobsQueue[0].options?.trackingId ?? null, null);
  });

  it('propagates route log flag to job options', () => {
    const q = new Queue();
    q.maxWorkers = 0;
    const fakeReq = new Request(null, null);
    reqBridge.initJobContext(fakeReq, null, true);
    RequestContext.run(fakeReq, () => {
      q.dispatch('LoggableJob', {});
    });
    assert.equal(q.jobsQueue[0].options.log, true);
  });

  it('logs dispatch and completion at info level when log option is true', () => {
    const logs = [];
    const logger = {
      debug: (m) => logs.push({ level: 'debug', m }),
      info: (m) => logs.push({ level: 'info', m }),
      error: (m) => logs.push({ level: 'error', m }),
    };
    const q = new Queue(null, { logger });
    class MockWorker extends EventEmitter {
      constructor() {
        super();
        this.threadId = 1;
      }
      postMessage() {
        setTimeout(() => {
          this.emit('message', { success: true, jobName: 'LoggedJob', duration: 15 });
        }, 10);
      }
      unref() {}
      ref() {}
      terminate() { return Promise.resolve(1); }
    }
    q.pool.createWorker = () => {
      const worker = new MockWorker();
      getWorkerState(worker).ready = true;
      return worker;
    };
    q.dispatch('LoggedJob', {}, { log: true, trackingId: 'track-789' });
    assert.equal(logs.some(l => l.level === 'info' && l.m.includes('dispatched job: LoggedJob')), true);
  });

  it('logs dispatch and completion at debug level when log option is false', () => {
    const logs = [];
    const logger = {
      debug: (m) => logs.push({ level: 'debug', m }),
      info: (m) => logs.push({ level: 'info', m }),
      error: (m) => logs.push({ level: 'error', m }),
    };
    const q = new Queue(null, { logger });
    class MockWorker extends EventEmitter {
      constructor() {
        super();
        this.threadId = 1;
      }
      postMessage() {
        setTimeout(() => {
          this.emit('message', { success: true, jobName: 'DebugJob', duration: 15 });
        }, 10);
      }
      unref() {}
      ref() {}
      terminate() { return Promise.resolve(1); }
    }
    q.pool.createWorker = () => {
      const worker = new MockWorker();
      getWorkerState(worker).ready = true;
      return worker;
    };
    q.dispatch('DebugJob', {}, { trackingId: 'track-debug-1' });
    assert.equal(logs.some(l => l.level === 'debug' && l.m.includes('dispatched job: DebugJob')), true);
    assert.equal(logs.some(l => l.level === 'info'), false);
  });

  it('preserves tracking id across exponential backoff retries', async () => {
    const q = new Queue();
    q.maxWorkers = 0;
    const jobInfo = {
      jobName: 'FailingJob',
      payload: {},
      options: { tries: 2, backoff: 10, trackingId: 'retry-uuid-111' }
    };
    memoryDriverOps(q.driver()).handleFailure(jobInfo, new Error('transient error'));
    assert.equal(memoryDriverOps(q.driver()).getPendingRetries().size, 1);
    for (const [, retryJob] of memoryDriverOps(q.driver()).getPendingRetries()) {
      assert.equal(retryJob.options.trackingId, 'retry-uuid-111');
      assert.equal(retryJob.options.attempt, 2);
    }
    await q.close();
  });

  it('propagates tracking id to job instance inside worker thread', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const testJobPath = path.join(jobsDir, 'TrackedWorkerTestJob.js');
    const resultFile = path.join(tmpQueueDir, 'track-result.json');

    fs.writeFileSync(
      testJobPath,
      `import fs from 'fs';
export default class TrackedWorkerTestJob {
  async handle(payload) {
    const trackingId = this.trackingId;
    const requestId = this.requestId;
    Log.info('inside tracked worker job');
    fs.writeFileSync(payload.file, JSON.stringify({
      trackingId,
      requestId
    }));
  }
}`
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    try {
      q.dispatch('TrackedWorkerTestJob', { file: resultFile }, { trackingId: 'test-uuid-prop-999' });

      const done = await waitFor(() => fs.existsSync(resultFile), 5000);
      assert.ok(done, 'expected worker to write result file');

      const data = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      assert.equal(data.trackingId, 'test-uuid-prop-999');
      assert.equal(data.requestId, 'test-uuid-prop-999');
    } finally {
      await q.close();
      try { if (fs.existsSync(testJobPath)) fs.unlinkSync(testJobPath); } catch {}
      try { if (fs.existsSync(resultFile)) fs.unlinkSync(resultFile); } catch {}
    }
  });

  it('logs dispatch when a queued job is dequeued to worker', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger, bootstrapTimeout: 50 });
    q.maxWorkers = 1;
    class MockWorker extends EventEmitter {
      constructor() {
        super();
        this.threadId = 0;
        this.__ready = true;
      }
      postMessage(msg) {
        if (msg.action === 'run') {
          setTimeout(() => {
            this.emit('message', { success: true, jobName: msg.jobName, duration: 5 });
          }, 10);
        }
      }
      unref() {}
      ref() {}
      terminate() { return Promise.resolve(1); }
    }
    q.pool.createWorker = () => {
      const worker = new MockWorker();
      getWorkerState(worker).ready = true;
      return worker;
    };
    q.dispatch('FirstJob', {}, { log: true });
    q.dispatch('SecondQueuedJob', {}, { log: true });
    assert.equal(q.jobsQueue.length, 1);

    const logged = await waitFor(
      () => logger.logs.some(l => l.level === 'info' && l.m.includes('dispatched job: SecondQueuedJob')),
      2000
    );
    assert.ok(logged, 'expected dispatch log for dequeued job');
    await q.close();
  });

  it('provides tracking context to job failed event listeners', async () => {
    const q = new Queue();
    q.maxWorkers = 0;
    let recordedTrackingId = null;
    q.on('job:failed', () => {
      const current = RequestContext.get();
      recordedTrackingId = current ? (reqBridge.getCold(current)?.trackingId ?? null) : null;
    });
    const jobInfo = {
      jobName: 'PermanentlyFailingJob',
      payload: {},
      options: { tries: 1, trackingId: 'fail-track-456' }
    };
    memoryDriverOps(q.driver()).handleFailure(jobInfo, new Error('terminal failure'));
    assert.equal(recordedTrackingId, 'fail-track-456');
    await q.close();
  });

  it('isolates queue drain from active request context', async () => {
    const q = new Queue();
    q.maxWorkers = 1;
    class MockWorker extends EventEmitter {
      constructor() {
        super();
        this.threadId = 1;
      }
      postMessage(msg) {
        if (msg.action === 'drain') {
          this.emit('exit', 0);
        }
      }
      unref() {}
      ref() {}
      terminate() {
        this.emit('exit', 0);
        return Promise.resolve(1);
      }
    }
    q.pool.createWorker = () => {
      const worker = new MockWorker();
      getWorkerState(worker).ready = true;
      return worker;
    };
    q.dispatch('BusyJob', {});
    q.dispatch('QueuedJob', {});
    assert.equal(q.jobsQueue.length, 1);

    const unrelatedReq = new Request(null, null);
    reqBridge.ensureCold(unrelatedReq).trackingJobs = [];
    RequestContext.run(unrelatedReq, () => {
      const worker = Array.from(q.workers)[0];
      worker.emit('message', { success: true, jobName: 'BusyJob', duration: 10 });
    });
    assert.equal(reqBridge.getCold(unrelatedReq).trackingJobs.length, 0);
    await q.close();
  });

  it('propagates route logging flag to worker job without tracking id', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const parentJobPath = path.join(jobsDir, 'LoggedParentJob.js');
    const resultFile = path.join(tmpQueueDir, 'logged-parent-result.json');
    const reqCtxUrl = pathToFileURL(path.resolve('core/http/RequestContext.js')).href;

    const requestUrl = pathToFileURL(path.resolve('core/http/Request.js')).href;
    const requestStateUrl = pathToFileURL(path.resolve('core/http/RequestState.js')).href;

    fs.writeFileSync(
      parentJobPath,
      `import fs from 'fs';
import RequestContext from '${reqCtxUrl}';
import Request from '${requestUrl}';
import { getRequestCold, isRequestRouteLog } from '${requestStateUrl}';
export default class LoggedParentJob {
  async handle(payload) {
    const req = RequestContext.get();
    const trackingId = req ? getRequestCold(req)?.trackingId : null;
    fs.writeFileSync(payload.file, JSON.stringify({
      hasTrackingId: Boolean(trackingId),
      routeLog: Boolean(req && isRequestRouteLog(req))
    }));
  }
}`
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    try {
      q.dispatch('LoggedParentJob', { file: resultFile }, { log: true });

      const done = await waitFor(() => fs.existsSync(resultFile), 5000);
      assert.ok(done, 'expected worker to write result file');

      const data = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      assert.equal(data.hasTrackingId, false);
      assert.equal(data.routeLog, true);
    } finally {
      await q.close();
      try { if (fs.existsSync(parentJobPath)) fs.unlinkSync(parentJobPath); } catch {}
      try { if (fs.existsSync(resultFile)) fs.unlinkSync(resultFile); } catch {}
    }
  });

  it('isolates worker creation from caller request context', async () => {
    const logs = [];
    const logger = {
      debug: (m) => logs.push({ level: 'debug', m }),
      info: (m) => logs.push({ level: 'info', m }),
      error: (m) => logs.push({ level: 'error', m }),
    };
    const q = new Queue(null, { logger });
    class MockWorker extends EventEmitter {
      constructor() {
        super();
        this.threadId = 0;
        this.__ready = true;
      }
      postMessage(msg) {
        if (msg.action === 'run') {
          setTimeout(() => {
            this.emit('message', { success: true, jobName: msg.jobName, duration: 5 });
          }, 5);
        }
      }
      unref() {}
      ref() {}
      terminate() { return Promise.resolve(1); }
    }
    q.pool.createWorker = () => {
      const worker = new MockWorker();
      getWorkerState(worker).ready = true;
      return worker;
    };

    const callerReq = new Request(null, null);
    reqBridge.ensureCold(callerReq).trackingId = 'req-ambient-123';
    reqBridge.ensureCold(callerReq).trackingJobs = [];
    RequestContext.run(callerReq, () => {
      q.dispatch('InitialJob', {});
    });

    q.dispatch('UntrackedJob', {});

    const completed = await waitFor(() => logs.some(l => l.m.includes('[UntrackedJob] completed')), 2000);
    assert.ok(completed);

    assert.equal(reqBridge.getCold(callerReq).trackingJobs.length, 1);
    assert.equal(reqBridge.getCold(callerReq).trackingJobs[0].name, 'InitialJob');
    await q.close();
  });

  it('respects explicit log false option overriding route log', async () => {
    const logs = [];
    const logger = {
      debug: (m) => logs.push({ level: 'debug', m }),
      info: (m) => logs.push({ level: 'info', m }),
      error: (m) => logs.push({ level: 'error', m }),
    };
    const q = new Queue(null, { logger });
    q.maxWorkers = 0;
    const fakeReq = new Request(null, null);
    reqBridge.initJobContext(fakeReq, null, true);
    RequestContext.run(fakeReq, () => {
      q.dispatch('QuietJob', {}, { log: false });
    });
    assert.equal(q.jobsQueue.length, 1);
    assert.equal(q.jobsQueue[0].options.log, false);
    await q.close();
  });

  it('provides deterministic request context for untracked worker jobs', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    if (!fs.existsSync(jobsDir)) fs.mkdirSync(jobsDir, { recursive: true });
    const jobPath = path.join(jobsDir, 'UntrackedCtxJob.js');
    const resultFile = path.join(tmpQueueDir, 'untracked-ctx-result.json');
    const reqCtxUrl = pathToFileURL(path.resolve('core/http/RequestContext.js')).href;

    fs.writeFileSync(
      jobPath,
      `import fs from 'fs';
import RequestContext from '${reqCtxUrl}';
export default class UntrackedCtxJob {
  async handle(payload) {
    const req = RequestContext.get();
    fs.writeFileSync(payload.file, JSON.stringify({
      isJob: Boolean(req?.isJob),
      hasApp: Boolean(req?.app),
      trackingId: req?.trackingId ?? null
    }));
  }
}`
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    try {
      q.dispatch('UntrackedCtxJob', { file: resultFile });

      const done = await waitFor(() => fs.existsSync(resultFile), 5000);
      assert.ok(done);

      const data = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      assert.equal(data.isJob, true);
      assert.equal(data.hasApp, true);
      assert.equal(data.trackingId, null);
    } finally {
      await q.close();
      try { if (fs.existsSync(jobPath)) fs.unlinkSync(jobPath); } catch {}
      try { if (fs.existsSync(resultFile)) fs.unlinkSync(resultFile); } catch {}
    }
  });

  it('handles unexpected worker exit and emits job failure event', async () => {
    const q = new Queue();
    q.maxWorkers = 1;
    class MockExitWorker extends EventEmitter {
      constructor() {
        super();
        this.threadId = 2;
      }
      postMessage(msg) {
        if (msg.action === 'run') {
          process.nextTick(() => this.emit('exit', 1));
        }
      }
      unref() {}
      ref() {}
      terminate() {
        return Promise.resolve(1);
      }
    }

    q.pool.createWorker = () => new MockExitWorker();

    const failed = [];
    q.on('job:failed', (ev) => failed.push(ev));

    q.dispatch('CrashJob', { id: 1 }, { tries: 1 });
    const done = await waitFor(() => failed.length === 1, 3000);
    assert.ok(done);
    assert.equal(failed[0].job.jobName, 'CrashJob');
    assert.ok(failed[0].error.message.includes('worker exited with code 1'));
    await q.close();
  });

  it('reports job file not found for missing jobs from the worker', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const failed = [];
    q.on('job:failed', (ev) => failed.push(ev));

    q.dispatch('DefinitelyMissingJob', {});
    assert.ok(await waitFor(() => failed.length === 1, 8000));
    assert.match(failed[0].error.message, /job file not found/);
    await q.close();
  });

  it('blocks path traversal job names in the worker', async () => {
    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const failed = [];
    q.on('job:failed', (ev) => failed.push(ev));

    q.dispatch('../OutsideJob', {});
    assert.ok(await waitFor(() => failed.length === 1, 8000));
    assert.match(failed[0].error.message, /job file not found/);
    await q.close();
  });

  it('reports jobs without a default export from the worker', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });
    fs.writeFileSync(path.join(jobsDir, 'NoDefaultExportJob.js'), 'export const named = 1;');

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const failed = [];
    q.on('job:failed', (ev) => failed.push(ev));

    try {
      q.dispatch('NoDefaultExportJob', {});
      assert.ok(await waitFor(() => failed.length === 1, 8000));
      assert.match(failed[0].error.message, /no default export/);
    } finally {
      await q.close();
      fs.rmSync(path.join(jobsDir, 'NoDefaultExportJob.js'), { force: true });
    }
  });

  it('reports jobs missing handle() from the worker', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });
    fs.writeFileSync(path.join(jobsDir, 'NoHandleJob.js'), 'export default class NoHandleJob {}');

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const failed = [];
    q.on('job:failed', (ev) => failed.push(ev));

    try {
      q.dispatch('NoHandleJob', {});
      assert.ok(await waitFor(() => failed.length === 1, 8000));
      assert.match(failed[0].error.message, /missing handle\(\) method/);
    } finally {
      await q.close();
      fs.rmSync(path.join(jobsDir, 'NoHandleJob.js'), { force: true });
    }
  });

  it('drains a worker only after the executing job finishes', async () => {
    const jobsDir = path.join(tmpQueueDir, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });
    const marker = path.join(tmpQueueDir, 'drain-marker.txt');
    fs.writeFileSync(
      path.join(jobsDir, 'SlowDrainJob.js'),
      `import fs from 'fs';
       export default class SlowDrainJob {
         async handle() {
           fs.writeFileSync(${JSON.stringify(marker)}, 'started');
           await new Promise((resolve) => setTimeout(resolve, 250));
           fs.writeFileSync(${JSON.stringify(marker)}, \`finished:\${Date.now()}\`);
         }
       }`
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const completed = [];
    q.on('job:completed', (ev) => completed.push(ev));

    try {
      q.dispatch('SlowDrainJob', {});
      assert.ok(await waitFor(() => fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === 'started', 8000));
      await q.close();
      const content = fs.readFileSync(marker, 'utf8');
      assert.ok(content.startsWith('finished:'), 'job ran to completion before the worker drained');
      assert.ok(completed.length <= 1);
    } finally {
      fs.rmSync(path.join(jobsDir, 'SlowDrainJob.js'), { force: true });
      fs.rmSync(marker, { force: true });
    }
  });

  it('runs SendMailJob through the mail special case in the worker', async () => {
    const configDir = path.join(tmpQueueDir, 'config');
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(
      path.join(configDir, 'mail.js'),
      `export default {
         default: 'log',
         mailers: { log: { transport: 'log' } },
         from: { address: 'no-reply@example.com', name: 'test' }
       };`
    );

    const logger = makeLogger();
    const q = new Queue(null, { logger });
    const completed = [];
    q.on('job:completed', (ev) => completed.push(ev));

    try {
      q.dispatch('SendMailJob', { message: { to: ['user@example.com'], subject: 'queued hi', text: 'body text' } });
      assert.ok(await waitFor(() => completed.length === 1, 10000), 'SendMailJob completes through the worker mailer');
      assert.equal(completed[0].job.jobName, 'SendMailJob');
    } finally {
      await q.close();
    }
  });

  it('exits 1 when the job worker runs without a parent port', async () => {
    const { spawnSync } = await import('child_process');
    const workerPath = path.resolve('core/queue/JobWorker.js');
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-worker-boot-'));
    try {
      const result = spawnSync(process.execPath, [workerPath], {
        cwd: emptyDir,
        encoding: 'utf8',
        timeout: 20000
      });
      assert.equal(result.status, 1);
      assert.match(result.stderr, /bootstrap failed/);
    } finally {
      fs.rmSync(emptyDir, { force: true, recursive: true });
    }
  });

  it('relays the per socket to action to the socket router', () => {
    const calls = [];
    const app = {
      socketRouter: {
        to: (...args) => calls.push(args),
        toUser: () => { throw new Error('wrong action'); }
      }
    };
    const pool = new WorkerPool(app, { logger: { info() {}, warn() {}, error() {}, debug() {} } });
    pool.relaySocketMessage({ __dfw_socket: true, action: 'to', socketId: 'sock-1', event: 'hello', data: { a: 1 } });
    assert.deepEqual(calls, [['sock-1', 'hello', { a: 1 }]]);
  });

  it('swallows and logs a throwing router.to for an unknown socket id', () => {
    const errors = [];
    const logger = { info() {}, warn() {}, debug() {}, error: (m) => errors.push(m) };
    const app = {
      socketRouter: {
        to: () => { throw new Error('unknown socket id'); }
      }
    };
    const pool = new WorkerPool(app, { logger });

    assert.doesNotThrow(() => {
      pool.relaySocketMessage({ __dfw_socket: true, action: 'to', socketId: 'stale-sock', event: 'hello', data: { a: 1 } });
    });
    assert.equal(errors.length, 1);
    assert.match(errors[0], /relay to\(\) error for stale-sock: unknown socket id/);
  });
});

async function waitFor(predicate, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return true;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  return false;
}