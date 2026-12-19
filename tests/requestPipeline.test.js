/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import RequestPipeline from '../core/http/RequestPipeline.js';
import RequestContext from '../core/http/RequestContext.js';
import App from '../core/App.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import Config from '../core/support/Config.js';
import path from 'node:path';
import { appBridge, reqBridge, resBridge, routeBridge, routerBridge, getRouterState } from './_internals.js';
import Router from '../core/http/Router.js';
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';

const REAL_CORE_DIR = path.join(import.meta.dirname, '..', 'core');
const openPipelineApps = [];

function createMockApp(opts = {}) {
  Config.register('app', {
    ...Config.get('app'),
    env: opts.env || 'production',
    debug: opts.debug || false,
    shield: opts.shield || false
  });
  const appOpts = {
    env: opts.env || 'production',
    enableWatcher: false,
    enableQueue: false
  };
  if (opts.shadowPublicPath !== undefined) appOpts.shadowPublicPath = opts.shadowPublicPath;
  const app = new App(appOpts);
  openPipelineApps.push(app);
  if (opts.static) {
    app.serveStatic(opts.staticRoot || '/tmp/test-static');
  }
  appBridge.setRouter(app, { route: () => true });
  appBridge.setErrorHandler(app, { renderError: () => { }, handle: () => { } });
  app.boot = async () => { };
  return app;
}

afterEach(async () => {
  while (openPipelineApps.length > 0) {
    const a = openPipelineApps.pop();
    try { await a.close(); } catch {}
  }
  Config.register('app', {});
});

function createMockRawReq(url = '/') {
  return { url, method: 'GET', headers: {} };
}

function execPipeline(pipeline, app, rawReq, rawRes) {
  const req = rawReq instanceof Request ? rawReq : new Request(rawReq, app);
  const res = rawRes instanceof Response ? rawRes : new Response(rawRes, app, req);
  return pipeline.execute(req, res);
}

function createMockRawRes() {
  const state = { code: null, headers: {}, body: null, ended: false };
  const chunks = [];
  const res = {
    _state: state,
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
      return true;
    },
    end(body) {
      if (body !== undefined && body !== null && body !== '') {
        const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
        chunks.push(buf);
      }
      if (chunks.length > 0) {
        state.body = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
      } else if (body !== undefined) {
        state.body = body;
      }
      if (state.code === null) state.code = this.statusCode;
      state.ended = true;
      this.headersSent = true;
      this.writableEnded = true;
    }
  };
  return res;
}

