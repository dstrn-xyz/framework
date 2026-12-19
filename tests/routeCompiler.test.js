/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { Readable } from 'node:stream';

import App from '../core/App.js';
import Router, { Route } from '../core/http/Router.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import RouteCompiler from '../core/http/RouteCompiler.js';
import MiddlewareRunner from '../core/http/MiddlewareRunner.js';
import RouteAnalyzer from '../core/http/RouteAnalyzer.js';
import Config from '../core/support/Config.js';
import {
  MUTATING_METHODS, SUPPORTED_METHODS, CSRF_MESSAGE, SHIELD_BLOCKED_MESSAGE,
  verifyCsrfOrAbort, verifyShieldOrAbort,
  buildLogPayload, detectLocaleFromCookies, hydrateSessionProfile,
  RUNTIME_VERSION,
} from '../core/http/RouteRuntime.js';
import { redact } from '../core/support/Redact.js';
import { splitTopLevelParams, findTopLevelIndex } from '../core/support/Scanner.js';
import { appBridge, reqBridge, resBridge, routeBridge, routerBridge, getRouterState, clearActiveApp, consumeDeferredBinder } from './_internals.js';

const openApps = [];

async function closeTestApps() {
  while (openApps.length > 0) {
    const a = openApps.pop();
    try { await a.close(); } catch {}
  }
  clearActiveApp();
}

after(closeTestApps);

function makeRoute(fields = {}) {
  const r = new Route(fields);
  const views = fields.views || fields._views;
  if (Array.isArray(views)) {
    routeBridge.setViews(r, views);
  }
  return r;
}

async function makeShieldApp(enabled, extra = {}) {
  await closeTestApps();
  Config.register('app', { env: 'production', debug: false, shield: enabled });
  const { logger, ...appOptions } = extra;
  const app = new App({ enableWatcher: false, enableQueue: false, env: 'production', ...appOptions });
  if (logger) appBridge.setLogger(app, logger);
  openApps.push(app);
  return app;
}

function createMockReq(opts = {}) {
  const {
    headers = {},
    method = 'GET',
    url = opts.path || '/',
    rawBody,
    onBodyRead,
    path: reqPath,
    originalUrl,
    params,
    body,
    cookies,
    isAjax,
    isNative,
    session,
    verifyCsrfToken,
    flushSession,
    app = null,
    ...rest
  } = opts;

  let rawReq;
  if (rawBody !== undefined || onBodyRead) {
    const chunks = rawBody !== undefined ? [Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody))] : [];
    const stream = Readable.from(chunks);
    stream.method = method;
    stream.url = url;
    stream.headers = { ...headers };
    if (onBodyRead) {
      const origOn = stream.on.bind(stream);
      stream.on = (ev, fn) => {
        if (ev === 'data' || ev === 'end') onBodyRead();
        return origOn(ev, fn);
      };
    }
    rawReq = stream;
  } else {
    rawReq = {
      method,
      url,
      headers: { ...headers },
      on(ev, fn) {
        if (ev === 'end') fn();
        return this;
      }
    };
  }

  const req = new Request(rawReq, app);
  if (reqPath !== undefined) req.path = reqPath;
  if (originalUrl !== undefined) req.originalUrl = originalUrl;
  if (params !== undefined) req.params = params;
  if (body !== undefined) req.body = body;
  if (cookies !== undefined) reqBridge.setCookies(req, cookies);
  if (isAjax !== undefined) Object.defineProperty(req, 'isAjax', { value: Boolean(isAjax), configurable: true });
  if (isNative !== undefined) Object.defineProperty(req, 'isNative', { value: Boolean(isNative), configurable: true });
  if (session !== undefined) reqBridge.ensureCold(req).sessionHelper = session;
  if (verifyCsrfToken !== undefined) req.verifyCsrfToken = verifyCsrfToken;
  if (flushSession !== undefined) req.flushSession = flushSession;
  Object.assign(req, rest);
  return req;
}

function createMockRes(req = null) {
  const _state = {
    statusCode: 200,
    headers: {},
    body: null,
    aborted: false,
    sent: false
  };
  const rawRes = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    setHeader(k, v) { _state.headers[String(k).toLowerCase()] = v; },
    getHeader(k) { return _state.headers[String(k).toLowerCase()]; },
    writeHead(code, hdrs) {
      _state.statusCode = code;
      this.statusCode = code;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          _state.headers[String(k).toLowerCase()] = v;
        }
      }
    },
    end(chunk) {
      this.headersSent = true;
      this.writableEnded = true;
      _state.statusCode = this.statusCode || res.statusCode;
      _state.sent = true;
      if (chunk !== undefined && chunk !== null && chunk !== '') {
        const str = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
        try { _state.body = JSON.parse(str); } catch { _state.body = str; }
      }
    }
  };
  const res = new Response(rawRes, req?.app || null, req);
  const origAbort = res.abort.bind(res);
  res.abort = (code = 500, msg = null) => {
    _state.aborted = true;
    _state.statusCode = code;
    if (req?.isAjax) return origAbort(code, msg);
    res.statusCode = code;
    resBridge.ensureCold(res).abortScheduled = true;
    return res;
  };
  res._state = _state;
  res.state = _state;
  return res;
}

async function compileProfile(compiler, route, views = null) {
  const r = route instanceof Route ? route : makeRoute(route);
  if (Array.isArray(views)) {
    routeBridge.setViews(r, views);
  }
  const map = await compiler.compile([r]);
  const fn = map.values().next().value;
  const code = fn.toString();
  const isMutating = MUTATING_METHODS.has(r.method);
  const needsBody = code.includes('ensureBodyParsed');
  return {
    fn,
    code,
    isAsync: fn.isAsync,
    isHandlerAsync: fn.isAsync !== false,
    readError: !isMutating && needsBody,
    needsSession: code.includes('hydrateSessionProfile') || /["']?needsSession["']?\s*:\s*true/.test(code),
    needsLocale: code.includes('detectLocaleFromCookies') || code.includes('resolveRequestLocale'),
    needsPreviousUrl: /["']?needsPreviousUrl["']?\s*:\s*true/.test(code),
    needsFlash: /["']?needsFlash["']?\s*:\s*true/.test(code),
    needsBody
  };
}

const stubLogger = () => ({
  env: 'production',
  debug: () => {}, info: () => {},
  warn: (m) => { stubLogger.last = ('warn', m); }, error: (m) => { stubLogger.last = m; },
  route: () => {},
});

function tmpDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'dstrn-rt-'));
}

async function writeControllerFile(dir, name, src) {
  const file = path.join(dir, `${name}.js`);
  await fs.writeFile(file, src, 'utf8');
  return file;
}

async function compileRoute(handler, urlPath) {
  const workdir = await tmpDir();
  const compiler = new RouteCompiler({
    dcPath: workdir,
    rcPath: path.join(workdir, 'routes'),
    appKey: '0123456789abcdef0123456789abcdef',
    logger: stubLogger()
  });
  const route = new Route({ method: 'GET', path: urlPath, pathPattern: urlPath, handler, name: 'testRoute' });
  const compiled = await compiler.compile([route]);
  const fn = compiled.get(`GET:${urlPath}`);
  assert.ok(fn, 'route must compile');
  return fn;
}

