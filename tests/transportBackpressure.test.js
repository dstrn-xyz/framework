/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import App from '../core/App.js';
import Config from '../core/support/Config.js';
import Transport from '../core/Transport.js';
import SocketResponse from '../core/socket/SocketResponse.js';
import { createMockReq, createMockRes } from './_mocks.js';

function stubLogger() {
  return { env: 'testing', debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, route: () => {} };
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

describe('transport stream backpressure and client disconnect handling', () => {
  let app;

  beforeEach(() => {
    Config.register('app', {
      env: 'production',
      debug: false,
      shield: false,
      sessionDriver: 'memory'
    });
    app = new App();
  });

  afterEach(async () => {
    try {
      await app.close();
    } catch {}
  });

  it('pauses streaming on backpressure and resumes on drain', async () => {
    await app.boot();
    let streamFinished = false;

    app.router.get('/stream-backpressure', (req, res) => {
      res.type('text/plain');
      res.stream(async (write, close) => {
        await write('chunk 1');
        await write('chunk 2');
        await write('chunk 3');
        close();
        streamFinished = true;
      });
    });

    const rawReq = createMockReq({ url: '/stream-backpressure', path: '/stream-backpressure' });
    const rawRes = createMockRes();

    rawRes.setBackpressure(true);
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 20));
    assert.equal(streamFinished, false);
    assert.equal(rawRes._chunks.length, 1);

    rawRes.setBackpressure(false);

    await new Promise(r => setTimeout(r, 50));
    assert.equal(streamFinished, true);
    assert.equal(rawRes._chunks.length, 3);
    assert.equal(rawRes._body, 'chunk 1chunk 2chunk 3');
  });

  it('stops writing when client disconnects during active stream', async () => {
    await app.boot();
    const writeResults = [];

    app.router.get('/stream-abort', (req, res) => {
      res.type('text/plain');
      res.stream(async (write, close) => {
        const ok1 = await write('initial data');
        writeResults.push(ok1);

        const ok2 = await write('delayed data');
        writeResults.push(ok2);
        close();
      });
    });

    const rawReq = createMockReq({ url: '/stream-abort', path: '/stream-abort' });
    const rawRes = createMockRes();

    rawRes.setBackpressure(true);
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 20));
    rawRes.emit('close');

    await new Promise(r => setTimeout(r, 50));
    assert.ok(writeResults.includes(false));
  });

  it('handles writer exception without crashing application', async () => {
    await app.boot();

    app.router.get('/stream-error', (req, res) => {
      res.type('text/plain');
      res.stream(async () => {
        throw new Error('simulated stream failure');
      });
    });

    const rawReq = createMockReq({ url: '/stream-error', path: '/stream-error' });
    const rawRes = createMockRes();

    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 50));
    assert.equal(rawRes.writableEnded, true);
  });

  it('native websocket transport caps addon backpressure at the core overload threshold', async () => {
    const { fakeNative, getWsOptions } = buildFakeNative();
    const transport = new Transport(app, fakeNative);
    await transport.listen(0);
    assert.equal(getWsOptions().maxBackpressure, 1024 * 1024);
  });

  it('socket sends report transport drops and close overloaded clients', () => {
    const fakeApp = { logger: stubLogger() };
    let endedCode = null;
    const droppedWs = {
      readyState: 1,
      getBufferedAmount: () => 0,
      send: () => 2,
      end(code) { endedCode = code; }
    };
    assert.equal(SocketResponse.safeSend(droppedWs, 'payload', fakeApp), false);
    assert.equal(endedCode, 1008);

    const okWs = { readyState: 1, getBufferedAmount: () => 0, send: () => 1 };
    assert.equal(SocketResponse.safeSend(okWs, 'payload', fakeApp), true);

    const wsLibWs = { readyState: 1, send: () => undefined };
    assert.equal(SocketResponse.safeSend(wsLibWs, 'payload', fakeApp), true);
  });
});
