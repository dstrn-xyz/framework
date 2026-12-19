/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import ErrorHandler from '../core/diagnostics/ErrorHandler.js';
import CacheBuster from '../core/views/CacheBuster.js';
import Config from '../core/support/Config.js';

const plainColors = {
  red: '', reset: '', yellow: '', blue: '', green: '', magenta: '', cyan: '',
  orange: '', white: '', accent: '', dim: '', bright: '', content: '', content_d: ''
};

function createViewsStub() {
  return {
    renderSync(viewTarget, viewData) {
      return `<h1>${viewData.status}</h1><pre>${viewData.stack}</pre>`;
    }
  };
}

function createLoggerStub() {
  const logged = [];
  return {
    colors: plainColors,
    logged,
    error(text) { logged.push(String(text)); }
  };
}

function createApp(basePath) {
  const logger = createLoggerStub();
  return {
    env: 'local',
    basePath,
    logger,
    views: createViewsStub()
  };
}

function createResStub() {
  const res = {
    statusCode: 0,
    headers: {},
    headersSent: false,
    body: '',
    status(code) {
      res.statusCode = code;
      return res;
    },
    writeHead(code, headers) {
      res.statusCode = code;
      Object.assign(res.headers, headers || {});
      res.headersSent = true;
      return res;
    },
    end(body) {
      res.body = body === undefined ? '' : String(body);
      res.headersSent = true;
      return res;
    }
  };
  return res;
}

function renderDebugHtml(app, err) {
  const res = createResStub();
  new ErrorHandler(app).renderError(500, err, res, null);
  assert.equal(res.statusCode, 500);
  assert.equal(res.headers['Content-Type'], 'text/html; charset=utf-8');
  return res.body;
}

function stackError(message, lines) {
  const err = new Error(message);
  err.stack = ['Error: ' + message].concat(lines).join('\n');
  return err;
}

