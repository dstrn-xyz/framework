/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import RequestPipeline from '../core/http/RequestPipeline.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import App from '../core/App.js';
import Config from '../core/support/Config.js';
import { createMockReq, createMockRes as createHandlerMockRes } from './_mocks.js';

function createMockApp(opts = {}) {
  const existingApp = Config.get('app') || {};
  Config.register('app', {
    ...existingApp,
    env: opts.env || 'production',
    debug: false,
    shield: false
  });
  const app = new App({
    basePath: opts.staticRoot || process.cwd(),
    env: opts.env || 'production',
    shadowPublicPath: opts.shadowPublicPath,
    enableWatcher: false,
    enableQueue: false
  });
  app.serveStatic(opts.staticRoot);
  return app;
}

function createMockRes(app = null) {
  const state = { code: 200, headers: {}, body: null, ended: false, streamedChunks: [] };
  const chunks = [];
  const rawRes = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    writeHead(code, headers) {
      state.code = code;
      this.statusCode = code;
      this.headersSent = true;
      Object.assign(state.headers, headers || {});
    },
    setHeader(k, v) { state.headers[k] = v; },
    getHeader(k) { return state.headers[k]; },
    write(chunk) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      chunks.push(buf);
      state.streamedChunks.push(chunk);
      return true;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null && chunk !== '') {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
        chunks.push(buf);
        state.streamedChunks.push(chunk);
      }
      state.code = this.statusCode || state.code;
      state.body = chunks.length > 0 ? Buffer.concat(chunks) : '';
      state.ended = true;
      this.headersSent = true;
      this.writableEnded = true;
    }
  };
  const res = new Response(rawRes, app, null);
  res._state = state;
  return res;
}

function makeReq(opts, app = null) {
  return new Request({
    url: opts.url || opts.path || '/',
    method: opts.method || 'GET',
    headers: opts.headers || {}
  }, app);
}