describe('RequestPipeline', () => {
  it('routes request to router when no special stages match', () => {
    let routed = false;
    const app = createMockApp();
    app.router.route = () => { routed = true; return true; };
    const pipeline = new RequestPipeline(app, { coreDir: '/fake/core' });
    pipeline.execute(new Request(createMockRawReq('/api/users'), app), new Response(createMockRawRes(), app));
    assert.equal(routed, true);
  });

  it('does not create debug/shield stages when disabled', async () => {
    let routed = 0;
    const app = createMockApp({ env: 'local', debug: false, shield: false });
    app.router.route = () => { routed++; return true; };
    const pipeline = new RequestPipeline(app, { coreDir: REAL_CORE_DIR });
    await execPipeline(pipeline, app, createMockRawReq('/js/debugbar.js'), createMockRawRes());
    await execPipeline(pipeline, app, createMockRawReq('/js/shield.js'), createMockRawRes());
    assert.equal(routed, 2);
  });

  it('creates debug stage when debug enabled', async () => {
    let routed = 0;
    const app = createMockApp({ env: 'local', debug: true, shield: false });
    app.router.route = () => { routed++; return true; };
    const pipeline = new RequestPipeline(app, { coreDir: REAL_CORE_DIR });
    await execPipeline(pipeline, app, createMockRawReq('/js/debugbar.js'), createMockRawRes());
    assert.equal(routed, 0);
    await execPipeline(pipeline, app, createMockRawReq('/js/shield.js'), createMockRawRes());
    assert.equal(routed, 1);
  });

  it('creates both stages when debug and shield enabled', async () => {
    let routed = 0;
    const app = createMockApp({ env: 'local', debug: true, shield: true });
    app.router.route = () => { routed++; return true; };
    const pipeline = new RequestPipeline(app, { coreDir: REAL_CORE_DIR });
    await execPipeline(pipeline, app, createMockRawReq('/js/debugbar.js'), createMockRawRes());
    await execPipeline(pipeline, app, createMockRawReq('/js/shield.js'), createMockRawRes());
    assert.equal(routed, 0);
  });

  it('updates asset stages when initAssetStages is reinvoked', async () => {
    let routed = 0;
    const app = createMockApp({ env: 'local', debug: false, shield: false });
    app.router.route = () => { routed++; return true; };
    const pipeline = new RequestPipeline(app, { coreDir: REAL_CORE_DIR });
    await execPipeline(pipeline, app, createMockRawReq('/js/debugbar.js'), createMockRawRes());
    assert.equal(routed, 1);

    await app.close();
    const debugApp = createMockApp({ env: 'local', debug: true, shield: false });
    debugApp.router.route = () => { routed++; return true; };
    const debugPipeline = new RequestPipeline(debugApp, { coreDir: REAL_CORE_DIR });
    await execPipeline(debugPipeline, debugApp, createMockRawReq('/js/debugbar.js'), createMockRawRes());
    assert.equal(routed, 1);
  });

  it('attaches debug state to request when debug enabled', () => {
    let capturedReq = null;
    const app = createMockApp({ env: 'local', debug: true });
    app.router.route = (req) => { capturedReq = req; return true; };
    const pipeline = new RequestPipeline(app, { coreDir: '/fake/core' });
    execPipeline(pipeline, app, createMockRawReq('/test'), createMockRawRes());
    const debug = reqBridge.getCold(capturedReq)?.debug;
    assert.ok(debug);
    assert.ok(debug.startTime);
    assert.ok(Array.isArray(debug.queries));
  });

  it('serves static files when static assets enabled', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-static-'));
    fs.writeFileSync(path.join(tmpDir, 'app.js'), 'console.log("hi")');

    let dispatchedToRouter = false;
    const app = createMockApp({ static: true, staticRoot: tmpDir });
    appBridge.setRouter(app, { route: () => { dispatchedToRouter = true; return true; } });

    const pipeline = new RequestPipeline(app, { coreDir: '/fake/core' });
    const rawRes = createMockRawRes();
    const result = execPipeline(pipeline, app, { url: '/app.js', method: 'GET', headers: {} }, rawRes);

    if (result instanceof Promise) await result;

    assert.equal(rawRes._state.ended, true, 'response must end after static file served');
    assert.equal(rawRes._state.body !== null, true, 'static file content must be sent');
    assert.equal(dispatchedToRouter, false, 'must not fall through to router for existing static files');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('falls through to router when static file missing', async () => {
    let dispatchedToRouter = false;
    const app = createMockApp({ static: true, staticRoot: '/tmp/nonexistent-dstrn-missing' });
    appBridge.setRouter(app, { route: () => { dispatchedToRouter = true; return true; } });

    const pipeline = new RequestPipeline(app, { coreDir: '/fake/core' });
    const rawRes = createMockRawRes();
    const result = execPipeline(pipeline, app, { url: '/missing.js', method: 'GET', headers: {} }, rawRes);

    if (result instanceof Promise) await result;
    await new Promise(r => setImmediate(r));

    assert.equal(dispatchedToRouter, true, 'must fall through to router when static file does not exist');
  });

  it('falls through to router for non get and head methods even if static file exists', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-static-post-'));
    fs.writeFileSync(path.join(tmpDir, 'data.json'), '{"data":true}');

    let dispatchedToRouter = false;
    const app = createMockApp({ static: true, staticRoot: tmpDir });
    appBridge.setRouter(app, { route: () => { dispatchedToRouter = true; return true; } });

    const pipeline = new RequestPipeline(app, { coreDir: '/fake/core' });
    const rawRes = createMockRawRes();
    const result = execPipeline(pipeline, app, { url: '/data.json', method: 'POST', headers: {} }, rawRes);

    if (result instanceof Promise) await result;
    await new Promise(r => setImmediate(r));

    assert.equal(dispatchedToRouter, true);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rejects static file requests within hidden directories', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-hidden-'));
    const hiddenDir = path.join(tmpDir, '.secret');
    fs.mkdirSync(hiddenDir);
    fs.writeFileSync(path.join(hiddenDir, 'keys.json'), '{"secret":true}');

    let dispatchedToRouter = false;
    const app = createMockApp({ static: true, staticRoot: tmpDir });
    appBridge.setRouter(app, { route: () => { dispatchedToRouter = true; return true; } });

    const pipeline = new RequestPipeline(app, { coreDir: '/fake/core' });
    const rawRes = createMockRawRes();
    const result = execPipeline(pipeline, app, { url: '/.secret/keys.json', method: 'GET', headers: {} }, rawRes);

    if (result instanceof Promise) await result;
    await new Promise(r => setImmediate(r));

    assert.equal(rawRes._state.ended, false);
    assert.equal(dispatchedToRouter, true);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('serves static files from in memory cache on second request', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-cached-'));
    const filePath = path.join(tmpDir, 'cached.js');
    fs.writeFileSync(filePath, 'console.log("cache me")');

    let readFileCalls = 0;
    const realReadFile = fs.promises.readFile;
    fs.promises.readFile = async function patchedReadFile(p, ...rest) {
      if (p === filePath) readFileCalls++;
      return realReadFile(p, ...rest);
    };

    try {
      const app = createMockApp({ static: true, staticRoot: tmpDir });
      appBridge.setRouter(app, { route: () => false });
      const pipeline = new RequestPipeline(app, { coreDir: '/fake/core' });

      const rawRes1 = createMockRawRes();
      const r1 = execPipeline(pipeline, app, { url: '/cached.js', method: 'GET', headers: {} }, rawRes1);
      if (r1 instanceof Promise) await r1;
      await new Promise(r => setImmediate(r));
      assert.equal(readFileCalls, 1, 'first request must read from disk');
      assert.equal(rawRes1._state.ended, true);

      const rawRes2 = createMockRawRes();
      const r2 = execPipeline(pipeline, app, { url: '/cached.js', method: 'GET', headers: {} }, rawRes2);
      if (r2 instanceof Promise) await r2;
      await new Promise(r => setImmediate(r));
      assert.equal(readFileCalls, 1, 'second request must be a cache hit, no disk read');
      assert.equal(rawRes2._state.ended, true);
      assert.deepEqual(rawRes2._state.body, rawRes1._state.body, 'cached content must equal on disk content');
    } finally {
      fs.promises.readFile = realReadFile;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('invalidates static file cache when mtime changes', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-mtime-'));
    const filePath = path.join(tmpDir, 'mtime.js');
    fs.writeFileSync(filePath, 'v1');

    let readFileCalls = 0;
    const realReadFile = fs.promises.readFile;
    fs.promises.readFile = async function patchedReadFile(p, ...rest) {
      if (p === filePath) readFileCalls++;
      return realReadFile(p, ...rest);
    };

    try {
      const app = createMockApp({ static: true, staticRoot: tmpDir });
      appBridge.setRouter(app, { route: () => false });
      const pipeline = new RequestPipeline(app, { coreDir: '/fake/core' });

      const rawRes1 = createMockRawRes();
      const r1 = execPipeline(pipeline, app, { url: '/mtime.js', method: 'GET', headers: {} }, rawRes1);
      if (r1 instanceof Promise) await r1;
      await new Promise(r => setImmediate(r));
      assert.equal(readFileCalls, 1);

      const fut = Date.now() / 1000 + 5;
      fs.utimesSync(filePath, fut, fut);
      fs.writeFileSync(filePath, 'v2-longer');
      await new Promise(r => setTimeout(r, 300));

      const rawRes2 = createMockRawRes();
      const r2 = execPipeline(pipeline, app, { url: '/mtime.js', method: 'GET', headers: {} }, rawRes2);
      if (r2 instanceof Promise) await r2;
      await new Promise(r => setImmediate(r));
      assert.equal(readFileCalls, 2, 'mtime change must invalidate the cache and re read from disk');
      assert.equal(rawRes2._state.body.toString(), 'v2-longer');
    } finally {
      fs.promises.readFile = realReadFile;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not cache static files larger than staticFileCache.maxSize', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const Config = (await import('../core/support/Config.js')).default;
    Config.register('app', { env: 'production', staticFileCache: { maxSize: 4 } });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-big-'));
    const filePath = path.join(tmpDir, 'big.js');
    fs.writeFileSync(filePath, '12345678');

    try {
      const app = createMockApp({ static: true, staticRoot: tmpDir });
      appBridge.setRouter(app, { route: () => false });
      const pipeline = new RequestPipeline(app, { coreDir: '/fake/core' });

      const rawRes1 = createMockRawRes();
      const r1 = execPipeline(pipeline, app, { url: '/big.js', method: 'GET', headers: {} }, rawRes1);
      if (r1 instanceof Promise) await r1;
      await new Promise(r2 => setImmediate(r2));
      assert.equal(rawRes1._state.body.toString(), '12345678');

      const st = fs.statSync(filePath);
      fs.writeFileSync(filePath, 'abcdefgh');
      fs.utimesSync(filePath, st.atime, st.mtime);

      const rawRes2 = createMockRawRes();
      const r2 = execPipeline(pipeline, app, { url: '/big.js', method: 'GET', headers: {} }, rawRes2);
      if (r2 instanceof Promise) await r2;
      await new Promise(r2 => setImmediate(r2));
      assert.equal(rawRes2._state.body.toString(), 'abcdefgh', 'files above maxSize must never be cached, both reads hit disk');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      Config.register('app', {});
    }
  });

  it('evicts least recently used static file past maxFiles', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const Config = (await import('../core/support/Config.js')).default;
    Config.register('app', { env: 'production', staticFileCache: { maxFiles: 2 } });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-evict-'));
    fs.writeFileSync(path.join(tmpDir, 'a.js'), 'a');
    fs.writeFileSync(path.join(tmpDir, 'b.js'), 'b');
    fs.writeFileSync(path.join(tmpDir, 'c.js'), 'c');

    let readFileCalls = 0;
    const realReadFile = fs.promises.readFile;
    fs.promises.readFile = async function patchedReadFile(p, ...rest) {
      if (typeof p === 'string' && p.startsWith(tmpDir)) readFileCalls++;
      return realReadFile(p, ...rest);
    };

    try {
      const app = createMockApp({ static: true, staticRoot: tmpDir });
      appBridge.setRouter(app, { route: () => false });
      const pipeline = new RequestPipeline(app, { coreDir: '/fake/core' });

      async function fetchOnce(name) {
        const rawRes = createMockRawRes();
        const r = execPipeline(pipeline, app, { url: '/' + name, method: 'GET', headers: {} }, rawRes);
        if (r instanceof Promise) await r;
        await new Promise(r2 => setImmediate(r2));
        return rawRes;
      }

      await fetchOnce('a.js');
      await fetchOnce('b.js');
      await fetchOnce('c.js');
      const before = readFileCalls;
      const cached = await fetchOnce('a.js');
      assert.ok(
        readFileCalls > before,
        'a.js must have been evicted by c.js insert (LRU) so refetching it requires a disk read'
      );
      assert.equal(cached._state.body.toString(), 'a');
    } finally {
      fs.promises.readFile = realReadFile;
      fs.rmSync(tmpDir, { recursive: true, force: true });
      Config.register('app', {});
    }
  });

  it('evicts older cached static files when aggregate byte cap is exceeded', async () => {
    const fsModule = await import('fs');
    const fs = fsModule.default.promises;
    const os = await import('os');
    const path = await import('path');
    const Config = (await import('../core/support/Config.js')).default;

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-byte-cap-'));

    try {
      Config.register('app', {
        env: 'production',
        staticFileCache: {
          maxFiles: 10,
          maxSize: 1024 * 1024,
          maxTotalBytes: 500
        }
      });

      const app = createMockApp({ env: 'production', static: true, staticRoot: tmpDir, shadowPublicPath: null });

      const pipeline = new RequestPipeline(app, { coreDir: tmpDir });

      const f1 = path.join(tmpDir, 'file1.txt');
      const f2 = path.join(tmpDir, 'file2.txt');
      const f3 = path.join(tmpDir, 'file3.txt');

      await fs.writeFile(f1, 'a'.repeat(200), 'utf8');
      await fs.writeFile(f2, 'b'.repeat(200), 'utf8');
      await fs.writeFile(f3, 'c'.repeat(200), 'utf8');

      const makeReq = (p, f) => ({
        path: p,
        headers: {},
        _staticFile: f
      });

      const makeRes = () => {
        const headers = {};
        let body = null;
        return {
          set: (k, v) => { headers[k] = v; },
          type: (t) => { headers['Content-Type'] = t; },
          send: (b) => { body = b; },
          status: () => { },
          headersSent: false
        };
      };

      let readCount = 0;
      const realReadFile = fs.readFile;
      fs.readFile = async (...args) => {
        readCount++;
        return realReadFile.apply(fs, args);
      };
      try {
        await execPipeline(pipeline, app, createMockRawReq('/file1.txt'), createMockRawRes());
        await execPipeline(pipeline, app, createMockRawReq('/file2.txt'), createMockRawRes());
        await execPipeline(pipeline, app, createMockRawReq('/file3.txt'), createMockRawRes());
        assert.equal(readCount, 3);

        await execPipeline(pipeline, app, createMockRawReq('/file2.txt'), createMockRawRes());
        await execPipeline(pipeline, app, createMockRawReq('/file3.txt'), createMockRawRes());
        assert.equal(readCount, 3, 'file2 and file3 must remain cached');

        await execPipeline(pipeline, app, createMockRawReq('/file1.txt'), createMockRawRes());
        assert.equal(readCount, 4, 'file1 must have been evicted to satisfy maxTotalBytes cap');
      } finally {
        fs.readFile = realReadFile;
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
      Config.register('app', {});
    }
  });

  it('returns 500 and logs error when static file stat throws EACCES', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-eacces-'));
    const filePath = path.join(tmpDir, 'forbidden.js');
    fs.writeFileSync(filePath, 'secret');

    let loggedError = null;
    const app = createMockApp({ static: true, staticRoot: tmpDir });
    appBridge.setLogger(app, { error: (msg) => { loggedError = msg; } });

    const realStat = fs.promises.stat;
    fs.promises.stat = async (p, ...args) => {
      if (typeof p === 'string' && p.includes('forbidden.js')) {
        const err = new Error('permission denied');
        err.code = 'EACCES';
        throw err;
      }
      return realStat(p, ...args);
    };

    try {
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
      const res = createMockRawRes();
      await execPipeline(pipeline, app, { url: '/forbidden.js', method: 'GET', headers: {} }, res);

      assert.equal(res._state.code, 500);
      assert.ok(loggedError && loggedError.includes('permission error'));
    } finally {
      fs.promises.stat = realStat;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not invoke fs.existsSync during static asset matching on request hot path', async () => {
    const fsModule = await import('node:fs');
    const os = await import('os');
    const path = await import('path');

    const tmpDir = fsModule.default.mkdtempSync(path.join(os.tmpdir(), 'dstrn-no-sync-'));
    fsModule.default.writeFileSync(path.join(tmpDir, 'bundle.js'), 'content');

    let syncCallCount = 0;
    const realExistsSync = fsModule.default.existsSync;
    fsModule.default.existsSync = (...args) => {
      syncCallCount++;
      return realExistsSync(...args);
    };

    try {
      const app = createMockApp({ static: true, staticRoot: tmpDir });
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
      const res = createMockRawRes();
      await execPipeline(pipeline, app, { url: '/bundle.js', method: 'GET', headers: {} }, res);

      assert.equal(syncCallCount, 0, 'no synchronous existsSync calls allowed in request hot path');
      assert.equal(res._state.ended, true);
    } finally {
      fsModule.default.existsSync = realExistsSync;
      fsModule.default.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('serves static files whose only dot is percent encoded', async () => {
    const fsModule = await import('node:fs');
    const os = await import('os');
    const path = await import('path');

    const tmpDir = fsModule.default.mkdtempSync(path.join(os.tmpdir(), 'dstrn-encdot-'));
    fsModule.default.writeFileSync(path.join(tmpDir, 'app.txt'), 'encoded dot body');

    try {
      const app = createMockApp({ static: true, staticRoot: tmpDir });
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
      const res = createMockRawRes();
      await execPipeline(pipeline, app, { url: '/app%2etxt', method: 'GET', headers: {} }, res);

      assert.equal(res._state.ended, true);
      assert.equal(String(res._state.body), 'encoded dot body');
    } finally {
      fsModule.default.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('sync compiled handler sees request context synchronously including nested sync calls', async () => {
    let handlerReq = null;
    let seenDirect = 'unset';
    let seenNested = 'unset';
    const nestedSync = () => { seenNested = RequestContext.get(); };
    const compiledFn = (req, res) => {
      handlerReq = req;
      seenDirect = RequestContext.get();
      nestedSync();
      res.send('ok');
      return true;
    };
    compiledFn.isAsync = false;

    const app = createMockApp();
    const rBuilder = new Router(app);
    const route = rBuilder.get('/test-sync-context', () => {}).route;
    routeBridge.setCompiled(route, compiledFn);
    appBridge.setRouter(app, rBuilder);

    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
    const res = createMockRawRes();
    await pipeline.handleNodeReq({ method: 'GET', url: '/test-sync-context', path: '/test-sync-context', headers: {} }, res);

    assert.strictEqual(seenDirect, handlerReq);
    assert.strictEqual(seenNested, handlerReq);
    assert.equal(compiledFn.isAsync, false);
    assert.equal(res._state.ended, true);
  });

  it('async-declared compiled handler keeps request context in continuations on first hit', async () => {
    let handlerReq = null;
    let capturedOnFirstHit = 'unset';
    const compiledFn = (req, res) => {
      handlerReq = req;
      return Promise.resolve().then(() => {
        capturedOnFirstHit = RequestContext.get();
        res.send('ok');
        return true;
      });
    };
    compiledFn.isAsync = true;

    const app = createMockApp();
    const rBuilder = new Router(app);
    const route = rBuilder.get('/test-async-declared', () => {}).route;
    routeBridge.setCompiled(route, compiledFn);
    appBridge.setRouter(app, rBuilder);

    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
    const res = createMockRawRes();
    await pipeline.handleNodeReq({ method: 'GET', url: '/test-async-declared', path: '/test-async-declared', headers: {} }, res);
    await new Promise(r => setTimeout(r, 10));

    assert.strictEqual(capturedOnFirstHit, handlerReq);
    assert.equal(compiledFn.isAsync, true);
    assert.equal(res._state.ended, true);
  });

  it('sync-classified compiled handler returning a promise throws diagnostic error through pipeline', async () => {
    const compiledFn = (req, res) => {
      resBridge.ensureCold(res).syncHandlerPromise = true;
      return Promise.resolve('ok');
    };
    compiledFn.isAsync = false;

    const app = createMockApp();
    let handledError = null;
    app.errorHandler.handle = (err, req, res) => {
      handledError = err;
      res.status(500).send('500 internal server error');
    };
    const rBuilder = new Router(app);
    const route = rBuilder.get('/test-sync-promise', () => {}).route;
    routeBridge.setCompiled(route, compiledFn);
    appBridge.setRouter(app, rBuilder);

    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
    const res = createMockRawRes();
    assert.doesNotThrow(() => {
      pipeline.handleNodeReq({ method: 'GET', url: '/test-sync-promise', path: '/test-sync-promise', headers: {} }, res);
    });
    await new Promise(r => setTimeout(r, 10));

    assert.ok(handledError instanceof DiagnosticError);
    assert.equal(handledError.isDiagnostic, true);
    assert.match(handledError.message, /sync-classified compiled route handler returned a promise/);
    assert.match(handledError.message, /declare the handler async/);
    assert.equal(compiledFn.isAsync, false);
    assert.equal(res._state.ended, true);
    assert.equal(res._state.code, 500);
  });

  it('logs abandoned rejection of a marked sync-classified handler promise', async () => {
    const compiledFn = (req, res) => {
      resBridge.ensureCold(res).syncHandlerPromise = true;
      return Promise.reject(new Error('handler boom'));
    };
    compiledFn.isAsync = false;

    const app = createMockApp();
    const logged = [];
    appBridge.setLogger(app, { error: (msg) => { logged.push(msg); }, warn: () => { } });
    let handledError = null;
    app.errorHandler.handle = (err) => { handledError = err; };
    const rBuilder = new Router(app);
    const route = rBuilder.get('/test-sync-reject', () => {}).route;
    routeBridge.setCompiled(route, compiledFn);
    appBridge.setRouter(app, rBuilder);

    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
    const res = createMockRawRes();
    pipeline.handleNodeReq({ method: 'GET', url: '/test-sync-reject', path: '/test-sync-reject', headers: {} }, res);
    await new Promise(r => setTimeout(r, 20));

    assert.ok(handledError instanceof DiagnosticError);
    assert.ok(logged.some((msg) => String(msg).includes('handler boom')), logged.join(' | '));
    assert.equal(compiledFn.isAsync, false);
  });

  it('respects domain restrictions during route dispatch', async () => {
    let capturedExecution = false;
    const compiledFn = () => {
      capturedExecution = true;
      return true;
    };
    compiledFn.isAsync = false;

    const app = createMockApp();
    appBridge.setRouter(app, new Router(app));
    app.router.domain('admin.dstrn.xyz', () => {
      app.router.get('/dashboard', compiledFn);
    });
    const domainRoute = routerBridge.getRoutes(app.router)[0];
    routeBridge.setCompiled(domainRoute, compiledFn);

    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });

    const unauthorizedReq = {
      method: 'GET',
      url: '/dashboard',
      headers: { host: 'public.dstrn.xyz' }
    };
    const res1 = createMockRawRes();
    await execPipeline(pipeline, app, unauthorizedReq, res1);
    assert.equal(capturedExecution, false);

    const authorizedReq = {
      method: 'GET',
      url: '/dashboard',
      headers: { host: 'admin.dstrn.xyz' }
    };
    const res2 = createMockRawRes();
    await execPipeline(pipeline, app, authorizedReq, res2);
    assert.equal(capturedExecution, true);
  });

  it('preserves domain parameters on request.params during route dispatch', async () => {
    let capturedParams = null;
    const compiledFn = (req) => {
      capturedParams = req.params;
      return true;
    };
    compiledFn.isAsync = false;

    const app = createMockApp();
    appBridge.setRouter(app, new Router(app));
    app.router.domain(':tenant.dstrn.xyz', () => {
      app.router.get('/dashboard', compiledFn);
    });
    const domainRoute = routerBridge.getRoutes(app.router)[0];
    routeBridge.setCompiled(domainRoute, compiledFn);

    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
    const req = {
      method: 'GET',
      url: '/dashboard',
      headers: { host: 'acme.dstrn.xyz' }
    };
    const res = createMockRawRes();
    await execPipeline(pipeline, app, req, res);
    assert.deepEqual(capturedParams, { tenant: 'acme' });
  });

  it('safely handles error handler exceptions without unhandled promise rejection', async () => {
    const app = createMockApp();
    app.errorHandler.handle = () => {
      throw new Error('error handler failed');
    };
    app.router.route = () => {
      return Promise.reject(new Error('route execution failed'));
    };

    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
    const req = createMockRawReq('/broken');
    const res = createMockRawRes();

    let unhandled = false;
    const onUnhandled = () => { unhandled = true; };
    process.on('unhandledRejection', onUnhandled);

    try {
      const result = pipeline.handleNodeReq(req, res);
      if (result instanceof Promise) {
        await result;
      }
      await new Promise(r => setTimeout(r, 20));
      assert.equal(unhandled, false);
      assert.equal(res._state.ended, true);
      assert.equal(res._state.code, 500);
    } finally {
      process.removeListener('unhandledRejection', onUnhandled);
    }
  });

  it('safely handles boot failure in nodeHandler without hanging', async () => {
    const app = createMockApp();
    app.boot = () => Promise.reject(new Error('database connection failed'));
    let handledErr = null;
    app.errorHandler.handle = (err, req, res) => {
      handledErr = err;
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('500 internal server error');
    };

    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
    const handler = pipeline.handler();
    const req = createMockRawReq('/boot-fail');
    const res = createMockRawRes();

    await handler(req, res);
    assert.equal(res._state.ended, true);
    assert.equal(res._state.code, 500);
    assert.ok(handledErr);
    assert.equal(handledErr.message, 'database connection failed');
  });

  it('falls back to 500 when error handler throws during boot failure', async () => {
    const app = createMockApp();
    app.boot = () => Promise.reject(new Error('boot failed'));
    app.errorHandler.handle = () => {
      throw new Error('logger failed');
    };

    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
    const handler = pipeline.handler();
    const req = createMockRawReq('/boot-fail');
    const res = createMockRawRes();

    await handler(req, res);
    assert.equal(res._state.ended, true);
    assert.equal(res._state.code, 500);
  });

  it('safely handles synchronous errors thrown in handleNodeReq dispatch', () => {
    const app = createMockApp();
    let handledError = null;
    app.errorHandler.handle = (err) => {
      handledError = err;
    };
    app.router.route = () => {
      throw new Error('sync throw in route');
    };

    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
    const req = createMockRawReq('/sync-fail');
    const res = createMockRawRes();

    assert.doesNotThrow(() => {
      pipeline.handleNodeReq(req, res);
    });
    assert.equal(handledError?.message, 'sync throw in route');
  });

  it('does not render 404 when response._redirected or response._abortScheduled is set', () => {
    let rendered404 = false;
    const app = createMockApp();
    app.errorHandler.renderError = (code) => {
      if (code === 404) rendered404 = true;
    };
    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
    const req = new Request(createMockRawReq('/test'), app);

    const resRedirect = new Response(createMockRawRes(), app, req);
    resBridge.ensureCold(resRedirect).redirected = true;
    pipeline.settleRoute(false, req, resRedirect);
    assert.equal(rendered404, false);

    const resAbort = new Response(createMockRawRes(), app);
    resAbort.req = req;
    resBridge.ensureCold(resAbort).abortScheduled = true;
    pipeline.settleRoute(false, req, resAbort);
    assert.equal(rendered404, false);
  });

  it('dispatches the latest static route when duplicate static routes are registered', () => {
    const app = createMockApp();
    let invoked = null;
    const rBuilder = new Router(app);
    const r1 = rBuilder.get('/test-dup', () => { invoked = 'first'; return true; }).route;
    const r2 = rBuilder.get('/test-dup-2', () => { invoked = 'second'; return true; }).route;
    routeBridge.setCompiled(r2, () => { invoked = 'second'; return true; });
    appBridge.setRouter(app, rBuilder);
    getRouterState(rBuilder).staticRoutes = new Map([['GET', { '/test-dup': [r1, r2] }]]);

    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
    const req = createMockRawReq('/test-dup');
    const res = createMockRawRes();
    pipeline.handleNodeReq(req, res);
    assert.equal(invoked, 'second');
  });

  it('does not render 404 when response._renderScheduled is set', () => {
    let rendered404 = false;
    const app = createMockApp();
    app.errorHandler.renderError = (code) => {
      if (code === 404) rendered404 = true;
    };
    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
    const req = new Request(createMockRawReq('/test'), app);
    const res = new Response(createMockRawRes(), app, req);
    resBridge.ensureCold(res).renderScheduled = true;
    pipeline.settleRoute(false, req, res);
    assert.equal(rendered404, false);
  });

  it('settleRoute awaits pending async flush', async () => {
    const app = createMockApp();
    let flushed = false;
    appBridge.setViews(app, {
      render: () => new Promise((resolve) => {
        setImmediate(() => {
          flushed = true;
          resolve('<html>ok</html>');
        });
      })
    });
    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
    const req = new Request(createMockRawReq('/test'), app);
    const res = new Response(createMockRawRes(), app, req);
    res.render('home');
    const result = pipeline.settleRoute(true, req, res);
    assert.ok(result instanceof Promise);
    await result;
    assert.equal(flushed, true);
  });

  it('preserves isAsync false on compiled route when cold view render returns promise on first invocation', async () => {
    const app = createMockApp();
    let handledError = null;
    app.errorHandler.handle = (err) => { handledError = err; };
    let invocations = 0;
    const compiledHandler = (req, res) => {
      invocations++;
      if (invocations === 1) {
        resBridge.ensureCold(res).coldViewRender = true;
        return Promise.resolve('cold');
      }
      return true;
    };
    compiledHandler.isAsync = false;

    const rBuilder = new Router(app);
    const r = rBuilder.get('/sync-persist', () => true).route;
    routeBridge.setCompiled(r, compiledHandler);
    appBridge.setRouter(app, rBuilder);

    const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
    const res1 = createMockRawRes();
    const result1 = pipeline.handleNodeReq(createMockRawReq('/sync-persist'), res1);
    if (result1 instanceof Promise) await result1;
    assert.equal(handledError, null);
    assert.equal(compiledHandler.isAsync, false);

    const res2 = createMockRawRes();
    pipeline.handleNodeReq(createMockRawReq('/sync-persist'), res2);
    assert.equal(handledError, null);
    assert.equal(compiledHandler.isAsync, false);
  });

  it('does not serve static files through symlinks escaping the static root', async () => {
    const fsModule = await import('node:fs');
    const os = await import('os');
    const path = await import('path');

    const tmpDir = fsModule.default.mkdtempSync(path.join(os.tmpdir(), 'dstrn-symlink-'));
    const outsideDir = fsModule.default.mkdtempSync(path.join(os.tmpdir(), 'dstrn-symlink-out-'));
    fsModule.default.writeFileSync(path.join(outsideDir, 'secret.txt'), 'outside secret body');
    fsModule.default.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(tmpDir, 'linked.txt'));

    try {
      const app = createMockApp({ static: true, staticRoot: tmpDir });
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
      const res = createMockRawRes();
      await execPipeline(pipeline, app, { url: '/linked.txt', method: 'GET', headers: {} }, res);

      assert.notEqual(res._state.body && String(res._state.body), 'outside secret body');
    } finally {
      fsModule.default.rmSync(tmpDir, { recursive: true, force: true });
      fsModule.default.rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it('serves a cached gzip variant for compressible static files and keeps Head correct', async () => {
    const fsModule = await import('node:fs');
    const os = await import('os');
    const path = await import('path');
    const zlib = await import('node:zlib');

    const tmpDir = fsModule.default.mkdtempSync(path.join(os.tmpdir(), 'dstrn-static-gzip-'));
    const body = 'dstrn static gzip body '.repeat(120);
    fsModule.default.writeFileSync(path.join(tmpDir, 'app.txt'), body);

    try {
      const app = createMockApp({ static: true, staticRoot: tmpDir });
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });

      const res = createMockRawRes();
      await execPipeline(pipeline, app, { url: '/app.txt', method: 'GET', headers: { 'accept-encoding': 'gzip' } }, res);
      assert.equal(res._state.headers['Content-Encoding'], 'gzip');
      assert.equal(zlib.gunzipSync(res._state.body).toString('utf8'), body);
      const gzipLength = Number(res._state.headers['Content-Length']);
      assert.equal(gzipLength, res._state.body.length);
      assert.ok(String(res._state.headers.ETag).includes('-gzip'));

      const headRes = createMockRawRes();
      await execPipeline(pipeline, app, { url: '/app.txt', method: 'HEAD', headers: { 'accept-encoding': 'gzip' } }, headRes);
      assert.equal(headRes._state.headers['Content-Encoding'], 'gzip');
      assert.equal(Number(headRes._state.headers['Content-Length']), gzipLength);
      assert.equal(headRes._state.body, null);

      const plainRes = createMockRawRes();
      await execPipeline(pipeline, app, { url: '/app.txt', method: 'GET', headers: {} }, plainRes);
      assert.equal(plainRes._state.headers['Content-Encoding'], undefined);
      assert.equal(String(plainRes._state.body), body);
    } finally {
      fsModule.default.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('revalidates production static cache entries after the short ttl window', async () => {
    const fsModule = await import('node:fs');
    const os = await import('os');
    const path = await import('path');

    const tmpDir = fsModule.default.mkdtempSync(path.join(os.tmpdir(), 'dstrn-static-ttl-'));
    const filePath = path.join(tmpDir, 'app.txt');
    fsModule.default.writeFileSync(filePath, 'first body');

    try {
      const app = createMockApp({ static: true, staticRoot: tmpDir });
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });

      const firstRes = createMockRawRes();
      await execPipeline(pipeline, app, { url: '/app.txt', method: 'GET', headers: {} }, firstRes);
      assert.equal(String(firstRes._state.body), 'first body');

      const future = new Date(Date.now() + 5000);
      fsModule.default.writeFileSync(filePath, 'second body');
      fsModule.default.utimesSync(filePath, future, future);

      const staleRes = createMockRawRes();
      await execPipeline(pipeline, app, { url: '/app.txt', method: 'GET', headers: {} }, staleRes);
      assert.equal(String(staleRes._state.body), 'first body');

      await new Promise(r => setTimeout(r, 300));

      const freshRes = createMockRawRes();
      await execPipeline(pipeline, app, { url: '/app.txt', method: 'GET', headers: {} }, freshRes);
      assert.equal(String(freshRes._state.body), 'second body');
    } finally {
      fsModule.default.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});