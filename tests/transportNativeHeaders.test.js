/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Config from '../core/support/Config.js';
import Transport from '../core/Transport.js';
import App from '../core/App.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import { appBridge, ctxBridge, getActiveApp, reqBridge, getTransportState } from './_internals.js';
import { spawnSync } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function collectSentHeaders(headers, target) {
  if (typeof headers === 'string') {
    for (const line of headers.split('\r\n')) {
      const idx = line.indexOf(': ');
      if (idx > 0) target[line.slice(0, idx)] = line.slice(idx + 2);
      else target['Content-Type'] = line;
    }
  } else {
    Object.assign(target, headers);
  }
  return target;
}

function buildNativeModule() {
  let routeHandler = null;
  const nativeApp = {
    any(_path, handler) { routeHandler = handler; },
    ws() {},
    listen(_port, cb) { cb({}); },
    close() {},
  };
  return {
    nativeApp,
    fakeNative: {
      App: () => nativeApp,
      SHARED_COMPRESSOR: 0,
      us_listen_socket_close: () => {},
    },
    getRouteHandler: () => routeHandler,
  };
}

function buildNativeRes({ ipText = '127.0.0.1' } = {}) {
  return {
    cork(f) { f.call(this); },
    writeStatus() {},
    writeHeader() {},
    end() {},
    close() {},
    onAborted() {},
    onData() {},
    getRemoteAddressAsText() { return new TextEncoder().encode(ipText); },
  };
}