describe('Static File Streaming and ETag', () => {
  it('serves small files and returns etag header', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-static-test-'));
    const filePath = path.join(tmpDir, 'small.js');
    fs.writeFileSync(filePath, 'console.log("hello world");');

    const app = createMockApp({ staticRoot: tmpDir });
    try {
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
      const res = createMockRes();

      await pipeline.execute(makeReq({ url: '/small.js', method: 'GET', headers: {} }, app), res);

      assert.equal(res._state.ended, true);
      assert.equal(res._state.code, 200);
      assert.ok(res._state.headers['ETag'], 'etag header must be set');
      assert.ok(res._state.headers['ETag'].startsWith('W/"'));
      assert.equal(res._state.body.toString(), 'console.log("hello world");');
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      Config.register('app', {});
    }
  });

  it('returns 304 not modified when if-none-match matches etag', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-static-test-'));
    const filePath = path.join(tmpDir, 'small.js');
    fs.writeFileSync(filePath, 'console.log("hello world");');

    const app = createMockApp({ staticRoot: tmpDir });
    try {
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });

      const res1 = createMockRes(app);
      await pipeline.execute(makeReq({ url: '/small.js', method: 'GET', headers: {} }, app), res1);
      const etag = res1._state.headers['ETag'];
      assert.ok(etag);

      const res2 = createMockRes(app);
      await pipeline.execute(makeReq({
        url: '/small.js',
        method: 'GET',
        headers: { 'if-none-match': etag }
      }, app), res2);

      assert.equal(res2._state.code, 304, 'status must be 304 Not Modified');
      assert.equal(res2._state.body, '', '304 body must be empty');
      assert.equal(res2._state.headers['ETag'], etag);
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      Config.register('app', {});
    }
  });

  it('returns 304 not modified when if-none-match contains comma separated list or weak etag variations', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-static-test-'));
    const filePath = path.join(tmpDir, 'small.js');
    fs.writeFileSync(filePath, 'console.log("hello world");');

    const app = createMockApp({ staticRoot: tmpDir });
    try {
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });

      const res1 = createMockRes(app);
      await pipeline.execute(makeReq({ url: '/small.js', method: 'GET', headers: {} }, app), res1);
      const etag = res1._state.headers['ETag'];
      assert.ok(etag.startsWith('W/'));

      const resList = createMockRes(app);
      await pipeline.execute(makeReq({
        url: '/small.js',
        method: 'GET',
        headers: { 'if-none-match': `W/"outdated", ${etag}` }
      }, app), resList);
      assert.equal(resList._state.code, 304);

      const strongEtag = etag.slice(2);
      const resStrong = createMockRes(app);
      await pipeline.execute(makeReq({
        url: '/small.js',
        method: 'GET',
        headers: { 'if-none-match': strongEtag }
      }, app), resStrong);
      assert.equal(resStrong._state.code, 304);

      const resWildcard = createMockRes(app);
      await pipeline.execute(makeReq({
        url: '/small.js',
        method: 'GET',
        headers: { 'if-none-match': '*' }
      }, app), resWildcard);
      assert.equal(resWildcard._state.code, 304);
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      Config.register('app', {});
    }
  });

  it('streams large static files exceeding max cache size without caching full buffer', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-static-test-'));
    const filePath = path.join(tmpDir, 'large.txt');
    const largeContent = Buffer.alloc(100 * 1024, 'a');
    fs.writeFileSync(filePath, largeContent);

    Config.register('app', { staticFileCache: { maxSize: 10 * 1024, maxFiles: 10 } });

    const app = createMockApp({ staticRoot: tmpDir });
    try {
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
      const res = createMockRes(app);

      await pipeline.execute(makeReq({ url: '/large.txt', method: 'GET', headers: {} }, app), res);

      assert.equal(res._state.ended, true);
      assert.equal(res._state.code, 200);
      assert.ok(res._state.streamedChunks.length > 0, 'must have streamed chunks');
      const totalStreamed = Buffer.concat(res._state.streamedChunks);
      assert.equal(totalStreamed.length, largeContent.length);
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      Config.register('app', {});
    }
  });

  it('sends empty body on HEAD requests for static files exceeding max cache size', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-static-test-'));
    const filePath = path.join(tmpDir, 'large.txt');
    const largeContent = Buffer.alloc(100 * 1024, 'a');
    fs.writeFileSync(filePath, largeContent);

    Config.register('app', { staticFileCache: { maxSize: 10 * 1024, maxFiles: 10 } });

    const app = createMockApp({ staticRoot: tmpDir });
    try {
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
      const res = createMockRes(app);

      await pipeline.execute(makeReq({ url: '/large.txt', method: 'HEAD', headers: {} }, app), res);

      assert.equal(res._state.ended, true);
      assert.equal(res._state.code, 200);
      assert.equal(res._state.streamedChunks.length, 0);
      assert.equal(res._state.body, '');
      assert.equal(res._state.headers['Content-Length'], String(largeContent.length));
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      Config.register('app', {});
    }
  });

  it('serves shadow static file in production and falls back to root public file', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-static-shadow-'));
    const publicDir = path.join(tmpDir, 'public');
    const shadowDir = path.join(tmpDir, 'storage', 'framework', 'public');
    fs.mkdirSync(path.join(publicDir, 'js'), { recursive: true });
    fs.mkdirSync(path.join(shadowDir, 'js'), { recursive: true });

    // 1. search.js exists in both public/ and shadow/ with different contents
    fs.writeFileSync(path.join(publicDir, 'js', 'search.js'), 'console.log("original");');
    fs.writeFileSync(path.join(shadowDir, 'js', 'search.js'), 'console.log("shadow-optimized");');

    // 2. other.js only exists in public/
    fs.writeFileSync(path.join(publicDir, 'js', 'other.js'), 'console.log("other");');

    const app = createMockApp({ env: 'production', staticRoot: publicDir, shadowPublicPath: shadowDir });
    try {
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });

      // search.js should serve from shadowDir in production
      const res1 = createMockRes();
      await pipeline.execute(makeReq({ url: '/js/search.js', method: 'GET', headers: {} }, app), res1);
      assert.equal(res1._state.code, 200);
      assert.equal(res1._state.body.toString('utf8'), 'console.log("shadow-optimized");');

      // other.js should fall back to publicDir
      const res2 = createMockRes();
      await pipeline.execute(makeReq({ url: '/js/other.js', method: 'GET', headers: {} }, app), res2);
      assert.equal(res2._state.code, 200);
      assert.equal(res2._state.body.toString('utf8'), 'console.log("other");');
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      Config.register('app', {});
    }
  });

  it('serves public source file in local dev mode and serves framework bundles from shadow storage', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-static-local-'));
    const publicDir = path.join(tmpDir, 'public');
    const shadowDir = path.join(tmpDir, 'storage', 'framework', 'public');
    fs.mkdirSync(path.join(publicDir, 'js'), { recursive: true });
    fs.mkdirSync(path.join(shadowDir, 'js'), { recursive: true });
    fs.mkdirSync(path.join(shadowDir, 'css'), { recursive: true });

    // search.js exists in both public/ and shadow/
    fs.writeFileSync(path.join(publicDir, 'js', 'search.js'), 'console.log("original-dev");');
    fs.writeFileSync(path.join(shadowDir, 'js', 'search.js'), 'console.log("shadow-mangled");');

    // dstrn.css and dstrn.js exist in shadow/
    fs.writeFileSync(path.join(shadowDir, 'css', 'dstrn.css'), '/* framework css */');
    fs.writeFileSync(path.join(shadowDir, 'js', 'dstrn.js'), '/* framework js */');

    const app = createMockApp({ env: 'local', staticRoot: publicDir, shadowPublicPath: shadowDir });
    try {
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });

      // in local mode, user script serves directly from publicDir
      const res1 = createMockRes();
      await pipeline.execute(makeReq({ url: '/js/search.js', method: 'GET', headers: {} }, app), res1);
      assert.equal(res1._state.code, 200);
      assert.equal(res1._state.body.toString('utf8'), 'console.log("original-dev");');

      // framework assets serve from shadow storage
      const res2 = createMockRes();
      await pipeline.execute(makeReq({ url: '/css/dstrn.css', method: 'GET', headers: {} }, app), res2);
      assert.equal(res2._state.code, 200);
      assert.equal(res2._state.body.toString('utf8'), '/* framework css */');

      const res3 = createMockRes();
      await pipeline.execute(makeReq({ url: '/js/dstrn.js', method: 'GET', headers: {} }, app), res3);
      assert.equal(res3._state.code, 200);
      assert.equal(res3._state.body.toString('utf8'), '/* framework js */');
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
      Config.register('app', {});
    }
  });

  it('missing dotted paths are negatively cached only for a short window', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-static-neg-'));
    const publicDir = path.join(root, 'public');
    const shadowDir = path.join(root, 'shadow');
    fs.mkdirSync(path.join(publicDir, 'u'), { recursive: true });
    fs.mkdirSync(shadowDir, { recursive: true });

    const app = createMockApp({ env: 'testing', staticRoot: publicDir, shadowPublicPath: shadowDir });
    try {
      app.serveStatic(publicDir);
      app.router.get('/u/:id', (req, res) => res.send(`route:${req.params.id}`));
      await app.boot();

      const run = async () => {
        const rawReq = createMockReq({ url: '/u/a.b', path: '/u/a.b', method: 'GET', headers: {} });
        const rawRes = createHandlerMockRes();
        await app.handler()(rawReq, rawRes);
        return rawRes._body;
      };

      assert.equal(await run(), 'route:a.b');

      fs.writeFileSync(path.join(publicDir, 'u', 'a.b'), 'static-body', 'utf8');
      assert.equal(await run(), 'route:a.b');

      await new Promise((r) => setTimeout(r, 350));
      assert.equal(await run(), 'static-body');
    } finally {
      await app.close();
      fs.rmSync(root, { recursive: true, force: true });
      Config.register('app', {});
    }
  });
});