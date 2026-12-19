/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import fs from 'node:fs';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import App from '../core/App.js';
import Request from '../core/http/Request.js';
import Server from '../core/Server.js';
import Config from '../core/support/Config.js';
import Transport from '../core/Transport.js';
import HttpTransport from '../core/transports/HttpTransport.js';
import { resolveRedirectHost } from '../core/transports/TransportCommon.js';
import { parseReqHostAndPort } from '../core/http/RouteRuntime.js';
import { appBridge, getTransportState } from './_internals.js';

function makeRequest(port, { method = 'GET', path = '/', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      method,
      path,
      headers
    }, (res) => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        });
      });
    });
    req.on('error', reject);
    if (body) {
      req.write(body);
    }
    req.end();
  });
}

function buildFakeNative(options = {}) {
  let routeHandler = null;
  let wsOptions = null;
  const nativeApp = {
    any(_path, handler) { routeHandler = handler; },
    ws(_pattern, opts) { wsOptions = opts; },
    listen(_port, cb) { cb({}); },
    close() {}
  };
  return {
    nativeApp,
    getRouteHandler: () => routeHandler,
    getWsOptions: () => wsOptions,
    fakeNative: {
      App: () => nativeApp,
      SHARED_COMPRESSOR: 0,
      us_listen_socket_close: () => {},
      ...options
    }
  };
}

function buildNativeRes() {
  return {
    cork(f) { f.call(this); },
    writeStatus() {},
    writeHeader() {},
    end() {},
    close() {},
    onAborted() {},
    onData() {},
    getRemoteAddressAsText() { return new TextEncoder().encode('127.0.0.1'); }
  };
}

