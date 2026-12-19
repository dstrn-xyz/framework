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
import { reqBridge, resBridge } from './_internals.js';

function makeReq(urlPath, method = 'GET', host = null) {
  const headers = host ? { host } : {};
  const req = new Request({
    url: urlPath,
    method,
    headers,
    on(ev, fn) { if (ev === 'end') fn(); return this; }
  }, null);
  req.body = {};
  reqBridge.setCookies(req, {});
  req.locale = 'en';
  req.verifyCsrfToken = () => true;
  req.flushSession = async () => { };
  return req;
}

function makeRes(req = null) {
  let statusCode = 200;
  const rawRes = {
    statusCode: 200,
    headersSent: {},
    setHeader(k, v) { this.headersSent[k] = v; },
    writeHead(code, headers) {
      statusCode = code;
      this.statusCode = code;
      if (headers && typeof headers === 'object') Object.assign(this.headersSent, headers);
    },
    end(body) {
      statusCode = this.statusCode || statusCode;
      if (body !== undefined && body !== null && body !== '') {
        const str = Buffer.isBuffer(body) ? body.toString('utf8') : String(body);
        try { res._body = JSON.parse(str); } catch { res._body = str; }
      }
    }
  };
  const res = new Response(rawRes, null, req);
  res._body = null;
  res._raw = rawRes;
  res.abort = (c) => {
    res.statusCode = c;
    resBridge.markSent(res);
    return res;
  };
  return res;
}

describe('routing method not allowed', () => {
  let router;

  beforeEach(() => {
    router = new Router(null, { env: 'production' });
  });

  it('collects allowed methods across dynamic routes in one pass', async () => {
    router.get('/things/:id', () => true);
    router.post('/things/:id', () => true);
    router.delete('/things/:id', () => true);
    const req = makeReq('/things/9', 'PUT');
    const res = makeRes(req);

    const result = await router.route(req, res);

    assert.equal(result, true);
    assert.equal(res.statusCode, 405);
    assert.equal(res._raw.headersSent.Allow, 'GET, HEAD, POST, DELETE, OPTIONS');
  });

  it('answers automatic OPTIONS for dynamic routes including HEAD for GET', async () => {
    router.get('/things/:id', () => true);
    const req = makeReq('/things/9', 'OPTIONS');
    const res = makeRes(req);

    const result = await router.route(req, res);

    assert.equal(result, true);
    assert.equal(res.statusCode, 204);
    assert.equal(res._raw.headersSent.Allow, 'GET, HEAD, OPTIONS');
  });

  it('runs an explicit OPTIONS dynamic route instead of the automatic answer', async () => {
    let hit = false;
    router.options('/things/:id', () => { hit = true; return true; });
    const req = makeReq('/things/9', 'OPTIONS');
    const res = makeRes(req);

    await router.route(req, res);

    assert.equal(hit, true);
  });

  it('honors where constraints when collecting allowed methods', async () => {
    router.get('/n/:id', () => true).where('id', '^\\d+$');

    const badReq = makeReq('/n/abc', 'POST');
    const badRes = makeRes(badReq);
    const badResult = await router.route(badReq, badRes);
    assert.equal(badResult, false);
    assert.equal(badRes.statusCode, 200);

    const goodReq = makeReq('/n/42', 'POST');
    const goodRes = makeRes(goodReq);
    const goodResult = await router.route(goodReq, goodRes);
    assert.equal(goodResult, true);
    assert.equal(goodRes.statusCode, 405);
  });

  it('mixes static and dynamic candidates across methods', async () => {
    router.get('/only-get', () => true);
    router.put('/:slug', () => true);
    const req = makeReq('/only-get', 'DELETE');
    const res = makeRes(req);

    const result = await router.route(req, res);

    assert.equal(result, true);
    assert.equal(res.statusCode, 405);
    assert.equal(res._raw.headersSent.Allow, 'GET, HEAD, PUT, OPTIONS');
  });

  it('collects allowed methods for catch-all routes', async () => {
    router.get('/files/*', () => true);
    const req = makeReq('/files/a/b', 'POST');
    const res = makeRes(req);

    const result = await router.route(req, res);

    assert.equal(result, true);
    assert.equal(res.statusCode, 405);
    assert.equal(res._raw.headersSent.Allow, 'GET, HEAD, OPTIONS');
  });

  it('honors domain matching when collecting allowed methods', async () => {
    router.domain(':tenant.dstrn.xyz').get('/p/:id', () => true);

    const goodReq = makeReq('/p/9', 'DELETE', 'acme.dstrn.xyz');
    const goodRes = makeRes(goodReq);
    const goodResult = await router.route(goodReq, goodRes);
    assert.equal(goodResult, true);
    assert.equal(goodRes.statusCode, 405);

    const badReq = makeReq('/p/9', 'DELETE', 'other.example.com');
    const badRes = makeRes(badReq);
    const badResult = await router.route(badReq, badRes);
    assert.equal(badResult, false);
    assert.equal(badRes.statusCode, 200);
  });

  it('still returns false when no method matches the path', async () => {
    router.get('/only-get', () => true);
    const req = makeReq('/missing', 'POST');
    const res = makeRes(req);

    const result = await router.route(req, res);

    assert.equal(result, false);
    assert.equal(res.statusCode, 200);
  });
});
