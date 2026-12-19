/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import App from '../core/App.js';
import Config from '../core/support/Config.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import RequestPipeline from '../core/http/RequestPipeline.js';
import BasicAuth from '../core/http/BasicAuth.js';
import TlsResolver from '../core/http/TlsResolver.js';
import DatabaseSessionDriver from '../core/session/DatabaseSessionDriver.js';
import Hash from '../core/support/Hash.js';
import { SYM_CTX_MARKER, SYM_CTX_STATE } from '../core/http/HttpState.js';
import { createRequestCold, cloneRequestCold, ensureRequestCold, cleanupRequestTempFiles } from '../core/http/RequestState.js';
import { retainUploadedFile } from '../core/support/RuntimeState.js';
import { createMockReq, createMockRes } from './_mocks.js';
import { csrfSignature } from '../core/support/InternalHelpers.js';
import crypto from 'node:crypto';

function registerAppConfig(extra = {}) {
  Config.register('app', {
    env: 'production',
    debug: false,
    shield: false,
    sessionDriver: 'memory',
    key: 'http-request-test-key',
    ...extra
  });
}

function makeNativeCtx(state, extra = {}) {
  const ctx = {
    method: 'POST',
    url: '/submit',
    path: '/submit',
    originalUrl: '/submit',
    headers: { 'content-type': 'application/json', host: 'localhost' },
    ...extra
  };
  ctx[SYM_CTX_MARKER] = true;
  ctx[SYM_CTX_STATE] = {
    aborted: false,
    oversize: false,
    bodyDone: true,
    chunks: [],
    stream: null,
    promise: Promise.resolve(),
    streamHeaders: null,
    bodyPromiseDone: null,
    ...state
  };
  return ctx;
}

