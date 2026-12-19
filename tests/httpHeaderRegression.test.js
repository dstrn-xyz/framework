/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import App from '../core/App.js';
import Config from '../core/support/Config.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import { resBridge } from './_internals.js';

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
  const headersWritten = [];
  const res = {
    headersSent: false,
    writableEnded: false,
    statusCode: 200,
    _headers: {},
    _headerCalls: 0,
    _body: null,
    setHeader(k, v) {
      res._headers[k] = v;
    },
    getHeader(k) { return res._headers[k]; },
    writeHead(code, headers) {
      res.statusCode = code;
      if (headers) {
        for (const [k, v] of Object.entries(headers)) {
          res._headers[k] = v;
          headersWritten.push([k, v]);
        }
      }
      res.headersSent = true;
    },
    end(body) {
      res._body = body;
      res.writableEnded = true;
      /* Node's http server auto-adds Content-Length when the body fits.
       * emulate that here so the regression test catches any duplication. */
      if (res.headersSent && res._body !== undefined) {
        if (!res._headers['Transfer-Encoding'] && !res._headers['Content-Length'] && !res._headers['content-length']) {
          const len = Buffer.isBuffer(res._body) ? res._body.length : (typeof res._body === 'string' ? Buffer.byteLength(res._body) : 0);
          if (len > 0) {
            res._headers['Content-Length'] = len;
            headersWritten.push(['Content-Length', len]);
          }
        }
      }
    },
    write() { },
  };
  return Object.assign(res, { _headersWrittenOrder: headersWritten });
}

function dframeworkUsesHeaders(filterLabel, headers, key) {
  return headers.filter(([k]) => k.toLowerCase() === key.toLowerCase()).length;
}

