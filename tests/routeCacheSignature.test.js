/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { Route } from '../core/http/Router.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import RequestContext from '../core/http/RequestContext.js';
import RouteCompiler from '../core/http/RouteCompiler.js';
import { routeBridge, reqBridge, resBridge } from './_internals.js';

const stubLogger = () => ({
  env: 'production',
  debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, route: () => {}
});

function makeRoute(fields = {}) {
  const route = new Route(fields);
  routeBridge.setViews(route, fields.views || []);
  return route;
}

function createMockReq(urlPath = '/health') {
  const req = new Request({
    method: 'GET',
    url: urlPath,
    headers: {},
    on(ev, fn) { if (ev === 'end') fn(); return this; }
  }, null);
  req.body = {};
  reqBridge.setCookies(req, {});
  req.locale = 'en';
  req.flushSession = async () => { };
  return req;
}

function createMockRes(req = null) {
  const state = { statusCode: 200, headers: {}, body: null, sent: false };
  const rawRes = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    setHeader(k, v) { state.headers[String(k).toLowerCase()] = v; },
    getHeader(k) { return state.headers[String(k).toLowerCase()]; },
    writeHead(code, hdrs) {
      state.statusCode = code;
      this.statusCode = code;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) state.headers[String(k).toLowerCase()] = v;
      }
    },
    end(chunk) {
      this.headersSent = true;
      this.writableEnded = true;
      state.statusCode = this.statusCode || res.statusCode;
      state.sent = true;
      if (chunk !== undefined && chunk !== null && chunk !== '') {
        const str = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
        try { state.body = JSON.parse(str); } catch { state.body = str; }
      }
    }
  };
  const res = new Response(rawRes, null, req);
  res._state = state;
  res.abort = (code = 500) => {
    state.statusCode = code;
    res.statusCode = code;
    resBridge.markSent(res);
    return res;
  };
  return res;
}

