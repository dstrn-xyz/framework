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
import ViewCompiler from '../core/views/ViewCompiler.js';
import ViewEngine from '../core/views/ViewEngine.js';
import Config from '../core/support/Config.js';
import Model from '../core/database/Model.js';
import { clearActiveApp, setActiveApp, viewCompilerBridge } from './_internals.js';
import { analyzeViewCodeSignals, readCompiledProfile } from '../core/views/ViewAnalyzer.js';
import { scanUntilToken } from '../core/support/Scanner.js';

describe('ViewCompiler', () => {
  let tmpViewsDir, tmpOutputDir;

  beforeEach(async () => {
    Config.register('app', { env: 'production', shield: false, key: 'test-app-key-minimum-32-chars!!' });
    tmpViewsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-views-src-'));
    tmpOutputDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-views-dc-'));
  });

  afterEach(async () => {
    await fs.rm(tmpViewsDir, { recursive: true, force: true });
    await fs.rm(tmpOutputDir, { recursive: true, force: true });
    clearActiveApp();
  });

  async function writeView(name, content) {
    const filePath = path.join(tmpViewsDir, name.replace(/\./g, path.sep) + '.d');
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, 'utf8');
  }

  it('compiles a simple view and runtime engine can render it', async () => {
    await writeView('simple', '<p>hello {{ name }}</p>');

    const compiler = new ViewCompiler(tmpViewsDir, {
      outputDir: tmpOutputDir,
      logger: { warn: () => {} }
    });

    await compiler.compileAll();

    const dcPath = path.join(tmpOutputDir, 'simple.dc');
    const dcContent = await fs.readFile(dcPath, 'utf8');

    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    await prodEngine.preload();
    const html = await prodEngine.render('simple', { name: 'compiled Tarou' });
    assert.ok(html.includes('hello compiled Tarou'));
  });

  it('stays silent on debug without a logger while warnings still print', async () => {
    await writeView('simple', '<p>hello</p>');

    const logs = [];
    const warns = [];
    const origLog = console.log;
    const origWarn = console.warn;
    console.log = (...args) => logs.push(args.join(' '));
    console.warn = (...args) => warns.push(args.join(' '));
    try {
      const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir });
      await compiler.compileAll();
      const missing = new ViewCompiler(path.join(tmpViewsDir, 'missing'), { outputDir: tmpOutputDir });
      await missing.compileAll();
    } finally {
      console.log = origLog;
      console.warn = origWarn;
    }

    assert.deepEqual(logs, []);
    assert.ok(warns.some(m => m.includes('[viewcompiler] views directory does not exist')));
  });

  it('compileAll compiles multiple directories of views', async () => {
    await writeView('home', 'home page');
    await writeView('users.profile', 'profile page');

    const compiler = new ViewCompiler(tmpViewsDir, {
      outputDir: tmpOutputDir,
      logger: { warn: () => {} }
    });

    const count = await compiler.compileAll();
    assert.equal(count, 2);

    const dsDir = await fs.readdir(tmpOutputDir);
    assert.ok(dsDir.includes('home.dc'));
    assert.ok(dsDir.includes('users'));
    const userDir = await fs.readdir(path.join(tmpOutputDir, 'users'));
    assert.ok(userDir.includes('profile.dc'));
  });

  it('compiles views with async Model interaction correctly', async () => {
    await writeView('async_model', `
      @js
        const user = await User.findByEmail('test@dstrn.xyz');
      @endjs
      <div>{{ user.name }}</div>
    `);

    const compiler = new ViewCompiler(tmpViewsDir, {
      outputDir: tmpOutputDir,
      logger: { warn: () => {} }
    });

    await compiler.compileAll();

    class User extends Model {}
    setActiveApp({
      env: 'production',
      db: {
        table: () => ({
          _limit: null,
          where() { return this; },
          limit() { return this; },
          async get() {
            return [{ id: 1, email: 'test@dstrn.xyz', name: 'Satou Model' }];
          }
        })
      }
    });

    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    await prodEngine.preload();
    
    const html = await prodEngine.render('async_model', { User });
    
    assert.ok(html.includes('<div>Satou Model</div>'));
  });

  it('compiles @ruby and @json with await expressions into async template', async () => {
    await writeView('async_helpers', `
      <div id="ruby">@ruby(await fetchWord())</div>
      <div id="json">@json(await fetchData())</div>
    `);

    const compiler = new ViewCompiler(tmpViewsDir, {
      outputDir: tmpOutputDir,
      logger: { warn: () => {} }
    });

    await compiler.compileAll();

    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    await prodEngine.preload();

    const html = await prodEngine.render('async_helpers', {
      fetchWord: async () => '漢字[かんじ]',
      fetchData: async () => ({ status: 'ok', count: 42 })
    });

    assert.ok(html.includes('<ruby>漢字<rt>かんじ</rt></ruby>'));
    assert.ok(html.includes('{"status":"ok","count":42}'));
  });

  it('preserves include resolution in compiled output', async () => {
    await writeView('partials.header', '<header>header text</header>');
    await writeView('page', '@include(\'partials.header\')\n<main>body</main>');

    const compiler = new ViewCompiler(tmpViewsDir, {
      outputDir: tmpOutputDir,
      logger: { warn: () => {} }
    });

    await compiler.compileAll();

    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    await prodEngine.preload();
    
    const html = await prodEngine.render('page', {});
    assert.ok(html.includes('<header>header text</header>'));
    assert.ok(html.includes('<main>body</main>'));
  });

  it('compiles deep layout inheritance correctly', async () => {
    await writeView('layouts.base', '<html><body>@yield(\'content\')</body></html>');
    await writeView('layouts.app', '@extends(\'layouts.base\')\n@section(\'content\')\n<div class="app">@yield(\'page\')</div>\n@endsection');
    await writeView('home', '@extends(\'layouts.app\')\n@section(\'page\')\n<h1>home</h1>\n@endsection');

    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await compiler.compileAll();

    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    await prodEngine.preload();
    
    const html = await prodEngine.render('home', {});
    assert.ok(html.includes('<html><body>'));
    assert.ok(html.includes('<div class="app">'));
    assert.ok(html.includes('<h1>home</h1>'));
  });

  it('compiles @forelse with async Model lookup', async () => {
    await writeView('async_loop', `
      <ul>
        @forelse(await User.all() as user)
          <li>{{ user.name }}</li>
        @empty
          <li>none</li>
        @endforelse
      </ul>
    `);

    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await compiler.compileAll();

    class User extends Model {}
    const mockDb = {
      get: async () => [{ name: 'Satou' }, { name: 'Tarou' }],
      where() { return this; },
      limit() { return this; },
      count: async () => 2
    };
    setActiveApp({
      env: 'production',
      db: { table: () => mockDb }
    });

    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    await prodEngine.preload();
    
    const html = await prodEngine.render('async_loop', { User });
    assert.ok(html.includes('<li>Satou</li>'));
    assert.ok(html.includes('<li>Tarou</li>'));
  });

  it('injects ShieldGuard when shield enabled', async () => {
    Config.register('app', { env: 'production', shield: true, key: 'test-app-key-minimum-32-chars!!' });
    await writeView('secure', '<p>confidential</p>');

    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await compiler.compileAll();

    const dcPath = path.join(tmpOutputDir, 'secure.dc');
    const dcContent = await fs.readFile(dcPath, 'utf8');

    assert.ok(dcContent.includes('ShieldGuard'), 'should inject ShieldGuard logic');
  });

  it('safely handles expressions containing backticks without template literal breakout', async () => {
    await writeView('escape_backtick', '{{ "\\`); process.exit(); //" }}');

    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await compiler.compileAll();

    const dcPath = path.join(tmpOutputDir, 'escape_backtick.dc');
    const dcContent = await fs.readFile(dcPath, 'utf8');

    assert.ok(!dcContent.includes('process.exit();\n'));
    assert.ok(dcContent.includes('escapeHtml('));

    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    await prodEngine.preload();

    const html = await prodEngine.render('escape_backtick', {});
    assert.ok(html.includes('`); process.exit(); //'));
  });

  it('reads template file exactly once during view compilation', async () => {
    await writeView('single_read', '<p>single read test</p>');
    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });

    const originalReadFile = fs.readFile;
    let readCount = 0;
    fs.readFile = async (...args) => {
      if (typeof args[0] === 'string' && args[0].endsWith('single_read.d')) {
        readCount++;
      }
      return originalReadFile(...args);
    };

    try {
      await viewCompilerBridge.compileViewToCode(compiler, 'single_read');
      assert.equal(readCount, 1);
    } finally {
      fs.readFile = originalReadFile;
    }
  });

  it('preserves top level variables destructured when shadowed inside inner loops', async () => {
    await writeView('shadow_loop', '<h1>{{ user.name }}</h1>\n@foreach (user of team.users)\n<p>{{ user.name }}</p>\n@endforeach');
    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await compiler.compileAll();

    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    await prodEngine.preload();

    const html = await prodEngine.render('shadow_loop', {
      user: { name: 'admin' },
      team: { users: [{ name: 'alice' }, { name: 'bob' }] }
    });
    assert.ok(html.includes('<h1>admin</h1>'));
    assert.ok(html.includes('<p>alice</p>'));
    assert.ok(html.includes('<p>bob</p>'));
  });

  it('handles comma separated declarations in @js blocks without duplicate declaration syntax error', async () => {
    await writeView('multi_decl', '@js let a = 1, b = 2; @endjs\n<p>{{ a + b }}</p>');
    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await compiler.compileAll();

    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    await prodEngine.preload();

    const html = await prodEngine.render('multi_decl', {});
    assert.ok(html.includes('<p>3</p>'));
  });

  it('handles comma separated declarations with destructuring without duplicate declaration syntax error', async () => {
    await writeView('multi_destruct', '@js let a = 1, { b } = obj; @endjs\n<p>{{ a + b }}</p>');
    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await compiler.compileAll();

    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    await prodEngine.preload();

    const html = await prodEngine.render('multi_destruct', { obj: { b: 5 } });
    assert.ok(html.includes('<p>6</p>'));
  });

  it('preserves variables destructured from data when shadowed in loops and used in conditional blocks', async () => {
    await writeView('shadow_block', '@foreach (item of items)\n<span>{{ item.title }}</span>\n@endforeach\n@if (single)\n<h1>{{ item.title }}</h1>\n@endif');
    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await compiler.compileAll();

    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    await prodEngine.preload();

    const html = await prodEngine.render('shadow_block', {
      items: [{ title: 'first' }],
      single: true,
      item: { title: 'featured' }
    });
    assert.ok(html.includes('<span>first</span>'));
    assert.ok(html.includes('<h1>featured</h1>'));
  });

  it('throws DiagnosticError for unclosed @section directive', async () => {
    await writeView('unclosed', '@section("header")\n<h1>Title</h1>');
    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await assert.rejects(
      async () => { await viewCompilerBridge.compileViewToCode(compiler, 'unclosed'); },
      (err) => {
        assert.ok(err.message.includes('unclosed @section("header")'));
        return true;
      }
    );
  });

  it('passes literal @endsection outside sections through as plain text', async () => {
    await writeView('literal_end', '<h1>title</h1>\n<code>@endsection</code>\n<p>{{ \'@endsection\' }}</p>\n@endsection');
    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await compiler.compileAll();
    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    const html = await prodEngine.render('literal_end', {});
    assert.ok(html.includes('<code>@endsection</code>'));
    assert.ok(html.includes('<p>@endsection</p>'));
    assert.ok(html.includes('@endsection'));
  });

  it('ignores @endsection inside comments, scripts, expressions, inline @js, and @js blocks', async () => {
    await writeView('layout_inert', '<main>@yield("body")</main>');
    await writeView(
      'view_inert',
      `@extends('layout_inert')
<!-- @endsection -->
<p>contact foo@endsection.com or @endsection_helper or @@endsection</p>
@section('body')
@js
const marker = '@endsection';
@endjs
@js(const inlineMarker = '@endsection')
<script>const label = "@endsection";</script>
<span>{{ marker }}</span>
<span>{{ '@endsection' }}</span>
<span>{!! '@endsection' !!}</span>
<span>{{ inlineMarker }}</span>
@endsection`
    );
    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await compiler.compileAll();
    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    const html = await prodEngine.render('view_inert', {});
    assert.ok(html.includes('<span>@endsection</span>'));
    assert.ok(html.includes('const label = "@endsection";'));
  });

  it('preserves sections when emails or handles like hello@js.org, support@js-agency.com, or @js-tips precede a @js block', async () => {
    await writeView('layout_email', '<header>@yield("header")</header><main>@yield("content")</main>');
    await writeView(
      'view_email',
      `@extends('layout_email')
@section('header')
<a href="mailto:hello@js.org">hello@js.org</a>
<a href="mailto:support@js-agency.com">support@js-agency.com</a>
<span>follow @js-tips or contact user@js for help or ops@endsection-agency.com</span>
@endsection
@section('content')
@js
const total = 42;
@endjs
<div class="btn-@if(total > 0)sm@else md@endif-primary">{{ total }}</div>
@endsection`
    );
    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await compiler.compileAll();
    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    const html = await prodEngine.render('view_email', {});
    assert.ok(html.includes('<a href="mailto:hello@js.org">hello@js.org</a>'));
    assert.ok(html.includes('<a href="mailto:support@js-agency.com">support@js-agency.com</a>'));
    assert.ok(html.includes('<span>follow @js-tips or contact user@js for help or ops@endsection-agency.com</span>'));
    assert.ok(html.includes('<div class="btn-sm-primary">42</div>'));
  });

  it('compiles inline closing directives followed by file extensions or domain suffixes', async () => {
    await writeView(
      'inline_suffixes',
      `<img src="/img/icon-@if(active)on@else off@endif.png">
<img src="/img/logo-@if(dark)dark@endif-v2.png">
<a href="https://app@if(dev)-dev@endif.example.com">link</a>
<img src="/img/badge-@foreach(tag of tags){{ tag }}@endforeach.svg">
<p>@endif_helper</p>`
    );
    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await compiler.compileAll();
    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    const html = await prodEngine.render('inline_suffixes', { active: true, dark: true, dev: true, tags: ['a', 'b'] });
    assert.ok(html.includes('<img src="/img/icon-on.png">'));
    assert.ok(html.includes('<img src="/img/logo-dark-v2.png">'));
    assert.ok(html.includes('<a href="https://app-dev.example.com">link</a>'));
    assert.ok(html.includes('<img src="/img/badge-ab.svg">'));
    assert.ok(html.includes('<p>@endif_helper</p>'));
  });

  it('rejects traversal names in ViewAnalyzer._readCompiledProfile', async () => {
    const { ViewAnalyzer } = await import('../core/views/ViewAnalyzer.js');
    const outsideFile = path.join(path.dirname(tmpOutputDir), 'secret.dc');
    await fs.writeFile(outsideFile, '/* ASYNC: 0 */\n/* VIEW_META: {"isAsync":false} */\n', 'utf8');
    try {
      const res1 = await readCompiledProfile(tmpOutputDir, '../secret');
      const res2 = await readCompiledProfile(tmpOutputDir, '..secret');
      assert.equal(res1.found, false);
      assert.equal(res2.found, false);
    } finally {
      await fs.rm(outsideFile, { force: true });
    }
  });

  it('handles section named hasOwnProperty without error', async () => {
    await writeView('layout_hop', '<header>@yield("hasOwnProperty")</header>');
    await writeView('view_hop', '@extends("layout_hop")\n@section("hasOwnProperty")\n<span>custom</span>\n@endsection');
    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await compiler.compileAll();
    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    await prodEngine.preload();
    const html = await prodEngine.render('view_hop', {});
    assert.ok(html.includes('<span>custom</span>'));
  });

  it('compileAll throws AggregateError when view compilation fails and does not write manifest', async () => {
    await writeView('broken', '@section("header")\n<h1>Title</h1>');
    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await assert.rejects(
      async () => { await compiler.compileAll(); },
      (err) => {
        assert.ok(err instanceof AggregateError || err instanceof Error);
        assert.ok(err.message.includes('failed to compile 1 view(s)'));
        return true;
      }
    );
    const manifestExists = await fs.access(path.join(tmpOutputDir, 'manifest.json')).then(() => true).catch(() => false);
    assert.equal(manifestExists, false);
  });

  it('throws DiagnosticError for missing @include in local environment', async () => {
    await writeView('page_with_missing', '<div>@include("components.nonexistent")</div>');
    const localEngine = new ViewEngine(null, {
      viewsPath: tmpViewsDir,
      env: 'local',
      logger: { warn: () => {}, error: () => {} }
    });

    await assert.rejects(
      async () => { await localEngine.render('page_with_missing'); },
      (err) => {
        assert.ok(err.isDiagnostic);
        assert.ok(err.message.includes('missing view partial "components.nonexistent"'));
        return true;
      }
    );
  });

  it('compiles compact object literals in expressions', async () => {
    await writeView('compactobj', '{{ {a:{b:2}}.a.b }}');
    const compiler = new ViewCompiler(tmpViewsDir, { outputDir: tmpOutputDir, logger: { warn: () => {} } });
    await compiler.compileAll();
    const prodEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'production', dcPath: tmpOutputDir });
    await prodEngine.preload();
    assert.equal(await prodEngine.render('compactobj', {}), '2');
    assert.equal(scanUntilToken('{a:{b:2}}}}x', 0, '}}'), 9);
  });

  it('accepts method calls named t in sync rendering', async () => {
    await writeView('methodt', '<p>{{ obj.t("x") }}</p>');
    const localEngine = new ViewEngine(null, { viewsPath: tmpViewsDir, env: 'local' });
    const data = { obj: { t: (s) => s.toUpperCase() } };
    assert.equal(await localEngine.render('methodt', data), '<p>X</p>');
    assert.equal(localEngine.renderSync('methodt', data), '<p>X</p>');
    assert.equal(analyzeViewCodeSignals('obj.t("")', null, {}).isAsync, false);
    assert.equal(analyzeViewCodeSignals('t("")', null, {}).isAsync, true);
  });
});