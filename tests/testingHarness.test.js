/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { describe, it, before, after, assert, testApp, TestClient, DatabaseAssertions, Tester } from '../core/testing/index.js';
import { setActiveClient, registerClientFactory } from '../core/testing/Tester.js';
import App from '../core/App.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import Config from '../core/support/Config.js';
import { Auth } from '../core/Exports.js';
import { routerBridge } from './_internals.js';

describe('testing harness', () => {
  let app;

  before(async () => {
    Config.register('app', {
      env: 'testing',
      debug: false,
      url: 'http://localhost',
      key: 'test-app-key-32-chars-long-abc'
    });

    app = new App({ sessionDriver: 'memory' });

    app.router.get('/ping', (req, res) => {
      res.json({ pong: true });
    });

    app.router.post('/login', (req, res) => {
      if (req.body.name === 'admin') {
        res.cookie('token', 'secret123');
        return res.redirect('/dashboard');
      }
      return res.status(401).json({ error: 'unauthorized' });
    });

    app.router.get('/dashboard', (req, res) => {
      if (req.cookies.token === 'secret123') {
        return res.send('<h1>welcome admin</h1>');
      }
      return res.status(403).send('forbidden');
    });

    app.router.get('/user-profile', (req, res) => {
      const user = Auth.user();
      if (!user) {
        return res.status(401).json({ error: 'unauthenticated' });
      }
      return res.json({ id: user.id, email: user.email });
    });

    app.router.get('/tracked-endpoint', (req, res) => {
      res.json({ id: req.trackingId });
    }).track();

    app.router.get('/untracked-access-id', (req, res) => {
      res.json({ id: req.trackingId });
    });

    app.router.get('/order/:id', (req, res) => {
      res.json({ orderId: req.params.id });
    }).name('orders.show');
  });

  after(async () => {
    if (app) await app.close();
  });

  it('dispatches synthetic get request and asserts status and json', async () => {
    const client = await testApp(app);
    const res = await client.get('/ping');

    res.assertOk();
    res.assertStatus(200);
    res.assertJson({ pong: true });
    assert.deepEqual(res.json(), { pong: true });
  });

  it('dispatches synthetic head request and asserts status', async () => {
    const client = await testApp(app);
    const res = await client.head('/ping');

    res.assertOk();
    res.assertStatus(200);
  });

  it('handles post requests and maintains cookies across redirect', async () => {
    const client = await testApp(app);
    const loginRes = await client.post('/login', { name: 'admin' });

    loginRes.assertRedirect('/dashboard');
    assert.equal(loginRes.status, 302);

    const dashRes = await client.get('/dashboard');
    dashRes.assertOk();
    dashRes.assertSee('welcome admin');
    dashRes.assertDontSee('forbidden');
  });

  it('fails assertions cleanly when status or content does not match', async () => {
    const client = await testApp(app);
    const res = await client.post('/login', { name: 'wrong' });

    res.assertStatus(401);
    assert.throws(() => res.assertOk());
    assert.throws(() => res.assertStatus(200));
    assert.throws(() => res.assertSee('welcome admin'));
  });

  it('seeds session via actingAs', async () => {
    const client = await testApp(app);
    client.actingAs({ id: 42, email: 'user@example.com' });

    const res = await client.get('/user-profile');
    res.assertOk();
    res.assertJson({ id: 42, email: 'user@example.com' });

    client.actingAs({ id: 99, getKey: () => 99, email: 'custom@example.com' });
    const customRes = await client.get('/user-profile');
    customRes.assertOk();
    customRes.assertJson({ id: 99, email: 'custom@example.com' });
  });

  it('captures tracking id and response header on tracked route', async () => {
    const client = await testApp(app);
    const res = await client.get('/tracked-endpoint');

    res.assertOk();
    const id = res.headers['x-request-id'];
    assert.ok(id);
    res.assertJson({ id });
  });

  it('attaches response header when trackingId is accessed on untracked route', async () => {
    const client = await testApp(app);
    const res = await client.get('/untracked-access-id');

    res.assertOk();
    const id = res.headers['x-request-id'];
    assert.ok(id);
    res.assertJson({ id });
  });

  it('dispatches named routes via route helper', async () => {
    const client = await testApp(app);
    const res = await client.route('orders.show', { id: 123 });
    res.assertOk();
    res.assertJson({ orderId: '123' });
  });

  it('executes handler directly via call', async () => {
    const client = await testApp(app);
    const initialRouteCount = routerBridge.getRoutes(app.router).length;
    const res = await client.call((req, res) => res.json({ direct: true, param: req.params.test }), {
      uri: '/test-call/:test',
      params: { test: 'val' }
    });
    res.assertOk();
    res.assertJson({ direct: true, param: 'val' });
    assert.equal(routerBridge.getRoutes(app.router).length, initialRouteCount);
    const directReq = new Request({ method: 'GET', url: '/test-call/val', path: '/test-call/val', headers: {} }, app);
    const directRes = new Response({ setHeader() {}, writeHead() {}, end() {} }, app, directReq);
    assert.equal(app.router.route(directReq, directRes), false);
  });

  it('throws an error when .env.testing is missing', async () => {
    const prevApp = globalThis.__dframework_app;
    delete globalThis.__dframework_app;
    try {
      await assert.rejects(
        async () => { await testApp({ basePath: '/nonexistent/path' }); },
        /env\.testing file not found/
      );
    } finally {
      globalThis.__dframework_app = prevApp;
    }
  });

  it('enforces testing environment when preparing test client', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-test-env-'));
    const prevApp = globalThis.__dframework_app;
    delete globalThis.__dframework_app;
    try {
      fs.writeFileSync(path.join(tmp, '.env.testing'), 'APP_KEY=secret123456789012345678901234\n');
      process.env.APP_ENV = 'local';
      const client = await testApp({ basePath: tmp });
      assert.equal(process.env.APP_ENV, 'testing');
      assert.equal(process.env.NODE_ENV, 'testing');
      if (client.app) await client.app.close();
    } finally {
      globalThis.__dframework_app = prevApp;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fails loudly when config directory contains invalid file', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-test-cfg-'));
    const prevApp = globalThis.__dframework_app;
    delete globalThis.__dframework_app;
    try {
      fs.writeFileSync(path.join(tmp, '.env.testing'), 'APP_KEY=secret123456789012345678901234\n');
      const cfgDir = path.join(tmp, 'config');
      fs.mkdirSync(cfgDir);
      fs.writeFileSync(path.join(cfgDir, 'broken.js'), 'throw new Error("config load failure");');
      await assert.rejects(
        async () => { await testApp({ basePath: tmp }); },
        /\[testing\] failed to load config\/broken\.js/
      );
    } finally {
      globalThis.__dframework_app = prevApp;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('attaches custom headers and cookies across requests', async () => {
    let capturedHeader = null;
    let capturedCookie = null;
    app.router.get('/custom-headers', (req, res) => {
      capturedHeader = req.headers['x-custom-test'];
      capturedCookie = req.cookies['theme'];
      res.json({ ok: true });
    });

    const client = await testApp(app);
    client.withHeaders({ 'x-custom-test': 'hello-test' });
    client.withCookies({ theme: 'dark' });
    const res = await client.get('/custom-headers');
    res.assertOk();
    assert.equal(capturedHeader, 'hello-test');
    assert.equal(capturedCookie, 'dark');
  });

  it('bypasses csrf token injection when withoutCsrf is set', async () => {
    let capturedCsrf = null;
    app.router.post('/csrf-check', (req, res) => {
      capturedCsrf = req.headers['x-csrf-token'];
      res.json({ ok: true });
    });

    const client = await testApp(app);
    client.withoutCsrf();
    const res = await client.post('/csrf-check', { test: 1 });
    res.assertStatus(419);
    assert.equal(Boolean(capturedCsrf), false);
  });

  it('rolls back database transactions in useTransaction', async () => {
    let rolledBack = false;
    const fakeApp = {
      boot: async () => {},
      db: {
        driver: {},
        async transaction(fn) {
          try {
            await fn({});
          } catch (err) {
            if (err.message === '__test_rollback__') {
              rolledBack = true;
              return;
            }
            throw err;
          }
        }
      }
    };
    const client = new TestClient(fakeApp);
    await client.useTransaction(async () => {});
    assert.equal(rolledBack, true);
  });

  it('asserts database expectations with mock connection', async () => {
    const mockDb = {
      async query(sql, params) {
        if (params && params[0] === 'alice@example.com') {
          return [{ id: 1, email: 'alice@example.com' }];
        }
        return [];
      }
    };

    const dbAssertions = new DatabaseAssertions(mockDb);
    await dbAssertions.assertDatabaseHas('users', { email: 'alice@example.com' });
    await dbAssertions.assertDatabaseMissing('users', { email: 'bob@example.com' });

    await assert.rejects(async () => {
      await dbAssertions.assertDatabaseHas('users', { email: 'bob@example.com' });
    });
  });

  it('TestResponse assertions throw on mismatch', async () => {
    const { default: TestResponse } = await import('../core/testing/TestResponse.js');
    const res = new TestResponse(
      { statusCode: 200, headers: { 'x-custom': 'yes', location: '/home' } },
      Buffer.from(JSON.stringify({ ok: true, user: { id: 1 } }))
    );

    res.assertStatus(200);
    assert.throws(() => res.assertStatus(404), /expected HTTP status 404, received 200/);
    assert.throws(() => res.assertCreated(), /expected HTTP status 201, received 200/);
    assert.throws(() => res.assertNotFound(), /expected HTTP status 404, received 200/);

    res.assertJson({ ok: true });
    assert.throws(() => res.assertJson({ ok: false }), /expected response JSON to contain subset/);
    res.assertJsonMissing('admin');
    assert.throws(() => res.assertJsonMissing('ok'), /expected JSON to not contain key "ok"/);

    res.assertSee('ok');
    assert.throws(() => res.assertSee('missing text'), /expected response body to contain "missing text"/);
    res.assertDontSee('missing text');
    assert.throws(() => res.assertDontSee('ok'), /expected response body to not contain "ok"/);

    res.assertHeader('x-custom', 'yes');
    assert.throws(() => res.assertHeader('x-custom', 'no'), /expected header "x-custom"/);
    assert.throws(() => res.assertHeader('x-absent'), /expected response to have header "x-absent"/);

    assert.throws(() => res.assertRedirect(), /expected redirect status/);
    assert.throws(() => res.assertRedirect('/elsewhere'), /expected redirect status/);
  });
});

describe('Tester public delegations', () => {
  let delegationApp;

  before(() => {
    delegationApp = new App({ sessionDriver: 'memory' });
    const echo = (req, res) => {
      res.json({
        method: req.method,
        header: req.headers['x-custom-test'] || null,
        cookie: req.cookies.theme || null,
        userId: req.user?.id ?? null
      });
    };
    delegationApp.router.get('/echo-method', echo);
    delegationApp.router.post('/echo-method', echo);
    delegationApp.router.put('/echo-method', echo);
    delegationApp.router.patch('/echo-method', echo);
    delegationApp.router.delete('/echo-method', echo);
    delegationApp.router.get('/buffered-check', (req, res) => {
      res.json({
        header: req.headers['x-custom-test'] || null,
        cookie: req.cookies.theme || null,
        userId: Auth.user()?.id ?? null
      });
    });
    delegationApp.router.post('/buffered-check', (req, res) => {
      res.json({ ok: true });
    });
    delegationApp.router.get('/order/:id', (req, res) => {
      res.json({ orderId: req.params.id });
    }).name('orders.show');
  });

  after(async () => {
    Tester.restore();
    setActiveClient(null);
    if (delegationApp) await delegationApp.close();
  });

  it('delegates request and verb helpers to the active client in order', async () => {
    await testApp(delegationApp);

    const viaRequest = await Tester.request('GET', '/echo-method', null, { 'x-custom-test': 'req' });
    viaRequest.assertOk();
    assert.deepEqual(viaRequest.json(), { method: 'GET', header: 'req', cookie: null, userId: null });

    const viaGet = await Tester.get('/echo-method', { 'x-custom-test': 'get' });
    assert.equal(viaGet.json().method, 'GET');
    assert.equal(viaGet.json().header, 'get');

    const viaPost = await Tester.post('/echo-method', { a: 1 });
    assert.equal(viaPost.json().method, 'POST');

    const viaPut = await Tester.put('/echo-method', { a: 1 });
    assert.equal(viaPut.json().method, 'PUT');

    const viaPatch = await Tester.patch('/echo-method', { a: 1 });
    assert.equal(viaPatch.json().method, 'PATCH');

    const viaDelete = await Tester.delete('/echo-method', { a: 1 });
    assert.equal(viaDelete.json().method, 'DELETE');

    const viaHead = await Tester.head('/echo-method');
    viaHead.assertOk();

    const viaOptions = await Tester.options('/echo-method');
    assert.equal(viaOptions.status, 204);

    const viaRoute = await Tester.route('orders.show', { id: 123 });
    viaRoute.assertOk();
    assert.deepEqual(viaRoute.json(), { orderId: '123' });

    const viaCall = await Tester.call((req, res) => res.json({ direct: true, param: req.params.test }), {
      uri: '/tester-call/:test',
      params: { test: 'val' }
    });
    viaCall.assertOk();
    assert.deepEqual(viaCall.json(), { direct: true, param: 'val' });
  });

  it('buffers headers cookies user and csrf disablement until a client exists', async () => {
    setActiveClient(null);
    Tester.restore();

    assert.equal(Tester.withHeaders({ 'x-custom-test': 'buffered' }), Tester);
    assert.equal(Tester.withCookies({ theme: 'dark' }), Tester);
    assert.equal(Tester.actingAs({ id: 42, email: 'buffered@example.com' }), Tester);
    assert.equal(Tester.withoutCsrf(), Tester);

    await testApp(delegationApp);

    const res = await Tester.get('/buffered-check');
    res.assertOk();
    assert.deepEqual(res.json(), { header: 'buffered', cookie: 'dark', userId: 42 });

    const postRes = await Tester.post('/buffered-check', { ok: true });
    assert.equal(postRes.status, 419);
  });

  it('throws a diagnostic when no client factory is registered and no client exists', async () => {
    setActiveClient(null);
    registerClientFactory(null);
    try {
      await assert.rejects(
        async () => { await Tester.get('/ping'); },
        (err) => err.isDiagnostic && err.message.includes('no client factory registered')
      );
    } finally {
      registerClientFactory(testApp);
    }
  });

  it('tracks transaction opt in flags through the public object', () => {
    assert.equal(Tester.useDatabaseTransactions(), Tester);
    assert.equal(Tester.withoutDatabaseTransactions(), Tester);
  });
});

describe('Tester database delegations', () => {
  let tmp;
  let dbApp;

  before(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-tester-db-'));
    const dbPath = path.join(tmp, 'tester.sqlite');
    Config.register('database', { driver: 'sqlite', name: dbPath });

    const migrationsDir = path.join(tmp, 'database', 'migrations');
    const seedersDir = path.join(tmp, 'database', 'seeders');
    fs.mkdirSync(migrationsDir, { recursive: true });
    fs.mkdirSync(seedersDir, { recursive: true });
    fs.writeFileSync(path.join(migrationsDir, '001_create_widgets.js'), `
      export async function up({ Schema }) {
        await Schema.create('widgets', (table) => {
          table.increments('id');
          table.string('name');
        });
      }
      export async function down({ Schema }) {
        await Schema.dropIfExists('widgets');
      }
    `);
    fs.writeFileSync(path.join(seedersDir, 'WidgetSeeder.js'), `
      export async function run({ db }) {
        await db.query("INSERT INTO widgets (name) VALUES ('seeded')");
      }
    `);

    dbApp = new App({ basePath: tmp, enableWatcher: false, enableQueue: false });
    await testApp(dbApp);
  });

  after(async () => {
    Tester.restore();
    setActiveClient(null);
    if (dbApp) await dbApp.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('migrate seed and database assertions run through Tester', async () => {
    await Tester.migrate();
    await Tester.seed('WidgetSeeder');

    await Tester.assertDatabaseHas('widgets', { name: 'seeded' });
    await Tester.assertDatabaseMissing('widgets', { name: 'absent' });
    await Tester.assertDatabaseCount('widgets', 1);

    const result = await Tester.useTransaction(async () => {
      await dbApp.db.query("INSERT INTO widgets (name) VALUES ('transient')");
      return 'tx-result';
    });
    assert.equal(result, 'tx-result');
    await Tester.assertDatabaseCount('widgets', 1);
    await Tester.assertDatabaseMissing('widgets', { name: 'transient' });

    await Tester.rollback();
    await assert.rejects(
      async () => { await dbApp.db.query('SELECT * FROM widgets'); },
      /no such table/i
    );
  });
});
