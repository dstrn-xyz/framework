/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Router from '../core/http/Router.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import { routerBridge } from './_internals.js';

function createMockReq(opts = {}) {
  return new Request({
    method: opts.method || 'GET',
    url: opts.url || opts.path || '/',
    headers: opts.headers || {}
  }, null);
}

function createMockRes(req = null) {
  const _state = { statusCode: 200, headers: {}, body: null };
  const rawRes = {
    statusCode: 200,
    setHeader(k, v) { _state.headers[k] = v; },
    writeHead(c, h = {}) { _state.statusCode = c; rawRes.statusCode = c; Object.assign(_state.headers, h); },
    end(b = '') { _state.statusCode = rawRes.statusCode || _state.statusCode; _state.body = b; }
  };
  const res = new Response(rawRes, null, req);
  res._state = _state;
  return res;
}

describe('Route where constraints', () => {
  let router;

  beforeEach(() => {
    router = new Router(null, { env: 'production' });
  });

  it('matches route when where parameter regex matches', async () => {
    let handled = false;
    router.get('/users/:id', (req, res) => {
      handled = true;
      assert.equal(req.params.id, '123');
      res.json({ ok: true });
    }).where('id', '[0-9]+');

    const req = createMockReq({ method: 'GET', path: '/users/123' });
    const res = createMockRes();
    const result = await router.route(req, res);

    assert.notEqual(result, false);
    assert.equal(handled, true);
  });

  it('rejects match when where parameter regex fails', async () => {
    let handled = false;
    router.get('/users/:id', (req, res) => {
      handled = true;
      res.json({ ok: true });
    }).where('id', '[0-9]+');

    const req = createMockReq({ method: 'GET', path: '/users/abc' });
    const res = createMockRes();
    const result = await router.route(req, res);

    assert.equal(result, false);
    assert.equal(handled, false);
  });

  it('supports object syntax for multiple parameters', async () => {
    let handled = false;
    router.get('/posts/:year/:slug', (req, res) => {
      handled = true;
      assert.equal(req.params.year, '2026');
      assert.equal(req.params.slug, 'hello-world');
      res.json({ ok: true });
    }).where({
      year: '^[0-9]{4}$',
      slug: '^[a-z0-9-]+$'
    });

    const validReq = createMockReq({ method: 'GET', path: '/posts/2026/hello-world' });
    const validRes = createMockRes();
    const validResult = await router.route(validReq, validRes);
    assert.notEqual(validResult, false);
    assert.equal(handled, true);

    handled = false;
    const invalidReq = createMockReq({ method: 'GET', path: '/posts/26/hello-world' });
    const invalidRes = createMockRes();
    const invalidResult = await router.route(invalidReq, invalidRes);
    assert.equal(invalidResult, false);
    assert.equal(handled, false);
  });

  it('keeps whereConstraints falsy for unconstrained routes with zero overhead', async () => {
    let handled = false;
    router.get('/items/:id', (req, res) => {
      handled = true;
      assert.equal(req.params.id, 'any-val');
      res.json({ ok: true });
    });

    const route = routerBridge.getRoutes(router)[0];
    assert.equal(route.whereConstraints, undefined);

    const req = createMockReq({ method: 'GET', path: '/items/any-val' });
    const res = createMockRes();
    const result = await router.route(req, res);
    assert.notEqual(result, false);
    assert.equal(handled, true);
  });

  it('matches consecutively on global and sticky regex constraints without state corruption', async () => {
    let callCount = 0;
    router.get('/articles/:slug', (req, res) => {
      callCount++;
      assert.equal(req.params.slug, 'tech-news');
      res.json({ ok: true });
    }).where('slug', /^[a-z0-9-]+$/g);

    for (let i = 0; i < 5; i++) {
      const req = createMockReq({ method: 'GET', path: '/articles/tech-news' });
      const res = createMockRes();
      const result = await router.route(req, res);
      assert.notEqual(result, false);
    }
    assert.equal(callCount, 5);
  });

  it('correctly groups alternation in where string rules', async () => {
    let matchedLocale = null;
    router.get('/lang/:locale', (req, res) => {
      matchedLocale = req.params.locale;
      res.json({ ok: true });
    }).where('locale', 'en|fr|de');

    const validReq = createMockReq({ method: 'GET', path: '/lang/fr' });
    const validRes = createMockRes();
    const res1 = await router.route(validReq, validRes);
    assert.notEqual(res1, false);
    assert.equal(matchedLocale, 'fr');

    const invalidReq1 = createMockReq({ method: 'GET', path: '/lang/free' });
    const invalidRes1 = createMockRes();
    const res2 = await router.route(invalidReq1, invalidRes1);
    assert.equal(res2, false);

    const invalidReq2 = createMockReq({ method: 'GET', path: '/lang/french' });
    const invalidRes2 = createMockRes();
    const res3 = await router.route(invalidReq2, invalidRes2);
    assert.equal(res3, false);
  });

  it('matches route when where parameter constraint is a numeric value', async () => {
    let handled = false;
    router.get('/items/:id', (req, res) => {
      handled = true;
      assert.equal(req.params.id, '42');
      res.json({ ok: true });
    }).where('id', 42);

    const validReq = createMockReq({ method: 'GET', path: '/items/42' });
    const validRes = createMockRes();
    const res1 = await router.route(validReq, validRes);
    assert.notEqual(res1, false);
    assert.equal(handled, true);

    handled = false;
    const invalidReq = createMockReq({ method: 'GET', path: '/items/43' });
    const invalidRes = createMockRes();
    const res2 = await router.route(invalidReq, invalidRes);
    assert.equal(res2, false);
    assert.equal(handled, false);
  });
});
