import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import WorkerPool from '../core/queue/WorkerPool.js';
import Queue from '../core/queue/Queue.js';
import Config from '../core/support/Config.js';
import { needsSqliteFlag, sqliteFlagArgs } from '../core/support/SqliteFlag.js';
import { waitFor } from './_wait.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const urlFor = (rel) => pathToFileURL(path.join(root, rel)).href;
const flags = sqliteFlagArgs();

const fakeNodeSource = [
  '#!/usr/bin/env node',
  "const fs = require('node:fs');",
  'fs.writeFileSync(process.env.FAKE_NODE_OUT, JSON.stringify(process.argv.slice(2)));',
  ''
].join('\n');

function probeSource(mode) {
  if (mode === 'serve') {
    return [
      `import ServeCommand from ${JSON.stringify(urlFor('console/commands/ServeCommand.js'))};`,
      `import Config from ${JSON.stringify(urlFor('core/support/Config.js'))};`,
      "Config.register('app', { env: 'local', key: 'test-app-key-minimum-32-chars!!' });",
      'process.execPath = process.env.FAKE_NODE_PATH;',
      'await new ServeCommand().handle([]);',
      ''
    ].join('\n');
  }
  if (mode === 'simulate') {
    return [
      `import SimulateCommand from ${JSON.stringify(urlFor('console/commands/Native/SimulateCommand.js'))};`,
      'process.execPath = process.env.FAKE_NODE_PATH;',
      'let failure = null;',
      "try { await new SimulateCommand().ensureDevServer('http://127.0.0.1:0', { PATH: process.env.PATH || '', FAKE_NODE_OUT: process.env.FAKE_NODE_OUT, DSTRN_PROJECT_PATH: process.env.PROBE_DIR }); }",
      'catch (err) { failure = err; }',
      'process.exit(failure ? 0 : 2);',
      ''
    ].join('\n');
  }
  return [
    `import TestCommand from ${JSON.stringify(urlFor('console/commands/TestCommand.js'))};`,
    'process.execPath = process.env.FAKE_NODE_PATH;',
    "const code = await new TestCommand().handle(['--raw', 'tests/probe.test.js']);",
    'process.exit(code || 0);',
    ''
  ].join('\n');
}

function observeSpawn(mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-sqlite-flag-'));
  try {
    const fakeNode = path.join(dir, 'fake-node');
    fs.writeFileSync(fakeNode, fakeNodeSource);
    fs.chmodSync(fakeNode, 0o755);
    const outPath = path.join(dir, 'argv.json');
    fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tests', 'probe.test.js'), '');
    fs.writeFileSync(path.join(dir, '.env.testing'), 'APP_ENV=testing\n');
    const probePath = path.join(dir, 'probe.mjs');
    fs.writeFileSync(probePath, probeSource(mode));
    const env = { ...process.env, FAKE_NODE_PATH: fakeNode, FAKE_NODE_OUT: outPath, PROBE_DIR: dir };
    delete env.DSTRN_WORKER;
    const result = spawnSync(process.execPath, [probePath], { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
    const detail = result.stderr || result.stdout || (result.error ? result.error.message : '');
    assert.equal(result.status, 0, `spawn probe ${mode} failed with ${detail}`);
    assert.ok(fs.existsSync(outPath), `spawn probe ${mode} recorded no argv`);
    return JSON.parse(fs.readFileSync(outPath, 'utf8'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function assertServeArgv(argv) {
  assert.deepEqual(argv.slice(0, flags.length), flags);
  assert.ok(argv[flags.length].endsWith(path.join('bin', 'cli.js')), `expected entry argv got ${argv[flags.length]}`);
  assert.equal(argv[flags.length + 1], 'serve');
  assert.equal(argv.length, flags.length + 2);
}

describe('sqlite flag spawn wiring', () => {
  it('serve watchdog spawns its child with the gated sqlite flag', () => {
    assertServeArgv(observeSpawn('serve'));
  });

  it('simulate dev server spawns its child with the gated sqlite flag', () => {
    assertServeArgv(observeSpawn('simulate'));
  });

  it('test command spawns its child with the gated sqlite flag', () => {
    const argv = observeSpawn('test');
    assert.deepEqual(argv, [...flags, '--test', 'tests/probe.test.js']);
  });

  it('worker pool job observes the gated flag in worker execArgv and imports node sqlite', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-sqlite-worker-'));
    const hadAppConfig = Config.has('app');
    const previousAppConfig = Config.get('app');
    const logger = { debug() {}, info() {}, warn() {}, error() {} };
    try {
      const jobsDir = path.join(dir, 'jobs');
      fs.mkdirSync(jobsDir, { recursive: true });
      const outPath = path.join(jobsDir, 'result.json');
      const jobSource = [
        "import fs from 'fs';",
        'export default class SqliteProbeJob {',
        '  async handle() {',
        "    let sqliteImport = 'ok';",
        "    try { await import('node:sqlite'); } catch (err) { sqliteImport = String((err && err.code) || (err && err.message) || err); }",
        `    fs.writeFileSync(${JSON.stringify(outPath)}, JSON.stringify({ execArgv: process.execArgv, sqliteImport }));`,
        '  }',
        '}',
        ''
      ].join('\n');
      fs.writeFileSync(path.join(jobsDir, 'SqliteProbeJob.js'), jobSource);
      Config.register('app', { basePath: dir });
      const queue = new Queue(null, { logger });
      try {
        queue.dispatch('SqliteProbeJob', {});
        const done = await waitFor(() => fs.existsSync(outPath), 15000, 25);
        assert.ok(done, 'sqlite probe job did not complete');
      } finally {
        await queue.close();
      }
      const data = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      assert.equal(data.sqliteImport, 'ok');
      if (needsSqliteFlag()) {
        assert.ok(data.execArgv.includes('--experimental-sqlite'), `expected gated flag in worker execArgv got ${data.execArgv.join(' ')}`);
      }
    } finally {
      // config has no single namespace delete so an absent namespace is restored as undefined which reads back as absent
      Config.register('app', hadAppConfig ? previousAppConfig : undefined);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('worker pool creates a bootable worker under the current execArgv decision', async () => {
    const pool = new WorkerPool(null, { maxWorkers: 1 });
    const worker = pool.createWorker();
    assert.ok(worker);
    assert.ok(worker.threadId > 0);
    await worker.terminate();
  });
});
