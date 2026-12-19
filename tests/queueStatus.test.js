/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import Config from '../core/support/Config.js';
import Database from '../core/database/Database.js';
import WorkerPool from '../core/queue/WorkerPool.js';
import { getWorkerState } from './_internals.js';
import QueueStatusCommand from '../console/commands/QueueStatusCommand.js';
import { statusFilePath, writeStatusSnapshot } from '../core/queue/RuntimeStatus.js';

describe('QueueStatusCommand', () => {
  let tmpDir;
  let originalCwd;

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-qstat-')));
    originalCwd = process.cwd();
    process.chdir(tmpDir);
    Config.clear();
    Config.register('app', { basePath: tmpDir, env: 'testing' });
  });

  afterEach(() => {
    Config.clear();
    process.chdir(originalCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('reports live worker snapshot and database queue counts in json and table formats', async () => {
    const dbPath = path.join(tmpDir, 'queue.sqlite');
    Config.register('database', { driver: 'sqlite', name: dbPath });
    Config.register('queue', { driver: 'database', maxWorkers: 6 });

    const db = new Database({ driver: 'sqlite', name: dbPath });
    await db.query(`CREATE TABLE jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      queue TEXT NOT NULL,
      payload TEXT NOT NULL,
      attempts INTEGER DEFAULT 0,
      reserved_at INTEGER NULL,
      available_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    )`);
    await db.query(`CREATE TABLE failed_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      queue TEXT NOT NULL,
      payload TEXT NOT NULL,
      exception TEXT NOT NULL,
      failed_at INTEGER NOT NULL
    )`);

    const now = Date.now();
    await db.table('jobs').insert({
      queue: 'default',
      payload: JSON.stringify({ jobName: 'SendWelcomeMail' }),
      attempts: 0,
      reserved_at: null,
      available_at: now - 1000,
      created_at: now - 1000
    });
    await db.table('jobs').insert({
      queue: 'emails',
      payload: JSON.stringify({ jobName: 'RetryDigestJob' }),
      attempts: 2,
      reserved_at: null,
      available_at: now + 15000,
      created_at: now - 5000
    });
    await db.table('jobs').insert({
      queue: 'emails',
      payload: JSON.stringify({ jobName: 'ActiveMailJob' }),
      attempts: 1,
      reserved_at: now,
      available_at: now - 1000,
      created_at: now - 1000
    });
    await db.table('failed_jobs').insert({
      queue: 'default',
      payload: JSON.stringify({ jobName: 'BrokenJob' }),
      exception: 'Error: boom',
      failed_at: now
    });
    await db.close();

    writeStatusSnapshot(statusFilePath(tmpDir, 'queue-status.json'), {
      pid: process.pid,
      driver: 'database',
      maxWorkers: 6,
      activeWorkers: 1,
      idleWorkers: 2,
      activeJobs: ['ActiveMailJob'],
      updatedAt: now
    });

    const cmd = new QueueStatusCommand();
    const logs = [];
    const origLog = console.log;
    console.log = (...a) => logs.push(a.join(' '));
    let jsonCode;
    try {
      jsonCode = await cmd.handle(['--json']);
    } finally {
      console.log = origLog;
    }

    assert.equal(jsonCode, 0);
    const parsed = JSON.parse(logs.join('\n'));
    assert.equal(parsed.driver, 'database');
    assert.equal(parsed.worker.status, 'running');
    assert.equal(parsed.worker.activeWorkers, 1);
    assert.equal(parsed.worker.maxWorkers, 6);
    assert.deepEqual(parsed.totals, { pending: 1, reserved: 1, retrying: 1, failed: 1 });
    assert.equal(parsed.backoffs.length, 1);
    assert.equal(parsed.backoffs[0].jobName, 'RetryDigestJob');

    const tableLogs = [];
    console.log = (...a) => tableLogs.push(a.join(' '));
    let tableCode;
    try {
      tableCode = await cmd.handle(['--queue=emails']);
    } finally {
      console.log = origLog;
    }

    assert.equal(tableCode, 0);
    const output = tableLogs.join('\n');
    assert.ok(output.includes('emails'));
    assert.ok(output.includes('RetryDigestJob'));
  });

  it('marks stale worker pid as offline', async () => {
    Config.register('queue', { driver: 'memory' });
    writeStatusSnapshot(statusFilePath(tmpDir, 'queue-status.json'), {
      pid: 999999,
      driver: 'memory',
      maxWorkers: 4,
      activeWorkers: 2,
      idleWorkers: 0,
      updatedAt: Date.now()
    });

    const cmd = new QueueStatusCommand();
    const logs = [];
    const origLog = console.log;
    console.log = (...a) => logs.push(a.join(' '));
    try {
      await cmd.handle(['--json']);
    } finally {
      console.log = origLog;
    }
    const parsed = JSON.parse(logs.join('\n'));
    assert.equal(parsed.worker.status, 'offline');
    assert.equal(parsed.worker.pid, null);
  });

  it('reports active workers as busy job count rather than total pool size', () => {
    const pool = new WorkerPool(null, { maxWorkers: 4 });
    const dummyWorker1 = {};
    const dummyWorker2 = {};
    getWorkerState(dummyWorker1).currentJobName = null;
    getWorkerState(dummyWorker2).currentJobName = 'SendEmailJob';
    pool.workers.add(dummyWorker1);
    pool.workers.add(dummyWorker2);
    pool.idleWorkers.push(dummyWorker1);

    const status = pool.getStatus();
    assert.equal(status.maxWorkers, 4);
    assert.equal(status.totalWorkers, 2);
    assert.equal(status.idleWorkers, 1);
    assert.equal(status.activeWorkers, 1);
    assert.deepEqual(status.activeJobs, ['SendEmailJob']);
  });
});
