/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'module';
import fs from 'fs';
import path from 'path';
import os from 'os';
import Config from '../core/support/Config.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import Transport from '../core/Transport.js';
import App from '../core/App.js';
import {
  appBridge,
  ctxBridge,
  getActiveApp,
  reqBridge,
  resBridge,
  retainUploadedFile
} from './_internals.js';

afterEach(async () => {
  const active = getActiveApp();
  if (active) {
    try { await active.close(); } catch {}
  }
});

const require = createRequire(import.meta.url);

function applySentHeaders(target, headers) {
  if (typeof headers === 'string' && headers.indexOf('\r\n') !== -1) {
    for (const line of headers.split('\r\n')) {
      const idx = line.indexOf(': ');
      if (idx > 0) target[line.slice(0, idx)] = line.slice(idx + 2);
    }
  } else if (typeof headers === 'string') {
    target['Content-Type'] = headers;
  } else if (headers) {
    for (const k of Object.keys(headers)) {
      const v = headers[k];
      target[k] = Array.isArray(v) ? v.join(', ') : v;
    }
  }
  return target;
}

function buildNativeModule() {
  let routeHandler = null;

  const nativeApp = {
    any(_path, handler) { routeHandler = handler; },
    ws() { },
    listen(_port, cb) { cb({}); },
    close() { }
  };

  return {
    nativeApp,
    fakeNative: { App: () => nativeApp, SHARED_COMPRESSOR: 0, us_listen_socket_close: () => { } },
    getRouteHandler: () => routeHandler
  };
}

function buildNativeReq({ method = 'POST', url = '/upload', headers = {} } = {}) {
  const headerKeys = Object.keys(headers);
  let onDataCb = null;
  let onAbortedCb = null;

  return {
    _method: method,
    _url: url,
    _headerKeys: headerKeys,
    _headers: headers,
    getMethod() { return this._method; },
    getUrl() { return this._url; },
    getHeader(k) { return this._headers[String(k).toLowerCase()]; },
    forEach(cb) { for (const k of this._headerKeys) cb(k, this._headers[k]); },
    getRemoteAddressAsText() { return new TextEncoder().encode('127.0.0.1'); },
    onData(cb) { onDataCb = cb; },
    onAborted(cb) { onAbortedCb = cb; },
    _emitData(chunk, isLast) { if (onDataCb) onDataCb(chunk, isLast); },
    _emitAborted() { if (onAbortedCb) onAbortedCb(); }
  };
}

function buildNativeRes() {
  return {
    _writes: 0,
    _onDataCb: null,
    cork(fn) { fn(); },
    send(statusStr, headerPairs, body) {
      this._writes++;
      this._statusWritten = statusStr ? true : this._statusWritten;
      this._headers = this._headers || {};
      for (let i = 0; i < headerPairs.length; i += 2) {
        this._headers[headerPairs[i]] = headerPairs[i + 1];
      }
      this._body = body;
      this._ended = true;
    },
    writeStatus() { this._writes++; this._statusWritten = true; },
    writeHeader() { this._writes++; },
    end() { this._writes++; this._ended = true; },
    close() { this._closed = true; },
    onAborted(cb) { this._onAborted = cb; },
    onData(cb) { this._onDataCb = cb; },
    _emitData(chunk, isLast) { if (this._onDataCb) this._onDataCb(chunk, isLast); },
    _emitAborted() { if (this._onAborted) this._onAborted(); },
    upgrade() { }
  };
}

async function setupNativeRequest({ headers = { 'content-type': 'multipart/form-data; boundary=AaB03x' }, method = 'POST', url = '/upload', maxBodySize = 1, maxUploadSize = 50 } = {}) {
  const { fakeNative, getRouteHandler } = buildNativeModule();
  Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory', maxBodySize, maxUploadSize });
  const app = new App();
  let capturedReq = null;
  let capturedRes = null;
  appBridge.getPipeline(app).dispatch = (req, res) => {
    capturedReq = req;
    capturedRes = res;
    return true;
  };
  const transport = new Transport(app, fakeNative);
  await transport.listen(0);
  const nativeRes = buildNativeRes();
  const nativeReq = buildNativeReq({ method, url, headers });
  getRouteHandler()(nativeRes, nativeReq);
  return { app, req: capturedReq, res: capturedRes, nativeRes, nativeReq };
}

