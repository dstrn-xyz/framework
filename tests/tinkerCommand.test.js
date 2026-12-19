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
import TinkerCommand from '../console/commands/TinkerCommand.js';
import { getActiveApp, tinkerOps } from './_internals.js';

let tmpDir;
let originalCwd;

function setup() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-tinker-'));
  originalCwd = process.cwd();
  process.chdir(tmpDir);
}

async function teardown() {
  const active = getActiveApp();
  if (active) {
    try { await active.close(); } catch (e) {}
  }
  await new Promise(r => setTimeout(r, 60));
  process.chdir(originalCwd);
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (e) {}
}

function run(cmd, args) {
  const logs = [];
  const origLog = console.log;
  const origError = console.error;
  console.log = (...a) => logs.push(a.join(' '));
  console.error = (...a) => logs.push(a.join(' '));

  return cmd.handle(args).then(
    (code) => {
      console.log = origLog;
      console.error = origError;
      return { exitCodes: [typeof code === 'number' ? code : 0], logs };
    },
    (err) => {
      console.log = origLog;
      console.error = origError;
      throw err;
    }
  );
}

describe('TinkerCommand inline code execution', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('has valid signature and description', () => {
    const cmd = new TinkerCommand();
    assert.ok(cmd.signature.includes('tinker'));
    assert.ok(cmd.signature.includes('--execute='));
    assert.ok(cmd.description.length > 0);
  });

  it('evaluates inline expression positional argument', async () => {
    const cmd = new TinkerCommand();
    const result = await run(cmd, ['1 + 2']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('3')));
  });

  it('evaluates inline code with --execute flag', async () => {
    const cmd = new TinkerCommand();
    const result = await run(cmd, ['--execute="hello" + " world"']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('hello world')));
  });

  it('evaluates inline code with -e flag', async () => {
    const cmd = new TinkerCommand();
    const result = await run(cmd, ['-e', '2 * 21']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('42')));
  });

  it('evaluates inline code with -e= syntax', async () => {
    const cmd = new TinkerCommand();
    const result = await run(cmd, ['-e=100 / 2']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('50')));
  });

  it('supports top-level await in expression', async () => {
    const cmd = new TinkerCommand();
    const result = await run(cmd, ['await Promise.resolve("async result")']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('async result')));
  });

  it('supports multi-statement code with explicit return', async () => {
    const cmd = new TinkerCommand();
    const result = await run(cmd, ['const a = 10; const b = 20; return a + b;']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('30')));
  });

  it('prints the result when execute code ends with a semicolon', async () => {
    const result = await run(new TinkerCommand(), ['--execute=1+1;']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('2')));
  });

  it('prints the result for positional code ending with a semicolon', async () => {
    const result = await run(new TinkerCommand(), ['1 + 2;']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('3')));
  });

  it('prints the last expression of multi statement code ending with a semicolon', async () => {
    const result = await run(new TinkerCommand(), ['--execute=const a = 10; a + 1;']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('11')));
  });

  it('prints an undefined marker for execute code with no value', async () => {
    const result = await run(new TinkerCommand(), ['--execute=const unused = 1;']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('undefined')));
  });

  it('still exits 1 when execute code throws', async () => {
    const result = await run(new TinkerCommand(), ['--execute=throw new Error("boom");']);
    assert.deepEqual(result.exitCodes, [1]);
    assert.ok(result.logs.some(l => l.includes('boom')));
  });

  it('preloads models into global scope', async () => {
    fs.mkdirSync(path.join(tmpDir, 'models'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'models', 'User.js'),
      'export default class User { static count() { return 77; } }'
    );

    const cmd = new TinkerCommand();
    const result = await run(cmd, ['User.count()']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.ok(result.logs.some(l => l.includes('77')));
  });

  it('does not log when return value is undefined', async () => {
    const cmd = new TinkerCommand();
    const result = await run(cmd, ['const unused = 1;']);
    assert.deepEqual(result.exitCodes, [0]);
    assert.equal(result.logs.length, 0);
  });

  it('exits with 1 when executed code throws error', async () => {
    const cmd = new TinkerCommand();
    const result = await run(cmd, ['throw new Error("test error");']);
    assert.deepEqual(result.exitCodes, [1]);
    assert.ok(result.logs.some(l => l.includes('test error')));
  });

  it('returns null for code extraction when -e or --execute is passed without value', () => {
    const cmd = new TinkerCommand();
    assert.equal(tinkerOps(cmd).extractCode(['-e']), null);
    assert.equal(tinkerOps(cmd).extractCode(['--execute']), null);
  });

  it('instantiates app with watcher and queue disabled', async () => {
    const cmd = new TinkerCommand();
    await tinkerOps(cmd).bootstrapApp();
    const app = getActiveApp();
    assert.ok(app);
    assert.equal(app._watcher, undefined);
    assert.equal(app.queue, null);
    await app.close();
  });

  it('does not set IS_WORKER_THREAD environment variable in handle', async () => {
    delete process.env.IS_WORKER_THREAD;
    const cmd = new TinkerCommand();
    await run(cmd, ['1 + 1']);
    assert.equal(process.env.IS_WORKER_THREAD, undefined);
  });

  it('preloads non global framework exports and project factories', async () => {
    fs.mkdirSync(path.join(tmpDir, 'database', 'factories'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'database', 'factories', 'ItemFactory.js'),
      'export default class ItemFactory { static label() { return "item factory"; } }'
    );

    const cmd = new TinkerCommand();
    const result = await run(cmd, ['[typeof Model, typeof Schema, typeof Hash, typeof Paginator, typeof Factory, typeof fake, ItemFactory.label()]']);
    assert.deepEqual(result.exitCodes, [0]);
    const joined = result.logs.join(' ');
    assert.ok(joined.includes('function'));
    assert.ok(joined.includes('object'));
    assert.ok(joined.includes('item factory'));
  });

  it('completes dot commands, globals, model static methods, and facade methods', async () => {
    fs.mkdirSync(path.join(tmpDir, 'models'), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, 'models', 'Widget.js'),
      'export default class Widget { static tableName() { return "widgets"; } }'
    );

    const cmd = new TinkerCommand();
    const ops = tinkerOps(cmd);
    await ops.bootstrapApp();
    await ops.preloadFramework();
    await ops.loadModels();

    const [dotHits] = ops.completer('.mo');
    assert.ok(dotHits.includes('.models'));

    const [globalHits] = ops.completer('Wid');
    assert.ok(globalHits.includes('Widget'));

    const [modelHits] = ops.completer('Widget.fa');
    assert.ok(modelHits.includes('factory'));

    const [facadeHits] = ops.completer('DB.tr');
    assert.ok(facadeHits.includes('transaction'));

    const [factoryHits] = ops.completer('Factory.cr');
    assert.ok(factoryHits.includes('create'));

    const [fakeHits] = ops.completer('fake.uu');
    assert.ok(fakeHits.includes('uuid'));
  });
});
