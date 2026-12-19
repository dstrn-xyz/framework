/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs/promises';
import App from '../core/App.js';
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';
import Config from '../core/support/Config.js';
import { createMockReq, createMockRes } from './_mocks.js';
import { getActiveApp, appBridge, routeBridge, routerBridge } from './_internals.js';
import net from 'node:net';

describe('App core lifecycle and configuration management', () => {
  let app;
  let tempDir;
  let previousConfig = null;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dstrn-temp-app-lifecycle-'));
    previousConfig = {
      app: { present: Config.has('app'), value: Config.get('app') },
      session: { present: Config.has('session'), value: Config.get('session') }
    };
    Config.register('app', {
      env: 'local',
      debug: true,
      shield: false,
      port: 8250
    });
    Config.register('session', {
      driver: 'memory',
      cookie: 'sid_test',
      lifetime: 60
    });
  });

  afterEach(async () => {
    if (app) {
      try {
        await app.close();
      } catch {}
      app = null;
    }
    if (previousConfig) {
      for (const [name, snapshot] of Object.entries(previousConfig)) {
        // config has no single namespace delete so an absent namespace is restored as undefined which reads back as absent
        Config.register(name, snapshot.present ? snapshot.value : undefined);
      }
      previousConfig = null;
    }
    delete globalThis.__customRouteLoaded;
    delete globalThis.__routeOrder;
    delete globalThis.__bootObservedByCtor;
    delete globalThis.__appBootDone;
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {}
  });

  it('initializes with default options in local debug mode', () => {
    app = new App({
      enableWatcher: false,
      enableQueue: false
    });

    assert.equal(app.env, 'local');
    assert.equal(appBridge.isDebugEnabled(app), true);
    assert.equal(appBridge.isShieldEnabled(app), false);
    assert.equal(app.sessionDriver, 'memory');
    assert.equal(app.sessionCookieName, 'sid_test');
    assert.ok(app.views);
    assert.ok(app.router);
    assert.ok(app.socketRouter);
  });

  it('initializes in production mode with shield enabled', () => {
    Config.register('app', {
      env: 'production',
      debug: false,
      shield: true
    });

    app = new App({
      enableWatcher: false,
      enableQueue: false
    });

    assert.equal(app.env, 'production');
    assert.equal(appBridge.isShieldEnabled(app), true);
    assert.equal(appBridge.isDebugEnabled(app), false);
  });

  it('boots idempotently without re executing bootstrap steps', async () => {
    app = new App({
      enableWatcher: false,
      enableQueue: false
    });

    assert.equal(appBridge.isBooted(app), false);
    await app.boot();
    assert.equal(appBridge.isBooted(app), true);

    await app.boot();
    assert.equal(appBridge.isBooted(app), true);
  });

  it('registers and executes cleanup callbacks on close', async () => {
    app = new App({
      enableWatcher: false,
      enableQueue: false
    });

    let cleanupCalled = false;
    app.registerCleanup(() => {
      cleanupCalled = true;
    });

    await app.close();
    assert.equal(cleanupCalled, true);
  });

  it('allows registered cleanup callbacks to access database before disposal', async () => {
    app = new App({
      enableWatcher: false,
      enableQueue: false
    });

    let dbAvailableInCleanup = false;
    app.registerCleanup(() => {
      if (app.db && typeof app.db.query === 'function') {
        dbAvailableInCleanup = true;
      }
    });

    await app.close();
    assert.equal(dbAvailableInCleanup, true);
    assert.strictEqual(app.db, null);
  });

  it('closes queue before closing database during shutdown', async () => {
    app = new App({
      enableWatcher: false,
      enableQueue: false
    });

    const callOrder = [];
    appBridge.setQueue(app, {
      close: async () => {
        callOrder.push('queue');
      }
    });
    appBridge.setDb(app, {
      close: async () => {
        callOrder.push('db');
      }
    });

    await app.close();
    assert.deepEqual(callOrder, ['queue', 'db']);
  });

  it('enables static assets serving with custom root directory', () => {
    app = new App({
      enableWatcher: false,
      enableQueue: false
    });

    const customPublic = path.join(tempDir, 'public');
    app.serveStatic(customPublic);

    assert.equal(appBridge.getStaticAssets(app).enabled, true);
    assert.equal(appBridge.getStaticAssets(app).root, customPublic);
  });

  it('handles incoming request dispatch and routes correctly', async () => {
    app = new App({
      enableWatcher: false,
      enableQueue: false
    });

    await app.boot();
    app.router.get('/health', () => ({ ok: true }));

    const req = createMockReq({ url: '/health', path: '/health', method: 'GET' });
    const res = createMockRes();

    const handler = app.handler();
    await handler(req, res);

    assert.equal(res.statusCode, 200);
  });

  it('loads configuration via constructor', () => {
    Config.register('session', {
      driver: 'memory',
      cookie: 'custom_cookie',
      lifetime: 30
    });

    app = new App({
      enableWatcher: false,
      enableQueue: false
    });

    assert.equal(app.sessionCookieName, 'custom_cookie');
  });

  it('clears global app reference on close', async () => {
    app = new App({
      enableWatcher: false,
      enableQueue: false
    });
    assert.strictEqual(getActiveApp(), app);
    assert.strictEqual(typeof globalThis.app, 'function');
    assert.strictEqual(globalThis.app(), app);
    assert.strictEqual(globalThis.app('router'), app.router);

    await app.close();
    assert.strictEqual(getActiveApp(), null);
    assert.strictEqual(globalThis.app, undefined);
    assert.strictEqual(globalThis.Config, undefined);
    assert.strictEqual(globalThis.Storage, undefined);
    app = null;
  });

  it('falls back to active app router when Route.router is cleared', async () => {
    app = new App({
      enableWatcher: false,
      enableQueue: false
    });
    const { Route, DB, Socket, Job } = await import('../core/facades/index.js');
    assert.strictEqual(Route.router, app.router);
    assert.strictEqual(Socket.router, app.socketRouter);
    Route.router = null;
    assert.strictEqual(Route.router, app.router);
    delete Route.router;
    assert.strictEqual(Route.router, app.router);
    delete Socket.router;
    assert.strictEqual(Socket.router, app.socketRouter);
    assert.strictEqual('get' in Route, true);
    assert.strictEqual('post' in Route, true);
    assert.strictEqual('table' in DB, true);
    assert.strictEqual('on' in Socket, true);
    assert.strictEqual('dispatch' in Job, true);
    await app.close();
    app = null;
  });

  it('throws DiagnosticError on DB and Route access before app initialization', async () => {
    const { Route, DB } = await import('../core/facades/index.js');
    assert.strictEqual(getActiveApp(), null);
    assert.throws(
      () => DB.table('users'),
      (err) => err instanceof DiagnosticError && err.message.includes('DB facade used before app initialization')
    );
    assert.throws(
      () => Route.get('/x', () => { }),
      (err) => err instanceof DiagnosticError && err.message.includes('Route.get called before app initialization')
    );
  });

  it('allows safe promise inspection on unbooted facades', async () => {
    const { Route, DB, Socket, Job } = await import('../core/facades/index.js');
    assert.strictEqual(Route.then, undefined);
    assert.strictEqual(DB.then, undefined);
    assert.strictEqual(Socket.then, undefined);
    assert.strictEqual(Job.then, undefined);
    assert.strictEqual(await Promise.resolve(Route), Route);
    assert.strictEqual(await Promise.resolve(DB), DB);
    assert.strictEqual(await Promise.resolve(Socket), Socket);
    assert.strictEqual(await Promise.resolve(Job), Job);
  });

  it('clears active socket router state on close', async () => {
    app = new App({
      enableWatcher: false,
      enableQueue: false
    });
    let clearCalled = false;
    app.socketRouter.clear = () => {
      clearCalled = true;
    };
    await app.close();
    assert.equal(clearCalled, true);
    app = null;
  });

  it('assigns compiled handler to the active last registered route on duplicates', async () => {
    Config.register('app', {
      env: 'production',
      debug: false,
      shield: false,
      key: '0123456789abcdef0123456789abcdef'
    });
    app = new App({
      basePath: tempDir,
      enableWatcher: false,
      enableQueue: false
    });
    const h1 = (req, res) => res.send('first');
    const h2 = (req, res) => res.send('second');
    app.router.get('/duplicate', h1);
    app.router.get('/duplicate', h2);

    await app.listen(0);

    const [firstRoute, secondRoute] = routerBridge.getRoutes(app.router);
    assert.strictEqual(routeBridge.getCompiled(firstRoute), null);
    assert.equal(typeof routeBridge.getCompiled(secondRoute), 'function');

    const req = createMockReq({ url: '/duplicate', path: '/duplicate', method: 'GET' });
    const res = createMockRes();
    await app.handler()(req, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.state.body, 'second');
  });

  it('compiles and binds route handlers through build pipeline', async () => {
    Config.register('app', {
      env: 'production',
      debug: false,
      shield: false,
      key: '0123456789abcdef0123456789abcdef'
    });
    app = new App({
      basePath: tempDir,
      enableWatcher: false,
      enableQueue: false
    });
    app.router.get('/pipeline-test', () => 'ok');
    await app.listen(0);
    const route = routerBridge.getRoutes(app.router).find(r => r.pathPattern === '/pipeline-test');
    assert.equal(typeof routeBridge.getCompiled(route), 'function');
  });

  it('compiles controller route handlers relative to custom basePath with session analysis', async () => {
    const customBase = path.join(tempDir, 'custom-pipeline-app');
    const controllersDir = path.join(customBase, 'controllers');
    await fs.mkdir(controllersDir, { recursive: true });
    await fs.writeFile(
      path.join(controllersDir, 'PipelineController.js'),
      'export default class PipelineController { index() { return Session.get("key"); } }\n',
      'utf8'
    );

    Config.register('app', {
      env: 'production',
      debug: false,
      shield: false,
      key: '0123456789abcdef0123456789abcdef'
    });
    app = new App({
      basePath: customBase,
      enableWatcher: false,
      enableQueue: false
    });
    app.router.get('/custom-pipeline', 'PipelineController@index');
    await app.listen(0);
    const route = routerBridge.getRoutes(app.router).find(r => r.pathPattern === '/custom-pipeline');
    assert.equal(typeof routeBridge.getCompiled(route), 'function');
    assert.ok(routeBridge.getCompiled(route).toString().includes('hydrateSessionProfile'));
  });

  it('returns null and does not instantiate queue when app is closed', async () => {
    app = new App({
      enableWatcher: false,
      enableQueue: true
    });
    await app.close();
    assert.strictEqual(app.queue, null);
    assert.strictEqual(app.db, null);
  });

  it('loads routes and scheduler relative to custom basePath', async () => {
    const customBase = path.join(tempDir, 'custom-app');
    const routesDir = path.join(customBase, 'routes');
    await fs.mkdir(routesDir, { recursive: true });
    await fs.writeFile(path.join(routesDir, 'test.js'), 'globalThis.__customRouteLoaded = true;\n', 'utf8');

    app = new App({
      basePath: customBase,
      enableWatcher: false,
      enableQueue: false
    });

    await app.listen(0);
    assert.equal(globalThis.__customRouteLoaded, true);
    delete globalThis.__customRouteLoaded;
  });

  it('loads routes in deterministic sorted order', async () => {
    const customBase = path.join(tempDir, 'sorted-routes-app');
    const routesDir = path.join(customBase, 'routes');
    await fs.mkdir(routesDir, { recursive: true });
    await fs.writeFile(path.join(routesDir, 'b_route.js'), 'globalThis.__routeOrder = globalThis.__routeOrder || []; globalThis.__routeOrder.push("b");\n', 'utf8');
    await fs.writeFile(path.join(routesDir, 'a_route.js'), 'globalThis.__routeOrder = globalThis.__routeOrder || []; globalThis.__routeOrder.push("a");\n', 'utf8');

    app = new App({
      basePath: customBase,
      enableWatcher: false,
      enableQueue: false
    });

    globalThis.__routeOrder = [];
    await app.listen(0);
    assert.deepEqual(globalThis.__routeOrder, ['a', 'b']);
    delete globalThis.__routeOrder;
  });

  it('resets server reference on listen failure to allow clean retry', async () => {
    const blocker = net.createServer();
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const port = blocker.address().port;

    app = new App({
      enableWatcher: false,
      enableQueue: false
    });

    try {
      await assert.rejects(() => app.listen(port, '127.0.0.1'));
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }

    const server = await app.listen(port, '127.0.0.1');
    assert.ok(server);
  });

  it('listen rejects when a route file throws during import', async () => {
    const customBase = path.join(tempDir, 'broken-routes-app');
    const routesDir = path.join(customBase, 'routes');
    await fs.mkdir(routesDir, { recursive: true });
    await fs.writeFile(path.join(routesDir, 'broken.js'), 'throw new Error("route file syntax error");\n', 'utf8');

    app = new App({
      basePath: customBase,
      enableWatcher: false,
      enableQueue: false
    });

    await assert.rejects(
      () => app.listen(0),
      (err) => {
        assert.ok(err.message.includes('route file syntax error'));
        return true;
      }
    );
  });

  it('initializes all subsystems with app reference in unified boot sequence', () => {
    app = new App({
      enableWatcher: false,
      enableQueue: true
    });

    assert.equal(app.router.app, app);
    assert.equal(app.socketRouter.app, app);
    assert.equal(app.errorHandler.app, app);
    assert.equal(app.sessionStore.app, app);
    assert.equal(app.queue.app, app);
    assert.equal(app.views.app, app);
    assert.equal(typeof app.handler(), 'function');
  });

  it('prevents multiple application instances per process', () => {
    app = new App({
      enableWatcher: false,
      enableQueue: false
    });

    assert.throws(
      () => new App({ enableWatcher: false, enableQueue: false }),
      (err) => {
        assert.ok(err instanceof DiagnosticError);
        assert.ok(err.message.includes('only a single dframework application instance may run per process'));
        return true;
      }
    );
  });

  it('allows creating a new application instance after previous instance is closed', async () => {
    app = new App({
      enableWatcher: false,
      enableQueue: false
    });
    await app.close();
    app = null;

    app = new App({
      enableWatcher: false,
      enableQueue: false
    });
    assert.ok(app);
  });

  it('cleans up resources and resets state if initialization throws', () => {
    class StartupError extends Error {}
    const failingOpts = {
      enableWatcher: false,
      get enableQueue() {
        throw new StartupError('queue startup failure');
      }
    };

    assert.throws(
      () => new App(failingOpts),
      StartupError
    );
    assert.strictEqual(getActiveApp(), null);

    app = new App({
      enableWatcher: false,
      enableQueue: false
    });
    assert.ok(app);
  });

  it('defers sync controller instantiation during production listen until after boot finishes', async () => {
    const prodBase = path.join(tempDir, 'prod-defer-app');
    const controllersDir = path.join(prodBase, 'controllers');
    const routesDir = path.join(prodBase, 'routes');
    const viewsDir = path.join(prodBase, 'views');
    await fs.mkdir(controllersDir, { recursive: true });
    await fs.mkdir(routesDir, { recursive: true });
    await fs.mkdir(viewsDir, { recursive: true });
    await fs.writeFile(path.join(prodBase, '.env'), 'APP_ENV=production\nAPP_KEY=0123456789abcdef0123456789abcdef\n', 'utf8');
    Config.register('app', { env: 'production', debug: false, shield: false, port: 0, key: '0123456789abcdef0123456789abcdef' });

    globalThis.__bootObservedByCtor = [];
    globalThis.__appBootDone = false;

    await fs.writeFile(
      path.join(controllersDir, 'BootCheckController.js'),
      `
        export default class BootCheckController {
          constructor() {
            globalThis.__bootObservedByCtor.push(globalThis.__appBootDone);
          }
          index(req, res) {
            return res.json({ booted: true });
          }
        }
      `,
      'utf8'
    );
    await fs.writeFile(path.join(routesDir, 'web.js'), '', 'utf8');

    try {
      app = new App({
        basePath: prodBase,
        env: 'production',
        enableWatcher: false,
        enableQueue: false
      });
      app.router.get('/boot-check', 'BootCheckController@index');

      const origBoot = app.boot.bind(app);
      app.boot = async () => {
        const res = await origBoot();
        globalThis.__appBootDone = true;
        return res;
      };

      const server = await app.listen(0);
      assert.ok(server);
      assert.deepEqual(globalThis.__bootObservedByCtor, [true]);

      const route = routerBridge.getRoutes(app.router).find(r => r.pathPattern === '/boot-check');
      assert.equal(routeBridge.getCompiled(route).isAsync, false);
    } finally {
      delete globalThis.__bootObservedByCtor;
      delete globalThis.__appBootDone;
    }
  });
});
