/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import testReporter from '../core/testing/TestReporter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function childTestEnv(overrides = {}) {
  const env = { ...process.env, ...overrides };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

async function collectEvents(events) {
  async function* source() {
    for (const event of events) yield event;
  }
  let output = '';
  for await (const line of testReporter(source())) {
    output += line;
  }
  return output;
}

describe('test reporter suite failures', () => {
  it('counts and prints a suite level failure and suppresses its test pass lines', async () => {
    const output = await collectEvents([
      { type: 'test:enqueue', data: { name: 'my suite', nesting: 0 } },
      { type: 'test:enqueue', data: { name: 'child one', nesting: 1 } },
      { type: 'test:enqueue', data: { name: 'child two', nesting: 1 } },
      { type: 'test:start', data: { name: 'my suite' } },
      { type: 'test:fail', data: { name: 'my suite', details: { duration_ms: 1, error: new Error('before hook exploded') } } },
      { type: 'test:pass', data: { name: 'child one', details: { duration_ms: 1 } } },
      { type: 'test:pass', data: { name: 'child two', details: { duration_ms: 1 } } },
      { type: 'test:pass', data: { name: 'outside test', details: { duration_ms: 1 } } }
    ]);
    assert.ok(output.includes('FAIL'), output);
    assert.ok(output.includes('before hook exploded'), output);
    assert.ok(output.includes('1 failed'), output);
    assert.ok(output.includes('ERROR'), output);
    assert.ok(!output.includes('child one'), output);
    assert.ok(!output.includes('child two'), output);
    assert.ok(output.includes('outside test'), output);
  });

  it('suppresses passes of tests inside a failed nested suite', async () => {
    const output = await collectEvents([
      { type: 'test:enqueue', data: { name: 'outer suite', nesting: 0 } },
      { type: 'test:enqueue', data: { name: 'inner suite', nesting: 1 } },
      { type: 'test:enqueue', data: { name: 'inner test', nesting: 2 } },
      { type: 'test:start', data: { name: 'outer suite' } },
      { type: 'test:start', data: { name: 'inner suite' } },
      { type: 'test:fail', data: { name: 'inner suite', details: { duration_ms: 1, error: new Error('inner before exploded') } } },
      { type: 'test:pass', data: { name: 'inner test', details: { duration_ms: 1 } } }
    ]);
    assert.ok(output.includes('inner before exploded'), output);
    assert.ok(!output.includes('PASS'), output);
    assert.ok(!output.includes('inner test'), output);
    assert.ok(output.includes('ERROR'), output);
  });

  it('still prints child passes and the ok badge when the suite passes', async () => {
    const output = await collectEvents([
      { type: 'test:enqueue', data: { name: 'ok suite', nesting: 0 } },
      { type: 'test:enqueue', data: { name: 'good child', nesting: 1 } },
      { type: 'test:start', data: { name: 'ok suite' } },
      { type: 'test:pass', data: { name: 'good child', details: { duration_ms: 1 } } },
      { type: 'test:pass', data: { name: 'ok suite', details: { duration_ms: 2 } } }
    ]);
    assert.ok(output.includes('good child'), output);
    assert.ok(output.includes('1 passed'), output);
    assert.ok(output.includes('OK'), output);
    assert.ok(!output.includes('FAIL'), output);
  });
});

describe('test.only without a callback mirrors test', () => {
  it('registers only tests with and without callbacks in a subprocess', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-only-test-'));
    try {
      const contextUrl = new URL('../core/testing/TestContext.js', import.meta.url).href;
      const script = [
        `import { test } from ${JSON.stringify(contextUrl)};`,
        "test.only('lonely only without callback');",
        "test.only('only with callback', () => {});"
      ].join('\n');
      const file = path.join(tmp, 'only.test.js');
      fs.writeFileSync(file, script);
      const res = spawnSync(process.execPath, ['--test', file], { encoding: 'utf8', timeout: 30000, env: childTestEnv() });
      const output = `${res.stdout || ''}${res.stderr || ''}`;
      assert.equal(res.status, 0, output);
      assert.ok(output.includes('lonely only without callback'), output);
      assert.ok(output.includes('only with callback'), output);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('test callback type guard', () => {
  it('throws on a non function callback or second argument in a subprocess', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-callback-guard-'));
    try {
      const contextUrl = new URL('../core/testing/TestContext.js', import.meta.url).href;
      const script = [
        `import { test } from ${JSON.stringify(contextUrl)};`,
        "try { test('bad callback', {}, 42); console.log('NO THROW 1'); } catch (err) { console.log('THREW1: ' + err.message); }",
        "try { test('bad second arg', 'nope'); console.log('NO THROW 2'); } catch (err) { console.log('THREW2: ' + err.message); }"
      ].join('\n');
      const file = path.join(tmp, 'guard.mjs');
      fs.writeFileSync(file, script);
      const res = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 30000, env: childTestEnv() });
      const output = `${res.stdout || ''}${res.stderr || ''}`;
      assert.equal(res.status, 0, output);
      assert.ok(output.includes('THREW1: test callback must be a function'), output);
      assert.ok(output.includes('THREW2: test second argument must be an options object or a callback function'), output);
      assert.ok(!output.includes('NO THROW'), output);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('test runner spawn timeout', () => {
  it('passes a quick test file through the runner', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-runner-ok-'));
    try {
      const file = path.join(tmp, 'quick.test.js');
      fs.writeFileSync(file, "import { it } from 'node:test';\nimport assert from 'node:assert/strict';\nit('quick pass', () => { assert.equal(1, 1); });\n");
      const runJs = path.join(__dirname, 'run.js');
      const res = spawnSync(process.execPath, [runJs, file], {
        encoding: 'utf8',
        timeout: 30000,
        env: childTestEnv({ DFRAMEWORK_TEST_TIMEOUT_MS: '10000' })
      });
      const output = `${res.stdout || ''}${res.stderr || ''}`;
      assert.equal(res.status, 0, output);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('bounds a file hung at top level instead of hanging the suite', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-runner-hung-'));
    const pidFile = path.join(tmp, 'hung.pid');
    const logFile = path.join(tmp, 'runner.log');
    let hungPid = null;
    try {
      const file = path.join(tmp, 'hung.test.js');
      const script = [
        "import fs from 'node:fs';",
        `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
        'setInterval(() => {}, 1000);',
        'await new Promise(() => {});'
      ].join('\n');
      fs.writeFileSync(file, script);
      const fd = fs.openSync(logFile, 'w');
      const started = Date.now();
      let res;
      try {
        res = spawnSync(process.execPath, [path.join(__dirname, 'run.js'), file], {
          stdio: ['ignore', fd, fd],
          timeout: 30000,
          env: childTestEnv({ DFRAMEWORK_TEST_TIMEOUT_MS: '1500' })
        });
      } finally {
        fs.closeSync(fd);
      }
      const elapsed = Date.now() - started;
      if (fs.existsSync(pidFile)) {
        hungPid = Number(fs.readFileSync(pidFile, 'utf8'));
      }
      const output = fs.readFileSync(logFile, 'utf8');
      assert.equal(res.status, 1, output);
      assert.ok(output.includes('SIGKILL'), output);
      assert.ok(elapsed < 20000, `runner took ${elapsed}ms to bound the hung file`);
    } finally {
      if (hungPid) {
        try { process.kill(hungPid, 'SIGKILL'); } catch {}
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