describe('HttpTransport request lifecycle and safety', () => {
  let app;
  let server;

  beforeEach(() => {
    Config.register('app', {
      env: 'local',
      debug: false,
      shield: false,
      csrf: false,
      port: 0,
      transport: 'http'
    });
    app = new App({
      enableWatcher: false,
      enableQueue: false
    });
  });

  afterEach(async () => {
    if (server) {
      try {
        await server.close();
      } catch { }
      server = null;
    }
    if (app) {
      try {
        await app.close();
      } catch { }
      app = null;
    }
  });

  it('handles get requests and returns text responses', async () => {
    app.router.get('/hello', (req, res) => {
      return res.type('text/plain').send('hello from http transport');
    });

    server = new Server(app, { port: 0, host: '127.0.0.1' });
    const listening = await server.listen();
    const port = listening.address().port;

    const res = await makeRequest(port, { path: '/hello' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, 'hello from http transport');
    assert.ok(res.headers['content-type'].includes('text/plain'));
  });

  it('handles post requests with json body and returns serialized json', async () => {
    app.router.post('/echo', (req, res) => {
      const payload = req.body || {};
      return res.json({ received: payload, status: 'ok' });
    }).csrf(false);

    server = new Server(app, { port: 0, host: '127.0.0.1' });
    const listening = await server.listen();
    const port = listening.address().port;

    const res = await makeRequest(port, {
      method: 'POST',
      path: '/echo',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ framework: 'dframework' })
    });

    assert.equal(res.statusCode, 200);
    const parsed = JSON.parse(res.body);
    assert.equal(parsed.status, 'ok');
    assert.equal(parsed.received.framework, 'dframework');
  });

  it('streams responses chunk by chunk without errors', async () => {
    app.router.get('/stream', (req, res) => {
      return res.stream(async (write, close) => {
        await write('chunk1');
        await write('chunk2');
        close();
      });
    });

    server = new Server(app, { port: 0, host: '127.0.0.1' });
    const listening = await server.listen();
    const port = listening.address().port;

    const res = await makeRequest(port, { path: '/stream' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, 'chunk1chunk2');
  });

  it('safely handles client abort during streaming without unhandled exceptions', async () => {
    let releaseSecondWrite = null;
    let secondWriteResult = null;
    let streamSettled = false;
    app.router.get('/slow-stream', (req, res) => {
      return res.stream(async (write, close) => {
        await write('first');
        await new Promise((resolve) => { releaseSecondWrite = resolve; });
        for (let attempts = 0; attempts < 100 && secondWriteResult === null; attempts++) {
          const writable = await write('second');
          if (!writable) {
            secondWriteResult = false;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        close();
        streamSettled = true;
      });
    });

    server = new Server(app, { port: 0, host: '127.0.0.1' });
    const listening = await server.listen();
    const port = listening.address().port;

    await new Promise((resolve, reject) => {
      const socket = net.createConnection({ port, host: '127.0.0.1' }, () => {
        socket.write('GET /slow-stream HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n');
      });
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('timed out waiting for first streamed chunk'));
      }, 5000);
      socket.on('data', () => {
        clearTimeout(timer);
        socket.destroy();
        if (releaseSecondWrite) releaseSecondWrite();
        resolve();
      });
      socket.on('error', (err) => {
        clearTimeout(timer);
        if (releaseSecondWrite) releaseSecondWrite();
        reject(err);
      });
    });

    const deadline = Date.now() + 5000;
    while (!streamSettled && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(streamSettled, true);
    assert.equal(secondWriteResult, false);
  });

  it('returns 413 on the wire for oversize request bodies', async () => {
    Request.configureLimits({ maxBodySize: 1, maxUploadSize: 50 });
    try {
      app.router.post('/limited-echo', (req, res) => {
        return res.json({ ok: true });
      }).csrf(false);

      server = new Server(app, { port: 0, host: '127.0.0.1' });
      const listening = await server.listen();
      const port = listening.address().port;

      const body = JSON.stringify({ data: 'x'.repeat(1024 * 1024 + 16) });
      const res = await makeRequest(port, {
        method: 'POST',
        path: '/limited-echo',
        headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)) },
        body
      });
      assert.equal(res.statusCode, 413);
      assert.equal(res.headers.connection, 'close');
    } finally {
      Request.configureLimits();
    }
  });

  it('returns 404 for unrouted paths', async () => {
    server = new Server(app, { port: 0, host: '127.0.0.1' });
    const listening = await server.listen();
    const port = listening.address().port;

    const res = await makeRequest(port, { path: '/nonexistent' });
    assert.equal(res.statusCode, 404);
  });

  it('resolveRedirectHost handles hostname port and ipv6 forms', () => {
    const cases = [
      ['example.com:8443', null, 'example.com'],
      ['example.com', null, 'example.com'],
      ['[2001:db8::1]:8443', null, '[2001:db8::1]'],
      ['[2001:db8::1]', null, '[2001:db8::1]'],
      ['2001:db8::1', null, '[2001:db8::1]'],
      ['::1', null, '[::1]'],
      ['[::1', null, '[::1]'],
      ['', 'https://api.example.com:8443/path', 'api.example.com'],
      ['', 'http://[2001:db8::2]:8080/', '[2001:db8::2]'],
      ['', '', 'localhost'],
      [null, null, 'localhost'],
      [undefined, 'https://fallback.example.com', 'fallback.example.com'],
      ['exa\r\nmple.com', null, 'example.com'],
      ['bad_host!.com:8080', null, 'badhost.com'],
      ['example.com:abc', null, 'example.com'],
      ['example.com:', null, 'example.com'],
      ['  spaced.example.com:443  ', null, 'spaced.example.com']
    ];
    for (const [hostHeader, appUrl, expected] of cases) {
      assert.equal(resolveRedirectHost(hostHeader, appUrl), expected, `host=${String(hostHeader)} appUrl=${String(appUrl)}`);
    }
  });

  it('supports direct HttpTransport instantiation and lifecycle', async () => {
    const transport = new Transport(app, null);
    assert.equal(getTransportState(transport).activeTransport, undefined);
    const s = await transport.listen(0, '127.0.0.1');
    assert.ok(typeof s.address === 'function');
    assert.ok(s.address().port > 0);
    await s.close();
  });

  it('native requests expose the listen port for host port fallback', async () => {
    const { fakeNative, getRouteHandler } = buildFakeNative();
    let captured = null;
    appBridge.getPipeline(app).dispatch = (req) => { captured = req; };

    const transport = new Transport(app, fakeNative);
    await transport.listen(8443);

    const nativeReq = {
      getMethod() { return 'GET'; },
      getUrl() { return '/port-check'; },
      getHeaders() { return { host: 'example.com' }; },
      forEach() {}
    };
    getRouteHandler()(buildNativeRes(), nativeReq);

    assert.ok(captured);
    assert.equal(captured.socket.localPort, 8443);
    assert.equal(parseReqHostAndPort(captured).port, 8443);
  });

  it('wildcard sni matches single level domain and rejects multi level', async () => {
    const transport = new Transport(app, null, {
      primary: { domain: 'dstrn.xyz', cert: 'cert', key: 'key' },
      additional: [
        { domain: '*.example.com', cert: 'cert', key: 'key' }
      ],
      redirect: false
    });
    const httpTransport = new HttpTransport(transport);
    let capturedOptions = null;
    const origRead = fs.readFileSync;
    const origCreateContext = tls.createSecureContext;
    const origCreateServer = https.createServer;
    fs.readFileSync = () => Buffer.from('mock');
    tls.createSecureContext = () => ({ mockContext: true });
    https.createServer = (opts) => {
      capturedOptions = opts;
      const mockServer = new EventEmitter();
      mockServer.listen = (p, h, cb) => cb && cb();
      mockServer.address = () => ({ port: 9999 });
      mockServer.close = (cb) => cb && cb();
      return mockServer;
    };
    try {
      await httpTransport.listen(0, '127.0.0.1');
      assert.ok(capturedOptions?.SNICallback);
      let resSingle = null;
      capturedOptions.SNICallback('api.example.com', (err, ctx) => { resSingle = ctx; });
      assert.ok(resSingle);

      let resMulti = null;
      capturedOptions.SNICallback('sub.api.example.com', (err, ctx) => { resMulti = ctx; });
      assert.equal(resMulti, undefined);

      let resEmpty = null;
      capturedOptions.SNICallback('.example.com', (err, ctx) => { resEmpty = ctx; });
      assert.equal(resEmpty, undefined);
    } finally {
      fs.readFileSync = origRead;
      tls.createSecureContext = origCreateContext;
      https.createServer = origCreateServer;
    }
  });

  it('redirect server strips CRLF from requested URL and avoids crash', async () => {
    const transport = new Transport({
      registerCleanup: () => {},
      socketRouter: { boot: async () => {} },
      handler: () => () => {}
    }, null, {
      primary: { cert: 'c', key: 'k' },
      redirect: true
    });
    const httpTransport = new HttpTransport(transport);

    let requestHandler = null;
    const origRead = fs.readFileSync;
    const origHttpsCreate = https.createServer;
    const origCreateServer = http.createServer;
    fs.readFileSync = () => Buffer.from('mock');
    https.createServer = () => {
      const mockServer = new EventEmitter();
      mockServer.listen = (port, host, cb) => {
        const fn = typeof host === 'function' ? host : cb;
        setImmediate(() => fn && fn());
      };
      mockServer.address = () => ({ port: 443 });
      mockServer.close = (cb) => cb && cb();
      return mockServer;
    };
    http.createServer = (handler) => {
      requestHandler = handler;
      const mockServer = new EventEmitter();
      mockServer.listen = () => {};
      mockServer.close = () => {};
      return mockServer;
    };

    try {
      await httpTransport.listen(443, '127.0.0.1');
      assert.ok(typeof requestHandler === 'function');

      let writtenStatus = null;
      let writtenHeaders = null;
      let ended = false;
      const mockRes = {
        writeHead: (status, headers) => { writtenStatus = status; writtenHeaders = headers; },
        end: () => { ended = true; }
      };

      requestHandler({ headers: { host: 'localhost' }, url: '/test\r\ninjected' }, mockRes);
      assert.equal(writtenStatus, 301);
      assert.equal(writtenHeaders.location, 'https://localhost/testinjected');
      assert.equal(ended, true);
    } finally {
      fs.readFileSync = origRead;
      https.createServer = origHttpsCreate;
      http.createServer = origCreateServer;
    }
  });

  it('starts redirect server with resolved port only after listen callback fires', async () => {
    const transport = new Transport({
      registerCleanup: () => {},
      socketRouter: { boot: async () => {} },
      handler: () => () => {}
    }, null, {
      primary: { cert: 'c', key: 'k' },
      redirect: true
    });
    const httpTransport = new HttpTransport(transport);

    let redirectHandler = null;
    let redirectListening = false;
    const origRead = fs.readFileSync;
    const origHttpsCreate = https.createServer;
    const origHttpCreate = http.createServer;
    fs.readFileSync = () => Buffer.from('mock');
    http.createServer = (handler) => {
      redirectHandler = handler;
      const mockRedirect = new EventEmitter();
      mockRedirect.listen = () => { redirectListening = true; };
      mockRedirect.close = () => {};
      return mockRedirect;
    };

    https.createServer = () => {
      const mockServer = new EventEmitter();
      mockServer.listen = (port, host, cb) => {
        assert.equal(redirectListening, false);
        const fn = typeof host === 'function' ? host : cb;
        setImmediate(() => fn && fn());
      };
      mockServer.address = () => ({ port: 8443 });
      mockServer.close = (cb) => cb && cb();
      return mockServer;
    };

    try {
      assert.equal(redirectListening, false);
      await httpTransport.listen(0, '127.0.0.1');
      assert.equal(redirectListening, true);
      let writtenLocation = null;
      redirectHandler(
        { headers: { host: 'localhost' }, url: '/p' },
        { writeHead: (_s, h) => { writtenLocation = h.location; }, end: () => {} }
      );
      assert.equal(writtenLocation, 'https://localhost:8443/p');
    } finally {
      fs.readFileSync = origRead;
      https.createServer = origHttpsCreate;
      http.createServer = origHttpCreate;
    }
  });
});