describe('Transport native header snapshot for all methods', () => {
  let capturedCtx = null;

  beforeEach(() => {
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory', maxBodySize: 1, maxUploadSize: 50 });
  });

  afterEach(async () => {
    if (capturedCtx?.app) {
      try { await capturedCtx.app.close(); } catch {}
    }
    const active = getActiveApp();
    if (active) {
      try { await active.close(); } catch {}
    }
    capturedCtx = null;
  });

  it('snapshots headers lazily on first access for GET requests', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    appBridge.setLogger(app, { error() {}, warn() {}, debug() {}, info() {}, route() {} });
    appBridge.getPipeline(app).dispatch = (req) => { capturedCtx = { app, request: req }; };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes({ ipText: '10.0.0.5' });
    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/x'; },
      getHeaders() { return { authorization: 'Bearer secret', accept: 'application/json' }; },
      forEach() {},
    };

    getRouteHandler()(nativeRes, nativeReq);

    assert.ok(capturedCtx, 'dispatch must have run synchronously');
    assert.equal(capturedCtx.request.headers.authorization, 'Bearer secret');
    assert.equal(capturedCtx.request.headers.accept, 'application/json');
  });

  it('registers onAborted immediately on native GET requests before dispatch', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    appBridge.setLogger(app, { error() {}, warn() {}, debug() {}, info() {}, route() {} });
    let abortedCallback = null;
    appBridge.getPipeline(app).dispatch = (req, res) => { capturedCtx = { app, request: req, response: res }; };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes();
    nativeRes.onAborted = (cb) => { abortedCallback = cb; };
    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/test-abort'; },
      getHeaders() { return {}; },
      forEach() {},
    };

    getRouteHandler()(nativeRes, nativeReq);
    assert.equal(typeof abortedCallback, 'function');
    abortedCallback();
    assert.equal(ctxBridge.isAborted(reqBridge.transportOf(capturedCtx.request)), true);
  });

  it('snapshots headers lazily on first access for HEAD requests', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    appBridge.setLogger(app, { error() {}, warn() {}, debug() {}, info() {}, route() {} });
    appBridge.getPipeline(app).dispatch = (req) => { capturedCtx = { app, request: req }; };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes({ ipText: '10.0.0.7' });
    const nativeReq = {
      getMethod() { return 'HEAD'; },
      getUrl() { return '/x'; },
      getHeaders() { return { 'x-csrf-token': 'abc', cookie: 'sid=1' }; },
      forEach() {},
    };

    getRouteHandler()(nativeRes, nativeReq);

    assert.equal(capturedCtx.request.headers['x-csrf-token'], 'abc');
    assert.equal(capturedCtx.request.headers.cookie, 'sid=1');
  });

  it('headers survive an await even after the nativeReq is invalidated (UAF regression)', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    appBridge.setLogger(app, { error() {}, warn() {}, debug() {}, info() {}, route() {} });

    let resolveGate;
    const gate = new Promise((r) => { resolveGate = r; });
    appBridge.getPipeline(app).dispatch = async (req) => {
      capturedCtx = { app, request: req };
      await gate;
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes({ ipText: '203.0.113.9' });
    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/x'; },
      getHeaders() { return { authorization: 'Bearer postawait' }; },
      forEach() {},
    };

    getRouteHandler()(nativeRes, nativeReq);

    Object.defineProperty(nativeReq, 'getHeaders', {
      value() { throw new Error('use after free: nativeReq invalidated'); },
      configurable: true,
    });
    Object.defineProperty(nativeReq, 'forEach', {
      value() { throw new Error('use after free: nativeReq invalidated'); },
      configurable: true,
    });

    await new Promise((r) => setImmediate(r));

    let authAfterAwait;
    try {
      authAfterAwait = capturedCtx.request.headers.authorization;
    } catch (e) {
      assert.fail(`req.headers must not dereference nativeReq post await: ${e.message}`);
    }

    assert.equal(authAfterAwait, 'Bearer postawait', 'headers must come from the eager snapshot, not the freed nativeReq');

    resolveGate();
    await new Promise((r) => setImmediate(r));
  });

  it('falls back to forEach when getHeaders is unavailable', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    appBridge.setLogger(app, { error() {}, warn() {}, debug() {}, info() {}, route() {} });
    appBridge.getPipeline(app).dispatch = (req) => { capturedCtx = { app, request: req }; };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes({ ipText: '10.0.0.9' });
    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/x'; },
      forEach(cb) { cb('authorization', 'Bearer via foreach'); cb('accept', '*/*'); },
    };

    getRouteHandler()(nativeRes, nativeReq);

    assert.equal(capturedCtx.request.headers.authorization, 'Bearer via foreach');
    assert.equal(capturedCtx.request.headers.accept, '*/*');
  });

  it('survives a throw inside the snapshot and falls back to an empty object', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    appBridge.setLogger(app, { error() {}, warn() {}, debug() {}, info() {}, route() {} });
    appBridge.getPipeline(app).dispatch = (req) => { capturedCtx = { app, request: req }; };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes({ ipText: '10.0.0.11' });
    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/x'; },
      getHeaders() { throw new Error('boom'); },
      forEach() { throw new Error('boom'); },
    };

    getRouteHandler()(nativeRes, nativeReq);

    assert.ok(capturedCtx.request.headers, 'headers must be an object even on snapshot failure');
    assert.equal(Object.keys(capturedCtx.request.headers).length, 0);
  });

  it('does not touch nativeReq headers when sync handler never accesses req.headers', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    appBridge.setLogger(app, { error() {}, warn() {}, debug() {}, info() {}, route() {} });
    appBridge.getPipeline(app).dispatch = (req) => { capturedCtx = { app, request: req }; };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    let headersAccessed = false;
    const nativeRes = buildNativeRes({ ipText: '10.0.0.12' });
    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/json'; },
      getHeaders() {
        headersAccessed = true;
        return { 'content-type': 'application/json' };
      },
      forEach() {
        headersAccessed = true;
      },
    };

    getRouteHandler()(nativeRes, nativeReq);

    assert.ok(capturedCtx, 'dispatch must have run synchronously');
    assert.equal(headersAccessed, false, 'nativeReq headers must not be called when req.headers is untouched');
  });

  it('parses query string parameters correctly under native transport', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    appBridge.setLogger(app, { error() {}, warn() {}, debug() {}, info() {}, route() {} });
    appBridge.getPipeline(app).dispatch = (req) => { capturedCtx = { app, request: req }; };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes({ ipText: '10.0.0.15' });
    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/search'; },
      getQuery() { return 'search=term&page=3'; },
      getHeaders() { return {}; },
      forEach() {},
    };

    getRouteHandler()(nativeRes, nativeReq);

    assert.ok(capturedCtx, 'dispatch must run synchronously');
    assert.equal(capturedCtx.request.path, '/search');
    assert.equal(capturedCtx.request.url, '/search?search=term&page=3');
    assert.equal(capturedCtx.request.query.search, 'term');
    assert.equal(capturedCtx.request.query.page, '3');
    assert.equal(capturedCtx.request.page, 3);
  });

  it('handles empty query string under native transport', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    appBridge.setLogger(app, { error() {}, warn() {}, debug() {}, info() {}, route() {} });
    appBridge.getPipeline(app).dispatch = (req) => { capturedCtx = { app, request: req }; };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes({ ipText: '10.0.0.16' });
    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/items'; },
      getQuery() { return ''; },
      getHeaders() { return {}; },
      forEach() {},
    };

    getRouteHandler()(nativeRes, nativeReq);

    assert.ok(capturedCtx, 'dispatch must run synchronously');
    assert.equal(capturedCtx.request.path, '/items');
    assert.equal(capturedCtx.request.url, '/items');
    assert.deepEqual(capturedCtx.request.query, {});
    assert.equal(capturedCtx.request.page, 1);
  });

  it('routes synchronous dispatch exceptions to error handler', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    let handledError = null;
    appBridge.setErrorHandler(app, {
      handle: (err) => {
        handledError = err;
      }
    });
    appBridge.getPipeline(app).dispatch = () => {
      throw new Error('sync explosion');
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes();
    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/fail'; },
      getQuery() { return ''; },
      getHeaders() { return {}; },
      forEach() {},
    };

    getRouteHandler()(nativeRes, nativeReq);
    assert.ok(handledError, 'error handler must receive synchronous exception');
    assert.equal(handledError.message, 'sync explosion');
  });

  it('routes asynchronous rejected promises from dispatch to error handler', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    let handledError = null;
    appBridge.setErrorHandler(app, {
      handle: (err) => {
        handledError = err;
      }
    });
    appBridge.getPipeline(app).dispatch = () => Promise.reject(new Error('async rejection'));

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes();
    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/fail-async'; },
      getQuery() { return ''; },
      getHeaders() { return {}; },
      forEach() {},
    };

    getRouteHandler()(nativeRes, nativeReq);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(handledError, 'error handler must receive rejected promise');
    assert.equal(handledError.message, 'async rejection');
  });

  it('dfws fetch cleans up temporary download files on failure', async () => {
    const fetchScript = fs.readFileSync(path.join(__dirname, '../dfws/fetch.mjs'), 'utf8');
    assert.ok(
      fetchScript.includes('tempFile') && fetchScript.includes('fs.renameSync'),
      'fetch script must use atomic temporary file'
    );
    assert.ok(
      fetchScript.includes('cleanup()') || fetchScript.includes('fs.unlinkSync'),
      'fetch script must clean up on failure'
    );
  });

  it('native redirect preserves query parameters on redirect', async () => {
    let routeHandler = null;
    const fakeMainApp = {
      any() {},
      ws() {},
      listen(_port, cb) { cb({}); },
      close() {}
    };
    const fakeRedirectApp = {
      any(_pattern, handler) { routeHandler = handler; },
      listen(_port, cb) { cb({}); },
      close() {}
    };
    const fakeNative = {
      SSLApp: () => fakeMainApp,
      App: () => fakeRedirectApp,
      SHARED_COMPRESSOR: 0
    };
    const app = new App();
    const transport = new Transport(app, fakeNative, { primary: { key: 'k', cert: 'c' }, redirect: true });
    await transport.listen(443);

    let writtenStatus = null;
    let writtenLocation = null;
    const fakeRes = {
      writeStatus(status) { writtenStatus = status; },
      writeHeader(key, val) { if (key.toLowerCase() === 'location') writtenLocation = val; },
      end() {}
    };
    const fakeReq = {
      getHeader(k) { return k.toLowerCase() === 'host' ? 'example.com' : ''; },
      getUrl() { return '/search'; },
      getQuery() { return 'q=dframework&page=2'; }
    };

    routeHandler(fakeRes, fakeReq);
    assert.equal(writtenStatus, '301 Moved Permanently');
    assert.equal(writtenLocation, 'https://example.com/search?q=dframework&page=2');
  });

  it('websocket upgrade preserves query parameters in upgrade url', async () => {
    let wsOptions = null;
    const fakeNativeApp = {
      any() {},
      ws(_pattern, options) { wsOptions = options; },
      listen(_port, cb) { cb({}); },
      close() {}
    };
    const app = new App();
    const transport = new Transport(app, { App: () => fakeNativeApp, SHARED_COMPRESSOR: 0 });
    await transport.listen(0);

    let upgradedData = null;
    const fakeRes = {
      upgrade(userData) { upgradedData = userData; },
      close() {}
    };
    const fakeReq = {
      getUrl() { return '/ws'; },
      getQuery() { return 'token=secret&v=1'; },
      getHeader(k) { return ''; },
      getHeaders() { return {}; }
    };

    wsOptions.upgrade(fakeRes, fakeReq, {});
    assert.ok(upgradedData);
    assert.equal(upgradedData.url, '/ws?token=secret&v=1');
  });

  it('HEAD request on native transport omits Content-Length and skips gzip', () => {
    const writtenHeaders = {};
    let writtenBody = null;
    const fakeNativeRes = {
      writeStatus() {},
      writeHeader(k, v) { writtenHeaders[k] = v; },
      send(status, headers, body) {
        collectSentHeaders(headers, writtenHeaders);
        writtenBody = body;
      },
      end(body) { writtenBody = body; }
    };
    const app = new App();
    const res = new Response(fakeNativeRes, app);
    res.req = new Request({ method: 'HEAD', url: '/', headers: { 'accept-encoding': 'gzip' } }, app);
    res.send('A'.repeat(3000));

    assert.equal(writtenBody, '');
    assert.equal(writtenHeaders['Content-Length'], undefined);
    assert.equal(writtenHeaders['Content-Encoding'], undefined);
    assert.equal(writtenHeaders['Content-Type'], 'text/html; charset=utf-8');
  });

  it('composes object headers into a single native send with identical wire entries', () => {
    const calls = [];
    const fakeNativeRes = {
      writeStatus() {},
      send(statusStr, headers, body) { calls.push([statusStr, headers, body]); }
    };
    const app = new App();
    const res = new Response(fakeNativeRes, app);
    res.req = new Request({ method: 'GET', url: '/', headers: {} }, app);
    res.set('Access-Control-Allow-Origin', '*');
    res.set('X-Request-Id', 'req-1');
    res.set('X-Multi', ['a', 'b']);
    res.cookie('theme', 'dark');
    res.json({ ok: true });

    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], '');
    assert.equal(typeof calls[0][1], 'string');
    const lines = calls[0][1].split('\r\n');
    const entries = lines.map((line) => {
      const idx = line.indexOf(': ');
      return [line.slice(0, idx).toLowerCase(), line.slice(idx + 2)];
    });
    const byName = new Map(entries);
    assert.equal(byName.get('access-control-allow-origin'), '*');
    assert.equal(byName.get('x-request-id'), 'req-1');
    assert.equal(byName.get('content-type'), 'application/json');
    assert.deepEqual(entries.filter(([name]) => name === 'x-multi').map(([, value]) => value), ['a', 'b']);
    assert.match(byName.get('set-cookie') || '', /^theme=dark/);
    assert.deepEqual(JSON.parse(calls[0][2]), { ok: true });
  });

  it('composed native headers do not leak values across sequential responses', () => {
    const app = new App();
    const run = (requestId) => {
      const sent = [];
      const fakeNativeRes = {
        writeStatus() {},
        send(statusStr, headers, body) { sent.push([statusStr, headers, body]); }
      };
      const res = new Response(fakeNativeRes, app);
      res.req = new Request({ method: 'GET', url: '/', headers: {} }, app);
      res.set('X-Request-Id', requestId);
      res.json({ ok: true });
      assert.equal(sent.length, 1);
      return sent[0][1];
    };

    const first = run('req-aaa');
    const second = run('req-bbb');
    assert.ok(first.includes('X-Request-Id: req-aaa'));
    assert.ok(second.includes('X-Request-Id: req-bbb'));
    assert.ok(!second.includes('req-aaa'));
    assert.ok(!first.endsWith('\r\n'));
    assert.ok(!second.endsWith('\r\n'));
  });

  it('single-call composed send produces exactly one send with the full header block', () => {
    const makeRaw = () => {
      const calls = { send: [], writeStatus: 0 };
      const raw = {
        writeStatus() { calls.writeStatus++; },
        send(statusStr, headers, body) { calls.send.push([statusStr, headers, body]); }
      };
      return { raw, calls };
    };

    const expectedBlock = [
      'X-Content-Type-Options: nosniff',
      'X-Frame-Options: DENY',
      'X-XSS-Protection: 0',
      'Referrer-Policy: strict-origin-when-cross-origin',
      'Access-Control-Allow-Origin: *',
      'Content-Type: application/json'
    ].join('\r\n');

    const okCase = makeRaw();
    const okRes = new Response(okCase.raw, null);
    okRes.req = new Request({ method: 'GET', url: '/', headers: {} }, null);
    okRes.set('Access-Control-Allow-Origin', '*');
    okRes.json({ ok: true });
    assert.deepEqual(okCase.calls.send, [['', expectedBlock, '{"ok":true}']]);
    assert.equal(okCase.calls.writeStatus, 0);

    const teapotCase = makeRaw();
    const teapotRes = new Response(teapotCase.raw, null);
    teapotRes.req = new Request({ method: 'GET', url: '/', headers: {} }, null);
    teapotRes.status(418);
    teapotRes.set('Access-Control-Allow-Origin', '*');
    teapotRes.json({ ok: true });
    assert.deepEqual(teapotCase.calls.send, [["418 I'm a Teapot", expectedBlock, '{"ok":true}']]);
  });

  it('compresses large responses with gzip on native transport and sends compressed body', async () => {
    const writtenHeaders = {};
    let writtenBody = null;
    let sent = false;
    const fakeNativeRes = {
      writeStatus() {},
      writeHeader(k, v) { writtenHeaders[k] = v; },
      send(status, headers, body) {
        collectSentHeaders(headers, writtenHeaders);
        writtenBody = body;
        sent = true;
      },
      end(body) {
        writtenBody = body;
        sent = true;
      }
    };
    const app = new App();
    const res = new Response(fakeNativeRes, app);
    res.req = new Request({ method: 'GET', url: '/', headers: { 'accept-encoding': 'gzip' } }, app);
    res.send('A'.repeat(3000));

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(sent, true);
    assert.ok(writtenBody && writtenBody.length < 3000);
    assert.equal(writtenHeaders['Content-Encoding'], 'gzip');
    assert.equal(writtenHeaders['Vary'], 'Accept-Encoding');
  });

  it('appends Accept-Encoding to existing Vary headers during compression without overwriting', async () => {
    let writtenHeaders = null;
    let sent = false;
    const fakeNativeRes = {
      writeStatus() { return this; },
      writeHeader(key, value) {
        if (!writtenHeaders) writtenHeaders = {};
        writtenHeaders[key] = String(value);
        return this;
      },
      send(_status, headers) {
        writtenHeaders = collectSentHeaders(headers, {});
        sent = true;
      },
      cork(cb) { cb(); },
      end() { sent = true; }
    };
    const app = new App();
    const res = new Response(fakeNativeRes, app);
    res.req = new Request({ method: 'GET', url: '/', headers: { 'accept-encoding': 'gzip' } }, app);
    res.set('Vary', 'Origin');
    res.send('A'.repeat(3000));

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(sent, true);
    assert.equal(writtenHeaders['Vary'], 'Origin, Accept-Encoding');
  });

  it('appends Accept-Encoding to existing array Vary headers during compression without error', async () => {
    let writtenHeaders = null;
    let sent = false;
    const fakeNativeRes = {
      writeStatus() { return this; },
      writeHeader(key, value) {
        if (!writtenHeaders) writtenHeaders = {};
        writtenHeaders[key] = String(value);
        return this;
      },
      send(_status, headers) {
        writtenHeaders = collectSentHeaders(headers, {});
        sent = true;
      },
      cork(cb) { cb(); },
      end() { sent = true; }
    };
    const app = new App();
    const res = new Response(fakeNativeRes, app);
    res.req = new Request({ method: 'GET', url: '/', headers: { 'accept-encoding': 'gzip' } }, app);
    res.set('Vary', ['Origin', 'User-Agent']);
    res.send('A'.repeat(3000));

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(sent, true);
    assert.equal(writtenHeaders['Vary'], 'Origin, User-Agent, Accept-Encoding');
  });

  it('HEAD request on node http transport sets Content-Length and sends no body', () => {
    let writtenStatus = null;
    let writtenHeaders = null;
    let ended = false;
    let endedData = undefined;
    const fakeNodeRes = {
      writeHead(status, headers) {
        writtenStatus = status;
        writtenHeaders = headers;
      },
      end(data) {
        ended = true;
        endedData = data;
      }
    };
    const app = new App();
    const res = new Response(fakeNodeRes, app);
    res.req = new Request({ method: 'HEAD', url: '/', headers: { 'accept-encoding': 'gzip' } }, app);
    res.send('A'.repeat(3000));

    assert.equal(ended, true);
    assert.equal(endedData, undefined);
    assert.equal(writtenStatus, 200);
    assert.equal(writtenHeaders['Content-Length'], '3000');
    assert.equal(writtenHeaders['Content-Encoding'], undefined);
    assert.equal(writtenHeaders['Content-Type'], 'text/html; charset=utf-8');
  });

  it('HEAD request on node http transport omits Content-Length for 204 No Content', () => {
    let writtenStatus = null;
    let writtenHeaders = null;
    let ended = false;
    const fakeNodeRes = {
      writeHead(status, headers) {
        writtenStatus = status;
        writtenHeaders = headers;
      },
      end() {
        ended = true;
      }
    };
    const app = new App();
    const res = new Response(fakeNodeRes, app);
    res.req = new Request({ method: 'HEAD', url: '/', headers: {} }, app);
    res.status(204).send('');

    assert.equal(ended, true);
    assert.equal(writtenStatus, 204);
    assert.equal(writtenHeaders['Content-Length'], undefined);
  });

  it('terminates process with exit code 1 on non uws uncaught exception', () => {
    const script = `
      import NativeTransport from './core/transports/NativeTransport.js';
      import { getTransportState } from './core/support/RuntimeState.js';
      const fakeApp = {
        logger: { debug: () => {}, error: () => {} },
        registerCleanup: () => {},
        socketRouter: { wss: null }
      };
      const fakeTransport = {};
      const transportState = getTransportState(fakeTransport);
      transportState.app = fakeApp;
      transportState.nativeModule = {
        App: () => ({
          any: () => {},
          ws: () => {},
          listen: (_port, cb) => cb({})
        }),
        SHARED_COMPRESSOR: 0
      };
      const nt = new NativeTransport(fakeTransport);
      await nt.listen(0);
      process.emit('uncaughtException', new Error('fatal app crash'));
    `;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8'
    });
    assert.equal(res.status, 1);
  });

  it('terminates on uws prefixed uncaught exception instead of demoting it to debug', () => {
    const script = `
      import App from './core/App.js';
      import NativeTransport from './core/transports/NativeTransport.js';
      import { getTransportState } from './core/support/RuntimeState.js';
      const fakeApp = new App({ enableWatcher: false, enableQueue: false, logger: { debug: () => {}, error: () => {} } });
      const fakeTransport = {};
      const transportState = getTransportState(fakeTransport);
      transportState.app = fakeApp;
      transportState.nativeModule = {
        App: () => ({
          any: () => {},
          ws: () => {},
          listen: (_port, cb) => cb({})
        }),
        SHARED_COMPRESSOR: 0
      };
      const nt = new NativeTransport(fakeTransport);
      await nt.listen(0);
      process.emit('uncaughtException', new Error('uWS.HttpResponse.end: invalid handle'));
      await fakeApp.close();
      process.exit(0);
    `;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: path.join(__dirname, '..'),
      encoding: 'utf8'
    });
    assert.equal(res.status, 1);
  });

  it('rejects with DiagnosticError when native transport fails to listen', async () => {
    const fakeApp = new App({ enableWatcher: false, enableQueue: false, logger: { debug: () => {}, error: () => {} } });
    const fakeTransport = {};
    const transportState = getTransportState(fakeTransport);
    transportState.app = fakeApp;
    transportState.nativeModule = {
      App: () => ({
        any: () => {},
        ws: () => {},
        listen: (_port, cb) => cb(null)
      }),
      SHARED_COMPRESSOR: 0
    };
    const NativeTransport = (await import('../core/transports/NativeTransport.js')).default;
    const DiagnosticError = (await import('../core/diagnostics/DiagnosticError.js')).default;
    try {
      const nt = new NativeTransport(fakeTransport);
      await assert.rejects(
        () => nt.listen(8080),
        (err) => err instanceof DiagnosticError && err.message.includes('failed to listen on port 8080') && err.tip.includes('already in use')
      );
    } finally {
      await fakeApp.close();
    }
  });

  it('skips native onAborted registration when synchronous dispatch ends the response immediately', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    appBridge.setLogger(app, { error() {}, warn() {}, debug() {}, info() {}, route() {} });
    appBridge.getPipeline(app).dispatch = (_req, res) => {
      res.json({ ok: true });
      return true;
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    let abortCalls = 0;
    const nativeRes = {
      ...buildNativeRes(),
      send() {},
      onAborted() { abortCalls++; }
    };
    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/sync-json'; },
      getQuery() { return ''; },
      getHeaders() { return {}; },
      forEach() {},
    };

    getRouteHandler()(nativeRes, nativeReq, 'GET', '/sync-json', '');
    assert.equal(abortCalls, 0);
  });

  it('preserves accept headers for deferred abort(404) in synchronous native dispatch', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App({ enableWatcher: false, enableQueue: false, env: 'production' });
    appBridge.setLogger(app, { error() {}, warn() {}, debug() {}, info() {}, route() {} });
    appBridge.getPipeline(app).dispatch = (_req, res) => {
      res.abort(404);
      return true;
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    let reqActive = true;
    let sentBody = null;
    const nativeRes = {
      ...buildNativeRes(),
      send(_status, _headers, body) {
        sentBody = body;
      },
      onAborted() {}
    };
    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/missing'; },
      getQuery() { return ''; },
      forEach(cb) {
        if (!reqActive) return;
        cb('accept', 'application/json');
        cb('host', 'localhost');
      }
    };

    try {
      getRouteHandler()(nativeRes, nativeReq, 'GET', '/missing', '');
      reqActive = false;
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setTimeout(resolve, 25));

      assert.deepEqual(JSON.parse(sentBody), { error: 'Not Found', status: 404 });
    } finally {
      await app.close();
    }
  });
});