describe('RouteRuntime constants', () => {
  it('MUTATING_METHODS includes PATCH', () => {
    assert.equal(MUTATING_METHODS.has('PATCH'), true);
    assert.equal(MUTATING_METHODS.has('POST'), true);
    assert.equal(MUTATING_METHODS.has('PUT'), true);
    assert.equal(MUTATING_METHODS.has('DELETE'), true);
  });

  it('SUPPORTED_METHODS includes standard methods', () => {
    assert.deepEqual([...SUPPORTED_METHODS].sort(), ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT']);
  });

  it('CSRF_MESSAGE is lowercase canonical', () => {
    assert.equal(CSRF_MESSAGE, 'session expired. please refresh the page.');
  });

  it('SHIELD_BLOCKED_MESSAGE is lowercase canonical', () => {
    assert.equal(SHIELD_BLOCKED_MESSAGE, 'request blocked by security check');
  });

  it('RUNTIME_VERSION is a positive integer', () => {
    assert.equal(typeof RUNTIME_VERSION, 'number');
    assert.ok(RUNTIME_VERSION >= 1);
  });
});

describe('redact / buildLogPayload', () => {
  it('redacts nested sensitive keys case-insensitively', () => {
    const input = { user: 'a', password: 'p', nested: { Token: 't', ok: 1 } };
    const out = redact(input);
    assert.equal(out.user, 'a');
    assert.equal(out.password, '[REDACTED]');
    assert.equal(out.nested.Token, '[REDACTED]');
    assert.equal(out.nested.ok, 1);
  });

  it('redacts camelCase sensitive keys', () => {
    const out = redact({
      accessToken: 'a', refreshToken: 'b', newPassword: 'c', apiKey: 'd',
      mySecretKey: 'e', creditCard: 'f', passwordHash: 'g', plain: 'h'
    });
    assert.equal(out.accessToken, '[REDACTED]');
    assert.equal(out.refreshToken, '[REDACTED]');
    assert.equal(out.newPassword, '[REDACTED]');
    assert.equal(out.apiKey, '[REDACTED]');
    assert.equal(out.mySecretKey, '[REDACTED]');
    assert.equal(out.creditCard, '[REDACTED]');
    assert.equal(out.passwordHash, '[REDACTED]');
    assert.equal(out.plain, 'h');
  });

  it('treats buffers as opaque', () => {
    assert.equal(redact(Buffer.from('x')), '[Buffer]');
  });

  it('handles arrays', () => {
    const out = redact([{ secret: 's' }, { ok: 1 }]);
    assert.equal(out[0].secret, '[REDACTED]');
    assert.equal(out[1].ok, 1);
  });

  it('preserves non object input', () => {
    assert.equal(redact(null), null);
    assert.equal(redact('s'), 's');
  });

  it('buildLogPayload returns null when body and query both absent', () => {
    const out = buildLogPayload({ body: undefined, query: undefined });
    assert.equal(out, null);
  });

  it('buildLogPayload includes whatever is truthy', () => {
    const out = buildLogPayload({ body: { password: 'p' }, query: undefined });
    assert.equal(out.body.password, '[REDACTED]');
    assert.equal(out.query, undefined);
  });

  it('handles cyclical objects without stack overflow', () => {
    const obj = { name: 'test', secret: 'abc' };
    obj.self = obj;
    const out = redact(obj);
    assert.equal(out.name, 'test');
    assert.equal(out.secret, '[REDACTED]');
    assert.equal(out.self, '[Circular]');
  });

  it('supports dag structures without false circular marking', () => {
    const sharedChild = { name: 'child', token: 'secret123' };
    const dag = {
      left: sharedChild,
      right: sharedChild,
      regular: 'value'
    };

    const result = redact(dag);
    assert.notEqual(result.left, '[Circular]');
    assert.notEqual(result.right, '[Circular]');
    assert.equal(result.left.token, '[REDACTED]');
    assert.equal(result.right.token, '[REDACTED]');
  });
});

describe('verifyCsrfOrAbort', () => {
  it('returns false when csrf token verifies', () => {
    const req = createMockReq({ verifyCsrfToken: () => true, headers: { 'x-csrf-token': 'tok' }, body: {} });
    const res = createMockRes();
    const blocked = verifyCsrfOrAbort(req, res, { logger: stubLogger() }, '/x');
    assert.equal(blocked, false);
  });

  it('aborts with canonical 419 + message for ajax', () => {
    const req = createMockReq({ verifyCsrfToken: () => false, isAjax: true, headers: {}, body: {} });
    const res = createMockRes();
    const blocked = verifyCsrfOrAbort(req, res, { logger: stubLogger() }, '/x');
    assert.equal(blocked, true);
    assert.equal(res._state.statusCode, 419);
    assert.equal(res._state.body.errors._global, CSRF_MESSAGE);
    assert.equal(res._state.body.success, false);
  });

  it('aborts with 419 status without json body for non ajax', () => {
    const req = createMockReq({ verifyCsrfToken: () => false, isAjax: false, headers: {}, body: {} });
    const res = createMockRes();
    const blocked = verifyCsrfOrAbort(req, res, { logger: stubLogger() }, '/x');
    assert.equal(blocked, true);
    assert.equal(res._state.statusCode, 419);
    assert.equal(res._state.body, null);
    assert.equal(res._state.aborted, true);
  });

  it('logs the csrf failure when logger present', () => {
    const logs = [];
    const logger = { warn: () => {}, error: (m) => logs.push(m), debug: () => {} };
    const req = createMockReq({ verifyCsrfToken: () => false, isAjax: true, headers: {}, body: {} });
    const res = createMockRes();
    verifyCsrfOrAbort(req, res, { logger }, '/test');
    assert.equal(logs.length, 1);
    assert.match(logs[0], /csrf verification failed for \/test/);
  });
});

describe('verifyShieldOrAbort', () => {
  afterEach(closeTestApps);

  it('returns false when shield disabled on app', async () => {
    const req = createMockReq({ headers: {}, body: {} });
    const res = createMockRes();
    const blocked = await verifyShieldOrAbort(req, res, await makeShieldApp(false), '/x', false);
    assert.equal(blocked, false);
  });

  it('returns false for native requests', async () => {
    const req = createMockReq({ isNative: true, headers: {}, body: {} });
    const res = createMockRes();
    const blocked = await verifyShieldOrAbort(req, res, await makeShieldApp(true), '/x', false);
    assert.equal(blocked, false);
  });

  it('flash payload always includes path and at for non ajax', async () => {
    const flashes = [];
    const req = createMockReq({
      isAjax: false,
      headers: {},
      body: {},
      session: {
        flash: async (k, v) => { flashes.push({ k, v }); },
      },
      cookies: { sid: 'abc' },
    });
    req.headers.cookie = 'sid=abc';
    const res = createMockRes(req);
    const blocked = await verifyShieldOrAbort(req, res, await makeShieldApp(true, { logger: stubLogger() }), '/boom', true);
    assert.equal(blocked, true);
    assert.equal(res._state.statusCode, 403);
    assert.equal(flashes.length, 1);
    assert.equal(flashes[0].k, '_shield');
    assert.equal(flashes[0].v.blocked, true);
    assert.equal(flashes[0].v.path, '/boom');
    assert.equal(typeof flashes[0].v.at, 'number');
  });

  it('flushes session on shield block for non ajax requests', async () => {
    let flushed = false;
    const req = createMockReq({
      isAjax: false,
      headers: {},
      body: {},
      session: {
        flash: async () => {},
      },
      cookies: { sid: 'abc' },
      flushSession: async () => { flushed = true; }
    });
    req.headers.cookie = 'sid=abc';
    const res = createMockRes(req);
    const blocked = await verifyShieldOrAbort(req, res, await makeShieldApp(true, { logger: stubLogger() }), '/blocked', true);
    assert.equal(blocked, true);
    assert.equal(flushed, true);
  });

  it('normalizes array x-shield-token header gracefully', async () => {
    const app = await makeShieldApp(true, { logger: stubLogger() });
    Config.register('app', { env: 'production', debug: false, shield: true, key: 'test-shield-key' });
    const req = createMockReq({
      isAjax: true,
      headers: { 'x-shield-token': ['invalid-token-1', 'invalid-token-2'] },
      body: {},
    });
    const res = createMockRes(req);
    const blocked = await verifyShieldOrAbort(req, res, app, '/array-token', false);
    assert.equal(blocked, true);
    assert.equal(res._state.statusCode, 403);
  });
});

describe('detectLocaleFromCookies', () => {
  it('returns LocaleManager.detect result', () => {
    const req = createMockReq();
    reqBridge.setHeaders(req, { 'accept-language': 'fr' });
    reqBridge.setCookies(req, {});
    const out = detectLocaleFromCookies(req);
    assert.equal(typeof out, 'string');
    assert.ok(out.length > 0);
  });

  it('parses accept language headers with quality values', () => {
    const req = createMockReq();
    reqBridge.setHeaders(req, { 'accept-language': 'fr;q=0.9, en-US;q=0.8, en;q=0.7' });
    reqBridge.setCookies(req, {});
    const out = detectLocaleFromCookies(req);
    assert.equal(out, 'fr');
  });
});

describe('hydrateSessionProfile', () => {
  afterEach(closeTestApps);

  it('returns no op when profile has no needsSession like flags', async () => {
    const app = await makeShieldApp(false);
    const result = await hydrateSessionProfile(
      createMockReq(),
      app,
      { needsSession: false, needsPreviousUrl: false, needsFlash: false },
      true
    );
    assert.deepEqual(result, { shouldWritePrevious: false, previousUrl: null });
  });

  it('hydrates user when needsSession and userId present', async () => {
    const sessionData = { userId: 42, locale: 'de' };
    const req = createMockReq({
      cookies: { sid: 'x' },
      session: {
        get: async () => sessionData,
        forget: async () => {},
      },
    });
    const app = await makeShieldApp(false);
    const resolver = appBridge.getAuthResolver(app);
    resolver.guards = null;
    resolver.resolveUser = async (id) => ({ id });
    await hydrateSessionProfile(req, app, { needsSession: true, needsPreviousUrl: false, needsFlash: false }, true);
    assert.equal(req.user.id, 42);
    assert.equal(req.locale, 'de');
  });

  it('hydrates user when userId is 0', async () => {
    const sessionData = { userId: 0 };
    const req = createMockReq({
      cookies: { sid: 'x' },
      session: {
        get: async () => sessionData,
        forget: async () => {},
      },
    });
    const app = await makeShieldApp(false);
    const resolver = appBridge.getAuthResolver(app);
    resolver.guards = null;
    resolver.resolveUser = async (id) => ({ id });
    await hydrateSessionProfile(req, app, { needsSession: true, needsPreviousUrl: false, needsFlash: false }, true);
    assert.ok(req.user);
    assert.equal(req.user.id, 0);
  });

  it('hydrates multi guard user when guard session key is 0', async () => {
    const sessionData = { auth_admin_user: 0 };
    const req = createMockReq({
      cookies: { sid: 'x' },
      session: {
        get: async () => sessionData,
        forget: async () => {},
      },
    });
    const app = await makeShieldApp(false);
    const resolver = appBridge.getAuthResolver(app);
    resolver.guards = { admin: { sessionKey: 'auth_admin_user' } };
    resolver.defaultGuard = 'admin';
    resolver.resolveUserForGuard = async (guard, id) => ({ id, guard });
    await hydrateSessionProfile(req, app, { needsSession: true, needsPreviousUrl: false, needsFlash: false }, true);
    assert.ok(req.user);
    assert.equal(req.user.id, 0);
    assert.equal(reqBridge.getCold(req).auth.admin.id, 0);
  });

  it('captures previousUrl only for GET non ajax when needsPreviousUrl', async () => {
    const sessionData = {};
    const req = createMockReq({
      method: 'GET',
      isAjax: false,
      url: '/posts',
      originalUrl: '/posts',
      cookies: { sid: 'x' },
      session: { get: async () => sessionData, forget: async () => {} },
    });
    const app = await makeShieldApp(false);
    appBridge.getAuthResolver(app).resolveUser = async () => null;
    const out = await hydrateSessionProfile(req, app, { needsPreviousUrl: true }, true);
    assert.equal(out.shouldWritePrevious, true);
    assert.equal(out.previousUrl, '/posts');
  });

  it('does not capture previousUrl for ajax requests even when needsPreviousUrl', async () => {
    const req = createMockReq({
      method: 'GET',
      isAjax: true,
      url: '/posts',
      originalUrl: '/posts',
      cookies: { sid: 'x' },
      session: { get: async () => ({}), forget: async () => {} },
    });
    const app = await makeShieldApp(false);
    const out = await hydrateSessionProfile(req, app, { needsPreviousUrl: true }, true);
    assert.equal(out.shouldWritePrevious, false);
  });

  it('no ops when hasSid is false', async () => {
    const req = createMockReq({ session: { get: async () => { throw new Error('should not call'); } } });
    const app = await makeShieldApp(false);
    const out = await hydrateSessionProfile(req, app, { needsSession: true }, false);
    assert.deepEqual(out, { shouldWritePrevious: false, previousUrl: null });
  });
});

describe('Router.add unsupported methods', () => {
  let router;
  beforeEach(() => { router = new Router(null, { env: 'production' }); });

  it('throws on arbitrary unsupported methods', () => {
    assert.throws(() => router.add('TRACE', '/x', () => {}), /unsupported method: TRACE/);
    assert.throws(() => router.add('CONNECT', '/x', () => {}), /unsupported method: CONNECT/);
  });

  it('accepts the supported methods', () => {
    assert.doesNotThrow(() => router.add('GET', '/a', () => {}));
    assert.doesNotThrow(() => router.add('POST', '/a', () => {}));
    assert.doesNotThrow(() => router.add('PUT', '/a', () => {}));
    assert.doesNotThrow(() => router.add('DELETE', '/a', () => {}));
    assert.doesNotThrow(() => router.add('PATCH', '/a', () => {}));
    assert.doesNotThrow(() => router.add('HEAD', '/a', () => {}));
  });

  it('method is case insensitive', () => {
    assert.doesNotThrow(() => router.add('post', '/a', () => {}));
    assert.equal(routerBridge.getRoutes(router)[0].method, 'POST');
  });

  it('staticRoutes Map does not accept unsupported methods', () => {
    assert.equal(getRouterState(router).staticRoutes.has('TRACE'), false);
    assert.ok(getRouterState(router).staticRoutes.has('GET'));
  });
});

describe('Router staticRoutes is a Map', () => {
  it('uses .get(method) not bracket access', () => {
    const router = new Router(null, { env: 'production' });
    router.get('/about', () => {});
    const staticRoutes = getRouterState(router).staticRoutes;
    assert.equal(typeof staticRoutes.get, 'function');
    assert.ok(staticRoutes.get('GET')['/about']);
    assert.equal(staticRoutes['GET'], undefined);
  });

  it('reset by clear() preserves the Map shape', () => {
    const router = new Router(null, { env: 'production' });
    router.get('/about', () => {});
    router.clear();
    const staticRoutes = getRouterState(router).staticRoutes;
    assert.ok(staticRoutes instanceof Map);
    assert.equal(staticRoutes.get('GET')['/about'], undefined);
    assert.equal(staticRoutes.has('TRACE'), false);
  });
});

describe('RouteCompiler csrf response matches Router csrf response', () => {
  let workdir;

  beforeEach(async () => {
    workdir = await tmpDir();
    await fs.mkdir(path.join(workdir, 'controllers'), { recursive: true });
    await fs.mkdir(path.join(workdir, 'routes'), { recursive: true });
  });

  afterEach(async () => {
    await closeTestApps();
    await fs.rm(workdir, { recursive: true, force: true });
  });

  it('compiled compiled route csrf 419 body is byte identical to Router _asyncRoute output', async () => {
    const anthropic = (req, res) => { res.status(200).json({ ok: true }); };
    const route = makeRoute({
      method: 'POST',
      pathPattern: '/upload',
      handler: [anthropic],
      csrf: true,
      shield: false,
      name: null,
      views: [],
    });

    const app = await makeShieldApp(false, {
      resolveAuthUser: async () => null,
      logger: { env: 'production', error: () => {}, warn: () => {}, debug: () => {} },
    });

    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: 'csrf-match-test',
      logger: stubLogger(),
    });
    const compiled = await compiler.compile([route]);
    const compiledFn = compiled.values().next().value;
    assert.ok(compiledFn);

    const req = createMockReq({
      method: 'POST',
      path: '/upload',
      url: '/upload',
      originalUrl: '/upload',
      isAjax: true,
      verifyCsrfToken: () => false,
      flushSession: async () => {},
    });
    const res = createMockRes(req);
    await compiledFn(req, res, app, { env: 'production' });

    const router = new Router(app);
    router.post('/upload', anthropic).csrf(true).shield(false);
    const req2 = createMockReq({
      method: 'POST',
      path: '/upload',
      url: '/upload',
      originalUrl: '/upload',
      isAjax: true,
      verifyCsrfToken: () => false,
      flushSession: async () => {},
    });
    const res2 = createMockRes(req2);
    await router.route(req2, res2);

    assert.deepEqual(res._state.body, res2._state.body);
    assert.equal(res._state.statusCode, 419);
    assert.equal(res2._state.statusCode, 419);
  });
});

describe('RouteCompiler shield flash payload matches Router output', () => {
  let workdir;

  beforeEach(async () => {
    workdir = await tmpDir();
    await fs.mkdir(path.join(workdir, 'routes'), { recursive: true });
  });

  afterEach(async () => {
    await closeTestApps();
    await fs.rm(workdir, { recursive: true, force: true });
  });

  it('both paths write the same shape (path + at included)', async () => {
    const flashes = [];
    const sessionMock = {
      flash: async (k, v) => { flashes.push(v); },
    };

    const handler = () => {};

    const route = makeRoute({
      method: 'POST',
      pathPattern: '/act',
      handler: [handler],
      csrf: false,
      shield: true,
      name: null,
      views: [],
    });

    const app = await makeShieldApp(true, {
      resolveAuthUser: async () => null,
      logger: { env: 'production', error: () => {}, warn: () => {}, debug: () => {} },
    });

    process.env.APP_KEY = 'shield-shape-test';

    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: 'shield-shape-test',
      logger: stubLogger(),
    });
    const compiled = await compiler.compile([route]);
    const compiledFn = compiled.values().next().value;

    const reqCompiled = createMockReq({
      method: 'POST',
      path: '/act',
      url: '/act',
      originalUrl: '/act',
      isAjax: false,
      headers: { cookie: 'sid=abc' },
      body: {},
      cookies: { sid: 'abc' },
      flushSession: async () => {},
      session: sessionMock,
      verifyCsrfToken: () => true,
    });
    await compiledFn(
      reqCompiled,
      createMockRes(reqCompiled),
      app,
      { env: 'production' }
    );

    assert.equal(flashes.length, 1);
    const compiledFlash = flashes[0];

    flashes.length = 0;

    const router = new Router(app);
    router.post('/act', handler).csrf(false).shield(true);

    const reqRouter = createMockReq({
      method: 'POST',
      path: '/act',
      url: '/act',
      originalUrl: '/act',
      isAjax: false,
      headers: { cookie: 'sid=abc' },
      body: {},
      cookies: { sid: 'abc' },
      flushSession: async () => {},
      session: { ...sessionMock, get: async () => ({}), forget: async () => {} },
      verifyCsrfToken: () => true,
    });
    await router.route(
      reqRouter,
      createMockRes(reqRouter)
    );

    assert.equal(flashes.length, 1);
    const routerFlash = flashes[0];

    assert.deepEqual(Object.keys(compiledFlash).sort(), Object.keys(routerFlash).sort());
    assert.equal(compiledFlash.path, '/act');
    assert.equal(routerFlash.path, '/act');
    assert.equal(compiledFlash.at > 0, true);
    assert.equal(routerFlash.at > 0, true);
    assert.equal(compiledFlash.blocked, true);
    assert.equal(routerFlash.blocked, true);
    assert.equal(typeof compiledFlash.score, 'number');
    assert.equal(typeof routerFlash.score, 'number');
  });
});

