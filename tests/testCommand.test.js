/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import TestCommand from '../console/commands/TestCommand.js';
import Kernel from '../console/Kernel.js';
import Env from '../core/support/Env.js';

describe('test command', () => {
  it('has valid command metadata', () => {
    const cmd = new TestCommand();
    assert.equal(cmd.signature, 'test [target] {--watch : run tests in watch mode} {--only : run only marked tests} {--raw : use standard node test output} {--reporter= : custom test reporter}');
    assert.equal(cmd.description, 'run application tests');
    assert.equal(cmd.group, 'commands');
  });

  it('is registered in kernel commands', () => {
    assert.equal(Kernel.commands['test'], './commands/TestCommand.js');
    assert.equal(Kernel.commands['make:test'], './commands/Generators/MakeTestCommand.js');
  });

  it('parses arguments correctly', () => {
    const cmd = new TestCommand();
    const { options, positional } = cmd.parseCommandArguments(['tests/Feature/UserTest.test.js', '--watch'], {
      booleans: ['watch', 'only']
    });

    assert.equal(options.watch, true);
    assert.equal(positional[0], 'tests/Feature/UserTest.test.js');
  });

  it('formats test reporter output for pass, skip and fail', async () => {
    const reporter = (await import('../core/testing/TestReporter.js')).default;
    async function* source() {
      yield { type: 'test:enqueue', data: { nesting: 0, name: 'suite 1' } };
      yield { type: 'test:start', data: { name: 'suite 1' } };
      yield { type: 'test:pass', data: { name: 'test 1', details: { duration_ms: 5.2 } } };
      yield { type: 'test:pass', data: { name: 'test 2', skip: 'not ready' } };
      yield { type: 'test:fail', data: { name: 'test 3', details: { duration_ms: 2.1, error: new Error('boom') } } };
    }

    const output = [];
    for await (const chunk of reporter(source())) {
      output.push(chunk);
    }
    const combined = output.join('');
    assert.ok(combined.includes('PASS'));
    assert.ok(combined.includes('SKIP'));
    assert.ok(combined.includes('FAIL'));
    assert.ok(combined.includes('1 passed, 1 failed, 1 skipped, 3 total'));
  });

  it('scrubs parent .env loaded keys from the spawned test child env', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-testcmd-env-'));
    const origCwd = process.cwd();
    const origTestContext = process.env.NODE_TEST_CONTEXT;
    try {
      fs.writeFileSync(path.join(tmpDir, '.env'), 'PARENT_ONLY_SECRET=leaked\nSHARED=from_parent\n');
      fs.writeFileSync(path.join(tmpDir, '.env.testing'), 'SHARED=from_testing\n');
      fs.mkdirSync(path.join(tmpDir, 'tests'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, 'tests', 'sample.test.js'),
        `import { it } from 'node:test';
         import fs from 'node:fs';
         it('captures env', () => {
           fs.writeFileSync('marker.json', JSON.stringify({
             parentOnly: process.env.PARENT_ONLY_SECRET ?? null,
             shared: process.env.SHARED ?? null,
             appEnv: process.env.APP_ENV ?? null,
             hostVar: process.env.HOST_ONLY_VAR ?? null
           }));
         });`
      );

      Env.reload(path.join(tmpDir, '.env'));
      assert.equal(process.env.PARENT_ONLY_SECRET, 'leaked');
      process.env.HOST_ONLY_VAR = 'hostvalue';
      // a real cli invocation has no test runner context, and a nested node --test would skip files when it sees one
      delete process.env.NODE_TEST_CONTEXT;

      process.chdir(tmpDir);
      const cmd = new TestCommand();
      cmd.error = () => {};
      const code = await cmd.handle(['--raw']);
      assert.equal(code, 0);

      const marker = JSON.parse(fs.readFileSync(path.join(tmpDir, 'marker.json'), 'utf8'));
      assert.deepEqual(marker, {
        parentOnly: null,
        shared: null,
        appEnv: 'testing',
        hostVar: 'hostvalue'
      });
    } finally {
      Env.reload(path.join(tmpDir, 'does-not-exist.env'));
      delete process.env.HOST_ONLY_VAR;
      if (process.env.NODE_TEST_CONTEXT === undefined && typeof origTestContext === 'string') {
        process.env.NODE_TEST_CONTEXT = origTestContext;
      }
      process.chdir(origCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
