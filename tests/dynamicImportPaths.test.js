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
import { pathToFileURL } from 'node:url';
import { appBridge, getSchedulerState } from './_internals.js';
import { cleanStack } from '../core/diagnostics/StackCleaner.js';

describe('dynamic imports with special path characters', () => {
  let tmpRoot;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-import-test-'));
  });

  afterEach(() => {
    if (tmpRoot && fs.existsSync(tmpRoot)) {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('imports modules from paths containing hash, spaces, question marks, and percent', async () => {
    const specialDir = path.join(tmpRoot, 'project #1 with space and %20');
    fs.mkdirSync(specialDir, { recursive: true });

    const modulePath = path.join(specialDir, 'testModule.js');
    fs.writeFileSync(modulePath, 'export default { value: 42, loaded: true };');

    const imported = await import(pathToFileURL(modulePath).href);
    assert.strictEqual(imported.default.value, 42);
    assert.strictEqual(imported.default.loaded, true);
  });

  it('pathToFileURL properly encodes reserved uri characters', () => {
    const rawPath = '/var/app/build#123/space dir/file.js';
    const urlHref = pathToFileURL(rawPath).href;
    assert.ok(urlHref.startsWith('file:///'));
    assert.ok(urlHref.includes('%23123'));
    assert.ok(urlHref.includes('space%20dir'));
  });

  it('App._loadRoutes imports route files from special path directories', async () => {
    const origCwd = process.cwd();
    const appDir = path.join(tmpRoot, 'app #1 with space');
    const routesDir = path.join(appDir, 'routes');
    fs.mkdirSync(routesDir, { recursive: true });

    const routeFile = path.join(routesDir, 'web.js');
    fs.writeFileSync(routeFile, 'globalThis.__test_route_loaded = true;');

    let app;
    try {
      process.chdir(appDir);
      const { default: Config } = await import('../core/support/Config.js');
      Config.register('app', { basePath: appDir, key: 'test-key-32-chars-minimum-123456!' });
      const { default: App } = await import('../core/App.js');
      app = new App({ enableWatcher: false, enableQueue: false, basePath: appDir });
      await appBridge.ensureRoutesLoaded(app);
      assert.strictEqual(globalThis.__test_route_loaded, true);
    } finally {
      if (app) await app.close();
      delete globalThis.__test_route_loaded;
      process.chdir(origCwd);
    }
  });

  it('App._loadScheduler and Scheduler.runTask dynamically import command and schedule files', async () => {
    const origCwd = process.cwd();
    const appDir = path.join(tmpRoot, 'scheduler app #test');
    const consoleDir = path.join(appDir, 'console');
    const commandsDir = path.join(consoleDir, 'commands');
    fs.mkdirSync(commandsDir, { recursive: true });

    const scheduleFile = path.join(consoleDir, 'Schedule.js');
    fs.writeFileSync(scheduleFile, `
      export default function(scheduler) {
        scheduler.command('test-task').everyMinute();
      }
    `);

    const commandFile = path.join(commandsDir, 'test-task.js');
    fs.writeFileSync(commandFile, `
      export default class TestTask {
        async handle() {
          globalThis.__test_task_ran = true;
        }
      }
    `);

    let app;
    try {
      process.chdir(appDir);
      const { default: Config } = await import('../core/support/Config.js');
      Config.register('app', { basePath: appDir, key: 'test-key-32-chars-minimum-123456!' });
      const { default: App } = await import('../core/App.js');
      app = new App({ enableWatcher: false, enableQueue: false, basePath: appDir });
      await appBridge.ensureSchedulerLoaded(app);
      assert.ok(app.scheduler);
      const schedulerOps = getSchedulerState(app.scheduler);
      assert.equal(schedulerOps.tasks().length, 1);

      await app.scheduler.run(schedulerOps.tasks()[0].task);
      assert.strictEqual(globalThis.__test_task_ran, true);
    } finally {
      if (app) await app.close();
      delete globalThis.__test_task_ran;
      process.chdir(origCwd);
    }
  });

  it('cleanStack handles file url format without leaving raw file prefix', async () => {
    const filePath = path.join(process.cwd(), 'controllers', 'TestController.js');
    const fileUrl = pathToFileURL(filePath).href;

    const stack = [
      'Error: test failure',
      `    at TestController.index (${fileUrl}:10:5)`
    ].join('\n');

    const cleaned = cleanStack(stack, null, { app: { basePath: process.cwd(), logger: null } });
    assert.ok(cleaned.length > 0);
    assert.ok(!cleaned[0].filePath.startsWith('file://'));
    assert.ok(!cleaned[0].filePath.startsWith('/C:'));
    assert.ok(cleaned[0].filePath.includes('TestController.js'));
  });

  it('lazyImport proxy preserves private static receivers on class defaults', async () => {
    const { lazyImport } = await import('../core/support/Lazy.js');
    const AssetCompiler = await lazyImport('../views/AssetCompiler.js');
    const result = await AssetCompiler.compileJs(tmpRoot);
    assert.equal(result.success, true, result.error ? String(result.error) : '');
  });

  it('lazyImport proxies default export and supports has check on named exports', async () => {
    const { lazyImport } = await import('../core/support/Lazy.js');
    const mod1 = await lazyImport('../http/RouteCompiler.js');
    const mod2 = await lazyImport('../http/RouteCompiler.js');
    assert.strictEqual(mod1, mod2);
    assert.equal(typeof mod1, 'function');
    assert.equal(typeof mod1.routeKey, 'function');
    assert.equal('routeKey' in mod1, true);
    assert.equal('nonExistent' in mod1, false);
  });
});