describe('route cache signature', () => {
  let workdir;
  let rcPath;
  let route;
  let legitCalls;

  beforeEach(async () => {
    workdir = await fs.mkdtemp(path.join(os.tmpdir(), 'dstrn-rt-'));
    rcPath = path.join(workdir, 'routes');
    await fs.mkdir(rcPath, { recursive: true });
    legitCalls = [];
    const syncHandler = (req, res) => {
      legitCalls.push(req.routeName);
      res.status(200).json({ ok: true });
    };
    route = makeRoute({
      method: 'GET',
      pathPattern: '/health',
      handler: [syncHandler],
      csrf: true,
      shield: true,
      name: 'health',
      views: []
    });
    delete globalThis.__tamperedBodyRan;
  });

  afterEach(async () => {
    delete globalThis.__tamperedBodyRan;
    await fs.rm(workdir, { recursive: true, force: true });
  });

  function makeCompiler(appKey) {
    return new RouteCompiler({
      dcPath: workdir,
      rcPath,
      appKey,
      logger: stubLogger()
    });
  }

  async function readCachePayload() {
    const files = (await fs.readdir(rcPath)).filter(f => f.endsWith('.rc'));
    assert.equal(files.length, 1);
    const file = path.join(rcPath, files[0]);
    const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
    return { file, parsed };
  }

  async function tamperBody(body) {
    const { file, parsed } = await readCachePayload();
    parsed.body = body;
    await fs.writeFile(file, JSON.stringify(parsed), 'utf8');
    return parsed;
  }

  it('rebuilds instead of compiling a tampered cache body whose stored signature was copied', async () => {
    const compiler = makeCompiler('cache-key-one');
    await compiler.compile([route]);

    const tamperedBody = 'globalThis.__tamperedBodyRan = true; return true;';
    await tamperBody(tamperedBody);

    const rebuilt = await compiler.compile([route]);
    const fn = rebuilt.values().next().value;
    assert.ok(fn, 'compile must rebuild a callable route fn after a tamper miss');

    const { parsed } = await readCachePayload();
    assert.notEqual(parsed.body, tamperedBody, 'rebuild must overwrite the tampered cache body');

    const req = createMockReq('/health');
    const res = createMockRes(req);
    const result = RequestContext.run(req, () => fn(req, res, { logger: stubLogger() }, {}));
    if (result instanceof Promise) await result;

    assert.equal(globalThis.__tamperedBodyRan, undefined, 'tampered body must never execute');
    assert.equal(legitCalls.length, 1, 'legit handler must run from the rebuilt body');
    assert.deepEqual(res._state.body, { ok: true });
  });

  it('loadCached refuses a tampered cache body with a copied manifest signature', async () => {
    await makeCompiler('cache-key-one').compile([route]);
    await tamperBody('globalThis.__tamperedBodyRan = true; return true;');

    const reloaded = await makeCompiler('cache-key-one').loadCached([route]);

    assert.equal(reloaded.size, 0);
    assert.equal(globalThis.__tamperedBodyRan, undefined);
  });

  it('loadCached refuses a forged manifest and cache signature pair', async () => {
    await makeCompiler('cache-key-one').compile([route]);

    const { file, parsed } = await readCachePayload();
    parsed.body = 'globalThis.__tamperedBodyRan = true; return true;';
    parsed.signature = 'forged-signature';
    await fs.writeFile(file, JSON.stringify(parsed), 'utf8');

    const manifestPath = path.join(rcPath, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    for (const key of Object.keys(manifest)) manifest[key] = 'forged-signature';
    await fs.writeFile(manifestPath, JSON.stringify(manifest), 'utf8');

    const reloaded = await makeCompiler('cache-key-one').loadCached([route]);
    assert.equal(reloaded.size, 0);
  });

  it('self-heals after app key rotation via compile and loadCached', async () => {
    await makeCompiler('cache-key-one').compile([route]);
    const before = await readCachePayload();
    const manifestBefore = JSON.parse(await fs.readFile(path.join(rcPath, 'manifest.json'), 'utf8'));

    const rotated = makeCompiler('cache-key-two');
    const compiled = await rotated.compile([route]);
    assert.ok(compiled.values().next().value, 'compile must rebuild after key rotation');

    const after = await readCachePayload();
    const manifestAfter = JSON.parse(await fs.readFile(path.join(rcPath, 'manifest.json'), 'utf8'));
    assert.notEqual(after.parsed.signature, before.parsed.signature);
    assert.deepEqual(Object.values(manifestAfter), [after.parsed.signature]);
    assert.notDeepEqual(manifestAfter, manifestBefore);

    const reloadedNewKey = await makeCompiler('cache-key-two').loadCached([route]);
    assert.equal(reloadedNewKey.size, 1);

    const reloadedOldKey = await makeCompiler('cache-key-one').loadCached([route]);
    assert.equal(reloadedOldKey.size, 0, 'old app key must not validate the rotated cache');
  });

  it('refuses cache payloads swapped between routes', async () => {
    const handler = (req, res) => { res.status(200).json({ ok: true }); };
    const openRoute = makeRoute({
      method: 'POST',
      pathPattern: '/open',
      handler: [handler],
      csrf: false,
      name: 'open',
      views: []
    });
    const protectedRoute = makeRoute({
      method: 'POST',
      pathPattern: '/protected',
      handler: [handler],
      csrf: true,
      name: 'protected',
      views: []
    });

    const compiler = makeCompiler('cache-key-one');
    await compiler.compile([openRoute, protectedRoute]);
    assert.equal((await compiler.loadCached([openRoute, protectedRoute])).size, 2);

    const files = (await fs.readdir(rcPath)).filter(f => f.endsWith('.rc'));
    assert.equal(files.length, 2);
    const [fileA, fileB] = files.map(f => path.join(rcPath, f));
    const rawA = await fs.readFile(fileA, 'utf8');
    const rawB = await fs.readFile(fileB, 'utf8');
    await fs.writeFile(fileA, rawB, 'utf8');
    await fs.writeFile(fileB, rawA, 'utf8');

    const manifestPath = path.join(rcPath, 'manifest.json');
    const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    const openKey = RouteCompiler.routeKey(openRoute);
    const protectedKey = RouteCompiler.routeKey(protectedRoute);
    const sigA = manifest[openKey];
    manifest[openKey] = manifest[protectedKey];
    manifest[protectedKey] = sigA;
    await fs.writeFile(manifestPath, JSON.stringify(manifest), 'utf8');

    const reloaded = await makeCompiler('cache-key-one').loadCached([openRoute, protectedRoute]);
    assert.equal(reloaded.size, 0, 'payloads signed for another route key must miss');
  });

  it('refuses a cache entry whose unsigned isSync flag was flipped', async () => {
    await makeCompiler('cache-key-one').compile([route]);

    const { file, parsed } = await readCachePayload();
    parsed.isSync = !parsed.isSync;
    await fs.writeFile(file, JSON.stringify(parsed), 'utf8');

    const reloaded = await makeCompiler('cache-key-one').loadCached([route]);
    assert.equal(reloaded.size, 0);
  });

  it('still loads a legitimate cache entry with the same app key', async () => {
    await makeCompiler('cache-key-one').compile([route]);

    const reloaded = await makeCompiler('cache-key-one').loadCached([route]);
    assert.equal(reloaded.size, 1);
    const fn = reloaded.values().next().value;
    assert.equal(fn.isAsync, false);
  });
});