describe('RouteCompiler loadCached sync selection', () => {
  let workdir;

  beforeEach(async () => {
    workdir = await tmpDir();
    await fs.mkdir(path.join(workdir, 'routes'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(workdir, { recursive: true, force: true });
  });

  it('loadCached rebuilds a sync route as sync, not async', async () => {
    const syncHandler = (req, res) => { res.status(200).json({ ok: true, route: req.routeName }); };

    const route = makeRoute({
      method: 'GET',
      pathPattern: '/health',
      handler: [syncHandler],
      csrf: true,
      shield: true,
      name: 'health',
      views: [],
    });

    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: 'sync-cache-test',
      logger: stubLogger(),
    });

    const firstCompiled = await compiler.compile([route]);
    const firstFn = firstCompiled.values().next().value;
    assert.equal(firstFn.isAsync, false);

    const reloaded = await compiler.loadCached([route]);
    assert.equal(reloaded.size, 1);
    const reloadedFn = reloaded.values().next().value;
    assert.ok(reloadedFn, 'loadCached returned no function');
    assert.equal(reloadedFn.isAsync, false, 'loadCached rebuilt sync route as async');
  });

  it('cache payload stores isSync flag', async () => {
    const route = makeRoute({
      method: 'GET',
      pathPattern: '/h',
      handler: [(req, res) => {}],
      csrf: true,
      shield: true,
      name: null,
      views: [],
    });

    const workdir2 = await tmpDir();
    const compiler = new RouteCompiler({
      dcPath: workdir2,
      rcPath: path.join(workdir2, 'routes'),
      appKey: 'flag-test',
      logger: stubLogger(),
    });
    await compiler.compile([route]);
    const files = await fs.readdir(path.join(workdir2, 'routes'));
    const cacheFileName = files.find(f => f.startsWith('GET__h_') && f.endsWith('.rc'));
    assert.ok(cacheFileName, 'cache file was not created');
    const cacheFile = path.join(workdir2, 'routes', cacheFileName);
    const raw = await fs.readFile(cacheFile, 'utf8');
    const parsed = JSON.parse(raw);
    assert.equal(parsed.isSync, true);
    await fs.rm(workdir2, { recursive: true, force: true });
  });

  it('generates distinct cache filenames for similar paths', async () => {
    const workdir3 = await tmpDir();
    const compiler = new RouteCompiler({
      dcPath: workdir3,
      rcPath: path.join(workdir3, 'routes'),
      appKey: 'collision-test',
      logger: stubLogger(),
    });
    const routes = [
      makeRoute({ method: 'GET', pathPattern: '/user-profile', handler: [(req, res) => {}], csrf: true, shield: true, name: null, views: [] }),
      makeRoute({ method: 'GET', pathPattern: '/user_profile', handler: [(req, res) => {}], csrf: true, shield: true, name: null, views: [] }),
      makeRoute({ method: 'GET', pathPattern: '/user/profile', handler: [(req, res) => {}], csrf: true, shield: true, name: null, views: [] }),
    ];
    await compiler.compile(routes);
    const files = (await fs.readdir(path.join(workdir3, 'routes'))).filter(f => f.endsWith('.rc'));
    assert.equal(files.length, 3);
    await fs.rm(workdir3, { recursive: true, force: true });
  });
});

describe('readControllerSource / readError sentinel', () => {
  let workdir;

  beforeEach(async () => {
    workdir = await tmpDir();
    await fs.mkdir(path.join(workdir, 'controllers'), { recursive: true });
    await fs.mkdir(path.join(workdir, 'routes'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(workdir, { recursive: true, force: true });
  });

  it('readError is false for missing controller file (ENOENT)', async () => {
    const route = {
      method: 'GET',
      pathPattern: '/missing',
      handler: [(req, res) => { res.status(200).end(); }],
      csrf: true,
      shield: true,
      name: null,
      _views: [],
    };
    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: 'enoent-test',
      logger: stubLogger(),
    });
    const profile = await compileProfile(compiler, route);
    assert.equal(profile.isAsync, false);
  });

  it('readError is true and forces async path when source file is unreadable', async () => {
    await fs.mkdir(path.join(workdir, 'controllers', 'Page.js'), { recursive: true });

    const handlerRef = 'Page@show';
    const route = {
      method: 'GET',
      pathPattern: '/page',
      handler: [handlerRef],
      csrf: true,
      shield: true,
      name: null,
      _views: [],
    };

    const compiler = new RouteCompiler({
      basePath: workdir,
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: 'eacces-test',
      logger: stubLogger(),
    });

    const originalCwd = process.cwd();
    process.chdir(workdir);
    try {
      const profile = await compileProfile(compiler, route);
      assert.notEqual(profile.isAsync, false, 'readError must force non sync build');
    } finally {
      process.chdir(originalCwd);
    }
  });
});

describe('sync compiled route RequestContext parity', () => {
  let workdir;

  beforeEach(async () => {
    workdir = await tmpDir();
    await fs.mkdir(path.join(workdir, 'routes'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(workdir, { recursive: true, force: true });
  });

  it('RequestContext.get() inside a sync compiled handler returns the current req, not a stale one', async () => {
    const { default: RequestContext } = await import('../core/http/RequestContext.js');

    const responses = [];
    const helper = (req, res) => {
      const ctxReq = RequestContext.get();
      responses.push({ same: ctxReq === req });
    };

    const handler = (req, res) => { helper(req, res); };

    const route = makeRoute({
      method: 'GET',
      pathPattern: '/echo',
      handler: [handler],
      csrf: true,
      shield: true,
      name: 'echo',
      views: [],
    });

    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: 'ctx-parity-test',
      logger: stubLogger(),
    });
    const compiled = await compiler.compile([route]);
    const fn = compiled.values().next().value;
    assert.equal(fn.isAsync, false, 'expected sync compiled route; handler source must not trip the t(...) locale false positive');

    const runOnce = () => {
      const res = createMockRes();
      const req = createMockReq({
        method: 'GET',
        path: '/echo',
        url: '/echo',
        originalUrl: '/echo',
        headers: {},
        body: {},
        cookies: {},
        flushSession: async () => {},
      });
      const result = RequestContext.run(req, () => fn(req, res, { logger: stubLogger() }, {}));
      if (result instanceof Promise) throw new Error('sync compiled route returned a promise unexpectedly');
      return { req, res };
    };

    runOnce();
    runOnce();
    runOnce();

    assert.equal(responses.length, 3, 'handler should have been invoked once per run');
    assert.equal(responses[0].same, true, 'first request saw stale context');
    assert.equal(responses[1].same, true, 'second request saw stale context');
    assert.equal(responses[2].same, true, 'third request saw stale context');

    assert.equal(RequestContext.get(), undefined, 'request context must not leak after sync compiled dispatch returns');
  });
  it('does not classify string controller handler array as sync body', () => {
    const route = {
      method: 'GET',
      pathPattern: '/test',
      handler: ['HomeController@index'],
      csrf: false,
      shield: false,
      name: 'test',
      _views: [],
    };
    const profile = {
      readError: false,
      needsSession: false,
      needsPreviousUrl: false,
      needsFlash: false,
      needsBody: false,
      needsLocale: false,
      hasCsrf: false,
      hasShield: false,
      isHandlerAsync: false,
    };
    assert.equal(isSyncBody_forTest(route, profile), false);
  });
});

function isSyncBody_forTest(route, profile) {
  if (MUTATING_METHODS.has(route.method)) return false;
  if (profile.readError) return false;
  if (profile.needsSession || profile.needsPreviousUrl || profile.needsFlash) return false;
  if (profile.needsBody) return false;
  if (profile.needsLocale) return false;
  if (profile.hasCsrf || profile.hasShield) return false;
  if (Array.isArray(route.handler) && route.handler.length > 1) return false;
  const fn = Array.isArray(route.handler) ? route.handler[0] : route.handler;
  if (typeof fn === 'string') return false;
  if (profile.isHandlerAsync) return false;
  return true;
}