describe('Request body parsing on native transport', () => {
  beforeEach(() => {
    Config.register('app', { env: 'production', debug: false, maxBodySize: 1, maxUploadSize: 50 });
  });

  it('parses multipart body when transport is intact', async () => {
    const { req, nativeRes } = await setupNativeRequest();
    const parsePromise = reqBridge.ensureBodyParsed(req);
    const body = Buffer.concat([
      Buffer.from('--AaB03x\r\n'),
      Buffer.from('Content-Disposition: form-data; name="file"; filename="x.webp"\r\n'),
      Buffer.from('Content-Type: image/webp\r\n\r\n'),
      Buffer.from('webp-bytes'),
      Buffer.from('\r\n--AaB03x--\r\n')
    ]);
    nativeRes._emitData(body, true);
    await parsePromise;

    assert.ok(req.files, 'files should be populated');
    assert.ok(req.files.file, 'file key should exist');
    assert.equal(req.files.file[0].originalFilename, 'x.webp');
    assert.equal(req.hasFile('file'), true);
    assert.equal(req.hasFile('missing'), false);
    assert.equal(req.file('file').originalFilename, 'x.webp');
    assert.equal(req.file('missing'), null);
  });

  it('rejects with Request body too large when transport flagged overSize', async () => {
    const { req, nativeRes } = await setupNativeRequest({ maxUploadSize: '1' });
    const parsePromise = reqBridge.ensureBodyParsed(req);
    nativeRes._emitData(Buffer.alloc(2 * 1024 * 1024), false);

    await assert.rejects(
      parsePromise,
      /request body too large/
    );
  });

  it('does not attempt multipart parse when overSize is set', async () => {
    const { req, nativeRes } = await setupNativeRequest({ maxUploadSize: '1' });
    const parsePromise = reqBridge.ensureBodyParsed(req);
    nativeRes._emitData(Buffer.alloc(2 * 1024 * 1024), false);

    try {
      await parsePromise;
    } catch { }

    assert.equal(req.files, undefined, 'files must not be set on truncated body');
  });

  it('parses JSON body via the native transport path', async () => {
    const { req, nativeRes } = await setupNativeRequest({ headers: { 'content-type': 'application/json' } });
    nativeRes._emitData(Buffer.from('{"hello":"world"}'), true);

    await reqBridge.ensureBodyParsed(req);
    assert.deepEqual(req.body, { hello: 'world' });
  });

  it('does not attach body handling for get requests even when a body is announced', async () => {
    // perf decision measured in the fix brief: header probes on every get cost more than the stream parity they bought
    const { req, nativeRes } = await setupNativeRequest({
      method: 'GET',
      headers: { 'content-type': 'application/json', 'content-length': '7' }
    });
    assert.equal(nativeRes._onDataCb, null);
    assert.equal(ctxBridge.getBodyChunks(reqBridge.transportOf(req)), null);
  });

  it('parses urlencoded body via the native transport path', async () => {
    const { req, nativeRes } = await setupNativeRequest({ headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    nativeRes._emitData(Buffer.from('foo=bar&baz=qux&n=1'), true);

    await reqBridge.ensureBodyParsed(req);
    assert.equal(req.body.foo, 'bar');
    assert.equal(req.body.baz, 'qux');
    assert.equal(req.body.n, '1');
  });

  it('chunk buffers must not share memory with the source ArrayBuffer', () => {
    const payload = '{"hello":"world"}';
    const nativeAb = new ArrayBuffer(payload.length);
    const nativeView = new Uint8Array(nativeAb);
    for (let i = 0; i < payload.length; i++) nativeView[i] = payload.charCodeAt(i);

    const wrappedBuf = Buffer.from(new Uint8Array(nativeAb));
    assert.notEqual(wrappedBuf.buffer, nativeAb, 'wrapped buffer must own its own ArrayBuffer');
    assert.equal(wrappedBuf.length, payload.length, 'wrapped buffer length must equal payload length');
    assert.equal(wrappedBuf.toString(), payload, 'wrapped buffer must contain the payload bytes');
  });
});

describe('Response native write guards', () => {
  let response;
  let rawRes;
  let nativeRes;
  let app;

  beforeEach(async () => {
    process.stderr.write = () => true;
    const setup = await setupNativeRequest({ headers: { 'content-type': 'application/json' }, maxBodySize: 1 });
    app = setup.app;
    nativeRes = setup.nativeRes;
    rawRes = {
      cork(fn) { fn.call(this); },
      send(statusStr, headers, body) {
        this._status = statusStr || this._status;
        this._headers = applySentHeaders(this._headers || {}, headers);
        this._ended = body;
      },
      writeStatus(s) { this._status = s; },
      writeHeader(k, v) {
        this._headers = this._headers || {};
        this._headers[k] = String(v);
      },
      end(b) { this._ended = b || Buffer.alloc(0); },
    };
    response = new Response(rawRes, app);
    response.req = setup.req;
  });

  it('writes JSON when transport is intact', () => {
    response.json({ ok: true });
    assert.ok(!rawRes._status || rawRes._status === '200', 'status resolves to 200 either explicitly or via default');
    assert.equal(JSON.parse(rawRes._ended.toString()).ok, true);
  });

  it('does not write JSON when transport is aborted', () => {
    nativeRes._emitAborted();
    response.json({ ok: true });
    assert.equal(rawRes._status, undefined);
    assert.equal(rawRes._ended, undefined);
    assert.equal(resBridge.isSent(response), true);
  });

  it('writes the 413 JSON response with connection close when transport is overSize', () => {
    nativeRes._emitData(Buffer.alloc(1024 * 1024 + 1, 65), false);
    response.status(413).json({ error: 'request body too large' });
    assert.match(rawRes._status, /^413/);
    assert.equal(rawRes._headers['Connection'], 'close');
    assert.equal(JSON.parse(rawRes._ended.toString()).error, 'request body too large');
    assert.equal(resBridge.isSent(response), true);
  });

  it('writes JSON via native send() when _headers is mutated via res.set()', () => {
    response.set('x-custom', 'y').json({ ok: true });
    assert.equal(rawRes._headers['x-custom'], 'y');
    assert.equal(rawRes._headers['Content-Type'], 'application/json');
    assert.equal(JSON.parse(rawRes._ended.toString()).ok, true);
    assert.equal(resBridge.isSent(response), true);
  });

  it('does not write via send() when transport is aborted', () => {
    nativeRes._emitAborted();
    response.send('hello');
    assert.equal(rawRes._status, undefined);
    assert.equal(rawRes._ended, undefined);
  });

  it('does not invoke stream cork when transport is aborted', async () => {
    let wroteHeaders = 0;
    nativeRes._emitAborted();
    rawRes.writeHeader = function () { wroteHeaders++; };
    rawRes.writeStatus = function () { wroteHeaders++; };

    await response.stream(async (write, close) => {
      await write('chunk');
      close();
    });
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    assert.equal(wroteHeaders, 0);
    assert.equal(resBridge.isSent(response), true);
  });
});

describe('Transport native size limits', () => {

  async function newApp() {
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory' });
    const app = new App();
    return app;
  }

  it('uses 50MB default for multipart when app.maxBodySize is unset', async () => {
    const { fakeNative, nativeApp, getRouteHandler } = buildNativeModule();
    const app = await newApp();
    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes();
    const nativeReq = buildNativeReq({
      headers: { 'content-type': 'multipart/form-data; boundary=AaB03x' }
    });

    getRouteHandler()(nativeRes, nativeReq);

    const safe = Buffer.alloc(1024 * 1024);
    for (let i = 0; i < 48; i++) {
      nativeRes._emitData(safe, false);
    }

    assert.equal(nativeRes._closed, undefined, 'should still be open at 48MB total');

    nativeRes._emitData(safe, false);
    nativeRes._emitData(safe, false);
    nativeRes._emitData(safe, false);

    assert.equal(nativeRes._closed, undefined, 'oversize must not kill the socket before the 413 response');
    await app.close();
  });

  it('does not kill native res when body exceeds configured maxUploadSize', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory', maxUploadSize: 1 });
    const app = new App();
    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes();
    const nativeReq = buildNativeReq({
      headers: { 'content-type': 'multipart/form-data; boundary=AaB03x' }
    });

    getRouteHandler()(nativeRes, nativeReq);

    const smallOk = Buffer.alloc(512 * 1024);
    nativeRes._emitData(smallOk, false);
    assert.equal(nativeRes._closed, undefined);

    const overflowChunk = Buffer.alloc(600 * 1024);
    nativeRes._emitData(overflowChunk, true);

    await new Promise((r) => setImmediate(r));

    assert.equal(nativeRes._closed, undefined, 'native res must stay open so the 413 response can be sent');
    await app.close();
  });

  it('does not retain overflow chunk or prior chunks in memory on overflow', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory', maxBodySize: 1 });
    const app = new App();

    let capturedCtx = null;
    const origDispatch = appBridge.getPipeline(app).dispatch.bind(appBridge.getPipeline(app));
    appBridge.getPipeline(app).dispatch = (req, res) => {
      capturedCtx = reqBridge.transportOf(req);
      return origDispatch(req, res);
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes();
    const nativeReq = buildNativeReq({
      headers: { 'content-type': 'application/json' }
    });

    getRouteHandler()(nativeRes, nativeReq);

    const tinyOk = Buffer.alloc(256 * 1024);
    nativeRes._emitData(tinyOk, false);
    nativeRes._emitData(tinyOk, false);
    nativeRes._emitData(tinyOk, false);
    nativeRes._emitData(tinyOk, false);
    assert.equal(nativeRes._closed, undefined);

    const overflowChunk = Buffer.alloc(256 * 1024);
    nativeRes._emitData(overflowChunk, false);

    await new Promise((r) => setImmediate(r));

    assert.equal(nativeRes._closed, undefined);

    assert.ok(capturedCtx, 'transport ctx must be captured via dispatch');
    assert.equal(ctxBridge.isOverSize(capturedCtx), true);
    assert.equal(ctxBridge.getBodyChunks(capturedCtx), null, 'overflow path must release all body chunks (no leak)');
    await app.close();
  });

  it('slow drip of many small overflow chunks leaves zero buffered memory', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory', maxBodySize: 1 });
    const app = new App();

    let capturedCtx = null;
    const origDispatch = appBridge.getPipeline(app).dispatch.bind(appBridge.getPipeline(app));
    appBridge.getPipeline(app).dispatch = (req, res) => {
      capturedCtx = reqBridge.transportOf(req);
      return origDispatch(req, res);
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes();
    const nativeReq = buildNativeReq({
      headers: { 'content-type': 'application/json' }
    });

    getRouteHandler()(nativeRes, nativeReq);

    const small = Buffer.alloc(64 * 1024);
    for (let i = 0; i < 20; i++) {
      nativeRes._emitData(small, false);
    }

    await new Promise((r) => setImmediate(r));

    assert.equal(nativeRes._closed, undefined, 'must not kill the socket after the first chunk crosses the limit');
    assert.ok(capturedCtx, 'transport ctx must be captured');
    assert.equal(ctxBridge.isOverSize(capturedCtx), true);
    assert.equal(ctxBridge.getBodyChunks(capturedCtx), null, 'slow drip overflow must leave zero buffered chunks');
    await app.close();
  });

  it('preserves body chunks when the request stays within the limit', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory', maxBodySize: 1 });
    const app = new App();

    let capturedCtx = null;
    const origDispatch = appBridge.getPipeline(app).dispatch.bind(appBridge.getPipeline(app));
    appBridge.getPipeline(app).dispatch = (req, res) => {
      capturedCtx = reqBridge.transportOf(req);
      return origDispatch(req, res);
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes();
    const nativeReq = buildNativeReq({
      headers: { 'content-type': 'application/json' }
    });

    getRouteHandler()(nativeRes, nativeReq);

    const chunk = Buffer.from('{"ok":true}');
    nativeRes._emitData(chunk, true);

    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    assert.ok(capturedCtx, 'transport ctx must be captured');
    assert.equal(ctxBridge.isOverSize(capturedCtx), false);
    assert.ok(Array.isArray(ctxBridge.getBodyChunks(capturedCtx)), 'in-limit body must keep chunk array intact');
    assert.equal(ctxBridge.getBodyChunks(capturedCtx).length, 1);
    await app.close();
  });

  it('streams multipart uploads directly without buffering body chunks in memory', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory', maxUploadSize: '10' });
    const app = new App();

    let capturedReq = null;
    const origDispatch = appBridge.getPipeline(app).dispatch.bind(appBridge.getPipeline(app));
    appBridge.getPipeline(app).dispatch = (req, res) => {
      capturedReq = req;
      return origDispatch(req, res);
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const boundary = '----Boundary12345';
    const nativeRes = buildNativeRes();
    const nativeReq = buildNativeReq({
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }
    });

    getRouteHandler()(nativeRes, nativeReq);

    assert.ok(capturedReq, 'request must be dispatched');
    assert.equal(ctxBridge.getBodyChunks(reqBridge.transportOf(capturedReq)), null, 'multipart requests must not allocate bodyChunks array');
    assert.ok(ctxBridge.getBodyStream(reqBridge.transportOf(capturedReq)), 'bodyStream must be initialized immediately');

    const stream = capturedReq.createReadableStream();
    assert.equal(stream, ctxBridge.getBodyStream(reqBridge.transportOf(capturedReq)), 'createReadableStream must return bodyStream');

    const parsePromise = reqBridge.ensureBodyParsed(capturedReq);

    const chunk1 = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="title"\r\n\r\nhello-world\r\n`);
    const chunk2 = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="avatar"; filename="avatar.png"\r\nContent-Type: image/png\r\n\r\n`);
    const chunk3 = Buffer.from('fake-png-binary-data');
    const chunk4 = Buffer.from(`\r\n--${boundary}--\r\n`);

    nativeRes._emitData(chunk1, false);
    nativeRes._emitData(chunk2, false);
    nativeRes._emitData(chunk3, false);
    nativeRes._emitData(chunk4, true);

    await parsePromise;

    assert.equal(capturedReq.body.title, 'hello-world');
    assert.ok(capturedReq.files, 'files must be populated');
    assert.ok(capturedReq.files.avatar, 'avatar file must exist');
    assert.equal(capturedReq.files.avatar[0].originalFilename, 'avatar.png');

    await app.close();
  });

  it('destroys bodyStream and rejects parse promise when live stream exceeds limit', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory', maxUploadSize: '1' });
    const app = new App();

    let capturedReq = null;
    const origDispatch = appBridge.getPipeline(app).dispatch.bind(appBridge.getPipeline(app));
    appBridge.getPipeline(app).dispatch = (req, res) => {
      capturedReq = req;
      return origDispatch(req, res);
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const boundary = '----Boundary12345';
    const nativeRes = buildNativeRes();
    const nativeReq = buildNativeReq({
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }
    });

    getRouteHandler()(nativeRes, nativeReq);

    const parsePromise = reqBridge.ensureBodyParsed(capturedReq);

    const overflowChunk = Buffer.alloc(2 * 1024 * 1024);
    nativeRes._emitData(overflowChunk, false);

    assert.equal(nativeRes._closed, undefined);
    assert.equal(ctxBridge.isOverSize(reqBridge.transportOf(capturedReq)), true);

    await assert.rejects(parsePromise, (err) => err.status === 413 && /request body too large/.test(err.message));
    await app.close();
  });

  it('destroys bodyStream when native socket is aborted', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory' });
    const app = new App();

    let capturedReq = null;
    const origDispatch = appBridge.getPipeline(app).dispatch.bind(appBridge.getPipeline(app));
    appBridge.getPipeline(app).dispatch = (req, res) => {
      capturedReq = req;
      return origDispatch(req, res);
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const boundary = '----Boundary12345';
    const nativeRes = buildNativeRes();
    const nativeReq = buildNativeReq({
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }
    });

    getRouteHandler()(nativeRes, nativeReq);

    const stream = capturedReq.createReadableStream();
    let streamDestroyed = false;
    stream.on('close', () => { streamDestroyed = true; });

    nativeRes._emitAborted();

    assert.equal(ctxBridge.isAborted(reqBridge.transportOf(capturedReq)), true);
    assert.equal(stream.destroyed, true);
    await app.close();
  });

  it('createReadableStream supports non multipart native requests and node fallback', async () => {
    const setup = await setupNativeRequest({ headers: { 'content-type': 'application/json' } });
    const jsonStream = setup.req.createReadableStream();
    setup.nativeRes._emitData(Buffer.from('{"ok":true}'), true);
    assert.ok(jsonStream, 'must return readable stream for native non multipart');

    const chunks = [];
    for await (const chunk of jsonStream) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString(), '{"ok":true}');

    const fakeNodeReq = { headers: { 'content-type': 'text/plain' }, on() { } };
    const nodeReq = new Request(fakeNodeReq, { sessionStore: { find: async () => null } });
    assert.equal(nodeReq.createReadableStream(), fakeNodeReq);
  });

  it('handles mixed case and whitespace in multipart content-type headers', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory', maxBodySize: 1, maxUploadSize: 50 });
    const app = new App();

    let capturedReq = null;
    const origDispatch = appBridge.getPipeline(app).dispatch.bind(appBridge.getPipeline(app));
    appBridge.getPipeline(app).dispatch = (req, res) => {
      capturedReq = req;
      return origDispatch(req, res);
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const boundary = '----BoundaryMixedCase';
    const nativeRes = buildNativeRes();
    const nativeReq = buildNativeReq({
      headers: { 'content-type': `Multipart/Form-Data ; boundary=${boundary}` }
    });

    getRouteHandler()(nativeRes, nativeReq);

    assert.ok(capturedReq, 'request must be dispatched');
    assert.equal(ctxBridge.getBodyChunks(reqBridge.transportOf(capturedReq)), null, 'multipart requests must not allocate bodyChunks array');
    assert.ok(ctxBridge.getBodyStream(reqBridge.transportOf(capturedReq)), 'bodyStream must be initialized immediately');

    const parsePromise = reqBridge.ensureBodyParsed(capturedReq);

    const chunk1 = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="field"\r\n\r\nvalue\r\n--${boundary}--\r\n`);
    nativeRes._emitData(chunk1, true);

    await parsePromise;

    assert.equal(capturedReq.body.field, 'value');
    await app.close();
  });

  it('allows multipart uploads up to maxUploadSize when maxBodySize is 1MB', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory', maxBodySize: 1, maxUploadSize: 10 });
    const app = new App();

    let capturedReq = null;
    const origDispatch = appBridge.getPipeline(app).dispatch.bind(appBridge.getPipeline(app));
    appBridge.getPipeline(app).dispatch = (req, res) => {
      capturedReq = req;
      return origDispatch(req, res);
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const boundary = '----BoundaryLargeUpload';
    const nativeRes = buildNativeRes();
    const nativeReq = buildNativeReq({
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` }
    });

    getRouteHandler()(nativeRes, nativeReq);

    const parsePromise = reqBridge.ensureBodyParsed(capturedReq);

    const headerChunk = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="large.bin"\r\nContent-Type: application/octet-stream\r\n\r\n`);
    const payloadChunk = Buffer.alloc(2 * 1024 * 1024, 0x61);
    const footerChunk = Buffer.from(`\r\n--${boundary}--\r\n`);

    nativeRes._emitData(headerChunk, false);
    nativeRes._emitData(payloadChunk, false);
    nativeRes._emitData(footerChunk, true);

    await parsePromise;

    assert.ok(capturedReq.files.file, 'file must exist');
    assert.equal(capturedReq.files.file[0].size, 2 * 1024 * 1024);
    assert.equal(nativeRes._closed, undefined, 'must not close under 10MB upload limit even when maxBodySize is 1MB');
    await app.close();
  });

  it('parses multipart uploads via node fallback transport', async () => {
    const { Readable } = require('stream');
    const boundary = '----NodeBoundary123';
    const payload = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="username"\r\n\r\nsatou\r\n--${boundary}--\r\n`);

    const fakeIncomingMessage = new Readable({
      read() {
        this.push(payload);
        this.push(null);
      }
    });
    fakeIncomingMessage.headers = {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'content-length': String(payload.length)
    };

    const req = new Request(fakeIncomingMessage, { sessionStore: { find: async () => null } });
    await reqBridge.ensureBodyParsed(req);

    assert.equal(req.body.username, 'satou');
  });

  it('cleans up multipart temp files on response completion', async () => {
    const tmpFile = path.join(os.tmpdir(), `dfw-test-temp-${Date.now()}.tmp`);
    fs.writeFileSync(tmpFile, 'temporary data');
    assert.ok(fs.existsSync(tmpFile));

    const req = new Request({ method: 'POST', url: '/upload', headers: {} }, null);
    req.files = {
      avatar: [{ path: tmpFile, originalFilename: 'avatar.png' }]
    };

    const res = new Response(null);
    res.req = req;
    req.res = res;
    resBridge.markSent(res);

    const deadline = Date.now() + 5000;
    while (fs.existsSync(tmpFile) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(fs.existsSync(tmpFile), false);
  });

  it('preserves retained multipart temp files on response completion', () => {
    const tmpFile = path.join(os.tmpdir(), `dfw-test-temp-retain-${Date.now()}.tmp`);
    fs.writeFileSync(tmpFile, 'temporary data');
    assert.ok(fs.existsSync(tmpFile));

    const req = new Request({ method: 'POST', url: '/upload', headers: {} }, null);
    const fileObj = { path: tmpFile, originalFilename: 'avatar.png' };
    fileObj.retain = function () { retainUploadedFile(this); return this; };
    req.files = { avatar: [fileObj] };

    fileObj.retain();

    const res = new Response(null);
    res.req = req;
    req.res = res;
    resBridge.markSent(res);

    assert.equal(fs.existsSync(tmpFile), true);
    try { fs.unlinkSync(tmpFile); } catch {}
  });

  it('streams non multipart native body chunks asynchronously via createReadableStream', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory', maxBodySize: 1 });
    const app = new App();

    let streamPromise = null;
    appBridge.getPipeline(app).dispatch = (req) => {
      const stream = req.createReadableStream();
      streamPromise = (async () => {
        const chunks = [];
        for await (const chunk of stream) chunks.push(chunk);
        return Buffer.concat(chunks).toString('utf8');
      })();
      return streamPromise;
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes();
    const nativeReq = buildNativeReq({
      method: 'post',
      url: '/webhook',
      headers: { 'content-type': 'application/json' }
    });

    getRouteHandler()(nativeRes, nativeReq);

    nativeRes._emitData(Buffer.from('{"event":'), false);
    await new Promise(r => setImmediate(r));
    nativeRes._emitData(Buffer.from('"paid"}'), true);

    const received = await streamPromise;
    assert.equal(received, '{"event":"paid"}');
    await app.close();
  });

  it('returns buffered non multipart payload when createReadableStream is called after onData completes', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory', maxBodySize: 1 });
    const app = new App();

    let capturedReq = null;
    appBridge.getPipeline(app).dispatch = (req) => {
      capturedReq = req;
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes();
    const nativeReq = buildNativeReq({
      method: 'post',
      url: '/webhook',
      headers: { 'content-type': 'application/json' }
    });

    getRouteHandler()(nativeRes, nativeReq);
    nativeRes._emitData(Buffer.from('{"ok":true}'), true);
    await ctxBridge.getBodyPromise(reqBridge.transportOf(capturedReq));

    const stream = capturedReq.createReadableStream();
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    assert.equal(Buffer.concat(chunks).toString('utf8'), '{"ok":true}');
    await app.close();
  });

  it('destroys live non multipart stream on client abort or oversize body', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory', maxBodySize: 1 });
    const app = new App();

    let activeStream = null;
    appBridge.getPipeline(app).dispatch = (req) => {
      activeStream = req.createReadableStream();
    };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const abortRes = buildNativeRes();
    const abortReq = buildNativeReq({
      method: 'post',
      url: '/webhook',
      headers: { 'content-type': 'application/json' }
    });
    getRouteHandler()(abortRes, abortReq);
    abortRes._emitData(Buffer.from('part'), false);
    abortRes._emitAborted();
    assert.equal(activeStream.destroyed, true);

    const oversizeRes = buildNativeRes();
    const oversizeReq = buildNativeReq({
      method: 'post',
      url: '/webhook',
      headers: { 'content-type': 'application/json' }
    });
    getRouteHandler()(oversizeRes, oversizeReq);
    oversizeRes._emitData(Buffer.alloc(1024 * 1024 + 1, 65), true);
    assert.equal(activeStream.destroyed, true);

    await app.close();
  });
});

