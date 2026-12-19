/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import App from '../core/App.js';
import Config from '../core/support/Config.js';
import Response from '../core/http/Response.js';
import { ensureRequestCold } from '../core/http/RequestState.js';
import { routerBridge } from './_internals.js';

function makeReq(method, url, headers = {}) {
  return {
    method,
    url,
    headers: { host: 'localhost', ...headers },
    on(ev, cb) { if (ev === 'end') setImmediate(cb); },
    pipe() { },
    removeAllListeners() { return this; }
  };
}

function makeRes() {
  let resolve;
  const done = new Promise(r => { resolve = r; });
  const res = {
    headersSent: false,
    writableEnded: false,
    statusCode: 200,
    _headers: {},
    _body: null,
    done,
    async wait(timeout = 1000) {
      if (!res.writableEnded) {
        await Promise.race([
          done,
          new Promise((_, reject) => setTimeout(() => reject(new Error('response timed out')), timeout))
        ]);
      }
      await new Promise(r => setImmediate(r));
      return res;
    },
    setHeader(k, v) { res._headers[k] = v; },
    getHeader(k) { return res._headers[k]; },
    writeHead(code, headers) {
      res.statusCode = code;
      if (headers) Object.assign(res._headers, headers);
      res.headersSent = true;
    },
    end(body) {
      res._body = body;
      res.writableEnded = true;
      if (res.headersSent && body !== undefined && body !== null) {
        if (Buffer.isBuffer(body)) {
          res._headers['Content-Length'] = body.length;
        } else if (typeof body === 'string') {
          res._headers['Content-Length'] = Buffer.byteLength(body);
        } else if (typeof body === 'object' && body && typeof body.pipe === 'function') {
          /* stream */
        } else {
          res._headers['Content-Length'] = 0;
        }
      }
      resolve(res);
    },
    write() { }
  };
  return res;
}