describe('RouteCompiler wildcard route parity with Router', () => {
  let workdir;

  beforeEach(async () => {
    workdir = await tmpDir();
    await fs.mkdir(path.join(workdir, 'routes'), { recursive: true });
  });

  afterEach(async () => {
    await closeTestApps();
    await fs.rm(workdir, { recursive: true, force: true });
  });

  it('compiles a trailing /* catch-all route and dispatches identically to Router', async () => {
    const handler = (req, res) => { res.status(200).json({ star: req.params['*'] }); };
    const route = makeRoute({
      method: 'GET',
      pathPattern: '/files/*',
      handler: [handler],
      csrf: true,
      shield: true,
      name: 'files.show',
      views: [],
      regex: /^\/files(?:\/(.*))?$/,
      paramNames: ['*'],
      specificity: 13,
      catchAllSuffix: true,
      isDynamic: true,
    });

    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: 'wildcard-parity-test',
      logger: stubLogger(),
    });

    const compiledMap = await compiler.compile([route]);
    const compiledFn = compiledMap.values().next().value;
    assert.ok(compiledFn, 'compiler must produce a function for a wildcard route');

    const app = await makeShieldApp(false, {
      resolveAuthUser: async () => null,
      logger: { env: 'production', error: () => {}, warn: () => {}, debug: () => {} },
    });

    const reqCompiled = createMockReq({
      method: 'GET',
      path: '/files/a/b/c',
      url: '/files/a/b/c',
      originalUrl: '/files/a/b/c',
      isAjax: true,
      params: { '*': 'a/b/c' },
      flushSession: async () => {},
    });
    const resCompiled = createMockRes(reqCompiled);
    await compiledFn(reqCompiled, resCompiled, app, { env: 'production' });

    const router = new Router(app, { logger: stubLogger(), env: 'production' });
    router.get('/files/*', handler).name('files.show');
    const reqRouter = createMockReq({
      method: 'GET',
      path: '/files/a/b/c',
      url: '/files/a/b/c',
      originalUrl: '/files/a/b/c',
      isAjax: true,
      flushSession: async () => {},
    });
    const resRouter = createMockRes(reqRouter);
    await router.route(reqRouter, resRouter);

    assert.deepEqual(resCompiled._state.body, { star: 'a/b/c' }, 'compiled handler must see req.params["*"]');
    assert.deepEqual(resRouter._state.body, { star: 'a/b/c' }, 'Router handler must see req.params["*"]');
    assert.deepEqual(resCompiled._state.body, resRouter._state.body, 'compiled and router dispatch must produce identical bodies for wildcard route');
  });

  it('compiles an inline * route with consistent param handling', async () => {
    const handler = (req, res) => { res.status(200).json({ ok: true }); };
    const route = makeRoute({
      method: 'GET',
      pathPattern: '/users/*/profile',
      handler: [handler],
      csrf: true,
      shield: true,
      name: null,
      views: [],
      regex: /^\/users\/([^/]+)\/profile$/,
      paramNames: [],
      specificity: 22,
      catchAllSuffix: false,
      isDynamic: true,
    });

    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: 'inline-wildcard-test',
      logger: stubLogger(),
    });

    const compiledMap = await compiler.compile([route]);
    const compiledFn = compiledMap.values().next().value;
    assert.ok(compiledFn, 'compiler must produce a function for an inline * route');

    const app = await makeShieldApp(false, {
      resolveAuthUser: async () => null,
      logger: { env: 'production', error: () => {}, warn: () => {}, debug: () => {} },
    });

    const req = createMockReq({
      method: 'GET',
      path: '/users/42/profile',
      url: '/users/42/profile',
      originalUrl: '/users/42/profile',
      isAjax: true,
      flushSession: async () => {},
    });
    const res = createMockRes(req);
    await compiledFn(req, res, app, { env: 'production' });

    assert.equal(res._state.statusCode, 200, 'inline * compiled handler must complete successfully');
    assert.deepEqual(res._state.body, { ok: true });
  });

  it('compiles route with log: true and emits route log in production', async () => {
    let loggedMethod = null;
    let loggedRoute = null;
    const logger = {
      env: 'production',
      route(method, r) {
        loggedMethod = method;
        loggedRoute = r;
      },
      error: () => {},
      warn: () => {},
      debug: () => {}
    };

    const handler = (req, res) => { res.status(200).json({ logged: true }); };
    const route = makeRoute({
      method: 'GET',
      pathPattern: '/logged-endpoint',
      handler: [handler],
      csrf: false,
      shield: false,
      name: 'logged.endpoint',
      log: true,
      views: [],
    });

    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: 'route-log-test',
      logger: stubLogger(),
    });

    const compiledMap = await compiler.compile([route]);
    const compiledFn = compiledMap.get('GET:/logged-endpoint');
    assert.ok(compiledFn, 'must produce a compiled function');

    const req = createMockReq({
      method: 'GET',
      path: '/logged-endpoint',
      url: '/logged-endpoint',
      originalUrl: '/logged-endpoint',
      flushSession: async () => {},
    });
    const res = createMockRes(req);

    await compiledFn(req, res, await makeShieldApp(false, { logger, sessionCookieName: 'sid' }), { env: 'production' });

    assert.equal(loggedMethod, 'GET');
    assert.equal(loggedRoute, '/logged-endpoint');
  });

  it('generates thenable aware sync handler wrappers when handler returns promise', async () => {
    const route = makeRoute({
      method: 'GET',
      path: '/async-sync',
      pathPattern: '/async-sync',
      handler: () => Promise.resolve('ok'),
      name: 'asyncSync'
    });
    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const compiled = await compiler.compile([route]);
    const fn = compiled.get('GET:/async-sync');
    assert.ok(fn);

    const req = createMockReq({ path: '/async-sync' });
    const res = createMockRes(req);
    resBridge.ensureCold(res).pendingAbortAjax = { ok: true };
    const result = fn(req, res);
    assert.ok(result && typeof result.then === 'function');
    assert.equal(resBridge.isSent(res), false);
    await result;
    assert.equal(resBridge.isSent(res), true);
  });

  it('does not trigger locale or previous url signals on substring method calls', async () => {
    const handler = (req, res) => {
      const a = req.params.get('id');
      const b = req.query.set('x', 1);
      const c = res.select('data');
      return res.status(200);
    };
    const route = {
      method: 'GET',
      path: '/common-methods',
      pathPattern: '/common-methods',
      handler: [handler],
      name: 'commonMethods'
    };
    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const profile = await compileProfile(compiler, route);
    assert.equal(profile.needsLocale, false);
    assert.equal(profile.needsPreviousUrl, false);
    assert.equal(profile.isAsync, false);
  });

  it('handles single function handler expecting next via middleware runner', async () => {
    let nextCalled = false;
    const handler = (req, res, next) => {
      nextCalled = true;
      if (typeof next === 'function') next();
    };
    const route = makeRoute({
      method: 'GET',
      path: '/next-handler',
      pathPattern: '/next-handler',
      handler: [handler],
      name: 'nextHandler'
    });
    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const compiled = await compiler.compile([route]);
    const fn = compiled.get('GET:/next-handler');
    assert.ok(fn);
    const req = createMockReq({ path: '/next-handler', flushSession: async () => {} });
    const res = createMockRes(req);
    await fn(req, res, null, null);
    assert.equal(nextCalled, true);
  });

  it('flushes session when handler throws uncaught error', async () => {
    let sessionFlushed = false;
    const handler = async (req, res) => {
      req.session.set('attempt', 1);
      throw new Error('handler failure');
    };
    const route = makeRoute({
      method: 'POST',
      path: '/failing-handler',
      pathPattern: '/failing-handler',
      handler: [handler],
      name: 'failingHandler',
      csrf: false,
      shield: false
    });
    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const compiled = await compiler.compile([route]);
    const fn = compiled.get('POST:/failing-handler');
    assert.ok(fn);
    const req = createMockReq({
      path: '/failing-handler',
      method: 'POST',
      flushSession: async () => { sessionFlushed = true; },
      session: { set: () => {} }
    });
    const res = createMockRes(req);
    await assert.rejects(
      async () => { await fn(req, res, null, null); },
      { message: 'handler failure' }
    );
    assert.equal(sessionFlushed, true);
  });

  it('logs flush failure from the compiled async handler when flush rejects', async () => {
    const logged = [];
    const logger = { error: (m) => { logged.push(m); }, warn: () => {}, info: () => {}, debug: () => {}, route: () => {} };
    const handler = async (req, res) => { throw new Error('async handler failure'); };
    const route = makeRoute({
      method: 'POST',
      path: '/compiled-async-flush-fail',
      pathPattern: '/compiled-async-flush-fail',
      handler: [handler],
      name: 'compiledAsyncFlushFail',
      csrf: false,
      shield: false
    });
    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const compiled = await compiler.compile([route]);
    const fn = compiled.get('POST:/compiled-async-flush-fail');
    assert.ok(fn);
    const req = createMockReq({
      path: '/compiled-async-flush-fail',
      method: 'POST',
      flushSession: async () => { throw new Error('session store unreachable'); }
    });
    const res = createMockRes(req);
    await assert.rejects(
      async () => { await fn(req, res, { logger }, null); },
      { message: 'async handler failure' }
    );
    assert.ok(logged.some((m) => m.includes('failed to flush session during error handling') && m.includes('session store unreachable')));
  });

  it('logs flush failure from the compiled sync handler when flush rejects', async () => {
    const logged = [];
    const logger = { error: (m) => { logged.push(m); }, warn: () => {}, info: () => {}, debug: () => {}, route: () => {} };
    const handler = (req, res) => { throw new Error('sync handler failure'); };
    const route = makeRoute({
      method: 'GET',
      path: '/compiled-sync-flush-fail',
      pathPattern: '/compiled-sync-flush-fail',
      handler: [handler],
      name: 'compiledSyncFlushFail',
      csrf: false,
      shield: false
    });
    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const compiled = await compiler.compile([route]);
    const fn = compiled.get('GET:/compiled-sync-flush-fail');
    assert.ok(fn);
    const req = createMockReq({
      path: '/compiled-sync-flush-fail',
      flushSession: () => Promise.reject(new Error('session store unreachable'))
    });
    reqBridge.ensureCold(req).sessionDirty = true;
    const res = createMockRes(req);
    await assert.rejects(
      async () => { await fn(req, res, { logger }, null); },
      { message: 'sync handler failure' }
    );
    assert.ok(logged.some((m) => m.includes('failed to flush session during error handling') && m.includes('session store unreachable')));
  });

  it('logs flush failure when a sync compiled handler returns a rejected promise', async () => {
    const logged = [];
    const logger = { error: (m) => { logged.push(m); }, warn: () => {}, info: () => {}, debug: () => {}, route: () => {} };
    const handler = (req, res) => Promise.reject(new Error('sync promise failure'));
    const route = makeRoute({
      method: 'GET',
      path: '/compiled-sync-promise-flush-fail',
      pathPattern: '/compiled-sync-promise-flush-fail',
      handler: [handler],
      name: 'compiledSyncPromiseFlushFail',
      csrf: false,
      shield: false
    });
    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const compiled = await compiler.compile([route]);
    const fn = compiled.get('GET:/compiled-sync-promise-flush-fail');
    assert.ok(fn);
    const req = createMockReq({
      path: '/compiled-sync-promise-flush-fail',
      flushSession: async () => { throw new Error('session store unreachable'); }
    });
    reqBridge.ensureCold(req).sessionDirty = true;
    const res = createMockRes(req);
    await assert.rejects(
      async () => { await fn(req, res, { logger }, null); },
      { message: 'sync promise failure' }
    );
    assert.ok(logged.some((m) => m.includes('failed to flush session during error handling') && m.includes('session store unreachable')));
  });

  it('limits cache filename length for long route patterns', async () => {
    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const longRoute = makeRoute({
      method: 'GET',
      pathPattern: '/api/v1/' + 'a'.repeat(300),
      handler: [(req, res) => res.send('ok')],
      csrf: false,
      shield: false
    });
    await compiler.compile([longRoute]);
    const rcFiles = (await fs.readdir(path.join(workdir, 'routes'))).filter(f => f.endsWith('.rc'));
    assert.equal(rcFiles.length, 1);
    assert.ok(rcFiles[0].length <= 100);
    assert.ok(rcFiles[0].endsWith('.rc'));
  });

  it('detects user. and user[ as session signals in route compiler profile', async () => {
    const route = {
      method: 'GET',
      pathPattern: '/profile',
      handler: async (req) => { return user.name; },
      middleware: []
    };
    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const profile = await compileProfile(compiler, route);
    assert.equal(profile.needsSession, true);

    const optionalRoute = {
      method: 'GET',
      pathPattern: '/optional-profile',
      handler: async () => user?.role || session?.get('role'),
      middleware: []
    };
    const optionalProfile = await compileProfile(compiler, optionalRoute);
    assert.equal(optionalProfile.needsSession, true);
  });

  it('resolves controller sources relative to custom basePath in route compiler profile', async () => {
    const customBase = path.join(workdir, 'custom-rc-app');
    const controllersDir = path.join(customBase, 'controllers');
    await fs.mkdir(controllersDir, { recursive: true });
    await fs.writeFile(
      path.join(controllersDir, 'ProfileController.js'),
      'export default class ProfileController { show() { return Session.get("user"); } }\n',
      'utf8'
    );
    const route = {
      method: 'GET',
      pathPattern: '/account',
      handler: ['ProfileController@show'],
      middleware: []
    };
    const compiler = new RouteCompiler({
      basePath: customBase,
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const profile = await compileProfile(compiler, route);
    assert.equal(profile.needsSession, true);
  });

  it('detects locale requirements across extended layouts and includes without penalizing plain views', async () => {
    const customBase = path.join(workdir, 'locale-layout-app');
    const viewsDir = path.join(customBase, 'views');
    const layoutsDir = path.join(viewsDir, 'layouts');
    const partialsDir = path.join(viewsDir, 'partials');
    await fs.mkdir(layoutsDir, { recursive: true });
    await fs.mkdir(partialsDir, { recursive: true });

    await fs.writeFile(
      path.join(layoutsDir, 'locale_master.d'),
      '<html><head><title>@t("app.title")</title></head><body>@yield("content")</body></html>',
      'utf8'
    );
    await fs.writeFile(
      path.join(layoutsDir, 'plain_master.d'),
      '<html><head><title>Plain</title></head><body>@yield("content")</body></html>',
      'utf8'
    );
    await fs.writeFile(
      path.join(partialsDir, 'nav_locale.d'),
      '<nav>@t("nav.home")</nav>',
      'utf8'
    );
    await fs.writeFile(
      path.join(viewsDir, 'with_locale_layout.d'),
      '@extends("layouts.locale_master")\n@section("content")<p>hi</p>@endsection',
      'utf8'
    );
    await fs.writeFile(
      path.join(viewsDir, 'with_locale_include.d'),
      '@extends("layouts.plain_master")\n@section("content")@include("partials.nav_locale")@endsection',
      'utf8'
    );
    await fs.writeFile(
      path.join(viewsDir, 'without_locale.d'),
      '@extends("layouts.plain_master")\n@section("content")<p>static</p>@endsection',
      'utf8'
    );

    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: viewsDir,
      dcPath: path.join(customBase, 'dc'),
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });

    const layoutProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/l',
      handler: [(req, res) => res.render('with_locale_layout')]
    }, []);
    assert.equal(layoutProfile.needsLocale, true);
    assert.notEqual(layoutProfile.isAsync, false);

    const includeProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/i',
      handler: [(req, res) => res.render('with_locale_include')]
    }, []);
    assert.equal(includeProfile.needsLocale, true);

    const plainProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/p',
      handler: [(req, res) => res.render('without_locale')]
    }, []);
    assert.equal(plainProfile.needsLocale, false);
  });

  it('propagates route csrf false flag onto request in compiled handlers', async () => {
    const handler = (req, res) => res.send('ok');
    const routeOff = makeRoute({
      method: 'GET',
      path: '/csrf-off',
      pathPattern: '/csrf-off',
      handler: [handler],
      csrf: false
    });
    const routeOn = makeRoute({
      method: 'GET',
      path: '/csrf-on',
      pathPattern: '/csrf-on',
      handler: [handler],
      csrf: true
    });
    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const compiled = await compiler.compile([routeOff, routeOn]);

    const fnOff = compiled.get('GET:/csrf-off');
    const reqOff = createMockReq({ path: '/csrf-off' });
    const resOff = createMockRes(reqOff);
    await fnOff(reqOff, resOff, null, null);
    assert.equal(reqBridge.isCsrfEnabled(reqOff), false);

    const fnOn = compiled.get('GET:/csrf-on');
    const reqOn = createMockReq({ path: '/csrf-on' });
    const resOn = createMockRes(reqOn);
    await fnOn(reqOn, resOn, null, null);
    assert.equal(reqBridge.isCsrfEnabled(reqOn), true);
  });

  it('detects locale variable, req.locale, and localizeDate without triggering on plain html copy', async () => {
    const customBase = path.join(workdir, 'locale-expr-app');
    const viewsDir = path.join(customBase, 'views');
    const dcDir = path.join(customBase, 'dc');
    await fs.mkdir(viewsDir, { recursive: true });
    await fs.mkdir(dcDir, { recursive: true });

    await fs.writeFile(path.join(viewsDir, 'expr_locale.d'), '<html lang="{{ locale }}"></html>', 'utf8');
    await fs.writeFile(path.join(viewsDir, 'req_locale.d'), '<html lang="{{ req.locale }}"></html>', 'utf8');
    await fs.writeFile(path.join(viewsDir, 'html_word_only.d'), '<p>Choose locale in settings</p>', 'utf8');
    await fs.writeFile(
      path.join(dcDir, 'compiled_locale.dc'),
      'let __out = ""; __out += `<html lang="${escapeHtml(locale)}"></html>`; return __out;\n/* ASYNC: 0 */\n/* USED_VARS: ["locale"] */',
      'utf8'
    );

    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: viewsDir,
      dcPath: dcDir,
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });

    const exprProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/el', handler: [(req, res) => res.render('expr_locale')] }, []);
    assert.equal(exprProfile.needsLocale, true);

    const reqProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/rl', handler: [(req, res) => res.render('req_locale')] }, []);
    assert.equal(reqProfile.needsLocale, true);

    const compiledProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/cl', handler: [(req, res) => res.render('compiled_locale')] }, []);
    assert.equal(compiledProfile.needsLocale, true);

    const proseProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/pl', handler: [(req, res) => res.render('html_word_only')] }, []);
    assert.equal(proseProfile.needsLocale, false);

    const dateProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/dt', handler: [(req, res) => res.send(localizeDate(new Date()))] }, []);
    assert.equal(dateProfile.needsLocale, true);
  });

  it('flags dynamic and mixed render calls for locale detection unless explicit views are declared', async () => {
    const customBase = path.join(workdir, 'dyn-render-app');
    const viewsDir = path.join(customBase, 'views');
    await fs.mkdir(viewsDir, { recursive: true });
    await fs.writeFile(path.join(viewsDir, 'plain.d'), '<p>static</p>', 'utf8');

    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: viewsDir,
      dcPath: path.join(customBase, 'dc'),
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });

    const dynProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/dyn',
      handler: [(req, res) => res.render(req.query.v || 'plain')]
    }, []);
    assert.equal(dynProfile.needsLocale, true);
    assert.equal(dynProfile.needsSession, true);
    assert.notEqual(dynProfile.isAsync, false);

    const mixedProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/mix',
      handler: [(req, res) => (req.query.plain ? res.render('plain') : res.render(req.query.v))]
    }, []);
    assert.equal(mixedProfile.needsLocale, true);
    assert.equal(mixedProfile.needsSession, true);
    assert.notEqual(mixedProfile.isAsync, false);

    const explicitProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/exp',
      handler: [(req, res) => res.render(req.query.v || 'plain')]
    }, ['plain']);
    assert.equal(explicitProfile.needsLocale, false);
    assert.equal(explicitProfile.needsSession, false);
  });

  it('warns on missing views and missing partials while propagating circular and unreadable template errors', async () => {
    const customBase = path.join(workdir, 'view-io-err-app');
    const viewsDir = path.join(customBase, 'views');
    await fs.mkdir(path.join(viewsDir, 'bad.d'), { recursive: true });
    await fs.mkdir(path.join(viewsDir, 'bad_inc.d'), { recursive: true });
    await fs.writeFile(path.join(viewsDir, 'parent_bad_inc.d'), '@include("bad_inc")', 'utf8');
    await fs.writeFile(path.join(viewsDir, 'missing_inc.d'), '@include("partials.does_not_exist")<p>ok</p>', 'utf8');
    await fs.writeFile(path.join(viewsDir, 'circ_a.d'), '@extends("circ_b")', 'utf8');
    await fs.writeFile(path.join(viewsDir, 'circ_b.d'), '@extends("circ_a")', 'utf8');
    await fs.writeFile(path.join(viewsDir, 'syntax_bad.d'), '@if (ok)<p>unclosed</p>', 'utf8');

    const warnings = [];
    const logger = { ...stubLogger(), warn: (m) => warnings.push(m) };
    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: viewsDir,
      dcPath: path.join(customBase, 'dc'),
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger
    });

    await assert.rejects(
      () => compileProfile(compiler, { method: 'GET', pathPattern: '/b1', handler: [(req, res) => res.render('bad')] }, [])
    );
    await assert.rejects(
      () => compileProfile(compiler, { method: 'GET', pathPattern: '/b2', handler: [(req, res) => res.render('parent_bad_inc')] }, [])
    );
    await assert.rejects(
      () => compileProfile(compiler, { method: 'GET', pathPattern: '/c1', handler: [(req, res) => res.render('circ_a')] }, []),
      err => err.name === 'DiagnosticError' && err.message.includes('circular @extends')
    );
    await assert.rejects(
      () => compileProfile(compiler, { method: 'GET', pathPattern: '/s1', handler: [(req, res) => res.render('syntax_bad')] }, []),
      err => err.name === 'DiagnosticError' && err.message.includes('unclosed @if')
    );

    const missingViewProfile = await compileProfile(compiler,
      { method: 'GET', pathPattern: '/m1', handler: [(req, res) => res.render('does_not_exist')] },
      []
    );
    assert.equal(missingViewProfile.needsSession, true);
    assert.equal(missingViewProfile.needsLocale, true);
    assert.notEqual(missingViewProfile.isAsync, false);
    assert.ok(warnings.some(w => w.includes('does_not_exist') && w.includes('not found')));

    const missingIncProfile = await compileProfile(compiler,
      { method: 'GET', pathPattern: '/m2', handler: [(req, res) => res.render('missing_inc')] },
      []
    );
    assert.equal(missingIncProfile.needsSession, false);
    assert.equal(missingIncProfile.needsLocale, false);
    assert.ok(warnings.some(w => w.includes('partials.does_not_exist') && w.includes('skipping')));
  });

  it('resolves imported async helpers, default exports, and expanded async syntax while keeping sync helpers sync', async () => {
    const customBase = path.join(workdir, 'call-graph-app');
    const routesDir = path.join(customBase, 'routes');
    const servicesDir = path.join(customBase, 'services');
    const viewsDir = path.join(customBase, 'views');
    await fs.mkdir(routesDir, { recursive: true });
    await fs.mkdir(servicesDir, { recursive: true });
    await fs.mkdir(viewsDir, { recursive: true });
    await fs.writeFile(path.join(viewsDir, 'ctx.d'), '<p>{{ routeIs("sync.helper") }}</p>', 'utf8');

    await fs.writeFile(path.join(servicesDir, 'ReportService.js'), `
      export async function loadReport(req, res) {
        await Promise.resolve();
        return res.render('ctx');
      }
      export function syncHelper(x) {
        return { ok: true, val: x };
      }
      export default {
        async runDefaultAsync() {
          return 42;
        },
        runDefaultSync(x) {
          return x + 1;
        }
      };
    `, 'utf8');

    const viaReport = (req, res) => loadReport(req, res);
    const viaDefaultAsync = (req, res) => ReportObj.runDefaultAsync();
    const viaDefaultSync = (req, res) => res.json({ n: ReportObj.runDefaultSync(1) });
    const viaSyncHelper = (req, res) => res.json(syncHelper(req.params.id));
    const viaNoSpaceAsync = async(req,res) => res.send('ok');
    const viaCatch = (req, res) => getSomething().catch(() => {});

    await fs.writeFile(path.join(routesDir, 'web.js'), `
      import ReportObj, { loadReport, syncHelper } from '../services/ReportService.js';
      const r1 = (req, res) => loadReport(req, res);
      const r2 = (req, res) => ReportObj.runDefaultAsync();
      const r3 = (req, res) => res.json({ n: ReportObj.runDefaultSync(1) });
      const r4 = (req, res) => res.json(syncHelper(req.params.id));
      const r5 = (req, res) => unknownCall(req, res);
    `, 'utf8');

    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: viewsDir,
      dcPath: path.join(customBase, 'dc'),
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });

    const compiled = await compiler.compile([
      makeRoute({ method: 'GET', pathPattern: '/r1', handler: [viaReport] }),
      makeRoute({ method: 'GET', pathPattern: '/r2', handler: [viaDefaultAsync] }),
      makeRoute({ method: 'GET', pathPattern: '/r3', handler: [viaDefaultSync] }),
      makeRoute({ method: 'GET', pathPattern: '/r4', handler: [viaSyncHelper] }),
      makeRoute({ method: 'GET', pathPattern: '/r5', handler: [(req, res) => unknownCall(req, res)] }),
      makeRoute({ method: 'GET', pathPattern: '/r6', handler: [viaNoSpaceAsync] }),
      makeRoute({ method: 'GET', pathPattern: '/r7', handler: [viaCatch] })
    ]);

    assert.notEqual(compiled.get('GET:/r1').isAsync, false);
    assert.notEqual(compiled.get('GET:/r2').isAsync, false);
    assert.equal(compiled.get('GET:/r3').isAsync, false);
    assert.equal(compiled.get('GET:/r4').isAsync, false);
    assert.notEqual(compiled.get('GET:/r5').isAsync, false);
    assert.notEqual(compiled.get('GET:/r6').isAsync, false);
    assert.notEqual(compiled.get('GET:/r7').isAsync, false);
  });

  it('reads precomputed VIEW_META in .dc and exports finalizeSyncRoute on RouteRuntime', async () => {
    const { default: ViewCompiler } = await import('../core/views/ViewCompiler.js');
    const { finalizeSyncRoute } = await import('../core/http/RouteRuntime.js');
    assert.equal(typeof finalizeSyncRoute, 'function');

    const customBase = path.join(workdir, 'view-meta-app');
    const viewsDir = path.join(customBase, 'views');
    const dcDir = path.join(customBase, 'dc');
    await fs.mkdir(viewsDir, { recursive: true });
    await fs.mkdir(dcDir, { recursive: true });
    await fs.writeFile(path.join(viewsDir, 'meta_test.d'), '<p>{{ req.locale }}</p>', 'utf8');

    Config.register('app', { env: 'production', debug: false, shield: false, key: 'test-app-key-minimum-32-chars!!' });
    const vc = new ViewCompiler(viewsDir, { outputDir: dcDir, env: 'production' });
    await vc.compileAll();
    const dcBody = await fs.readFile(path.join(dcDir, 'meta_test.dc'), 'utf8');
    assert.ok(dcBody.includes('/* VIEW_META:'));

    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: viewsDir,
      dcPath: dcDir,
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const profile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/vm',
      handler: [(req, res) => res.render('meta_test')]
    }, []);
    assert.equal(profile.needsLocale, true);
    assert.notEqual(profile.isAsync, false);
  });

  it('ignores render calls inside string or template snippets while detecting real dynamic renders', async () => {
    const { extractRenderInfo } = await import('../core/http/RouteAnalyzer.js');
    const { scanJs } = await import('../core/support/Scanner.js');

    const snippetSrc = `
      const docs = \`Socket.on('x', async () => render('partials.counter', { count }));\`;
      const str = "render('partials.other')";
      return render(viewName);
    `;
    const sc = scanJs(snippetSrc, false);
    const ss = scanJs(sc, true);
    const info = extractRenderInfo(sc, ss);
    assert.deepEqual(info.detectedViewNames, []);
    assert.equal(info.hasDynamicRender, true);

    const customBase = path.join(workdir, 'snippet-ctrl-app');
    const controllersDir = path.join(customBase, 'controllers');
    const viewsDir = path.join(customBase, 'views');
    await fs.mkdir(controllersDir, { recursive: true });
    await fs.mkdir(viewsDir, { recursive: true });
    await fs.writeFile(path.join(viewsDir, 'home.d'), '<p>home</p>', 'utf8');
    await fs.writeFile(
      path.join(controllersDir, 'DocHomeController.js'),
      `const EXAMPLES = { code: \`return render('partials.counter', { count });\` };\nexport default class DocHomeController { index() { return render('home', { examples: EXAMPLES }); } }\n`,
      'utf8'
    );

    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: viewsDir,
      dcPath: path.join(customBase, 'dc'),
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const compiled = await compiler.compile([
      makeRoute({ method: 'GET', pathPattern: '/', handler: ['DocHomeController@index'] })
    ]);
    assert.equal(compiled.size, 1);
  });

  it('detects static render view names with backticks when not interpolated', async () => {
    const { extractRenderInfo } = await import('../core/http/RouteAnalyzer.js');
    const { scanJs } = await import('../core/support/Scanner.js');
    const src = 'return render(`dashboard`);';
    const sc = scanJs(src, false);
    const ss = scanJs(sc, true);
    const info = extractRenderInfo(sc, ss);
    assert.deepEqual(info.detectedViewNames, ['dashboard']);
    assert.equal(info.hasDynamicRender, false);
  });

  it('tracks this method calls, side effect import neighbors, shorthand req params, and response flash helpers', async () => {
    const customBase = path.join(workdir, 'call-graph-edge-app');
    const routesDir = path.join(customBase, 'routes');
    const servicesDir = path.join(customBase, 'services');
    const viewsDir = path.join(customBase, 'views');
    await fs.mkdir(routesDir, { recursive: true });
    await fs.mkdir(servicesDir, { recursive: true });
    await fs.mkdir(viewsDir, { recursive: true });
    await fs.writeFile(path.join(viewsDir, 'flash_opt.d'), '<p>{{ flash?.notice }}</p>', 'utf8');
    await fs.writeFile(path.join(servicesDir, 'init.js'), 'export const READY = true;\n', 'utf8');
    await fs.writeFile(
      path.join(servicesDir, 'WorkflowService.js'),
      `
        export default class WorkflowService {
          static format() { const s = '}'; return s; }
          static runSync() { return this.syncStep(); }
          static syncStep() { return 1; }
          static runAsync() { return this.asyncStep(); }
          static async asyncStep() { await Promise.resolve(); return 2; }
        }
      `,
      'utf8'
    );
    await fs.writeFile(
      path.join(routesDir, 'web.js'),
      `
        import '../services/init.js';
        import WorkflowService from '../services/WorkflowService.js';
        const rSync = (req, res) => res.json({ n: WorkflowService.runSync() });
        const rAsync = (req, res) => res.json({ n: WorkflowService.runAsync() });
      `,
      'utf8'
    );

    class ShorthandCtrl {
      parseCustom(customReq, customRes) {
        return customReq.json();
      }
    }

    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: viewsDir,
      dcPath: path.join(customBase, 'dc'),
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });

    const compiled = await compiler.compile([
      makeRoute({ method: 'GET', pathPattern: '/svc-sync', handler: [(req, res) => res.json({ n: WorkflowService.runSync() })] }),
      makeRoute({ method: 'GET', pathPattern: '/svc-async', handler: [(req, res) => res.json({ n: WorkflowService.runAsync() })] }),
      makeRoute({ method: 'GET', pathPattern: '/shorthand', handler: [ShorthandCtrl.prototype.parseCustom] })
    ]);
    assert.equal(compiled.get('GET:/svc-sync').isAsync, false);
    assert.notEqual(compiled.get('GET:/svc-async').isAsync, false);
    assert.notEqual(compiled.get('GET:/shorthand').isAsync, false);

    const withProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/redir',
      handler: [(req, res) => res.redirect('/next').with('ok', 'yes')]
    }, []);
    assert.equal(withProfile.needsFlash, true);
    assert.equal(withProfile.needsSession, true);

    const modelProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/posts',
      handler: [(req, res) => Post.with('author').get()]
    }, []);
    assert.equal(modelProfile.needsFlash, false);

    const optViewProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/opt-flash',
      handler: [(req, res) => res.render('flash_opt')]
    }, []);
    assert.equal(optViewProfile.needsFlash, true);
    assert.equal(optViewProfile.needsSession, true);
  });

  it('settles sync compiled route with dirty session without triggering 404 when response is pending', async () => {
    const { default: RequestPipeline } = await import('../core/http/RequestPipeline.js');
    const customBase = path.join(workdir, 'dirty-sync-settle-app');
    await fs.mkdir(path.join(customBase, 'views'), { recursive: true });

    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: path.join(customBase, 'views'),
      dcPath: path.join(customBase, 'dc'),
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const compiled = await compiler.compile([
      makeRoute({
        method: 'GET',
        pathPattern: '/dirty-sync',
        handler: [(req, res) => { reqBridge.ensureCold(req).sessionDirty = true; res.status(204); }]
      })
    ]);
    const fn = compiled.get('GET:/dirty-sync');
    assert.equal(fn.isAsync, false);

    let renderedError = 0;
    let handledError = null;
    const routeObj = makeRoute({ method: 'GET', pathPattern: '/dirty-sync' });
    routeBridge.setCompiled(routeObj, fn);
    const mockApp = await makeShieldApp(false);
    try {
      getRouterState(mockApp.router).staticRoutes.get('GET')['/dirty-sync'] = routeObj;
      appBridge.setErrorHandler(mockApp, { renderError(code) { renderedError = code; }, handle(err) { handledError = err; } });
      const pipeline = new RequestPipeline(mockApp, { coreDir: path.join(process.cwd(), 'core') });
      const rawReq = { method: 'GET', url: '/dirty-sync', headers: {} };
      const rawRes = {
        statusCode: 204,
        writableEnded: false,
        headersSent: false,
        setHeader() {},
        writeHead() {},
        end() { this.writableEnded = true; this.headersSent = true; }
      };

      const out = await pipeline.handleNodeReq(rawReq, rawRes);
      assert.equal(out, true);
      assert.equal(renderedError, 0);
      assert.equal(handledError, null);
    } finally {
      await closeTestApps();
    }
  });

  it('serves clean 302 on hits 1 and 2 for a sync compiled redirect route without invoking the error handler', async () => {
    const { default: RequestPipeline } = await import('../core/http/RequestPipeline.js');
    const customBase = path.join(workdir, 'sync-redirect-app');
    await fs.mkdir(path.join(customBase, 'views'), { recursive: true });

    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: path.join(customBase, 'views'),
      dcPath: path.join(customBase, 'dc'),
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const compiled = await compiler.compile([
      makeRoute({
        method: 'GET',
        pathPattern: '/go-redirect',
        handler: [(req, res) => { res.redirect('/target'); }]
      })
    ]);
    const fn = compiled.get('GET:/go-redirect');
    assert.equal(fn.isAsync, false);

    const routeObj = makeRoute({ method: 'GET', pathPattern: '/go-redirect' });
    routeBridge.setCompiled(routeObj, fn);
    const mockApp = await makeShieldApp(false);
    try {
      getRouterState(mockApp.router).staticRoutes.get('GET')['/go-redirect'] = routeObj;
      let handledError = null;
      let renderedError = 0;
      appBridge.setErrorHandler(mockApp, { renderError(code) { renderedError = code; }, handle(err) { handledError = err; } });
      const pipeline = new RequestPipeline(mockApp, { coreDir: path.join(process.cwd(), 'core') });
      const makeRawRes = () => ({
        statusCode: 200,
        headers: {},
        body: null,
        writableEnded: false,
        headersSent: false,
        setHeader(k, v) { this.headers[k] = v; },
        getHeader(k) { return this.headers[k]; },
        writeHead(code, hdrs) { this.statusCode = code; Object.assign(this.headers, hdrs || {}); },
        end(chunk) { this.body = chunk ?? null; this.writableEnded = true; this.headersSent = true; }
      });

      const res1 = makeRawRes();
      await pipeline.handleNodeReq({ method: 'GET', url: '/go-redirect', headers: {} }, res1);
      assert.equal(handledError, null);
      assert.equal(renderedError, 0);
      assert.equal(res1.statusCode, 302);
      assert.equal(res1.headers.Location, '/target');
      assert.equal(res1.writableEnded, true);
      assert.equal(fn.isAsync, true);

      const res2 = makeRawRes();
      await pipeline.handleNodeReq({ method: 'GET', url: '/go-redirect', headers: {} }, res2);
      assert.equal(handledError, null);
      assert.equal(renderedError, 0);
      assert.equal(res2.statusCode, 302);
      assert.equal(res2.headers.Location, '/target');
      assert.equal(res2.writableEnded, true);
    } finally {
      await closeTestApps();
    }
  });

  it('renders clean 200 on first hit for a sync compiled cold view route without invoking the error handler', async () => {
    const { default: RequestPipeline } = await import('../core/http/RequestPipeline.js');
    const customBase = path.join(workdir, 'sync-coldview-app');
    const viewsDir = path.join(customBase, 'views');
    await fs.mkdir(viewsDir, { recursive: true });
    await fs.writeFile(path.join(viewsDir, 'coldview7.d'), '<p>cold body</p>', 'utf8');

    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: viewsDir,
      dcPath: path.join(customBase, 'dc'),
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const compiled = await compiler.compile([
      makeRoute({
        method: 'GET',
        pathPattern: '/cold-view',
        handler: [(req, res) => { res.render('coldview7'); }]
      })
    ]);
    const fn = compiled.get('GET:/cold-view');
    assert.equal(fn.isAsync, false);

    const routeObj = makeRoute({ method: 'GET', pathPattern: '/cold-view' });
    routeBridge.setCompiled(routeObj, fn);
    const mockApp = await makeShieldApp(false, { viewsPath: viewsDir });
    try {
      getRouterState(mockApp.router).staticRoutes.get('GET')['/cold-view'] = routeObj;
      let handledError = null;
      let renderedError = 0;
      appBridge.setErrorHandler(mockApp, { renderError(code) { renderedError = code; }, handle(err) { handledError = err; } });
      const pipeline = new RequestPipeline(mockApp, { coreDir: path.join(process.cwd(), 'core') });
      const rawRes = {
        statusCode: 200,
        headers: {},
        body: '',
        writableEnded: false,
        headersSent: false,
        setHeader(k, v) { this.headers[k] = v; },
        getHeader(k) { return this.headers[k]; },
        writeHead(code, hdrs) { this.statusCode = code; Object.assign(this.headers, hdrs || {}); },
        write(chunk) { this.body += chunk == null ? '' : String(chunk); return true; },
        end(chunk) { if (chunk != null) this.body += String(chunk); this.writableEnded = true; this.headersSent = true; }
      };

      await pipeline.handleNodeReq({ method: 'GET', url: '/cold-view', headers: {} }, rawRes);
      assert.equal(handledError, null);
      assert.equal(renderedError, 0);
      assert.equal(rawRes.statusCode, 200);
      assert.ok(rawRes.body.includes('cold body'), rawRes.body);
      assert.equal(fn.isAsync, false);
    } finally {
      await closeTestApps();
    }
  });

  it('throws diagnostic error through the pipeline when a real compiled sync handler returns a promise', async () => {
    const { default: RequestPipeline } = await import('../core/http/RequestPipeline.js');
    const customBase = path.join(workdir, 'sync-promise-live-app');
    await fs.mkdir(path.join(customBase, 'views'), { recursive: true });

    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: path.join(customBase, 'views'),
      dcPath: path.join(customBase, 'dc'),
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const liveRoute = makeRoute({
      method: 'GET',
      pathPattern: '/sync-promise-live',
      handler: [(req, res) => Promise.resolve('ok')]
    });
    routeBridge.setProfileOverride(liveRoute, { isHandlerAsync: false });
    const compiled = await compiler.compile([liveRoute]);
    const fn = compiled.get('GET:/sync-promise-live');
    assert.equal(fn.isAsync, false);

    const routeObj = makeRoute({ method: 'GET', pathPattern: '/sync-promise-live' });
    routeBridge.setCompiled(routeObj, fn);
    const mockApp = await makeShieldApp(false);
    try {
      getRouterState(mockApp.router).staticRoutes.get('GET')['/sync-promise-live'] = routeObj;
      let handledError = null;
      appBridge.setErrorHandler(mockApp, { renderError() { }, handle(err) { handledError = err; } });
      const pipeline = new RequestPipeline(mockApp, { coreDir: path.join(process.cwd(), 'core') });
      const rawRes = {
        statusCode: 200,
        writableEnded: false,
        headersSent: false,
        setHeader() { },
        writeHead() { },
        end() { this.writableEnded = true; this.headersSent = true; }
      };

      const out = await pipeline.handleNodeReq({ method: 'GET', url: '/sync-promise-live', headers: {} }, rawRes);
      assert.equal(out, undefined);
      assert.ok(handledError?.isDiagnostic);
      assert.match(handledError.message, /sync-classified compiled route handler returned a promise/);
      assert.equal(fn.isAsync, false);
    } finally {
      await closeTestApps();
    }
  });

  it('resolves imported singleton instances, shorthand utility objects, and function expression methods', async () => {
    const customBase = path.join(workdir, 'singleton-services-app');
    const servicesDir = path.join(customBase, 'services');
    const controllersDir = path.join(customBase, 'controllers');
    const viewsDir = path.join(customBase, 'views');
    await fs.mkdir(servicesDir, { recursive: true });
    await fs.mkdir(controllersDir, { recursive: true });
    await fs.mkdir(viewsDir, { recursive: true });
    await fs.writeFile(path.join(viewsDir, 'billing.d'), '<p>billing</p>', 'utf8');
    await fs.writeFile(path.join(viewsDir, 'docs.d'), '<p>docs</p>', 'utf8');

    await fs.writeFile(path.join(servicesDir, 'BillingService.js'), `
      class BillingService {
        async loadCustomer(req) {
          return Auth.user();
        }
      }
      export default new BillingService();
    `, 'utf8');

    await fs.writeFile(path.join(servicesDir, 'NamedService.js'), `
      class NamedService {
        readNotice() {
          return Session.get('notice');
        }
      }
      const instance = new NamedService();
      export { instance };
      export default instance;
    `, 'utf8');

    await fs.writeFile(path.join(servicesDir, 'ParserUtil.js'), `
      function formatBlock(code) {
        return String(code);
      }
      export default { formatBlock };
      export const asyncTool = {
        load: async function(req) {
          return await Session.get('tool');
        }
      };
    `, 'utf8');

    await fs.writeFile(path.join(controllersDir, 'BillingController.js'), `
      import billing from '../services/BillingService.js';
      export default class BillingController {
        async index(req) {
          const customer = await billing.loadCustomer(req);
          return render('billing', { customer });
        }
      }
    `, 'utf8');

    await fs.writeFile(path.join(controllersDir, 'DocsController.js'), `
      import parser from '../services/ParserUtil.js';
      export default class DocsController {
        index() {
          const snippet = parser.formatBlock('code');
          return render('docs', { snippet });
        }
      }
    `, 'utf8');

    await fs.writeFile(path.join(controllersDir, 'MixedServiceController.js'), `
      import namedDefault, { instance } from '../services/NamedService.js';
      import { asyncTool } from '../services/ParserUtil.js';
      export default class MixedServiceController {
        async show(req) {
          return json({ a: instance.readNotice(), b: await asyncTool.load(req), c: namedDefault.readNotice() });
        }
      }
    `, 'utf8');

    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: viewsDir,
      dcPath: path.join(customBase, 'dc'),
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });

    const billingProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/billing', handler: ['BillingController@index'] }, []);
    assert.equal(billingProfile.needsSession, true);
    assert.equal(billingProfile.isHandlerAsync, true);

    const docsProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/docs', handler: ['DocsController@index'] }, []);
    assert.equal(docsProfile.needsSession, false);
    assert.equal(docsProfile.isHandlerAsync, false);

    const mixedProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/mixed', handler: ['MixedServiceController@show'] }, []);
    assert.equal(mixedProfile.needsSession, true);
    assert.equal(mixedProfile.isHandlerAsync, true);
  });

  it('logs a warning through app logger when a sync compiled handler returns a promise', async () => {
    const customBase = path.join(workdir, 'sync-promise-warn-app');
    await fs.mkdir(path.join(customBase, 'views'), { recursive: true });

    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: path.join(customBase, 'views'),
      dcPath: path.join(customBase, 'dc'),
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });

    const hiddenAsync = (function (req, res) {
      res.send('ok');
      return Promise.resolve();
    }).bind({});

    const compiled = await compiler.compile([
      makeRoute({ method: 'GET', pathPattern: '/warn-promise', handler: [hiddenAsync] })
    ]);
    const fn = compiled.get('GET:/warn-promise');
    assert.equal(fn.isAsync, false);

    const warnings = [];
    const req = createMockReq({ method: 'GET', path: '/warn-promise', url: '/warn-promise' });
    const res = createMockRes(req);
    await fn(req, res, { logger: { warn: (m) => warnings.push(m) } }, null);

    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].includes('GET /warn-promise'));
    assert.ok(warnings[0].includes('returned a promise'));
    assert.ok(warnings[0].includes('.profile'));
  });

  it('resolves wildcard barrel reexports across named, namespace, chained, and cyclic modules', async () => {
    const customBase = path.join(workdir, 'wildcard-reexport-app');
    const servicesDir = path.join(customBase, 'services');
    const controllersDir = path.join(customBase, 'controllers');
    const viewsDir = path.join(customBase, 'views');
    await fs.mkdir(servicesDir, { recursive: true });
    await fs.mkdir(controllersDir, { recursive: true });
    await fs.mkdir(viewsDir, { recursive: true });

    await fs.writeFile(path.join(servicesDir, 'leaf.js'), `
      export function syncLeaf(v) {
        return String(v);
      }
      export async function asyncLeaf() {
        return await Session.get('leaf');
      }
      class LeafService {
        readAuth() {
          return Auth.user();
        }
      }
      const leafSvc = new LeafService();
      export { leafSvc };
      export default function syncDefault() {
        return 1;
      }
    `, 'utf8');

    await fs.writeFile(path.join(servicesDir, 'mid.js'), `
      export * from './leaf.js';
    `, 'utf8');

    await fs.writeFile(path.join(servicesDir, 'barrel.js'), `
      export * from './mid.js';
      export * as leafNs from './leaf.js';
    `, 'utf8');

    await fs.writeFile(path.join(servicesDir, 'explicitDefault.js'), `
      export { default } from './leaf.js';
      export * from './leaf.js';
    `, 'utf8');

    await fs.writeFile(path.join(servicesDir, 'cycA.js'), `
      export * from './cycB.js';
    `, 'utf8');

    await fs.writeFile(path.join(servicesDir, 'cycB.js'), `
      export * from './cycA.js';
      export function cycSync(n) {
        return n + 1;
      }
    `, 'utf8');

    await fs.writeFile(path.join(controllersDir, 'BarrelSyncController.js'), `
      import { syncLeaf } from '../services/barrel.js';
      import * as barrelNs from '../services/barrel.js';
      import { cycSync } from '../services/cycA.js';
      import syncDefault from '../services/explicitDefault.js';
      export default class BarrelSyncController {
        index() {
          return json({ a: syncLeaf('ok'), b: barrelNs.syncLeaf('ns'), c: cycSync(1), d: syncDefault() });
        }
      }
    `, 'utf8');

    await fs.writeFile(path.join(controllersDir, 'BarrelSingletonController.js'), `
      import { leafSvc } from '../services/barrel.js';
      export default class BarrelSingletonController {
        show() {
          return json({ user: leafSvc.readAuth() });
        }
      }
    `, 'utf8');

    await fs.writeFile(path.join(controllersDir, 'BarrelStarNsController.js'), `
      import * as barrelNs from '../services/barrel.js';
      export default class BarrelStarNsController {
        show() {
          return json({ val: barrelNs.asyncLeaf() });
        }
      }
    `, 'utf8');

    await fs.writeFile(path.join(controllersDir, 'BarrelAliasNsController.js'), `
      import { leafNs } from '../services/barrel.js';
      export default class BarrelAliasNsController {
        show() {
          return json({ val: leafNs.asyncLeaf() });
        }
      }
    `, 'utf8');

    await fs.writeFile(path.join(controllersDir, 'DefaultFromStarController.js'), `
      import hiddenDef from '../services/barrel.js';
      export default class DefaultFromStarController {
        index() {
          return json({ v: hiddenDef() });
        }
      }
    `, 'utf8');

    await fs.writeFile(path.join(controllersDir, 'MissingFromCycleController.js'), `
      import { missingFromCycle } from '../services/cycA.js';
      export default class MissingFromCycleController {
        index() {
          return json({ v: missingFromCycle() });
        }
      }
    `, 'utf8');

    const compiler = new RouteCompiler({
      basePath: customBase,
      viewsPath: viewsDir,
      dcPath: path.join(customBase, 'dc'),
      rcPath: path.join(customBase, 'rc'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });

    const syncProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/barrel-sync',
      handler: ['BarrelSyncController@index']
    }, []);
    assert.equal(syncProfile.isHandlerAsync, false);
    assert.equal(syncProfile.needsSession, false);

    const singletonProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/barrel-singleton',
      handler: ['BarrelSingletonController@show']
    }, []);
    assert.equal(singletonProfile.needsSession, true);

    const starNsProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/barrel-star-ns',
      handler: ['BarrelStarNsController@show']
    }, []);
    assert.equal(starNsProfile.isHandlerAsync, true);
    assert.equal(starNsProfile.needsSession, true);

    const aliasNsProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/barrel-alias-ns',
      handler: ['BarrelAliasNsController@show']
    }, []);
    assert.equal(aliasNsProfile.isHandlerAsync, true);
    assert.equal(aliasNsProfile.needsSession, true);

    const defStarProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/barrel-default',
      handler: ['DefaultFromStarController@index']
    }, []);
    assert.equal(defStarProfile.isHandlerAsync, true);

    const missingCycleProfile = await compileProfile(compiler, {
      method: 'GET',
      pathPattern: '/barrel-cycle-missing',
      handler: ['MissingFromCycleController@index']
    }, []);
    assert.equal(missingCycleProfile.isHandlerAsync, true);
  });

  it('scopes controller method analysis per method and compiles sync controller handlers directly', async () => {
    const customBase = await tmpDir();
    try {
      const controllersDir = path.join(customBase, 'controllers');
      const viewsDir = path.join(customBase, 'views');
      await fs.mkdir(controllersDir, { recursive: true });
      await fs.mkdir(viewsDir, { recursive: true });

      await fs.writeFile(
        path.join(controllersDir, 'MixedCtrl.js'),
        `
          export default class MixedCtrl {
            ping(req, res) {
              res.json({ ok: true });
            }
            async heavy(req, res) {
              await req.json();
              res.json({ heavy: true });
            }
          }
        `,
        'utf8'
      );

      const compiler = new RouteCompiler({
        basePath: customBase,
        viewsPath: viewsDir,
        dcPath: path.join(customBase, 'dc'),
        rcPath: path.join(customBase, 'rc'),
        appKey: '0123456789abcdef0123456789abcdef',
        logger: stubLogger()
      });

      const syncProfile = await compileProfile(compiler, {
        method: 'GET',
        pathPattern: '/ping',
        handler: ['MixedCtrl@ping']
      }, []);
      assert.equal(syncProfile.isHandlerAsync, false);

      const asyncProfile = await compileProfile(compiler, {
        method: 'GET',
        pathPattern: '/heavy',
        handler: ['MixedCtrl@heavy']
      }, []);
      assert.equal(asyncProfile.isHandlerAsync, true);

      const routes = [
        makeRoute({ method: 'GET', pathPattern: '/ping', handler: ['MixedCtrl@ping'] }),
        makeRoute({ method: 'GET', pathPattern: '/heavy', handler: ['MixedCtrl@heavy'] }),
        makeRoute({ method: 'GET', pathPattern: '/missing', handler: ['GhostCtrl@show'] })
      ];
      const compiled = await compiler.compile(routes);
      const pingFn = compiled.get('GET:/ping');
      const heavyFn = compiled.get('GET:/heavy');
      const missingFn = compiled.get('GET:/missing');

      assert.equal(pingFn.isAsync, false);
      assert.notEqual(heavyFn.isAsync, false);
      assert.notEqual(missingFn.isAsync, false);

      const mockReq = createMockReq({ method: 'GET', url: '/ping' });
      const mockRes = createMockRes(mockReq);
      const result = pingFn(mockReq, mockRes, {}, {});
      assert.equal(result, true);
      assert.equal(mockRes.state.statusCode, 200);
      assert.deepEqual(mockRes.state.body, { ok: true });

      const reloaded = await compiler.loadCached(routes);
      const cachedPingFn = reloaded.get('GET:/ping');
      assert.equal(cachedPingFn.isAsync, false);
      let sentJson = '';
      const rawRes = { writeHead: () => {}, end: (b) => { sentJson = b; } };
      const realRes = new Response(rawRes, null, createMockReq({ method: 'GET', url: '/ping' }));
      assert.equal(cachedPingFn(realRes.req, realRes, {}, {}), true);
      assert.equal(resBridge.isSent(realRes), true);
      assert.deepEqual(JSON.parse(sentJson), { ok: true });
    } finally {
      await fs.rm(customBase, { recursive: true, force: true });
    }
  });

  it('resolves controller inheritance, private methods, service field chains, and nested variable scoping without local transform false positives', async () => {
    const customBase = await tmpDir();
    try {
      const controllersDir = path.join(customBase, 'controllers');
      const servicesDir = path.join(customBase, 'services');
      const routesDir = path.join(customBase, 'routes');
      const viewsDir = path.join(customBase, 'views');
      await fs.mkdir(controllersDir, { recursive: true });
      await fs.mkdir(servicesDir, { recursive: true });
      await fs.mkdir(routesDir, { recursive: true });
      await fs.mkdir(viewsDir, { recursive: true });

      await fs.writeFile(path.join(viewsDir, 'plain.d'), '<p>{{ msg }}</p>', 'utf8');
      await fs.writeFile(path.join(viewsDir, 'user.d'), '<p>{{ user.name }}</p>', 'utf8');

      await fs.writeFile(
        path.join(servicesDir, 'CalcService.js'),
        `export default class CalcService { double(v) { return v * 2; } }\n`,
        'utf8'
      );
      await fs.writeFile(
        path.join(servicesDir, 'UserService.js'),
        `export default class UserService { async fetchAll() { return await Promise.resolve([]); } }\n`,
        'utf8'
      );
      await fs.writeFile(
        path.join(controllersDir, 'BaseController.js'),
        `
          export default class BaseController {
            currentUser(req) {
              return Auth.user() || req.user || null;
            }
            inheritedAction(req, res) {
              return res.json({ user: this.currentUser(req) });
            }
          }
        `,
        'utf8'
      );
      await fs.writeFile(
        path.join(controllersDir, 'FeatureController.js'),
        `
          import BaseController from './BaseController.js';
          import CalcService from '../services/CalcService.js';
          import UserService from '../services/UserService.js';
          import missingPkg from 'missing-external-helper';

          function topAuthReader() {
            return Auth.user();
          }

          export default class FeatureController extends BaseController {
            #calc = new CalcService();

            constructor() {
              super();
              this.users = new UserService();
            }

            syncItems(req, res) {
              const out = [1, 2].map(x => this.#calc.double(x));
              const q = (req.query.q || '').trim();
              res.json({ out, q });
            }

            arrayWith(req, res) {
              const list = [1, 2];
              res.json({ list: list.with(0, 9) });
            }

            baseHelper(req, res) {
              res.json({ user: this.currentUser(req) });
            }

            privAuth(req, res) {
              res.json({ user: this.#getUser() });
            }

            #getUser() {
              return Auth.user();
            }

            privView(req, res) {
              return this.#showUserView();
            }

            #showUserView() {
              return render('user', { user: Auth.user() });
            }

            serviceFieldAsync(req, res) {
              return this.users.fetchAll();
            }

            shadowedTop(req, res) {
              res.json({ user: topAuthReader() });
            }

            unrelatedShadow() {
              const topAuthReader = () => null;
              return topAuthReader();
            }

            varFlash(req, res) {
              const r = redirect('/done');
              return r.with('ok', 'saved');
            }

            dynRender(req, res) {
              const viewName = req.query.v ? 'user' : 'plain';
              return render(viewName, { msg: 'hi' });
            }

            externalCall(req, res) {
              return missingPkg.run(req);
            }
          }
        `,
        'utf8'
      );
      await fs.writeFile(path.join(routesDir, 'web.js'), '', 'utf8');

      const compiler = new RouteCompiler({
        basePath: customBase,
        viewsPath: viewsDir,
        dcPath: path.join(customBase, 'dc'),
        rcPath: path.join(customBase, 'rc'),
        appKey: '0123456789abcdef0123456789abcdef',
        logger: stubLogger()
      });

      const syncProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/sync', handler: ['FeatureController@syncItems'] }, []);
      assert.equal(syncProfile.needsSession, false);
      assert.equal(syncProfile.needsLocale, false);
      assert.equal(syncProfile.needsFlash, false);

      const arrayWithProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/aw', handler: ['FeatureController@arrayWith'] }, []);
      assert.equal(arrayWithProfile.needsFlash, false);
      assert.equal(arrayWithProfile.needsSession, false);

      const baseProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/base', handler: ['FeatureController@baseHelper'] }, []);
      assert.equal(baseProfile.needsSession, true);

      const inheritedProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/inh', handler: ['FeatureController@inheritedAction'] }, []);
      assert.equal(inheritedProfile.needsSession, true);

      const privAuthProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/pa', handler: ['FeatureController@privAuth'] }, []);
      assert.equal(privAuthProfile.needsSession, true);

      const privViewProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/pv', handler: ['FeatureController@privView'] }, []);
      assert.equal(privViewProfile.needsSession, true);

      const svcAsyncProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/sa', handler: ['FeatureController@serviceFieldAsync'] }, []);
      assert.equal(svcAsyncProfile.isHandlerAsync, true);

      const shadowProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/sh', handler: ['FeatureController@shadowedTop'] }, []);
      assert.equal(shadowProfile.needsSession, true);

      const varFlashProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/vf', handler: ['FeatureController@varFlash'] }, []);
      assert.equal(varFlashProfile.needsFlash, true);
      assert.equal(varFlashProfile.needsSession, true);

      const dynRenderProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/dr', handler: ['FeatureController@dynRender'] }, []);
      assert.equal(dynRenderProfile.needsSession, true);
      assert.equal(dynRenderProfile.needsLocale, true);
      assert.notEqual(dynRenderProfile.isAsync, false);

      const externalProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/ext', handler: ['FeatureController@externalCall'] }, []);
      assert.equal(externalProfile.isHandlerAsync, true);
      assert.equal(externalProfile.needsSession, true);
      assert.equal(externalProfile.needsLocale, true);
    } finally {
      await fs.rm(customBase, { recursive: true, force: true });
    }
  });

  it('analyzes programmatic entry routes without a routes directory and supports deferred sync binding', async () => {
    const customBase = await tmpDir();
    try {
      const controllersDir = path.join(customBase, 'controllers');
      const servicesDir = path.join(customBase, 'services');
      const viewsDir = path.join(customBase, 'views');
      await fs.mkdir(controllersDir, { recursive: true });
      await fs.mkdir(servicesDir, { recursive: true });
      await fs.mkdir(viewsDir, { recursive: true });

      await fs.writeFile(
        path.join(servicesDir, 'EntryAuth.js'),
        `export default class EntryAuth { static read() { return Auth.user(); } }\n`,
        'utf8'
      );
      const inlineHandler = (req, res) => res.json({ user: EntryAuth.read() });
      await fs.writeFile(
        path.join(customBase, 'server.js'),
        `import EntryAuth from './services/EntryAuth.js';\napp.router.get('/inline', ${inlineHandler.toString()});\n`,
        'utf8'
      );

      globalThis.__deferredCtorCount = 0;
      await fs.writeFile(
        path.join(controllersDir, 'DeferredCtrl.js'),
        `
          export default class DeferredCtrl {
            constructor() { globalThis.__deferredCtorCount++; }
            ping(req, res) { res.json({ pong: true }); }
          }
        `,
        'utf8'
      );

      const compiler = new RouteCompiler({
        basePath: customBase,
        viewsPath: viewsDir,
        dcPath: path.join(customBase, 'dc'),
        rcPath: path.join(customBase, 'rc'),
        appKey: '0123456789abcdef0123456789abcdef',
        logger: stubLogger()
      });

      const inlineProfile = await compileProfile(compiler, { method: 'GET', pathPattern: '/inline', handler: [inlineHandler] }, []);
      assert.equal(inlineProfile.needsSession, true);

      const syncRoute = makeRoute({ method: 'GET', pathPattern: '/ping', handler: ['DeferredCtrl@ping'] });
      const compiled = await compiler.compile([syncRoute], { deferSyncBind: true });
      assert.equal(globalThis.__deferredCtorCount, 0);
      const bindDeferred = consumeDeferredBinder(compiled);
      assert.equal(typeof bindDeferred, 'function');

      await bindDeferred();
      assert.equal(globalThis.__deferredCtorCount, 1);
      const boundFn = routeBridge.getCompiled(syncRoute);
      assert.equal(boundFn.isAsync, false);

      const mockReq = createMockReq({ method: 'GET', url: '/ping' });
      const mockRes = createMockRes(mockReq);
      assert.equal(boundFn(mockReq, mockRes, {}, {}), true);
      assert.deepEqual(mockRes.state.body, { pong: true });
    } finally {
      delete globalThis.__deferredCtorCount;
      await fs.rm(customBase, { recursive: true, force: true });
    }
  });

  it('always parses the body for mutating compiled routes like the interpreted path', async () => {
    const customBase = await tmpDir();
    try {
      const compiler = new RouteCompiler({
        basePath: customBase,
        viewsPath: path.join(customBase, 'views'),
        dcPath: path.join(customBase, 'dc'),
        rcPath: path.join(customBase, 'rc'),
        appKey: '0123456789abcdef0123456789abcdef',
        logger: stubLogger()
      });

      const noBodyRoute = makeRoute({
        method: 'POST',
        pathPattern: '/ping',
        csrf: false,
        shield: false,
        handler: [(req, res) => res.json({ ok: true })]
      });
      const withBodyRoute = makeRoute({
        method: 'POST',
        pathPattern: '/echo',
        csrf: false,
        shield: false,
        handler: [(req, res) => res.json({ body: req.body })]
      });

      const compiled = await compiler.compile([noBodyRoute, withBodyRoute]);
      const noBodyFn = compiled.get('POST:/ping');
      const withBodyFn = compiled.get('POST:/echo');

      let noBodyParsed = false;
      const reqNoBody = createMockReq({
        method: 'POST',
        url: '/ping',
        headers: { 'content-type': 'application/json' },
        rawBody: '{"a":1}',
        onBodyRead: () => { noBodyParsed = true; }
      });
      const resNoBody = createMockRes(reqNoBody);
      await noBodyFn(reqNoBody, resNoBody, {}, {});
      assert.equal(noBodyParsed, true);

      let withBodyParsed = false;
      const reqWithBody = createMockReq({
        method: 'POST',
        url: '/echo',
        headers: { 'content-type': 'application/json' },
        rawBody: '{"a":1}',
        onBodyRead: () => { withBodyParsed = true; }
      });
      const resWithBody = createMockRes(reqWithBody);
      await withBodyFn(reqWithBody, resWithBody, {}, {});
      assert.equal(withBodyParsed, true);
      assert.deepEqual(resWithBody.state.body, { body: { a: 1 } });
    } finally {
      await fs.rm(customBase, { recursive: true, force: true });
    }
  });

  it('detects body usage for file helpers, destructuring, delegated helpers, and RequestContext', async () => {
    const customBase = await tmpDir();
    try {
      await fs.mkdir(path.join(customBase, 'controllers'), { recursive: true });
      await fs.writeFile(
        path.join(customBase, 'controllers', 'ApiController.js'),
        `import { RequestContext } from 'dframework';
export default class ApiController {
  async upload(req) {
    if (!req.hasFile('avatar')) return abort(400);
    return json({ file: req.file('avatar') });
  }
  async destructParam({ body }) {
    return json({ name: body.name });
  }
  async destructMulti(req) {
    const { body, params } = req;
    return json({ body, params });
  }
  async destructAlias(req) {
    const { body: payload } = req;
    return json({ payload });
  }
  async destructCompact(req) {
    const {body} = req;
    return json({ name: body.name });
  }
  async delegatedBody(req) {
    return this._extractBody(1, req);
  }
  _extractBody(id, request) {
    return json({ id, data: request.body });
  }
  async delegatedInput(req) {
    return this._extractInput(1, req);
  }
  _extractInput(id, request) {
    return json({ id, name: request.input('name') });
  }
  async viaContext() {
    const ctx = RequestContext.get();
    return json({ name: ctx?.body?.name });
  }
  async ping(req, res) {
    return res.json({ ok: true });
  }
}`
      );

      const compiler = new RouteCompiler({
        basePath: customBase,
        viewsPath: path.join(customBase, 'views'),
        dcPath: path.join(customBase, 'dc'),
        rcPath: path.join(customBase, 'rc'),
        appKey: '0123456789abcdef0123456789abcdef',
        logger: stubLogger()
      });

      const expectBodyMethods = [
        'upload',
        'destructParam',
        'destructMulti',
        'destructAlias',
        'destructCompact',
        'delegatedBody',
        'delegatedInput',
        'viaContext'
      ];

      for (const method of expectBodyMethods) {
        const profile = await compileProfile(compiler, {
          method: 'POST',
          pathPattern: '/' + method,
          csrf: false,
          shield: false,
          handler: ['ApiController@' + method]
        });
        assert.equal(profile.needsBody, true, `expected needsBody for ${method}`);
      }

      const pingProfile = await compileProfile(compiler, {
        method: 'POST',
        pathPattern: '/ping',
        csrf: false,
        shield: false,
        handler: ['ApiController@ping']
      });
      assert.equal(pingProfile.needsBody, true, 'mutating compiled routes always emit body parsing');
    } finally {
      await fs.rm(customBase, { recursive: true, force: true });
    }
  });

  it('enforces body parsing when .profile({ needsBody: true }) is set on csrf/shield disabled mutating routes', async () => {
    const customBase = await tmpDir();
    try {
      const compiler = new RouteCompiler({
        basePath: customBase,
        viewsPath: path.join(customBase, 'views'),
        dcPath: path.join(customBase, 'dc'),
        rcPath: path.join(customBase, 'rc'),
        appKey: '0123456789abcdef0123456789abcdef',
        logger: stubLogger()
      });

      const route = makeRoute({
        method: 'POST',
        pathPattern: '/override',
        csrf: false,
        shield: false,
        handler: [(req, res) => {
          const r = req;
          return res.json({ name: r.input('name') });
        }]
      });
      routeBridge.setProfileOverride(route, { needsBody: true });

      const compiled = await compiler.compile([route]);
      const fn = compiled.get('POST:/override');

      let parsed = false;
      const req = createMockReq({
        method: 'POST',
        url: '/override',
        headers: { 'content-type': 'application/json' },
        rawBody: '{"name":"ada"}',
        onBodyRead: () => { parsed = true; }
      });
      const res = createMockRes(req);

      await fn(req, res, {}, {});
      assert.equal(parsed, true);
      assert.deepEqual(res.state.body, { name: 'ada' });
    } finally {
      await fs.rm(customBase, { recursive: true, force: true });
    }
  });

  it('scanner top level helpers track template literal braces consistently', () => {
    const params = 'req, res = `a${`b,c`}d`, next';
    assert.deepEqual(splitTopLevelParams(params), ['req', 'res = `a${`b,c`}d`', 'next']);
    assert.equal(findTopLevelIndex('res = `a${`x=y`}d`', '='), 4);
    assert.equal(findTopLevelIndex('`a=b`, next = 1', '='), 12);
    assert.equal(findTopLevelIndex('{ a = 1 }', '='), -1);
  });
});