describe('http request streaming, csrf cookie, and static serving', () => {
  it('native stream queues chunks written during backpressure and flushes them in order on drain', async () => {
    registerAppConfig();
    const app = new App();
    const written = [];
    let writableCallback = null;
    let allowWrite = false;
    const mockNativeRes = {
      writeStatus() { },
      writeHeader() { },
      cork(fn) { fn(); },
      onAborted() { },
      onWritable(cb) { writableCallback = cb; },
      write(buf) {
        written.push(buf.toString());
        return allowWrite;
      },
      end() { }
    };
    const res = new Response(mockNativeRes, app);
    const results = [];
    let writerDone = false;
    res.stream(async (write, close) => {
      const first = write('first');
      const second = write('second');
      const third = write('third');
      results.push(await first);
      results.push(await second);
      results.push(await third);
      close();
      writerDone = true;
    });

    await new Promise(r => setTimeout(r, 10));
    assert.equal(writerDone, false);
    assert.deepEqual(written, ['first']);

    allowWrite = true;
    assert.equal(typeof writableCallback, 'function');
    writableCallback();

    await new Promise(r => setTimeout(r, 10));
    assert.equal(writerDone, true);
    assert.deepEqual(written, ['first', 'second', 'third']);
    assert.deepEqual(results, [true, true, true]);
    await app.close();
  });

  it('native stream close waits for queued writes to drain before ending', async () => {
    registerAppConfig();
    const app = new App();
    const written = [];
    let writableCallback = null;
    let allowWrite = false;
    let ended = false;
    const mockNativeRes = {
      writeStatus() { },
      writeHeader() { },
      cork(fn) { fn(); },
      onAborted() { },
      onWritable(cb) { writableCallback = cb; },
      write(buf) {
        written.push(buf.toString());
        return allowWrite;
      },
      end() { ended = true; }
    };
    const res = new Response(mockNativeRes, app);
    res.stream(async (write, close) => {
      write('first');
      write('second');
      close();
    });

    await new Promise(r => setTimeout(r, 10));
    assert.deepEqual(written, ['first']);
    assert.equal(ended, false);

    allowWrite = true;
    writableCallback();

    await new Promise(r => setTimeout(r, 10));
    assert.deepEqual(written, ['first', 'second']);
    assert.equal(ended, true);
    await app.close();
  });

  it('native stream resolves queued writes false on abort', async () => {
    registerAppConfig();
    const app = new App();
    let abortCallback = null;
    const mockNativeRes = {
      writeStatus() { },
      writeHeader() { },
      cork(fn) { fn(); },
      onAborted(cb) { abortCallback = cb; },
      onWritable() { },
      write() { return false; },
      end() { }
    };
    const res = new Response(mockNativeRes, app);
    let writeResult = null;
    res.stream(async (write) => {
      const first = write('chunk');
      const queued = write('queued');
      await first;
      writeResult = await queued;
    });

    await new Promise(r => setTimeout(r, 10));
    abortCallback();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(writeResult, false);
    await app.close();
  });

  it('native stream writer rejection after a write throw still ends the response', async () => {
    registerAppConfig();
    const app = new App();
    let endCalls = 0;
    const mockNativeRes = {
      writeStatus() { },
      writeHeader() { },
      cork(fn) { fn(); },
      onAborted() { },
      onWritable() { },
      write() { throw new Error('write exploded'); },
      end() { endCalls++; }
    };
    const res = new Response(mockNativeRes, app);
    res.stream(async (write) => {
      const ok = await write('chunk');
      if (!ok) throw new Error('write failed');
    });

    await new Promise(r => setTimeout(r, 20));
    assert.equal(endCalls, 1);
    await app.close();
  });

  it('native stream tolerates an abort callback fired synchronously during registration', async () => {
    registerAppConfig();
    const app = new App();
    const mockNativeRes = {
      writeStatus() { },
      writeHeader() { },
      cork(fn) { fn(); },
      onAborted(cb) { cb(); },
      onWritable() { },
      write() { return true; },
      end() { }
    };
    const res = new Response(mockNativeRes, app);
    let writeResult = null;
    res.stream(async (write) => {
      writeResult = await write('chunk');
    });

    await new Promise(r => setTimeout(r, 20));
    assert.equal(writeResult, false);
    await app.close();
  });

  it('aborted native buffer body rejects instead of resolving empty', async () => {
    registerAppConfig();
    const ctx = makeNativeCtx({ aborted: true, chunks: [Buffer.from('{"a":1}')] });
    const req = new Request(ctx, null);
    await assert.rejects(req.ensureBodyParsed(), /request body too large/);
  });

  it('intact native buffer body still parses from chunks', async () => {
    registerAppConfig();
    const ctx = makeNativeCtx({ chunks: [Buffer.from('{"a":'), Buffer.from('1}')] });
    const req = new Request(ctx, null);
    await req.ensureBodyParsed();
    assert.deepEqual(req.body, { a: 1 });
  });

  it('cloned request does not share an in-flight parse promise and receives the parsed body', async () => {
    registerAppConfig();
    const src = new Request(null, null);
    src.method = 'POST';
    let resolveParse;
    const gate = new Promise(resolve => { resolveParse = resolve; });
    ensureRequestCold(src).parseBodyPromise = gate.then(() => { src.body = { cloned: true }; });

    const target = new Request(null, null);
    cloneRequestCold(src, target);
    assert.notEqual(ensureRequestCold(target).parseBodyPromise, ensureRequestCold(src).parseBodyPromise);

    resolveParse();
    await ensureRequestCold(target).parseBodyPromise;
    assert.deepEqual(target.body, { cloned: true });
  });

  it('cloned request copies an already completed body with a settled parse promise', async () => {
    registerAppConfig();
    const src = new Request(null, null);
    src.body = { done: true };
    ensureRequestCold(src).parseBodyPromise = Promise.resolve();

    const target = new Request(null, null);
    cloneRequestCold(src, target);
    assert.deepEqual(target.body, { done: true });
    await ensureRequestCold(target).parseBodyPromise;
    assert.deepEqual(target.body, { done: true });
  });

  it('request cold state has no dead bodyPromise field', () => {
    assert.equal(Object.hasOwn(createRequestCold(), 'bodyPromise'), false);
  });

  it('explicit tls ca path that is missing fails resolution', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-tls-'));
    const prevCwd = process.cwd();
    const errors = [];
    const warnings = [];
    try {
      const certPath = path.join(tmpDir, 'custom.crt');
      const keyPath = path.join(tmpDir, 'custom.key');
      fs.writeFileSync(certPath, 'CERT');
      fs.writeFileSync(keyPath, 'KEY');
      process.chdir(tmpDir);
      Config.register('app', {
        url: 'https://example.com'
      });
      Config.register('tls', { cert: certPath, key: keyPath, ca: path.join(tmpDir, 'missing-ca.crt') });
      const resolved = TlsResolver.resolve({ error: m => errors.push(m), warn: m => warnings.push(m) });
      assert.equal(resolved, null);
      assert.ok(errors.some(m => m.includes('ca file not found')));
      assert.equal(warnings.length, 0);
    } finally {
      process.chdir(prevCwd);
      Config.register('tls', {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('cleanupRequestTempFiles unlinks asynchronously and preserves retained files', async () => {
    const tmpFile = path.join(os.tmpdir(), `dfw-temp-${Date.now()}.tmp`);
    const retainedFile = path.join(os.tmpdir(), `dfw-temp-retain-${Date.now()}.tmp`);
    fs.writeFileSync(tmpFile, 'temporary');
    fs.writeFileSync(retainedFile, 'retained');
    try {
      const req = new Request({ method: 'POST', url: '/upload', headers: {} }, null);
      req.files = { avatar: [{ path: tmpFile, originalFilename: 'a.png' }] };
      cleanupRequestTempFiles(req);
      assert.equal(req.files, undefined);

      const req2 = new Request({ method: 'POST', url: '/upload', headers: {} }, null);
      const retained = { path: retainedFile, originalFilename: 'b.png' };
      retainUploadedFile(retained);
      req2.files = { avatar: [retained] };
      cleanupRequestTempFiles(req2);

      const deadline = Date.now() + 2000;
      while (fs.existsSync(tmpFile) && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 5));
      }
      assert.equal(fs.existsSync(tmpFile), false);
      assert.equal(fs.existsSync(retainedFile), true);
    } finally {
      try { fs.unlinkSync(retainedFile); } catch { }
      try { fs.unlinkSync(tmpFile); } catch { }
    }
  });

  it('basic auth rejects a bare colon header against empty configured credentials', async () => {
    Config.register('auth', { basic: {} });
    const mw = BasicAuth.middleware('', '');
    const token = Buffer.from(':').toString('base64');
    const req = createMockReq({ headers: { authorization: `Basic ${token}` } });
    const res = createMockRes();
    let nextCalled = false;
    await mw(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  });

  it('basic auth rejects a bare colon header against configured credentials', async () => {
    Config.register('auth', { basic: {} });
    const mw = BasicAuth.middleware('admin', 'secret');
    const token = Buffer.from(':').toString('base64');
    const req = createMockReq({ headers: { authorization: `Basic ${token}` } });
    const res = createMockRes();
    let nextCalled = false;
    await mw(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  });

  it('basic auth treats empty instance credentials as unconfigured and falls back to config', async () => {
    Config.register('auth', { basic: { username: 'cfguser', password: 'cfgpass' } });
    try {
      const mw = BasicAuth.middleware({ username: '', password: '' });
      const token = Buffer.from('cfguser:cfgpass').toString('base64');
      const req = createMockReq({ headers: { authorization: `Basic ${token}` } });
      const res = createMockRes();
      let nextCalled = false;
      await mw(req, res, () => { nextCalled = true; });
      assert.equal(nextCalled, true);
    } finally {
      Config.register('auth', { basic: {} });
    }
  });

  it('database session decrypt failure log redacts the raw session id', async () => {
    registerAppConfig({ debug: true });
    const driver = new DatabaseSessionDriver({ query: async () => [{ data: 'garbage', expires_at: Date.now() + 60000 }] });
    driver.ensureTable = async () => { };
    const originalWarn = console.warn;
    const originalLog = globalThis.Log;
    const logged = [];
    console.warn = (msg) => logged.push(String(msg));
    globalThis.Log = { debug: (msg) => logged.push(String(msg)) };
    try {
      const found = await driver.find('raw-secret-session-id');
      assert.equal(found, null);
    } finally {
      console.warn = originalWarn;
      globalThis.Log = originalLog;
    }
    assert.equal(logged.length, 1);
    assert.equal(logged[0].includes('raw-secret-session-id'), false);
    assert.ok(logged[0].includes(Hash.fingerprint('raw-secret-session-id').slice(0, 8)));
  });

  it('production static files get moderate caching while framework assets stay immutable', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-static-'));
    fs.writeFileSync(path.join(tmpDir, 'robots.txt'), 'User-agent: *');
    fs.mkdirSync(path.join(tmpDir, 'css'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'css', 'dstrn.css'), 'body{}');
    registerAppConfig();
    const app = new App({ basePath: tmpDir, env: 'production', enableWatcher: false, enableQueue: false });
    app.serveStatic(tmpDir);
    try {
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });

      const headers1 = await serveStaticOnce(pipeline, app, '/robots.txt');
      assert.equal(headers1['Cache-Control'], 'public, max-age=3600, must-revalidate');
      assert.ok(headers1['ETag']);

      const headers2 = await serveStaticOnce(pipeline, app, '/css/dstrn.css');
      assert.equal(headers2['Cache-Control'], 'public, max-age=31536000, immutable');
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('numeric trustProxy ignores x-real-ip and falls back to socket ip', () => {
    Config.register('app', { trustProxy: 1 });
    try {
      const req = new Request(
        { headers: { 'x-real-ip': '198.51.100.10' }, socket: { remoteAddress: '10.0.0.1' } },
        { config: { app: { trustProxy: 1 } } }
      );
      assert.equal(req.ip, '10.0.0.1');
    } finally {
      Config.register('app', {});
    }
  });

  it('numeric trustProxy still resolves x-forwarded-for positionally', () => {
    Config.register('app', { trustProxy: 1 });
    try {
      const req = new Request(
        { headers: { 'x-forwarded-for': '1.1.1.1, 2.2.2.2', 'x-real-ip': '198.51.100.10' }, socket: { remoteAddress: '10.0.0.1' } },
        { config: { app: { trustProxy: 1 } } }
      );
      assert.equal(req.ip, '2.2.2.2');
    } finally {
      Config.register('app', {});
    }
  });

  it('predicate trustProxy rejects x-real-ip from an untrusted socket', () => {
    Config.register('app', { trustProxy: ['127.0.0.1'] });
    try {
      const req = new Request(
        { headers: { 'x-real-ip': '198.51.100.10' }, socket: { remoteAddress: '10.0.0.1' } },
        { config: { app: { trustProxy: ['127.0.0.1'] } } }
      );
      assert.equal(req.ip, '10.0.0.1');
    } finally {
      Config.register('app', {});
    }
  });

  it('predicate trustProxy still accepts x-real-ip from a trusted socket', () => {
    Config.register('app', { trustProxy: true });
    try {
      const req = new Request(
        { headers: { 'x-real-ip': '198.51.100.10' }, socket: { remoteAddress: '10.0.0.1' } },
        { config: { app: { trustProxy: true } } }
      );
      assert.equal(req.ip, '198.51.100.10');
    } finally {
      Config.register('app', {});
    }
  });

  it('csrf secret cookie is signed and named __Host- when the cookie carries Secure', () => {
    const key = 'csrf-signing-test-key-32-characters';
    Config.register('app', { key, env: 'production' });
    Config.register('session', {});
    try {
      const req = new Request({ method: 'GET', url: '/', headers: {} }, { env: 'production' });
      const calls = [];
      req.res = { cookie: (name, val, opts) => calls.push({ name, val, opts }) };
      const token = req.csrfToken();
      assert.ok(token.includes('.'));
      assert.equal(calls.length, 1);
      assert.equal(calls[0].name, '__Host-_csrf');
      assert.equal(calls[0].opts.secure, true);
      assert.match(calls[0].val, /^v1\.\d+\.[0-9a-f]{32}\.[0-9a-f]{64}$/);
      assert.equal(req.verifyCsrfToken(token), true);
    } finally {
      Config.register('session', {});
    }
  });

  it('csrf secret cookie keeps the plain name without Secure and with a configured domain', () => {
    const key = 'csrf-signing-test-key-32-characters';
    Config.register('app', { key, env: 'local' });
    Config.register('session', {});
    try {
      const localReq = new Request({ method: 'GET', url: '/', headers: {} }, { env: 'local' });
      const localCalls = [];
      localReq.res = { cookie: (name, val, opts) => localCalls.push({ name, val, opts }) };
      localReq.csrfToken();
      assert.equal(localCalls[0].name, '_csrf');
      assert.equal(localCalls[0].opts.secure, false);

      Config.register('session', { domain: 'example.com' });
      Config.register('app', { key, env: 'production' });
      const domainReq = new Request({ method: 'GET', url: '/', headers: {} }, { env: 'production' });
      const domainCalls = [];
      domainReq.res = { cookie: (name, val, opts) => domainCalls.push({ name, val, opts }) };
      domainReq.csrfToken();
      assert.equal(domainCalls[0].name, '_csrf');
      assert.equal(domainCalls[0].opts.domain, 'example.com');
    } finally {
      Config.register('session', {});
    }
  });

  it('csrf verify accepts a token under a valid signed secret cookie from a prior response', () => {
    const key = 'csrf-signing-test-key-32-characters';
    Config.register('app', { key, env: 'production' });
    Config.register('session', {});
    const mintReq = new Request({ method: 'GET', url: '/', headers: {} }, { env: 'production' });
    const calls = [];
    mintReq.res = { cookie: (name, val) => calls.push({ name, val }) };
    const token = mintReq.csrfToken();
    const signed = calls[0].val;

    const nextReq = new Request(
      { method: 'POST', url: '/', headers: { cookie: `${calls[0].name}=${encodeURIComponent(signed)}` } },
      { env: 'production' }
    );
    assert.equal(nextReq.verifyCsrfToken(token), true);
  });

  it('csrf verify rejects legacy unsigned, tampered, and expired secret cookies', () => {
    const key = 'csrf-signing-test-key-32-characters';
    Config.register('app', { key, env: 'production' });
    Config.register('session', {});
    const ts = Date.now().toString(36);
    const legacyToken = `${ts}.${csrfSignature(key, 'rawsecret', ts)}`;

    const legacyReq = new Request(
      { method: 'POST', url: '/', headers: { cookie: '__Host-_csrf=rawsecret' } },
      { env: 'production' }
    );
    assert.equal(legacyReq.verifyCsrfToken(legacyToken), false);

    const secret = 'a'.repeat(32);
    const sign = (expiresAt, value) => crypto.createHmac('sha256', key).update(`v1.${expiresAt}.${value}`).digest('hex');
    const future = Date.now() + 60000;
    const tampered = `v1.${future}.${secret}.${sign(future, 'b'.repeat(32))}`;
    const tamperedReq = new Request(
      { method: 'POST', url: '/', headers: { cookie: `__Host-_csrf=${tampered}` } },
      { env: 'production' }
    );
    assert.equal(tamperedReq.verifyCsrfToken(`${ts}.${csrfSignature(key, secret, ts)}`), false);

    const past = Date.now() - 1000;
    const expired = `v1.${past}.${secret}.${sign(past, secret)}`;
    const expiredReq = new Request(
      { method: 'POST', url: '/', headers: { cookie: `__Host-_csrf=${expired}` } },
      { env: 'production' }
    );
    assert.equal(expiredReq.verifyCsrfToken(`${ts}.${csrfSignature(key, secret, ts)}`), false);
  });

  it('csrf verify rejects a signed blob presented under the wrong cookie name or behind a junk first duplicate', () => {
    const key = 'csrf-signing-test-key-32-characters';
    Config.register('app', { key, env: 'production' });
    Config.register('session', {});
    const mintReq = new Request({ method: 'GET', url: '/', headers: {} }, { env: 'production' });
    const calls = [];
    mintReq.res = { cookie: (name, val) => calls.push({ name, val }) };
    const token = mintReq.csrfToken();
    const signed = calls[0].val;

    const wrongNameReq = new Request(
      { method: 'POST', url: '/', headers: { cookie: `_csrf=${encodeURIComponent(signed)}` } },
      { env: 'production' }
    );
    assert.equal(wrongNameReq.verifyCsrfToken(token), false);

    const duplicateReq = new Request(
      { method: 'POST', url: '/', headers: { cookie: `__Host-_csrf=junk; __Host-_csrf=${encodeURIComponent(signed)}` } },
      { env: 'production' }
    );
    assert.equal(duplicateReq.verifyCsrfToken(token), false);
  });

  it('csrf mint rotates a legacy unsigned cookie to a fresh signed secret', () => {
    const key = 'csrf-signing-test-key-32-characters';
    Config.register('app', { key, env: 'production' });
    Config.register('session', {});
    const req = new Request(
      { method: 'GET', url: '/', headers: { cookie: '__Host-_csrf=rawsecret' } },
      { env: 'production' }
    );
    const calls = [];
    req.res = { cookie: (name, val, opts) => calls.push({ name, val, opts }) };
    const token = req.csrfToken();
    assert.equal(calls.length, 1);
    assert.equal(calls[0].name, '__Host-_csrf');
    assert.match(calls[0].val, /^v1\.\d+\.[0-9a-f]{32}\.[0-9a-f]{64}$/);
    assert.equal(calls[0].val.includes('rawsecret'), false);
    assert.equal(req.verifyCsrfToken(token), true);
  });

  it('static stage serves storage files through the framework public/storage symlink only', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-storage-'));
    const storagePublic = path.join(tmpDir, 'storage', 'public');
    const publicDir = path.join(tmpDir, 'public');
    const outsideDir = path.join(tmpDir, 'outside');
    fs.mkdirSync(storagePublic, { recursive: true });
    fs.mkdirSync(publicDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(storagePublic, 'photo.jpg'), 'jpeg-bytes');
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret-bytes');
    fs.symlinkSync(storagePublic, path.join(publicDir, 'storage'), 'dir');
    fs.symlinkSync(outsideDir, path.join(storagePublic, 'nested'), 'dir');
    fs.symlinkSync(path.join(outsideDir, 'secret.txt'), path.join(storagePublic, 'linked.txt'), 'file');
    fs.symlinkSync(outsideDir, path.join(publicDir, 'evil'), 'dir');
    Config.register('storage', {});
    registerAppConfig();
    const app = new App({ basePath: tmpDir, env: 'production', enableWatcher: false, enableQueue: false });
    app.serveStatic(publicDir);
    try {
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });

      const photo = await serveStaticFull(pipeline, app, '/storage/photo.jpg');
      assert.equal(photo.code, 200);
      assert.equal(photo.body, 'jpeg-bytes');

      const evil = await serveStaticFull(pipeline, app, '/evil/secret.txt');
      assert.equal(evil.body.includes('secret-bytes'), false);

      const nested = await serveStaticFull(pipeline, app, '/storage/nested/secret.txt');
      assert.equal(nested.body.includes('secret-bytes'), false);

      const linked = await serveStaticFull(pipeline, app, '/storage/linked.txt');
      assert.equal(linked.body.includes('secret-bytes'), false);
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('static stage rejects a storage symlink whose target is not the framework storage public root', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-storage-'));
    const storagePublic = path.join(tmpDir, 'storage', 'public');
    const publicDir = path.join(tmpDir, 'public');
    const outsideDir = path.join(tmpDir, 'outside');
    fs.mkdirSync(storagePublic, { recursive: true });
    fs.mkdirSync(publicDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret-bytes');
    fs.symlinkSync(outsideDir, path.join(publicDir, 'storage'), 'dir');
    Config.register('storage', {});
    registerAppConfig();
    const app = new App({ basePath: tmpDir, env: 'production', enableWatcher: false, enableQueue: false });
    app.serveStatic(publicDir);
    try {
      const pipeline = new RequestPipeline(app, { coreDir: '/fake' });
      const res = await serveStaticFull(pipeline, app, '/storage/secret.txt');
      assert.equal(res.body.includes('secret-bytes'), false);
    } finally {
      await app.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

async function serveStaticOnce(pipeline, app, url) {
  const state = { headers: {} };
  const chunks = [];
  const rawRes = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    writeHead(code, headers) {
      this.statusCode = code;
      this.headersSent = true;
      Object.assign(state.headers, headers || {});
    },
    setHeader(k, v) { state.headers[k] = v; },
    getHeader(k) { return state.headers[k]; },
    write(chunk) { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; },
    end(chunk) {
      if (chunk !== undefined && chunk !== null && chunk !== '') chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      this.headersSent = true;
      this.writableEnded = true;
    },
    once() { },
    on() { }
  };
  const res = new Response(rawRes, app, null);
  const req = new Request({ url, method: 'GET', headers: {} }, app);
  await pipeline.execute(req, res);
  return state.headers;
}

async function serveStaticFull(pipeline, app, url) {
  const state = { code: 200, headers: {} };
  const chunks = [];
  const rawRes = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    writeHead(code, headers) {
      state.code = code;
      this.statusCode = code;
      this.headersSent = true;
      Object.assign(state.headers, headers || {});
    },
    setHeader(k, v) { state.headers[k] = v; },
    getHeader(k) { return state.headers[k]; },
    write(chunk) { chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))); return true; },
    end(chunk) {
      if (chunk !== undefined && chunk !== null && chunk !== '') chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      state.code = this.statusCode || state.code;
      this.headersSent = true;
      this.writableEnded = true;
    },
    once() { },
    on() { }
  };
  const res = new Response(rawRes, app, null);
  const req = new Request({ url, method: 'GET', headers: {} }, app);
  await pipeline.execute(req, res);
  return { code: state.code, headers: state.headers, body: Buffer.concat(chunks).toString() };
}
