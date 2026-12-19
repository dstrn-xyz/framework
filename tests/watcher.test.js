/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import Watcher from '../core/support/Watcher.js';
import WatcherRuntime from '../core/support/WatcherRuntime.js';
import App from '../core/App.js';
import Config from '../core/support/Config.js';
import { getActiveApp, routerBridge, getSocketRouterState } from './_internals.js';

function makeRuntime(app, watchPaths = {}, routeFiles = new Set()) {
  const runtime = new WatcherRuntime(app, () => runtime._watchPaths, routeFiles);
  runtime._watchPaths = watchPaths;
  return runtime;
}

afterEach(async () => {
  const active = getActiveApp();
  if (active) {
    try { await active.close(); } catch {}
  }
});

function fakeApp() {
  return {
    logger: { error: () => {}, warn: () => {}, info: () => {}, debug: () => {}, hot: () => {}, _write: () => {} },
    registerCleanup: () => {},
    router: { clear: () => {} },
    socketRouter: { clear: () => {} }
  };
}

describe('Watcher._scanForRouteFiles', () => {
  let root;
  const originalCwd = process.cwd();

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-watcher-'));
    process.chdir(root);

    await fs.mkdir(path.join(root, 'routes', 'admin', 'users'), { recursive: true });
    await fs.mkdir(path.join(root, 'routes', 'billing'), { recursive: true });
    await fs.mkdir(path.join(root, 'controllers'), { recursive: true });

    await fs.writeFile(path.join(root, 'routes', 'top.js'), 'export default {};', 'utf8');
    await fs.writeFile(path.join(root, 'routes', 'admin', 'users', 'index.js'), 'export default {};', 'utf8');
    await fs.writeFile(path.join(root, 'routes', 'billing', 'webhooks.js'), 'export default {};', 'utf8');
    await fs.writeFile(path.join(root, 'routes', 'README'), 'docs only', 'utf8');
    await fs.writeFile(path.join(root, 'controllers', 'home.js'), 'export default {};', 'utf8');
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    await fs.rm(root, { recursive: true, force: true });
  });

  it('recursively discovers nested route files', async () => {
    const runtime = makeRuntime(fakeApp(), {
      routes: path.join(root, 'routes'),
      controllers: path.join(root, 'controllers')
    });
    await runtime.scanForRouteFiles();

    const expected = new Set([
      path.join(root, 'routes', 'top.js'),
      path.join(root, 'routes', 'admin', 'users', 'index.js'),
      path.join(root, 'routes', 'billing', 'webhooks.js')
    ].map(p => path.resolve(p)));

    const actual = new Set([...runtime.routeFiles].map(p => path.resolve(p)));

    for (const e of expected) {
      assert.ok(actual.has(e), `nested route file ${e} must be tracked in routeFiles`);
    }

    assert.equal(runtime.routeFiles.size, 3, '.js files in nested routes subdirs must all be scanned');
  });

  it('ignores non js files and dirs marked controllers', async () => {
    const runtime = makeRuntime(fakeApp(), {
      routes: path.join(root, 'routes'),
      controllers: path.join(root, 'controllers')
    });
    await runtime.scanForRouteFiles();

    for (const f of runtime.routeFiles) {
      assert.ok(f.endsWith('.js'), 'route files must be .js only');
      assert.ok(!f.includes('controllers'), 'controllers dir entries must not appear in routeFiles');
    }
  });

  it('serializes concurrent reload calls safely', async () => {
    let clearCount = 0;
    const fakeAppInstance = {
      router: { clear: () => { clearCount++; } },
      socketRouter: { clear: () => {} },
      logger: { error: () => {} }
    };
    const runtime = makeRuntime(fakeAppInstance);

    await Promise.all([
      runtime.reloadAllRoutes(),
      runtime.reloadAllRoutes(),
      runtime.reloadAllRoutes()
    ]);

    assert.ok(clearCount >= 1);
  });

  it('reloads route files repeatedly without losing registered routes', async () => {
    const routesDir = path.join(root, 'routes');
    const routeFile = path.join(routesDir, 'test_reload.js');
    await fs.writeFile(routeFile, 'globalThis.__testRoutes = (globalThis.__testRoutes || []); globalThis.__testRoutes.push("/item");\nexport default {};\n');

    globalThis.__testRoutes = [];
    const fakeAppInstance = {
      router: {
        clear: () => {
          globalThis.__testRoutes = [];
        }
      },
      socketRouter: { clear: () => {} },
      logger: { error: () => {} }
    };

    const runtime = makeRuntime(fakeAppInstance, {}, new Set([routeFile]));

    await runtime.reloadAllRoutes();
    assert.equal(globalThis.__testRoutes.length, 1);

    await runtime.reloadAllRoutes();
    assert.equal(globalThis.__testRoutes.length, 1);

    await runtime.reloadAllRoutes();
    assert.equal(globalThis.__testRoutes.length, 1);

    delete globalThis.__testRoutes;
  });

  it('skips route reload when file content hash is unchanged', async () => {
    const routesDir = path.join(root, 'routes');
    const routeFile = path.join(routesDir, 'test_hash_guard.js');
    await fs.writeFile(routeFile, 'globalThis.__hashGuardRoutes = (globalThis.__hashGuardRoutes || []); globalThis.__hashGuardRoutes.push("/v1");\nexport default {};\n');

    globalThis.__hashGuardRoutes = [];
    let clearCount = 0;
    const fakeAppInstance = {
      router: {
        clear: () => {
          clearCount++;
          globalThis.__hashGuardRoutes = [];
        }
      },
      socketRouter: { clear: () => {} },
      logger: { error: () => {} }
    };

    const runtime = makeRuntime(fakeAppInstance, {}, new Set([routeFile]));

    await runtime.reloadAllRoutes();
    assert.equal(clearCount, 1);
    assert.equal(globalThis.__hashGuardRoutes.length, 1);
    assert.equal(globalThis.__hashGuardRoutes[0], '/v1');

    await runtime.reloadAllRoutes();
    assert.equal(clearCount, 1);
    assert.equal(globalThis.__hashGuardRoutes.length, 1);

    await fs.writeFile(routeFile, 'globalThis.__hashGuardRoutes = (globalThis.__hashGuardRoutes || []); globalThis.__hashGuardRoutes.push("/v2");\nexport default {};\n');
    await runtime.reloadAllRoutes();
    assert.equal(clearCount, 2);
    assert.equal(globalThis.__hashGuardRoutes.length, 1);
    assert.equal(globalThis.__hashGuardRoutes[0], '/v2');

    await runtime.reloadAllRoutes({ force: true });
    assert.equal(clearCount, 3);

    delete globalThis.__hashGuardRoutes;
  });

  it('skips reloading routes when processing controller change without route hash changes', async () => {
    const routesDir = path.join(root, 'routes');
    const routeFile = path.join(routesDir, 'web.js');
    await fs.writeFile(routeFile, 'globalThis.__routeEntries = (globalThis.__routeEntries || 0) + 1;\nexport default {};\n');

    globalThis.__routeEntries = 0;
    let clearCount = 0;
    const fakeAppInstance = {
      router: {
        clear: () => {
          clearCount++;
          globalThis.__routeEntries = 0;
        }
      },
      socketRouter: { clear: () => {} },
      logger: { error: () => {}, _write: () => {} }
    };

    const runtime = makeRuntime(fakeAppInstance, {
      routes: routesDir,
      controllers: path.join(root, 'controllers')
    }, new Set([routeFile]));

    await runtime.initRouteHashes();
    assert.equal(clearCount, 0);

    const controllerFile = path.join(root, 'controllers', 'home.js');
    await fs.writeFile(controllerFile, 'export default class HomeController {}\n');
    await runtime.processFile(controllerFile);

    assert.equal(clearCount, 0);
    assert.equal(globalThis.__routeEntries, 0);

    await fs.writeFile(routeFile, 'globalThis.__routeEntries = (globalThis.__routeEntries || 0) + 2;\nexport default {};\n');
    await runtime.processFile(routeFile);

    assert.equal(clearCount, 1);
    assert.equal(globalThis.__routeEntries, 2);

    delete globalThis.__routeEntries;
  });

  it('respects directory boundaries when processing file changes', async () => {
    let reloaded = false;
    const fakeAppInstance = {
      router: { clear: () => { reloaded = true; } },
      socketRouter: { clear: () => {} },
      logger: { error: () => {}, _write: () => {} }
    };
    const runtime = makeRuntime(fakeAppInstance, {
      routes: path.join(root, 'routes'),
      controllers: path.join(root, 'controllers')
    });

    const siblingFile = path.join(root, 'controllers_backup', 'test.js');
    await runtime.processFile(siblingFile);
    assert.equal(reloaded, false);

    const validFile = path.join(root, 'controllers', 'home.js');
    await runtime.processFile(validFile);
    assert.equal(reloaded, true);
  });

  it('ignores non js file removals and handles removals safely', async () => {
    let reloaded = false;
    const fakeAppInstance = {
      router: { clear: () => { reloaded = true; } },
      socketRouter: { clear: () => {} },
      logger: { error: () => {}, _write: () => {} }
    };
    const runtime = makeRuntime(fakeAppInstance, {
      routes: path.join(root, 'routes'),
      controllers: path.join(root, 'controllers')
    });

    await runtime.processRemove(path.join(root, 'controllers', '.DS_Store'));
    assert.equal(reloaded, false);

    await runtime.processRemove(path.join(root, 'controllers', 'home.js'));
    assert.equal(reloaded, true);
  });

  it('processes atomic file replacements during remove events', async () => {
    let reloaded = false;
    const app = fakeApp();
    app.router.clear = () => { reloaded = true; };
    const runtime = makeRuntime(app, {
      routes: path.join(root, 'routes'),
      controllers: path.join(root, 'controllers')
    });
    const targetFile = path.join(root, 'routes', 'web.js');
    await fs.writeFile(targetFile, 'export default {};\n');

    runtime.handleRemove(targetFile);
    await new Promise(r => setTimeout(r, 250));
    assert.equal(reloaded, true);
  });

  it('preserves existing routes when reloaded route file fails with syntax error', async () => {
    const routesDir = path.join(root, 'routes');
    const routeFile = path.join(routesDir, 'atomic_routes.js');
    await fs.writeFile(routeFile, 'Route.get("/live-endpoint", () => "ok");\nexport default {};\n');

    const app = new App({ enableWatcher: false, enableQueue: false });
    const runtime = makeRuntime(app, {}, new Set([routeFile]));

    await runtime.reloadAllRoutes({ force: true });
    assert.ok(routerBridge.getRoutes(app.router).some(r => r.pathPattern === '/live-endpoint'));

    await fs.writeFile(routeFile, 'syntax error {{{ invalid javascript\n');
    await runtime.reloadAllRoutes({ force: true });

    assert.ok(routerBridge.getRoutes(app.router).some(r => r.pathPattern === '/live-endpoint'), 'existing routes must remain intact on syntax error');
    await app.close();
  });

  it('links active socket clients to temporary socket router during reload', async () => {
    const routesDir = path.join(root, 'routes');
    const routeFile = path.join(routesDir, 'socket_reload.js');
    await fs.writeFile(
      routeFile,
      'let capturedClients = null;\nSocket.on("ping", () => {});\nif (Socket) globalThis.__tempSocketRouter = route.router?.app?.socketRouter;\nexport default {};\n'
    );

    const app = new App({ enableWatcher: false, enableQueue: false });
    const dummyClient = { id: 'client-1' };
    getSocketRouterState(app.socketRouter).clients().add(dummyClient);

    const runtime = makeRuntime(app, {}, new Set([routeFile]));

    await runtime.reloadAllRoutes({ force: true });

    assert.ok(globalThis.__tempSocketRouter);
    assert.strictEqual(getSocketRouterState(globalThis.__tempSocketRouter).clients().has(dummyClient), true);
    assert.ok(getSocketRouterState(app.socketRouter).events()['ping']);
    await app.close();
    delete globalThis.__tempSocketRouter;
  });

  it('resolves active route urls through fallback router during reload window', async () => {
    const routesDir = path.join(root, 'routes');
    const routeFile = path.join(routesDir, 'url_reload.js');
    await fs.writeFile(
      routeFile,
      'let resolvedUrl = null;\ntry { resolvedUrl = route("existing.name"); } catch {}\nglobalThis.__resolvedUrlDuringReload = resolvedUrl;\nglobalThis.__appAccessDuringReload = Boolean(route.router?.app?.views && route.router?.app?.db && route.router?.app?.models && route.router?.app?.router);\nRoute.get("/new-endpoint", () => "ok").name("new.name");\nexport default {};\n'
    );

    const app = new App({ enableWatcher: false, enableQueue: false });
    app.router.get('/existing-endpoint', () => 'existing').name('existing.name');

    const runtime = makeRuntime(app, {}, new Set([routeFile]));

    await runtime.reloadAllRoutes({ force: true });

    assert.equal(globalThis.__resolvedUrlDuringReload, '/existing-endpoint');
    assert.equal(globalThis.__appAccessDuringReload, true);
    assert.equal(route('new.name'), '/new-endpoint');
    await app.close();
    delete globalThis.__resolvedUrlDuringReload;
    delete globalThis.__appAccessDuringReload;
  });
});

