/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import App from '../core/App.js';
import NativeTransport from '../core/transports/NativeTransport.js';
import MiddlewareRunner from '../core/http/MiddlewareRunner.js';
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';
import { getActiveApp, setActiveApp, clearActiveApp, resBridge } from './_internals.js';
import { createMockReq, createMockRes } from './_mocks.js';

describe('MiddlewareRunner', () => {
  const fakeRouter = { env: 'production', app: null };

  it('runs a single function handler', async () => {
    let called = false;
    const handler = async (req, res, next) => { called = true; };
    const req = createMockReq();
    const res = createMockRes();

    const result = await MiddlewareRunner.run([handler], req, res, fakeRouter);
    assert.equal(called, true);
    assert.equal(result, true);
  });

  it('chains middleware via next()', async () => {
    const order = [];
    const mw1 = async (req, res, next) => { order.push(1); await next(); };
    const mw2 = async (req, res, next) => { order.push(2); await next(); };
    const handler = async (req, res) => { order.push(3); };

    await MiddlewareRunner.run([mw1, mw2, handler], createMockReq(), createMockRes(), fakeRouter);
    assert.deepEqual(order, [1, 2, 3]);
  });

  it('throws when middleware forgets to call next', async () => {
    const mw = async (req, res, next) => {};
    const handler = async (req, res) => {};

    await assert.rejects(
      () => MiddlewareRunner.run([mw, handler], createMockReq(), createMockRes(), fakeRouter),
      (err) => /next\(\) was not called/.test(err.message)
    );
  });

  it('stops chain when response is ended', async () => {
    const order = [];
    const mw = async (req, res, next) => {
      order.push('mw');
      res.json({ done: true });
      await next();
    };
    const handler = async (req, res) => { order.push('handler'); };

    await MiddlewareRunner.run([mw, handler], createMockReq(), createMockRes(), fakeRouter);
    assert.deepEqual(order, ['mw']);
  });

  it('always calls handlers as (req, res, next) regardless of declared arity', async () => {
    let receivedReq = null;
    let receivedRes = null;
    const mw = async (req, res, next) => {
      receivedReq = req;
      receivedRes = res;
      await next();
    };
    const handler = async (req, res) => {};
    const req = createMockReq();

    const res = createMockRes();
    await MiddlewareRunner.run([mw, handler], req, res, fakeRouter);
    assert.equal(receivedReq, req);
    assert.equal(receivedRes, res);
  });

  it('pins flag semantics for code after next()', async () => {
    const order = [];
    const mw = async (req, res, next) => {
      order.push('before');
      await next();
      order.push('after');
    };
    const handler = async (req, res) => { order.push('handler'); };

    await MiddlewareRunner.run([mw, handler], createMockReq(), createMockRes(), fakeRouter);
    assert.deepEqual(order, ['before', 'after', 'handler']);
  });

  it('throws when async middleware calls next with an error', async () => {
    const failure = new Error('next failure');
    const mw = async (req, res, next) => { next(failure); };
    let handlerRan = false;
    const handler = async (req, res) => { handlerRan = true; };

    await assert.rejects(
      () => MiddlewareRunner.run([mw, handler], createMockReq(), createMockRes(), fakeRouter),
      (err) => err.message.includes('next failure')
    );
    assert.equal(handlerRan, false);
  });

  it('throws when sync runner middleware calls next with an error', () => {
    const failure = new Error('sync next failure');
    const mw = (req, res, next) => { next(failure); };
    let handlerRan = false;
    const handler = (req, res) => { handlerRan = true; };

    assert.throws(
      () => MiddlewareRunner.runSync([mw, handler], createMockReq(), createMockRes(), fakeRouter),
      (err) => err === failure
    );
    assert.equal(handlerRan, false);
  });

  it('propagates errors from handlers', async () => {
    const handler = async () => { throw new Error('test error'); };

    await assert.rejects(
      () => MiddlewareRunner.run([handler], createMockReq(), createMockRes(), fakeRouter),
      (err) => err.message.includes('test error')
    );
  });

  it('resolves inline function without @', async () => {
    const fn = async (req, res) => {};
    const resolved = await MiddlewareRunner.resolveHandler(fn, fakeRouter);
    assert.equal(resolved, fn);
  });

  it('does NOT mutate the input stack array after resolution (stale hot reload)', async () => {
    MiddlewareRunner.invalidateCaches();

    const tmpMwDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-mw-'));
    const mwPath = path.join(tmpMwDir, 'middlewares', 'RotMwStub.js');
    const ctrlPath = path.join(tmpMwDir, 'controllers', 'RotCntrlStub.js');
    try {
      fs.mkdirSync(path.dirname(mwPath), { recursive: true });
      fs.mkdirSync(path.dirname(ctrlPath), { recursive: true });
      fs.writeFileSync(mwPath, 'export default class RotMwStub { async handle(req, res, next) { await next(); } }\n');
      fs.writeFileSync(ctrlPath, 'export default class RotCntrlStub { async handle(req, res) { req.lastRan = "stub1"; } }\n');

      const localRouter = { env: 'local', app: { basePath: tmpMwDir } };
      const req = createMockReq();
      const res = createMockRes();
      const stack = ['RotMwStub@handle', 'RotCntrlStub@handle'];

      const prevApp = getActiveApp();
      const origCwd = process.cwd();
      process.chdir(tmpMwDir);
      setActiveApp(localRouter.app);
      MiddlewareRunner.invalidateCaches();
      try {
        await MiddlewareRunner.run(stack, req, res, localRouter);

        assert.equal(typeof stack[0], 'string',
          'input stack must still hold string refs after run (was mutated before the fix)');
        assert.equal(typeof stack[1], 'string',
          'input stack must still hold string refs after run (was mutated before the fix)');

        fs.writeFileSync(ctrlPath, 'export default class RotCntrlStub { async handle(req, res) { req.lastRan = "stub2"; } }\n');
        await new Promise(r => setTimeout(r, 300));
        const req2 = createMockReq();
        const redisMod = await MiddlewareRunner.resolveHandler('RotCntrlStub@handle', localRouter);
        await redisMod(req2, res);
        assert.equal(req2.lastRan, 'stub2',
          'the second resolution must pick up the rewritten controller (proves stack didnt cache the old bound fn)');
      } finally {
        process.chdir(origCwd);
        if (prevApp) setActiveApp(prevApp);
        else clearActiveApp();
      }
    } finally {
      MiddlewareRunner.invalidateCaches();
      try { fs.rmSync(tmpMwDir, { recursive: true, force: true }); } catch {}
    }
  });

  it('unwraps middleware instance with middleware() method', async () => {
    let called = false;
    const limiterObj = {
      middleware() {
        return (req, res, next) => {
          called = true;
          return next();
        };
      }
    };
    let handlerRan = false;
    const handler = (req, res) => { handlerRan = true; };
    const req = createMockReq();
    const res = createMockRes();

    await MiddlewareRunner.run([limiterObj, handler], req, res, fakeRouter);
    assert.equal(called, true);
    assert.equal(handlerRan, true);
  });

  it('rejects plain object with only handle() method', async () => {
    const handlerObj = {
      handle(req, res, next) {
        return next();
      }
    };
    const handler = (req, res) => {};

    await assert.rejects(
      () => MiddlewareRunner.run([handlerObj, handler], createMockReq(), createMockRes(), fakeRouter),
      (err) => err.isDiagnostic && err.message.includes('invalid route handler or middleware')
    );
  });

  it('throws diagnostic error on invalid non callable value without infinite loop', async () => {
    const invalidMw = 12345;
    const handler = (req, res) => {};

    await assert.rejects(
      () => MiddlewareRunner.run([invalidMw, handler], createMockReq(), createMockRes(), fakeRouter),
      (err) => err.isDiagnostic && err.message.includes('invalid route handler or middleware')
    );
  });

  it('handles 1, 2, and 3 argument handlers cleanly', async () => {
    const router = { env: 'production' };
    const req = { url: '/' };
    const res = { writableEnded: false, headersSent: false };

    let handler1Called = false;
    const h1 = (r) => { handler1Called = true; };
    await MiddlewareRunner.run([h1], req, res, router);
    assert.equal(handler1Called, true);

    let handler2Called = false;
    const h2 = (r, s) => { handler2Called = true; };
    await MiddlewareRunner.run([h2], req, res, router);
    assert.equal(handler2Called, true);

    let middlewareCalled = false;
    let finalCalled = false;
    const m1 = (r, s, next) => { middlewareCalled = true; next(); };
    const f1 = (r, s) => { finalCalled = true; };
    await MiddlewareRunner.run([m1, f1], req, res, router);
    assert.equal(middlewareCalled, true);
    assert.equal(finalCalled, true);
  });

  it('passes data to request and response with next(data)', async () => {
    const req = createMockReq();
    const res = createMockRes();
    const mw = async (r, s, next) => {
      return next({ devices: ['d1', 'd2'], role: 'admin' });
    };
    let receivedDevices = null;
    let receivedRole = null;
    const handler = async (r, s) => {
      receivedDevices = r.devices;
      receivedRole = r.role;
    };

    await MiddlewareRunner.run([mw, handler], req, res, fakeRouter);
    assert.deepEqual(receivedDevices, ['d1', 'd2']);
    assert.equal(receivedRole, 'admin');
    assert.deepEqual(res._renderData, { devices: ['d1', 'd2'], role: 'admin' });
  });

  it('supports chainable with() on next() and next.with()', async () => {
    const req = createMockReq();
    const res = createMockRes();
    const mw1 = async (r, s, next) => {
      return next().with({ user: { id: 1 } });
    };
    const mw2 = async (r, s, next) => {
      return next.with({ permissions: ['read', 'write'] });
    };
    const handler = async (r, s) => {};

    await MiddlewareRunner.run([mw1, mw2, handler], req, res, fakeRouter);
    assert.deepEqual(req.user, { id: 1 });
    assert.deepEqual(req.permissions, ['read', 'write']);
    assert.deepEqual(res._renderData, { user: { id: 1 }, permissions: ['read', 'write'] });
  });

  it('passes data and supports with() on single handler stack', async () => {
    const req = createMockReq();
    const res = createMockRes();
    const mw1 = async (r, s, next) => {
      return next({ single: true }).with({ chain: 1 });
    };
    await MiddlewareRunner.run([mw1], req, res, fakeRouter);
    assert.equal(req.single, true);
    assert.equal(req.chain, 1);
    assert.deepEqual(res._renderData, { single: true, chain: 1 });

    const req2 = createMockReq();
    const res2 = createMockRes();
    const mw2 = async (r, s, next) => {
      return next.with({ direct: 'yes' });
    };
    await MiddlewareRunner.run([mw2], req2, res2, fakeRouter);
    assert.equal(req2.direct, 'yes');
    assert.deepEqual(res2._renderData, { direct: 'yes' });
  });

  it('terminates chain without diagnostic error when middleware sets pending redirect', async () => {
    let handlerCalled = false;
    const mw = async (req, res, next) => {
      res._pendingRedirect = { url: '/home', code: 302, force: true };
      return res;
    };
    const handler = async (req, res) => { handlerCalled = true; };
    const req = createMockReq();
    const res = {
      writableEnded: false,
      headersSent: false,
      _sent: false,
      _pendingRedirect: null,
      _pendingAbortAjax: null,
      _abortScheduled: false,
      _renderScheduled: false
    };

    const result = await MiddlewareRunner.run([mw, handler], req, res, fakeRouter);
    assert.equal(result, true);
    assert.equal(handlerCalled, false);
  });

  it('terminates chain without diagnostic error when middleware sets abort or render', async () => {
    let handlerCalled = false;
    const mwAbort = async (req, res, next) => {
      res1._abortScheduled = true;
      return res1;
    };
    const handler = async () => { handlerCalled = true; };
    const res1 = {
      writableEnded: false,
      headersSent: false,
      _sent: false,
      _pendingRedirect: null,
      _pendingAbortAjax: null,
      _abortScheduled: false,
      _renderScheduled: false
    };

    const result1 = await MiddlewareRunner.run([mwAbort, handler], createMockReq(), res1, fakeRouter);
    assert.equal(result1, true);
    assert.equal(handlerCalled, false);

    const mwRender = async (req, res, next) => {
      res2._renderScheduled = true;
      return res2;
    };
    const res2 = {
      writableEnded: false,
      headersSent: false,
      _sent: false,
      _pendingRedirect: null,
      _pendingAbortAjax: null,
      _abortScheduled: false,
      _renderScheduled: false
    };

    const result2 = await MiddlewareRunner.run([mwRender, handler], createMockReq(), res2, fakeRouter);
    assert.equal(result2, true);
    assert.equal(handlerCalled, false);
  });

  it('terminates chain when async middleware redirects', async () => {
    let handlerCalled = false;
    const { default: Response } = await import('../core/http/Response.js');
    const { default: Request } = await import('../core/http/Request.js');
    const app = new App({ enableWatcher: false, enableQueue: false, env: 'production' });
    try {
      const nativeRes = {
        send() {},
        cork(cb) { cb(); },
        writeStatus() {},
        writeHeader() {},
        end() {}
      };
      const req = new Request({ method: 'GET', url: '/test', headers: {} }, app);
      const res = new Response(nativeRes, app, req);

      const mw = async (r, s, next) => {
        await Promise.resolve();
        return res.redirect('/login', true);
      };
      const handler = async () => { handlerCalled = true; };

      const result = await MiddlewareRunner.run([mw, handler], req, res, fakeRouter);
      assert.equal(result, true);
      assert.equal(handlerCalled, false);
      assert.equal(res.statusCode, 302);
      await resBridge.flushPending(res);
    } finally {
      await app.close();
      clearActiveApp();
    }
  });

  it('terminates chain when async middleware redirects on node http transport', async () => {
    let handlerCalled = false;
    const { default: Response } = await import('../core/http/Response.js');
    const { default: Request } = await import('../core/http/Request.js');
    const { default: RequestContext } = await import('../core/http/RequestContext.js');
    const { redirect } = await import('../core/support/Helpers.js');
    const app = new App({ enableWatcher: false, enableQueue: false, env: 'production' });
    try {
      const req = new Request({ method: 'GET', url: '/guest', headers: {} }, app);
      let wroteHead = null;
      const rawRes = {
        writeHead(status, headers) { wroteHead = { status, headers }; },
        end() {}
      };
      const res = new Response(rawRes, app, req);

      const mw = async (r, s, next) => {
        await Promise.resolve();
        return redirect('/home', true);
      };
      const handler = async () => { handlerCalled = true; };

      const result = await RequestContext.run(req, async () => {
        return await MiddlewareRunner.run([mw, handler], req, res, fakeRouter);
      });

      assert.equal(result, true);
      assert.equal(handlerCalled, false);
      assert.equal(res.statusCode, 302);
      await resBridge.flushPending(res);
    } finally {
      await app.close();
      clearActiveApp();
    }
  });

  it('terminates chain when sync middleware returns redirect or response helper', async () => {
    let handlerCalled = false;
    const { default: Response } = await import('../core/http/Response.js');
    const { default: Request } = await import('../core/http/Request.js');
    const { default: RequestContext } = await import('../core/http/RequestContext.js');
    const { redirect, json } = await import('../core/support/Helpers.js');
    const app = new App({ enableWatcher: false, enableQueue: false, env: 'production' });
    try {
      const req = new Request({ method: 'GET', url: '/guest', headers: {} }, app);
      const rawRes = {
        writeHead() {},
        end() {}
      };
      const res = new Response(rawRes, app, req);

      const mwRedirect = (r, s, next) => {
        return redirect('/login');
      };
      const handler = () => { handlerCalled = true; };

      const result1 = await RequestContext.run(req, async () => {
        return MiddlewareRunner.run([mwRedirect, handler], req, res, fakeRouter);
      });

      assert.equal(result1, true);
      assert.equal(handlerCalled, false);
      await resBridge.flushPending(res);

      const req2 = new Request({ method: 'GET', url: '/guest', headers: {} }, app);
      const res2 = new Response({ writeHead() {}, end() {} }, app, req2);

      const mwJson = (r, s, next) => {
        return json({ error: 'unauthorized' });
      };

      const result2 = await RequestContext.run(req2, async () => {
        return MiddlewareRunner.run([mwJson, handler], req2, res2, fakeRouter);
      });

      assert.equal(result2, true);
      assert.equal(handlerCalled, false);
      await resBridge.flushPending(res2);
    } finally {
      await app.close();
      clearActiveApp();
    }
  });

  it('clears file and handler caches on invalidateCaches', async () => {
    MiddlewareRunner.invalidateCaches();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-mw-inv-'));
    const ctrlPath = path.join(tmpDir, 'controllers', 'InvCtrl.js');
    try {
      fs.mkdirSync(path.dirname(ctrlPath), { recursive: true });
      fs.writeFileSync(ctrlPath, 'export default class InvCtrl { async handle(req, res) { req.v = 1; } }\n');
      const router = { env: 'production', app: { basePath: tmpDir } };

      const req1 = createMockReq();
      await MiddlewareRunner.run(['InvCtrl@handle'], req1, createMockRes(), router);
      assert.equal(req1.v, 1);

      fs.unlinkSync(ctrlPath);
      const req2 = createMockReq();
      await MiddlewareRunner.run(['InvCtrl@handle'], req2, createMockRes(), router);
      assert.equal(req2.v, 1, 'cached handler must be used before invalidateCaches');

      MiddlewareRunner.invalidateCaches();
      await assert.rejects(
        () => MiddlewareRunner.run(['InvCtrl@handle'], createMockReq(), createMockRes(), router),
        /not found/i
      );
    } finally {
      MiddlewareRunner.invalidateCaches();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('bound handler plans with a next slot are not positional prefix handlers', async () => {
    MiddlewareRunner.invalidateCaches();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-mw-plan-'));
    try {
      const controllersDir = path.join(root, 'controllers');
      fs.mkdirSync(controllersDir, { recursive: true });
      fs.writeFileSync(path.join(controllersDir, 'PlanController.js'), `
        export default class PlanController {
          withNext(req, next = null) {}
          onlyReq(req) {}
          reqRes(req, res) {}
        }
      `, 'utf8');
      const router = { env: 'production', app: { basePath: root } };

      const withNext = await MiddlewareRunner.resolveHandler('PlanController@withNext', router);
      assert.equal(withNext.length, 1);
      assert.equal(MiddlewareRunner.hasPositionalPrefix(withNext), false);

      const onlyReq = await MiddlewareRunner.resolveHandler('PlanController@onlyReq', router);
      assert.equal(MiddlewareRunner.hasPositionalPrefix(onlyReq), true);

      const reqRes = await MiddlewareRunner.resolveHandler('PlanController@reqRes', router);
      assert.equal(MiddlewareRunner.hasPositionalPrefix(reqRes), true);
    } finally {
      MiddlewareRunner.invalidateCaches();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('handler cache evicts least recently used entries at its bound', async () => {
    MiddlewareRunner.invalidateCaches();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-mw-handlers-'));
    try {
      const controllersDir = path.join(root, 'controllers');
      fs.mkdirSync(controllersDir, { recursive: true });
      for (let i = 0; i <= 500; i++) {
        fs.writeFileSync(path.join(controllersDir, `C${i}.js`), `export default class C${i} { handle(req, res) {} }\n`, 'utf8');
      }
      const router = { env: 'production', app: { basePath: root } };

      const first = await MiddlewareRunner.resolveHandler('C0@handle', router);
      let last = null;
      for (let i = 1; i <= 500; i++) {
        last = await MiddlewareRunner.resolveHandler(`C${i}@handle`, router);
      }
      assert.equal(await MiddlewareRunner.resolveHandler('C500@handle', router), last);

      const firstAgain = await MiddlewareRunner.resolveHandler('C0@handle', router);
      assert.notEqual(firstAgain, first);
    } finally {
      MiddlewareRunner.invalidateCaches();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('propagates primitive and null exceptions without type error mutation crashes', async () => {
    const throwString = () => { throw 'unauthorized string'; };
    const throwNull = () => { throw null; };

    await assert.rejects(
      async () => MiddlewareRunner.run([throwString], createMockReq(), createMockRes(), fakeRouter),
      (err) => err === 'unauthorized string'
    );
    await assert.rejects(
      async () => MiddlewareRunner.run([throwNull], createMockReq(), createMockRes(), fakeRouter),
      (err) => err === null
    );
    await assert.rejects(
      async () => MiddlewareRunner.run(throwString, createMockReq(), createMockRes(), fakeRouter),
      (err) => err === 'unauthorized string'
    );
    await assert.rejects(
      async () => MiddlewareRunner.run(throwNull, createMockReq(), createMockRes(), fakeRouter),
      (err) => err === null
    );
  });

  it('propagates frozen error objects without failing on message mutation', async () => {
    const frozenError = Object.freeze(new Error('frozen error'));
    const throwFrozen = () => { throw frozenError; };

    await assert.rejects(
      async () => MiddlewareRunner.run([throwFrozen], createMockReq(), createMockRes(), fakeRouter),
      (err) => err === frozenError
    );
    await assert.rejects(
      async () => MiddlewareRunner.run(throwFrozen, createMockReq(), createMockRes(), fakeRouter),
      (err) => err === frozenError
    );
  });

  it('applies custom data and throws DiagnosticError on read only Request properties in next(data)', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    const app = new App({ enableWatcher: false, enableQueue: false, env: 'testing' });
    try {
      const req = new Request({ method: 'GET', url: '/test?x=1', headers: { host: 'localhost' } }, app);
      const res = createMockRes();
      let handlerReached = false;

      const customMw = (r, s, next) => next({ role: 'admin' });
      const handler = (r) => {
        handlerReached = true;
        assert.equal(r.role, 'admin');
      };

      const resSync = MiddlewareRunner.runSync([customMw, handler], req, res, fakeRouter);
      assert.equal(handlerReached, true);
      assert.equal(resSync, true);

      for (const [prop, val] of [
        ['headers', { spoof: 'no' }],
        ['ip', '0.0.0.0'],
        ['query', { y: 2 }],
        ['cookies', { c: 1 }],
        ['page', 9],
        ['session', {}]
      ]) {
        const badMw = (r, s, next) => next({ [prop]: val });
        const syncReq = new Request({ method: 'GET', url: '/test?x=1', headers: { host: 'localhost' } }, app);
        assert.throws(
          () => MiddlewareRunner.runSync([badMw, handler], syncReq, createMockRes(), fakeRouter),
          (err) => err instanceof DiagnosticError && err.isDiagnostic === true
        );
        const asyncReq = new Request({ method: 'GET', url: '/test?x=1', headers: { host: 'localhost' } }, app);
        await assert.rejects(
          async () => MiddlewareRunner.run([badMw, handler], asyncReq, createMockRes(), fakeRouter),
          (err) => err instanceof DiagnosticError && err.isDiagnostic === true
        );
      }
    } finally {
      await app.close();
      clearActiveApp();
    }
  });
});