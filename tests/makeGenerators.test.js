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
import MakeModelCommand from '../console/commands/Generators/MakeModelCommand.js';
import MakeControllerCommand from '../console/commands/Generators/MakeControllerCommand.js';
import MakeMiddlewareCommand from '../console/commands/Generators/MakeMiddlewareCommand.js';
import MakeCommandCommand from '../console/commands/Generators/MakeCommandCommand.js';
import MakeJobCommand from '../console/commands/Generators/MakeJobCommand.js';
import MakeComponentCommand from '../console/commands/Generators/MakeComponentCommand.js';
import MakeSeederCommand from '../console/commands/Generators/MakeSeederCommand.js';
import MakeMigrationCommand from '../console/commands/Generators/MakeMigrationCommand.js';
import MakePluginCommand from '../console/commands/Generators/MakePluginCommand.js';
import RunCommand from '../console/commands/RunCommand.js';

let tmpDir;
let originalCwd;

function setup() {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-gen-'));
  originalCwd = process.cwd();
  process.chdir(tmpDir);
}

function teardown() {
  process.chdir(originalCwd);
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

function run(gen, args) {
  return gen.handle(args).then((code) => ({ exitCodes: [typeof code === 'number' ? code : 0] }));
}

function fileExists(relPath) {
  return fs.existsSync(path.join(tmpDir, relPath));
}

function fileContent(relPath) {
  return fs.readFileSync(path.join(tmpDir, relPath), 'utf8');
}

describe('make:* generators', () => {
  beforeEach(setup);
  afterEach(teardown);

  it('make:model creates a model with capitalized filename and placeholders replaced', async () => {
    await run(new MakeModelCommand(), ['user']);

    assert.ok(fileExists('models/User.js'));
    assert.match(fileContent('models/User.js'), /class User extends Model/);
    assert.match(fileContent('models/User.js'), /static table = 'users'/);
  });

  it('make:model refuses to overwrite an existing file', async () => {
    fs.mkdirSync(path.join(tmpDir, 'models'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'models', 'User.js'), 'original');

    const cmd = new MakeModelCommand();
    const result = await run(cmd, ['user']);
    assert.deepEqual(result.exitCodes, [1]);
    assert.equal(fileContent('models/User.js'), 'original');
  });

  it('make:controller appends Controller suffix and replaces name placeholder', async () => {
    await run(new MakeControllerCommand(), ['User']);

    assert.ok(fileExists('controllers/UserController.js'));
    assert.match(fileContent('controllers/UserController.js'), /class UserController/);
  });

  it('make:controller strips trailing .js extension from input name', async () => {
    await run(new MakeControllerCommand(), ['OrderController.js']);

    assert.ok(fileExists('controllers/OrderController.js'));
    assert.ok(!fileExists('controllers/OrderController.jsController.js'));
    assert.match(fileContent('controllers/OrderController.js'), /class OrderController/);
  });

  it('make:middleware appends Middleware suffix when missing', async () => {
    await run(new MakeMiddlewareCommand(), ['Auth']);

    assert.ok(fileExists('middlewares/AuthMiddleware.js'));
    assert.match(fileContent('middlewares/AuthMiddleware.js'), /class AuthMiddleware/);
  });

  it('make:command appends Command suffix when missing', async () => {
    await run(new MakeCommandCommand(), ['MyTask']);

    assert.ok(fileExists('console/commands/MyTaskCommand.js'));
    assert.match(fileContent('console/commands/MyTaskCommand.js'), /class MyTaskCommand/);
  });

  it('make:job writes a job with name placeholder replaced', async () => {
    await run(new MakeJobCommand(), ['ProcessVideo']);

    assert.ok(fileExists('jobs/ProcessVideo.js'));
    assert.match(fileContent('jobs/ProcessVideo.js'), /class ProcessVideo/);
  });

  it('make:component converts camelCase name to kebab tag', async () => {
    await run(new MakeComponentCommand(), ['MyButton']);

    assert.ok(fileExists('public/js/components/MyButton.js'));
    const content = fileContent('public/js/components/MyButton.js');
    assert.match(content, /class MyButton/);
    assert.match(content, /my-button/);
  });

  it('make:component generates component in nested subdirectory with clean class and tag names', async () => {
    await run(new MakeComponentCommand(), ['ui/Button']);

    assert.ok(fileExists('public/js/components/ui/Button.js'));
    const content = fileContent('public/js/components/ui/Button.js');
    assert.match(content, /class Button/);
    assert.match(content, /d-button/);
    assert.doesNotMatch(content, /class ui\/Button/);
  });

  it('make:seeder derives table name and writes placeholder', async () => {
    await run(new MakeSeederCommand(), ['UserTableSeeder']);

    assert.ok(fileExists('database/seeders/UserTableSeeder.js'));
    const content = fileContent('database/seeders/UserTableSeeder.js');
    assert.match(content, /users/);
  });

  it('make:migration generates timestamp prefixed migration file and extracts table name', async () => {
    await run(new MakeMigrationCommand(), ['create_posts_table']);

    const files = fs.readdirSync(path.join(tmpDir, 'database', 'migrations'));
    assert.equal(files.length, 1);
    assert.match(files[0], /^\d{4}_\d{2}_\d{2}_\d{6}_create_posts_table\.js$/);
    const content = fileContent(`database/migrations/${files[0]}`);
    assert.match(content, /export async function up/);
    assert.match(content, /Schema\.create\('posts',/);
    assert.match(content, /Schema\.dropIfExists\('posts'\);/);

    await run(new MakeMigrationCommand(), ['add_avatar_to_users_table']);
    const allFiles = fs.readdirSync(path.join(tmpDir, 'database', 'migrations'));
    assert.equal(allFiles.length, 2);
    const avatarFile = allFiles.find(f => f.includes('add_avatar_to_users_table'));
    const avatarContent = fileContent(`database/migrations/${avatarFile}`);
    assert.match(avatarContent, /Schema\.create\('users',/);
  });

  it('make:plugin derives valid class identifiers for swift and kotlin', async () => {
    await run(new MakePluginCommand(), ['sensor']);
    const swiftContent = fileContent('native/plugins/sensor/Plugin.swift');
    assert.match(swiftContent, /class SensorPlugin/);
    const ktContent = fileContent('native/plugins/sensor/Plugin.kt');
    assert.match(ktContent, /class SensorPlugin/);
    const jsContent = fileContent('native/plugins/sensor/index.js');
    assert.match(jsContent, /sensor native plugin bridge/);
    assert.match(jsContent, /return \{/);
    assert.match(jsContent, /async hello\(msg\)/);
  });

  it('make:plugin rejects invalid plugin names containing hyphens or symbols', async () => {
    const res = await run(new MakePluginCommand(), ['my-sensor']);
    assert.deepEqual(res.exitCodes, [1]);
    assert.ok(!fileExists('native/plugins/my-sensor'));
  });

  it('controllers, middleware, jobs, components all reject overwrite', async () => {
    for (const [CommandClass, dir, file, arg] of [
      [MakeControllerCommand, 'controllers', 'UserController.js', 'User'],
      [MakeMiddlewareCommand, 'middlewares', 'AuthMiddleware.js', 'Auth'],
      [MakeJobCommand, 'jobs', 'ProcessVideo.js', 'ProcessVideo'],
      [MakeComponentCommand, 'public/js/components', 'MyButton.js', 'MyButton']
    ]) {
      setup();
      fs.mkdirSync(path.join(tmpDir, dir), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, dir, file), 'seed');
      const result = await run(new CommandClass(), [arg]);
      assert.deepEqual(result.exitCodes, [1], `${CommandClass.name} should exit 1 on overwrite`);
      assert.equal(fileContent(`${dir}/${file}`), 'seed');
      teardown();
    }
    setup();
  });

  it('run command forwards command arguments to target instance handle', async () => {
    const runner = new RunCommand();
    runner.log = () => {};
    runner.error = () => {};
    runner.success = () => {};

    const testCommandFile = path.join(tmpDir, 'console', 'commands', 'CustomTestCommand.js');
    fs.mkdirSync(path.dirname(testCommandFile), { recursive: true });
    fs.writeFileSync(
      testCommandFile,
      'export default class CustomTestCommand { async handle(args) { globalThis.__runCommandTestArgs = args; } }'
    );

    const exitCode = await runner.handle(['CustomTestCommand', '--flag', 'value1', 'value2']);
    assert.strictEqual(exitCode, 0);
    assert.deepStrictEqual(globalThis.__runCommandTestArgs, ['--flag', 'value1', 'value2']);
    delete globalThis.__runCommandTestArgs;
  });

  it('run command provides global log facade during handler execution', async () => {
    const runner = new RunCommand();
    runner.log = () => {};
    runner.error = () => {};
    runner.success = () => {};

    const testCommandFile = path.join(tmpDir, 'console', 'commands', 'LogTestCommand.js');
    fs.mkdirSync(path.dirname(testCommandFile), { recursive: true });
    fs.writeFileSync(
      testCommandFile,
      'export default class LogTestCommand { async handle() { Log.info("test log output"); } }'
    );

    const exitCode = await runner.handle(['LogTestCommand']);
    assert.strictEqual(exitCode, 0);
  });

  it('run command provides initialized queue for job dispatch', async () => {
    const runner = new RunCommand();
    runner.log = () => {};
    runner.error = () => {};
    runner.success = () => {};

    const testCommandFile = path.join(tmpDir, 'console', 'commands', 'QueueTestCommand.js');
    fs.mkdirSync(path.dirname(testCommandFile), { recursive: true });
    fs.writeFileSync(
      testCommandFile,
      'export default class QueueTestCommand { async handle() { globalThis.__queueActive = typeof Job.dispatch === "function"; } }'
    );

    const exitCode = await runner.handle(['QueueTestCommand']);
    assert.strictEqual(exitCode, 0);
    assert.strictEqual(globalThis.__queueActive, true);
    delete globalThis.__queueActive;
  });

  it('rejects path traversal in generator commands', async () => {
    const cmd = new MakeModelCommand();
    cmd.log = () => {};
    cmd.error = () => {};
    cmd.success = () => {};

    await assert.rejects(
      () => cmd.handle(['../../traversal_model']),
      /invalid target file path/
    );
  });

  it('supports nested directory for make:controller and produces valid class name', async () => {
    const cmd = new MakeControllerCommand();
    cmd.log = () => {};
    cmd.error = () => {};
    cmd.success = () => {};

    await cmd.handle(['Api/UserController']);
    const filePath = path.join(tmpDir, 'controllers', 'Api', 'UserController.js');
    assert.ok(fs.existsSync(filePath));
    const content = fs.readFileSync(filePath, 'utf8');
    assert.ok(content.includes('class UserController'));
    assert.ok(!content.includes('class Api/UserController'));
  });

  it('supports nested directory for make:model and produces valid class name', async () => {
    const cmd = new MakeModelCommand();
    cmd.log = () => {};
    cmd.error = () => {};
    cmd.success = () => {};

    await cmd.handle(['Admin/User']);
    const filePath = path.join(tmpDir, 'models', 'Admin', 'User.js');
    assert.ok(fs.existsSync(filePath));
    const content = fs.readFileSync(filePath, 'utf8');
    assert.ok(content.includes('class User extends Model'));
    assert.ok(!content.includes('class Admin/User'));
  });

  it('prefixes single word component names with d- to form valid custom elements', async () => {
    const cmd = new MakeComponentCommand();
    cmd.log = () => {};
    cmd.error = () => {};
    cmd.success = () => {};

    await cmd.handle(['Button']);
    const filePath = path.join(tmpDir, 'public', 'js', 'components', 'Button.js');
    assert.ok(fs.existsSync(filePath));
    const content = fs.readFileSync(filePath, 'utf8');
    assert.match(content, /d-button/);
  });
});