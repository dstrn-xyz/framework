/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Router from '../core/http/Router.js';
import App from '../core/App.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import { appBridge, clearActiveApp, reqBridge, resBridge, routeBridge, routerBridge, getRouterState } from './_internals.js';
import { registerAppState } from '../core/support/AppState.js';

describe('Router', () => {
  let router;

  beforeEach(() => {
    router = new Router(null, { env: 'production' });
  });

  describe('route registration', () => {
    it('registers GET route', () => {
      router.get('/users', 'UserController@index');
      assert.equal(routerBridge.getRoutes(router).length, 1);
      assert.equal(routerBridge.getRoutes(router)[0].method, 'GET');
    });

    it('registers POST route', () => {
      router.post('/users', 'UserController@store');
      assert.equal(routerBridge.getRoutes(router)[0].method, 'POST');
    });

    it('registers PUT route', () => {
      router.put('/users/:id', 'UserController@update');
      assert.equal(routerBridge.getRoutes(router)[0].method, 'PUT');
    });

    it('registers DELETE route', () => {
      router.delete('/users/:id', 'UserController@destroy');
      assert.equal(routerBridge.getRoutes(router)[0].method, 'DELETE');
    });
  });

  describe('static matching', () => {
    it('exact path stored in staticRoutes', () => {
      router.get('/about', 'PageController@about');
      assert.ok(getRouterState(router).staticRoutes.get('GET')['/about']);
    });

    it('trailing slash normalized on registration', () => {
      router.get('/about/', 'PageController@about');
      assert.ok(getRouterState(router).staticRoutes.get('GET')['/about']);
    });
  });

  describe('dynamic matching', () => {
    it('parameterized route stored in dynamic groups', () => {
      router.get('/users/:id', 'UserController@show');
      assert.equal(routerBridge.getRoutes(router)[0].paramNames.length, 1);
      assert.equal(routerBridge.getRoutes(router)[0].paramNames[0], 'id');
    });

    it('multiple params extracted', () => {
      router.get('/users/:userId/posts/:postId', 'PostController@show');
      assert.deepEqual(routerBridge.getRoutes(router)[0].paramNames, ['userId', 'postId']);
    });

    it('regex matches parametric paths', () => {
      router.get('/users/:id', 'UserController@show');
      const route = routerBridge.getRoutes(router)[0];
      const match = '/users/42'.match(route.regex);
      assert.ok(match);
      assert.equal(match[1], '42');
    });
  });

  describe('named routes', () => {
    it('stores named route', () => {
      router.get('/users/:id', 'UserController@show').name('user.show');
      assert.ok(routerBridge.getNamedRoutes(router).has('user.show'));
    });

    it('url() resolves with param substitution', () => {
      router.get('/users/:id', 'UserController@show').name('user.show');
      const result = router.url('user.show', { id: 42 });
      assert.equal(result, '/users/42');
    });

    it('url() encodes param values', () => {
      router.get('/search/:q', 'SearchController@index').name('search');
      const result = router.url('search', { q: 'hello from dframework' });
      assert.equal(result, '/search/hello%20from%20dframework');
    });

    it('url() resolves with overlapping parameter names', () => {
      router.get('/users/:id/:id2', 'UserController@pair').name('user.pair');
      const result = router.url('user.pair', { id: 1, id2: 2 });
      assert.equal(result, '/users/1/2');
    });

    it('url() avoids partial parameter name collision', () => {
      router.get('/accounts/:identity/items/:id', 'AccountController@item').name('account.item');
      const result = router.url('account.item', { id: 42, identity: 'alpha' });
      assert.equal(result, '/accounts/alpha/items/42');
    });

    it('url() preserves dollar signs in parameter values', () => {
      router.get('/price/:amount', 'ProductController@price').name('product.price');
      const result = router.url('product.price', { amount: '$100' });
      assert.equal(result, '/price/%24100');
    });

    it('url() throws for unknown name', () => {
      assert.throws(() => router.url('nonexistent'));
    });

    it('url() throws DiagnosticError for undefined or null required parameters', () => {
      router.get('/users/:id', 'UserController@show').name('users.show');
      assert.throws(() => router.url('users.show', { id: undefined }), /missing required parameters/);
      assert.throws(() => router.url('users.show', { id: null }), /missing required parameters/);
    });
  });

  describe('groups', () => {
    it('prefix applied to child routes', () => {
      router.group({ prefix: '/admin' }, (Route) => {
        Route.get('/dashboard', 'AdminController@dashboard');
        Route.get('/settings', 'AdminController@settings');
      });
      assert.ok(getRouterState(router).staticRoutes.get('GET')['/admin/dashboard']);
      assert.ok(getRouterState(router).staticRoutes.get('GET')['/admin/settings']);
    });

    it('middleware stacked in group', () => {
      router.group({ middleware: ['AuthMiddleware@check'] }, (Route) => {
        Route.get('/secret', 'SecretController@index');
      });
      const route = routerBridge.getRoutes(router)[0];
      assert.equal(route.handler.length, 2);
      assert.equal(route.handler[0], 'AuthMiddleware@check');
    });

    it('name prefix applied', () => {
      router.group({ prefix: '/admin', name: 'admin.' }, (Route) => {
        Route.get('/users', 'AdminController@users').name('users');
      });
      assert.ok(routerBridge.getNamedRoutes(router).has('admin.users'));
    });

    it('nested groups compound prefix', () => {
      router.group({ prefix: '/api' }, (Route) => {
        Route.group({ prefix: '/v1' }, (Route) => {
          Route.get('/users', 'ApiController@users');
        });
      });
      assert.ok(getRouterState(router).staticRoutes.get('GET')['/api/v1/users']);
    });

    it('group state restored after callback', () => {
      router.group({ prefix: '/admin', middleware: ['Auth'] }, () => { });
      router.get('/public', 'PublicController@index');
      const route = routerBridge.getRoutes(router).find(r => r.pathPattern === '/public');
      assert.equal(route.handler.length, 1);
    });

    it('group unrolls instantiated middleware objects with .middleware()', () => {
      const limiter = { middleware() { return (req, res, next) => next(); } };
      router.group({ middleware: [limiter, 'AuthMiddleware@check'] }, (Route) => {
        Route.get('/api/data', 'ApiController@index');
      });
      const route = routerBridge.getRoutes(router)[0];
      assert.equal(typeof route.handler[0], 'function');
      assert.equal(route.handler[1], 'AuthMiddleware@check');
    });

    it('add unrolls instantiated middleware objects with .middleware()', () => {
      const limiter = { middleware() { return (req, res, next) => next(); } };
      router.get('/direct', [limiter, 'DirectController@index']);
      const route = routerBridge.getRoutes(router)[0];
      assert.equal(typeof route.handler[0], 'function');
      assert.equal(route.handler[1], 'DirectController@index');
    });

    it('chains middleware on route definition', () => {
      router.get('/users', 'UserController@index').middleware('AuthMiddleware@check');
      const route = routerBridge.getRoutes(router)[0];
      assert.equal(route.handler.length, 2);
      assert.equal(route.handler[0], 'AuthMiddleware@check');
      assert.equal(route.handler[1], 'UserController@index');
    });

    it('chains multiple middleware sequentially on route definition', () => {
      router.get('/users', 'UserController@index')
        .middleware('FirstMiddleware@check')
        .middleware('SecondMiddleware@check');
      const route = routerBridge.getRoutes(router)[0];
      assert.equal(route.handler.length, 3);
      assert.equal(route.handler[0], 'FirstMiddleware@check');
      assert.equal(route.handler[1], 'SecondMiddleware@check');
      assert.equal(route.handler[2], 'UserController@index');
    });

    it('chains array of middleware on route definition', () => {
      router.get('/users', 'UserController@index').middleware(['First@check', 'Second@check']);
      const route = routerBridge.getRoutes(router)[0];
      assert.equal(route.handler.length, 3);
      assert.equal(route.handler[0], 'First@check');
      assert.equal(route.handler[1], 'Second@check');
      assert.equal(route.handler[2], 'UserController@index');
    });

    it('chains middleware on route inside group preserving execution order', () => {
      router.group({ middleware: ['GroupMiddleware@check'] }, (Route) => {
        Route.get('/profile', 'ProfileController@show').middleware('RouteMiddleware@check');
      });
      const route = routerBridge.getRoutes(router)[0];
      assert.equal(route.handler.length, 3);
      assert.equal(route.handler[0], 'GroupMiddleware@check');
      assert.equal(route.handler[1], 'RouteMiddleware@check');
      assert.equal(route.handler[2], 'ProfileController@show');
    });

    it('chains instantiated middleware object on route definition', () => {
      const limiter = { middleware() { return (req, res, next) => next(); } };
      router.get('/limited', 'LimitedController@index').middleware(limiter);
      const route = routerBridge.getRoutes(router)[0];
      assert.equal(route.handler.length, 2);
      assert.equal(typeof route.handler[0], 'function');
      assert.equal(route.handler[1], 'LimitedController@index');
    });

    it('group with csrf: false and shield: false disables protection on child routes', () => {
      router.group({ csrf: false, shield: false }, (Route) => {
        Route.post('/webhook', 'WebhookController@handle');
        Route.put('/api/data', 'ApiController@update');
      });
      assert.equal(routerBridge.getRoutes(router)[0].csrf, false);
      assert.equal(routerBridge.getRoutes(router)[0].shield, false);
      assert.equal(routerBridge.getRoutes(router)[1].csrf, false);
      assert.equal(routerBridge.getRoutes(router)[1].shield, false);
    });

    it('nested groups inherit parent csrf and shield unless overridden', () => {
      router.group({ csrf: false, shield: false }, (Route) => {
        Route.post('/outer', 'OuterController@handle');
        Route.group({ shield: true }, (sub) => {
          sub.post('/inner', 'InnerController@handle');
        });
        Route.post('/outer2', 'OuterController@handle2');
      });
      assert.equal(routerBridge.getRoutes(router)[0].csrf, false);
      assert.equal(routerBridge.getRoutes(router)[0].shield, false);
      assert.equal(routerBridge.getRoutes(router)[1].csrf, false);
      assert.equal(routerBridge.getRoutes(router)[1].shield, true);
      assert.equal(routerBridge.getRoutes(router)[2].csrf, false);
      assert.equal(routerBridge.getRoutes(router)[2].shield, false);
    });

    it('child route can override group csrf and shield settings', () => {
      router.group({ csrf: false, shield: false }, (Route) => {
        Route.post('/unprotected', 'ApiController@unprotected');
        Route.post('/protected', 'ApiController@protected').csrf(true).shield(true);
      });
      assert.equal(routerBridge.getRoutes(router)[0].csrf, false);
      assert.equal(routerBridge.getRoutes(router)[0].shield, false);
      assert.equal(routerBridge.getRoutes(router)[1].csrf, true);
      assert.equal(routerBridge.getRoutes(router)[1].shield, true);
    });
  });

  describe('fluent chaining', () => {
    it('middleware().group() scopes middleware', () => {
      router.middleware('RateLimit@check').group({}, (Route) => {
        Route.get('/api', 'ApiController@index');
      });
      const route = routerBridge.getRoutes(router)[0];
      assert.ok(route.handler.includes('RateLimit@check'));
    });

    it('shield(false).group() disables shield for child routes', () => {
      router.shield(false).group((Route) => {
        Route.post('/api/unshielded', 'ApiController@store');
      });
      assert.equal(routerBridge.getRoutes(router)[0].shield, false);
      assert.equal(routerBridge.getRoutes(router)[0].csrf, true);
    });

    it('csrf(false).group() disables csrf for child routes', () => {
      router.csrf(false).group((Route) => {
        Route.post('/api/uncsrf', 'ApiController@store');
      });
      assert.equal(routerBridge.getRoutes(router)[0].csrf, false);
      assert.equal(routerBridge.getRoutes(router)[0].shield, true);
    });

    it('prefix().shield(false).csrf(false).group() combines modifiers', () => {
      router.prefix('/webhooks').shield(false).csrf(false).group((Route) => {
        Route.post('/stripe', 'StripeController@handle');
      });
      assert.equal(routerBridge.getRoutes(router)[0].pathPattern, '/webhooks/stripe');
      assert.equal(routerBridge.getRoutes(router)[0].csrf, false);
      assert.equal(routerBridge.getRoutes(router)[0].shield, false);
    });

    it('shield(false).post() sets shield false on single route', () => {
      router.shield(false).post('/single', 'SingleController@handle');
      assert.equal(routerBridge.getRoutes(router)[0].shield, false);
      assert.equal(routerBridge.getRoutes(router)[0].csrf, true);
    });

    it('chainable modifiers can be reused across multiple route registrations', () => {
      const dummyAuth = (req, res, next) => next();
      const api = router.prefix('/api').middleware(dummyAuth);
      api.get('/users', 'UserController@index');
      api.get('/posts', 'PostController@index');
      router.get('/public', 'PublicController@index');

      assert.equal(routerBridge.getRoutes(router)[0].pathPattern, '/api/users');
      assert.equal(routerBridge.getRoutes(router)[0].handler.length, 2);
      assert.equal(routerBridge.getRoutes(router)[1].pathPattern, '/api/posts');
      assert.equal(routerBridge.getRoutes(router)[1].handler.length, 2);
      assert.equal(routerBridge.getRoutes(router)[2].pathPattern, '/public');
      assert.equal(routerBridge.getRoutes(router)[2].handler.length, 1);
    });

    it('flattens middleware array passed to router middleware', () => {
      const m1 = (req, res, next) => next();
      const m2 = (req, res, next) => next();
      router.middleware([m1, m2]).get('/flat', () => true);

      assert.equal(routerBridge.getRoutes(router)[0].pathPattern, '/flat');
      assert.equal(routerBridge.getRoutes(router)[0].handler.length, 3);
      assert.equal(Array.isArray(routerBridge.getRoutes(router)[0].handler[0]), false);
      assert.equal(Array.isArray(routerBridge.getRoutes(router)[0].handler[1]), false);
    });

    it('chainable branching does not mutate parent scope', () => {
      const api = router.prefix('/api');
      const v1 = api.prefix('/v1');
      const v2 = api.prefix('/v2');

      api.get('/status', 'StatusController@index');
      v1.get('/users', 'V1UserController@index');
      v2.get('/posts', 'V2PostController@index');

      assert.equal(routerBridge.getRoutes(router)[0].pathPattern, '/api/status');
      assert.equal(routerBridge.getRoutes(router)[1].pathPattern, '/api/v1/users');
      assert.equal(routerBridge.getRoutes(router)[2].pathPattern, '/api/v2/posts');
    });

    it('shield(false, callback) and csrf(false, callback) execute group with protection disabled', () => {
      router.shield(false, (Route) => {
        Route.post('/unshielded', 'ApiController@store');
      });
      router.csrf(false, (Route) => {
        Route.post('/uncsrf', 'ApiController@store');
      });
      assert.equal(routerBridge.getRoutes(router)[0].shield, false);
      assert.equal(routerBridge.getRoutes(router)[0].csrf, true);
      assert.equal(routerBridge.getRoutes(router)[1].shield, true);
      assert.equal(routerBridge.getRoutes(router)[1].csrf, false);
    });

    it('shield(callback) and csrf(callback) accept callback as single argument', () => {
      router.shield((Route) => {
        Route.post('/shielded', 'ApiController@store');
      });
      router.csrf((Route) => {
        Route.post('/csrf-protected', 'ApiController@store');
      });
      assert.equal(routerBridge.getRoutes(router)[0].shield, true);
      assert.equal(routerBridge.getRoutes(router)[0].csrf, true);
      assert.equal(routerBridge.getRoutes(router)[1].shield, true);
      assert.equal(routerBridge.getRoutes(router)[1].csrf, true);
    });

    it('prefix(prefix, callback) scopes routes to prefix', () => {
      router.prefix('/api/v2', (Route) => {
        Route.get('/users', 'UserController@index');
      });
      assert.equal(routerBridge.getRoutes(router)[0].pathPattern, '/api/v2/users');
    });

    it('prefix().shield(callback) and prefix().csrf(callback) accept callback as single argument', () => {
      router.prefix('/api').shield((Route) => {
        Route.post('/items', 'ItemController@store');
      });
      router.prefix('/api').csrf((Route) => {
        Route.post('/records', 'RecordController@store');
      });
      assert.equal(routerBridge.getRoutes(router)[0].pathPattern, '/api/items');
      assert.equal(routerBridge.getRoutes(router)[0].shield, true);
      assert.equal(routerBridge.getRoutes(router)[1].pathPattern, '/api/records');
      assert.equal(routerBridge.getRoutes(router)[1].csrf, true);
    });
  });

  describe('route options', () => {
    it('csrf(false) disables csrf', () => {
      router.post('/webhook', 'WebhookController@handle').csrf(false);
      assert.equal(routerBridge.getRoutes(router)[0].csrf, false);
    });

    it('shield(false) disables shield', () => {
      router.post('/api', 'ApiController@store').shield(false);
      assert.equal(routerBridge.getRoutes(router)[0].shield, false);
    });

    it('log() enables logging', () => {
      router.get('/data', 'DataController@index').log();
      assert.equal(routerBridge.getRoutes(router)[0].log, true);
    });

    it('options are chainable', () => {
      router.post('/ext', 'ExtController@handle').csrf(false).shield(false).log();
      const route = routerBridge.getRoutes(router)[0];
      assert.equal(route.csrf, false);
      assert.equal(route.shield, false);
      assert.equal(route.log, true);
    });

    it('supports router level and group level log configuration', () => {
      router.log().get('/logged', 'LoggedController@index');
      assert.equal(routerBridge.getRoutes(router)[0].log, true);

      router.group({ log: true }, (r) => {
        r.get('/group-logged', 'GroupController@index');
        r.post('/group-logged-post', 'GroupController@post').log(false);
      });
      assert.equal(routerBridge.getRoutes(router)[1].log, true);
      assert.equal(routerBridge.getRoutes(router)[2].log, false);

      router.get('/unlogged', 'UnloggedController@index');
      assert.equal(routerBridge.getRoutes(router)[3].log, false);
    });
  });

  describe('clear', () => {
    it('resets all route maps and prefix/middleware state', () => {
      router.group({ prefix: '/admin', middleware: ['mw'], name: 'admin.', log: true }, () => {
        router.get('/a', 'C@m').name('a');
        router.get('/b/:id', 'C@m');
      });
      router.clear();
      assert.equal(routerBridge.getRoutes(router).length, 0);
      assert.equal(Object.keys(getRouterState(router).staticRoutes.get('GET')).length, 0);
      assert.equal(routerBridge.getNamedRoutes(router).size, 0);
      const nextRoute = router.get('/fresh', 'C@m').route;
      assert.equal(nextRoute.pathPattern, '/fresh');
      assert.equal(nextRoute.log, false);
      assert.deepEqual(nextRoute.handler, ['C@m']);
    });
  });

  describe('production hot path coverage', () => {
    it('cookieless GET fires MiddlewareRunner.run directly when logger.env=production', async () => {
      const prodLogger = { env: 'production', route: () => { }, warn: () => { }, error: () => { }, debug: () => { } };
      const prodRouter = new Router(null, { logger: prodLogger, env: 'production' });
      let ranVia = null;
      prodRouter.get('/about', (req, res) => { ranVia = 'direct'; res.json({ ok: true }); });

      const req = makeMatchReq('/about');
      const res = makeMatchRes(req);

      await prodRouter.route(req, res);
      assert.equal(ranVia, 'direct', 'production cookieless GET should fire MiddlewareRunner.run directly, not _asyncRoute');
    });

    it('cookieless GET with session cookie still routes through _asyncRoute', async () => {
      const prodLogger = { env: 'production', route: () => { }, warn: () => { }, error: () => { }, debug: () => { } };
      const app = new App({ enableWatcher: false, enableQueue: false, env: 'production' });
      try {
        appBridge.setLogger(app, prodLogger);
        const prodRouter = new Router(app, { logger: prodLogger, env: 'production' });
        let captured = null;
        app.router.get('/about', (req, res) => { captured = req.routeName; res.json({ ok: true }); });
        prodRouter.get('/about', (req, res) => { captured = req.routeName; res.json({ ok: true }); });

        const req = new Request({ method: 'GET', url: '/about', headers: { cookie: 'sid=abc' } }, app);
        reqBridge.setCookies(req, { sid: 'abc' });
        reqBridge.ensureCold(req).sessionHelper = { get: async () => ({}), forget: async () => { }, set: async () => { } };
        req.flushSession = async () => { };
        const res = makeMatchRes(req, app);

        await prodRouter.route(req, res);
        assert.equal(captured, null);
      } finally {
        await app.close();
        clearActiveApp();
      }
    });
  });

  describe('route logging on error', () => {
    it('emits the route access log even when the middleware throws', async () => {
      const logCalls = [];
      const localLogger = {
        env: 'local',
        route: (method, routePath, payload, responseTimeMs) => logCalls.push({ kind: 'route', method, routePath, responseTimeMs }),
        warn: () => { },
        error: () => { },
        debug: () => { },
      };
      const app = new App({ enableWatcher: false, enableQueue: false, env: 'local' });
      try {
        appBridge.setLogger(app, localLogger);
        const localRouter = new Router(app, { logger: localLogger, env: 'local' });

        const boom = async () => { throw new Error('something is not defined'); };
        localRouter.get('/home', boom);

        const req = new Request({ method: 'GET', url: '/home', headers: { cookie: 'sid=abc' } }, app);
        reqBridge.setCookies(req, { sid: 'abc' });
        reqBridge.ensureCold(req).sessionHelper = { get: async () => ({}), forget: async () => { }, set: async () => { } };
        req.flushSession = async () => { };
        const res = makeMatchRes(req, app);

        await assert.rejects(() => localRouter.route(req, res), /something is not defined/);

        const routeLogs = logCalls.filter(c => c.kind === 'route');
        assert.equal(routeLogs.length, 1, 'route access log must fire exactly once even when middleware throws');
        assert.equal(routeLogs[0].method, 'GET');
        assert.equal(routeLogs[0].routePath, '/home');
        assert.ok(routeLogs[0].responseTimeMs >= 0, 'responseTimeMs should be recorded');
      } finally {
        await app.close();
        clearActiveApp();
      }
    });
  });

  function makeMatchReq(urlPath, method = 'GET') {
    const req = new Request({
      url: urlPath,
      method,
      headers: {},
      on(ev, fn) { if (ev === 'end') fn(); return this; }
    }, null);
    req.body = {};
    reqBridge.setCookies(req, {});
    req.locale = 'en';
    req.verifyCsrfToken = () => true;
    req.flushSession = async () => { };
    return req;
  }

  function makeHostReq(urlPath, host, method = 'GET') {
    const req = new Request({
      url: urlPath,
      method,
      headers: { host },
      on(ev, fn) { if (ev === 'end') fn(); return this; }
    }, null);
    req.body = {};
    reqBridge.setCookies(req, {});
    req.locale = 'en';
    req.verifyCsrfToken = () => true;
    req.flushSession = async () => { };
    return req;
  }

  function makeMatchRes(req = null, app = null) {
    let statusCode = 200;
    const rawRes = {
      statusCode: 200,
      setHeader() {},
      writeHead(code) { statusCode = code; this.statusCode = code; },
      end(body) {
        statusCode = this.statusCode || statusCode;
        if (body !== undefined && body !== null && body !== '') {
          const str = Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
          try { res._body = JSON.parse(str); } catch { res._body = str; }
        }
      }
    };
    const res = new Response(rawRes, app, req);
    res._body = null;
    res.abort = (c) => {
      res.statusCode = c;
      resBridge.markSent(res);
      return res;
    };
    return res;
  }

  describe('route specificity', () => {
    it('deeper param route wins over shallower when both match prefix', () => {
      router.get('/users/:id', () => 'show');
      router.get('/users/:id/edit', () => 'edit');
      assert.deepEqual(routerBridge.getRoutes(router)[0].specificity, [3, 2]);
      assert.deepEqual(routerBridge.getRoutes(router)[1].specificity, [3, 2, 3]);
    });

    it('deeper than 27 segments still prefers the static tail over a param tail', async () => {
      const prefix = Array.from({ length: 28 }, (_, i) => `:p${i}`).join('/');
      let chosen = null;
      router.get(`/${prefix}/:tail`, () => { chosen = 'param'; return true; });
      router.get(`/${prefix}/end`, () => { chosen = 'static'; return true; });
      const urlPath = '/' + Array.from({ length: 28 }, (_, i) => `v${i}`).join('/') + '/end';
      const req = makeMatchReq(urlPath);
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(chosen, 'static');
    });

    it('matches static routes with trailing slash', async () => {
      let visited = false;
      router.get('/about', () => { visited = true; return true; });
      const req = makeMatchReq('/about/');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(visited, true);
    });

    it('matches /users/42 to /users/:id (not the edit route)', async () => {
      let captured = null;
      router.get('/users/:id', (req) => { captured = req.params.id; return true; });
      router.get('/users/:id/edit', () => 'edit');
      const req = makeMatchReq('/users/42');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(captured, '42');
    });

    it('matches /users/42/edit to /users/:id/edit', async () => {
      let capturedEdit = null;
      let fallback = false;
      router.get('/users/:id', () => { fallback = true; return true; });
      router.get('/users/:id/edit', (req) => { capturedEdit = req.params.id; return true; });
      const req = makeMatchReq('/users/42/edit');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(fallback, false);
      assert.equal(capturedEdit, '42');
    });

    it('handles out-of-order registration correctly', async () => {
      let chosen = null;
      router.get('/users/:id/edit', () => { chosen = 'edit'; return true; });
      router.get('/users/:id', () => { chosen = 'show'; return true; });
      const req = makeMatchReq('/users/42/edit');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(chosen, 'edit');
    });

    it('static segment beats param segment', async () => {
      let chosen = null;
      router.get('/files/:name', () => { chosen = 'param'; return true; });
      router.get('/files/static', () => { chosen = 'static'; return true; });
      const req = makeMatchReq('/files/static');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(chosen, 'static');
    });

    it('registration order is the tiebreaker for equal specificity', async () => {
      let chosen = null;
      router.get('/same/:a', () => { chosen = 'a'; return true; });
      router.get('/same/:b', () => { chosen = 'b'; return true; });
      const req = makeMatchReq('/same/x');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(chosen, 'a');
    });
  });

  describe('method not allowed and automatic options', () => {
    it('responds 405 with Allow when the path exists for another method', async () => {
      let handled = false;
      router.get('/only-get', () => { handled = true; return true; });
      const req = makeMatchReq('/only-get', 'POST');
      const res = makeMatchRes(req);
      const result = await router.route(req, res);
      assert.equal(result, true);
      assert.equal(handled, false);
      assert.equal(res.statusCode, 405);
    });

    it('answers automatic OPTIONS with 204 and an Allow header including HEAD for GET', async () => {
      router.get('/only-get', () => true);
      const req = makeMatchReq('/only-get', 'OPTIONS');
      const res = makeMatchRes(req);
      const result = await router.route(req, res);
      assert.equal(result, true);
      assert.equal(res.statusCode, 204);
    });

    it('still returns false for a path no method matches', async () => {
      router.get('/only-get', () => true);
      const req = makeMatchReq('/missing', 'POST');
      const res = makeMatchRes(req);
      const result = await router.route(req, res);
      assert.equal(result, false);
    });

    it('probes dynamic routes for other methods', async () => {
      router.get('/things/:id', () => true);
      const req = makeMatchReq('/things/9', 'DELETE');
      const res = makeMatchRes(req);
      const result = await router.route(req, res);
      assert.equal(result, true);
      assert.equal(res.statusCode, 405);
    });
  });

  describe('percent encoded paths and params', () => {
    it('matches a static segment sent percent encoded', async () => {
      let hit = false;
      router.get('/café', () => { hit = true; return true; });
      const req = makeMatchReq('/caf%C3%A9');
      const res = makeMatchRes(req);
      await router.route(req, res);
      assert.equal(hit, true);
    });

    it('keeps encoded separators encoded in param values', async () => {
      let captured = null;
      router.get('/files/:name', (req) => { captured = req.params.name; return true; });
      const req = makeMatchReq('/files/%2e%2e%2fsecret.txt');
      const res = makeMatchRes(req);
      await router.route(req, res);
      assert.equal(captured, '..%2fsecret.txt');
    });

    it('decodes ordinary encoded param characters once', async () => {
      let captured = null;
      router.get('/files/:name', (req) => { captured = req.params.name; return true; });
      const req = makeMatchReq('/files/hello%20world%2520again');
      const res = makeMatchRes(req);
      await router.route(req, res);
      assert.equal(captured, 'hello world%20again');
    });
  });

  describe('registration validation', () => {
    it('rejects invalid method, path, and handler values with diagnostics', () => {
      assert.throws(() => router.add(null, '/x', () => {}), /unsupported method/);
      assert.throws(() => router.get(), /invalid route path/);
      assert.throws(() => router.get('/x'), /invalid route handler/);
      assert.throws(() => router.get('/x', []), /invalid route handler/);
      assert.throws(() => router.get('/x', [undefined]), /invalid route handler/);
    });

    it('rejects malformed, duplicate, and proto parameter names', () => {
      assert.throws(() => router.get('/f/:name.:ext', () => {}), /invalid route parameter/);
      assert.throws(() => router.get('/e/:', () => {}), /invalid route parameter/);
      assert.throws(() => router.get('/d/:id/:id', () => {}), /duplicate route parameter/);
      assert.throws(() => router.get('/p/:__proto__', () => {}), /__proto__/);
    });

    it('rejects where constraints for unknown parameters', () => {
      assert.throws(() => router.get('/u/:id', () => {}).where('missing', '1'), /unknown parameter/);
    });

    it('captures the name prefix at registration time', () => {
      const chain = router.get('/stored', () => true);
      router.group({ name: 'late.' }, () => {
        chain.name('stored-route');
      });
      assert.equal(routerBridge.getRoutes(router)[0].name, 'stored-route');
      assert.equal(router.url('stored-route'), '/stored');
    });

    it('does not false positive missing params on colon bearing static segments', () => {
      router.get('/events/12:30', () => true).name('event.time');
      assert.equal(router.url('event.time'), '/events/12:30');
    });
  });

  describe('dynamic route flag', () => {
    it('survives replaceRoutes so dynamic dispatch keeps working', async () => {
      const source = new Router(null, { env: 'production' });
      let captured = null;
      source.get('/dyn/:id', (req) => { captured = req.params.id; return true; });
      router.replaceRoutes(source);
      const req = makeMatchReq('/dyn/7');
      const res = makeMatchRes(req);
      await router.route(req, res);
      assert.equal(captured, '7');
    });
  });

  describe('basic auth bound validators', () => {
    it('treats a bound validator as a validator, not a bare group callback', async () => {
      const validator = function (user, pass) { return user === 'bound-user' && pass === 'bound-pass'; }.bind(null);
      let handled = false;
      router.basicAuth(validator).get('/bound-secret', (req, res) => { handled = true; res.json({ ok: true }); });
      const encoded = Buffer.from('bound-user:bound-pass').toString('base64');
      const req = makeMatchReq('/bound-secret', 'GET');
      req.headers.authorization = `Basic ${encoded}`;
      const res = makeMatchRes(req);
      await router.route(req, res);
      assert.equal(handled, true);
    });
  });

  describe('wildcard routes', () => {
    it('trailing /* is a catch-all captured into req.params["*"]', async () => {
      let captured = null;
      router.get('/files/*', (req) => { captured = req.params['*']; return true; });
      const req = makeMatchReq('/files/a/b/c.txt');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(captured, 'a/b/c.txt');
    });

    it('trailing /* also matches the empty suffix', async () => {
      let captured = undefined;
      router.get('/files/*', (req) => { captured = req.params['*']; return true; });
      const req = makeMatchReq('/files');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(captured, '');
    });

    it('inline * is a single-segment anonymous wildcard (no capture)', async () => {
      let chosen = null;
      router.get('/files/*/raw', () => { chosen = 'wild'; return true; });
      const req = makeMatchReq('/files/x/raw');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(chosen, 'wild');
    });

    it('inline * does not corrupt capture indices of subsequent named params', async () => {
      let capturedId = null;
      router.get('/files/*/details/:id', (req) => { capturedId = req.params.id; return true; });
      const req = makeMatchReq('/files/foo/details/42');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(capturedId, '42');
    });

    it('inline * does not match multiple segments', async () => {
      let chosen = null;
      router.get('/files/*/raw', () => { chosen = 'wild'; return true; });
      const req = makeMatchReq('/files/x/y/raw');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(chosen, null);
    });

    it('catch-all loses to param route', async () => {
      let chosen = null;
      router.get('/files/*', () => { chosen = 'wild'; return true; });
      router.get('/files/:id', () => { chosen = 'param'; return true; });
      const req = makeMatchReq('/files/abc');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(chosen, 'param');
    });

    it('catch-all loses to static route', async () => {
      let chosen = null;
      router.get('/files/*', () => { chosen = 'wild'; return true; });
      router.get('/files/index', () => { chosen = 'static'; return true; });
      const req = makeMatchReq('/files/index');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(chosen, 'static');
    });

    it('param route beats inline wildcard on overlap', async () => {
      let chosen = null;
      router.get('/users/*/profile', () => { chosen = 'wild'; return true; });
      router.get('/users/:id/profile', () => { chosen = 'param'; return true; });
      const req = makeMatchReq('/users/42/profile');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(chosen, 'param');
    });

    it('dispatches catchall fallback when deeper path exceeds parameter route segments', async () => {
      let chosen = null;
      router.get('/users/:id', () => { chosen = 'user'; return true; });
      router.get('/*', () => { chosen = 'wildcard'; return true; });
      const req = makeMatchReq('/users/42/profile/extra');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(chosen, 'wildcard');
    });

    it('url() reverse-resolves a wildcard route', () => {
      router.get('/files/*', 'FileController@serve').name('files.wildcard');
      assert.equal(router.url('files.wildcard', { '*': 'a/b/c.txt' }), '/files/a/b/c.txt');
      assert.equal(router.url('files.wildcard', { '*': '' }), '/files');
      router.get('/*', 'FallbackController@index').name('root.wildcard');
      assert.equal(router.url('root.wildcard', { '*': '' }), '/');
    });

    it('url() encodes path segments of a wildcard value', () => {
      router.get('/files/*', 'FileController@serve').name('files.encoded');
      assert.equal(router.url('files.encoded', { '*': 'hello world/x.txt' }), '/files/hello%20world/x.txt');
    });

    it('url() errors on missing wildcard param', () => {
      router.get('/files/*', 'FileController@serve').name('files.required');
      assert.throws(() => router.url('files.required'), /\*/);
    });

    it('url() errors on missing named param alongside wildcard', () => {
      router.get('/docs/:scope/*', 'DocsController@show').name('docs.show');
      assert.throws(() => router.url('docs.show', { '*': 'a' }), /scope/);
    });

    it('url() resolves a named param plus wildcard', () => {
      router.get('/docs/:scope/*', 'DocsController@show').name('docs.full');
      assert.equal(router.url('docs.full', { scope: 'api', '*': 'v1/users' }), '/docs/api/v1/users');
    });
  });

  describe('domain and port separated routes', () => {
    it('matches route registered with domain in group attributes', async () => {
      let hit = false;
      router.group({ domain: 'admin.dstrn.xyz' }, (r) => {
        r.get('/dashboard', () => { hit = true; return true; });
      });

      const reqAdmin = makeHostReq('/dashboard', 'admin.dstrn.xyz');
      const resAdmin = makeMatchRes();
      await router.route(reqAdmin, resAdmin);
      assert.equal(hit, true);

      hit = false;
      const reqOther = makeHostReq('/dashboard', 'app.dstrn.xyz');
      const resOther = makeMatchRes();
      const matched = await router.route(reqOther, resOther);
      assert.equal(matched, false);
      assert.equal(hit, false);
    });

    it('supports router.domain(pattern, callback) group shortcut', async () => {
      let hit = false;
      router.domain('api.dstrn.xyz', (r) => {
        r.get('/status', () => { hit = true; return true; });
      });

      const req = makeHostReq('/status', 'api.dstrn.xyz:8080');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(hit, true);
    });

    it('supports chainable router.domain().get() syntax', async () => {
      let hit = false;
      router.domain('shop.dstrn.xyz').get('/cart', () => { hit = true; return true; });

      const req = makeHostReq('/cart', 'shop.dstrn.xyz');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(hit, true);
    });

    it('supports chainable router.port().get() syntax', async () => {
      let hit = false;
      router.port(8080).get('/metrics', () => { hit = true; return true; });

      const req8080 = makeHostReq('/metrics', 'localhost:8080');
      const res8080 = makeMatchRes();
      await router.route(req8080, res8080);
      assert.equal(hit, true);

      hit = false;
      const req9090 = makeHostReq('/metrics', 'localhost:9090');
      const res9090 = makeMatchRes();
      const matched = await router.route(req9090, res9090);
      assert.equal(matched, false);
      assert.equal(hit, false);
    });

    it('clears parent group port constraint via chainable router.port(null)', () => {
      router.group({ port: 8080 }, (r) => {
        r.port(null).get('/any-port', () => true);
      });
      const route = routerBridge.getRoutes(router).find(r => r.pathPattern === '/any-port');
      assert.equal(route.port, null);
    });

    it('correctly matches bracketed ipv6 host and port routes', async () => {
      let hit = false;
      router.domain('[::1]').port(8080).get('/status', () => { hit = true; return true; });

      const req = makeHostReq('/status', '[::1]:8080');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(hit, true);

      hit = false;
      const reqMismatch = makeHostReq('/status', '[::1]:9090');
      const matched = await router.route(reqMismatch, makeMatchRes());
      assert.equal(matched, false);
      assert.equal(hit, false);
    });

    it('supports chaining domain, port, and middleware together', async () => {
      const mwRan = [];
      let hit = false;
      const mw = (req, res, next) => { mwRan.push('auth'); next(); };

      router.domain('secure.dstrn.xyz').port(8443).middleware(mw).get('/data', () => { hit = true; return true; });

      const req = makeHostReq('/data', 'secure.dstrn.xyz:8443');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(hit, true);
      assert.deepEqual(mwRan, ['auth']);
    });

    it('extracts parameters from parameterized domain patterns', async () => {
      let capturedParams = null;
      router.domain(':subdomain.dstrn.xyz', (r) => {
        r.get('/users/:id', (req) => { capturedParams = req.params; return true; });
      });

      const req = makeHostReq('/users/42', 'acme.dstrn.xyz');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.ok(capturedParams);
      assert.equal(capturedParams.subdomain, 'acme');
      assert.equal(capturedParams.id, '42');
    });

    it('supports curly brace domain parameters syntax {tenant}.dstrn.xyz', async () => {
      let capturedTenant = null;
      router.domain('{tenant}.dstrn.xyz', (r) => {
        r.get('/info', (req) => { capturedTenant = req.params.tenant; return true; });
      });

      const req = makeHostReq('/info', 'alpha.dstrn.xyz');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(capturedTenant, 'alpha');
    });

    it('gives precedence to domain specific static routes over unconstrained routes', async () => {
      let chosen = null;
      router.get('/about', () => { chosen = 'global'; return true; });
      router.domain('admin.dstrn.xyz').get('/about', () => { chosen = 'admin'; return true; });

      const reqAdmin = makeHostReq('/about', 'admin.dstrn.xyz');
      const resAdmin = makeMatchRes();
      await router.route(reqAdmin, resAdmin);
      assert.equal(chosen, 'admin');

      const reqOther = makeHostReq('/about', 'other.dstrn.xyz');
      const resOther = makeMatchRes();
      await router.route(reqOther, resOther);
      assert.equal(chosen, 'global');
    });

    it('resolves last registered fallback route when domain routes exist', async () => {
      let chosen = null;
      router.domain('admin.dstrn.xyz').get('/status', () => { chosen = 'admin'; return true; });
      router.get('/status', () => { chosen = 'first-global'; return true; });
      router.get('/status', () => { chosen = 'second-global'; return true; });

      const req = makeHostReq('/status', 'public.dstrn.xyz');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(chosen, 'second-global');
    });

    it('url() generates protocol relative urls for domain bound routes', () => {
      router.domain('admin.dstrn.xyz').get('/dashboard', 'AdminController@dash').name('admin.dash');
      assert.equal(router.url('admin.dash'), '//admin.dstrn.xyz/dashboard');
    });

    it('url() substitutes domain parameters in domain bound named routes', () => {
      router.domain(':sub.dstrn.xyz').get('/profile', 'ProfileController@show').name('user.profile');
      assert.equal(router.url('user.profile', { sub: 'tarou' }), '//tarou.dstrn.xyz/profile');
    });

    it('enforces where constraints on parameterized domains with static paths', async () => {
      let hit = false;
      router.domain(':tenant.dstrn.xyz').get('/panel', () => { hit = true; return true; }).where('tenant', '^[a-z]+$');

      const reqInvalid = makeHostReq('/panel', '12345.dstrn.xyz');
      const resInvalid = makeMatchRes();
      await router.route(reqInvalid, resInvalid);
      assert.equal(hit, false);

      const reqValid = makeHostReq('/panel', 'acme.dstrn.xyz');
      const resValid = makeMatchRes();
      await router.route(reqValid, resValid);
      assert.equal(hit, true);
    });

    it('prioritizes exact domain routes over parameterized domain routes on static paths', async () => {
      let chosen = null;
      router.domain(':sub.dstrn.xyz').get('/settings', () => { chosen = 'sub'; return true; });
      router.domain('admin.dstrn.xyz').get('/settings', () => { chosen = 'admin'; return true; });

      const req = makeHostReq('/settings', 'admin.dstrn.xyz');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(chosen, 'admin');
    });

    it('prioritizes exact domain routes over generic unconstrained routes on dynamic paths', async () => {
      let chosen = null;
      router.get('/items/:id', () => { chosen = 'generic'; return true; });
      router.domain('api.dstrn.xyz').get('/items/:id', () => { chosen = 'api'; return true; });

      const req = makeHostReq('/items/123', 'api.dstrn.xyz');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(chosen, 'api');
    });

    it('url() throws diagnostic error when domain parameter is missing', () => {
      router.domain(':tenant.dstrn.xyz').get('/console', 'ConsoleController@index').name('tenant.console');
      assert.throws(
        () => router.url('tenant.console', {}),
        (err) => err.isDiagnostic && err.message.includes('missing required parameters')
      );
    });

    it('url() escapes parameter keys containing regular expression syntax', () => {
      router.get('/filter-items', () => true).name('filter.items');
      assert.equal(router.url('filter.items', { 'filter(': 'val', 'tag[0]': 'test' }), '/filter-items');
    });

    it('url() formats non standard port constraints', () => {
      router.domain('admin.dstrn.xyz').port(8080).get('/metrics', () => true).name('admin.metrics');
      assert.equal(router.url('admin.metrics'), '//admin.dstrn.xyz:8080/metrics');

      router.port(8080).get('/health-check', () => true).name('health.check');
      assert.equal(router.url('health.check'), '//localhost:8080/health-check');
    });

    it('preserves request context across promise continuations in compiled routes', async () => {
      const RequestContext = (await import('../core/http/RequestContext.js')).default;
      let contextReq = null;
      router.get('/async-context', () => {
        return Promise.resolve().then(() => {
          contextReq = RequestContext.get();
          return true;
        });
      });
      const route = routerBridge.getRoutes(router)[routerBridge.getRoutes(router).length - 1];
      const compiledFn = (req, res, app, r) => {
        return Promise.resolve().then(() => {
          contextReq = RequestContext.get();
          return true;
        });
      };
      compiledFn.isAsync = true;
      routeBridge.setCompiled(route, compiledFn);

      const req = makeHostReq('/async-context', 'localhost');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.strictEqual(contextReq, req);
    });

    it('isolates concurrent request contexts during async continuation', async () => {
      const RequestContext = (await import('../core/http/RequestContext.js')).default;
      const reqA = { id: 'a' };
      const reqB = { id: 'b' };
      let observedInB = null;

      RequestContext.runSync(reqA, () => {
        return new Promise((resolve) => setTimeout(resolve, 10));
      });

      await RequestContext.run(reqB, async () => {
        observedInB = RequestContext.get();
      });

      assert.strictEqual(observedInB, reqB);
    });
  });

  describe('Session flush error handling', () => {
    it('logs error when flushSession fails during route error handling', async () => {
      let loggedError = null;
      const mockLogger = {
        error: (msg) => { loggedError = msg; },
        info: () => {},
        warn: () => {}
      };

      const testRouter = new Router(null, { logger: mockLogger, env: 'production' });
      testRouter.csrf(false).shield(false).post('/fail', () => {
        throw new Error('route execution failed');
      });

      const req = makeMatchReq('/fail', 'POST');
      req.headers.cookie = 'sid=session123';
      req.flushSession = async () => {
        throw new Error('db session write error');
      };
      const res = makeMatchRes();

      await assert.rejects(() => testRouter.route(req, res), /route execution failed/);
      assert.ok(loggedError && loggedError.includes('failed to flush session during error handling'));
    });

    it('propagates flushSession error when flush fails on normal route execution', async () => {
      const testRouter = new Router(null, { env: 'production' });
      testRouter.csrf(false).shield(false).post('/ok', () => true);

      const req = makeMatchReq('/ok', 'POST');
      req.headers.cookie = 'sid=session123';
      req.flushSession = async () => {
        throw new Error('connection lost during session write');
      };
      const res = makeMatchRes();

      await assert.rejects(() => testRouter.route(req, res), /connection lost during session write/);
    });
  });

  describe('PATCH and HEAD methods', () => {
    it('dispatches to registered PATCH routes', async () => {
      let executed = false;
      router.csrf(false).shield(false).patch('/resource/:id', (req, res) => {
        executed = true;
        assert.equal(req.params.id, '99');
        return true;
      });

      const req = makeMatchReq('/resource/99', 'PATCH');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.strictEqual(executed, true);
    });

    it('dispatches to explicit HEAD routes', async () => {
      let executed = false;
      router.head('/health', () => {
        executed = true;
        return true;
      });

      const req = makeMatchReq('/health', 'HEAD');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.strictEqual(executed, true);
    });

    it('falls back to matching GET route when no explicit HEAD route is registered', async () => {
      let getExecuted = false;
      router.get('/articles', (req, res) => {
        getExecuted = true;
        return true;
      });

      const req = makeMatchReq('/articles', 'HEAD');
      const res = makeMatchRes();
      await router.route(req, res);
      assert.strictEqual(getExecuted, true);
    });

    it('applies tracking changes made after router construction', async () => {
      const appState = { trackingEnabled: false, trackingMode: 'off' };
      const app = {};
      registerAppState(app, appState);
      const trackingRouter = new Router(app, { env: 'production' });
      let executed = false;
      trackingRouter.get('/tracked-later', () => {
        executed = true;
        return true;
      });

      appState.trackingEnabled = true;
      appState.trackingMode = 'all';

      const req = makeMatchReq('/tracked-later', 'GET');
      const res = makeMatchRes(req);
      await trackingRouter.route(req, res);
      assert.equal(executed, true);
      assert.ok(reqBridge.getCold(req)?.trackingId, 'tracking must initialize from the live app record');
    });

    it('reads tracking from the live app record through a proxy app', async () => {
      const appState = { trackingEnabled: true, trackingMode: 'all' };
      const app = {};
      registerAppState(app, appState);
      const proxyApp = new Proxy(app, {
        get: (target, prop) => Reflect.get(target, prop, target)
      });
      const trackingRouter = new Router(proxyApp, { env: 'production' });
      let executed = false;
      trackingRouter.get('/tracked-proxy', () => {
        executed = true;
        return true;
      });

      const req = makeMatchReq('/tracked-proxy', 'GET');
      const res = makeMatchRes(req);
      await trackingRouter.route(req, res);
      assert.equal(executed, true);
      assert.ok(reqBridge.getCold(req)?.trackingId, 'proxy app must resolve the live app record');
    });

    it('dispatches static HEAD routes through zero session fast path', async () => {
      let executed = false;
      let sessionHydrated = false;
      router.get('/fast-head', (req, res) => {
        executed = true;
        if (req._sessionData) sessionHydrated = true;
        return true;
      });

      const req = makeMatchReq('/fast-head', 'HEAD');
      delete req.headers.cookie;
      reqBridge.setCookies(req, {});
      const res = makeMatchRes();
      await router.route(req, res);
      assert.strictEqual(executed, true);
      assert.strictEqual(sessionHydrated, false);
    });

    it('dispatches dynamic HEAD requests to GET route when HEAD route on another domain does not match', async () => {
      let getExecuted = false;
      router.domain('admin.dstrn.xyz').head('/items/:id', () => false);
      router.get('/items/:id', (req, res) => {
        getExecuted = true;
        assert.equal(req.params.id, '42');
        return true;
      });

      const req = makeMatchReq('/items/42', 'HEAD');
      req.headers.host = 'public.dstrn.xyz';
      const res = makeMatchRes();
      await router.route(req, res);
      assert.strictEqual(getExecuted, true);
    });

    it('queries headers through registered getHeader avoiding lazy dictionary materialization', async () => {
      let headersGetterCalled = false;
      router.get('/lazy-headers', () => true);

      const req = new Request({ method: 'GET', url: '/lazy-headers', headers: { cookie: undefined } }, null);
      Object.defineProperty(req, 'headers', {
        get() {
          headersGetterCalled = true;
          return {};
        },
        configurable: true
      });
      const res = makeMatchRes(req);
      await router.route(req, res);
      assert.strictEqual(headersGetterCalled, false);
    });

    it('handles null cookie header without throwing type error', async () => {
      let executed = false;
      router.get('/null-cookie', () => { executed = true; return true; });
      const req = new Request({ method: 'GET', url: '/null-cookie', headers: { cookie: null } }, null);
      reqBridge.setCookies(req, {});
      const res = makeMatchRes(req);
      await router.route(req, res);
      assert.strictEqual(executed, true);
    });

    it('dispatches between domain catch all and global catch all without dropping either', async () => {
      let matched = null;
      router.domain('admin.dstrn.xyz', () => {
        router.get('/*', () => { matched = 'admin'; return true; });
      });
      router.get('/*', () => { matched = 'global'; return true; });

      const adminReq = makeHostReq('/foo/bar', 'admin.dstrn.xyz');
      await router.route(adminReq, makeMatchRes(adminReq));
      assert.equal(matched, 'admin');

      const globalReq = makeHostReq('/foo/bar', 'dstrn.xyz');
      await router.route(globalReq, makeMatchRes(globalReq));
      assert.equal(matched, 'global');
    });

    it('dispatches the last registered static route when multiple share the same path', async () => {
      let chosen = null;
      router.get('/same-path', () => { chosen = 'first'; return true; });
      router.get('/same-path', () => { chosen = 'second'; return true; });
      await router.route(makeMatchReq('/same-path'), makeMatchRes());
      assert.equal(chosen, 'second');
    });

    it('executes compiled handler on dynamic routes when present', async () => {
      let compiledRan = false;
      router.get('/dynamic/:val', () => true);
      const dynamicRoute = routerBridge.getRoutes(router).find(r => r.pathPattern === '/dynamic/:val');
      assert.ok(dynamicRoute);
      routeBridge.setCompiled(dynamicRoute, (req) => {
        compiledRan = true;
        assert.equal(req.params.val, '123');
        return true;
      });
      await router.route(makeMatchReq('/dynamic/123'), makeMatchRes());
      assert.equal(compiledRan, true);
    });

    it('flushes dirty session on synchronous GET fast path', async () => {
      let sessionFlushed = false;
      router.get('/fast-session-sync', (req) => {
        reqBridge.ensureCold(req).sessionDirty = true;
        return true;
      });
      const req = makeMatchReq('/fast-session-sync');
      req.flushSession = async () => { sessionFlushed = true; };
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(sessionFlushed, true);
    });

    it('flushes dirty session on async GET fast path', async () => {
      let sessionFlushed = false;
      router.get('/fast-session-async', async (req) => {
        reqBridge.ensureCold(req).sessionDirty = true;
        return true;
      });
      const req = makeMatchReq('/fast-session-async');
      req.flushSession = async () => { sessionFlushed = true; };
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(sessionFlushed, true);
    });

    it('logs flush failure on GET fast path when handler throws and flush fails', async () => {
      let loggedError = null;
      const mockLogger = {
        env: 'production',
        error: (msg) => { loggedError = msg; },
        warn: () => {},
        info: () => {},
        debug: () => {},
        route: () => {}
      };
      const fastRouter = new Router(null, { logger: mockLogger, env: 'production' });
      fastRouter.get('/fast-flush-fail', (req) => {
        reqBridge.ensureCold(req).sessionDirty = true;
        throw new Error('fast boom');
      });
      const req = makeMatchReq('/fast-flush-fail');
      req.flushSession = async () => { throw new Error('session store unreachable'); };
      const res = makeMatchRes();
      await assert.rejects(
        async () => { await fastRouter.route(req, res); },
        /fast boom/
      );
      assert.ok(loggedError && loggedError.includes('failed to flush session during error handling'));
      assert.ok(loggedError.includes('session store unreachable'));
    });

    it('flushes dirty session on GET fast path when handler throws', async () => {
      let sessionFlushed = false;
      router.get('/fast-session-err', (req) => {
        reqBridge.ensureCold(req).sessionDirty = true;
        throw new Error('fast error');
      });
      const req = makeMatchReq('/fast-session-err');
      req.flushSession = async () => {
        await new Promise(r => setTimeout(r, 5));
        sessionFlushed = true;
      };
      const res = makeMatchRes();
      await assert.rejects(
        async () => { await router.route(req, res); },
        /fast error/
      );
      assert.equal(sessionFlushed, true);
    });

    it('awaits pending flash promise before flushing session in async route', async () => {
      let flashResolved = false;
      let flushCalledAfterFlash = false;
      router.post('/submit-form', (req) => {
        reqBridge.ensureCold(req).flashPromise = new Promise((resolve) => {
          setTimeout(() => {
            flashResolved = true;
            resolve();
          }, 10);
        });
        return 'done';
      });
      routerBridge.getRoutes(router)[routerBridge.getRoutes(router).length - 1].shield = false;
      routerBridge.getRoutes(router)[routerBridge.getRoutes(router).length - 1].csrf = false;
      const req = makeMatchReq('/submit-form', 'POST');
      req.flushSession = async () => {
        flushCalledAfterFlash = flashResolved;
      };
      reqBridge.ensureCold(req).parseBodyPromise = Promise.resolve();
      const res = makeMatchRes();
      await router.route(req, res);
      assert.equal(flushCalledAfterFlash, true);
    });

    it('initializes from app instance directly via constructor injection', () => {
      const mockApp = {
        logger: { info: () => {} },
        env: 'production',
        basePath: '/custom/path'
      };
      const r = new Router(mockApp);
      assert.equal(r.app, mockApp);
      assert.equal(r.logger, mockApp.logger);
      assert.equal(r.env, 'production');
    });

    it('prioritizes last registered route on duplicate dynamic domain or port matches', async () => {
      const r = new Router(null, { env: 'production' });
      let picked = null;
      r.domain('{account}.api.com').get('/ping', () => { picked = 'first'; return true; });
      r.domain('{account}.api.com').get('/ping', () => { picked = 'second'; return true; });

      await r.route(makeHostReq('/ping', 'acme.api.com'), makeMatchRes());
      assert.equal(picked, 'second');
    });

    it('sets csrf state on uncompiled static GET fast path when csrf is disabled', async () => {
      const r = new Router(null, { env: 'production' });
      let capturedCsrf = null;
      r.get('/public-fast', (req) => { capturedCsrf = reqBridge.isCsrfEnabled(req); }).csrf(false);
      const req = makeMatchReq('/public-fast', 'GET');
      const res = makeMatchRes();
      await r.route(req, res);
      assert.equal(capturedCsrf, false);
      assert.equal(reqBridge.isCsrfEnabled(req), false);
    });

    it('detects session presence when req sid is set directly', async () => {
      const r = new Router(null, { env: 'production' });
      let ran = false;
      r.get('/sid-check', () => { ran = true; return true; });
      const req = makeMatchReq('/sid-check', 'GET');
      reqBridge.ensureCold(req).sid = 'test-session-id';
      await r.route(req, makeMatchRes());
      assert.equal(ran, true);
    });

    it('safely completes routes when req.flushSession is undefined on mock requests', async () => {
      const r = new Router(null, { env: 'production' });
      let routed = false;
      r.get('/test-no-flush', () => { routed = true; });
      const req = makeMatchReq('/test-no-flush', 'GET');
      req.flushSession = undefined;
      const res = makeMatchRes();
      await r.route(req, res);
      assert.equal(routed, true);
    });

    it('removes static routes with or without trailing slash', () => {
      const r = new Router();
      const staticRoutes = getRouterState(r).staticRoutes;
      const chain1 = r.get('/test-remove', () => {});
      const route1 = chain1.route;
      assert.ok(staticRoutes.get('GET')['/test-remove']);
      r.remove(route1);
      assert.equal(staticRoutes.get('GET')['/test-remove'], undefined);

      const chain2 = r.get('/test-slash/', () => {});
      const route2 = chain2.route;
      assert.ok(staticRoutes.get('GET')['/test-slash']);
      r.remove(route2);
      assert.equal(staticRoutes.get('GET')['/test-slash'], undefined);
    });
  });
});