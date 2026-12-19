/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import ViewEngine from '../core/views/ViewEngine.js';
import ErrorHandler from '../core/diagnostics/ErrorHandler.js';
import Config from '../core/support/Config.js';
import { cleanStack } from '../core/diagnostics/StackCleaner.js';
import { viewCompilerBridge } from './_internals.js';

describe('view source map', () => {
  let tmpDir;
  let originalCwd;
  let viewsDir;

  before(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-test-views-')));
    originalCwd = process.cwd();
    process.chdir(tmpDir);
    viewsDir = path.join(tmpDir, 'tests', 'test_views_map');
  });

  after(() => {
    if (originalCwd) process.chdir(originalCwd);
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { }
    }
  });
  
  it('correctly maps layout offsets, includes, and function wrapper offset', async () => {
    fs.mkdirSync(viewsDir, { recursive: true });
    
    fs.writeFileSync(path.join(viewsDir, 'layout.d'), `<!DOCTYPE html>
<html>
<body>
  <header>@include('header')</header>
  <main>
    @yield('content')
  </main>
</body>
</html>`);

    fs.writeFileSync(path.join(viewsDir, 'header.d'), `<nav>
  <ul><li>test</li></ul>
</nav>`);

    fs.writeFileSync(path.join(viewsDir, 'page.d'), `@extends('layout')

@section('content')
  <div>
    @js(throw new Error('test view error');)
  </div>
@endsection`);

    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    const { body, lineMap } = await viewCompilerBridge.compileViewToCode(engine.compiler, 'page');
    
    const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
    const fn = new AsyncFunction('data', 'escapeHtml', 'escapeJs', 't', 'ruby', 'Locale', 'ShieldGuard', 'STATIC_HEAD', 'Paginator', body);
    
    let caughtError = null;
    try {
      await fn({ Config: { get: () => false } }, (x)=>x, (x)=>x, (x)=>x, (x)=>x, {}, {}, "", {});
    } catch(e) {
      caughtError = e;
    }
    
    assert.ok(caughtError, 'expected error to be thrown');
    assert.strictEqual(caughtError.message, 'test view error', 'should catch the explicit view error');
    
    engine.compiledCache.set('page', { lineMap });
    let stack = caughtError.stack;
    
    stack = stack.replace(/view:\/\/\/([^:]+)\.d:(\d+)/g, (match, vName, lineStr) => {
      const compiledLine = parseInt(lineStr, 10);
      const sourceMap = lineMap[compiledLine];
      if (sourceMap) {
        const file = sourceMap.file || vName;
        return match.replace(`${vName}.d:${lineStr}`, `${file}.d:${sourceMap.line}`);
      }
      return match;
    });

    const cleaned = cleanStack(stack, null, { app: { config: { views: { path: viewsDir } }, views: engine } });
    const viewFrame = cleaned.find(f => f.category === 'view');
    
    assert.ok(viewFrame, 'view frame should be found in stack trace');
    assert.strictEqual(viewFrame.lineNum, '5', 'line number should correctly map to line 5 of page.d');
    
    const expectedRelPath = path.join('tests', 'test_views_map', 'page.d');
    assert.strictEqual(viewFrame.filePath, expectedRelPath, 'view file path should be relative');

    fs.rmSync(viewsDir, { recursive: true, force: true });
  });

  it('correctly maps line numbers for sequential expressions inside sections', async () => {
    fs.mkdirSync(viewsDir, { recursive: true });

    fs.writeFileSync(path.join(viewsDir, 'main_layout.d'), `<!DOCTYPE html>
<html>
<head>
  <link rel="stylesheet" href="{{ asset('style.css') }}">
  <link rel="stylesheet" href="{{ asset('custom.css') }}">
</head>
<body>
  @yield('content')
</body>
</html>`);

    fs.writeFileSync(path.join(viewsDir, 'test_index.d'), `@extends('main_layout')

@section('content')

{{ nonExistentObject.get() }}

<p>hello</p>
@endsection`);

    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    let caughtError = null;

    try {
      await engine.render('test_index', { asset: () => '' });
    } catch (e) {
      caughtError = e;
    }

    assert.ok(caughtError, 'expected error to be thrown');
    assert.ok(caughtError.stack.includes('test_index.d:5'), `expected stack to point to line 5 of test_index.d, got:\n${caughtError.stack}`);

    const cleaned = cleanStack(caughtError.stack, caughtError, { app: { config: { views: { path: viewsDir } }, views: engine } });
    const viewFrame = cleaned.find(f => f.category === 'view');
    assert.ok(viewFrame, 'view frame should be present');
    assert.strictEqual(viewFrame.fnName, '{{ nonExistentObject.get() }}', 'view frame should display the template expression');
    assert.ok(caughtError.isDiagnostic, 'view error should be wrapped in DiagnosticError');
    assert.strictEqual(caughtError.for, '{{ nonExistentObject.get() }}');
    assert.strictEqual(caughtError.received, 'undefined');

    fs.rmSync(viewsDir, { recursive: true, force: true });
  });

  it('correctly attributes errors in nested included views with template expression', async () => {
    fs.mkdirSync(path.join(viewsDir, 'components'), { recursive: true });

    fs.writeFileSync(path.join(viewsDir, 'library.d'), `<div>
  @include('components.player')
</div>`);

    fs.writeFileSync(path.join(viewsDir, 'components', 'player.d'), `<div class="player">
  {{ test.get() }}
</div>`);

    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    let caughtError = null;

    try {
      await engine.render('library', {});
    } catch (e) {
      caughtError = e;
    }

    assert.ok(caughtError, 'expected error to be thrown');
    assert.ok(caughtError.isDiagnostic, 'expected DiagnosticError');
    assert.strictEqual(caughtError.for, '{{ test.get() }}');
    assert.strictEqual(caughtError.received, 'undefined');
    assert.match(caughtError.expected, /object before accessing property "get"/);

    const cleaned = cleanStack(caughtError.stack, caughtError, { app: { config: { views: { path: viewsDir } }, views: engine } });
    const viewFrame = cleaned.find(f => f.category === 'view');
    assert.ok(viewFrame, 'view frame should be present');
    assert.strictEqual(viewFrame.fnName, '{{ test.get() }}');
    assert.strictEqual(viewFrame.lineNum, '2');
    assert.strictEqual(viewFrame.filePath, path.join('tests', 'test_views_map', 'components', 'player.d'));

    fs.rmSync(viewsDir, { recursive: true, force: true });
  });

  it('correctly attributes errors on line 94 when view extends layout with multiple includes', async () => {
    fs.mkdirSync(path.join(viewsDir, 'layout'), { recursive: true });
    fs.mkdirSync(path.join(viewsDir, 'app', 'user'), { recursive: true });
    fs.mkdirSync(path.join(viewsDir, 'components'), { recursive: true });

    const layoutLines = [
      '<!DOCTYPE html>',
      '<html>',
      '<head>',
      '  <title>App</title>',
      '  <link rel="stylesheet" href="{{ asset(\'css/base.css\') }}">',
      '  <link rel="stylesheet" href="{{ asset(\'css/vendor.css\') }}">',
      '  <link rel="stylesheet" href="{{ asset(\'css/theme.css\') }}">',
      '  <link rel="stylesheet" href="{{ asset(\'css/extra.css\') }}">',
      '  <link rel="stylesheet" href="{{ asset(\'css/app.css\') }}">',
      '</head>',
      '<body>',
      '  @yield(\'content\')',
      '</body>',
      '</html>'
    ];
    fs.writeFileSync(path.join(viewsDir, 'layout', 'app.d'), layoutLines.join('\n'));

    fs.writeFileSync(path.join(viewsDir, 'components', 'sidebar.d'), `<nav class="sidebar">
  <ul>
    <li>Link 1</li>
    <li>Link 2</li>
  </ul>
</nav>`);

    fs.writeFileSync(path.join(viewsDir, 'components', 'header.d'), `<header class="header">
  <h1>Dashboard</h1>
</header>`);

    const profileLines = [
      '@extends(\'layout.app\')',
      '',
      '@section(\'content\')',
      '  @include(\'components.sidebar\')',
      '  @include(\'components.header\')'
    ];
    for (let i = profileLines.length + 1; i < 94; i++) {
      profileLines.push(`  <div class="row-${i}">content</div>`);
    }
    profileLines.push('  <div>{{ targetUser.nonExistentMethod() }}</div>');
    profileLines.push('@endsection');

    fs.writeFileSync(path.join(viewsDir, 'app', 'user', 'profile.d'), profileLines.join('\n'));

    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    let caughtError = null;
    try {
      await engine.render('app.user.profile', {
        asset: (p) => `/assets/${p}`,
        targetUser: { total_hours: 10 }
      });
    } catch (e) {
      caughtError = e;
    }

    assert.ok(caughtError, 'expected error to be thrown');
    assert.ok(caughtError.isDiagnostic, 'expected DiagnosticError');
    assert.strictEqual(caughtError.for, '{{ targetUser.nonExistentMethod() }}');
    assert.strictEqual(caughtError.viewLine, 94);
    assert.strictEqual(caughtError.viewFile, path.join('tests', 'test_views_map', 'app', 'user', 'profile.d'));

    const appStub = { env: 'local', config: { views: { path: viewsDir } }, views: engine };
    const eh = new ErrorHandler(appStub);
    eh.app = appStub;
    const cleaned = cleanStack(caughtError.stack, caughtError, { app: appStub });
    const viewFrame = cleaned.find(f => f.category === 'view');
    assert.ok(viewFrame, 'view frame should be present');
    assert.strictEqual(viewFrame.fnName, '{{ targetUser.nonExistentMethod() }}');
    assert.strictEqual(viewFrame.lineNum, '94');
    assert.strictEqual(viewFrame.filePath, path.join('tests', 'test_views_map', 'app', 'user', 'profile.d'));

    const prevAppConfig = Config.get('app');
    Config.register('app', { ...(prevAppConfig || {}), env: 'local', debug: true });
    let viewData;
    try {
      const captureRes = { status() { return this; }, json(p) { viewData = p; return this; } };
      eh.renderError(500, caughtError, captureRes, { headers: { accept: 'application/json' } });
    } finally {
      Config.register('app', prevAppConfig || {});
    }
    assert.ok(viewData.stack.includes('views/app/user/profile.d:94') || viewData.stack.includes('test_views_map/app/user/profile.d:94'), `expected debug view data stack to contain profile.d:94, got:\n${viewData.stack}`);
    assert.ok(!viewData.stack.includes('views/layout/app.d:9'), 'debug view data should not misattribute to layout.d');

    fs.rmSync(viewsDir, { recursive: true, force: true });
  });

  it('allows standard JavaScript globals like parseFloat, parseInt, isNaN in view expressions', async () => {
    fs.mkdirSync(viewsDir, { recursive: true });

    fs.writeFileSync(path.join(viewsDir, 'math.d'), `<div>
  <span>{{ parseFloat(Number(num).toFixed(1)) }}</span>
  <span>{{ parseInt(num, 10) }}</span>
  <span>{{ isNaN(num) }}</span>
  <span>{{ encodeURIComponent(str) }}</span>
</div>`);

    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    const rendered = await engine.render('math', {
      num: 12.345,
      str: 'hello world & test'
    });

    assert.ok(rendered.includes('12.3'));
    assert.ok(rendered.includes('12'));
    assert.ok(rendered.includes('false'));
    assert.ok(rendered.includes('hello%20world%20%26%20test'));

    fs.rmSync(viewsDir, { recursive: true, force: true });
  });

  it('does not drift line numbers after multiple form tags with post methods', async () => {
    fs.mkdirSync(viewsDir, { recursive: true });

    fs.writeFileSync(path.join(viewsDir, 'forms_page.d'), `<div>
  <form action="/test1" method="POST">
    <input type="text" name="a">
  </form>
  <form action="/test2" method="POST">
    <input type="text" name="b">
  </form>
  <d-form action="/test3" method="POST">
    <input type="text" name="c">
  </d-form>
  @foreach(const item of items)
    <span>{{ item.name }}</span>
  @endforeach
</div>`);

    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    const { body } = await viewCompilerBridge.compileViewToCode(engine.compiler, 'forms_page');

    const lines = body.split('\n');
    let foreachLine = null;
    let endforeachLine = null;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes('// __SL:')) {
        const m = lines[i].match(/\/\/ __SL:([^:]*):(\d+)(?::([^_\n]*))?__/);
        const expr = m[3] ? Buffer.from(m[3], 'base64').toString('utf8') : '';
        if (expr.startsWith('@foreach')) {
          foreachLine = parseInt(m[2], 10);
        } else if (expr === '@endforeach') {
          endforeachLine = parseInt(m[2], 10);
        }
      }
    }

    assert.strictEqual(foreachLine, 11);
    assert.strictEqual(endforeachLine, 13);
    fs.rmSync(viewsDir, { recursive: true, force: true });
  });

  it('formats non iterable errors with template variable names instead of internal __arr_ variables', async () => {
    fs.mkdirSync(viewsDir, { recursive: true });

    fs.writeFileSync(path.join(viewsDir, 'loop_test.d'), `<div>
  @foreach(const dev of devicess)
    <span>{{ dev.name }}</span>
  @endforeach
</div>`);

    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    let caught = null;
    try {
      await engine.render('loop_test', {});
    } catch (e) {
      caught = e;
    }

    assert.ok(caught, 'expected error to be thrown');
    assert.ok(caught.isDiagnostic, 'expected DiagnosticError');
    assert.ok(!caught.message.includes('__arr_'), `error message should not contain __arr_, got: ${caught.message}`);
    assert.strictEqual(caught.message, 'devicess is not iterable in view loop_test');
    assert.strictEqual(caught.for, '@foreach(const dev of devicess)');
    assert.strictEqual(caught.received, 'undefined');
    assert.strictEqual(caught.expected, 'an iterable (Array, Set, or Map) for "devicess"');

    fs.rmSync(viewsDir, { recursive: true, force: true });
  });

  it('formats non iterable errors correctly when loop expression contains parentheses or function calls', async () => {
    fs.mkdirSync(viewsDir, { recursive: true });

    fs.writeFileSync(path.join(viewsDir, 'loop_fn_test.d'), `<div>
  @foreach(const item of getItems())
    <span>{{ item }}</span>
  @endforeach
</div>`);

    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    let caught = null;
    try {
      await engine.render('loop_fn_test', { getItems: () => undefined });
    } catch (e) {
      caught = e;
    }

    assert.ok(caught, 'expected error to be thrown');
    assert.ok(caught.isDiagnostic, 'expected DiagnosticError');
    assert.strictEqual(caught.message, 'getItems() is not iterable in view loop_fn_test');
    assert.strictEqual(caught.expected, 'an iterable (Array, Set, or Map) for "getItems()"');

    fs.rmSync(viewsDir, { recursive: true, force: true });
  });

  it('translates multiline @js block runtime and syntax errors to exact .d file lines', async () => {
    fs.mkdirSync(viewsDir, { recursive: true });

    fs.writeFileSync(path.join(viewsDir, 'js_runtime.d'), `<div>
  @js
    const a = 1;
    const b = missingObj.prop;
  @endjs
</div>`);

    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    let runtimeErr = null;
    try {
      await engine.render('js_runtime', {});
    } catch (e) {
      runtimeErr = e;
    }
    assert.ok(runtimeErr, 'expected runtime error');
    assert.strictEqual(runtimeErr.viewLine, 4);

    fs.writeFileSync(path.join(viewsDir, 'js_syntax.d'), `@extends('layout_missing_none')
<div>
  @js
    const ok = 123;
    const broken = ;
  @endjs
</div>`);

    fs.writeFileSync(path.join(viewsDir, 'js_syntax_direct.d'), `<div>
  @js
    const ok = 123;
    const broken = ;
  @endjs
</div>`);

    let syntaxErr = null;
    try {
      await engine.render('js_syntax_direct', {});
    } catch (e) {
      syntaxErr = e;
    }
    assert.ok(syntaxErr, 'expected syntax error');
    assert.ok(syntaxErr.isDiagnostic, 'expected DiagnosticError');
    assert.strictEqual(syntaxErr.viewLine, 4);
    assert.ok(syntaxErr.message.includes('at line 4'));

    const appStub = { env: 'local', config: { views: { path: viewsDir } }, views: engine };
    const eh = new ErrorHandler(appStub);
    eh.app = appStub;
    const prevAppConfig = Config.get('app');
    Config.register('app', { ...(prevAppConfig || {}), env: 'local', debug: true });
    let viewData;
    try {
      const captureRes = { status() { return this; }, json(p) { viewData = p; return this; } };
      eh.renderError(500, syntaxErr, captureRes, { headers: { accept: 'application/json' } });
    } finally {
      Config.register('app', prevAppConfig || {});
    }
    assert.ok(viewData.stack.includes('js_syntax_direct.d:4'), `expected debug stack to reference line 4, got:\n${viewData.stack}`);

    fs.rmSync(viewsDir, { recursive: true, force: true });
  });
});