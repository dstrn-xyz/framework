/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import MiddlewareRunner from '../core/http/MiddlewareRunner.js';
import { createMockReq, createMockRes } from './_mocks.js';

describe('middleware name based injection', () => {
  const fakeRouter = { env: 'production', app: null };

  it('chains handlers receiving any subset in any order by name', async () => {
    const req = createMockReq();
    const res = createMockRes();
    const seen = {};
    const order = [];
    const mw1 = async (req, next) => { seen.mw1Req = req; seen.mw1Next = typeof next; order.push(1); await next(); };
    const mw2 = async (next, req) => { seen.mw2Next = typeof next; seen.mw2Req = req; order.push(2); await next(); };
    const mw3 = async (res, next) => { seen.mw3Res = res; order.push(3); await next(); };
    const handler = async (req, res) => { seen.handlerReq = req; seen.handlerRes = res; order.push(4); };

    await MiddlewareRunner.run([mw1, mw2, mw3, handler], req, res, fakeRouter);

    assert.deepEqual(order, [1, 2, 3, 4]);
    assert.equal(seen.mw1Req, req);
    assert.equal(seen.mw1Next, 'function');
    assert.equal(seen.mw2Next, 'function');
    assert.equal(seen.mw2Req, req);
    assert.equal(seen.mw3Res, res);
    assert.equal(seen.handlerReq, req);
    assert.equal(seen.handlerRes, res);
  });

  it('gives a next only single handler the next function in run and runSync', async () => {
    let asyncArg = null;
    const onlyNext = async (next) => { asyncArg = next; };
    await MiddlewareRunner.run([onlyNext], createMockReq(), createMockRes(), fakeRouter);
    assert.equal(typeof asyncArg, 'function');

    let syncArg = null;
    const onlyNextSync = (next) => { syncArg = next; };
    MiddlewareRunner.runSync([onlyNextSync], createMockReq(), createMockRes(), fakeRouter);
    assert.equal(typeof syncArg, 'function');

    let bareArg = null;
    const bareNext = next => { bareArg = next; };
    await MiddlewareRunner.run(bareNext, createMockReq(), createMockRes(), fakeRouter);
    assert.equal(typeof bareArg, 'function');
  });

  it('runSync chains handlers by declared name in any order', () => {
    const req = createMockReq();
    const res = createMockRes();
    const seen = {};
    const mw1 = (req, next) => { seen.mw1Req = req; next(); };
    const mw2 = (next, res) => { seen.mw2Res = res; next(); };
    const handler = (res, req) => { seen.handlerRes = res; seen.handlerReq = req; };

    const result = MiddlewareRunner.runSync([mw1, mw2, handler], req, res, fakeRouter);

    assert.equal(result, true);
    assert.equal(seen.mw1Req, req);
    assert.equal(seen.mw2Res, res);
    assert.equal(seen.handlerReq, req);
    assert.equal(seen.handlerRes, res);
  });

  it('handles default values in the parameter list', async () => {
    const req = createMockReq();
    const res = createMockRes();
    const seen = {};
    const mw = async (req, res = Math.max(1, 2), next) => { seen.req = req; seen.res = res; await next(); };
    const handler = async (req, res) => { seen.handlerRan = true; };

    await MiddlewareRunner.run([mw, handler], req, res, fakeRouter);

    assert.equal(seen.req, req);
    assert.equal(seen.res, res);
    assert.equal(seen.handlerRan, true);
  });

  it('handles comments inside the parameter list', async () => {
    const req = createMockReq();
    const res = createMockRes();
    const seen = {};
    const mw = async (req, /* the response */ res, next) => { seen.req = req; seen.res = res; await next(); };
    const handler = async (req, /* the response */ res) => { seen.handlerReq = req; seen.handlerRes = res; };

    await MiddlewareRunner.run([mw, handler], req, res, fakeRouter);

    assert.equal(seen.req, req);
    assert.equal(seen.res, res);
    assert.equal(seen.handlerReq, req);
    assert.equal(seen.handlerRes, res);
  });

  it('falls back to arity for unrecognized parameter names', async () => {
    const req = createMockReq();
    const res = createMockRes();
    const seen = {};
    const mw = async (r, s, next) => { seen.r = r; seen.s = s; seen.next = typeof next; await next(); };
    const mw2 = async (a, b) => { seen.a = a; seen.b = typeof b; await b(); };
    const only = async (r) => { seen.only = r; };
    const handler = async (req, res) => { seen.handlerRan = true; };

    await MiddlewareRunner.run([mw, mw2, handler], req, res, fakeRouter);
    assert.equal(seen.r, req);
    assert.equal(seen.s, res);
    assert.equal(seen.next, 'function');
    assert.equal(seen.a, req);
    assert.equal(seen.b, 'function');
    assert.equal(seen.handlerRan, true);

    await MiddlewareRunner.run([only], req, res, fakeRouter);
    assert.equal(seen.only, req);
  });

  it('falls back to arity for bound handlers whose names are lost', async () => {
    const req = createMockReq();
    const res = createMockRes();
    const seen = {};
    const boundMw = ((req, next) => { seen.boundReq = req; seen.boundNext = typeof next; next(); }).bind(null);
    const boundThree = (async (req, res, next) => { seen.threeReq = req; seen.threeRes = res; await next(); }).bind(null);
    const handler = async (req, res) => { seen.handlerRan = true; };

    await MiddlewareRunner.run([boundMw, boundThree, handler], req, res, fakeRouter);

    assert.equal(seen.boundReq, req);
    assert.equal(seen.boundNext, 'function');
    assert.equal(seen.threeReq, req);
    assert.equal(seen.threeRes, res);
    assert.equal(seen.handlerRan, true);
  });

  it('falls back to arity for rest parameter handlers', async () => {
    const req = createMockReq();
    const res = createMockRes();
    let captured = null;
    const restHandler = async (...args) => { captured = args; };

    await MiddlewareRunner.run([restHandler], req, res, fakeRouter);

    assert.equal(captured[0], req);
    assert.equal(captured[1], res);
    assert.equal(typeof captured[2], 'function');
  });

  it('injects by name into string resolved handlers parsed before bind', async () => {
    MiddlewareRunner.invalidateCaches();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-mw-inject-'));
    const mwPath = path.join(tmpDir, 'middlewares', 'InjectMw.js');
    try {
      fs.mkdirSync(path.dirname(mwPath), { recursive: true });
      fs.writeFileSync(mwPath, 'export default class InjectMw { async handle(next, req) { req.mwNextType = typeof next; req.mwReqSeen = true; await next(); } }\n');
      const router = { env: 'production', app: { basePath: tmpDir } };

      const req = createMockReq();
      let handlerRan = false;
      const handler = async (req, res) => { handlerRan = true; };
      const stack = Object.freeze(['InjectMw@handle', handler]);

      await MiddlewareRunner.run(stack, req, createMockRes(), router);
      assert.equal(req.mwNextType, 'function');
      assert.equal(req.mwReqSeen, true);
      assert.equal(handlerRan, true);
      assert.equal(stack[0], 'InjectMw@handle');

      const req2 = createMockReq();
      await MiddlewareRunner.run(stack, req2, createMockRes(), router);
      assert.equal(req2.mwNextType, 'function');
      assert.equal(req2.mwReqSeen, true);
    } finally {
      MiddlewareRunner.invalidateCaches();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not copy or mutate a frozen function stack and runs it twice', async () => {
    const order = [];
    const mw = async (req, next) => { order.push('mw'); await next(); };
    const handler = async (req, res) => { order.push('handler'); };
    const stack = Object.freeze([mw, handler]);

    await MiddlewareRunner.run(stack, createMockReq(), createMockRes(), fakeRouter);
    await MiddlewareRunner.run(stack, createMockReq(), createMockRes(), fakeRouter);

    assert.deepEqual(order, ['mw', 'handler', 'mw', 'handler']);
    assert.equal(stack[0], mw);
    assert.equal(stack[1], handler);
  });

  it('rejects a middleware factory returning a non function without looping', async () => {
    for (const bad of [null, undefined, 'nope', 42]) {
      let calls = 0;
      const badFactory = {
        middleware() { calls++; return bad; }
      };
      let handlerRan = false;
      const handler = async (req, res) => { handlerRan = true; };

      await assert.rejects(
        () => MiddlewareRunner.run([badFactory, handler], createMockReq(), createMockRes(), fakeRouter),
        (err) => err.isDiagnostic && err.message.includes('invalid route handler or middleware')
      );
      assert.equal(calls, 1);
      assert.equal(handlerRan, false);
    }
  });

  it('resolveHandler parses a plain function handler only once', async () => {
    let parses = 0;
    const handler = (req, res) => { };
    Object.defineProperty(handler, 'toString', {
      value: () => { parses++; return '(req, res) => {}'; }
    });

    const first = await MiddlewareRunner.resolveHandler(handler, fakeRouter);
    const second = await MiddlewareRunner.resolveHandler(handler, fakeRouter);

    assert.equal(first, handler);
    assert.equal(second, handler);
    assert.equal(parses, 1);
  });

  it('runSync with a null entry fails with a not a function error', () => {
    const handler = (req, res) => { };
    assert.throws(
      () => MiddlewareRunner.runSync([null, handler], createMockReq(), createMockRes(), fakeRouter),
      (err) => err instanceof TypeError && /is not a function/.test(err.message)
    );
    assert.throws(
      () => MiddlewareRunner.runSync([undefined, handler], createMockReq(), createMockRes(), fakeRouter),
      (err) => err instanceof TypeError && /is not a function/.test(err.message)
    );
  });

  it('rejects a middleware factory returning a non function on the single path', async () => {
    const badFactory = { middleware() { return null; } };

    await assert.rejects(
      () => MiddlewareRunner.run([badFactory], createMockReq(), createMockRes(), fakeRouter),
      (err) => err.isDiagnostic && err.message.includes('invalid route handler or middleware')
    );
    await assert.rejects(
      () => MiddlewareRunner.resolveHandler(badFactory, fakeRouter),
      (err) => err.isDiagnostic && err.message.includes('invalid route handler or middleware')
    );
  });

  it('accepts an async middleware factory resolving to a function', async () => {
    const req = createMockReq();
    const seen = {};
    const factory = {
      async middleware() {
        return (req, next) => { seen.factoryReq = req; return next(); };
      }
    };
    let handlerRan = false;
    const handler = async (req, res) => { handlerRan = true; };

    await MiddlewareRunner.run([factory, handler], req, createMockRes(), fakeRouter);

    assert.equal(seen.factoryReq, req);
    assert.equal(handlerRan, true);
  });

  it('injects by name into middleware factory instances', async () => {
    const req = createMockReq();
    const seen = {};
    const limiter = {
      middleware() {
        return (req, next) => { seen.factoryReq = req; seen.factoryNext = typeof next; return next(); };
      }
    };
    let handlerRan = false;
    const handler = async (req, res) => { handlerRan = true; };

    await MiddlewareRunner.run([limiter, handler], req, createMockRes(), fakeRouter);

    assert.equal(seen.factoryReq, req);
    assert.equal(seen.factoryNext, 'function');
    assert.equal(handlerRan, true);
  });
});