describe('response headers never duplicate', () => {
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

  afterEach(() => app.close?.());

  it('sends a single Content-Length header for a small json response', async () => {
    await app.boot();
    app.router.get('/', (req, res) => res.json({ ok: true }));

    const rawReq = makeReq('GET', '/');
    const rawRes = makeRes();
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 50));
    assert.equal(rawRes.statusCode, 200);
    assert.equal(dframeworkUsesHeaders('cl-explicit', rawRes._headersWrittenOrder, 'Content-Length'), 1, 'dframework must write Content-Length exactly once');
  });

  it('sends a single Content-Length header when the response body is gzip compressed', async () => {
    await app.boot();
    const bigBody = '<html>' + ('x'.repeat(2000)) + '</html>';
    app.router.get('/', (req, res) => {
      res.type('text/html; charset=utf-8');
      res.send(bigBody);
    });

    const rawReq = makeReq('GET', '/', { 'accept-encoding': 'gzip' });
    const rawRes = makeRes();
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 100));
    assert.equal(rawRes.statusCode, 200);
    assert.equal(dframeworkUsesHeaders('cl-explicit', rawRes._headersWrittenOrder, 'Content-Length'), 1, 'gzip path must record Content-Length exactly once');
    assert.ok(rawRes._headers['Content-Encoding'] === 'gzip', 'should advertise gzip encoding');
    assert.equal(rawRes._headers['Content-Length'], String(rawRes._body.length), 'gzip path must set Content-Length to compressed byte length');
  });

  it('sends a single Content-Length header for an html body of length > 1400 (no gzip accept)', async () => {
    await app.boot();
    const bigBody = '<html>' + ('y'.repeat(2000)) + '</html>';
    app.router.get('/', (req, res) => {
      res.type('text/html; charset=utf-8');
      res.send(bigBody);
    });

    const rawReq = makeReq('GET', '/');
    const rawRes = makeRes();
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 100));
    assert.equal(rawRes.statusCode, 200);
    assert.equal(dframeworkUsesHeaders('cl-explicit', rawRes._headersWrittenOrder, 'Content-Length'), 1, 'large body send must record Content-Length exactly once');
  });

  it('strips a manual Content-Length on the native transport so it is not duplicated', () => {
    let capturedHeaders = null;
    let capturedBody = null;
    const fakeNativeRes = {
      writeStatus() { },
      writeHeader() { },
      send(status, headers, body) {
        capturedHeaders = headers;
        capturedBody = body;
      }
    };
    const res = new Response(fakeNativeRes, app);
    res.req = new Request({ method: 'GET', url: '/', headers: {} }, app);
    res.set('Content-Length', '999');
    res.send('abc');
    assert.equal(capturedBody, 'abc');
    const clKeys = Object.keys(capturedHeaders || {}).filter(k => k.toLowerCase() === 'content-length');
    assert.equal(clKeys.length, 0, 'native transport writes Content-Length itself');
  });

  it('sets an explicit Content-Length for a multibyte json body on the node transport', async () => {
    await app.boot();
    app.router.get('/', (req, res) => res.json({ msg: 'héllo wörld' }));

    const rawReq = makeReq('GET', '/');
    const rawRes = makeRes();
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 50));
    const expected = String(Buffer.byteLength(JSON.stringify({ msg: 'héllo wörld' })));
    assert.equal(dframeworkUsesHeaders('cl-explicit', rawRes._headersWrittenOrder, 'Content-Length'), 1);
    assert.equal(String(rawRes._headers['Content-Length']), expected);
  });

  it('does not duplicate Content-Type header when casing differs', async () => {
    await app.boot();
    let recordedRaw = null;
    app.router.get('/pdf', (req, res) => {
      recordedRaw = resBridge.getRawRes(res);
      res.set('content-type', 'application/pdf');
      res.send('pdf-content');
    });

    const rawReq = makeReq('GET', '/pdf');
    const rawRes = makeRes();
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 50));
    assert.equal(rawRes.statusCode, 200);
    assert.equal(dframeworkUsesHeaders('ct-check', rawRes._headersWrittenOrder, 'Content-Type'), 1);
    assert.equal(recordedRaw, rawRes);
  });

  it('recomputes a manually set Content-Length from the actual body on node', async () => {
    await app.boot();
    app.router.get('/', (req, res) => {
      res.set('Content-Length', '1');
      res.send('hello world');
    });

    const rawReq = makeReq('GET', '/');
    const rawRes = makeRes();
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 50));
    assert.equal(rawRes._headers['Content-Length'], '11');
    assert.equal(rawRes._body, 'hello world');
  });

  it('freezes statusCode after the response is sent', async () => {
    await app.boot();
    let capturedStatus = null;
    app.router.get('/', (req, res) => {
      res.send('ok');
      res.status(500);
      capturedStatus = res.statusCode;
    });

    const rawReq = makeReq('GET', '/');
    const rawRes = makeRes();
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 50));
    assert.equal(capturedStatus, 200);
    assert.equal(rawRes.statusCode, 200);
  });

  it('does not gzip when gzip is refused with q=0 or only a containing token is sent', async () => {
    await app.boot();
    const bigBody = '<html>' + ('z'.repeat(2000)) + '</html>';
    app.router.get('/', (req, res) => res.send(bigBody));

    for (const acceptEncoding of ['gzip;q=0', 'xgzip', '*;q=0']) {
      const rawReq = makeReq('GET', '/', { 'accept-encoding': acceptEncoding });
      const rawRes = makeRes();
      app.handler()(rawReq, rawRes);
      await new Promise(r => setTimeout(r, 100));
      assert.equal(rawRes._headers['Content-Encoding'], undefined, `no gzip expected for ${acceptEncoding}`);
      assert.equal(rawRes._body, bigBody);
    }
  });

  it('skips gzip for 204 responses', async () => {
    await app.boot();
    const bigBody = 'x'.repeat(2000);
    app.router.get('/', (req, res) => {
      res.status(204);
      res.send(bigBody);
    });

    const rawReq = makeReq('GET', '/', { 'accept-encoding': 'gzip' });
    const rawRes = makeRes();
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 100));
    assert.equal(rawRes.statusCode, 204);
    assert.equal(rawRes._headers['Content-Encoding'], undefined);
  });

  it('rejects redirect urls containing control characters', () => {
    const req = new Request({ method: 'GET', url: '/', headers: {} }, app);
    const res = new Response(null, app, req);
    assert.throws(() => res.redirect('/\t/evil.example'), /control characters/);
    assert.throws(() => res.redirect('/path\u0001'), /control characters/);
  });
});
