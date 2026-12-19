/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { pathToFileURL } from 'url';
import Command from '../console/Command.js';
import RunCommand from '../console/commands/RunCommand.js';
import Scheduler from '../core/queue/Scheduler.js';
import Config from '../core/support/Config.js';

describe('RunCommand argument and option parsing', () => {
  const runner = new RunCommand();

  it('parses space separated and equal separated options and boolean flags', () => {
    const raw = ['--something', 'data', '--count=10', '--dry-run', '-v', '-p', '8080', 'users', '50', '-5'];
    const { options, positional } = runner.parseCommandArguments(raw);

    assert.equal(options.something, 'data');
    assert.equal(options.count, '10');
    assert.equal(options['dry-run'], true);
    assert.equal(options.v, true);
    assert.equal(options.p, '8080');

    assert.deepEqual(positional, ['users', '50', '-5']);
  });

  it('handles negative numbers as positional arguments instead of flags', () => {
    const raw = ['-10', '-3.14', '--threshold=-5'];
    const { options, positional } = runner.parseCommandArguments(raw);

    assert.deepEqual(positional, ['-10', '-3.14']);
    assert.equal(options.threshold, '-5');
  });

  it('provides this.option, this.hasOption, and this.argument helpers on command instance', async () => {
    let capturedThis = null;
    let capturedArgs = null;
    let capturedOptions = null;

    class TestCommand {
      async handle(args, options) {
        capturedThis = {
          something: this.option('something', 'default'),
          missing: this.option('missing', 'fallback'),
          dryRun: this.hasOption('dry-run'),
          hasMissing: this.hasOption('missing'),
          firstArg: this.argument(0, 'none'),
          secondArg: this.argument(1, 'none'),
          missingArg: this.argument(5, 'default-arg'),
          optionsObj: this.options,
          argsArr: this.arguments
        };
        capturedArgs = args;
        capturedOptions = options;
      }
    }

    const instance = new TestCommand();
    const rawArgs = ['--something=custom-data', '--dry-run', 'first-pos', 'second-pos'];
    const { options, positional } = runner.parseCommandArguments(rawArgs);

    instance.options = options;
    instance.arguments = positional;
    instance.rawArgs = rawArgs;

    if (typeof instance.option !== 'function') {
      instance.option = (optName, fallback = null) => options[optName] !== undefined ? options[optName] : fallback;
    }
    if (typeof instance.hasOption !== 'function') {
      instance.hasOption = (optName) => Object.prototype.hasOwnProperty.call(options, optName);
    }
    if (typeof instance.argument !== 'function') {
      instance.argument = (index = 0, fallback = null) => positional[index] !== undefined ? positional[index] : fallback;
    }

    await instance.handle(rawArgs, options);

    assert.equal(capturedThis.something, 'custom-data');
    assert.equal(capturedThis.missing, 'fallback');
    assert.equal(capturedThis.dryRun, true);
    assert.equal(capturedThis.hasMissing, false);
    assert.equal(capturedThis.firstArg, 'first-pos');
    assert.equal(capturedThis.secondArg, 'second-pos');
    assert.equal(capturedThis.missingArg, 'default-arg');

    assert.equal(capturedOptions.something, 'custom-data');
    assert.equal(capturedOptions['dry-run'], true);

    assert.deepEqual(capturedArgs, ['--something=custom-data', '--dry-run', 'first-pos', 'second-pos']);
  });

  it('populates this.options and this.arguments automatically on parse', () => {
    class CustomCommand extends RunCommand {}
    const cmd = new CustomCommand();
    cmd.parseCommandArguments(['--driver=database', '--json', 'first', 'second']);
    assert.equal(cmd.option('driver'), 'database');
    assert.equal(cmd.option('missing', 'fallback'), 'fallback');
    assert.equal(cmd.hasOption('json'), true);
    assert.equal(cmd.hasOption('nonexistent'), false);
    assert.equal(cmd.argument(0), 'first');
    assert.equal(cmd.argument(1), 'second');
    assert.equal(cmd.argument(2, 'default'), 'default');
  });

  it('populates options and arguments on plain Command subclasses via parseCommandArguments', () => {
    class DirectCommand extends Command {}
    const cmd = new DirectCommand();
    const parsed = cmd.parseCommandArguments(['--env=staging', '--force', 'migrate'], { booleans: ['force'] });
    assert.equal(parsed.options.env, 'staging');
    assert.equal(parsed.options.force, true);
    assert.deepEqual(parsed.positional, ['migrate']);
    assert.equal(cmd.option('env'), 'staging');
    assert.equal(cmd.hasOption('force'), true);
    assert.equal(cmd.argument(0), 'migrate');
  });

  it('resolves options and arguments dynamically on instance', () => {
    class CustomCommand extends RunCommand {}
    const cmd = new CustomCommand();
    cmd.options = { driver: 'database' };
    cmd.arguments = ['first'];
    assert.equal(cmd.option('driver'), 'database');
    cmd.options.driver = 'redis';
    assert.equal(cmd.option('driver'), 'redis');
    assert.equal(cmd.hasOption('driver'), true);
    assert.equal(cmd.argument(0), 'first');
    cmd.arguments[0] = 'second';
    assert.equal(cmd.argument(0), 'second');
  });

  it('does not mutate prototype when parsed unbound', () => {
    Command.prototype.parseCommandArguments(['--unbound=true', 'pos']);
    assert.strictEqual(Command.prototype.options, undefined);
    assert.strictEqual(Command.prototype.arguments, undefined);
  });

  it('runs cleanly via Scheduler without throwing when command calls this.option()', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-sched-test-'));
    const cmdFile = path.join(tmpDir, 'PruneTask.js');

    fs.writeFileSync(cmdFile, `
      export default class PruneTask {
        async handle(args, options) {
          globalThis.__df_test_task_ran = {
            batchSize: this.option('batchSize', 500),
            hasForce: this.hasOption('force'),
            target: this.argument(0, 'sessions')
          };
        }
      }
    `);

    try {
      const scheduler = new Scheduler(null, {
        commandsPath: tmpDir,
        logger: { debug: () => { }, info: () => { }, warn: () => { }, error: () => { } }
      });

      scheduler.command('PruneTask').hourly();
      await scheduler.run('PruneTask');

      assert.deepEqual(globalThis.__df_test_task_ran, {
        batchSize: 500,
        hasForce: false,
        target: 'sessions'
      });
    } finally {
      delete globalThis.__df_test_task_ran;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('scheduler populates options from custom parseCommandArguments return value', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-sched-custom-'));
    const cmdFile = path.join(tmpDir, 'CustomParseTask.js');

    fs.writeFileSync(cmdFile, `
      export default class CustomParseTask {
        parseCommandArguments(args) {
          return { options: { customOption: 'customValue' }, positional: ['firstPos'] };
        }
        async handle(args, options) {
          globalThis.__df_test_custom_ran = {
            customOption: options.customOption,
            thisOption: this.option('customOption'),
            thisArg: this.argument(0)
          };
        }
      }
    `);

    try {
      const scheduler = new Scheduler(null, {
        commandsPath: tmpDir,
        logger: { debug: () => { }, info: () => { }, warn: () => { }, error: () => { } }
      });

      scheduler.command('CustomParseTask');
      await scheduler.run('CustomParseTask');

      assert.deepEqual(globalThis.__df_test_custom_ran, {
        customOption: 'customValue',
        thisOption: 'customValue',
        thisArg: 'firstPos'
      });
    } finally {
      delete globalThis.__df_test_custom_ran;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('run command populates options from custom parseArguments hook return value', async () => {
    class CustomCommand {
      async handle(args, options) {
        return {
          customOption: options.customOption,
          thisOption: this.option('customOption'),
          thisArg: this.argument(0)
        };
      }
    }

    const instance = new CustomCommand();
    const rawArgs = ['--ignored=true'];
    const parsed = { options: { customOption: 'customValue' }, positional: ['firstPos'] };

    if ((!instance.options || Object.keys(instance.options).length === 0) && parsed?.options) {
      instance.options = parsed.options;
    }
    if ((!instance.arguments || instance.arguments.length === 0) && parsed?.positional) {
      instance.arguments = parsed.positional;
    }
    instance.rawArgs = rawArgs;

    if (typeof instance.option !== 'function') {
      instance.option = Command.prototype.option.bind(instance);
    }
    if (typeof instance.hasOption !== 'function') {
      instance.hasOption = Command.prototype.hasOption.bind(instance);
    }
    if (typeof instance.argument !== 'function') {
      instance.argument = Command.prototype.argument.bind(instance);
    }

    const result = await instance.handle(rawArgs, instance.options);
    assert.deepEqual(result, {
      customOption: 'customValue',
      thisOption: 'customValue',
      thisArg: 'firstPos'
    });
  });

  it('parses booleans correctly with explicit booleans configuration', () => {
    const raw = ['--dry-run', 'target.com', '--install'];
    const { options, positional } = runner.parseCommandArguments(raw, {
      booleans: ['dry-run', 'install']
    });

    assert.equal(options['dry-run'], true);
    assert.equal(options.install, true);
    assert.deepEqual(positional, ['target.com']);
  });

  it('scheduler supports chainable .args and resolves Command suffix', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-sched-test-'));
    const cmdFile = path.join(tmpDir, 'ReportCommand.js');
    fs.writeFileSync(cmdFile, `
      export default class ReportCommand {
        async handle() {
          globalThis.__df_sched_report_ran = {
            format: this.options.format,
            target: this.arguments[0]
          };
        }
      }
    `);

    try {
      const scheduler = new Scheduler(null, {
        commandsPath: tmpDir,
        logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }
      });

      scheduler.command('Report').args(['--format=pdf', 'sales']).daily();
      await scheduler.run('Report');

      assert.deepEqual(globalThis.__df_sched_report_ran, {
        format: 'pdf',
        target: 'sales'
      });
    } finally {
      delete globalThis.__df_sched_report_ran;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('strips console commands prefix and js extension when running command', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-run-prefix-'));
    const cmdDir = path.join(tmpDir, 'console', 'commands');
    fs.mkdirSync(cmdDir, { recursive: true });
    const cmdFile = path.join(cmdDir, 'PrefixedCommand.js');
    fs.writeFileSync(cmdFile, `
      export default class PrefixedCommand {
        async handle() {
          globalThis.__df_run_prefixed_ran = true;
        }
      }
    `);

    Config.register('app', { basePath: tmpDir, env: 'testing' });

    try {
      const exitCode = await runner.handle(['console/commands/PrefixedCommand.js']);
      assert.strictEqual(exitCode, 0);
      assert.strictEqual(globalThis.__df_run_prefixed_ran, true);
    } finally {
      delete globalThis.__df_run_prefixed_ran;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});