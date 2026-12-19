/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import Queue from '../core/queue/Queue.js';
import SyncQueueDriver from '../core/queue/drivers/SyncQueueDriver.js';
import MemoryQueueDriver from '../core/queue/drivers/MemoryQueueDriver.js';
import DatabaseQueueDriver, { SYM_RUN_RESERVED_JOB_ASYNC } from '../core/queue/drivers/DatabaseQueueDriver.js';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
import WorkerPool from '../core/queue/WorkerPool.js';
import { dbDriverOps, memoryDriverOps, getActiveApp, setActiveApp, clearActiveApp } from './_internals.js';
import { resolveQueueConfig } from '../core/queue/QueueConfig.js';
import DriverBase from '../core/database/Driver.js';
import { EventEmitter } from 'events';
import Config from '../core/support/Config.js';
import Database from '../core/database/Database.js';
import makeSchema from '../core/database/Schema.js';

describe('Queue Drivers', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-queue-drv-'));
    Config.clear();
    Config.register('app', { basePath: tmpDir, env: 'testing', key: 'testkey' });
  });

  afterEach(() => {
    Config.clear();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it('SyncQueueDriver executes job directly and handles retries', async () => {
    const jobsDir = path.join(tmpDir, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });

    let attempts = 0;
    fs.writeFileSync(
      path.join(jobsDir, 'FailingSyncJob.js'),
      `export default class FailingSyncJob {
        async handle(payload) {
          throw new Error('sync failure');
        }
      }`
    );

    const syncDriver = new SyncQueueDriver({ basePath: tmpDir });
    let failedEvent = null;
    syncDriver.on('job:failed', (data) => {
      failedEvent = data;
    });

    const res = await syncDriver.dispatch('FailingSyncJob', { x: 1 }, { retry: 1 });
    assert.equal(res, false);
    assert.ok(failedEvent);
    assert.equal(failedEvent.attempts, 1);
    await syncDriver.close();
  });

  it('DatabaseQueueDriver inserts jobs and performs atomic reservation', async () => {
    const dbPath = path.join(tmpDir, 'queue.sqlite');
    Config.register('database', {
      driver: 'sqlite',
      database: dbPath
    });

    const db = new Database();
    const dbDriver = new DatabaseQueueDriver({ basePath: tmpDir, db }, { db, pollInterval: 5000 });

    try {
      // 1. Dispatch immediate job
      const dispatched = await dbDriver.dispatch('TestEmailJob', { to: 'admin@example.com' }, { retry: 3 });
      assert.equal(dispatched, true);

      const jobRows = await db.table('jobs').get();
      assert.equal(jobRows.length, 1);
      assert.equal(jobRows[0].queue, 'default');
      assert.equal(jobRows[0].attempts, 0);
      assert.equal(jobRows[0].reserved_at, null);

      // 2. Atomic reservation
      const reserved = await dbDriverOps(dbDriver).reserveJob();
      assert.ok(reserved);
      assert.equal(reserved.attempts, 1);
      assert.ok(reserved.reserved_at > 0);

      // 3. Second reservation returns null since only 1 job existed and is now reserved
      const reservedAgain = await dbDriverOps(dbDriver).reserveJob();
      assert.equal(reservedAgain, null);

      // 4. Job success deletes job
      await dbDriverOps(dbDriver).handleSuccess({ dbId: reserved.id, jobName: 'TestEmailJob' }, 15);
      const remainingRows = await db.table('jobs').get();
      assert.equal(remainingRows.length, 0);

      // 5. Delayed job is not immediately available
      await dbDriver.dispatch('DelayedJob', { a: 1 }, { delay: 60 });
      const delayedReserved = await dbDriverOps(dbDriver).reserveJob();
      assert.equal(delayedReserved, null);

      // 6. Job permanent failure logs to failed_jobs
      const failedJobRow = await db.table('jobs').first();
      assert.ok(failedJobRow);

      let emittedFailure = null;
      dbDriver.on('job:failed', (evt) => { emittedFailure = evt; });

      await dbDriverOps(dbDriver).handleJobFailure({
        dbId: failedJobRow.id,
        queue: failedJobRow.queue,
        rawPayload: failedJobRow.payload,
        jobName: 'DelayedJob',
        payload: { a: 1 },
        options: { retry: 1 },
        attempts: 1
      }, new Error('fatal crash'));

      assert.ok(emittedFailure);
      const failedJobsCount = await db.table('failed_jobs').count();
      assert.equal(failedJobsCount, 1);
      const remainingJobs = await db.table('jobs').count();
      assert.equal(remainingJobs, 0);
    } finally {
      await dbDriver.close();
      await db.close();
    }
  });

  it('Queue facade switches drivers smoothly', () => {
    const queueSync = new Queue(null, { driver: 'sync' });
    assert.equal(queueSync.driverName, 'sync');
    assert.ok(queueSync.driver());

    const queueMem = new Queue(null, { driver: 'memory' });
    assert.equal(queueMem.driverName, 'memory');
    assert.ok(queueMem.driver());
    assert.equal('jobsQueue' in queueMem, true);
    assert.equal('workers' in queueMem, true);
    assert.equal('dispatch' in queueMem, true);

    const queueDb = new Queue(null, { driver: 'database' });
    assert.equal(queueDb.driverName, 'database');
    assert.ok(queueDb.driver());
  });

  it('handles missing jobs table gracefully without throwing uncaught errors', async () => {
    const mockDb = {
      driverName: 'sqlite',
      query: async () => {
        throw new Error('no such table: jobs');
      }
    };
    const dbDriver = new DatabaseQueueDriver(null, { db: mockDb, pollInterval: 5000 });

    try {
      const res = await dbDriverOps(dbDriver).reserveJob();
      assert.equal(res, null);
      assert.equal(dbDriverOps(dbDriver).getMissingTableWarned(), true);
    } finally {
      await dbDriver.close();
    }
  });

  it('reads pollInterval and retryAfter from app.queue namespace', () => {
    Config.register('app', {
      queue: {
        pollInterval: 2500,
        retryAfter: 45000
      }
    });

    const driver = new DatabaseQueueDriver(null, {});
    assert.equal(driver.pollInterval, 2500);
    assert.equal(driver.retryAfter, 45000);
    driver.close();
  });

  it('reserves jobs using mysql connection semantics without table method', async () => {
    const executedQueries = [];
    const mockTx = {
      query: async (sql, params) => {
        executedQueries.push({ sql, params });
        if (sql.includes('SELECT * FROM jobs')) {
          return [[{ id: 42, queue: 'default', payload: '{"jobName":"TestJob"}', attempts: 0 }], []];
        }
        if (sql.includes('UPDATE jobs SET reserved_at')) {
          return [{ affectedRows: 1 }, []];
        }
        return [[], []];
      }
    };

    const mockDb = {
      driverName: 'mysql',
      transaction: async (fn) => fn(mockTx)
    };

    const driver = new DatabaseQueueDriver(null, { db: mockDb });
    const reserved = await dbDriverOps(driver).reserveJob();
    assert.ok(reserved);
    assert.equal(reserved.id, 42);
    assert.equal(reserved.attempts, 1);
    assert.ok(executedQueries.some((q) => q.sql.includes('SELECT * FROM jobs') && q.sql.includes('FOR UPDATE')));
    assert.ok(executedQueries.some((q) => q.sql.includes('UPDATE jobs SET reserved_at')));
    assert.equal(executedQueries.length, 2);
    driver.close();
  });

  it('reserves jobs using mysql when query returns flat array without field tuple', async () => {
    const mockTx = {
      query: async (sql) => {
        if (sql.includes('SELECT * FROM jobs')) {
          return [{ id: 99, queue: 'default', payload: '{"jobName":"FlatJob"}', attempts: 0 }];
        }
        return { affectedRows: 1 };
      }
    };
    const mockDb = {
      driverName: 'mysql',
      transaction: async (fn) => fn(mockTx)
    };
    const driver = new DatabaseQueueDriver(null, { db: mockDb });
    const reserved = await dbDriverOps(driver).reserveJob();
    assert.ok(reserved);
    assert.equal(reserved.id, 99);
    driver.close();
  });

  it('creates failed_jobs table even if jobs table already exists', async () => {
    const dbPath = path.join(tmpDir, 'existing-jobs.sqlite');
    Config.register('database', {
      driver: 'sqlite',
      database: dbPath
    });
    const db = new Database();
    const schema = makeSchema(db);
    await schema.create('jobs', (table) => {
      table.bigIncrements('id');
      table.string('queue');
      table.text('payload');
      table.integer('attempts');
      table.bigInteger('reserved_at');
      table.bigInteger('available_at');
      table.bigInteger('created_at');
    });

    const driver = new DatabaseQueueDriver(null, { db });
    await driver.ensureTable();

    const hasFailedJobs = await schema.hasTable('failed_jobs');
    assert.equal(hasFailedJobs, true);
    await driver.close();
    await db.close();
  });

  it('filters by multiple comma-separated queue names in DatabaseQueueDriver', async () => {
    const executedQueries = [];
    const mockDb = {
      driverName: 'sqlite',
      query: async (sql, params) => {
        executedQueries.push({ sql, params });
        return [];
      }
    };

    const driver = new DatabaseQueueDriver(null, { db: mockDb, queue: 'emails, notifications' });
    await dbDriverOps(driver).reserveJob();
    const reserveQuery = executedQueries.find((q) => q.sql.includes('queue IN (?, ?)'));
    assert.ok(reserveQuery);
    assert.deepEqual(reserveQuery.params.slice(3), ['emails', 'notifications']);
    driver.close();
  });

  it('reserves jobs following queue priority order', async () => {
    const dbPath = path.join(tmpDir, 'priority-jobs.sqlite');
    Config.register('database', {
      driver: 'sqlite',
      database: dbPath
    });
    const db = new Database();
    const driver = new DatabaseQueueDriver(null, { db, queue: 'high, default' });
    await driver.ensureTable();

    await driver.dispatch('DefaultJob', { step: 1 }, { queue: 'default' });
    await driver.dispatch('HighPriorityJob', { step: 2 }, { queue: 'high' });

    const first = await dbDriverOps(driver).reserveJob();
    assert.ok(first);
    assert.equal(first.queue, 'high');
    const firstPayload = JSON.parse(first.payload);
    assert.equal(firstPayload.jobName, 'HighPriorityJob');

    const second = await dbDriverOps(driver).reserveJob();
    assert.ok(second);
    assert.equal(second.queue, 'default');
    const secondPayload = JSON.parse(second.payload);
    assert.equal(secondPayload.jobName, 'DefaultJob');

    await driver.close();
    await db.close();
  });

  it('SyncQueueDriver enforces timeout and passes tracking properties', async () => {
    const jobsDir = path.join(tmpDir, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });

    fs.writeFileSync(
      path.join(jobsDir, 'TimeoutSyncJob.js'),
      `export default class TimeoutSyncJob {
        async handle() {
          TimeoutSyncJob.seenTrackingId = this.trackingId;
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }`
    );

    const syncDriver = new SyncQueueDriver({ basePath: tmpDir });
    let failedData = null;
    syncDriver.on('job:failed', (data) => {
      failedData = data;
    });

    const res = await syncDriver.dispatch('TimeoutSyncJob', {}, { timeout: 50, trackingId: 'track-sync-1' });
    assert.equal(res, false);
    assert.ok(failedData);
    assert.equal(failedData.job.options.trackingId, 'track-sync-1');
    assert.ok(failedData.error.message.includes('timed out'));
    const { default: TimeoutSyncJob } = await import(path.join(jobsDir, 'TimeoutSyncJob.js'));
    assert.equal(TimeoutSyncJob.seenTrackingId, 'track-sync-1');
    await syncDriver.close();
  });

  it('QueueWorkCommand rejects sync and memory drivers', async () => {
    const { default: QueueWorkCommand } = await import('../console/commands/QueueWorkCommand.js');
    const cmd = new QueueWorkCommand();
    const errors = [];
    cmd.error = (msg) => errors.push(msg);

    const exitCodeSync = await cmd.handle(['--driver=sync']);
    assert.equal(exitCodeSync, 1);
    assert.ok(errors.some((e) => e.includes('does not support background worker processing')));

    const exitCodeMemory = await cmd.handle(['--driver=memory']);
    assert.equal(exitCodeMemory, 1);
  });

  it('instantiates QueueWorkCommand and verifies signature', async () => {
    const { default: QueueWorkCommand } = await import('../console/commands/QueueWorkCommand.js');
    const cmd = new QueueWorkCommand();
    assert.ok(cmd.signature.includes('queue:work'));
    assert.ok(cmd.description);
  });

  it('does not clamp configured pollInterval below configured value when idle', async () => {
    let scheduledDelay = null;
    const origSetTimeout = globalThis.setTimeout;
    const driver = new DatabaseQueueDriver({ db: { query: async () => [] } }, { pollInterval: 12000, worker: true });
    dbDriverOps(driver).setIdlePolls(0);
    globalThis.setTimeout = (fn, delay) => {
      scheduledDelay = delay;
      return { unref() {} };
    };
    try {
      await dbDriverOps(driver).poll();
      assert.equal(scheduledDelay, 12000);

      dbDriverOps(driver).setIdlePolls(5);
      await dbDriverOps(driver).poll();
      assert.equal(scheduledDelay, 24000);
    } finally {
      globalThis.setTimeout = origSetTimeout;
      driver.close();
    }
  });

  async function setupQueueWorkProject({ maxWorkers = 1 } = {}) {
    const dbPath = path.join(tmpDir, 'queue-work.sqlite');
    Config.register('database', { driver: 'sqlite', name: dbPath });
    Config.register('queue', { driver: 'database', maxWorkers, pollInterval: 60000 });

    fs.mkdirSync(path.join(tmpDir, 'config'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'config', 'database.js'),
      `export default { driver: 'sqlite', name: ${JSON.stringify(dbPath)} };\n`
    );
    fs.writeFileSync(
      path.join(tmpDir, 'config', 'app.js'),
      `export default { env: 'testing', key: 'testkey', basePath: ${JSON.stringify(tmpDir)} };\n`
    );
    fs.mkdirSync(path.join(tmpDir, 'jobs'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'jobs', 'OnceReportJob.js'),
      [
        "import fs from 'node:fs';",
        'export default class OnceReportJob {',
        '  async handle(payload) {',
        "    fs.appendFileSync(payload.marker, 'ran:' + payload.label + '\\n');",
        '  }',
        '}'
      ].join('\n')
    );
    fs.writeFileSync(
      path.join(tmpDir, 'jobs', 'OnceFailJob.js'),
      [
        'export default class OnceFailJob {',
        '  async handle() {',
        "    throw new Error('once job exploded');",
        '  }',
        '}'
      ].join('\n')
    );
    return { dbPath };
  }

  async function seedQueueWorkJob(dbPath, jobName, payload, options = {}) {
    const db = new Database();
    const driver = new DatabaseQueueDriver(null, { db, pollInterval: 60000 });
    try {
      assert.equal(await driver.dispatch(jobName, payload, options), true);
    } finally {
      await driver.close();
      await db.close();
    }
  }

  function captureQueueWorkCommand(cmd) {
    const seen = { headers: [], logs: [], items: [], completions: [], completionErrors: [], errors: [] };
    cmd.header = (m) => seen.headers.push(m);
    cmd.log = (m) => seen.logs.push(String(m));
    cmd.item = (name, status, opts) => seen.items.push({ name, status, opts });
    cmd.completion = (msg) => seen.completions.push(msg);
    cmd.completionError = (msg) => seen.completionErrors.push(msg);
    cmd.error = (m) => seen.errors.push(m);
    return seen;
  }

  it('QueueWorkCommand once mode exits 0 with no jobs available on an empty database queue', async () => {
    const { default: QueueWorkCommand } = await import('../console/commands/QueueWorkCommand.js');
    await setupQueueWorkProject({ maxWorkers: 0 });
    const cmd = new QueueWorkCommand();
    const seen = captureQueueWorkCommand(cmd);
    const sigintBefore = process.listenerCount('SIGINT');
    const sigtermBefore = process.listenerCount('SIGTERM');

    const code = await cmd.handle(['--once']);

    assert.equal(code, 0);
    assert.ok(seen.logs.some((m) => m.includes('no jobs available on queue')), seen.logs.join('\n'));
    assert.equal(process.listenerCount('SIGINT'), sigintBefore);
    assert.equal(process.listenerCount('SIGTERM'), sigtermBefore);
  });

  it('QueueWorkCommand once mode requeues the reserved job and exits 1 when no worker can spawn', async () => {
    const { default: QueueWorkCommand } = await import('../console/commands/QueueWorkCommand.js');
    const { dbPath } = await setupQueueWorkProject({ maxWorkers: 0 });
    await seedQueueWorkJob(dbPath, 'OnceReportJob', { marker: path.join(tmpDir, 'marker.txt'), label: 'requeued' });

    const cmd = new QueueWorkCommand();
    const seen = captureQueueWorkCommand(cmd);
    const code = await cmd.handle(['--once']);

    assert.equal(code, 1);
    assert.equal(seen.items.length, 1);
    assert.equal(seen.items[0].name, 'OnceReportJob');
    assert.equal(seen.items[0].status, 'warn');
    assert.ok(seen.completionErrors.some((m) => m.includes('job requeued: worker unavailable, job preserved')), seen.completionErrors.join('\n'));
    assert.equal(fs.existsSync(path.join(tmpDir, 'marker.txt')), false);

    const db = new Database();
    try {
      const rows = await db.table('jobs').get();
      assert.equal(rows.length, 1);
      assert.ok(String(rows[0].payload).includes('OnceReportJob'));
      assert.equal(rows[0].attempts, 0);
      assert.equal(rows[0].reserved_at, null);
    } finally {
      await db.close();
    }
  });

  it('QueueWorkCommand once mode runs a reserved job through a real worker and deletes it on success', async () => {
    const { default: QueueWorkCommand } = await import('../console/commands/QueueWorkCommand.js');
    const { dbPath } = await setupQueueWorkProject({ maxWorkers: 1 });
    const marker = path.join(tmpDir, 'marker.txt');
    await seedQueueWorkJob(dbPath, 'OnceReportJob', { marker, label: 'success' });

    const cmd = new QueueWorkCommand();
    const seen = captureQueueWorkCommand(cmd);
    const code = await cmd.handle(['--once']);

    assert.equal(code, 0);
    assert.equal(seen.items.length, 1);
    assert.equal(seen.items[0].name, 'OnceReportJob');
    assert.equal(seen.items[0].status, 'ok');
    assert.ok(seen.completions.some((m) => m.includes('processed 1 job')), seen.completions.join('\n'));
    assert.equal(fs.readFileSync(marker, 'utf8'), 'ran:success\n');

    const db = new Database();
    try {
      assert.equal((await db.table('jobs').get()).length, 0);
      assert.equal((await db.table('failed_jobs').get()).length, 0);
    } finally {
      await db.close();
    }
  });

  it('QueueWorkCommand once mode records a failed job and exits 1 when the job throws', async () => {
    const { default: QueueWorkCommand } = await import('../console/commands/QueueWorkCommand.js');
    const { dbPath } = await setupQueueWorkProject({ maxWorkers: 1 });
    await seedQueueWorkJob(dbPath, 'OnceFailJob', {}, { retry: 1 });

    const cmd = new QueueWorkCommand();
    const seen = captureQueueWorkCommand(cmd);
    const code = await cmd.handle(['--once']);

    assert.equal(code, 1);
    assert.equal(seen.items.length, 1);
    assert.equal(seen.items[0].name, 'OnceFailJob');
    assert.equal(seen.items[0].status, 'error');
    assert.ok(seen.completionErrors.some((m) => m.includes('job failed')), seen.completionErrors.join('\n'));

    const db = new Database();
    try {
      assert.equal((await db.table('jobs').get()).length, 0);
      const failed = await db.table('failed_jobs').get();
      assert.equal(failed.length, 1);
      assert.ok(String(failed[0].exception).includes('once job exploded'), failed[0].exception);
    } finally {
      await db.close();
    }
  });

  it('DatabaseQueueDriver reserves postgres jobs through the skip locked CTE and returns the row', async () => {
    const queries = [];
    const fakeDb = {
      driverName: 'pgsql',
      query: async (sql, params = []) => {
        queries.push({ sql, params });
        return [{ id: '42', queue: 'default', payload: '{"jobName":"PgJob"}', attempts: 1, reserved_at: 123, available_at: 1, created_at: 1 }];
      }
    };
    const driver = new DatabaseQueueDriver(null, { db: fakeDb, pollInterval: 60000 });
    driver.ensureTable = async () => {};

    const reserved = await dbDriverOps(driver).reserveJob();

    assert.ok(reserved);
    assert.equal(reserved.id, 42);
    assert.equal(queries.length, 1);
    assert.ok(queries[0].sql.includes('FOR UPDATE SKIP LOCKED'), queries[0].sql);
    assert.ok(queries[0].sql.includes('RETURNING jobs.*'), queries[0].sql);
    assert.ok(queries[0].sql.includes('UPDATE jobs'), queries[0].sql);
    assert.equal(queries[0].params.length, 3);
    assert.ok(queries[0].params[0] <= queries[0].params[1]);
    assert.equal(queries[0].params[2], queries[0].params[1]);
    await driver.close();
  });

  it('DatabaseQueueDriver returns null when the postgres reservation finds no job', async () => {
    const fakeDb = {
      driverName: 'pgsql',
      query: async () => []
    };
    const driver = new DatabaseQueueDriver(null, { db: fakeDb, pollInterval: 60000 });
    driver.ensureTable = async () => {};

    assert.equal(await dbDriverOps(driver).reserveJob(), null);
    await driver.close();
  });

  it('DatabaseQueueDriver swallows postgres missing table reservation errors as null', async () => {
    const errors = [];
    const fakeDb = {
      driverName: 'pgsql',
      query: async () => { throw new Error('relation "jobs" does not exist'); }
    };
    const driver = new DatabaseQueueDriver(null, {
      db: fakeDb,
      pollInterval: 60000,
      logger: { error: (m) => errors.push(m), warn: (m) => errors.push(m), info: () => {}, debug: () => {} }
    });
    driver.ensureTable = async () => {};

    assert.equal(await dbDriverOps(driver).reserveJob(), null);
    assert.ok(errors.some((m) => m.includes('jobs table not found')), errors.join('\n'));
    await driver.close();
  });

  it('DatabaseQueueDriver mysql reservation falls back to plain FOR UPDATE when SKIP LOCKED is rejected', async () => {
    const queries = [];
    const tx = {
      query: async (sql, params = []) => {
        queries.push({ sql, params });
        if (sql.includes('SKIP LOCKED')) {
          throw new Error('You have an error in your SQL syntax; check the manual near SKIP LOCKED');
        }
        if (sql.startsWith('SELECT')) {
          return [[{ id: '5', queue: 'default', payload: '{"jobName":"MyJob"}', attempts: 2, reserved_at: null, available_at: 1, created_at: 1 }]];
        }
        return [{ affectedRows: 1 }];
      }
    };
    const fakeDb = {
      driverName: 'mysql',
      transaction: async (fn) => fn(tx)
    };
    const driver = new DatabaseQueueDriver(null, { db: fakeDb, pollInterval: 60000 });
    driver.ensureTable = async () => {};

    const reserved = await dbDriverOps(driver).reserveJob();

    assert.ok(reserved);
    assert.equal(reserved.id, 5);
    assert.equal(reserved.attempts, 3);
    assert.equal(queries.length, 3);
    assert.ok(queries[0].sql.includes('FOR UPDATE SKIP LOCKED'), queries[0].sql);
    assert.ok(queries[1].sql.includes('FOR UPDATE') && !queries[1].sql.includes('SKIP LOCKED'), queries[1].sql);
    assert.ok(queries[2].sql.startsWith('UPDATE jobs SET reserved_at'), queries[2].sql);
    assert.equal(queries[2].params[1], 5);

    queries.length = 0;
    tx.query = async (sql, params = []) => {
      queries.push({ sql, params });
      if (sql.startsWith('SELECT')) return [[{ id: 6, queue: 'default', payload: '{}', attempts: 0, reserved_at: null, available_at: 1, created_at: 1 }]];
      return [{ affectedRows: 1 }];
    };
    const second = await dbDriverOps(driver).reserveJob();
    assert.equal(second.id, 6);
    assert.ok(queries[0].sql.includes('FOR UPDATE') && !queries[0].sql.includes('SKIP LOCKED'), queries[0].sql);
    await driver.close();
  });

  it('DatabaseQueueDriver mysql reservation returns null on non syntax errors', async () => {
    const errors = [];
    const tx = {
      query: async () => { throw new Error('connection lost'); }
    };
    const fakeDb = {
      driverName: 'mysql',
      transaction: async (fn) => fn(tx)
    };
    const driver = new DatabaseQueueDriver(null, {
      db: fakeDb,
      pollInterval: 60000,
      logger: { error: (m) => errors.push(m), warn: () => {}, info: () => {}, debug: () => {} }
    });
    driver.ensureTable = async () => {};

    assert.equal(await dbDriverOps(driver).reserveJob(), null);
    assert.ok(errors.some((m) => m.includes('reservation failed')), errors.join('\n'));
    await driver.close();
  });

  it('DatabaseQueueDriver returns null for unsupported reservation drivers', async () => {
    const errors = [];
    const driver = new DatabaseQueueDriver(null, {
      db: { driverName: 'oracle', query: async () => [] },
      pollInterval: 60000,
      logger: { error: (m) => errors.push(m), warn: () => {}, info: () => {}, debug: () => {} }
    });
    driver.ensureTable = async () => {};

    assert.equal(await dbDriverOps(driver).reserveJob(), null);
    assert.ok(errors.some((m) => m.includes('unsupported database driver "oracle"')), errors.join('\n'));
    await driver.close();
  });

  it('DatabaseQueueDriver emits job:retry event on intermediate attempt failure', async () => {
    const mockDb = {
      driverName: 'sqlite',
      table: () => ({
        where: () => ({
          update: async () => 1
        })
      })
    };

    const driver = new DatabaseQueueDriver(null, { db: mockDb });
    const retries = [];
    driver.on('job:retry', (ev) => retries.push(ev));

    const jobInfo = {
      dbId: 99,
      attempts: 1,
      queue: 'default',
      rawPayload: '{}',
      jobName: 'RetryTestJob',
      payload: {},
      options: { retry: 3, backoff: 500 }
    };

    await dbDriverOps(driver).handleJobFailure(jobInfo, new Error('temporary network issue'));
    assert.equal(retries.length, 1);
    assert.equal(retries[0].job.jobName, 'RetryTestJob');
    assert.equal(retries[0].attempt, 1);
    assert.equal(retries[0].delay, 500);
    await driver.close();
  });

  it('extracts primary queue name when dispatching with multi queue configuration', async () => {
    const insertedRecords = [];
    const mockDb = {
      driverName: 'sqlite',
      table: () => ({
        insert: async (record) => {
          insertedRecords.push(record);
          return 1;
        }
      })
    };

    const driverCsv = new DatabaseQueueDriver(null, { db: mockDb, queue: 'emails, notifications' });
    driverCsv.ensureTable = async () => {};
    await driverCsv.dispatch('CsvJob', { x: 1 });
    assert.equal(insertedRecords[0].queue, 'emails');

    const driverArr = new DatabaseQueueDriver(null, { db: mockDb, queue: ['billing', 'reports'] });
    driverArr.ensureTable = async () => {};
    await driverArr.dispatch('ArrJob', { y: 2 });
    assert.equal(insertedRecords[1].queue, 'billing');

    driverCsv.close();
    driverArr.close();
  });

  it('memoizes close promise during concurrent close invocations on database driver', async () => {
    const driver = new DatabaseQueueDriver(null, {});
    const p1 = driver.close();
    const p2 = driver.close();
    assert.equal(p1, p2);
    await p1;
  });

  it('safely emits error event on queue only when listeners are attached', () => {
    const q = new Queue(null, { driver: 'sync' });
    const syncDriver = q.driver();
    assert.doesNotThrow(() => syncDriver.emit('error', new Error('unhandled error test')));

    let received = null;
    q.on('error', (err) => { received = err; });
    syncDriver.emit('error', new Error('handled error'));
    assert.ok(received);
    assert.equal(received.message, 'handled error');
  });

  it('SyncQueueDriver emits job:completed and job:retry events', async () => {
    const jobsDir = path.join(tmpDir, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });

    fs.writeFileSync(
      path.join(jobsDir, 'FlakySyncJob.js'),
      `export default class FlakySyncJob {
        async handle() {
          FlakySyncJob.attempts++;
          if (FlakySyncJob.attempts === 1) {
            throw new Error('transient error');
          }
        }
      }
      FlakySyncJob.attempts = 0;`
    );

    const syncDriver = new SyncQueueDriver({ basePath: tmpDir });
    const retries = [];
    const completed = [];
    syncDriver.on('job:retry', (e) => retries.push(e));
    syncDriver.on('job:completed', (e) => completed.push(e));

    const res = await syncDriver.dispatch('FlakySyncJob', {}, { retry: 2 });
    assert.equal(res, true);
    assert.equal(retries.length, 1);
    assert.equal(retries[0].attempt, 1);
    assert.equal(completed.length, 1);
    assert.equal(completed[0].job.jobName, 'FlakySyncJob');
    await syncDriver.close();
  });

  it('safely handles non serializable payload on DatabaseQueueDriver dispatch', async () => {
    const mockDb = {
      driverName: 'sqlite',
      query: async () => []
    };
    const driver = new DatabaseQueueDriver(null, { db: mockDb });
    const circular = {};
    circular.self = circular;
    const res = await driver.dispatch('TestJob', circular);
    assert.equal(res, false);
    await driver.close();
  });

  it('Queue facade start method delegates to active driver', async () => {
    const queue = new Queue(null, { driver: 'database' });
    const driver = queue.driver('database');
    assert.equal(dbDriverOps(driver).getIsWorker(), false);
    queue.start();
    assert.equal(dbDriverOps(driver).getIsWorker(), true);
    await queue.close();
  });

  function silentLogger() {
    return { info() {}, warn() {}, error() {}, debug() {} };
  }

  function writeJob(name, body) {
    const jobsDir = path.join(tmpDir, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });
    fs.writeFileSync(path.join(jobsDir, `${name}.js`), body);
    return jobsDir;
  }

  function makeFakeWorker(onPostMessage) {
    const worker = new EventEmitter();
    worker.threadId = 0;
    worker.ref = () => {};
    worker.unref = () => {};
    worker.postMessage = (msg) => { if (onPostMessage) onPostMessage(msg); };
    worker.terminate = async () => 1;
    return worker;
  }

  async function waitForFileLines(file, minLines, timeout = 8000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (fs.existsSync(file) && fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length >= minLines) return true;
      await new Promise(r => setTimeout(r, 25));
    }
    return false;
  }

  it('SyncQueueDriver honors class tries and backoff and dispatch delay', async () => {
    const jobsDir = path.join(tmpDir, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });
    fs.writeFileSync(
      path.join(jobsDir, 'ClassRetryJob.js'),
      `export default class ClassRetryJob {
        tries = 3;
        backoff = 5;
        async handle() {
          ClassRetryJob.attempts++;
          throw new Error('always fails');
        }
      }
      ClassRetryJob.attempts = 0;`
    );
    fs.writeFileSync(
      path.join(jobsDir, 'DelayedStartJob.js'),
      `export default class DelayedStartJob {
        async handle() {
          DelayedStartJob.startedAt = Date.now();
        }
      }`
    );

    const syncDriver = new SyncQueueDriver({ basePath: tmpDir });
    const retries = [];
    syncDriver.on('job:retry', (e) => retries.push(e));

    const res = await syncDriver.dispatch('ClassRetryJob', {});
    assert.equal(res, false);
    const { default: ClassRetryJob } = await import(path.join(jobsDir, 'ClassRetryJob.js'));
    assert.equal(ClassRetryJob.attempts, 3);
    assert.deepEqual(retries.map(r => r.delay), [5, 10]);

    const before = Date.now();
    const delayedRes = await syncDriver.dispatch('DelayedStartJob', {}, { delay: 0.15 });
    assert.equal(delayedRes, true);
    const { default: DelayedStartJob } = await import(path.join(jobsDir, 'DelayedStartJob.js'));
    assert.ok(DelayedStartJob.startedAt - before >= 120, 'delay must elapse before handle runs');
    await syncDriver.close();
  });

  it('SyncQueueDriver timeout abandons the raced attempt so retries may overlap it', async () => {
    const jobsDir = path.join(tmpDir, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });
    fs.writeFileSync(
      path.join(jobsDir, 'OverlapJob.js'),
      `export default class OverlapJob {
        async handle() {
          OverlapJob.attempts++;
          OverlapJob.active++;
          OverlapJob.maxActive = Math.max(OverlapJob.maxActive, OverlapJob.active);
          await new Promise((resolve) => setTimeout(resolve, 120));
          OverlapJob.active--;
        }
      }
      OverlapJob.attempts = 0;
      OverlapJob.active = 0;
      OverlapJob.maxActive = 0;`
    );

    const syncDriver = new SyncQueueDriver({ basePath: tmpDir });
    const before = Date.now();
    const res = await syncDriver.dispatch('OverlapJob', {}, { timeout: 30, retry: 2, backoff: 5 });
    const elapsed = Date.now() - before;
    assert.equal(res, false);

    const { default: OverlapJob } = await import(path.join(jobsDir, 'OverlapJob.js'));
    assert.equal(OverlapJob.attempts, 2);
    assert.equal(OverlapJob.maxActive, 2, 'second attempt starts while the timed out first attempt is detached');
    assert.ok(elapsed < 200, 'dispatch returns at timeout instead of awaiting detached settlement');
    const deadline = Date.now() + 5000;
    while (OverlapJob.active > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(OverlapJob.active, 0, 'detached handlers still finish their side effects');
    assert.equal(OverlapJob.attempts, 2);
    await syncDriver.close();
  });

  it('SyncQueueDriver rejects out of range delays and runs SendMailJob through the mailer', async () => {
    const jobsDir = path.join(tmpDir, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });
    const syncDriver = new SyncQueueDriver({ basePath: tmpDir });

    await assert.rejects(
      () => syncDriver.dispatch('WhateverJob', {}, { delay: 3000000 }),
      /queue delay must be between/
    );

    Config.register('mail', {
      default: 'log',
      mailers: { log: { transport: 'log' } },
      from: { address: 'no-reply@example.com' }
    });
    const completed = [];
    syncDriver.on('job:completed', (e) => completed.push(e));
    const res = await syncDriver.dispatch('SendMailJob', {
      message: { to: ['user@example.com'], subject: 'hello', text: 'body text' }
    });
    assert.equal(res, true);
    assert.equal(completed.length, 1);
    await syncDriver.close();
  });

  it('MemoryQueueDriver returns true when queued and validates delays', async () => {
    const driver = new MemoryQueueDriver({ basePath: tmpDir }, { maxWorkers: 0, logger: silentLogger() });
    assert.equal(driver.dispatch('QueuedJob', { a: 1 }), true);
    assert.equal(driver.jobsQueue.length, 1);
    assert.throws(() => driver.dispatch('QueuedJob', {}, { delay: 3000000 }), /queue delay must be between/);
    assert.throws(() => driver.dispatch('QueuedJob', {}, { delay: -1 }), /queue delay must be between/);
    await driver.close();
  });

  it('MemoryQueueDriver honors fractional delays', async () => {
    const jobsDir = path.join(tmpDir, 'jobs');
    fs.mkdirSync(jobsDir, { recursive: true });
    const marker = path.join(tmpDir, 'ran.txt');
    fs.writeFileSync(
      path.join(jobsDir, 'FractionalDelayJob.js'),
      `import fs from 'fs';
       export default class FractionalDelayJob {
         async handle() {
           fs.writeFileSync(${JSON.stringify(marker)}, String(Date.now()));
         }
       }`
    );
    const driver = new MemoryQueueDriver({ basePath: tmpDir }, { logger: silentLogger() });
    const before = Date.now();
    assert.equal(driver.dispatch('FractionalDelayJob', {}, { delay: 0.09 }), true);
    assert.ok(await waitForFileLines(marker, 1, 8000), 'delayed job eventually ran');
    const ranAt = Number(fs.readFileSync(marker, 'utf8'));
    assert.ok(ranAt - before >= 75, 'fractional delay is not truncated to zero');
    await driver.close();
  });

  it('DatabaseQueueDriver rounds fractional delays and rejects overflow delays', async () => {
    const dbPath = path.join(tmpDir, 'delay.sqlite');
    Config.register('database', { driver: 'sqlite', database: dbPath });
    const db = new Database();
    const driver = new DatabaseQueueDriver({ basePath: tmpDir, db }, { db, pollInterval: 60000 });
    try {
      const before = Date.now();
      assert.equal(await driver.dispatch('FractionalJob', {}, { delay: 0.9 }), true);
      const row = await db.table('jobs').first();
      assert.ok(row.available_at >= before + 800 && row.available_at <= before + 1400, 'available_at reflects 900ms delay');

      await assert.rejects(() => driver.dispatch('OverflowJob', {}, { delay: 3000000 }), /queue delay must be between/);
    } finally {
      await driver.close();
      await db.close();
    }
  });

  it('DatabaseQueueDriver stores redacted failed payloads and clears the live job', async () => {
    const dbPath = path.join(tmpDir, 'redacted.sqlite');
    Config.register('database', { driver: 'sqlite', database: dbPath });
    const db = new Database();
    const driver = new DatabaseQueueDriver({ basePath: tmpDir, db }, { db, pollInterval: 60000 });
    try {
      await driver.dispatch('SecretJob', { password: 'hunter2secret', note: 'keepme' }, { retry: 1 });
      const reserved = await dbDriverOps(driver).reserveJob();
      assert.ok(reserved);

      let completedWith;
      await dbDriverOps(driver).handleJobFailure({
        dbId: reserved.id,
        queue: reserved.queue,
        rawPayload: reserved.payload,
        jobName: 'SecretJob',
        payload: { password: 'hunter2secret', note: 'keepme' },
        options: { retry: 1 },
        attempts: 1,
        onComplete: (v) => { completedWith = v; }
      }, new Error('boom'));

      assert.equal(completedWith, false);
      assert.equal(await db.table('jobs').count(), 0);
      const failedRows = await db.table('failed_jobs').get();
      assert.equal(failedRows.length, 1);
      assert.ok(!failedRows[0].payload.includes('hunter2secret'), 'secret must not persist in failed_jobs');
      assert.ok(failedRows[0].payload.includes('keepme'));
      assert.ok(failedRows[0].payload.includes('[REDACTED]'));
      const livePayload = JSON.parse(reserved.payload);
      assert.equal(livePayload.payload.password, 'hunter2secret', 'live payload stays verbatim for retries');
    } finally {
      await driver.close();
      await db.close();
    }
  });

  it('DatabaseQueueDriver keeps the live job when the failed record write fails atomically', async () => {
    const dbPath = path.join(tmpDir, 'atomic.sqlite');
    Config.register('database', { driver: 'sqlite', database: dbPath });
    const db = new Database();
    const driver = new DatabaseQueueDriver({ basePath: tmpDir, db }, { db, pollInterval: 60000 });
    try {
      await driver.dispatch('AtomicJob', { a: 1 }, { retry: 1 });
      const reserved = await dbDriverOps(driver).reserveJob();
      assert.ok(reserved);
      await db.query('DROP TABLE failed_jobs');

      const failedEvents = [];
      driver.on('job:failed', (e) => failedEvents.push(e));
      let completedWith;
      await dbDriverOps(driver).handleJobFailure({
        dbId: reserved.id,
        queue: reserved.queue,
        rawPayload: reserved.payload,
        jobName: 'AtomicJob',
        payload: { a: 1 },
        options: { retry: 1 },
        attempts: 1,
        onComplete: (v) => { completedWith = v; }
      }, new Error('boom'));

      assert.equal(completedWith, false);
      assert.equal(failedEvents.length, 1, 'job:failed still emitted after the record attempt');
      assert.equal(await db.table('jobs').count(), 1, 'live job survives a failed failed_jobs write');
    } finally {
      await driver.close();
      await db.close();
    }
  });

  it('DatabaseQueueDriver reports false when the completed job delete fails', async () => {
    const mockDb = {
      driverName: 'sqlite',
      table: () => ({
        where: () => ({
          delete: async () => { throw new Error('delete exploded'); }
        })
      })
    };
    const driver = new DatabaseQueueDriver(null, { db: mockDb });
    let completedWith;
    await dbDriverOps(driver).handleSuccess({
      dbId: 5,
      jobName: 'DeleteFailJob',
      onComplete: (v) => { completedWith = v; }
    }, 3);
    assert.equal(completedWith, false);
    await driver.close();
  });

  it('DatabaseQueueDriver resolves requeued when no worker can spawn for a reserved job', async () => {
    const updates = [];
    const mockDb = {
      driverName: 'sqlite',
      table: () => ({
        where: () => ({
          update: async (vals) => { updates.push(vals); return 1; }
        })
      })
    };
    const driver = new DatabaseQueueDriver(null, { db: mockDb, maxWorkers: 0 });
    const outcome = await new Promise((resolve) => {
      dbDriverOps(driver).runReservedJob({
        id: 7,
        attempts: 1,
        queue: 'default',
        payload: JSON.stringify({ jobName: 'RequeueJob', payload: {}, options: {} })
      }, resolve);
    });
    assert.equal(outcome, 'requeued');
    assert.equal(updates.length, 1);
    assert.equal(updates[0].reserved_at, null);
    await driver.close();
  });

  it('WorkerPool guards numeric config against NaN and negatives', () => {
    const bad = new WorkerPool(null, { maxWorkers: 'abc', timeout: 'abc', bootstrapTimeout: '', shutdownTimeout: -5 });
    assert.equal(bad.maxWorkers, 4);
    assert.equal(bad.defaultTimeout, 60000);
    assert.equal(bad.bootstrapTimeout, 30000);
    assert.equal(bad.shutdownTimeout, 30000);

    const zero = new WorkerPool(null, { maxWorkers: 0 });
    assert.equal(zero.maxWorkers, 0);

    const negative = new WorkerPool(null, { maxWorkers: -3 });
    assert.equal(negative.maxWorkers, 4);

    negative.maxWorkers = 'abc';
    assert.equal(negative.maxWorkers, 4);
  });

  it('all three drivers conform on class tries and backoff', async () => {
    async function runDriver(kind) {
      const root = fs.mkdtempSync(path.join(tmpDir, `${kind}-`));
      const jobsDir = path.join(root, 'jobs');
      fs.mkdirSync(jobsDir, { recursive: true });
      const attemptsFile = path.join(root, 'attempts.txt');
      fs.writeFileSync(
        path.join(jobsDir, 'AlwaysFailJob.js'),
        `import fs from 'fs';
         export default class AlwaysFailJob {
           tries = 2;
           backoff = 20;
           async handle() {
             fs.appendFileSync(${JSON.stringify(attemptsFile)}, 'x\\n');
             throw new Error('always fails');
           }
         }`
      );

      if (kind === 'sync') {
        const driver = new SyncQueueDriver({ basePath: root });
        assert.equal(await driver.dispatch('AlwaysFailJob', {}), false);
        await driver.close();
        return fs.readFileSync(attemptsFile, 'utf8').split('\n').filter(Boolean).length;
      }

      if (kind === 'memory') {
        const driver = new MemoryQueueDriver({ basePath: root }, { logger: silentLogger() });
        let failedSeen = false;
        driver.on('job:failed', () => { failedSeen = true; });
        driver.dispatch('AlwaysFailJob', {});
        // polling wait keeps ref'd timers pending while the unref'd worker pool runs, matching the pattern used across queue tests
        const start = Date.now();
        while (Date.now() - start < 8000 && !failedSeen) {
          await new Promise(r => setTimeout(r, 25));
        }
        assert.equal(failedSeen, true, 'memory driver must emit job:failed after class tries');
        await driver.close();
        return fs.readFileSync(attemptsFile, 'utf8').split('\n').filter(Boolean).length;
      }

      Config.register('database', { driver: 'sqlite', database: path.join(root, 'queue.sqlite') });
      const db = new Database();
      const driver = new DatabaseQueueDriver({ basePath: root, db }, { db, pollInterval: 100 });
      try {
        driver.start();
        await driver.dispatch('AlwaysFailJob', {});
        const start = Date.now();
        while (Date.now() - start < 8000) {
          if (await db.table('failed_jobs').count() >= 1) break;
          await new Promise(r => setTimeout(r, 50));
        }
        assert.equal(await db.table('failed_jobs').count(), 1);
        return fs.readFileSync(attemptsFile, 'utf8').split('\n').filter(Boolean).length;
      } finally {
        await driver.close();
        await db.close();
      }
    }

    for (const kind of ['sync', 'memory', 'database']) {
      assert.equal(await runDriver(kind), 2, `${kind} driver must attempt exactly class tries times`);
    }
  });

  it('MemoryQueueDriver relay survives worker dispatched jobs with invalid delays', async () => {
    const errors = [];
    const logger = { info() {}, warn() {}, error: (m) => errors.push(String(m)), debug() {} };
    const driver = new MemoryQueueDriver({ basePath: tmpDir }, { logger });
    const fakeWorker = new EventEmitter();
    fakeWorker.threadId = 999;
    fakeWorker.ref = () => {};
    fakeWorker.unref = () => {};
    fakeWorker.postMessage = () => {};
    fakeWorker.terminate = async () => 1;
    memoryDriverOps(driver).setupWorkerEvents(fakeWorker);

    fakeWorker.emit('message', {
      __dfw_job: true,
      action: 'dispatch',
      jobName: 'RelayedBadDelayJob',
      payload: {},
      options: { delay: 3000000 }
    });

    assert.ok(errors.some((m) => m.includes('worker dispatch error') && m.includes('RelayedBadDelayJob')));
    assert.equal(driver.jobsQueue.length, 0);
    await driver.close();
  });

  it('DatabaseQueueDriver concurrent rollback callers await the single in flight update', async () => {
    let releaseUpdate;
    let updateCalls = 0;
    const gate = new Promise((resolve) => { releaseUpdate = resolve; });
    const mockDb = {
      driverName: 'sqlite',
      table: () => ({
        where: () => ({
          update: async () => { updateCalls++; await gate; return 1; }
        })
      })
    };
    const driver = new DatabaseQueueDriver(null, { db: mockDb });
    const closePromise = driver.close();

    const completions = [];
    const makeJobInfo = () => ({
      dbId: 9,
      queue: 'default',
      rawPayload: '{}',
      jobName: 'ConcurrentRollbackJob',
      payload: {},
      options: { retry: 1 },
      attempts: 2,
      onComplete: (v) => completions.push(v)
    });
    const first = dbDriverOps(driver).handleJobFailure(makeJobInfo(), new Error('interrupted'));
    const second = dbDriverOps(driver).handleJobFailure(makeJobInfo(), new Error('interrupted'));
    assert.equal(updateCalls, 1, 'both callers share one rollback update');
    assert.deepEqual(completions, [], 'neither caller completes before the update lands');

    releaseUpdate();
    await Promise.all([first, second]);
    assert.deepEqual(completions, ['requeued', 'requeued']);
    await closePromise;
  });

  it('DatabaseQueueDriver redacts secrets at depth in stored failed payloads', async () => {
    const dbPath = path.join(tmpDir, 'deep-redact.sqlite');
    Config.register('database', { driver: 'sqlite', database: dbPath });
    const db = new Database();
    const driver = new DatabaseQueueDriver({ basePath: tmpDir, db }, { db, pollInterval: 60000 });
    try {
      const deepPayload = { a: { b: { c: { d: { e: { password: 'deepsecret', keep: 'deepkeep' } } } } } };
      await driver.dispatch('DeepSecretJob', deepPayload, { retry: 1 });
      const reserved = await dbDriverOps(driver).reserveJob();
      await dbDriverOps(driver).handleJobFailure({
        dbId: reserved.id,
        queue: reserved.queue,
        rawPayload: reserved.payload,
        jobName: 'DeepSecretJob',
        payload: deepPayload,
        options: { retry: 1 },
        attempts: 1
      }, new Error('boom'));

      const failedRows = await db.table('failed_jobs').get();
      assert.equal(failedRows.length, 1);
      assert.ok(!failedRows[0].payload.includes('deepsecret'), 'deep secret must not persist');
      assert.ok(failedRows[0].payload.includes('deepkeep'), 'deep non secret values survive');
    } finally {
      await driver.close();
      await db.close();
    }
  });

  it('DatabaseQueueDriver records failed jobs when transaction is the base Driver no-op', async () => {
    const calls = [];
    const baseDriver = Object.create(DriverBase.prototype);
    const mockDb = {
      driverName: 'custom',
      driver: baseDriver,
      transaction: async () => {},
      table: (name) => ({
        insert: async (record) => { calls.push(`insert:${name}`); return 1; },
        where: () => ({
          delete: async () => { calls.push(`delete:${name}`); return 1; }
        })
      })
    };
    const driver = new DatabaseQueueDriver(null, { db: mockDb });
    const failures = [];
    driver.on('job:failed', (e) => failures.push(e));

    await dbDriverOps(driver).handleJobFailure({
      dbId: 3,
      queue: 'default',
      rawPayload: JSON.stringify({ jobName: 'BaseTxJob', payload: { token: 'toksecret' }, options: {} }),
      jobName: 'BaseTxJob',
      payload: { token: 'toksecret' },
      options: { retry: 1 },
      attempts: 1
    }, new Error('boom'));

    assert.deepEqual([...calls].sort(), ['delete:jobs', 'insert:failed_jobs'], 'insert-first fallback runs when transaction is a no-op stub');
    assert.equal(failures.length, 1);
    await driver.close();
  });

  it('resolveQueueConfig treats empty strings as unset', () => {
    Config.register('queue', { driver: '', maxWorkers: '' });
    Config.register('app', { basePath: tmpDir, env: 'testing', key: 'testkey', queue: { driver: 'database', maxWorkers: 7 } });
    assert.equal(resolveQueueConfig('driver', 'memory'), 'database');
    assert.equal(resolveQueueConfig('maxWorkers'), 7);

    Config.register('queue', { driver: '' });
    Config.register('app', { basePath: tmpDir, env: 'testing', key: 'testkey' });
    assert.equal(resolveQueueConfig('driver', 'memory'), 'memory');

    const q = new Queue(null, {});
    assert.equal(q.driverName, 'memory');
    q.close();
  });

  it('DatabaseQueueDriver completes rescheduled for retry and requeued without a db', async () => {
    const { default: QueueWorkCommand } = await import('../console/commands/QueueWorkCommand.js');
    assert.equal(QueueWorkCommand.onceExitCode('rescheduled'), 1);

    const mockDb = {
      driverName: 'sqlite',
      table: () => ({
        where: () => ({
          update: async () => 1
        })
      })
    };
    const retryDriver = new DatabaseQueueDriver(null, { db: mockDb });
    let retryOutcome;
    await dbDriverOps(retryDriver).handleJobFailure({
      dbId: 11,
      queue: 'default',
      rawPayload: '{}',
      jobName: 'RetryOutcomeJob',
      payload: {},
      options: { retry: 3, backoff: 5 },
      attempts: 1,
      onComplete: (v) => { retryOutcome = v; }
    }, new Error('transient'));
    assert.equal(retryOutcome, 'rescheduled');
    await retryDriver.close();

    const prevActiveApp = getActiveApp();
    clearActiveApp();
    try {
      const noDbDriver = new DatabaseQueueDriver(null, {});
      let noDbOutcome;
      await dbDriverOps(noDbDriver).handleJobFailure({
        dbId: 12,
        queue: 'default',
        rawPayload: '{}',
        jobName: 'NoDbJob',
        payload: {},
        options: {},
        attempts: 1,
        onComplete: (v) => { noDbOutcome = v; }
      }, new Error('transient'));
      assert.equal(noDbOutcome, 'requeued');
      await noDbDriver.close();
    } finally {
      if (prevActiveApp) setActiveApp(prevActiveApp);
    }
  });

  it('leaves tableChecked false when ensureTable encounters database connection error', async () => {
    const brokenDb = {
      driverName: 'sqlite',
      query: async () => {
        throw new Error('connect ECONNREFUSED 127.0.0.1:5432');
      }
    };
    const driver = new DatabaseQueueDriver(null, { db: brokenDb });
    await driver.ensureTable();
    assert.equal(dbDriverOps(driver).getTableChecked(), false);
    await driver.close();
  });

  it('SyncQueueDriver does not re execute a job whose job:completed listener throws', async () => {
    const jobsDir = writeJob('CompletedThrowJob', `export default class CompletedThrowJob {
  async handle() { CompletedThrowJob.attempts++; }
}
CompletedThrowJob.attempts = 0;`);

    const driver = new SyncQueueDriver({ basePath: tmpDir }, { logger: silentLogger() });
    const failed = [];
    driver.on('job:completed', () => { throw new Error('listener boom'); });
    driver.on('job:failed', (e) => failed.push(e));

    const res = await driver.dispatch('CompletedThrowJob', {}, { retry: 3, backoff: 1 });
    assert.equal(res, true);
    const { default: CompletedThrowJob } = await import(path.join(jobsDir, 'CompletedThrowJob.js'));
    assert.equal(CompletedThrowJob.attempts, 1);
    assert.equal(failed.length, 0);
    await driver.close();
  });

  it('SyncQueueDriver retries after a throwing job:retry listener', async () => {
    const jobsDir = writeJob('RetryThrowJob', `export default class RetryThrowJob {
  async handle() {
    RetryThrowJob.attempts++;
    if (RetryThrowJob.attempts < 2) throw new Error('transient');
  }
}
RetryThrowJob.attempts = 0;`);

    const driver = new SyncQueueDriver({ basePath: tmpDir }, { logger: silentLogger() });
    driver.on('job:retry', () => { throw new Error('retry listener boom'); });

    const res = await driver.dispatch('RetryThrowJob', {}, { retry: 2, backoff: 1 });
    assert.equal(res, true);
    const { default: RetryThrowJob } = await import(path.join(jobsDir, 'RetryThrowJob.js'));
    assert.equal(RetryThrowJob.attempts, 2);
    await driver.close();
  });

  it('MemoryQueueDriver releases the worker and drains queued jobs when job:completed throws', async () => {
    const sent = [];
    const driver = new MemoryQueueDriver(null, { maxWorkers: 1, logger: silentLogger() });
    const worker = makeFakeWorker((msg) => sent.push(msg));
    driver.pool.createWorker = () => worker;

    driver.on('job:completed', () => { throw new Error('completed boom'); });
    driver.jobsQueue.push({ jobName: 'SecondJob', payload: {} });

    assert.equal(driver.dispatch('FirstJob', {}), true);
    assert.equal(sent.length, 1, 'queued job is sent before the new dispatch behind it');
    assert.equal(sent[0].jobName, 'SecondJob');
    assert.equal(driver.jobsQueue.length, 1);
    assert.equal(driver.jobsQueue[0].jobName, 'FirstJob');

    worker.emit('message', { success: true, jobName: 'SecondJob', duration: 5 });

    assert.equal(driver.idleWorkers.includes(worker), false, 'released worker was immediately reacquired for the queued job');
    assert.equal(sent.length, 2, 'queued job drained after completion');
    assert.equal(sent[1].jobName, 'FirstJob');
    await driver.close(20);
  });

  it('MemoryQueueDriver keeps the retry timer when job:retry throws', async () => {
    const driver = new MemoryQueueDriver(null, { maxWorkers: 1, logger: silentLogger() });
    driver.on('job:retry', () => { throw new Error('retry boom'); });

    memoryDriverOps(driver).handleFailure(
      { jobName: 'RetryKeepJob', payload: { id: 1 }, options: { tries: 3, attempt: 1, backoff: 60000 } },
      new Error('transient')
    );

    assert.equal(memoryDriverOps(driver).getPendingRetries().size, 1);
    await driver.close(20);
  });

  it('MemoryQueueDriver drains queued jobs when maxWorkers is raised on the driver', async () => {
    const sent = [];
    const driver = new MemoryQueueDriver(null, { maxWorkers: 0, logger: silentLogger() });
    driver.pool.createWorker = () => makeFakeWorker((msg) => sent.push(msg));

    assert.equal(driver.dispatch('StrandedJob', {}), true);
    assert.equal(driver.jobsQueue.length, 1);
    assert.equal(sent.length, 0);

    driver.maxWorkers = 1;
    assert.equal(driver.jobsQueue.length, 0);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].jobName, 'StrandedJob');
    await driver.close(20);
  });

  it('MemoryQueueDriver does not let a new dispatch jump ahead of queued jobs', async () => {
    const sent = [];
    const driver = new MemoryQueueDriver(null, { maxWorkers: 0, logger: silentLogger() });
    driver.pool.createWorker = () => makeFakeWorker((msg) => sent.push(msg));

    driver.dispatch('FirstJob', {});
    driver.pool.maxWorkers = 1;
    driver.dispatch('SecondJob', {});

    assert.equal(sent.length, 1);
    assert.equal(sent[0].jobName, 'FirstJob');
    assert.equal(driver.jobsQueue.length, 1);
    assert.equal(driver.jobsQueue[0].jobName, 'SecondJob');
    await driver.close(20);
  });

  it('WorkerPool does not hand out idle workers above a shrunken limit', () => {
    const pool = new WorkerPool(null, { maxWorkers: 4, logger: silentLogger() });
    const idles = [makeFakeWorker(), makeFakeWorker(), makeFakeWorker()];
    pool.idleWorkers.push(...idles);
    pool.maxWorkers = 1;

    assert.ok(pool.acquireWorker());
    assert.equal(pool.acquireWorker(), null);
    assert.equal(pool.idleWorkers.length, 2);
  });

  it('DatabaseQueueDriver keeps the process alive polling without any other handle', async () => {
    const driverUrl = new URL('../core/queue/drivers/DatabaseQueueDriver.js', import.meta.url).href;
    const script = `
      import DatabaseQueueDriver from ${JSON.stringify(driverUrl)};
      let polls = 0;
      const db = { driverName: 'sqlite', query: async () => { polls++; return []; } };
      const logger = { info() {}, warn() {}, error() {}, debug() {} };
      const driver = new DatabaseQueueDriver(null, { db, worker: true, pollInterval: 20, logger });
      const timer = setInterval(() => {
        if (polls >= 2) {
          clearInterval(timer);
          console.log('polls:' + polls);
          driver.close().then(() => process.exit(0));
        }
      }, 10);
    `;
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', script], { timeout: 10000 });
    assert.match(stdout, /polls:[1-9]/);
  });

  it('DatabaseQueueDriver awaits the reservation rollback before completing requeued with no worker', async () => {
    const events = [];
    let releaseUpdate;
    const gate = new Promise((resolve) => { releaseUpdate = resolve; });
    const updates = [];
    const mockDb = {
      driverName: 'sqlite',
      table: () => ({
        where: () => ({
          update: async (vals) => {
            await gate;
            updates.push(vals);
            events.push('rollback landed');
            return 1;
          }
        })
      })
    };
    const driver = new DatabaseQueueDriver(null, { db: mockDb, maxWorkers: 0, logger: silentLogger() });

    let settled = false;
    const runPromise = driver[SYM_RUN_RESERVED_JOB_ASYNC]({
      id: 7,
      attempts: 1,
      queue: 'default',
      payload: JSON.stringify({ jobName: 'RequeueJob', payload: {}, options: {} })
    }).then((outcome) => {
      settled = true;
      events.push(`completed ${outcome}`);
      return outcome;
    });

    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(settled, false, 'completion waits for the gated rollback update');
    assert.equal(updates.length, 0);

    releaseUpdate();
    const outcome = await runPromise;
    assert.equal(outcome, 'requeued');
    assert.deepEqual(updates, [{ reserved_at: null, attempts: 0 }]);
    assert.deepEqual(events, ['rollback landed', 'completed requeued']);
    await driver.close();
  });

  it('DatabaseQueueDriver re-executes the rollback on a sequential rollback with the same key', async () => {
    const updates = [];
    const mockDb = {
      driverName: 'sqlite',
      table: () => ({
        where: () => ({
          update: async (vals) => { updates.push(vals); return 1; }
        })
      })
    };
    const driver = new DatabaseQueueDriver(null, { db: mockDb, maxWorkers: 0, logger: silentLogger() });
    const jobRow = {
      id: 7,
      attempts: 1,
      queue: 'default',
      payload: JSON.stringify({ jobName: 'RequeueJob', payload: {}, options: {} })
    };

    assert.equal(await driver[SYM_RUN_RESERVED_JOB_ASYNC](jobRow), 'requeued');
    assert.equal(await driver[SYM_RUN_RESERVED_JOB_ASYNC](jobRow), 'requeued');
    assert.deepEqual(updates, [
      { reserved_at: null, attempts: 0 },
      { reserved_at: null, attempts: 0 }
    ]);
    await driver.close();
  });

  it('DatabaseQueueDriver shares one rollback update between concurrent calls with the same key', async () => {
    let releaseUpdate;
    const gate = new Promise((resolve) => { releaseUpdate = resolve; });
    const updates = [];
    const mockDb = {
      driverName: 'sqlite',
      table: () => ({
        where: () => ({
          update: async (vals) => {
            await gate;
            updates.push(vals);
            return 1;
          }
        })
      })
    };
    const driver = new DatabaseQueueDriver(null, { db: mockDb, maxWorkers: 0, logger: silentLogger() });
    const jobRow = {
      id: 7,
      attempts: 1,
      queue: 'default',
      payload: JSON.stringify({ jobName: 'RequeueJob', payload: {}, options: {} })
    };

    const first = driver[SYM_RUN_RESERVED_JOB_ASYNC](jobRow);
    const second = driver[SYM_RUN_RESERVED_JOB_ASYNC](jobRow);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(updates.length, 0);

    releaseUpdate();
    assert.deepEqual(await Promise.all([first, second]), ['requeued', 'requeued']);
    assert.deepEqual(updates, [{ reserved_at: null, attempts: 0 }]);
    await driver.close();
  });
});
