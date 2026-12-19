/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 */

import { describe, it, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import App from '../core/App.js';
import Request from '../core/http/Request.js';
import SocketRouter from '../core/socket/SocketRouter.js';
import MiddlewareRunner from '../core/http/MiddlewareRunner.js';
import { appBridge, clearActiveApp, getSocketState, reqBridge } from './_internals.js';

const openApps = [];

async function closeApps() {
  while (openApps.length > 0) {
    const a = openApps.pop();
    try { await a.close(); } catch {}
  }
  clearActiveApp();
}

after(closeApps);

function makeApp(opts = {}) {
  while (openApps.length > 0) {
    const prev = openApps.pop();
    if (!appBridge.isClosed(prev)) prev.close().catch(() => {});
  }
  clearActiveApp();
  const app = new App({ enableWatcher: false, enableQueue: false, ...opts });
  openApps.push(app);
  appBridge.setLogger(app, { error: () => { }, info: () => { }, debug: () => { }, warn: () => { } });
  appBridge.setErrorHandler(app, null);
  return app;
}

function makeMockWs() {
  const sent = [];
  const ws = { readyState: 1, send: (data) => sent.push(data), _sent: sent };
  getSocketState(ws).liveSubs = new Map();
  return ws;
}

function makeSockReq(app) {
  const req = new Request({ url: '/', method: 'GET', headers: {} }, app);
  reqBridge.setCookies(req, {});
  req.body = {};
  return req;
}

function connect(router) {
  const ws = makeMockWs();
  getSocketState(ws).req = makeSockReq(router.app);
  return ws;
}

async function dispatch(router, ws, route, event) {
  await router.handleEvent(ws, { event, data: {} }, route);
}

function sentData(ws) {
  assert.equal(ws._sent.length, 1);
  return JSON.parse(ws._sent[0]);
}

describe('socket middleware name based injection', () => {
  let router;

  beforeEach(() => {
    router = new SocketRouter(makeApp());
  });

  afterEach(closeApps);

  it('gives a next only middleware the next function and applies its extra data', async () => {
    const seen = {};
    const route = router.on('next-only', async (next) => {
      seen.nextType = typeof next;
      return next({ device: { id: 3 } });
    }, async (req, res, ws) => ({ device: req.device }));

    const ws = connect(router);
    await dispatch(router, ws, route, 'next-only');

    assert.equal(seen.nextType, 'function');
    assert.deepEqual(sentData(ws).data, { device: { id: 3 } });
  });

  it('gives a next only middleware working next.with semantics', async () => {
    const route = router.on('next-only-with', async (next) => next().with({ user: { id: 5 } }), async (req) => ({ user: req.user }));

    const ws = connect(router);
    await dispatch(router, ws, route, 'next-only-with');

    assert.deepEqual(sentData(ws).data, { user: { id: 5 } });
  });

  it('injects req and next into a req next middleware', async () => {
    const seen = {};
    const route = router.on('req-next', async (req, next) => {
      seen.reqBody = req.body;
      seen.nextType = typeof next;
      return next({ fromReqNext: true });
    }, async (req) => ({ fromReqNext: req.fromReqNext }));

    const ws = connect(router);
    await dispatch(router, ws, route, 'req-next');

    assert.deepEqual(seen.reqBody, {});
    assert.equal(seen.nextType, 'function');
    assert.deepEqual(sentData(ws).data, { fromReqNext: true });
  });

  it('injects res before next into a res next middleware', async () => {
    const seen = {};
    const route = router.on('res-next', async (res, next) => {
      seen.res = res;
      seen.nextType = typeof next;
      return next();
    }, async (req, res) => {
      seen.handlerRes = res;
      return { ok: true };
    });

    const ws = connect(router);
    await dispatch(router, ws, route, 'res-next');

    assert.equal(seen.nextType, 'function');
    assert.equal(seen.res, seen.handlerRes);
    assert.equal(typeof seen.res.json, 'function');
    assert.deepEqual(sentData(ws).data, { ok: true });
  });

  it('injects req res and next in order into a full middleware', async () => {
    const seen = {};
    const order = [];
    const route = router.on('full', async (req, res, next) => {
      seen.reqHasBody = req.body !== undefined;
      seen.resIsHandlerRes = res;
      seen.nextType = typeof next;
      order.push('mw');
      return next({ full: true });
    }, async (req, res) => {
      seen.handlerRes = res;
      order.push('handler');
      return { full: req.full };
    });

    const ws = connect(router);
    await dispatch(router, ws, route, 'full');

    assert.deepEqual(order, ['mw', 'handler']);
    assert.equal(seen.reqHasBody, true);
    assert.equal(seen.nextType, 'function');
    assert.equal(seen.resIsHandlerRes, seen.handlerRes);
    assert.deepEqual(sentData(ws).data, { full: true });
  });

  it('injects by name into a string resolved class middleware declared next only', async () => {
    MiddlewareRunner.invalidateCaches();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-socket-mw-'));
    try {
      const mwPath = path.join(tmpDir, 'middlewares', 'SessionAuthMw.js');
      fs.mkdirSync(path.dirname(mwPath), { recursive: true });
      fs.writeFileSync(mwPath, "export default class SessionAuthMw { async requireDevice(next) { return next({ device: { id: 9, label: 'phone' } }); } }\n");

      const app = makeApp({ basePath: tmpDir, env: 'production' });
      const stringRouter = new SocketRouter(app);
      const route = stringRouter.on('string-mw', 'SessionAuthMw@requireDevice', async (req) => ({ device: req.device }));

      const ws = connect(stringRouter);
      await dispatch(stringRouter, ws, route, 'string-mw');

      assert.deepEqual(sentData(ws).data, { device: { id: 9, label: 'phone' } });
    } finally {
      MiddlewareRunner.invalidateCaches();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('runs code after an awaited next before the handler', async () => {
    const order = [];
    const route = router.on('flag-order', async (req, res, next) => {
      order.push('before');
      await next();
      order.push('after');
    }, async (req, res) => {
      order.push('handler');
      return { ok: true };
    });

    const ws = connect(router);
    await dispatch(router, ws, route, 'flag-order');

    assert.deepEqual(order, ['before', 'after', 'handler']);
    assert.deepEqual(sentData(ws).data, { ok: true });
  });

  it('propagates next(error) as an error instead of merging it as data', async () => {
    const localApp = makeApp({ env: 'local' });
    const localRouter = new SocketRouter(localApp);
    let handlerRan = false;
    const route = localRouter.on('next-error', async (req, res, next) => next(new Error('socket middleware failed')), async () => {
      handlerRan = true;
      return { ok: true };
    });

    const ws = connect(localRouter);
    await dispatch(localRouter, ws, route, 'next-error');

    assert.equal(handlerRan, false);
    const msg = sentData(ws);
    assert.equal(msg.event, 'error');
    assert.match(msg.message, /socket middleware failed/);
  });

  it('runs short circuiting middleware before resolving the handler', async () => {
    const localApp = makeApp({ env: 'local' });
    const localRouter = new SocketRouter(localApp);
    const route = localRouter.on('lazy-handler', async (req, res) => {
      res.status(401).json({ error: 'unauthorized' });
    }, 'MissingCtrl@show');

    const ws = connect(localRouter);
    await dispatch(localRouter, ws, route, 'lazy-handler');

    const msg = sentData(ws);
    assert.equal(msg.code, 401);
    assert.deepEqual(msg.data, { error: 'unauthorized' });
  });

  it('errors when middleware returns without calling next', async () => {
    const localApp = makeApp({ env: 'local' });
    const localRouter = new SocketRouter(localApp);
    let handlerRan = false;
    const route = localRouter.on('missing-next', async (req, res, next) => {}, async () => {
      handlerRan = true;
      return { ok: true };
    });

    const ws = connect(localRouter);
    await dispatch(localRouter, ws, route, 'missing-next');

    assert.equal(handlerRan, false);
    const msg = sentData(ws);
    assert.equal(msg.event, 'error');
    assert.match(msg.message, /next\(\) was not called/);
  });
});