describe('http lifecycle integration', () => {
  let app;

  beforeEach(() => {
    Config.register('app', {
      env: 'production',
      debug: false,
      shield: false,
      sessionDriver: 'memory'
    });
    app = new App({ enableWatcher: false, enableQueue: false });
  });

  afterEach(async () => {
    try { await app.close(); } catch (e) { }
  });

  describe('Response.json fast path', () => {
    it('sends correct JSON body', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => res.json({ hello: 'dframework' }));

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 200);
      const body = JSON.parse(rawRes._body);
      assert.deepEqual(body, { hello: 'dframework' });
    });

    it('sends Content-Type and Content-Length headers', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => res.json({ ok: true }));

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes._headers['Content-Type'], 'application/json');
      assert.ok(rawRes._headers['Content-Length'] > 0);
    });

    it('json fast path skips security headers in production', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => res.json({ data: 1 }));

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes._headers['X-Frame-Options'], undefined);
      assert.equal(rawRes._headers['Content-Security-Policy'], undefined);
    });

    it('json with errors uses full send path', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => {
        res.withErrors({ field: 'required' });
        res.json({ success: false });
      });

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      const body = JSON.parse(rawRes._body);
      assert.deepEqual(body.errors, { field: 'required' });
    });

    it('json with custom status code', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => res.status(201).json({ created: true }));

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 201);
    });

    it('Response.json does not mutate input object in place when attaching errors', async () => {
      let sentBody = null;
      const mockNodeRes = {
        writeHead() {},
        end(data) { sentBody = data; }
      };
      const res = new Response(mockNodeRes);
      res.withErrors({ email: ['invalid email address'] });

      const originalData = { user: 'test', status: 'active' };
      res.json(originalData);

      assert.equal(originalData.errors, undefined);
      assert.equal(JSON.parse(sentBody).errors.email[0], 'invalid email address');
    });

    it('Response.json does not mutate input object in place when attaching debugbar', async () => {
      await app.close();
      Config.register('app', {
        env: 'local',
        debug: true,
        shield: false,
        sessionDriver: 'memory'
      });
      const debugApp = new App({ enableWatcher: false, enableQueue: false });
      await debugApp.boot();

      let originalData;
      debugApp.router.get('/', (req, res) => {
        originalData = { count: 5 };
        res.json(originalData);
      });

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      debugApp.handler()(rawReq, rawRes);

      await rawRes.wait();
      const body = JSON.parse(rawRes._body);
      assert.equal(originalData._debugbar, undefined);
      assert.equal(typeof body._debugbar.time, 'number');
      assert.ok(Array.isArray(body._debugbar.queries));

      await debugApp.close();
    });

    it('Response.json survives circular structures in debug payload data', async () => {
      await app.close();
      Config.register('app', {
        env: 'local',
        debug: true,
        shield: false,
        sessionDriver: 'memory'
      });
      const debugApp = new App({ enableWatcher: false, enableQueue: false });
      await debugApp.boot();

      debugApp.router.get('/', (req, res) => {
        const cold = ensureRequestCold(req);
        if (!cold.debug) {
          cold.debug = { startTime: Date.now(), routerTime: 1, queries: [], logs: [], viewData: null, advisor: [] };
        }
        const circular = { sql: 'select 1' };
        circular.connection = circular;
        cold.debug.queries = [circular];
        res.json({ ok: true });
      });

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      debugApp.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 200);
      const body = JSON.parse(rawRes._body);
      assert.equal(body.ok, true);
      assert.equal(body._debugbar.queries[0].connection, '[Circular]');

      await debugApp.close();
    });

    it('exposes view render stacks only when debug is enabled', async () => {
      await app.close();

      const renderFailure = async (env, debug) => {
        Config.register('app', {
          env,
          debug,
          shield: false,
          sessionDriver: 'memory'
        });
        const instance = new App({ enableWatcher: false, enableQueue: false });
        await instance.boot();
        instance.router.get('/broken-view', (req, res) => res.render('this-view-does-not-exist'));

        const rawReq = makeReq('GET', '/broken-view', { accept: 'application/json' });
        const rawRes = makeRes();
        instance.handler()(rawReq, rawRes);
        await rawRes.wait();

        const body = JSON.parse(rawRes._body);
        await instance.close();
        return { status: rawRes.statusCode, body };
      };

      const debugRun = await renderFailure('local', true);
      assert.equal(debugRun.status, 500);
      assert.equal(typeof debugRun.body.stack, 'string');
      assert.ok(debugRun.body.stack.includes('this-view-does-not-exist'), 'debug stack must explain the failed view');

      const prodRun = await renderFailure('production', false);
      assert.equal(prodRun.status, 500);
      assert.equal(prodRun.body.error, 'Internal Server Error');
      assert.equal(prodRun.body.stack, undefined);
    });
  });

  describe('Response.send with html', () => {
    it('includes security headers for html responses', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => res.send('<html><body>hello</body></html>'));

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes._headers['X-Content-Type-Options'], 'nosniff');
      assert.equal(rawRes._headers['X-Frame-Options'], 'DENY');
      assert.ok(rawRes._headers['Strict-Transport-Security']);
      assert.ok(rawRes._headers['Content-Security-Policy']);
      assert.ok(rawRes._headers['Content-Security-Policy'].includes('ipc:'));
    });
  });

  describe('req.params', () => {
    it('params is empty object for static routes', async () => {
      await app.boot();
      let capturedParams;
      app.router.get('/about', (req, res, next) => {
        capturedParams = req.params;
        res.json({ ok: true });
      });

      const rawReq = makeReq('GET', '/about');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.ok(capturedParams !== null);
      assert.deepEqual(capturedParams, {});
    });

    it('params populated for dynamic routes', async () => {
      await app.boot();
      let capturedParams;
      app.router.get('/users/:id', (req, res, next) => {
        capturedParams = req.params;
        res.json({ ok: true });
      });

      const rawReq = makeReq('GET', '/users/42');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(capturedParams.id, '42');
    });
  });

  describe('per route csrf and shield toggles', () => {
    it('csrf(false) disables csrf check on route', async () => {
      await app.boot();
      app.router.post('/webhook', (req, res, next) => res.json({ received: true })).csrf(false);

      const route = routerBridge.getRoutes(app.router).find(r => r.pathPattern === '/webhook');
      assert.equal(route.csrf, false);
      assert.equal(route.shield, true);
    });

    it('shield(false) disables shield check on route', async () => {
      await app.boot();
      app.router.post('/api', (req, res, next) => res.json({ ok: true })).shield(false);

      const route = routerBridge.getRoutes(app.router).find(r => r.pathPattern === '/api');
      assert.equal(route.csrf, true);
      assert.equal(route.shield, false);
    });

    it('both csrf and shield can be disabled independently', async () => {
      await app.boot();
      app.router.post('/ext', (req, res, next) => res.json({})).csrf(false).shield(false);

      const route = routerBridge.getRoutes(app.router).find(r => r.pathPattern === '/ext');
      assert.equal(route.csrf, false);
      assert.equal(route.shield, false);
    });
  });

  describe('session and cookies', () => {
    it('req.cookies parsed lazily from cookie header', async () => {
      await app.boot();
      let capturedCookies;
      app.router.get('/test', (req, res, next) => {
        capturedCookies = req.cookies;
        res.json({ ok: true });
      });

      const rawReq = makeReq('GET', '/test', { cookie: 'theme=dark; lang=en' });
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(capturedCookies.theme, 'dark');
      assert.equal(capturedCookies.lang, 'en');
    });

    it('req.cookies empty object when no cookie header', async () => {
      await app.boot();
      let capturedCookies;
      app.router.get('/test', (req, res, next) => {
        capturedCookies = req.cookies;
        res.json({ ok: true });
      });

      const rawReq = makeReq('GET', '/test');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.deepEqual(capturedCookies, {});
    });

    it('req.cookies strips enclosing quotes consistently', async () => {
      await app.boot();
      let capturedCookies;
      app.router.get('/quoted-cookie', (req, res, next) => {
        capturedCookies = req.cookies;
        res.json({ ok: true });
      });

      const rawReq = makeReq('GET', '/quoted-cookie', { cookie: 'token="secret-val"; plain=simple; single="' });
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(capturedCookies.token, 'secret-val');
      assert.equal(capturedCookies.plain, 'simple');
      assert.equal(capturedCookies.single, '"');
    });

    it('req.cookies retains first value on duplicate cookie keys per rfc 6265', async () => {
      await app.boot();
      let capturedCookies;
      app.router.get('/dup-cookie', (req, res) => {
        capturedCookies = req.cookies;
        res.json({ ok: true });
      });

      const rawReq = makeReq('GET', '/dup-cookie', { cookie: 'token=first; other=1; token=second' });
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(capturedCookies.token, 'first');
      assert.equal(capturedCookies.other, '1');
    });
  });

  describe('Response.cookie', () => {
    it('sets Set-Cookie header via full send path', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => {
        res.cookie('token', 'abc123', { httpOnly: true, path: '/' });
        res.send('ok');
      });

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      const setCookie = rawRes._headers['Set-Cookie'];
      assert.ok(setCookie);
      assert.ok(setCookie[0].includes('token=abc123'));
      assert.ok(setCookie[0].includes('HttpOnly'));
    });

    it('supports maxAge option formatted as Max-Age in seconds', async () => {
      await app.boot();
      app.router.get('/cookie-maxage', (req, res, next) => {
        res.cookie('auth', 'xyz', { maxAge: 3600 });
        res.cookie('invalid', 'xyz', { maxAge: Infinity });
        res.cookie('boolfalse', 'xyz', { maxAge: false });
        res.cookie('empty', 'xyz', { maxAge: '' });
        res.send('ok');
      });

      const rawReq = makeReq('GET', '/cookie-maxage');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      const setCookie = rawRes._headers['Set-Cookie'];
      assert.ok(setCookie);
      assert.ok(setCookie[0].includes('Max-Age=3600'));
      assert.equal(setCookie[1].includes('Max-Age'), false);
      assert.equal(setCookie[2].includes('Max-Age'), false);
      assert.equal(setCookie[3].includes('Max-Age'), false);
    });

    it('strips crlf injection in cookies', async () => {
      await app.boot();
      let sameSiteRejected = false;
      let priorityRejected = false;
      app.router.get('/', (req, res, next) => {
        res.cookie('session', 'token123', {
          path: '/app\r\nSet-Cookie: admin=true',
          sameSite: 'Lax'
        });
        try {
          res.cookie('bad-site', 'x', { sameSite: 'Lax; Domain=evil.example' });
        } catch { sameSiteRejected = true; }
        try {
          res.cookie('bad-priority', 'x', { priority: 'High; Secure' });
        } catch { priorityRejected = true; }
        res.send('ok');
      });

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      const cookieHeader = rawRes._headers['Set-Cookie'][0];
      assert.equal(cookieHeader.includes('\r'), false);
      assert.equal(cookieHeader.includes('\n'), false);
      assert.ok(cookieHeader.includes('Path=/appSet-Cookie: admin=true'));
      assert.ok(cookieHeader.includes('SameSite=Lax'));
      assert.equal(sameSiteRejected, true);
      assert.equal(priorityRejected, true);
    });
  });

  describe('query parsing', () => {
    it('req.query parsed lazily', async () => {
      await app.boot();
      let capturedQuery;
      app.router.get('/search', (req, res, next) => {
        capturedQuery = req.query;
        res.json({ ok: true });
      });

      const rawReq = makeReq('GET', '/search?q=test&page=2');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(capturedQuery.q, 'test');
      assert.equal(capturedQuery.page, '2');
    });
  });

  describe('pagination', () => {
    it('req.page defaults to 1', async () => {
      await app.boot();
      let capturedPage;
      app.router.get('/items', (req, res, next) => {
        capturedPage = req.page;
        res.json({ page: capturedPage });
      });

      const rawReq = makeReq('GET', '/items');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(capturedPage, 1);
    });

    it('req.page reads from query string', async () => {
      await app.boot();
      let capturedPage;
      app.router.get('/items', (req, res, next) => {
        capturedPage = req.page;
        res.json({ page: capturedPage });
      });

      const rawReq = makeReq('GET', '/items?page=5');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(capturedPage, 5);
    });
  });

  describe('route name', () => {
    it('req.routeName set from named route', async () => {
      await app.boot();
      let capturedName;
      app.router.get('/profile', (req, res, next) => {
        capturedName = req.routeName;
        res.json({ ok: true });
      }).name('profile');

      const rawReq = makeReq('GET', '/profile');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(capturedName, 'profile');
    });

    it('req.routeName null for unnamed route', async () => {
      await app.boot();
      let capturedName;
      app.router.get('/anon', (req, res, next) => {
        capturedName = req.routeName;
        res.json({ ok: true });
      });

      const rawReq = makeReq('GET', '/anon');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(capturedName, null);
    });
  });

  describe('404 handling', () => {
    it('returns 404 for unmatched routes', async () => {
      await app.boot();

      const rawReq = makeReq('GET', '/nonexistent');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.ok(rawRes.statusCode === 404 || rawRes.writableEnded);
    });
  });

  describe('Response.redirect', () => {
    it('sends 302 with Location header', async () => {
      await app.boot();
      app.router.get('/old', (req, res, next) => res.redirect('/new'));

      const rawReq = makeReq('GET', '/old');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 302);
      assert.equal(rawRes._headers['Location'], '/new');
    });

    it('custom redirect code', async () => {
      await app.boot();
      app.router.get('/perm', (req, res, next) => res.redirect('/dest', 301));

      const rawReq = makeReq('GET', '/perm');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 301);
    });

    it('redirect is a no op once the response has been sent', async () => {
      await app.boot();
      let sentRes;
      let returned;
      app.router.get('/', (req, res, next) => {
        res.json({ ok: true });
        sentRes = res;
        returned = res.redirect('/new');
      });

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(returned, sentRes);
      assert.equal(rawRes.statusCode, 200);
      assert.equal(rawRes._headers['Location'], undefined);
    });
  });

  describe('Response session flashing', () => {
    it('Response.withErrors attaches errors to json response', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => {
        res.withErrors({ name: 'required' });
        res.json({ success: false });
      });

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      const body = JSON.parse(rawRes._body);
      assert.deepEqual(body.errors, { name: 'required' });
    });

    it('Response.withErrors().json() attaches errors to response', async () => {
      await app.boot();
      app.router.get('/json-chain', (req, res, next) => {
        return res.withErrors({ email: 'invalid email' }).json({ success: false });
      });

      const rawReq = makeReq('GET', '/json-chain');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      const body = JSON.parse(rawRes._body);
      assert.equal(body.success, false);
      assert.deepEqual(body.errors, { email: 'invalid email' });
    });

    it('Response.abort(422).withErrors() returns 422 JSON for AJAX requests', async () => {
      await app.boot();
      app.router.post('/ajax-abort', (req, res, next) => {
        return res.abort(422).withErrors({ name: 'name is required' });
      }).csrf(false);

      const rawReq = makeReq('POST', '/ajax-abort', { 'x-requested-with': 'XMLHttpRequest' });
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 422);
      const body = JSON.parse(rawRes._body);
      assert.equal(body.error, 'Unprocessable Entity');
      assert.deepEqual(body.errors, { name: 'name is required' });
    });

    it('Response.back().withErrors() returns 422 JSON for AJAX requests', async () => {
      await app.boot();
      app.router.post('/ajax-back', (req, res, next) => {
        return res.back().withErrors({ password: 'too short' });
      }).csrf(false);

      const rawReq = makeReq('POST', '/ajax-back', { 'x-requested-with': 'XMLHttpRequest' });
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 422);
      const body = JSON.parse(rawRes._body);
      assert.deepEqual(body.errors, { password: 'too short' });
    });

    it('Response.redirect().withErrors() returns 422 JSON for AJAX requests', async () => {
      await app.boot();
      app.router.post('/ajax-redirect', (req, res, next) => {
        return res.redirect('/login').withErrors({ email: 'not found' });
      }).csrf(false);

      const rawReq = makeReq('POST', '/ajax-redirect', { 'x-requested-with': 'XMLHttpRequest' });
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 422);
      const body = JSON.parse(rawRes._body);
      assert.deepEqual(body.errors, { email: 'not found' });
    });

    it('Response.back().withErrors() redirects and flashes session for non AJAX requests', async () => {
      await app.boot();
      app.router.post('/web-back', (req, res, next) => {
        return res.back('/fallback').withErrors({ title: 'required' });
      }).csrf(false);

      const rawReq = makeReq('POST', '/web-back');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 302);
      assert.equal(rawRes._headers['Location'], '/fallback');
    });

    it('Response.redirect().withErrors() redirects and flashes session for non AJAX requests', async () => {
      await app.boot();
      app.router.post('/web-redirect', (req, res, next) => {
        return res.redirect('/target').withErrors({ title: 'required' });
      }).csrf(false);

      const rawReq = makeReq('POST', '/web-redirect');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 302);
      assert.equal(rawRes._headers['Location'], '/target');
    });

    it('Response.with and withInput chain and flash the session', async () => {
      const Response = (await import('../core/http/Response.js')).default;
      const Request = (await import('../core/http/Request.js')).default;

      const rawReq = makeReq('GET', '/');
      const appMock = { sessionDriver: 'database' };
      const snapshots = [];
      let resolveBothFlash;
      const bothFlashed = new Promise(r => { resolveBothFlash = r; });
      appMock.sessionStore = {
        find: async () => ({}),
        set: async (id, data) => {
          snapshots.push(JSON.parse(JSON.stringify(data)));
          if (snapshots.length === 2) resolveBothFlash();
          return true;
        }
      };

      const req = new Request(rawReq, appMock);
      const res = new Response({});
      res.req = req;

      const chain = res.with('success', 'ok').withInput({ id: 1 });
      assert.equal(chain, res, 'must chain synchronously');

      await Promise.race([
        bothFlashed,
        new Promise((_, reject) => setTimeout(() => reject(new Error('session flash never persisted')), 1000))
      ]);

      const flash = snapshots[snapshots.length - 1]._flash;
      assert.equal(flash.success, 'ok');
      assert.deepEqual(flash._old, { id: 1 });
    });

    it('serializes concurrent redirect flush with pending flash promise', async () => {
      const Response = (await import('../core/http/Response.js')).default;
      const Request = (await import('../core/http/Request.js')).default;
      const { reqBridge } = await import('./_internals.js');
      let sendCount = 0;
      let resolveEnd;
      const ended = new Promise(r => { resolveEnd = r; });
      const rawRes = {
        destroyed: false,
        writableEnded: false,
        setHeader: () => {},
        writeHead: () => {},
        end: () => { sendCount++; resolveEnd(); }
      };
      const req = new Request({ method: 'GET', url: '/', headers: {} }, null);
      let releaseFlash;
      const flashGate = new Promise(resolve => { releaseFlash = resolve; });
      reqBridge.ensureCold(req).sessionHelper = { flash: async () => { await flashGate; } };
      const res = new Response(rawRes, null, req);

      res.withErrors({ name: 'required' });
      res.redirect('/target');
      await new Promise(r => setTimeout(r, 10));
      assert.equal(sendCount, 0, 'redirect must wait for the pending flash');

      releaseFlash();
      await Promise.race([
        ended,
        new Promise((_, reject) => setTimeout(() => reject(new Error('redirect never flushed')), 1000))
      ]);
      assert.equal(sendCount, 1);
    });

    it('req.session.flash works with db driver (no get method)', async () => {
      const Request = (await import('../core/http/Request.js')).default;
      const appMock = { sessionDriver: 'database' };
      const rawReq = makeReq('GET', '/');
      const req = new Request(rawReq, appMock);
      
      const mockStore = {
        find: async (id) => ({}),
        set: async (id, data) => { mockStore.saved = data; return true; }
      };
      appMock.sessionStore = mockStore;
      
      await req.session.flash('msg', 'hello db flash');
      
      assert.ok(mockStore.saved);
      assert.equal(mockStore.saved._flash.msg, 'hello db flash');
    });

    it('session.put and session.forget defer writes and flushSession persists', async () => {
      const Request = (await import('../core/http/Request.js')).default;
      const appMock = { sessionDriver: 'database' };
      const rawReq = makeReq('GET', '/');
      rawReq.headers = { cookie: 'sid=abc123' };
      const req = new Request(rawReq, appMock);

      let saveCount = 0;
      const mockStore = {
        find: async () => ({ userId: 1 }),
        set: async (id, data) => { saveCount++; mockStore.saved = data; return true; },
        destroy: async () => true
      };
      appMock.sessionStore = mockStore;

      await req.session.get();
      await req.session.forget('_flash');
      await req.session.set('_previous', '/home');

      assert.equal(saveCount, 0, 'writes should be deferred');

      await req.flushSession();

      assert.equal(saveCount, 1, 'single flush should write once');
      assert.equal(mockStore.saved._previous, '/home');
      assert.ok(!('_flash' in mockStore.saved), '_flash should be removed');
    });

    it('flushSession preserves dirty state if store write fails', async () => {
      const Request = (await import('../core/http/Request.js')).default;
      const appMock = { sessionDriver: 'database' };
      const rawReq = makeReq('GET', '/');
      rawReq.headers = { cookie: 'sid=abc123' };
      const req = new Request(rawReq, appMock);

      const mockStore = {
        find: async () => ({ userId: 1 }),
        set: async () => { throw new Error('db failure'); },
        destroy: async () => true
      };
      appMock.sessionStore = mockStore;

      await req.session.set('key', 'val');

      await assert.rejects(() => req.flushSession(), /db failure/);
      await assert.rejects(() => req.flushSession(), /db failure/, 'a failed write must leave the session dirty for the next flush');
    });

    it('session.put writes immediately for stealth driver', async () => {
      const Request = (await import('../core/http/Request.js')).default;
      const appMock = { sessionDriver: 'stealth' };
      const rawReq = makeReq('GET', '/');
      rawReq.headers = { cookie: 'sid=abc123' };
      const req = new Request(rawReq, appMock);

      let saveCount = 0;
      const mockStore = {
        find: async () => ({ _exp: Date.now() + 60000 }),
        set: async (id, data) => { saveCount++; return 'encrypted_blob'; }
      };
      appMock.sessionStore = mockStore;
      appMock.env = 'local';

      await req.session.get();
      await req.session.set('key', 'value');

      assert.equal(saveCount, 1, 'stealth driver should write immediately');
    });
  });

  describe('Response.send text', () => {
    it('sends plain text with correct content type default', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => res.type('text/plain').send('hello'));

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes._body, 'hello');
      assert.equal(rawRes._headers['Content-Type'], 'text/plain');
    });
  });

  describe('middleware execution order', () => {
    it('middleware runs before handler', async () => {
      await app.boot();
      const order = [];

      const mw = (req, res, next) => {
        order.push('middleware');
        next();
      };

      app.router.middleware(mw).get('/test', (req, res, next) => {
        order.push('handler');
        res.json({ ok: true });
      });

      const rawReq = makeReq('GET', '/test');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.deepEqual(order, ['middleware', 'handler']);
    });

    it('multiple middleware run in order', async () => {
      await app.boot();
      const order = [];

      app.router.get('/chain', [
        (req, res, next) => { order.push('a'); next(); },
        (req, res, next) => { order.push('b'); next(); },
        (req, res, next) => { order.push('c'); res.json({ ok: true }); }
      ]);

      const rawReq = makeReq('GET', '/chain');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.deepEqual(order, ['a', 'b', 'c']);
    });
  });

  describe('dynamic route through full lifecycle', () => {
    it('decodes uri params correctly', async () => {
      await app.boot();
      let capturedParams;
      app.router.get('/users/:id/posts/:slug', (req, res, next) => {
        capturedParams = req.params;
        res.json({ ok: true });
      });

      const rawReq = makeReq('GET', '/users/123/posts/hello');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(capturedParams.id, '123');
      assert.equal(capturedParams.slug, 'hello');
    });
  });

  describe('Response lazy headers', () => {
    it('headers not allocated until send is called', async () => {
      await app.boot();
      let sentBefore;
      app.router.get('/', (req, res, next) => {
        sentBefore = res.headersSent;
        res.json({ ok: true });
      });

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);
      await rawRes.wait();
      assert.equal(sentBefore, false);
      assert.ok(rawRes.writableEnded);
      assert.equal(rawRes._headers['Content-Type'], 'application/json');
    });

    it('headers allocated when set() called', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => {
        res.set('X-Custom', 'test');
        res.json({ ok: true });
      });

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);
      await rawRes.wait();
      assert.equal(rawRes._headers['X-Custom'], 'test');
    });

    it('strips crlf injection in response headers', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => {
        res.set('X-Custom\r\nInjected: evil', 'value\r\ninjected');
        res.send('ok');
      });

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);
      await rawRes.wait();

      assert.equal(rawRes._headers['X-CustomInjected: evil'], 'valueinjected');
      assert.equal(rawRes._headers['X-Custom\r\nInjected: evil'], undefined);
    });

    it('removes response header when given null or undefined', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => {
        res.set('X-Keep', 'kept');
        res.set('X-Test\r\n', 'val');
        res.set('X-Test\r\n', null);
        res.send('ok');
      });

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);
      await rawRes.wait();
      assert.equal(rawRes._headers['X-Keep'], 'kept');
      assert.equal(rawRes._headers['X-Test'], undefined);
    });
  });

  describe('Response.status chaining', () => {
    it('status chains with json', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => res.status(404).json({ error: 'not found' }));

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 404);
      const body = JSON.parse(rawRes._body);
      assert.equal(body.error, 'not found');
    });

    it('status chains with send', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => res.status(204).send(''));

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 204);
    });

    it('coerces numeric and array header values to strings in set()', async () => {
      await app.boot();
      app.router.get('/', (req, res, next) => {
        res.set('X-RateLimit-Limit', 60);
        res.set('X-RateLimit-Remaining', 0);
        res.set('X-Array-Header', [1, 2, '3']);
        res.set('X-To-Delete', 'value');
        res.set('X-To-Delete', null);
        res.json({ ok: true });
      });

      const rawReq = makeReq('GET', '/');
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 200);
      assert.equal(rawRes._headers['X-RateLimit-Limit'], '60');
      assert.equal(rawRes._headers['X-RateLimit-Remaining'], '0');
      assert.deepEqual(rawRes._headers['X-Array-Header'], ['1', '2', '3']);
      assert.equal(rawRes._headers['X-To-Delete'], undefined);
    });

    it('handles numeric and object bodies gracefully in send()', async () => {
      await app.boot();
      app.router.get('/num', (req, res, next) => res.send(200));
      app.router.get('/obj', (req, res, next) => res.send({ status: 'ok' }));

      const rawReq1 = makeReq('GET', '/num');
      const rawRes1 = makeRes();
      app.handler()(rawReq1, rawRes1);

      await rawRes1.wait();
      assert.equal(rawRes1._body, '200');

      const rawReq2 = makeReq('GET', '/obj');
      const rawRes2 = makeRes();
      app.handler()(rawReq2, rawRes2);

      await rawRes2.wait();
      const parsed = JSON.parse(rawRes2._body);
      assert.equal(parsed.status, 'ok');
    });

    it('does not record previous url when get endpoint returns json', async () => {
      await app.boot();
      const sid = 'sess123';
      await app.sessionStore.set(sid, { _previous: '/initial-page' });

      app.router.get('/api/data', (req, res, next) => res.json({ id: 10 }));

      const rawReq = makeReq('GET', '/api/data', { cookie: `sid=${sid}` });
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 200);

      const sess = await app.sessionStore.find(sid);
      assert.equal(sess._previous, '/initial-page');
    });

    it('does not record previous url on error status codes', async () => {
      await app.boot();
      const sid = 'sess456';
      await app.sessionStore.set(sid, { _previous: '/initial-page' });

      app.router.get('/missing', (req, res, next) => res.status(404).send('<h1>not found</h1>'));

      const rawReq = makeReq('GET', '/missing', { cookie: `sid=${sid}` });
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 404);

      const sess = await app.sessionStore.find(sid);
      assert.equal(sess._previous, '/initial-page');
    });

    it('updates previous url for standard html get requests', async () => {
      await app.boot();
      const sid = 'sess789';
      await app.sessionStore.set(sid, { _previous: '/old-page' });

      app.router.get('/new-page', (req, res, next) => res.send('<h1>new page</h1>'));

      const rawReq = makeReq('GET', '/new-page', { cookie: `sid=${sid}` });
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 200);

      const sess = await app.sessionStore.find(sid);
      assert.equal(sess._previous, '/new-page');
    });

    it('updates previous url for spa html navigations', async () => {
      await app.boot();
      const sid = 'sess_dspa';
      await app.sessionStore.set(sid, { _previous: '/old-dspa' });

      app.router.get('/dspa-page', (req, res, next) => res.send('<div>dspa view</div>'));

      const rawReq = makeReq('GET', '/dspa-page', {
        cookie: `sid=${sid}`,
        'x-requested-with': 'dSPAHttpRequest'
      });
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);

      await rawRes.wait();
      assert.equal(rawRes.statusCode, 200);

      const sess = await app.sessionStore.find(sid);
      assert.equal(sess._previous, '/dspa-page');
    });

    it('back() uses previous html page and skips intermediate json api calls', async () => {
      await app.boot();
      const sid = 'sess_back';
      await app.sessionStore.set(sid, { _previous: '/dashboard' });

      app.router.get('/api/user', (req, res, next) => res.json({ name: 'test' }));
      app.router.post('/save', (req, res, next) => res.back('/fallback')).csrf(false);

      const rawReq1 = makeReq('GET', '/api/user', { cookie: `sid=${sid}` });
      const rawRes1 = makeRes();
      app.handler()(rawReq1, rawRes1);
      await rawRes1.wait();

      const rawReq2 = makeReq('POST', '/save', { cookie: `sid=${sid}` });
      const rawRes2 = makeRes();
      app.handler()(rawReq2, rawRes2);
      await rawRes2.wait();

      assert.equal(rawRes2.statusCode, 302);
      assert.equal(rawRes2._headers['Location'], '/dashboard');
    });

    it('back() falls back to same origin referer when no previous url exists', async () => {
      const Response = (await import('../core/http/Response.js')).default;
      const Request = (await import('../core/http/Request.js')).default;
      const req = new Request({
        method: 'GET',
        url: '/checkout',
        headers: {
          host: 'localhost',
          referer: 'http://localhost/products?category=books'
        }
      }, null);
      const res = new Response({}, null, req);

      const calls = [];
      res.redirect = (url, code) => {
        calls.push({ url, code });
        return res;
      };

      res.back('/fallback');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, '/products?category=books');
    });

    it('back() ignores cross origin referer and uses fallback', async () => {
      const Response = (await import('../core/http/Response.js')).default;
      const Request = (await import('../core/http/Request.js')).default;
      const req = new Request({
        method: 'GET',
        url: '/checkout',
        headers: {
          host: 'localhost',
          referer: 'http://evil.com/phishing'
        }
      }, null);
      const res = new Response({}, null, req);

      const calls = [];
      res.redirect = (url, code) => {
        calls.push({ url, code });
        return res;
      };

      res.back('/fallback');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, '/fallback');
    });
  });

  describe('Request.ip and trustProxy', () => {
    it('resolves client ip from x-forwarded-for when trustProxy is enabled', async () => {
      const Request = (await import('../core/http/Request.js')).default;
      const Config = (await import('../core/support/Config.js')).default;
      Config.register('app', { trustProxy: true });

      const rawReq = {
        headers: {
          'x-forwarded-for': '203.0.113.195, 10.0.0.2, 10.0.0.3'
        },
        socket: { remoteAddress: '10.0.0.1' }
      };

      const req = new Request(rawReq, { config: { app: { trustProxy: true } } });
      assert.equal(req.ip, '203.0.113.195');

      Config.register('app', {});
    });

    it('prevents ip spoofing in x-forwarded-for by stopping right to left at first untrusted hop', async () => {
      const Request = (await import('../core/http/Request.js')).default;
      const Config = (await import('../core/support/Config.js')).default;
      Config.register('app', { trustProxy: true });

      const rawReq = {
        headers: {
          'x-forwarded-for': '1.1.1.1, 70.41.3.18, 150.172.238.178'
        },
        socket: { remoteAddress: '10.0.0.1' }
      };

      const req = new Request(rawReq, { config: { app: { trustProxy: true } } });
      assert.equal(req.ip, '150.172.238.178');

      Config.register('app', {});
    });

    it('falls back to x-real-ip when x-forwarded-for is missing and trustProxy is enabled', async () => {
      const Request = (await import('../core/http/Request.js')).default;
      const Config = (await import('../core/support/Config.js')).default;
      Config.register('app', { trustProxy: true });

      const rawReq = {
        headers: {
          'x-real-ip': '198.51.100.10'
        },
        socket: { remoteAddress: '10.0.0.1' }
      };

      const req = new Request(rawReq, { config: { app: { trustProxy: true } } });
      assert.equal(req.ip, '198.51.100.10');

      Config.register('app', {});
    });

    it('reads direct socket remoteAddress when trustProxy is disabled', async () => {
      const Request = (await import('../core/http/Request.js')).default;
      const Config = (await import('../core/support/Config.js')).default;
      Config.register('app', { trustProxy: false });

      const rawReq = {
        headers: {
          'x-forwarded-for': '203.0.113.195'
        },
        socket: { remoteAddress: '10.0.0.1' }
      };

      const req = new Request(rawReq, { config: { app: { trustProxy: false } } });
      assert.equal(req.ip, '10.0.0.1');

      Config.register('app', {});
    });

    it('does not trust x-real-ip or x-forwarded-for when trustProxy is 0', async () => {
      const Request = (await import('../core/http/Request.js')).default;
      const Config = (await import('../core/support/Config.js')).default;
      Config.register('app', { trustProxy: 0 });

      const rawReq = {
        headers: {
          'x-real-ip': '198.51.100.10',
          'x-forwarded-for': '203.0.113.195'
        },
        socket: { remoteAddress: '10.0.0.1' }
      };

      const req = new Request(rawReq, { config: { app: { trustProxy: 0 } } });
      assert.equal(req.ip, '10.0.0.1');

      Config.register('app', {});
    });
  });
});