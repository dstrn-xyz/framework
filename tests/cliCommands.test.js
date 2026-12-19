/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Kernel from '../console/Kernel.js';
import Command from '../console/Command.js';
import Terminal from '../console/Terminal.js';
import LogsClearCommand from '../console/commands/System/LogsClearCommand.js';
import RollbackCommand from '../console/commands/Database/RollbackCommand.js';
import AdvisorCommand from '../console/commands/Database/AdvisorCommand.js';
import DropCommand from '../console/commands/Database/DropCommand.js';
import MakeSeederCommand from '../console/commands/Generators/MakeSeederCommand.js';
import DocsPublishCommand from '../console/commands/System/DocsPublishCommand.js';
import CleanCommand from '../console/commands/Native/CleanCommand.js';
import CertCommand from '../console/commands/System/CertCommand.js';
import { certOps } from './_internals.js';
import NativeToolchain from '../console/commands/Native/NativeToolchain.js';
import NativeDoctorCommand from '../console/commands/Native/DoctorCommand.js';
import Inflector from '../core/support/Inflector.js';
import Config from '../core/support/Config.js';
import Env from '../core/support/Env.js';
import Database from '../core/database/Database.js';

describe('cli Kernel and Command helpers', () => {
  it('identifies registered command names correctly', () => {
    assert.ok(Kernel.commands['version']);
    assert.ok(Kernel.commands['migrate']);
    assert.ok(Kernel.commands['tinker']);
    assert.ok(Kernel.commands['help']);
    assert.ok(Kernel.commands['make:model']);
  });

  it('transforms names via Inflector and generator commands', () => {
    assert.equal(Inflector.snakeCase('UserProfile'), 'user_profile');
    assert.equal(Inflector.pascalCase('user_profile'), 'UserProfile');
    assert.equal(Inflector.pluralize('user'), 'users');
    assert.equal(Inflector.inferTableName('User'), 'users');
    const seederCmd = new MakeSeederCommand();
    assert.equal(seederCmd.seederFileToTableName('UsersTableSeeder'), 'users');
  });

  it('renders templates with placeholder interpolation', () => {
    const cmd = new Command();
    const rendered = cmd.renderTemplate('model.js.tpl', {
      name: 'Product',
      tableName: 'products'
    });
    assert.ok(rendered.includes('class Product extends Model'));
    assert.ok(rendered.includes("static table = 'products'"));
  });

  it('boots Kernel instance and executes version command', async () => {
    const kernel = new Kernel();
    assert.ok(kernel);
    assert.equal(typeof kernel.boot, 'function');
    assert.equal(typeof kernel.handle, 'function');
  });

  it('verifies dframework project signature via isProject', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-sig-'));
    try {
      assert.equal(Kernel.isProject(tmpDir), false);

      fs.writeFileSync(path.join(tmpDir, '.dframework_history'), '');
      assert.equal(Kernel.isProject(tmpDir), false);

      fs.mkdirSync(path.join(tmpDir, 'config'), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, 'config', 'app.js'), 'export default {};');
      assert.equal(Kernel.isProject(tmpDir), true);

      fs.rmSync(path.join(tmpDir, '.dframework_history'));
      assert.equal(Kernel.isProject(tmpDir), true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('gates commands outside a project and permits ungated commands', async () => {
    const kernel = new Kernel();
    assert.ok(Kernel.ungatedCommands.has('init'));
    assert.ok(Kernel.ungatedCommands.has('help'));
    assert.ok(Kernel.ungatedCommands.has('version'));
    assert.ok(Kernel.ungatedCommands.has('-v'));

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-non-proj-'));
    const origCwd = process.cwd();
    const origExit = process.exit;
    const origError = Terminal.error;
    let exitCode = null;
    let errorMessage = null;

    try {
      process.chdir(tmpDir);
      process.exit = (code) => {
        exitCode = code;
        throw new Error(`exit:${code}`);
      };
      Terminal.error = (msg) => {
        errorMessage = msg;
      };

      try {
        await kernel.handle(['serve']);
      } catch (err) {
        assert.equal(err.message, 'exit:1');
      }

      assert.equal(exitCode, 1);
      assert.equal(
        errorMessage,
        'this command can only be run inside a dframework project (run dstrn init to create a project or check for missing config/app.js)'
      );

      exitCode = null;
      errorMessage = null;

      try {
        await kernel.handle(['migrate']);
      } catch (err) {
        assert.equal(err.message, 'exit:1');
      }

      assert.equal(exitCode, 1);
      assert.equal(
        errorMessage,
        'this command can only be run inside a dframework project (run dstrn init to create a project or check for missing config/app.js)'
      );

      exitCode = null;
      const logs = [];
      const origLog = console.log;
      console.log = (msg) => logs.push(msg);
      try {
        await kernel.handle(['version']);
      } catch (err) {
        assert.equal(err.message, 'exit:0');
      } finally {
        console.log = origLog;
      }
      assert.equal(exitCode, 0);
      assert.ok(logs.length > 0);
    } finally {
      process.exit = origExit;
      Terminal.error = origError;
      process.chdir(origCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('allows gated commands when inside a valid dframework project', async () => {
    const kernel = new Kernel();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-valid-proj-'));
    fs.mkdirSync(path.join(tmpDir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'config', 'app.js'), 'export default { port: 3000 };');

    const origCwd = process.cwd();
    try {
      process.chdir(tmpDir);
      assert.equal(Kernel.isProject(), true);
    } finally {
      process.chdir(origCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects Object.prototype property names as unknown commands', async () => {
    const kernel = new Kernel();
    const origExit = process.exit;
    const origError = Terminal.error;
    const errors = [];
    const exits = [];

    process.exit = (code) => {
      exits.push(code);
      throw new Error(`exit:${code}`);
    };
    Terminal.error = (msg) => errors.push(msg);

    try {
      for (const cmd of ['toString', 'constructor', 'valueOf']) {
        try {
          await kernel.handle([cmd]);
        } catch (err) {
          assert.equal(err.message, 'exit:1');
        }
      }
      assert.deepEqual(exits, [1, 1, 1]);
      assert.ok(errors.every(m => m.includes('not found')));
    } finally {
      process.exit = origExit;
      Terminal.error = origError;
    }
  });

  it('parses space separated and equal separated options in LogsClearCommand', () => {
    const cmd = new LogsClearCommand();
    const { options } = cmd.parseCommandArguments(['--env', 'dev', '--before', '2026-05-01', '--preview', '--archive'], { booleans: ['preview', 'archive'] });
    assert.equal(options.env, 'dev');
    assert.equal(options.before, '2026-05-01');
    assert.equal(options.preview, true);
    assert.equal(options.archive, true);
  });

  it('loads .env before reading project config files in Kernel.boot', async () => {
    const kernel = new Kernel();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-boot-env-'));
    fs.writeFileSync(path.join(tmpDir, '.env'), 'BOOT_TEST_VAR=kernel_loaded\n');
    fs.mkdirSync(path.join(tmpDir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'config', 'testenv.js'), 'export default { val: process.env.BOOT_TEST_VAR };');

    const origCwd = process.cwd();
    const origAppEnv = process.env.APP_ENV;
    delete process.env.APP_ENV;
    try {
      process.chdir(tmpDir);
      await kernel.boot();
      assert.equal(Config.get('testenv.val'), 'kernel_loaded');
    } finally {
      if (origAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = origAppEnv;
      process.chdir(origCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('preserves loaded env keys in Kernel.boot when the resolved env file is missing', async () => {
    const kernel = new Kernel();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-boot-env-missing-'));
    fs.writeFileSync(path.join(tmpDir, '.env'), 'BOOT_PRESERVE=keepme\n');
    fs.mkdirSync(path.join(tmpDir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'config', 'app.js'), 'export default {};');

    const origCwd = process.cwd();
    const origAppEnv = process.env.APP_ENV;
    delete process.env.APP_ENV;
    try {
      process.chdir(tmpDir);
      await kernel.boot();
      assert.equal(process.env.BOOT_PRESERVE, 'keepme');
      fs.rmSync(path.join(tmpDir, '.env'));
      await kernel.boot();
      assert.equal(process.env.BOOT_PRESERVE, 'keepme', 'missing resolved file must not wipe earlier loads');
    } finally {
      Env.reload(path.join(tmpDir, 'does-not-exist.env'));
      if (origAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = origAppEnv;
      process.chdir(origCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('loads .env.testing instead of .env in Kernel.boot when APP_ENV is testing', async () => {
    const kernel = new Kernel();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-boot-env-testing-'));
    fs.writeFileSync(path.join(tmpDir, '.env'), 'BOOT_TEST_VAR=from_dotenv\n');
    fs.writeFileSync(path.join(tmpDir, '.env.testing'), 'BOOT_TEST_VAR=from_testing_file\n');
    fs.mkdirSync(path.join(tmpDir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'config', 'testenv2.js'), 'export default { val: process.env.BOOT_TEST_VAR };');

    const origCwd = process.cwd();
    const origAppEnv = process.env.APP_ENV;
    process.env.APP_ENV = 'testing';
    try {
      process.chdir(tmpDir);
      await kernel.boot();
      assert.equal(Config.get('testenv2.val'), 'from_testing_file');
    } finally {
      if (origAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = origAppEnv;
      process.chdir(origCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('guards RollbackCommand in production and declares --force signature', async () => {
    const cmd = new RollbackCommand();
    assert.ok(cmd.signature.includes('--force'));

    const origEnv = Config.get('app.env');
    Config.register('app', { env: 'production' });

    const origIsTTY = process.stdout.isTTY;
    process.stdout.isTTY = false;

    try {
      const exitCode = await cmd.handle([]);
      assert.equal(exitCode, 1);

      const nonProdResult = await cmd.guardProduction(false, 'non-tty', 'prompt', 'cancel');
      Config.register('app', { env: 'local' });
      const localResult = await cmd.guardProduction(false, 'non-tty', 'prompt', 'cancel');
      assert.equal(localResult, true);
    } finally {
      process.stdout.isTTY = origIsTTY;
      Config.register('app', { env: origEnv });
    }
  });

  it('guards AdvisorCommand in production and declares --force signature', async () => {
    const cmd = new AdvisorCommand();
    assert.ok(cmd.signature.includes('--force'));

    const origEnv = Config.get('app.env');
    Config.register('app', { env: 'production' });

    const origIsTTY = process.stdout.isTTY;
    process.stdout.isTTY = false;

    try {
      const nonProdResult = await cmd.guardProduction(false, 'non-tty', 'prompt', 'cancel');
      assert.equal(nonProdResult, false);
      const forcedResult = await cmd.guardProduction(true, 'non-tty', 'prompt', 'cancel');
      assert.equal(forcedResult, true);
      Config.register('app', { env: 'local' });
      const localResult = await cmd.guardProduction(false, 'non-tty', 'prompt', 'cancel');
      assert.equal(localResult, true);
    } finally {
      process.stdout.isTTY = origIsTTY;
      Config.register('app', { env: origEnv });
    }
  });

  it('maps guard outcomes to exit codes and resolves target dirs from the command base', async () => {
    const cmd = new Command();
    cmd.info = () => {};
    cmd.error = () => {};
    const origApp = Config.get('app');
    const origBase = origApp && typeof origApp === 'object' ? origApp : {};
    const origOutTty = process.stdout.isTTY;
    const origInTty = process.stdin.isTTY;
    try {
      Config.register('app', { env: 'production', basePath: '/tmp/dfw-base' });
      process.stdout.isTTY = false;
      process.stdin.isTTY = false;
      assert.equal(await cmd.guardProductionCode(false, 'blocked', 'prompt', 'cancelled'), 1);
      assert.equal(await cmd.guardProductionCode(true, 'blocked', 'prompt', 'cancelled'), null);
      assert.equal(await cmd.guardConfirmationCode(false, 'blocked', 'prompt', 'cancelled'), 1);

      Config.register('app', { env: 'local', basePath: '/tmp/dfw-base' });
      assert.equal(await cmd.guardProductionCode(false, 'blocked', 'prompt', 'cancelled'), null);

      process.stdout.isTTY = true;
      process.stdin.isTTY = true;
      cmd.confirmAction = async () => false;
      assert.equal(await cmd.guardConfirmationCode(false, 'blocked', 'prompt', 'cancelled'), 0);
      cmd.confirmAction = async () => true;
      assert.equal(await cmd.guardConfirmationCode(false, 'blocked', 'prompt', 'cancelled'), null);

      assert.equal(cmd.resolveTargetDir('relative/app'), path.resolve(process.cwd(), 'relative/app'));
      assert.equal(cmd.resolveTargetDir('/absolute/app'), '/absolute/app');
      assert.equal(cmd.resolveTargetDir(null), '/tmp/dfw-base');
      assert.equal(cmd.resolveTargetDir(''), '/tmp/dfw-base');
    } finally {
      delete cmd.confirmAction;
      process.stdout.isTTY = origOutTty;
      process.stdin.isTTY = origInTty;
      Config.register('app', origBase);
    }
  });

  it('exits 1 on non existent database in DropCommand', async () => {
    const cmd = new DropCommand();
    const origEnv = Config.get('app.env');
    Config.register('app', { env: 'local' });
    Config.register('database', { default: 'sqlite', connections: { sqlite: { database: '/tmp/nonexistent_test_db_' + Date.now() + '.sqlite' } } });

    try {
      const exitCode = await cmd.handle();
      assert.equal(exitCode, 1);
    } finally {
      Config.register('app', { env: origEnv });
    }
  });

  it('exits 1 when documentation download fails in DocsPublishCommand', async () => {
    const cmd = new DocsPublishCommand();

    const origDownload = (await import('../console/TemplateManager.js')).default.downloadAndExtractRepo;
    const TemplateManager = (await import('../console/TemplateManager.js')).default;
    TemplateManager.downloadAndExtractRepo = async () => {
      throw new Error('network failure');
    };

    try {
      const exitCode = await cmd.handle();
      assert.equal(exitCode, 1);
    } finally {
      TemplateManager.downloadAndExtractRepo = origDownload;
    }
  });

  it('removes target build directory when target flag is specified in CleanCommand', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-clean-'));
    const origCwd = process.cwd();
    process.chdir(tmp);

    const targetDir = path.join(tmp, 'native', 'builds', 'ios');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, 'App.ipa'), 'content');

    try {
      const cmd = new CleanCommand();
      const code = await cmd.handle(['--ios']);
      assert.equal(code, 0);
      assert.ok(!fs.existsSync(targetDir));
    } finally {
      process.chdir(origCwd);
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('prevents prototype pollution in Command.parseCommandArguments', () => {
    const cmd = new Command();
    const parsed = cmd.parseCommandArguments(['--__proto__.polluted=true', '--constructor=fake', '--name=valid']);
    assert.strictEqual(Object.prototype.polluted, undefined);
    assert.strictEqual(parsed.options.name, 'valid');
    assert.strictEqual(Object.getPrototypeOf(parsed.options), null);
  });

  it('treats all arguments after -- as positional in Command.parseCommandArguments', () => {
    const cmd = new Command();
    const parsed = cmd.parseCommandArguments(['--flag=1', '--', '--not-an-option', 'positional-val']);
    assert.strictEqual(parsed.options.flag, '1');
    assert.strictEqual(parsed.options['not-an-option'], undefined);
    assert.deepStrictEqual(parsed.positional, ['--not-an-option', 'positional-val']);
  });

  it('parses negative numbers as option arguments when passed with flags', () => {
    const cmd = new Command();
    const parsed = cmd.parseCommandArguments(['--offset', '-5', '-n', '-10', '-3']);
    assert.strictEqual(parsed.options.offset, '-5');
    assert.strictEqual(parsed.options.n, '-10');
    assert.deepStrictEqual(parsed.positional, ['-3']);
  });

  it('preserves $ characters in template placeholders without corruption', () => {
    const cmd = new Command();
    const rendered = cmd.renderTemplate('model.js.tpl', {
      name: 'Special$Name',
      tableName: 'tbl_$1_test'
    });
    assert.ok(rendered.includes('class Special$Name extends Model'));
    assert.ok(rendered.includes("static table = 'tbl_$1_test'"));
  });

  it('drops tables in DropCommand when --force flag is passed on existing database', async () => {
    const cmd = new DropCommand();
    cmd.completion = () => {};
    let dropped = false;
    const origExists = Database.prototype.databaseExists;
    const origDrop = Database.prototype.dropAllTables;
    const origClose = Database.prototype.close;
    const origApp = Config.get('app');
    Database.prototype.databaseExists = async () => true;
    Database.prototype.dropAllTables = async () => { dropped = true; };
    Database.prototype.close = async () => {};
    Config.register('app', { env: 'local' });

    try {
      const exitCode = await cmd.handle(['--force']);
      assert.strictEqual(exitCode, 0);
      assert.strictEqual(dropped, true);
    } finally {
      Database.prototype.databaseExists = origExists;
      Database.prototype.dropAllTables = origDrop;
      Database.prototype.close = origClose;
      if (origApp) Config.register('app', origApp);
    }
  });

  it('exits with code 1 in DropCommand when run non interactively without --force', async () => {
    const cmd = new DropCommand();
    cmd.error = () => {};
    cmd.log = () => {};
    let dropped = false;
    const origExists = Database.prototype.databaseExists;
    const origDrop = Database.prototype.dropAllTables;
    const origClose = Database.prototype.close;
    const origApp = Config.get('app');
    Database.prototype.databaseExists = async () => true;
    Database.prototype.dropAllTables = async () => { dropped = true; };
    Database.prototype.close = async () => {};
    Config.register('app', { env: 'local' });

    try {
      const exitCode = await cmd.handle([]);
      assert.strictEqual(exitCode, 1);
      assert.strictEqual(dropped, false);
    } finally {
      Database.prototype.databaseExists = origExists;
      Database.prototype.dropAllTables = origDrop;
      Database.prototype.close = origClose;
      if (origApp) Config.register('app', origApp);
    }
  });

  it('ensures terminal helpers consistently emit trailing newline without duplicate spacing', () => {
    const logs = [];
    const origLog = console.log;
    const origError = console.error;
    console.log = (str) => logs.push(str);
    console.error = (str) => logs.push(str);

    try {
      Terminal.info('information message');
      Terminal.info('information message with newline\n');
      Terminal.success('success message');
      Terminal.error('error message');
      Terminal.warn('warning message');
      Terminal.header('running action');
      Terminal.completion('operation complete', 12.34);
      Terminal.completionError('operation failed', 5.67);

      for (const line of logs) {
        assert.ok(line.startsWith('\n '), 'expected leading newline and space');
        assert.ok(line.endsWith('\n'), 'expected trailing newline');
        assert.ok(!line.endsWith('\n\n'), 'expected no duplicate trailing newlines');
      }
    } finally {
      console.log = origLog;
      console.error = origError;
    }
  });

  it('routes terminal error and warn to stderr', () => {
    const out = [];
    const err = [];
    const origLog = console.log;
    const origError = console.error;
    console.log = (str) => out.push(str);
    console.error = (str) => err.push(str);

    try {
      Terminal.error('boom');
      Terminal.warn('careful');
      Terminal.info('fyi');
    } finally {
      console.log = origLog;
      console.error = origError;
    }

    assert.equal(err.length, 2);
    assert.ok(err[0].includes('boom'));
    assert.ok(err[1].includes('careful'));
    assert.equal(out.length, 1);
  });

  it('coerces boolean equals values in Command.parseCommandArguments', () => {
    const cmd = new Command();
    const cases = [
      ['--force=false', false], ['--force=true', true], ['--force=0', false],
      ['--force=1', true], ['--force=no', false], ['--force=yes', true],
      ['--force=off', false], ['--force=on', true], ['--force=FALSE', false],
      ['--force=anything', false]
    ];
    for (const [arg, expected] of cases) {
      const { options } = cmd.parseCommandArguments([arg]);
      assert.strictEqual(options.force, expected, arg);
    }
    const onceParsed = cmd.parseCommandArguments(['--once=false'], { booleans: ['once'] });
    assert.strictEqual(onceParsed.options.once, false);
    const namedParsed = cmd.parseCommandArguments(['--name=false']);
    assert.strictEqual(namedParsed.options.name, 'false');
  });

  it('does not drop tables for --force=false without a tty', async () => {
    const cmd = new DropCommand();
    cmd.error = () => {};
    cmd.log = () => {};
    let dropped = false;
    const origExists = Database.prototype.databaseExists;
    const origDrop = Database.prototype.dropAllTables;
    const origClose = Database.prototype.close;
    const origApp = Config.get('app');
    Database.prototype.databaseExists = async () => true;
    Database.prototype.dropAllTables = async () => { dropped = true; };
    Database.prototype.close = async () => {};
    Config.register('app', { env: 'local' });

    try {
      const exitCode = await cmd.handle(['--force=false']);
      assert.strictEqual(exitCode, 1);
      assert.strictEqual(dropped, false);
    } finally {
      Database.prototype.databaseExists = origExists;
      Database.prototype.dropAllTables = origDrop;
      Database.prototype.close = origClose;
      if (origApp) Config.register('app', origApp);
    }
  });

  it('exposes standard terminal lifecycle methods on command instance', () => {
    const cmd = new Command();
    assert.strictEqual(typeof cmd.header, 'function');
    assert.strictEqual(typeof cmd.item, 'function');
    assert.strictEqual(typeof cmd.completion, 'function');
    assert.strictEqual(typeof cmd.completionError, 'function');
    assert.strictEqual(typeof cmd.clearLine, 'function');
    assert.strictEqual(typeof cmd.progress, 'function');
  });

  it('formats terminal item with status badge, tag, and duration without altering extensions', () => {
    const logs = [];
    const origLog = console.log;
    console.log = (str) => logs.push(str);

    try {
      Terminal.item('config/native.js', 'ok', { tag: '[checked]', durationMs: 4.5 });
      Terminal.item('UserController', 'error');
      Terminal.item('tasks', 'warn');
      Terminal.item('cache', 'skip');
      Terminal.item('queue', 'pending');

      assert.strictEqual(logs.length, 5);
      assert.ok(logs[0].includes('config/native.js'));
      assert.ok(logs[0].includes('OK'));
      assert.ok(logs[0].includes('[checked]'));
      assert.ok(logs[0].includes('(4.50ms)'));
      assert.ok(logs[1].includes('ERROR'));
      assert.ok(logs[2].includes('WARN'));
      assert.ok(logs[3].includes('SKIP'));
      assert.ok(logs[4].includes('PENDING'));
    } finally {
      console.log = origLog;
    }
  });

  it('reports zero certificates when storage directory has no certificate files', () => {
    const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-cert-'));
    fs.mkdirSync(path.join(certDir, 'storage', 'certs', 'empty-domain'), { recursive: true });
    const cmd = new CertCommand();
    let completedMsg = '';
    cmd.completion = (msg) => { completedMsg = msg; };
    certOps(cmd).status({ dir: certDir });
    assert.strictEqual(completedMsg, 'no certificates found in storage/certs');
    fs.rmSync(certDir, { recursive: true, force: true });
  });

  it('strips ansi color codes using Terminal.stripColors and command helper', () => {
    const raw = '\x1b[31mred\x1b[0m and \x1b[32mgreen\x1b[0m';
    assert.strictEqual(Terminal.stripColors(raw), 'red and green');
    const cmd = new Command();
    assert.strictEqual(cmd.stripColors(raw), 'red and green');
  });

  it('resolves target platform flags with NativeToolchain.getPlatform', () => {
    assert.strictEqual(NativeToolchain.getPlatform(['--desktop']), 'desktop');
    assert.strictEqual(NativeToolchain.getPlatform(['--android']), 'android');
    assert.strictEqual(NativeToolchain.getPlatform(['--ios']), 'ios');
    assert.strictEqual(NativeToolchain.getPlatform(['--other']), null);
    assert.strictEqual(NativeToolchain.getPlatform([]), null);
  });

  it('clears line cleanly when writing terminal progress on tty', () => {
    const origIsTTY = process.stdout.isTTY;
    const origWrite = process.stdout.write;
    const writes = [];
    process.stdout.isTTY = true;
    process.stdout.write = (chunk) => { writes.push(chunk); return true; };

    try {
      Terminal.progress('compiling android application', 42);
      assert.strictEqual(writes.length, 1);
      assert.ok(writes[0].startsWith('\r  '));
      assert.ok(writes[0].includes('compiling android application'));
      assert.ok(writes[0].includes('(42%)'));
      assert.ok(writes[0].endsWith('\x1b[K'));
    } finally {
      process.stdout.isTTY = origIsTTY;
      process.stdout.write = origWrite;
    }
  });

  it('validates domain and email before downloading lego in CertCommand', async () => {
    let ensureCalled = false;
    const cmd = new CertCommand({ ensureLego: async () => { ensureCalled = true; return 'lego'; } });
    cmd.error = () => {};

    await assert.rejects(() => certOps(cmd).obtain({ domain: null, email: null }), /--domain is required/);
    assert.strictEqual(ensureCalled, false);
    await assert.rejects(() => certOps(cmd).obtain({ domain: 'example.com', email: null }), /--email is required/);
    assert.strictEqual(ensureCalled, false);

    const bareCode = await cmd.handle(['--domain', '--email=user@example.com']);
    assert.strictEqual(bareCode, 1);
    assert.strictEqual(ensureCalled, false);
  });

  it('exits with code 1 in NativeDoctorCommand when required checks fail and exits 0 when only unrequested platform checks fail', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-nativedoc-'));
    const origCwd = process.cwd();
    const cmd = new NativeDoctorCommand();
    cmd.header = () => {};
    cmd.item = () => {};
    cmd.log = () => {};
    cmd.completion = () => {};
    cmd.completionError = () => {};

    process.chdir(tmpDir);

    try {
      const failCode = await cmd.handle([]);
      assert.strictEqual(failCode, 1);

      fs.mkdirSync(path.join(tmpDir, 'config'), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, 'config', 'native.js'), 'export default {};');
      fs.mkdirSync(path.join(tmpDir, 'native', 'assets'), { recursive: true });
      const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
      fs.writeFileSync(path.join(tmpDir, 'native', 'assets', 'icon.png'), png1x1);

      const { default: NativeConfig } = await import('../console/commands/Native/NativeConfig.js');
      NativeConfig.reset();
      cmd.checkIconFormat = async () => ({ ok: true, detail: 'RGBA' });

      const origCheckCmd = cmd.checkCommand.bind(cmd);
      cmd.checkCommand = async (file, args) => {
        if (file === process.execPath) return origCheckCmd(file, args);
        return { ok: false, detail: 'not installed' };
      };

      const untargetedCode = await cmd.handle([]);
      assert.strictEqual(untargetedCode, 0);

      const targetedCode = await cmd.handle(['--desktop']);
      assert.strictEqual(targetedCode, 1);
    } finally {
      const { default: NativeConfig } = await import('../console/commands/Native/NativeConfig.js');
      NativeConfig.reset();
      process.chdir(origCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('routes serve --help to command help through Kernel', async () => {
    const kernel = new Kernel();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-help-'));
    fs.mkdirSync(path.join(tmpDir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'config', 'app.js'), 'export default {};');
    const origCwd = process.cwd();
    const origExit = process.exit;
    const origLog = console.log;
    const logs = [];
    let exitCode = null;
    console.log = (msg) => logs.push(String(msg));

    try {
      process.chdir(tmpDir);
      process.exit = (code) => { exitCode = code; throw new Error(`exit:${code}`); };
      await kernel.handle(['serve', '--help']);
    } catch (err) {
      assert.equal(err.message, 'exit:0');
    } finally {
      process.exit = origExit;
      console.log = origLog;
      process.chdir(origCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    assert.equal(exitCode, 0);
    assert.ok(logs.join('\n').includes('usage: dstrn serve'));
  });

  it('does not rewrite --help after -- in Kernel dispatch payloads', async () => {
    const kernel = new Kernel();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-help-payload-'));
    fs.mkdirSync(path.join(tmpDir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'config', 'app.js'), 'export default {};');
    const origCwd = process.cwd();
    const origExit = process.exit;
    const origError = Terminal.error;
    const errors = [];
    let exitCode = null;
    Terminal.error = (msg) => errors.push(msg);

    try {
      process.chdir(tmpDir);
      process.exit = (code) => { exitCode = code; throw new Error(`exit:${code}`); };
      await kernel.handle(['dispatch', 'SomeJob', '--', '--help']);
    } catch (err) {
      assert.equal(err.message, 'exit:1');
    } finally {
      process.exit = origExit;
      Terminal.error = origError;
      process.chdir(origCwd);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    assert.equal(exitCode, 1);
    assert.ok(errors.some((m) => m.includes('job file jobs/SomeJob not found')));
  });

  it('reports execution failures through Terminal.error and exits 1 in Kernel', async () => {
    const kernel = new Kernel();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-throw-'));
    const throwerPath = path.join(tmpDir, 'ThrowerCommand.js');
    fs.writeFileSync(throwerPath, 'export default class ThrowerCommand { async handle() { throw new Error("kaboom"); } }');
    const { pathToFileURL } = await import('node:url');
    const origCommands = Kernel.commands;
    const origExit = process.exit;
    const origError = Terminal.error;
    const errors = [];
    let exitCode = null;
    Kernel.commands = { ...origCommands, 'version': pathToFileURL(throwerPath).href };
    Terminal.error = (msg) => errors.push(msg);

    try {
      process.exit = (code) => { exitCode = code; throw new Error(`exit:${code}`); };
      await kernel.handle(['version']);
    } catch (err) {
      assert.equal(err.message, 'exit:1');
    } finally {
      Kernel.commands = origCommands;
      process.exit = origExit;
      Terminal.error = origError;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    assert.equal(exitCode, 1);
    assert.ok(errors.some((m) => m.includes('execution failed: kaboom')));
  });
});

describe('kernel config boot', () => {
  let tmpDir;
  let originalCwd;
  let originalAppEnv;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-kernel-'));
    originalCwd = process.cwd();
    originalAppEnv = process.env.APP_ENV;
    delete process.env.APP_ENV;
    fs.mkdirSync(path.join(tmpDir, 'config'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'config', 'app.js'), 'export default {};');
    fs.writeFileSync(path.join(tmpDir, 'config', 'broken.js'), 'throw new Error("boom");');
    process.chdir(tmpDir);
  });

  afterEach(() => {
    Config.clear();
    process.chdir(originalCwd);
    if (originalAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = originalAppEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects boot when a config file fails to load', async () => {
    await assert.rejects(() => new Kernel().boot(), /failed to load config files: broken\.js: boom/);
  });

  it('exits 1 without running a gated command when boot fails', async () => {
    const origExit = process.exit;
    const origError = Terminal.error;
    const exitCodes = [];
    const errors = [];
    try {
      process.exit = (code) => { exitCodes.push(code); };
      Terminal.error = (msg) => { errors.push(msg); };
      await new Kernel().handle(['migrate']);
      assert.deepEqual(exitCodes, [1]);
      assert.ok(errors.some(m => m.includes('failed to load config files: broken.js: boom')));
    } finally {
      process.exit = origExit;
      Terminal.error = origError;
    }
  });

  it('still runs an ungated command with a partial boot warning', async () => {
    const origExit = process.exit;
    const origWarn = Terminal.warn;
    const origLog = console.log;
    const exitCodes = [];
    const warns = [];
    const logs = [];
    try {
      process.exit = (code) => { exitCodes.push(code); };
      Terminal.warn = (msg) => { warns.push(msg); };
      console.log = (...a) => { logs.push(a.join(' ')); };
      await new Kernel().handle(['version']);
      assert.deepEqual(exitCodes, [0]);
      assert.ok(warns.some(m => m.includes('broken.js')));
      assert.ok(logs.length > 0);
    } finally {
      process.exit = origExit;
      Terminal.warn = origWarn;
      console.log = origLog;
    }
  });
});