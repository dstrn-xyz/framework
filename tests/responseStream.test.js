/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import App from '../core/App.js';
import Config from '../core/support/Config.js';
import Response from '../core/http/Response.js';
import Request from '../core/http/Request.js';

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

function makeStreamRes() {
  const res = {
    headersSent: false,
    writableEnded: false,
    statusCode: 200,
    _headers: {},
    _body: null,
    _chunks: [],
    setHeader(k, v) { res._headers[k] = v; },
    getHeader(k) { return res._headers[k]; },
    writeHead(code, headers) {
      res.statusCode = code;
      if (headers) Object.assign(res._headers, headers);
      res.headersSent = true;
    },
    write(chunk) {
      res._chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return true;
    },
    end(body) {
      if (body) res._chunks.push(Buffer.isBuffer(body) ? body : Buffer.from(body));
      res._body = Buffer.concat(res._chunks).toString();
      res.writableEnded = true;
    },
    once() { return res; },
    on() { return res; }
  };
  return res;
}

describe('Response.stream', () => {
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
    try { await app.close(); } catch (e) { }
  });

  it('streams chunks via writer function', async () => {
    await app.boot();
    app.router.get('/stream', (req, res, next) => {
      res.type('text/plain');
      res.stream(async (write, close) => {
        await write('hello ');
        await write('world');
        close();
      });
    });

    const rawReq = makeReq('GET', '/stream');
    const rawRes = makeStreamRes();
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 100));
    assert.equal(rawRes._body, 'hello world');
    assert.equal(rawRes._headers['Content-Type'], 'text/plain');
  });

  it('writes status and headers before streaming', async () => {
    await app.boot();
    app.router.get('/stream', (req, res, next) => {
      res.status(206)
        .set('Accept-Ranges', 'bytes')
        .set('Content-Range', 'bytes 0-99/1000')
        .type('audio/mpeg')
        .stream(async (write, close) => {
          await write(Buffer.from('audio data'));
          close();
        });
    });

    const rawReq = makeReq('GET', '/stream');
    const rawRes = makeStreamRes();
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 100));
    assert.equal(rawRes.statusCode, 206);
    assert.equal(rawRes._headers['Accept-Ranges'], 'bytes');
    assert.equal(rawRes._headers['Content-Range'], 'bytes 0-99/1000');
    assert.equal(rawRes._headers['Content-Type'], 'audio/mpeg');
  });

  it('does not stream twice if already sent', async () => {
    const rawRes = makeStreamRes();
    const res = new Response(rawRes);
    res.send('already sent');
    let called = false;
    res.stream(() => { called = true; });
    assert.equal(called, false);
  });

  it('marks sent and streaming when stream starts', async () => {
    const rawRes = makeStreamRes();
    const res = new Response(rawRes);

    assert.equal(rawRes.writableEnded, false);

    let secondStreamInvoked = false;
    const writerDone = new Promise((resolve) => {
      res.stream(async (write, close) => {
        res.stream(() => { secondStreamInvoked = true; });
        await write('test');
        close();
        resolve();
      });
    });

    await writerDone;
    assert.equal(secondStreamInvoked, false);
    assert.equal(rawRes.writableEnded, true);
    assert.equal(rawRes._body, 'test');
  });

  it('completes response when close is called', async () => {
    await app.boot();
    app.router.get('/stream', (req, res, next) => {
      res.type('text/plain').stream(async (write, close) => {
        await write('data');
        close();
      });
    });

    const rawReq = makeReq('GET', '/stream');
    const rawRes = makeStreamRes();
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 100));
    assert.equal(rawRes.writableEnded, true);
    assert.equal(rawRes._body, 'data');
  });

  it('handles writer errors gracefully', async () => {
    await app.boot();
    app.router.get('/stream', (req, res, next) => {
      res.type('text/plain').stream(async (write, close) => {
        await write('partial');
        throw new Error('upstream failed');
      });
    });

    const rawReq = makeReq('GET', '/stream');
    const rawRes = makeStreamRes();
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 100));
    assert.equal(rawRes._body, 'partial');
    assert.ok(rawRes.writableEnded);
  });

  it('auto calls close when writer resolves without calling close', async () => {
    await app.boot();
    app.router.get('/stream', (req, res, next) => {
      res.type('text/plain').stream(async (write, close) => {
        await write('auto closed');
      });
    });

    const rawReq = makeReq('GET', '/stream');
    const rawRes = makeStreamRes();
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 100));
    assert.equal(rawRes._body, 'auto closed');
    assert.ok(rawRes.writableEnded);
  });

  it('completes response only after stream completes', async () => {
    await app.boot();
    app.router.get('/stream', (req, res, next) => {
      res.type('text/plain').stream(async (write, close) => {
        await write('data');
        await new Promise(r => setTimeout(r, 50));
        close();
      });
    });

    const rawReq = makeReq('GET', '/stream');
    const rawRes = makeStreamRes();
    app.handler()(rawReq, rawRes);

    await new Promise(r => setTimeout(r, 20));
    assert.equal(rawRes.writableEnded, false, 'response should not end while streaming');

    await new Promise(r => setTimeout(r, 100));
    assert.equal(rawRes.writableEnded, true, 'response should end after stream completes');
  });

  it('stream helper works from controller', async () => {
    await app.boot();
    const Response = (await import('../core/http/Response.js')).default;
    const chunks = [];
    const res = new Response({
      writeHead() { },
      write(chunk) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk.toString() : chunk);
        return true;
      },
      end() { },
      once() { }
    });

    res.type('text/plain').stream(async (write, close) => {
      await write('chunk1');
      await write('chunk2');
      close();
    });

    await new Promise(r => setTimeout(r, 50));
    assert.deepEqual(chunks, ['chunk1', 'chunk2']);
  });

  it('resolves write with false when stream aborts during backpressure', async () => {
    let abortCallback = null;
    let writableCallback = null;
    const mockNativeRes = {
      writeStatus() { },
      writeHeader() { },
      cork(fn) { fn(); },
      onAborted(cb) { abortCallback = cb; },
      onWritable(cb) { writableCallback = cb; },
      write() { return false; },
      end() { }
    };

    const res = new Response(mockNativeRes, app);
    res._isNativeTransport = true;

    let writeResult = null;
    let writerFinished = false;

    res.stream(async (write) => {
      writeResult = await write('chunk');
      writerFinished = true;
    });

    await new Promise(r => setTimeout(r, 10));
    assert.equal(writerFinished, false);

    abortCallback();

    await new Promise(r => setTimeout(r, 10));
    assert.equal(writerFinished, true);
    assert.equal(writeResult, false);
  });

  it('resolves write with false when node stream closes during backpressure', async () => {
    let closeCallback = null;
    const mockNodeRes = {
      writeHead() { },
      write() { return false; },
      once(ev, cb) {
        if (ev === 'close') closeCallback = cb;
      },
      end() { }
    };

    const res = new Response(mockNodeRes, app);
    res._isNativeTransport = false;

    let writeResult = null;
    let writerFinished = false;

    res.stream(async (write) => {
      writeResult = await write('chunk');
      writerFinished = true;
    });

    await new Promise(r => setTimeout(r, 10));
    assert.equal(writerFinished, false);

    closeCallback();

    await new Promise(r => setTimeout(r, 10));
    assert.equal(writerFinished, true);
    assert.equal(writeResult, false);
  });

  it('resolves all concurrent writes under backpressure when node stream drains', async () => {
    let drainCallback = null;
    const mockNodeRes = {
      writeHead() { },
      write() { return false; },
      once(ev, cb) {
        if (ev === 'drain') drainCallback = cb;
      },
      end() { }
    };

    const res = new Response(mockNodeRes, app);
    res._isNativeTransport = false;

    const results = [];
    res.stream(async (write) => {
      const p1 = write('chunk1').then(v => results.push(v));
      const p2 = write('chunk2').then(v => results.push(v));
      await Promise.all([p1, p2]);
    });

    await new Promise(r => setTimeout(r, 10));
    assert.equal(results.length, 0);

    drainCallback();

    await new Promise(r => setTimeout(r, 10));
    assert.deepEqual(results, [true, true]);
  });

  it('immediately ends and avoids invoking writer when stream is called on HEAD request', () => {
    let writerInvoked = false;
    let ended = false;
    const mockNodeRes = {
      writeHead() { },
      end() { ended = true; }
    };
    const req = new Request({ method: 'HEAD', url: '/', headers: {} }, app);
    const res = new Response(mockNodeRes, app, req);
    res.stream(async () => {
      writerInvoked = true;
    });

    assert.equal(writerInvoked, false);
    assert.equal(ended, true);
  });

  it('immediately sends and ends when stream is called on HEAD request with native transport', () => {
    let sentPayload = null;
    let writerInvoked = false;
    const mockNativeRes = {
      writeStatus() { },
      writeHeader() { },
      send(status, headers, body) {
        sentPayload = { status, headers, body };
      }
    };
    const req = new Request({ method: 'HEAD', url: '/', headers: {} }, app);
    const res = new Response(mockNativeRes, app, req);
    res.stream(async () => {
      writerInvoked = true;
    });

    assert.equal(writerInvoked, false);
    assert.ok(sentPayload !== null);
    assert.equal(sentPayload.body, '');
    res.send('ignored');
    assert.equal(sentPayload.body, '');
  });
});