describe('RouteAnalyzer conservative classification', () => {
  async function analyzeFiles(files, handlerChain, handlerPaths, { isMutating = false } = {}) {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-analyzer-'));
    try {
      for (const [rel, content] of Object.entries(files)) {
        const full = path.join(base, rel);
        await fs.mkdir(path.dirname(full), { recursive: true });
        await fs.writeFile(full, content, 'utf8');
      }
      const analyzer = new RouteAnalyzer(base);
      return analyzer.analyzeHandlerFunctions(
        handlerChain,
        handlerPaths.map((p) => path.join(base, p)),
        [],
        isMutating
      );
    } finally {
      await fs.rm(base, { recursive: true, force: true });
    }
  }

  function assertConservative(state, { needsBody = false } = {}) {
    assert.equal(state.isHandlerAsync, true);
    assert.equal(state.needsSession, true);
    assert.equal(state.needsPreviousUrl, true);
    assert.equal(state.needsLocale, true);
    assert.equal(state.needsBody, needsBody);
  }

  it('leaves plain sync and async controller methods free of conservative flags', async () => {
    const syncState = await analyzeFiles({
      'controllers/PlainController.js': `export default class PlainController { index(req, res) { return res.json({ ok: true }); } }`
    }, ['PlainController@index'], ['controllers/PlainController.js']);
    assert.equal(syncState.isHandlerAsync, false);
    assert.equal(syncState.needsSession, false);
    assert.equal(syncState.needsPreviousUrl, false);
    assert.equal(syncState.needsLocale, false);
    assert.equal(syncState.needsBody, false);

    const asyncState = await analyzeFiles({
      'controllers/AsyncController.js': `export default class AsyncController { async index(req, res) { return res.json({ ok: true }); } }`
    }, ['AsyncController@index'], ['controllers/AsyncController.js']);
    assert.equal(asyncState.isHandlerAsync, true);
    assert.equal(asyncState.needsSession, false);
    assert.equal(asyncState.needsPreviousUrl, false);
    assert.equal(asyncState.needsLocale, false);
    assert.equal(asyncState.needsBody, false);
  });

  it('marks controllers calling unresolved external bare functions as conservative', async () => {
    const files = {
      'controllers/ExternalController.js': `
        import { runExternal } from 'external-lib';
        export default class ExternalController {
          index(req, res) { return runExternal(req); }
        }
      `
    };
    const getState = await analyzeFiles(files, ['ExternalController@index'], ['controllers/ExternalController.js']);
    assertConservative(getState, { needsBody: false });

    const postState = await analyzeFiles(files, ['ExternalController@index'], ['controllers/ExternalController.js'], { isMutating: true });
    assertConservative(postState, { needsBody: true });
  });

  it('marks controllers calling imported member chains as conservative', async () => {
    const state = await analyzeFiles({
      'controllers/MemberController.js': `
        import ExternalService from 'external-lib';
        export default class MemberController {
          index(req, res) { return ExternalService.process(req); }
        }
      `
    }, ['MemberController@index'], ['controllers/MemberController.js']);
    assertConservative(state);
  });

  it('marks bracket computed handler dispatch as conservative', async () => {
    const state = await analyzeFiles({
      'controllers/DispatchController.js': `
        export default class DispatchController {
          index(req, res) {
            const handlers = { show(req, res) { return res.json({ ok: true }); } };
            return handlers[req.params.action](req, res);
          }
        }
      `
    }, ['DispatchController@index'], ['controllers/DispatchController.js']);
    assertConservative(state);
  });

  it('marks computed method names calling external helpers as conservative without losing the body scan', async () => {
    const state = await analyzeFiles({
      'controllers/ComputedController.js': `
        import { runExternal } from 'external-lib';
        export default class ComputedController {
          ['index'](req, res) { return runExternal(req); }
        }
      `
    }, ['ComputedController@index'], ['controllers/ComputedController.js']);
    assertConservative(state);
  });

  it('marks controllers whose target method lives on an unresolved parent as conservative', async () => {
    const state = await analyzeFiles({
      'controllers/ChildController.js': `
        import { BaseController } from './missing-base.js';
        export default class ChildController extends BaseController {
          other(req, res) { return res.json({ ok: true }); }
        }
      `
    }, ['ChildController@index'], ['controllers/ChildController.js']);
    assertConservative(state);
  });

  it('marks controllers constructing unresolved external classes as conservative', async () => {
    const state = await analyzeFiles({
      'controllers/ConstructController.js': `
        import { ExternalWidget } from 'external-lib';
        export default class ConstructController {
          index(req, res) { const widget = new ExternalWidget(); return widget.render(req); }
        }
      `
    }, ['ConstructController@index'], ['controllers/ConstructController.js']);
    assertConservative(state);
  });
});

