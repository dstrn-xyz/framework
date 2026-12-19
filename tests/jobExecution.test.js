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
import Config from '../core/support/Config.js';
import SyncQueueDriver from '../core/queue/drivers/SyncQueueDriver.js';
import DatabaseQueueDriver from '../core/queue/drivers/DatabaseQueueDriver.js';
import MemoryQueueDriver from '../core/queue/drivers/MemoryQueueDriver.js';
import { loadJobClass, extractJobConfig, withJobTimeout } from '../core/queue/JobExecution.js';
import { statusFilePath, readStatusSnapshot } from '../core/queue/RuntimeStatus.js';
import { writeDriverStatus } from '../core/queue/drivers/QueueDriver.js';
import { dbDriverOps, memoryDriverOps, getWorkerState } from './_internals.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-jobexec-'));
Config.register('app', { basePath: tmpDir });

after(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  Config.register('app', {});
});

function makeLogger() {
  return { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function writeJob(name, body) {
  const jobsDir = path.join(tmpDir, 'jobs');
  fs.mkdirSync(jobsDir, { recursive: true });
  fs.writeFileSync(path.join(jobsDir, `${name}.js`), body);
  return jobsDir;
}

describe('shared job execution core', () => {
  it('extracts the same job config for the sync and worker paths', () => {
    class ParityJob {
      static tries = 4;
      static backoff = 250;
      static timeout = 80;
      async handle() {}
    }
    const instance = new ParityJob();

    const syncResolved = extractJobConfig(instance, {});
    assert.deepEqual(
      { maxTries: syncResolved.maxTries, backoff: syncResolved.backoff, timeoutMs: syncResolved.timeoutMs },
      { maxTries: 4, backoff: 250, timeoutMs: 80 }
    );

    const workerPosted = { tries: syncResolved.tries, timeout: syncResolved.timeout, backoff: syncResolved.backoff };
    assert.deepEqual(workerPosted, { tries: 4, timeout: 80, backoff: 250 });

    const overridden = extractJobConfig(instance, { retry: 2, timeout: 40 });
    assert.equal(overridden.maxTries, 2);
    assert.equal(overridden.timeoutMs, 40);
    assert.equal(overridden.backoff, 250);

    assert.deepEqual(extractJobConfig(null, { retry: 3, backoff: 20, timeout: 15 }), {
      maxTries: 3,
      tries: 3,
      backoff: 20,
      timeoutMs: 15,
      timeout: 15
    });
  });

  it('parses retry, backoff and timeout values through positiveInt edges', () => {
    const invalid = extractJobConfig({ tries: -3, backoff: -1, timeout: -5 }, {});
    assert.deepEqual(
      { maxTries: invalid.maxTries, backoff: invalid.backoff, timeoutMs: invalid.timeoutMs },
      { maxTries: 1, backoff: 1000, timeoutMs: 0 }
    );

    const zero = extractJobConfig({ tries: 0, backoff: 0, timeout: 0 }, {});
    assert.deepEqual(
      { maxTries: zero.maxTries, backoff: zero.backoff, timeoutMs: zero.timeoutMs },
      { maxTries: 1, backoff: 1000, timeoutMs: 0 }
    );

    const notANumber = extractJobConfig({ tries: NaN, backoff: NaN, timeout: NaN }, {});
    assert.deepEqual(
      { maxTries: notANumber.maxTries, backoff: notANumber.backoff, timeoutMs: notANumber.timeoutMs },
      { maxTries: 1, backoff: 1000, timeoutMs: 0 }
    );

    const floats = extractJobConfig({ tries: 2.7, backoff: 150.9, timeout: 29.9 }, {});
    assert.deepEqual(
      { maxTries: floats.maxTries, backoff: floats.backoff, timeoutMs: floats.timeoutMs },
      { maxTries: 2, backoff: 150, timeoutMs: 29 }
    );
  });

  it('loadJobClass rejects missing files and missing default exports', async () => {
    writeJob('NoDefaultExecutionJob', `export class NoDefaultExecutionJob { async handle() {} }`);

    await assert.rejects(() => loadJobClass(tmpDir, 'NoDefaultExecutionJob'), /has no default export/);
    await assert.rejects(() => loadJobClass(tmpDir, 'MissingExecutionJob'), /job file not found/);
  });

  it('withJobTimeout rejects at the timeout and contains the late handler rejection', async () => {
    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      let timeoutError = null;
      try {
        await withJobTimeout('SlowExecutionJob', 10, async () => {
          await sleep(60);
          throw new Error('late boom');
        });
      } catch (err) {
        timeoutError = err;
      }
      assert.match(timeoutError.message, /job "SlowExecutionJob" timed out after 10ms/);
      assert.equal(timeoutError.isJobTimeout, true);
      await sleep(90);
      assert.deepEqual(unhandled, []);
      assert.equal(await withJobTimeout('FastExecutionJob', 1000, async () => 'done'), 'done');
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
    }
  });
});

describe('sync driver shared job execution', () => {
  it('enforces the timeout race on SendMailJob', async () => {
    const driver = new SyncQueueDriver({ basePath: tmpDir }, { logger: makeLogger() });
    const failed = [];
    driver.on('job:failed', (data) => failed.push(data));
    const previousMail = globalThis.Mail;
    let sendCalls = 0;
    globalThis.Mail = {
      send: async () => {
        sendCalls++;
        await sleep(200);
      }
    };
    try {
      const start = Date.now();
      const res = await driver.dispatch('SendMailJob', {
        message: { to: ['user@example.com'], subject: 'slow mail', text: 'body text' }
      }, { timeout: 30, retry: 2, backoff: 5 });
      assert.equal(res, false);
      assert.ok(Date.now() - start < 150);
      assert.equal(sendCalls, 1);
      assert.equal(failed.length, 1);
      assert.match(failed[0].error.message, /timed out after 30ms/);
      await sleep(250);
      assert.equal(sendCalls, 1, 'a timed out mail send is not retried into a duplicate delivery');
      assert.equal(failed.length, 1);
    } finally {
      if (previousMail === undefined) delete globalThis.Mail;
      else globalThis.Mail = previousMail;
      await driver.close();
    }
  });

  it('rejects a job class without a default export like the worker path', async () => {
    writeJob('NoDefaultSyncJob', `export class NoDefaultSyncJob { async handle() {} }`);
    const driver = new SyncQueueDriver({ basePath: tmpDir }, { logger: makeLogger() });
    const failed = [];
    driver.on('job:failed', (data) => failed.push(data));

    const res = await driver.dispatch('NoDefaultSyncJob', {});
    assert.equal(res, false);
    assert.equal(failed.length, 1);
    assert.match(failed[0].error.message, /has no default export/);
    await driver.close();
  });

  it('returns false instead of rejecting when a handler throws a non error value', async () => {
    writeJob('ThrowNullSyncJob', `export default class ThrowNullSyncJob {
  async handle() {
    throw null;
  }
}`);
    const driver = new SyncQueueDriver({ basePath: tmpDir }, { logger: makeLogger() });
    const failed = [];
    driver.on('job:failed', (data) => failed.push(data));

    const res = await driver.dispatch('ThrowNullSyncJob', {});
    assert.equal(res, false);
    assert.equal(failed.length, 1);
    assert.equal(failed[0].attempts, 1);
    await driver.close();
  });

  it('floors float class tries and backoff values', async () => {
    writeJob('FloatRetryJob', `export default class FloatRetryJob {
  tries = 2.9;
  backoff = 5.9;
  async handle() {
    FloatRetryJob.attempts++;
    throw new Error('always fails');
  }
}
FloatRetryJob.attempts = 0;`);
    const driver = new SyncQueueDriver({ basePath: tmpDir }, { logger: makeLogger() });
    const retries = [];
    driver.on('job:retry', (data) => retries.push(data));

    const res = await driver.dispatch('FloatRetryJob', {});
    assert.equal(res, false);
    const { default: FloatRetryJob } = await import(path.join(tmpDir, 'jobs', 'FloatRetryJob.js'));
    assert.equal(FloatRetryJob.attempts, 2);
    assert.deepEqual(retries.map((entry) => entry.delay), [5]);
    await driver.close();
  });

  it('applies the driver timeout default when no job timeout is set', async () => {
    assert.equal(extractJobConfig(null, {}).timeoutMs, 0);
    assert.equal(extractJobConfig(null, {}, 60000).timeoutMs, 60000);
    assert.equal(extractJobConfig(null, { timeout: 40 }, 60000).timeoutMs, 40);

    writeJob('SlowDefaultTimeoutJob', `export default class SlowDefaultTimeoutJob {
  async handle() { await new Promise((resolve) => setTimeout(resolve, 300)); }
}`);

    const driver = new SyncQueueDriver({ basePath: tmpDir }, { logger: makeLogger(), timeout: 80 });
    assert.equal(driver.defaultTimeout, 80);
    const failed = [];
    driver.on('job:failed', (e) => failed.push(e));

    const start = Date.now();
    const res = await driver.dispatch('SlowDefaultTimeoutJob', {});
    assert.equal(res, false);
    assert.ok(Date.now() - start < 250);
    assert.equal(failed.length, 1);
    assert.match(failed[0].error.message, /timed out after 80ms/);
    await driver.close();
  });

  it('defaults to 60000 and honors the queue timeout config', async () => {
    const plain = new SyncQueueDriver(null, { logger: makeLogger() });
    assert.equal(plain.defaultTimeout, 60000);
    await plain.close();

    Config.register('queue', { timeout: 1234 });
    try {
      const configured = new SyncQueueDriver(null, { logger: makeLogger() });
      assert.equal(configured.defaultTimeout, 1234);
      await configured.close();
    } finally {
      Config.register('queue', {});
    }
  });
});

function mockDatabaseDb() {
  const inserts = [];
  return {
    inserts,
    driverName: 'sqlite',
    query: async () => [],
    table: () => ({
      where: () => ({
        update: async () => 1,
        delete: async () => 1
      }),
      insert: async (record) => {
        inserts.push(record);
        return 1;
      }
    })
  };
}

function databaseJobInfo(options) {
  return {
    dbId: 42,
    attempts: 1,
    queue: 'default',
    rawPayload: '{}',
    jobName: 'RetryParsingJob',
    payload: {},
    options
  };
}

describe('database driver retry parsing', () => {
  it('floors float tries and falls back on zero backoff', async () => {
    const driver = new DatabaseQueueDriver(null, { db: mockDatabaseDb(), logger: makeLogger() });
    const retries = [];
    driver.on('job:retry', (data) => retries.push(data));

    await dbDriverOps(driver).handleJobFailure(databaseJobInfo({ retry: 2.7, backoff: 0 }), new Error('boom'));
    assert.equal(retries.length, 1);
    assert.equal(retries[0].delay, 1000);
    await driver.close();
  });

  it('falls back on a negative backoff value', async () => {
    const driver = new DatabaseQueueDriver(null, { db: mockDatabaseDb(), logger: makeLogger() });
    const retries = [];
    driver.on('job:retry', (data) => retries.push(data));

    await dbDriverOps(driver).handleJobFailure(databaseJobInfo({ retry: 3, backoff: -5 }), new Error('boom'));
    assert.equal(retries.length, 1);
    assert.equal(retries[0].delay, 1000);
    await driver.close();
  });

  it('treats zero tries as one attempt', async () => {
    const db = mockDatabaseDb();
    const driver = new DatabaseQueueDriver(null, { db, logger: makeLogger() });
    const retries = [];
    const failed = [];
    driver.on('job:retry', (data) => retries.push(data));
    driver.on('job:failed', (data) => failed.push(data));

    await dbDriverOps(driver).handleJobFailure(databaseJobInfo({ retry: 0, backoff: 5 }), new Error('boom'));
    assert.equal(retries.length, 0);
    assert.equal(failed.length, 1);
    assert.equal(db.inserts.length, 1);
    await driver.close();
  });
});

describe('memory driver retry parsing', () => {
  it('floors float tries and falls back on zero backoff', async () => {
    const driver = new MemoryQueueDriver({ basePath: tmpDir }, { logger: makeLogger() });
    const retries = [];
    driver.on('job:retry', (data) => retries.push(data));

    memoryDriverOps(driver).handleFailure(
      { jobName: 'MemoryRetryJob', payload: {}, options: { tries: 2.7, backoff: 0, attempt: 1 } },
      new Error('boom')
    );
    assert.equal(retries.length, 1);
    assert.equal(retries[0].delay, 1000);
    await driver.close();
  });

  it('falls back on a negative jobConfig backoff value', async () => {
    const driver = new MemoryQueueDriver({ basePath: tmpDir }, { logger: makeLogger() });
    const retries = [];
    driver.on('job:retry', (data) => retries.push(data));

    memoryDriverOps(driver).handleFailure(
      { jobName: 'MemoryRetryJob', payload: {}, options: { attempt: 1 } },
      new Error('boom'),
      { tries: 3, backoff: -5, timeout: 0 }
    );
    assert.equal(retries.length, 1);
    assert.equal(retries[0].delay, 1000);
    await driver.close();
  });

  it('treats zero tries as one attempt', async () => {
    const driver = new MemoryQueueDriver({ basePath: tmpDir }, { logger: makeLogger() });
    const retries = [];
    const failed = [];
    driver.on('job:retry', (data) => retries.push(data));
    driver.on('job:failed', (data) => failed.push(data));

    memoryDriverOps(driver).handleFailure(
      { jobName: 'MemoryRetryJob', payload: {}, options: { tries: 0, attempt: 1 } },
      new Error('boom')
    );
    assert.equal(retries.length, 0);
    assert.equal(failed.length, 1);
    assert.equal(failed[0].attempts, 1);
    await driver.close();
  });
});

class MockWorker extends EventEmitter {
  constructor() {
    super();
    this.threadId = 999;
  }

  postMessage() {}
  unref() {}
  ref() {}
  terminate() {
    return Promise.resolve(0);
  }
}

describe('runtime status persistence', () => {
  it('writes an immediate database driver snapshot synchronously', async () => {
    const driver = new DatabaseQueueDriver({ basePath: tmpDir }, {
      db: mockDatabaseDb(),
      persistStatus: true,
      pollInterval: 60000,
      logger: makeLogger()
    });
    driver.ensureTable = async () => {};

    driver.start();
    const snapshot = JSON.parse(fs.readFileSync(statusFilePath(tmpDir, 'queue-status.json'), 'utf8'));
    assert.equal(snapshot.driver, 'database');
    assert.equal(snapshot.pid, process.pid);
    assert.equal(snapshot.running, true);

    await driver.close(50);
  });

  it('coalesces throttled database driver writes into the latest snapshot', async () => {
    const driver = new DatabaseQueueDriver({ basePath: tmpDir }, {
      db: mockDatabaseDb(),
      persistStatus: true,
      pollInterval: 60000,
      logger: makeLogger()
    });
    driver.ensureTable = async () => {};
    const workers = [new MockWorker(), new MockWorker()];
    for (const worker of workers) getWorkerState(worker).ready = true;
    driver.pool.createWorker = () => workers.shift();

    driver.start();
    const target = statusFilePath(tmpDir, 'queue-status.json');
    const initial = JSON.parse(fs.readFileSync(target, 'utf8'));

    dbDriverOps(driver).runReservedJob({
      id: 1,
      attempts: 1,
      queue: 'default',
      payload: JSON.stringify({ jobName: 'ThrottleOneJob', payload: {}, options: { timeout: 60000, tries: 1 } })
    }, () => {});
    dbDriverOps(driver).runReservedJob({
      id: 2,
      attempts: 1,
      queue: 'default',
      payload: JSON.stringify({ jobName: 'ThrottleTwoJob', payload: {}, options: { timeout: 60000, tries: 1 } })
    }, () => {});

    const pending = JSON.parse(fs.readFileSync(target, 'utf8'));
    assert.equal(pending.updatedAt, initial.updatedAt);
    assert.deepEqual(pending.activeJobs, []);

    await sleep(650);
    const settled = JSON.parse(fs.readFileSync(target, 'utf8'));
    assert.ok(settled.updatedAt > initial.updatedAt);
    assert.equal(settled.activeJobs.length, 2);
    assert.ok(settled.activeJobs.includes('ThrottleOneJob'));
    assert.ok(settled.activeJobs.includes('ThrottleTwoJob'));

    await driver.close(50);
  });

  it('keeps an immediate sync snapshot over an async snapshot already in flight', async () => {
    const driver = new DatabaseQueueDriver({ basePath: tmpDir }, {
      db: mockDatabaseDb(),
      persistStatus: true,
      pollInterval: 60000,
      logger: makeLogger()
    });
    const target = statusFilePath(tmpDir, 'queue-status.json');

    writeDriverStatus(driver, { pid: process.pid, driver: 'database', marker: 'async' }, false);
    writeDriverStatus(driver, { pid: process.pid, driver: 'database', marker: 'sync' }, true);

    assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).marker, 'sync');
    await sleep(100);
    assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).marker, 'sync');
    assert.equal(readStatusSnapshot(target).marker, 'sync');

    await driver.close(50);
  });

  it('writes a memory driver snapshot synchronously when asked', async () => {
    const driver = new MemoryQueueDriver({ basePath: tmpDir }, { persistStatus: true, logger: makeLogger() });
    const target = statusFilePath(tmpDir, 'queue-status.json');

    writeDriverStatus(driver, { pid: process.pid, driver: 'memory', marker: 'memory-sync' }, true);
    assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).marker, 'memory-sync');

    await driver.close();
  });
});
