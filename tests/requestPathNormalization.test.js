/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import Router from '../core/http/Router.js';
import RouteCompiler from '../core/http/RouteCompiler.js';
import RateLimiter from '../core/http/RateLimiter.js';
import { resBridge, routerBridge } from './_internals.js';

function createRealRes(req) {
  const state = { statusCode: 200, headers: {}, body: null };
  const rawRes = {
    statusCode: 200,
    setHeader: (k, v) => { state.headers[k] = v; },
    writeHead: (code, hdrs = {}) => { state.statusCode = code; rawRes.statusCode = code; Object.assign(state.headers, hdrs); },
    end: (b = '') => { state.statusCode = rawRes.statusCode || state.statusCode; state.body = Buffer.isBuffer(b) ? b.toString('utf8') : b; }
  };
  const res = new Response(rawRes, null, req);
  res.abort = (code = 500) => {
    state.statusCode = code;
    res.statusCode = code;
    resBridge.ensureCold(res).abortScheduled = true;
    return res;
  };
  res._state = state;
  return res;
}

describe('single boundary path normalization', () => {
  it('normalizes node incoming message paths on request reset', () => {
    const cases = [
      { url: '/', expected: '/' },
      { url: '/users', expected: '/users' },
      { url: '/users/', expected: '/users' },
      { url: '/users/?foo=bar', expected: '/users' },
      { url: '/api/v1/posts/', expected: '/api/v1/posts' },
      { url: '/api/v1/posts/?page=2&sort=desc', expected: '/api/v1/posts' },
      { url: '', expected: '' },
    ];

    for (const c of cases) {
      const req = new Request({ url: c.url, method: 'GET', headers: {} });
      assert.equal(req.path, c.expected, `url ${c.url} must normalize to ${c.expected}`);
    }
  });

  it('routes correctly without downstream trimming in router', async () => {
    const router = new Router(null, { env: 'production' });
    let hit = false;
    router.get('/dashboard', () => {
      hit = true;
      return true;
    });

    const rawReq = { url: '/dashboard/', method: 'GET', headers: {} };
    const req = new Request(rawReq);
    const res = createRealRes(req);

    assert.equal(req.path, '/dashboard');
    await router.route(req, res);
    assert.equal(hit, true);
  });

  it('does not collapse a double trailing slash at the router', async () => {
    const router = new Router(null, { env: 'production' });
    let hit = false;
    router.get('/dashboard', () => {
      hit = true;
      return true;
    });

    const rawReq = { url: '/dashboard//', method: 'GET', headers: {} };
    const req = new Request(rawReq);
    const res = createRealRes(req);

    assert.equal(req.path, '/dashboard/');
    const result = await router.route(req, res);
    assert.equal(result, false);
    assert.equal(hit, false);
  });

  it('works with compiled routes and rate limiter', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dstrn-pn-'));
    const router = new Router(null, { env: 'production' });

    const limiter = new RateLimiter({ max: 1, windowMs: 60000 });
    const mw = limiter.middleware();

    router.get('/limited', [
      (req, res, next) => mw(req, res, next),
      (req, res) => res.status(200).send('ok'),
    ]);

    const compiler = new RouteCompiler({
      dcPath: tmpDir,
      rcPath: path.join(tmpDir, 'routes'),
      appKey: 'norm-path-test',
      logger: { env: 'production', error() {}, warn() {}, debug() {} },
    });
    await compiler.compile(routerBridge.getRoutes(router));

    const makeReqRes = (url) => {
      const rawReq = { url, method: 'GET', headers: {}, socket: { remoteAddress: '198.51.100.5' } };
      const req = new Request(rawReq);
      const res = createRealRes(req);
      return { req, res };
    };

    const first = makeReqRes('/limited/');
    assert.equal(first.req.ip, '198.51.100.5');
    assert.equal(first.req.path, '/limited');
    await router.route(first.req, first.res);
    assert.equal(first.res._state.statusCode, 200);

    const second = makeReqRes('/limited/');
    await router.route(second.req, second.res);
    assert.equal(second.res._state.statusCode, 429);

    limiter.destroy();
    await fs.rm(tmpDir, { recursive: true, force: true });
  });
});