describe('compiled handler argument injection by name', () => {
  it('compiled routes inject res only handlers by declared name', async () => {
    let seen = null;
    const fn = await compileRoute((res) => { seen = res; res.json({ which: 'res' }); }, '/res-only');
    const req = createMockReq({ path: '/res-only' });
    const res = createMockRes(req);
    await fn(req, res, null, null);
    assert.equal(seen, res);
    assert.deepEqual(res._state.body, { which: 'res' });
  });

  it('compiled routes inject res and next handlers by declared name', async () => {
    let seenRes = null;
    let seenNextType = null;
    const fn = await compileRoute((res, next) => {
      seenRes = res;
      seenNextType = typeof next;
      res.json({ which: 'res-next' });
    }, '/res-next');
    const req = createMockReq({ path: '/res-next' });
    const res = createMockRes(req);
    await fn(req, res, null, null);
    assert.equal(seenRes, res);
    assert.equal(seenNextType, 'function');
    assert.deepEqual(res._state.body, { which: 'res-next' });
  });

  it('compiled routes inject async res only handlers by declared name', async () => {
    let seen = null;
    const fn = await compileRoute(async (res) => { seen = res; res.json({ which: 'async-res' }); }, '/async-res');
    const req = createMockReq({ path: '/async-res' });
    const res = createMockRes(req);
    await fn(req, res, null, null);
    assert.equal(seen, res);
    assert.deepEqual(res._state.body, { which: 'async-res' });
  });

  it('prefix handlers keep the compiled fast path', async () => {
    assert.equal(MiddlewareRunner.hasPositionalPrefix((req, res) => {}), true);
    assert.equal(MiddlewareRunner.hasPositionalPrefix((req) => {}), true);
    assert.equal(MiddlewareRunner.hasPositionalPrefix((res) => {}), false);
    assert.equal(MiddlewareRunner.hasPositionalPrefix((req, next) => {}), false);
    assert.equal(MiddlewareRunner.hasPositionalPrefix((req, res, next) => {}), false);
    assert.equal(MiddlewareRunner.hasPositionalPrefix((request, response) => {}), true);
    assert.equal(MiddlewareRunner.hasPositionalPrefix(({ a }, res) => {}), true);
    assert.equal(MiddlewareRunner.hasPositionalPrefix((a, b) => {}), true);
    assert.equal(MiddlewareRunner.hasPositionalPrefix((res, next) => {}), false);

    let seenReq = null;
    let seenRes = null;
    const fn = await compileRoute((req, res) => { seenReq = req; seenRes = res; res.json({ which: 'prefix' }); }, '/prefix');
    const req = createMockReq({ path: '/prefix' });
    const res = createMockRes(req);
    await fn(req, res, null, null);
    assert.equal(seenReq, req);
    assert.equal(seenRes, res);
    assert.deepEqual(res._state.body, { which: 'prefix' });
  });

  it('compiled routes pass res to request and response alias handlers', async () => {
    let seenReq = null;
    let seenRes = null;
    const fn = await compileRoute((request, response) => { seenReq = request; seenRes = response; response.json({ which: 'alias' }); }, '/alias-handler');
    const req = createMockReq({ path: '/alias-handler' });
    const res = createMockRes(req);
    await fn(req, res, null, null);
    assert.equal(seenReq, req);
    assert.equal(seenRes, res);
    assert.deepEqual(res._state.body, { which: 'alias' });
  });

  it('deferred sync binding accepts request and response aliases from analyzer names', async () => {
    const customBase = await tmpDir();
    try {
      const controllersDir = path.join(customBase, 'controllers');
      await fs.mkdir(controllersDir, { recursive: true });
      await fs.mkdir(path.join(customBase, 'views'), { recursive: true });
      await fs.writeFile(path.join(controllersDir, 'AliasCtrl.js'), `
        export default class AliasCtrl {
          ping(request, response) { response.json({ pong: true }); }
        }
      `, 'utf8');

      const compiler = new RouteCompiler({
        basePath: customBase,
        viewsPath: path.join(customBase, 'views'),
        dcPath: path.join(customBase, 'dc'),
        rcPath: path.join(customBase, 'rc'),
        appKey: '0123456789abcdef0123456789abcdef',
        logger: stubLogger()
      });

      const route = makeRoute({ method: 'GET', pathPattern: '/alias-ping', handler: ['AliasCtrl@ping'] });
      const compiled = await compiler.compile([route], { deferSyncBind: true });
      const bindDeferred = consumeDeferredBinder(compiled);
      assert.equal(typeof bindDeferred, 'function');

      await bindDeferred();
      const boundFn = routeBridge.getCompiled(route);
      assert.equal(boundFn.isAsync, false);

      const req = createMockReq({ method: 'GET', url: '/alias-ping' });
      const res = createMockRes(req);
      assert.equal(boundFn(req, res, {}, {}), true);
      assert.deepEqual(res._state.body, { pong: true });
    } finally {
      await fs.rm(customBase, { recursive: true, force: true });
    }
  });

  it('tracked routes compile to the sync path and respond', async () => {
    const workdir = await tmpDir();
    const compiler = new RouteCompiler({
      dcPath: workdir,
      rcPath: path.join(workdir, 'routes'),
      appKey: '0123456789abcdef0123456789abcdef',
      logger: stubLogger()
    });
    const route = makeRoute({
      method: 'GET',
      path: '/tracked-sync',
      pathPattern: '/tracked-sync',
      handler: (req, res) => res.json({ which: 'tracked' }),
      name: 'trackedSync',
      track: true
    });
    const compiled = await compiler.compile([route]);
    const fn = compiled.get('GET:/tracked-sync');
    assert.ok(fn);
    assert.equal(fn.isAsync, false);

    const req = createMockReq({ path: '/tracked-sync' });
    const res = createMockRes(req);
    await fn(req, res, null, null);
    assert.deepEqual(res._state.body, { which: 'tracked' });
    assert.ok(res._state.headers['x-request-id']);
  });
});