describe('ErrorHandler stack rendering through the public error path', () => {
  let tmpDir;
  let originalCwd;
  let testAppDir;

  before(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-test-app-')));
    originalCwd = process.cwd();
    process.chdir(tmpDir);
    testAppDir = path.join(tmpDir, 'tests', '.testApp');
    Config.register('app', { env: 'local', debug: true, shield: false });
  });

  after(() => {
    if (originalCwd) process.chdir(originalCwd);
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {
        if (e?.code !== 'ENOENT') throw e;
      }
    }
  });

  beforeEach(() => {
    CacheBuster.hotMap.clear();
    fs.mkdirSync(path.join(testAppDir, 'controllers', 'app'), { recursive: true });
    fs.mkdirSync(path.join(testAppDir, 'middlewares'), { recursive: true });
    fs.mkdirSync(path.join(testAppDir, 'models'), { recursive: true });
    fs.mkdirSync(path.join(testAppDir, 'storage', 'framework', 'hot'), { recursive: true });
  });

  afterEach(() => {
    CacheBuster.hotMap.clear();
    try { fs.rmSync(testAppDir, { recursive: true, force: true }); } catch (e) {
      if (e?.code !== 'ENOENT') throw e;
    }
  });

  it('renders a hot controller frame as controllers/app/HomeController.js', () => {
    const ctrlPath = path.join(testAppDir, 'controllers', 'app', 'HomeController.js');
    fs.writeFileSync(ctrlPath, 'export default class HomeController { async home(req, res) { something; } }\n');

    const hotPath = path.join(testAppDir, 'storage', 'framework', 'hot', `HomeController.${'a'.repeat(64)}.hot.js`);
    fs.writeFileSync(hotPath, '/* rewritten */\n');
    CacheBuster.hotMap.set(`file://${hotPath}`, `file://${ctrlPath}`);

    const err = stackError('something is not defined', [
      `    at HomeController.home (file://${hotPath}:7:5)`
    ]);

    const html = renderDebugHtml(createApp(testAppDir), err);
    assert.match(html, /\[controller\]/);
    assert.match(html, /HomeController\.home\s+controllers\/app\/HomeController\.js:7/);
    assert.ok(!html.includes('file://'), 'no file:// prefix in rendered output');
    assert.ok(!html.includes('storage/framework/hot'), 'no hot temp path in rendered output');
  });

  it('renders a hot model frame as models/User.js', () => {
    const modelPath = path.join(testAppDir, 'models', 'User.js');
    fs.writeFileSync(modelPath, 'export default class User { static async find() { something; } }\n');

    const hotPath = path.join(testAppDir, 'storage', 'framework', 'hot', `User.${'b'.repeat(64)}.hot.js`);
    fs.writeFileSync(hotPath, '/* rewritten */\n');
    CacheBuster.hotMap.set(`file://${hotPath}`, `file://${modelPath}`);

    const err = stackError('something is not defined', [
      `    at User.find (file://${hotPath}:1:42)`
    ]);

    const html = renderDebugHtml(createApp(testAppDir), err);
    assert.match(html, /\[model\]/);
    assert.match(html, /User\.find\s+models\/User\.js:1/);
    assert.ok(!html.includes('file://'), 'no file:// prefix in rendered output');
    assert.ok(!html.includes('?t='), 'no cachebust query string in rendered output');
  });

  it('strips the cachebust query string from model dependency paths', () => {
    const modelPath = path.join(testAppDir, 'models', 'User.js');
    fs.writeFileSync(modelPath, 'export default class User { static async find() { something; } }\n');

    const err = stackError('something is not defined', [
      `    at User.find (file://${modelPath}?t=1784338566359.0815:13:7)`
    ]);

    const html = renderDebugHtml(createApp(testAppDir), err);
    assert.match(html, /\[model\]/);
    assert.match(html, /User\.find\s+models\/User\.js:13/);
    assert.ok(!html.includes('?t='), 'cachebust query string must be stripped');
    assert.ok(!html.includes('1784338566359'), 'cachebust token must not leak');
  });

  it('renders a hot middleware frame as middleware rather than app', () => {
    const mwPath = path.join(testAppDir, 'middlewares', 'AuthMiddleware.js');
    fs.writeFileSync(mwPath, 'export default class AuthMiddleware { async handle(req, res, next) { something; } }\n');

    const hotPath = path.join(testAppDir, 'storage', 'framework', 'hot', `AuthMiddleware.${'c'.repeat(64)}.hot.js`);
    fs.writeFileSync(hotPath, '/* rewritten */\n');
    CacheBuster.hotMap.set(`file://${hotPath}`, `file://${mwPath}`);

    const err = stackError('something is not defined', [
      `    at AuthMiddleware.handle (file://${hotPath}:1:66)`
    ]);

    const html = renderDebugHtml(createApp(testAppDir), err);
    assert.match(html, /\[middleware\]/);
    assert.match(html, /AuthMiddleware\.handle\s+middlewares\/AuthMiddleware\.js:1/);
    assert.ok(!html.includes('[app]'), 'middleware must not be classified as app');
    assert.ok(!html.includes('file://'), 'no file:// prefix in rendered output');
  });

  it('renders no classified frame for a hot temp file without a hotMap entry', () => {
    const staleHot = path.join(testAppDir, 'storage', 'framework', 'hot', 'Orphan.aaaa.hot.js');
    fs.writeFileSync(staleHot, '/* lost */\n');

    const err = stackError('boom', [
      `    at Orphan.fn (file://${staleHot}:1:1)`
    ]);

    const html = renderDebugHtml(createApp(testAppDir), err);
    assert.ok(!html.includes('▸'), 'orphan hot temp frames must not be rendered as classified frames');
    assert.ok(html.includes('Error: boom'), 'raw stack text still reaches the error page');
  });

  it('renders one frame for consecutive frames with the same file and line and keeps the function name', () => {
    const ctrlPath = path.join(testAppDir, 'controllers', 'app', 'HomeController.js');
    fs.writeFileSync(ctrlPath, 'export default class HomeController { async home(req, res) { something; } }\n');

    const err = stackError('diagnostic failure', [
      `    at ${ctrlPath}:45:10`,
      `    at async HomeController.home (${ctrlPath}:45:10)`
    ]);

    const html = renderDebugHtml(createApp(testAppDir), err);
    const occurrences = html.split('HomeController.js:45').length - 1;
    assert.equal(occurrences, 1, 'consecutive duplicate frames must collapse to one rendered frame');
    assert.match(html, /HomeController\.home/);
  });

  it('renders application frames when the project directory path contains a core substring', () => {
    const fakeProjectRoot = '/var/www/core-project';
    const err = stackError('application error', [
      '    at UserController.index (/var/www/core-project/controllers/UserController.js:20:15)',
      '    at internalFrameworkMethod (/path/to/dframework/core/RequestPipeline.js:100:5)'
    ]);

    const html = renderDebugHtml(createApp(fakeProjectRoot), err);
    assert.match(html, /\[controller\]/);
    assert.match(html, /UserController\.index\s+controllers\/UserController\.js:20/);
    assert.ok(!html.includes('RequestPipeline.js'), 'framework internals stay out of the classified frames');
  });

  it('reuses the view source line as the frame name and caches the read', () => {
    const viewFile = path.join(testAppDir, 'test_view.d');
    fs.writeFileSync(viewFile, 'line 1\nline 2\nline 3\n');

    const app = createApp(testAppDir);
    const eh = new ErrorHandler(app);
    const firstErr = stackError('view blew up', ['    at render (view:///test_view.d:2:5)']);
    firstErr.viewFile = viewFile;
    firstErr.viewLine = 2;

    const firstRes = createResStub();
    eh.renderError(500, firstErr, firstRes, null);
    assert.match(firstRes.body, /\[view\]/);
    assert.match(firstRes.body, /line 2\s+test_view\.d:2/);
    assert.ok(!firstRes.body.includes('view:///'), 'view placeholder path is resolved');

    fs.writeFileSync(viewFile, 'changed 1\nchanged 2\nchanged 3\n');
    const secondErr = stackError('view blew up again', ['    at render (view:///test_view.d:2:5)']);
    secondErr.viewFile = viewFile;
    secondErr.viewLine = 2;

    const secondRes = createResStub();
    eh.renderError(500, secondErr, secondRes, null);
    assert.match(secondRes.body, /line 2/, 'cached source line is used for the same handler instance');
    assert.ok(!secondRes.body.includes('changed 2'), 'source is not re-read for a cached handler instance');

    const freshRes = createResStub();
    new ErrorHandler(createApp(testAppDir)).renderError(500, secondErr, freshRes, null);
    assert.match(freshRes.body, /changed 2/, 'a new handler instance reads the current source');
  });

  it('renders anonymous frames with the padded anonymous label', () => {
    const err = stackError('test error', [
      `    at ${path.join(testAppDir, 'controllers', 'app', 'HomeController.js')}:10:5`
    ]);

    const html = renderDebugHtml(createApp(testAppDir), err);
    assert.match(html, /\(anonymous\)\s+controllers\/app\/HomeController\.js:10/);
  });

  it('classifies frames with windows backslash paths', () => {
    const root = 'C:\\project\\app';
    const windowsFrames = [
      '    at UserController.index (C:\\project\\app\\controllers\\UserController.js:10:5)',
      '    at AuthMiddleware.handle (C:\\project\\app\\middlewares\\AuthMiddleware.js:11:5)',
      '    at User.find (C:\\project\\app\\models\\User.js:12:5)',
      '    at registerRoutes (C:\\project\\app\\routes\\web.js:13:5)',
      '    at SendEmail.handle (C:\\project\\app\\jobs\\SendEmail.js:14:5)',
      '    at handle (C:\\project\\app\\console\\Commands.js:15:5)',
      '    at up (C:\\project\\app\\migrations\\2026_create_users.js:16:5)',
      '    at run (C:\\project\\app\\seeders\\UserSeeder.js:17:5)'
    ];
    const html = renderDebugHtml(createApp(root), stackError('windows paths', windowsFrames));

    for (const category of ['controller', 'middleware', 'model', 'route', 'job', 'command', 'migration', 'seeder']) {
      assert.ok(html.includes(`[${category}]`), `expected frame classified as ${category}`);
    }
  });

  it('renders deep stack traces without call stack size overflow', () => {
    const deepPath = path.join(testAppDir, 'controllers', 'DeepController.js');
    const frames = [];
    for (let i = 0; i < 5000; i++) {
      frames.push(`    at recurse${i} (${deepPath}:${i + 1}:5)`);
    }

    const html = renderDebugHtml(createApp(testAppDir), stackError('deep stack error', frames));
    assert.ok(html.includes('recurse0'));
    assert.ok(html.includes('recurse4999'));
  });

  it('renders caller and cause frames when the primary stack has only internal frames', () => {
    const ctrlPath = path.join(testAppDir, 'controllers', 'app', 'HomeController.js');
    fs.writeFileSync(ctrlPath, 'export default class HomeController { index() {} }\n');

    const withCaller = new Error('query failed');
    withCaller.stack = 'Error: query failed\n    at internal (node:internal/process:1:1)';
    withCaller.callerStack = `Error: caller\n    at HomeController.index (${ctrlPath}:14:3)`;
    const callerHtml = renderDebugHtml(createApp(testAppDir), withCaller);
    assert.match(callerHtml, /\[controller\]/);
    assert.match(callerHtml, /HomeController\.js:14/);
    assert.ok(!callerHtml.includes('node:internal'), 'internal frames are dropped');

    const causeErr = new Error('root cause');
    causeErr.stack = `Error: root cause\n    at HomeController.index (${ctrlPath}:22:9)`;
    const withCause = new Error('wrapped failure', { cause: causeErr });
    withCause.stack = 'Error: wrapped failure\n    at internal (node:internal/process:1:1)';
    const causeHtml = renderDebugHtml(createApp(testAppDir), withCause);
    assert.match(causeHtml, /\[controller\]/);
    assert.match(causeHtml, /HomeController\.js:22/);
    assert.ok(!causeHtml.includes('node:internal'), 'internal frames are dropped');
  });

  it('logs classified frames and a tip through formatAndLog', () => {
    const mwPath = path.join(testAppDir, 'middlewares', 'AuthMiddleware.js');
    fs.writeFileSync(mwPath, 'export default class AuthMiddleware { async handle() { something; } }\n');

    const app = createApp(testAppDir);
    const err = stackError('handler is not a function', [
      `    at AuthMiddleware.handle (${mwPath}:3:7)`
    ]);

    new ErrorHandler(app).formatAndLog(err, 'request');

    assert.equal(app.logger.logged.length, 1);
    const text = app.logger.logged[0];
    assert.match(text, /request\s+handler is not a function/);
    assert.match(text, /\[middleware\]/);
    assert.match(text, /middlewares\/AuthMiddleware\.js:3/);
    assert.match(text, /tip:\s+verify the method exists and is properly imported/);
  });

  it('prints multiline error messages with real newlines in the banner', () => {
    const app = createApp(testAppDir);
    const err = new Error('first line\nsecond line');
    err.stack = 'Error: first line\nsecond line\n    at somewhere (node:internal:1:1)';

    new ErrorHandler(app).formatAndLog(err, 'request');

    const text = app.logger.logged[0];
    assert.ok(text.includes('first line\n    second line'), text);
    assert.ok(!text.includes('first line\\nsecond'), text);
  });
});