describe('Watcher app lifecycle', () => {
  it('cleanly closes filesystem watcher on app close', async () => {
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-watcher-close-'));
    try {
      const app = new App({ enableWatcher: true, enableQueue: false, env: 'local', basePath: tmpBase });
      await assert.doesNotReject(() => app.close());
    } finally {
      await fs.rm(tmpBase, { recursive: true, force: true });
    }
  });

  it('watches public js and css component directories', () => {
    const watcher = new Watcher(fakeApp());
    const defaultPaths = watcher.getDefaultWatchPaths();
    assert.ok(defaultPaths.publicJsComponents.endsWith(path.join('public', 'js', 'components')));
    assert.ok(defaultPaths.publicCssComponents.endsWith(path.join('public', 'css', 'components')));
    assert.ok(defaultPaths.views.endsWith('views'));
    assert.ok(defaultPaths.env.endsWith('.env'));
    assert.ok(defaultPaths.envTesting.endsWith('.env.testing'));
  });

  it('restarts on edits to either watched env file only when a watchdog supervises the process', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-watcher-env-'));
    const origExit = process.exit;
    const origSupervised = process.env.DSTRN_SUPERVISED;
    const exitCodes = [];
    const hotMessages = [];
    try {
      const app = fakeApp();
      app.basePath = root;
      app.logger = { error: () => {}, warn: () => {}, info: () => {}, debug: () => {}, hot: (m) => hotMessages.push(m) };
      const runtime = makeRuntime(app, {
        env: path.join(root, '.env'),
        envTesting: path.join(root, '.env.testing'),
        config: path.join(root, 'config')
      });
      process.exit = (code) => { exitCodes.push(code); };

      delete process.env.DSTRN_SUPERVISED;
      await runtime.processFile(path.join(root, '.env.testing'));
      await runtime.processFile(path.join(root, '.env'));
      await runtime.processFile(path.join(root, 'other', '.env.testing'));
      await runtime.processFile(path.join(root, 'config', 'app.js'));

      assert.deepEqual(exitCodes, []);
      assert.equal(hotMessages.filter(m => m.includes('no watchdog supervising')).length, 3);
      assert.equal(hotMessages.filter(m => m.includes('restarting server')).length, 0);

      hotMessages.length = 0;
      process.env.DSTRN_SUPERVISED = '1';
      await runtime.processFile(path.join(root, '.env.testing'));
      await runtime.processFile(path.join(root, '.env'));
      await runtime.processFile(path.join(root, 'config', 'app.js'));

      assert.deepEqual(exitCodes, [51, 51, 51]);
      assert.equal(hotMessages.filter(m => m.includes('restarting server')).length, 3);
    } finally {
      process.exit = origExit;
      if (origSupervised === undefined) delete process.env.DSTRN_SUPERVISED;
      else process.env.DSTRN_SUPERVISED = origSupervised;
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('watch starts chokidar and reacts to view and route file edits', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-watcher-start-'));
    const watcherSeen = [];
    let watcher;
    try {
      for (const dir of ['routes', 'controllers', 'middlewares', 'models', 'views', 'config', path.join('native', 'plugins'), path.join('public', 'js', 'components'), path.join('public', 'css', 'components')]) {
        await fs.mkdir(path.join(root, dir), { recursive: true });
      }
      const viewFile = path.join(root, 'views', 'page.d');
      await fs.writeFile(viewFile, '<p>one</p>', 'utf8');
      const routeFile = path.join(root, 'routes', 'web.js');
      const routeSource = (label) => `globalThis.__watch_reloaded = (globalThis.__watch_reloaded || []); globalThis.__watch_reloaded.push('${label}');\nexport default {};\n`;
      await fs.writeFile(routeFile, routeSource('v1'), 'utf8');
      delete globalThis.__watch_reloaded;

      let clears = 0;
      let routerClears = 0;
      const app = fakeApp();
      app.basePath = root;
      app.views = { clearCache: () => { clears++; } };
      app.router = { clear: () => { routerClears++; } };
      app.logger = { error: (m) => watcherSeen.push(String(m)), warn: () => {}, info: () => {}, debug: () => {}, hot: () => {} };

      watcher = new Watcher(app);
      await watcher.watch();
      await new Promise((resolve) => setTimeout(resolve, 150));

      const waitFor = async (predicate, label) => {
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          if (predicate()) return;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.fail(`timed out waiting for ${label}; clears=${clears} routerClears=${routerClears} reloaded=${JSON.stringify(globalThis.__watch_reloaded)} errors=${watcherSeen.join('; ')}`);
      };

      await fs.writeFile(viewFile, '<p>two</p>', 'utf8');
      await waitFor(() => clears > 0, 'views cache clear after view edit');

      await fs.writeFile(routeFile, routeSource('v2'), 'utf8');
      await waitFor(() => (globalThis.__watch_reloaded || []).includes('v2'), 'route reload after route edit');
      assert.ok(routerClears >= 1, 'route reload must clear the previous router');
    } finally {
      if (watcher) await watcher.close();
      delete globalThis.__watch_reloaded;
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('clears the views cache when a view file changes or is removed', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-watcher-views-'));
    try {
      let clears = 0;
      const app = fakeApp();
      app.basePath = root;
      app.views = { clearCache: () => { clears++; } };
      const viewsDir = path.join(root, 'views');
      const runtime = makeRuntime(app, { views: viewsDir });
      const viewFile = path.join(viewsDir, 'page.d');
      await fs.mkdir(viewsDir, { recursive: true });
      await fs.writeFile(viewFile, '<p>x</p>', 'utf8');

      await runtime.processFile(viewFile);
      assert.equal(clears, 1);

      await runtime.processFile(path.join(root, 'elsewhere.d'));
      assert.equal(clears, 1);

      await runtime.processRemove(viewFile);
      assert.equal(clears, 2);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('failed component rebuild on removal keeps the views cache and logs the error', async () => {
    Config.register('app', { env: 'local', debug: false });
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-watcher-remove-'));
    try {
      let clears = 0;
      const errors = [];
      const app = fakeApp();
      app.basePath = root;
      app.views = { clearCache: () => { clears++; } };
      app.logger = { error: (m) => errors.push(m), warn: () => {}, info: () => {}, debug: () => {}, hot: () => {} };
      const compDir = path.join(root, 'public', 'js', 'components');
      await fs.mkdir(compDir, { recursive: true });
      const badFile = path.join(compDir, 'badComp.js');
      await fs.writeFile(badFile, 'class BadComp extends {\n', 'utf8');

      const runtime = makeRuntime(app, { publicJsComponents: compDir });
      await runtime.processRemove(badFile);

      assert.equal(clears, 0);
      assert.ok(errors.some(m => String(m).includes('component bundle failed')), errors.join('\n'));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('logs hot reload events using public methods with safe fallback', () => {
    let loggedHot = null;
    let loggedInfo = null;

    const watcherWithHot = makeRuntime({ logger: { hot: (m) => { loggedHot = m; } } });
    watcherWithHot.logHot('hot event');
    assert.equal(loggedHot, 'hot event');

    const watcherWithInfo = makeRuntime({ logger: { info: (m) => { loggedInfo = m; } } });
    watcherWithInfo.logHot('info event');
    assert.equal(loggedInfo, 'info event');

    const watcherWithConsole = makeRuntime({ logger: console });
    assert.doesNotThrow(() => watcherWithConsole.logHot('console event'));
  });

  it('resolves projectRoot from app basePath when configured', () => {
    const customBase = '/tmp/custom-app-root';
    const watcher = new Watcher({ basePath: customBase, ...fakeApp() });
    assert.equal(watcher.projectRoot, customBase);
    const paths = watcher.getDefaultWatchPaths();
    assert.equal(paths.routes, path.join(customBase, 'routes'));
  });

  it('falls back to config or cwd when app basePath is missing', () => {
    const watcher = new Watcher({});
    assert.equal(watcher.projectRoot, process.cwd());
  });
});

describe('watcher restart requests', () => {
  const origExit = process.exit;
  const origSupervised = process.env.DSTRN_SUPERVISED;
  const origWorker = process.env.DSTRN_WORKER;
  let tmpDir;
  let exitCodes;
  let hotMessages;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-watcher-'));
    exitCodes = [];
    hotMessages = [];
    process.exit = (code) => { exitCodes.push(code); };
    delete process.env.DSTRN_SUPERVISED;
    delete process.env.DSTRN_WORKER;
  });

  afterEach(async () => {
    process.exit = origExit;
    if (origSupervised === undefined) delete process.env.DSTRN_SUPERVISED;
    else process.env.DSTRN_SUPERVISED = origSupervised;
    if (origWorker === undefined) delete process.env.DSTRN_WORKER;
    else process.env.DSTRN_WORKER = origWorker;
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  function makeRestartRuntime(watchPaths) {
    const app = fakeApp();
    app.logger = { error: () => {}, warn: () => {}, info: () => {}, debug: () => {}, hot: (m) => hotMessages.push(m) };
    return makeRuntime(app, watchPaths);
  }

  it('exits 51 on env edits when the watchdog supervises this process', async () => {
    process.env.DSTRN_SUPERVISED = '1';
    const runtime = makeRestartRuntime({ env: path.join(tmpDir, '.env') });
    await runtime.processFile(path.join(tmpDir, '.env'));
    assert.deepEqual(exitCodes, [51]);
    assert.ok(hotMessages.some(m => m.includes('restarting server')));
  });

  it('exits 51 on config edits when the watchdog supervises this process', async () => {
    process.env.DSTRN_SUPERVISED = '1';
    const configDir = path.join(tmpDir, 'config');
    await fs.mkdir(configDir, { recursive: true });
    const runtime = makeRestartRuntime({ config: configDir });
    await runtime.processFile(path.join(configDir, 'app.js'));
    assert.deepEqual(exitCodes, [51]);
    assert.ok(hotMessages.some(m => m.includes('restarting server')));
  });

  it('does not exit on env edits for an unsupervised worker process', async () => {
    process.env.DSTRN_WORKER = '1';
    const runtime = makeRestartRuntime({ env: path.join(tmpDir, '.env') });
    await runtime.processFile(path.join(tmpDir, '.env'));
    assert.deepEqual(exitCodes, []);
    assert.ok(hotMessages.some(m => m.includes('no watchdog')));
  });

  it('does not exit on config edits without a supervisor marker', async () => {
    const configDir = path.join(tmpDir, 'config');
    await fs.mkdir(configDir, { recursive: true });
    const runtime = makeRestartRuntime({ config: configDir });
    await runtime.processFile(path.join(configDir, 'session.js'));
    assert.deepEqual(exitCodes, []);
    assert.ok(hotMessages.some(m => m.includes('no watchdog')));
  });

  it('exits 51 on env and config unlink when the watchdog supervises this process', async () => {
    process.env.DSTRN_SUPERVISED = '1';
    const configDir = path.join(tmpDir, 'config');
    await fs.mkdir(configDir, { recursive: true });
    const runtime = makeRestartRuntime({ env: path.join(tmpDir, '.env'), config: configDir });
    await runtime.processRemove(path.join(tmpDir, '.env'));
    await runtime.processRemove(path.join(configDir, 'session.js'));
    assert.deepEqual(exitCodes, [51, 51]);
    assert.equal(hotMessages.filter(m => m.includes('restarting server')).length, 2);
  });

  it('does not exit on env and config unlink without a supervisor marker', async () => {
    process.env.DSTRN_WORKER = '1';
    const configDir = path.join(tmpDir, 'config');
    await fs.mkdir(configDir, { recursive: true });
    const runtime = makeRestartRuntime({ env: path.join(tmpDir, '.env'), config: configDir });
    await runtime.processRemove(path.join(tmpDir, '.env'));
    await runtime.processRemove(path.join(configDir, 'session.js'));
    assert.deepEqual(exitCodes, []);
    assert.equal(hotMessages.filter(m => m.includes('no watchdog')).length, 2);
  });

  it('does nothing on unlink of unrelated files', async () => {
    process.env.DSTRN_SUPERVISED = '1';
    const configDir = path.join(tmpDir, 'config');
    await fs.mkdir(configDir, { recursive: true });
    const runtime = makeRestartRuntime({ env: path.join(tmpDir, '.env'), config: configDir });
    await runtime.processRemove(path.join(tmpDir, 'other', 'thing.js'));
    await runtime.processRemove(path.join(tmpDir, 'other', 'readme.txt'));
    await runtime.processRemove(path.join(tmpDir, 'other', '.env'));
    assert.deepEqual(exitCodes, []);
    assert.deepEqual(hotMessages, []);
  });
});