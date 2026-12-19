/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ErrorHandler from '../core/diagnostics/ErrorHandler.js';
import ViewEngine from '../core/views/ViewEngine.js';
import App from '../core/App.js';
import Request from '../core/http/Request.js';
import Config from '../core/support/Config.js';
import RequestContext from '../core/http/RequestContext.js';
import Logger from '../core/diagnostics/Logger.js';
import CacheBuster from '../core/views/CacheBuster.js';
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';
import { createMockRes } from './_mocks.js';
import { appBridge, reqBridge } from './_internals.js';

function createMockReq(opts = {}) {
  const req = new Request({
    url: opts.url || '/',
    method: opts.method || 'GET',
    headers: opts.headers || {}
  }, opts.app || null);
  if (opts.isAjax !== undefined) Object.defineProperty(req, 'isAjax', { value: Boolean(opts.isAjax), configurable: true });
  if (opts.isSPA !== undefined) Object.defineProperty(req, 'isSPA', { value: Boolean(opts.isSPA), configurable: true });
  return req;
}

function jsonBody(res) {
  return JSON.parse(res._state.body);
}

describe('ErrorHandler and ViewEngine error rendering integration', () => {
  let testAppDir;
  let fakeApp;

  async function setAppEnv(env) {
    const logger = fakeApp?.logger;
    await fakeApp?.close().catch(() => { });
    fakeApp = new App({
      basePath: testAppDir,
      viewsPath: path.join(testAppDir, 'views'),
      env,
      enableWatcher: false,
      enableQueue: false
    });
    appBridge.setLogger(fakeApp, logger);
  }

  beforeEach(() => {
    Config.register('app', { env: 'production', debug: false, shield: false });
    testAppDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-test-error-app-'));
    fs.mkdirSync(path.join(testAppDir, 'views', 'errors'), { recursive: true });
    fs.mkdirSync(path.join(testAppDir, 'views', 'layouts'), { recursive: true });

    fakeApp = new App({
      basePath: testAppDir,
      viewsPath: path.join(testAppDir, 'views'),
      env: 'production',
      enableWatcher: false,
      enableQueue: false
    });
    appBridge.setLogger(fakeApp, {
      colors: { red: '', reset: '', yellow: '', blue: '', content_d: '' },
      error: () => { },
      debug: () => { }
    });
    appBridge.setViews(fakeApp, new ViewEngine(fakeApp, {
      viewsPath: path.join(testAppDir, 'views'),
      env: 'production',
      css: ['/css/dstrn.css'],
      js: ['/js/dstrn.js']
    }));
  });

  afterEach(async () => {
    if (fakeApp) {
      await fakeApp.close();
      fakeApp = null;
    }
    try { fs.rmSync(testAppDir, { recursive: true, force: true }); } catch { }
  });

  it('renders built in 404 template with dstrn.css and dstrn.js injected into head', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'text/html' } });
    const res = createMockRes();

    const err = new Error('not found');
    err.status = 404;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 404);
    assert.equal(res._headers['Content-Type'], 'text/html');
    assert.ok(typeof res._body === 'string');
    assert.ok(res._body.includes('<link rel="stylesheet" href="/css/dstrn.css">'));
    assert.ok(res._body.includes('<script src="/js/dstrn.js"></script>'));
    assert.ok(res._body.includes('404'));
  });

  it('renders built in 500 template with dstrn.css and dstrn.js injected into head in production', async () => {
    Config.register('app', { env: 'production', debug: false, shield: false });

    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'text/html' } });
    const res = createMockRes();

    eh.handle(new Error('unexpected crash'), req, res);

    assert.equal(res.statusCode, 500);
    assert.ok(typeof res._body === 'string');
    assert.ok(res._body.includes('<link rel="stylesheet" href="/css/dstrn.css">'));
    assert.ok(res._body.includes('<script src="/js/dstrn.js"></script>'));
    assert.ok(res._body.includes('server error'));
    assert.ok(!res._body.includes('stack trace'));
  });

  it('renders debug.d template with stack trace and debugbar in local debug mode', async () => {
    Config.register('app', { env: 'local', debug: true, shield: false });

    await setAppEnv('local');
    appBridge.setViews(fakeApp, new ViewEngine(fakeApp, {
      viewsPath: path.join(testAppDir, 'views'),
      env: 'local',
      css: ['/css/dstrn.css'],
      js: ['/js/dstrn.js', '/js/debugbar.js']
    }));

    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'text/html' } });
    const res = createMockRes();

    eh.handle(new Error('database connection timeout'), req, res);

    assert.equal(res.statusCode, 500);
    assert.ok(typeof res._body === 'string');
    assert.ok(res._body.includes('<script src="/js/debugbar.js"></script>'));
    assert.ok(res._body.includes('exception detected'));
    assert.ok(res._body.includes('database connection timeout'));
    assert.ok(res._body.includes('stack trace'));

    Config.register('app', { env: 'production', debug: false, shield: false });
  });

  it('renders DiagnosticError details in stack trace container on debug page', async () => {
    Config.register('app', { env: 'local', debug: true, shield: false });

    await setAppEnv('local');
    appBridge.setViews(fakeApp, new ViewEngine(fakeApp, {
      viewsPath: path.join(testAppDir, 'views'),
      env: 'local',
      css: ['/css/dstrn.css'],
      js: ['/js/dstrn.js', '/js/debugbar.js']
    }));

    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'text/html' } });
    const res = createMockRes();

    const diagErr = new Error('unclosed @if directive at line 8');
    diagErr.isDiagnostic = true;
    diagErr.for = 'directive';
    diagErr.received = '@if(test.get())';
    diagErr.expected = '@endif';
    diagErr.tip = 'add a matching @endif directive on or after line 8';

    eh.handle(diagErr, req, res);

    assert.equal(res.statusCode, 500);
    assert.ok(typeof res._body === 'string');
    assert.ok(res._body.includes('for: directive'));
    assert.ok(res._body.includes('received: @if(test.get())'));
    assert.ok(res._body.includes('expected: @endif'));
    assert.ok(res._body.includes('tip: add a matching @endif directive on or after line 8'));

    Config.register('app', { env: 'production', debug: false, shield: false });
  });

  it('returns json response without stack trace for ajax requests in production', async () => {
    Config.register('app', { env: 'production', debug: false, shield: false });

    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({
      headers: { 'x-requested-with': 'XMLHttpRequest', accept: 'application/json' },
      isAjax: true,
      isSPA: false
    });
    const res = createMockRes();

    eh.handle(new Error('unauthorized action'), req, res);

    assert.equal(res.statusCode, 500);
    assert.equal(res._headers['Content-Type'], 'application/json');
    assert.equal(jsonBody(res).error, 'Internal Server Error');
    assert.equal(jsonBody(res).status, 500);
    assert.equal(jsonBody(res).stack, undefined);
  });

  it('returns json response with stack trace for ajax requests in debug mode', async () => {
    Config.register('app', { env: 'local', debug: true, shield: false });
    await setAppEnv('local');

    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({
      headers: { 'x-requested-with': 'XMLHttpRequest', accept: 'application/json' },
      isAjax: true,
      isSPA: false
    });
    const res = createMockRes();

    eh.handle(new Error('bad payload'), req, res);

    assert.equal(res.statusCode, 500);
    assert.equal(res._headers['Content-Type'], 'application/json');
    assert.equal(jsonBody(res).error, 'bad payload');
    assert.ok(typeof jsonBody(res).stack === 'string');

    Config.register('app', { env: 'production', debug: false, shield: false });
  });

  it('renders compiled html for spa requests without forcing json', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({
      headers: { 'x-requested-with': 'dSPAHttpRequest', accept: 'text/html' },
      isAjax: true,
      isSPA: true
    });
    const res = createMockRes();

    const err = new Error('page missing');
    err.status = 404;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 404);
    assert.equal(res._headers['Content-Type'], 'text/html');
    assert.ok(typeof res._body === 'string');
    assert.ok(res._body.includes('<link rel="stylesheet" href="/css/dstrn.css">'));
  });

  it('prioritizes custom user error views under views/errors and supports layout inheritance', async () => {
    const layoutPath = path.join(testAppDir, 'views', 'layouts', 'app.d');
    fs.writeFileSync(layoutPath, `<!DOCTYPE html><html><head><title>site</title></head><body><header>navbar</header>@yield('content')</body></html>`);

    const user404Path = path.join(testAppDir, 'views', 'errors', '404.d');
    fs.writeFileSync(user404Path, `@extends('layouts.app')\n@section('content')\n<main>custom user 404: status is {{ status }}</main>\n@endsection`);

    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'text/html' } });
    const res = createMockRes();

    const err = new Error('not found');
    err.status = 404;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 404);
    assert.ok(typeof res._body === 'string');
    assert.ok(res._body.includes('navbar'));
    assert.ok(res._body.includes('custom user 404: status is 404'));
    assert.ok(res._body.includes('<link rel="stylesheet" href="/css/dstrn.css">'));
  });

  it('falls back to 500 template for unknown error status codes in production', async () => {
    Config.register('app', { env: 'production', debug: false, shield: false });

    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'text/html' } });
    const res = createMockRes();

    const err = new Error('service unavailable');
    err.status = 503;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 503);
    assert.ok(typeof res._body === 'string');
    assert.ok(res._body.includes('503'));
    assert.ok(res._body.includes('<link rel="stylesheet" href="/css/dstrn.css">'));
  });

  it('formats console banner for non error string without printing undefined', async () => {
    let capturedLog = '';
    fakeApp.logger.error = (msg) => { capturedLog += msg; };
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    eh.formatAndLog('raw string error');
    assert.ok(capturedLog.includes('raw string error'));
    assert.equal(capturedLog.includes('undefined'), false);
  });

  it('uses logger error fallback for custom loggers without a formatted writer', async () => {
    const calls = [];
    const customLogger = {
      colors: fakeApp.logger.colors,
      error: (msg) => { calls.push(msg); },
      writeFormattedError: () => undefined
    };
    appBridge.setLogger(fakeApp, customLogger);
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    eh.formatAndLog('custom logger banner');
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('custom logger banner'));
  });

  it('falls back to logger error when a custom formatted writer throws', async () => {
    const calls = [];
    const customLogger = {
      colors: fakeApp.logger.colors,
      error: (msg) => { calls.push(msg); },
      writeFormattedError: () => { throw new Error('writer exploded'); }
    };
    appBridge.setLogger(fakeApp, customLogger);
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    assert.doesNotThrow(() => eh.formatAndLog('throwing writer banner'));
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('throwing writer banner'));
  });

  it('safely handles null and undefined error instances without throwing', async () => {
    let capturedLog = '';
    fakeApp.logger.error = (msg) => { capturedLog += msg; };
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    assert.doesNotThrow(() => {
      eh.formatAndLog(null);
      eh.formatAndLog(undefined);
    });

    const res = createMockRes();
    assert.doesNotThrow(() => {
      eh.handle(null, null, res);
    });
    assert.equal(res.statusCode, 500);
  });

  it('falls back to async render when a custom error template is async', async () => {
    const user404Path = path.join(testAppDir, 'views', 'errors', '404.d');
    fs.writeFileSync(user404Path, `<main>{{ await Promise.resolve('async custom 404') }}</main>`);

    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'text/html' } });
    const res = createMockRes();
    const err = new Error('not found');
    err.status = 404;

    await eh.renderError(404, err, res, req);
    assert.equal(res.statusCode, 404);
    assert.ok(res._body.includes('async custom 404'));

    let rawStatus = 0;
    let rawBody = '';
    const rawRes = {
      headersSent: false,
      writeHead(code) { rawStatus = code; },
      end(body) { rawBody = body; }
    };
    await eh.renderError(404, err, rawRes, req);
    assert.equal(rawStatus, 404);
    assert.ok(rawBody.includes('async custom 404'));
  });

  it('includes inline svg favicon in default 404, 500, and debug templates', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const htmlReq = createMockReq({ headers: { accept: 'text/html' } });
    const res404 = createMockRes();
    const err404 = new Error('missing');
    err404.status = 404;
    eh.handle(err404, htmlReq, res404);
    assert.ok(res404._body.includes('<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,'));

    const res500 = createMockRes();
    eh.handle(new Error('boom'), htmlReq, res500);
    assert.ok(res500._body.includes('<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,'));

    Config.register('app', { env: 'local', debug: true, shield: false });
    await setAppEnv('local');
    appBridge.setViews(fakeApp, new ViewEngine(fakeApp, {
      viewsPath: path.join(testAppDir, 'views'),
      env: 'local',
      css: ['/css/dstrn.css'],
      js: ['/js/dstrn.js', '/js/debugbar.js']
    }));
    const debugEh = new ErrorHandler(fakeApp);
    await debugEh.boot();

    const resDebug = createMockRes();
    debugEh.handle(new Error('debug boom'), htmlReq, resDebug);
    assert.ok(resDebug._body.includes('<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,'));

    Config.register('app', { env: 'production', debug: false, shield: false });
  });

  it('sends cleaned frames to debugbar and cleaned stack to debug json without duplicate logger entries', async () => {
    Config.register('app', { env: 'local', debug: true, shield: false });

    const ctrlDir = path.join(testAppDir, 'controllers');
    const hotDir = path.join(testAppDir, 'storage', 'framework', 'hot');
    fs.mkdirSync(ctrlDir, { recursive: true });
    fs.mkdirSync(hotDir, { recursive: true });

    const ctrlPath = path.join(ctrlDir, 'HomeController.js');
    const hotPath = path.join(hotDir, `controllers__HomeController.${'a'.repeat(64)}.hot.js`);
    fs.writeFileSync(ctrlPath, 'export default class HomeController { index() {} }\n');
    fs.writeFileSync(hotPath, 'export default class HomeController { index() {} }\n');
    CacheBuster.hotMap.set(hotPath, ctrlPath);
    CacheBuster.hotMap.set(`file://${hotPath}`, `file://${ctrlPath}`);

    const logger = new Logger({ env: 'local', level: 'debug', basePath: path.join(testAppDir, 'logs') });
    logger._consoleWrite = () => { };
    logger._fileWrite = () => { };

    await fakeApp.close();
    fakeApp = new App({
      basePath: testAppDir,
      viewsPath: path.join(testAppDir, 'views'),
      env: 'local',
      enableWatcher: false,
      enableQueue: false
    });
    appBridge.setLogger(fakeApp, logger);
    appBridge.setViews(fakeApp, new ViewEngine(fakeApp, {
      viewsPath: path.join(testAppDir, 'views'),
      env: 'local',
      css: ['/css/dstrn.css'],
      js: ['/js/dstrn.js', '/js/debugbar.js']
    }));

    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const err = new ReferenceError('test is not defined (in HomeController.index)');
    err.stack = [
      'ReferenceError: test is not defined (in HomeController.index)',
      `    at HomeController.index (file://${hotPath}:88:18)`,
      `    at MiddlewareRunner.run (file://${path.resolve(process.cwd(), 'core', 'MiddlewareRunner.js')}:251:37)`
    ].join('\n');

    const req = new Request({ url: '/', method: 'GET', headers: { accept: 'application/json' } }, fakeApp);
    reqBridge.ensureCold(req).debug = { startTime: process.hrtime.bigint(), startMem: 0, queries: [], logs: [], viewData: null };
    const res = createMockRes();

    try {
      RequestContext.run(req, () => {
        eh.handle(err, req, res);
      });

      assert.equal(reqBridge.getCold(req).debug.logs.length, 1);
      const entry = reqBridge.getCold(req).debug.logs[0];
      assert.equal(entry.level, 'error');
      assert.equal(entry.frames.length, 1);
      assert.equal(entry.frames[0].category, 'controller');
      assert.equal(entry.frames[0].fnName, 'HomeController.index');
      assert.equal(entry.frames[0].filePath, 'controllers/HomeController.js');
      assert.equal(entry.frames[0].lineNum, '88');
      assert.ok(!entry.stack.includes('storage/framework/hot'));
      assert.ok(!entry.stack.includes('MiddlewareRunner.js'));
      assert.match(entry.ts, /^\d{2}:\d{2}:\d{2}$/);

      assert.ok(jsonBody(res).stack.includes('[controller]'));
      assert.ok(jsonBody(res).stack.includes('controllers/HomeController.js:88'));
      assert.ok(!jsonBody(res).stack.includes('MiddlewareRunner.js'));
      assert.ok(!jsonBody(res).stack.includes('storage/framework/hot'));
    } finally {
      CacheBuster.hotMap.clear();
      Config.register('app', { env: 'production', debug: false, shield: false });
    }
  });

  it('prepares stack and diagnostic details once per handled error and skips diagnostic render in production', async () => {
    const ctrlDir = path.join(testAppDir, 'controllers');
    fs.mkdirSync(ctrlDir, { recursive: true });
    const ctrlPath = path.join(ctrlDir, 'OrderController.js');
    fs.writeFileSync(ctrlPath, 'export default class OrderController { show() {} }\n');

    const origRender = DiagnosticError.render;
    let renderCalls = 0;
    DiagnosticError.render = function (...args) {
      renderCalls++;
      return origRender.apply(this, args);
    };

    try {
      const prodEh = new ErrorHandler(fakeApp);
      await prodEh.boot();

      const prodErr = new DiagnosticError('missing column', {
        for: 'orders.total',
        received: { secret: 'nope', count: 1 },
        expected: 'existing column',
        tip: 'run migrations'
      });
      prodErr.stack = `DiagnosticError: missing column\n    at OrderController.show (${ctrlPath}:12:5)`;

      const prodRes = createMockRes();
      prodEh.handle(prodErr, createMockReq({ headers: { accept: 'application/json' } }), prodRes);
      assert.equal(renderCalls, 0);

      await fakeApp.close();
      Config.register('app', { env: 'local', debug: true, shield: false });
      fakeApp = new App({
        basePath: testAppDir,
        viewsPath: path.join(testAppDir, 'views'),
        env: 'local',
        enableWatcher: false,
        enableQueue: false
      });
      appBridge.setViews(fakeApp, new ViewEngine(fakeApp, {
        viewsPath: path.join(testAppDir, 'views'),
        env: 'local',
        css: ['/css/dstrn.css'],
        js: ['/js/dstrn.js', '/js/debugbar.js']
      }));

      const localEh = new ErrorHandler(fakeApp);
      await localEh.boot();

      const localErr = new DiagnosticError('missing column', {
        for: 'orders.total',
        received: 'bad_col',
        expected: 'existing column',
        tip: 'run migrations'
      });
      localErr.stack = `DiagnosticError: missing column\n    at OrderController.show (${ctrlPath}:12:5)`;

      const req = new Request({ url: '/', method: 'GET', headers: { accept: 'application/json' } }, fakeApp);
      reqBridge.ensureCold(req).debug = { startTime: process.hrtime.bigint(), startMem: 0, queries: [], logs: [], viewData: null };
      const localRes = createMockRes();

      RequestContext.run(req, () => {
        localEh.handle(localErr, req, localRes);
      });

      assert.equal(renderCalls, 1);
      assert.equal(reqBridge.getCold(req).debug.logs.length, 1);
      assert.deepEqual(reqBridge.getCold(req).debug.logs[0].diagnostics, [
        { label: 'for', value: 'orders.total' },
        { label: 'received', value: 'bad_col' },
        { label: 'expected', value: 'existing column' },
        { label: 'tip', value: 'run migrations' }
      ]);
      assert.ok(jsonBody(localRes).stack.includes('for: orders.total'));
      assert.ok(jsonBody(localRes).stack.includes('controllers/OrderController.js:12'));
    } finally {
      DiagnosticError.render = origRender;
      Config.register('app', { env: 'production', debug: false, shield: false });
    }
  });

  it('skips stack preparation for 404 views in local debug mode and writes multiline error logs to file', async () => {
    Config.register('app', { env: 'local', debug: true, shield: false });
    const logDir = path.join(testAppDir, 'logs');
    const ctrlDir = path.join(testAppDir, 'controllers');
    fs.mkdirSync(ctrlDir, { recursive: true });
    const ctrlPath = path.join(ctrlDir, 'HomeController.js');
    fs.writeFileSync(ctrlPath, 'export default class HomeController { index() {} }\n');

    const logger = new Logger({ env: 'local', level: 'debug', basePath: logDir });
    logger._consoleWrite = () => { };

    await fakeApp.close();
    fakeApp = new App({
      basePath: testAppDir,
      viewsPath: path.join(testAppDir, 'views'),
      env: 'local',
      enableWatcher: false,
      enableQueue: false
    });
    appBridge.setLogger(fakeApp, logger);
    appBridge.setViews(fakeApp, new ViewEngine(fakeApp, {
      viewsPath: path.join(testAppDir, 'views'),
      env: 'local',
      css: ['/css/dstrn.css'],
      js: ['/js/dstrn.js', '/js/debugbar.js']
    }));

    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    try {
      const res404 = createMockRes();
      eh.renderError(404, { message: 'Not Found' }, res404, createMockReq({ headers: { accept: 'text/html' } }));
      assert.equal(res404.statusCode, 404);

      const err = new ReferenceError('dataa is not defined (in HomeController.index)\n[2026-10-27 12:00:00] [INFO] forged');
      err.stack = `ReferenceError: dataa is not defined (in HomeController.index)\n    at HomeController.index (${ctrlPath}:100:5)`;
      eh.formatAndLog(err);
      await logger.close();

      const logFiles = fs.readdirSync(logDir).filter(f => f.endsWith('.log'));
      const content = fs.readFileSync(path.join(logDir, logFiles[0]), 'utf8');
      const lines = content.trim().split('\n');
      assert.equal(lines.length, 2);
      assert.ok(lines[0].includes('[ERROR] dataa is not defined (in HomeController.index)\\n[2026-10-27 12:00:00] [INFO] forged'));
      assert.ok(!lines[0].includes('▸ [controller]'));
      assert.ok(lines[1].includes('▸ [controller]'));
      assert.ok(lines[1].includes('controllers/HomeController.js:100'));
    } finally {
      await logger.close();
      Config.register('app', { env: 'production', debug: false, shield: false });
    }
  });
});