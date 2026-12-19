/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Config from '../core/support/Config.js';
import Transport from '../core/Transport.js';
import App from '../core/App.js';
import { appBridge } from './_internals.js';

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

describe('Transport native IP lazy resolution', () => {
  let capturedCtx = null;

  beforeEach(() => {
    Config.register('app', { env: 'production', debug: false, shield: false, sessionDriver: 'memory', maxBodySize: 1, maxUploadSize: 50 });
  });

  afterEach(async () => {
    if (capturedCtx?.app) {
      try { await capturedCtx.app.close(); } catch {}
    }
    capturedCtx = null;
  });

  it('does not invoke getRemoteAddressAsText before req.ip is accessed', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    capturedCtx = { app };
    appBridge.setLogger(app, { error() {}, warn() {}, debug() {}, info() {}, route() {} });
    appBridge.getPipeline(app).dispatch = (req) => { capturedCtx = { app, request: req }; };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    let getAddressCalls = 0;
    const nativeRes = buildNativeRes({ ipText: '10.0.0.5' });
    nativeRes.getRemoteAddressAsText = () => {
      getAddressCalls++;
      return new TextEncoder().encode('10.0.0.5');
    };

    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/x'; },
      getHeaders() { return {}; },
      forEach() {},
    };

    getRouteHandler()(nativeRes, nativeReq);

    assert.ok(capturedCtx, 'dispatch must have run synchronously');
    assert.equal(getAddressCalls, 0, 'getRemoteAddressAsText must not be called eagerly');

    const resolvedIp = capturedCtx.request.ip;
    assert.equal(resolvedIp, '10.0.0.5', 'req.ip must lazily resolve to client ip');
    assert.equal(getAddressCalls, 1, 'getRemoteAddressAsText must be called once on first access');

    const secondAccess = capturedCtx.request.ip;
    assert.equal(secondAccess, '10.0.0.5', 'cached ip must match');
    assert.equal(getAddressCalls, 1, 'subsequent accesses must use cached value without calling native method again');
  });

  it('lazily resolves ip for HEAD requests', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    capturedCtx = { app };
    appBridge.setLogger(app, { error() {}, warn() {}, debug() {}, info() {}, route() {} });
    appBridge.getPipeline(app).dispatch = (req) => { capturedCtx = { app, request: req }; };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes({ ipText: '10.0.0.7' });
    const nativeReq = {
      getMethod() { return 'HEAD'; },
      getUrl() { return '/x'; },
      getHeaders() { return {}; },
      forEach() {},
    };

    getRouteHandler()(nativeRes, nativeReq);

    assert.equal(capturedCtx.request.ip, '10.0.0.7', 'ip must be lazily resolved on access for HEAD');
  });

  it('works seamlessly with RateLimiter key generation on native transport', async () => {
    const { fakeNative, getRouteHandler } = buildNativeModule();
    const app = new App();
    capturedCtx = { app };
    appBridge.setLogger(app, { error() {}, warn() {}, debug() {}, info() {}, route() {} });
    appBridge.getPipeline(app).dispatch = (req) => { capturedCtx = { app, request: req }; };

    const transport = new Transport(app, fakeNative);
    await transport.listen(0);

    const nativeRes = buildNativeRes({ ipText: '192.0.2.1' });
    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/api/test'; },
      getHeaders() { return {}; },
      forEach() {},
    };

    getRouteHandler()(nativeRes, nativeReq);

    const { default: RateLimiter } = await import('../core/http/RateLimiter.js');
    const limiter = new RateLimiter();
    const key = limiter.keyGenerator(capturedCtx.request);
    assert.equal(key, '192.0.2.1', 'RateLimiter must receive resolved client ip from lazy accessor');
    limiter.destroy();
  });
});