describe('NativeTransport lifecycle guards', () => {
  it('removes the uncaughtException handler on wrapper close and on listen failure', async () => {
    const baseline = process.listenerCount('uncaughtException');
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory' });
    const { fakeNative } = buildNativeModule();
    const app = new App();
    const transport = new Transport(app, fakeNative);
    const handle = await transport.listen(0);
    assert.equal(process.listenerCount('uncaughtException'), baseline + 1);
    await handle.close();
    assert.equal(process.listenerCount('uncaughtException'), baseline);
    await app.close();

    const failingNative = {
      App: () => ({ any() { }, ws() { }, listen(_port, cb) { cb(null); }, close() { } }),
      SHARED_COMPRESSOR: 0
    };
    const failingApp = new App();
    const failingTransport = new Transport(failingApp, failingNative);
    await assert.rejects(() => failingTransport.listen(0), /failed to listen/);
    assert.equal(process.listenerCount('uncaughtException'), baseline);
    await failingApp.close();
  });

  it('native close times out closeAsync and falls back to sync close', async () => {
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory' });
    let syncClosed = 0;
    const hangingApp = {
      any() { },
      ws() { },
      listen(_port, cb) { cb({}); },
      close() { syncClosed++; },
      closeAsync(_cb) { }
    };
    const hangingNative = { App: () => hangingApp, SHARED_COMPRESSOR: 0 };
    const app = new App();
    const transport = new Transport(app, hangingNative);
    const handle = await transport.listen(0);
    const started = Date.now();
    await handle.close();
    assert.ok(Date.now() - started < 5000, 'close must settle through the timeout fallback');
    assert.equal(syncClosed, 1);
    await app.close();

    let errorSyncClosed = 0;
    const errorApp = {
      any() { },
      ws() { },
      listen(_port, cb) { cb({}); },
      close() { errorSyncClosed++; },
      closeAsync(cb) { cb(new Error('close boom')); }
    };
    const errorNative = { App: () => errorApp, SHARED_COMPRESSOR: 0 };
    const errorTransportApp = new App();
    const warnings = [];
    errorTransportApp.logger.warn = (message) => { warnings.push(message); };
    const errorTransport = new Transport(errorTransportApp, errorNative);
    const errorHandle = await errorTransport.listen(0);
    await errorHandle.close();
    assert.equal(errorSyncClosed, 1);
    assert.ok(warnings.some((message) => message.includes('closeAsync')));
    await errorTransportApp.close();
  });

  it('closes a late redirect listener when the main server already closed', async () => {
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory' });
    let redirectCallback = null;
    let redirectCloseCount = 0;
    const mainApp = {
      any() { },
      ws() { },
      listen(_port, cb) { cb({}); },
      close() { }
    };
    const redirectApp = {
      any() { },
      listen(_port, cb) { redirectCallback = cb; },
      close() { redirectCloseCount++; }
    };
    const fakeNative = {
      App: () => redirectApp,
      SSLApp: () => mainApp,
      SHARED_COMPRESSOR: 0
    };
    const tlsOptions = {
      primary: { domain: '127.0.0.1', cert: 'cert.pem', key: 'key.pem', ca: null },
      additional: [],
      redirect: true
    };
    const app = new App();
    const transport = new Transport(app, fakeNative, tlsOptions);
    const handle = await transport.listen(0);
    assert.ok(redirectCallback, 'redirect listen callback must be pending');
    await handle.close();
    assert.equal(redirectCloseCount, 0);
    redirectCallback({});
    assert.equal(redirectCloseCount, 1);
    await app.close();
    assert.equal(redirectCloseCount, 1);
  });
});

