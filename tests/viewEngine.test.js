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
import ViewEngine from '../core/views/ViewEngine.js';
import ViewCompiler, { SYM_COMPILE_VIEW_TO_CODE } from '../core/views/ViewCompiler.js';
import Config from '../core/support/Config.js';
import { cleanupTranslationWatchers } from '../core/support/Helpers.js';
import Request from '../core/http/Request.js';
import RequestContext from '../core/http/RequestContext.js';
import { clearActiveApp, getActiveApp, reqBridge, setActiveApp, viewCompilerBridge } from './_internals.js';

describe('ViewEngine', () => {
  let viewsDir, engine;

  beforeEach(async () => {
    Config.register('app', { env: 'local', shield: false, key: 'test-app-key-minimum-32-chars!!' });
    viewsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-views-'));
    engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
  });

  afterEach(async () => {
    await fs.rm(viewsDir, { recursive: true, force: true });
    await cleanupTranslationWatchers();
  });

  async function writeView(name, content) {
    const filePath = path.join(viewsDir, name.replace(/\./g, path.sep) + '.d');
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, 'utf8');
  }

  it('renders escaped output with {{ }}', async () => {
    await writeView('test', '<p>{{ name }}</p>');
    const html = await engine.render('test', { name: 'Satou' });
    assert.ok(html.includes('Satou'));
  });

  it('escapes html in {{ }}', async () => {
    await writeView('test', '<p>{{ name }}</p>');
    const html = await engine.render('test', { name: '<script>xss</script>' });
    assert.ok(html.includes('&lt;script&gt;'));
    assert.ok(!html.includes('<script>xss</script>'));
  });

  it('renders raw output with {!! !!}', async () => {
    await writeView('test', '<div>{!! html !!}</div>');
    const html = await engine.render('test', { html: '<b>bold</b>' });
    assert.ok(html.includes('<b>bold</b>'));
  });

  it('renders @json directive safely against xss', async () => {
    await writeView('test', '<script>const data = @json(obj);</script>');
    const html = await engine.render('test', { obj: { a: 1, text: '</script><script>alert(1)</script>' } });
    assert.ok(html.includes('{"a":1,"text":"\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e"}'));
    assert.ok(!html.includes('</script><script>'));
  });

  it('renders @json directive escaping double quotes inside values as unicode 0022', async () => {
    await writeView('test', '<div data-props=\'@json(obj)\'></div>');
    const html = await engine.render('test', { obj: { payload: 'value " onmouseover="alert(1)' } });
    assert.ok(html.includes('{"payload":"value \\u0022 onmouseover=\\u0022alert(1)"}'));
    assert.ok(!html.includes('value \\"'));
  });

  it('correctly extracts variables after @json directive containing quotes in regex', async () => {
    await writeView('test', '<script>const d = @json(translations);</script>\n@foreach(const dev of devices)\n<span>{{ dev.name }}</span>\n@endforeach');
    const html = await engine.render('test', {
      translations: { hello: "world" },
      devices: [{ name: 'phone' }, { name: 'laptop' }]
    });
    assert.ok(html.includes('phone'));
    assert.ok(html.includes('laptop'));
  });

  it('renders @if / @else / @endif', async () => {
    await writeView('test', '@if(show)\n<p>visible</p>\n@else\n<p>hidden</p>\n@endif');
    const shown = await engine.render('test', { show: true });
    assert.ok(shown.includes('visible'));
    assert.ok(!shown.includes('hidden'));

    const hidden = await engine.render('test', { show: false });
    assert.ok(hidden.includes('hidden'));
    assert.ok(!hidden.includes('visible'));
  });

  it('renders @elseif', async () => {
    await writeView('test', '@if(role === "admin")\n<p>admin</p>\n@elseif(role === "editor")\n<p>editor</p>\n@else\n<p>viewer</p>\n@endif');
    const html = await engine.render('test', { role: 'editor' });
    assert.ok(html.includes('editor'));
    assert.ok(!html.includes('admin'));
  });

  it('renders @foreach with $index', async () => {
    await writeView('test', '@foreach(const item of items)\n<li>{{ $index }}: {{ item }}</li>\n@endforeach');
    const html = await engine.render('test', { items: ['a', 'b', 'c'] });
    assert.ok(html.includes('0: a'));
    assert.ok(html.includes('1: b'));
    assert.ok(html.includes('2: c'));
  });

  it('renders @foreach with $first and $last', async () => {
    await writeView('test', '@foreach(const item of items)\n<li>{{ item }}:{{ $first ? "first" : "" }}:{{ $last ? "last" : "" }}</li>\n@endforeach');
    const html = await engine.render('test', { items: ['a', 'b', 'c'] });
    assert.ok(html.includes('<li>a:first:</li>'));
    assert.ok(html.includes('<li>b::</li>'));
    assert.ok(html.includes('<li>c::last</li>'));
  });

  it('renders @foreach over Set with $first and $last', async () => {
    await writeView('test_set', '@foreach(const item of items)\n<li>{{ item }}:{{ $first ? "first" : "" }}:{{ $last ? "last" : "" }}</li>\n@endforeach');
    const html = await engine.render('test_set', { items: new Set(['x', 'y', 'z']) });
    assert.ok(html.includes('<li>x:first:</li>'));
    assert.ok(html.includes('<li>y::</li>'));
    assert.ok(html.includes('<li>z::last</li>'));
  });

  it('renders default @foreach and @forelse using implicit $item', async () => {
    await writeView('test_implicit_item', '@foreach(items)\n<li>{{ $item }}</li>\n@endforeach');
    const html = await engine.render('test_implicit_item', { items: ['apple', 'banana'] });
    assert.ok(html.includes('<li>apple</li>'));
    assert.ok(html.includes('<li>banana</li>'));
  });

  it('renders @foreach with asynchronous collection expression', async () => {
    await writeView('test_async_foreach', '@foreach(const item of await fetchList())\n<li>{{ item }}</li>\n@endforeach');
    const html = await engine.render('test_async_foreach', {
      fetchList: async () => ['one', 'two', 'three']
    });
    assert.ok(html.includes('<li>one</li>'));
    assert.ok(html.includes('<li>two</li>'));
    assert.ok(html.includes('<li>three</li>'));
  });

  it('renders @forelse with asynchronous collection expression', async () => {
    await writeView('test_async_forelse_empty', '@forelse(item of await fetchEmpty())\n<li>{{ item }}</li>\n@empty\n<p>none</p>\n@endforelse');
    const htmlEmpty = await engine.render('test_async_forelse_empty', {
      fetchEmpty: async () => []
    });
    assert.ok(htmlEmpty.includes('<p>none</p>'));

    await writeView('test_async_forelse_items', '@forelse(item of await fetchList())\n<li>{{ item }}</li>\n@empty\n<p>none</p>\n@endforelse');
    const htmlItems = await engine.render('test_async_forelse_items', {
      fetchList: async () => ['one', 'two']
    });
    assert.ok(htmlItems.includes('<li>one</li>'));
    assert.ok(htmlItems.includes('<li>two</li>'));
  });

  it('throws diagnostic error when async iterable is passed to @foreach or @forelse', async () => {
    async function* makeAsyncGen() {
      yield 'alpha';
      yield 'beta';
    }

    await writeView('test_foreach_async_iter', '@foreach(item of stream)\n<li>{{ item }}</li>\n@endforeach');
    await assert.rejects(
      () => engine.render('test_foreach_async_iter', { stream: makeAsyncGen() }),
      (err) => {
        assert.ok(err.isDiagnostic);
        assert.ok(err.message.includes('stream is an async iterable and cannot be iterated directly in views'));
        assert.equal(err.received, 'AsyncIterable');
        assert.ok(err.tip.includes('await or resolve'));
        return true;
      }
    );

    await writeView('test_forelse_async_iter', '@forelse(item of stream)\n<li>{{ item }}</li>\n@empty\n<p>empty</p>\n@endforelse');
    await assert.rejects(
      () => engine.render('test_forelse_async_iter', { stream: makeAsyncGen() }),
      (err) => {
        assert.ok(err.isDiagnostic);
        assert.ok(err.message.includes('stream is an async iterable and cannot be iterated directly in views'));
        assert.equal(err.received, 'AsyncIterable');
        assert.ok(err.tip.includes('await or resolve'));
        return true;
      }
    );
  });

  it('throws diagnostic error on orphaned @else without matching @if', async () => {
    await writeView('test_orphaned_else', '<p>start</p>\n@else\n<p>fallback</p>');
    await assert.rejects(
      async () => engine.render('test_orphaned_else', {}),
      (err) => {
        assert.ok(err.message.includes('orphaned @else without matching @if'));
        assert.equal(err.received, '@else');
        assert.equal(err.expected, '@if');
        return true;
      }
    );
  });

  it('throws diagnostic error on orphaned @elseif without matching @if', async () => {
    await writeView('test_orphaned_elseif', '<p>start</p>\n@elseif(true)\n<p>fallback</p>');
    await assert.rejects(
      async () => engine.render('test_orphaned_elseif', {}),
      (err) => {
        assert.ok(err.message.includes('orphaned @elseif without matching @if'));
        assert.equal(err.received, '@elseif');
        assert.equal(err.expected, '@if');
        return true;
      }
    );
  });

  it('renders @for loop', async () => {
    await writeView('test', '@for(let i = 0; i < 3; i++)\n<span>{{ i }}</span>\n@endfor');
    const html = await engine.render('test', {});
    assert.ok(html.includes('0'));
    assert.ok(html.includes('1'));
    assert.ok(html.includes('2'));
  });

  it('renders @forelse with @empty', async () => {
    await writeView('test', '@forelse(items as item)\n<li>{{ item }}</li>\n@empty\n<p>none</p>\n@endforelse');

    const withItems = await engine.render('test', { items: ['a'] });
    assert.ok(withItems.includes('a'));
    assert.ok(!withItems.includes('none'));

    const empty = await engine.render('test', { items: [] });
    assert.ok(empty.includes('none'));
  });

  it('throws diagnostic error on @forelse without matching @empty', async () => {
    await writeView('test_forelse_no_empty', '@forelse(items as item)\n<li>{{ item }}</li>\n@endforelse');
    await assert.rejects(
      async () => engine.render('test_forelse_no_empty', { items: [] }),
      (err) => {
        assert.ok(err.message.includes('missing @empty directive in @forelse block'));
        assert.equal(err.received, '@endforelse');
        assert.equal(err.expected, '@empty');
        return true;
      }
    );
  });

  it('renders @js inline', async () => {
    await writeView('test', '@js(const total = items.length)\n<p>{{ total }}</p>');
    const html = await engine.render('test', { items: [1, 2, 3] });
    assert.ok(html.includes('3'));
  });

  it('renders @js block', async () => {
    await writeView('test', '@js\nconst doubled = items.map(i => i * 2);\n@endjs\n@foreach(const d of doubled)\n<span>{{ d }}</span>\n@endforeach');
    const html = await engine.render('test', { items: [1, 2] });
    assert.ok(html.includes('2'));
    assert.ok(html.includes('4'));
  });

  it('renders @extends and @section', async () => {
    await writeView('layouts.main', '<!DOCTYPE html><html><head><title>@yield(\'title\')</title></head><body>@yield(\'content\')</body></html>');
    await writeView('page', '@extends(\'layouts.main\')\n@section(\'title\')hello@endsection\n@section(\'content\')<h1>welcome</h1>@endsection');
    const html = await engine.render('page', {});
    assert.ok(html.includes('<title>hello</title>'));
    assert.ok(html.includes('<h1>welcome</h1>'));
  });

  it('renders @include partial', async () => {
    await writeView('partials.header', '<header>logo</header>');
    await writeView('page', '@include(\'partials.header\')\n<main>content</main>');
    const html = await engine.render('page', {});
    assert.ok(html.includes('<header>logo</header>'));
    assert.ok(html.includes('<main>content</main>'));
  });

  it('throws for missing view', async () => {
    await assert.rejects(() => engine.render('nonexistent', {}));
  });

  it('injects static css and js into the head tag', async () => {
    engine.css.push('/css/app.css');
    engine.js.push('/js/app.js');
    await writeView('headTest', '<html><head><title>test</title></head><body>content</body></html>');
    const html = await engine.render('headTest', {});
    assert.ok(html.includes('<link rel="stylesheet" href="/css/app.css">'), 'should include css link');
    assert.ok(html.includes('<script src="/js/app.js"></script>'), 'should include JS script');
    assert.ok(!html.includes('@@STATIC_HEAD@@'), 'should replace placeholder');
  });

  it('restricts access to sensitive config keys in template', async () => {
    Config.register('app', { name: 'MyApp', secret: '1234', database_pass: 'dbpass', key: '5678' });
    await writeView('configTest', '<p>{{ Config.get("app.name") }}</p><p>{{ Config.get("app.secret") }}</p><p>{{ Config.get("app.database_pass") }}</p>');
    const html = await engine.render('configTest', {});
    assert.ok(html.includes('MyApp'));
    assert.ok(!html.includes('1234'));
    assert.ok(!html.includes('dbpass'));

    await writeView('configObjectTest', '<p>{{ JSON.stringify(Config.get("app")) }}</p>');
    const htmlObj = await engine.render('configObjectTest', {});
    assert.ok(htmlObj.includes('MyApp'));
    assert.ok(!htmlObj.includes('1234'));
    assert.ok(!htmlObj.includes('dbpass'));
    assert.ok(!htmlObj.includes('5678'));

    const fallbackOne = engine.safeConfig.get('nonexistent.setting', { num: 1 });
    const fallbackTwo = engine.safeConfig.get('nonexistent.setting', { num: 2 });
    assert.equal(fallbackOne.num, 1);
    assert.equal(fallbackTwo.num, 2);
  });

  describe('Model integration', () => {
    let mockAppBackup;

    beforeEach(async () => {
      mockAppBackup = getActiveApp();
      const mod = await import(`../core/database/Model.js?t=${Date.now()}`);
      const Model = mod.default;

      setActiveApp({
        env: 'test',
        db: {
          table: () => ({
            where() { return this; },
            limit() { return this; },
            async first() { return { id: 1, name: 'Database Satou' }; },
            async get() { return [{ id: 1, name: 'Database Satou' }]; }
          })
        }
      });

      class User extends Model { }
      globalThis.UserClass = User;
    });

    afterEach(() => {
      if (mockAppBackup) {
        setActiveApp(mockAppBackup);
      } else {
        clearActiveApp();
      }
      delete globalThis.UserClass;
    });

    it('evaluates async Model lookup inside {{ }} expression', async () => {
      await writeView('test', '<p>{{ (await User.findByEmail("test")).name }}</p>');
      const html = await engine.render('test', { User: globalThis.UserClass });
      assert.ok(html.includes('Database Satou'));
    });

    it('evaluates async Model lookup inside @js block', async () => {
      await writeView('test', '@js\nconst user = await User.findByEmail("test");\n@endjs\n<span>{{ user.name }}</span>');
      const html = await engine.render('test', { User: globalThis.UserClass });
      assert.ok(html.includes('Database Satou'));
    });

    it('renders complex loop with @js and await', async () => {
      const mockTrack = {
        id: 1,
        title: 'track 1',
        async getCovers() { return { medium: 'https://dstrn.xyz/cover.jpg' }; },
        async getArtistNames() { return 'artist 1'; }
      };
      const template = `
        @forelse(const track of items)
          @js(const covers = await track.getCovers();)
          <div><img src="{{ covers.medium }}"></div>
        @empty
          <p>empty</p>
        @endforelse
      `;
      await writeView('repro_url', template);
      const html = await engine.render('repro_url', { items: [mockTrack] });
      assert.ok(html.includes('src="https://dstrn.xyz/cover.jpg"'));
      assert.ok(!html.includes('%22'), 'should not contain encoded quotes in URL');
    });
  });

  it('loads compiled .dc files instead of parsing when in production', async () => {
    const dcDir = path.join(os.tmpdir(), 'dfw-views-dc-' + Math.random());
    try {
      await fs.mkdir(dcDir, { recursive: true });
      const dcCode = `
        let __out = "";
        __out += "<p>hello from dc, " + data.name + "</p>\\n";
        return __out;
      `;
      await fs.writeFile(path.join(dcDir, 'test-dc.dc'), dcCode, 'utf8');

      const crypto = await import('crypto');
      const Config = (await import('../core/support/Config.js')).default;
      const appKey = Config.get('app.key');
      const hmac = crypto.createHmac('sha256', appKey).update(dcCode).digest('hex');
      await fs.writeFile(path.join(dcDir, 'manifest.json'), JSON.stringify({ 'test-dc.dc': hmac }));

      const prodEngine = new ViewEngine(null, { viewsPath: viewsDir, env: 'production', dcPath: dcDir });
      await prodEngine.preload();

      const html = await prodEngine.render('test-dc', { name: 'Tarou' });
      assert.ok(html.includes('hello from dc, Tarou'));
    } finally {
      await fs.rm(dcDir, { recursive: true, force: true });
    }
  });

  it('preload method loads all .dc files into cache', async () => {
    const dcDir = path.join(os.tmpdir(), 'dfw-views-dc-' + Math.random());
    try {
      await fs.mkdir(dcDir, { recursive: true });
      const dcCode = `return "preloaded";`;
      await fs.writeFile(path.join(dcDir, 'preload-test.dc'), dcCode, 'utf8');

      const crypto = await import('crypto');
      const Config = (await import('../core/support/Config.js')).default;
      const appKey = Config.get('app.key');
      const hmac = crypto.createHmac('sha256', appKey).update(dcCode).digest('hex');
      await fs.writeFile(path.join(dcDir, 'manifest.json'), JSON.stringify({ 'preload-test.dc': hmac }));

      const prodEngine = new ViewEngine(null, { viewsPath: viewsDir, env: 'production', dcPath: dcDir });
      await prodEngine.preload();

      assert.ok(prodEngine.compiledCache.has('preload-test'));
      assert.strictEqual(prodEngine.compiledCache.get('preload-test').body, undefined);
      const html = await prodEngine.render('preload-test', {});
      assert.strictEqual(html, 'preloaded');
    } finally {
      await fs.rm(dcDir, { recursive: true, force: true });
    }
  });

  it('preload stays silent on debug without a logger', async () => {
    const dcDir = path.join(os.tmpdir(), 'dfw-views-dc-' + Math.random());
    try {
      await fs.mkdir(dcDir, { recursive: true });
      const dcCode = `return "preloaded";`;
      await fs.writeFile(path.join(dcDir, 'preload-quiet.dc'), dcCode, 'utf8');

      const crypto = await import('crypto');
      const Config = (await import('../core/support/Config.js')).default;
      const appKey = Config.get('app.key');
      const hmac = crypto.createHmac('sha256', appKey).update(dcCode).digest('hex');
      await fs.writeFile(path.join(dcDir, 'manifest.json'), JSON.stringify({ 'preload-quiet.dc': hmac }));

      const prodEngine = new ViewEngine(null, { viewsPath: viewsDir, env: 'production', dcPath: dcDir });
      const logs = [];
      const origLog = console.log;
      console.log = (...args) => logs.push(args.join(' '));
      try {
        await prodEngine.preload();
      } finally {
        console.log = origLog;
      }

      assert.ok(prodEngine.compiledCache.has('preload-quiet'));
      assert.deepEqual(logs.filter(m => m.includes('[viewengine]')), []);
    } finally {
      await fs.rm(dcDir, { recursive: true, force: true });
    }
  });

  it('omits raw body in compiled cache during production', async () => {
    const prodEngine = new ViewEngine(null, { viewsPath: viewsDir, env: 'production' });
    await writeView('body_omit_test', '<p>no body stored</p>');
    await prodEngine.render('body_omit_test', {});
    const cached = prodEngine.compiledCache.get('body_omit_test');
    assert.strictEqual(cached.body, undefined);
  });

  it('formats syntax errors using diagnostic error during view preloading', async () => {
    await writeView('broken_syntax', '<div>@js const x = ; @endjs</div>');
    const logs = [];
    const prodEngine = new ViewEngine(null, { viewsPath: viewsDir, env: 'production', dcPath: path.join(viewsDir, 'nonexistent_dc') });
    prodEngine.logger = {
      warn: (msg) => logs.push(msg),
      debug: () => {}
    };
    await prodEngine.preload();
    assert.ok(logs.some(m => m.includes('failed to compile view "broken_syntax"')));
  });

  describe('localization and pagination', () => {
    it('renders @t directive for translations', async () => {
      const langRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-lang-ve-'));
      Config.register('app', { env: 'test', langPath: langRoot });
      const langDir = path.join(langRoot, 'en');
      await fs.mkdir(langDir, { recursive: true });
      await fs.writeFile(path.join(langDir, 'test.json'), JSON.stringify({ welcome: 'welcome home' }), 'utf8');

      try {
        await writeView('loc', '<p>@t(\'test.welcome\')</p>');
        const html = await engine.render('loc', {});
        assert.ok(html.includes('welcome home'));
      } finally {
        await fs.rm(langRoot, { recursive: true, force: true });
        Config.register('app', { env: 'local', shield: false });
      }
    });

    it('renders @pagination directive correctly', async () => {
      const paginatedData = {
        current_page: 2,
        last_page: 5,
        prev_page_url: '?page=1',
        next_page_url: '?page=3',
        data: []
      };

      await writeView('pag', '@pagination(items)\n@endpagination');
      const html = await engine.render('pag', { items: paginatedData });

      assert.ok(html.includes('class="pagination"'));
      assert.ok(html.includes('?page=1'));
      assert.ok(html.includes('?page=3'));
      assert.ok(html.includes('?page=2'));
    });

    it('renders standalone @pagination directive without @endpagination', async () => {
      const paginatedData = {
        current_page: 2,
        last_page: 5,
        prev_page_url: '?page=1',
        next_page_url: '?page=3',
        data: []
      };

      await writeView('standalonepag', '<div class="list">@pagination(items)</div>');
      const html = await engine.render('standalonepag', { items: paginatedData });

      assert.ok(html.includes('class="pagination"'));
      assert.ok(html.includes('?page=1'));
      assert.ok(html.includes('?page=3'));
      assert.ok(html.includes('?page=2'));
    });

    it('renders standalone @pagination with spa options', async () => {
      const paginatedData = {
        current_page: 2,
        last_page: 5,
        prev_page_url: '?page=1',
        next_page_url: '?page=3',
        data: []
      };

      await writeView('spapag', '@pagination(items, true, "#my-table")');
      const html = await engine.render('spapag', { items: paginatedData });

      assert.ok(html.includes('class="pagination"'));
      assert.ok(html.includes('d-link target="#my-table"'));
    });

    it('renders custom @pagination block with scoped variables', async () => {
      const paginatedData = {
        current_page: 2,
        last_page: 5,
        prev_page_url: '?page=1',
        next_page_url: '?page=3',
        total: 50,
        per_page: 10,
        data: []
      };

      await writeView('custompag', '@pagination(items)<p>page {{ current }} of {{ last }} (total {{ total }})</p>@endpagination');
      const html = await engine.render('custompag', { items: paginatedData });

      assert.ok(html.includes('<p>page 2 of 5 (total 50)</p>'));
    });

    it('renders multiple independent @pagination blocks on one view without variable collision', async () => {
      const users = {
        current_page: 1,
        last_page: 3,
        prev_page_url: null,
        next_page_url: '?page=2',
        total: 30,
        data: []
      };
      const logs = {
        current_page: 4,
        last_page: 6,
        prev_page_url: '?page=3',
        next_page_url: '?page=5',
        total: 60,
        data: []
      };

      await writeView('multipag', `
@pagination(users)
  <div id="u">users: {{ current }}/{{ last }}</div>
@endpagination
@pagination(logs)
  <div id="l">logs: {{ current }}/{{ last }}</div>
@endpagination
      `);
      const html = await engine.render('multipag', { users, logs });

      assert.ok(html.includes('<div id="u">users: 1/3</div>'));
      assert.ok(html.includes('<div id="l">logs: 4/6</div>'));
    });

    it('renders paginator.links() directly via unescaped tags', async () => {
      const Paginator = (await import('../core/database/Paginator.js')).default;
      const paginator = new Paginator(['a'], 40, 10, 2, { path: '/items' });

      await writeView('linkstag', '{!! items.links() !!}');
      const html = await engine.render('linkstag', { items: paginator });

      assert.ok(html.includes('class="pagination"'));
      assert.ok(html.includes('href="/items?page=2"'));
    });
  });

  describe('escapeJs in views', () => {
    it('escapes javascript strings in view template expressions', async () => {
      await writeView('jsview', `<script>const val = "{!! escapeJs(userString) !!}";</script>`);
      const html = await engine.render('jsview', {
        userString: 'hello "world", it\'s `cool` </script>'
      });
      assert.ok(html.includes('hello \\"world\\", it\\\'s \\`cool\\` <\\/script>'));
    });
  });

  describe('csrf injection', () => {
    it('injects csrf hidden input for freshly compiled view with <form>', async () => {
      Config.register('app', { env: 'local', shield: false });
      await writeView('formview', '<form method="post"><input name="x"></form>');
      const req = new Request({ url: '/', method: 'GET', headers: {} });
      req.csrfToken = () => 'tok-1';
      const html = await RequestContext.run(
        req,
        () => engine.render('formview')
      );
      assert.ok(html.includes('<input type="hidden" name="_csrf" value="tok-1">'), 'csrf hidden input must be injected');
      assert.ok(!html.includes('<!-- __CSRF_FIELD__ -->'));
    });

    it('injects csrf meta into head when template has </head>', async () => {
      Config.register('app', { env: 'local', shield: false });
      await writeView('formviewmeta', '<!doctype html><html><head><title>x</title></head><body><form method="post"><input name="x"></form></body></html>');
      const req = new Request({ url: '/', method: 'GET', headers: {} });
      req.csrfToken = () => 'tok-1';
      const html = await RequestContext.run(
        req,
        () => engine.render('formviewmeta')
      );
      assert.ok(html.includes('<meta name="csrf-token" content="tok-1">'), 'csrf meta must be injected into head when </head> present');
      assert.ok(html.includes('<input type="hidden" name="_csrf" value="tok-1">'), 'csrf hidden input must also be injected');
    });

    it('does not inject csrf when no <form> is present', async () => {
      Config.register('app', { env: 'local', shield: false });
      await writeView('noform', '<p>hello {{ name }}</p>');
      const req = new Request({ url: '/', method: 'GET', headers: {} });
      req.csrfToken = () => 'tok-2';
      const html = await RequestContext.run(
        req,
        () => engine.render('noform', { name: 'world' })
      );
      assert.ok(!html.includes('name="_csrf"'));
      assert.ok(!html.includes('csrf-token'));
    });

    it('does not inject csrf when _req has no csrfToken function', async () => {
      Config.register('app', { env: 'local', shield: false });
      await writeView('formview2', '<form method="post"></form>');
      const req = new Request({ url: '/', method: 'GET', headers: {} });
      req.csrfToken = undefined;
      const html = await RequestContext.run(
        req,
        () => engine.render('formview2')
      );
      assert.ok(!html.includes('name="_csrf"'));
    });
  });

  describe('shield meta injection', () => {
    it('injects shield challenge meta when app.shield is true', async () => {
      Config.register('app', { env: 'local', shield: true, key: 'test-shield-key-minimum-32-chars!!' });
      const shieldEngine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
      await writeView('shieldview', '<!doctype html><html><head><title>x</title></head><body><p>hello</p></body></html>');
      const html = await shieldEngine.render('shieldview', {});
      assert.ok(html.includes('shield-challenge'), 'shield meta must be injected when app.shield is true');
    });

    it('does not inject shield meta when app.shield is false', async () => {
      Config.register('app', { env: 'local', shield: false });
      const plainEngine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
      await writeView('plainview', '<p>hello</p>');
      const html = await plainEngine.render('plainview', {});
      assert.ok(!html.includes('shield-challenge'));
    });
  });

  describe('csrf injection on precompiled .dc views', () => {
    let tmpViews, tmpDc;

    beforeEach(async () => {
      Config.register('app', { env: 'production', shield: false, key: 'test-app-key-minimum-32-chars!!' });
      tmpViews = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-formsrc-'));
      tmpDc = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-formdc-'));
    });

    afterEach(async () => {
      await fs.rm(tmpViews, { recursive: true, force: true });
      await fs.rm(tmpDc, { recursive: true, force: true });
    });

    async function compileViewTo(viewName, source) {
      const srcPath = path.join(tmpViews, viewName.replace(/\./g, path.sep) + '.d');
      await fs.mkdir(path.dirname(srcPath), { recursive: true });
      await fs.writeFile(srcPath, source, 'utf8');
      const { default: ViewCompiler } = await import('../core/views/ViewCompiler.js');
      const { default: Config } = await import('../core/support/Config.js');
      const { default: crypto } = await import('crypto');
      const compiler = new ViewCompiler(tmpViews, { outputDir: tmpDc });
      const { body: fnBody } = await viewCompilerBridge.compileViewToCode(compiler, viewName);
      const manifestPath = path.join(tmpDc, 'manifest.json');
      let manifest = {};
      try { manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8')); } catch { }
      const appKey = Config.get('app.key');
      manifest[`${viewName}.dc`] = crypto.createHmac('sha256', appKey).update(fnBody).digest('hex');
      await fs.writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
    }

    async function renderPrecompiled(viewName, data) {
      const prodEngine = new ViewEngine(null, { viewsPath: tmpViews, env: 'production', dcPath: tmpDc });
      await prodEngine.preload();
      return prodEngine.render(viewName, data);
    }

    it('injects csrf hidden input when precompiled .dc view contains <form>', async () => {
      await compileViewTo('formdc', '<form method="post"><input name="x"></form>');
      const req = new Request({ url: '/', method: 'GET', headers: {} });
      req.csrfToken = () => 'formtok';
      const html = await RequestContext.run(
        req,
        () => renderPrecompiled('formdc')
      );
      assert.ok(html.includes('<input type="hidden" name="_csrf" value="formtok">'),
        'csrf hidden input must be injected into precompiled .dc rendered output');
    });

    it('injects csrf meta into head when precompiled .dc view has </head> and <form>', async () => {
      await compileViewTo('formmeta', '<!doctype html><html><head><title>x</title></head><body><form method="post"><input name="x"></form></body></html>');
      const req = new Request({ url: '/', method: 'GET', headers: {} });
      req.csrfToken = () => 'formtok2';
      const html = await RequestContext.run(
        req,
        () => renderPrecompiled('formmeta')
      );
      assert.ok(html.includes('<meta name="csrf-token" content="formtok2">'),
        'csrf meta must be injected into head of precompiled .dc rendered output when </head> present');
      assert.ok(html.includes('<input type="hidden" name="_csrf" value="formtok2">'),
        'csrf hidden input must also be injected into precompiled .dc rendered output');
    });

    it('does not inject csrf when precompiled .dc view has no <form>', async () => {
      await compileViewTo('noformdc', '<p>hello from dc</p>');
      const req = new Request({ url: '/', method: 'GET', headers: {} });
      req.csrfToken = () => 'noformtok';
      const html = await RequestContext.run(
        req,
        () => renderPrecompiled('noformdc')
      );
      assert.ok(!html.includes('name="_csrf"'));
      assert.ok(!html.includes('csrf-token'));
    });

    it('injects shield meta into precompiled .dc output when app.shield is true', async () => {
      Config.register('app', { env: 'production', shield: true, key: 'test-app-key-minimum-32-chars!!' });
      await compileViewTo('shielddc', '<!doctype html><html><head><title>x</title></head><body><p>hi</p></body></html>');
      const html = await renderPrecompiled('shielddc', {});
      assert.ok(html.includes('shield-challenge'),
        'shield meta must be present in precompiled .dc rendered output');
    });
  });

  describe('request context and blacklist filtering', () => {
    it('filters blacklisted request properties and passes allowed properties', async () => {
      await writeView('req_test', '<div>{{ user_agent }}|{{ typeof app }}|{{ typeof db }}|{{ typeof res }}</div>');
      const req = new Request({ url: '/', method: 'GET', headers: {} }, { secret: 'leak' });
      req.user_agent = 'Mozilla/5.0';
      req.db = { query: 'leak' };
      req.res = { end: 'leak' };
      Object.defineProperty(req, 'socket', { value: { write: 'leak' }, enumerable: true, configurable: true });
      Object.defineProperty(req, 'session', { value: { token: 'leak' }, enumerable: true, configurable: true });
      reqBridge.setCookies(req, { session_id: 'leak' });
      req.connection = { remote: 'leak' };
      const html = await RequestContext.run(req, () => engine.render('req_test'));

      assert.ok(html.includes('Mozilla/5.0'));
      assert.ok(html.includes('undefined|undefined|undefined'));
    });

    it('allows explicit data properties to override request properties', async () => {
      await writeView('override_test', '<p>{{ title }}</p>');
      const req = new Request({ url: '/', method: 'GET', headers: {} });
      req.title = 'req title';
      const html = await RequestContext.run(
        req,
        () => engine.render('override_test', { title: 'explicit title' })
      );

      assert.ok(html.includes('explicit title'));
      assert.ok(!html.includes('req title'));
    });
  });

  it('lazy loads nested compiled .dc views on demand in production', async () => {
    const dcDir = path.join(os.tmpdir(), 'dfw-nested-dc-' + Math.random());
    try {
      const nestedDir = path.join(dcDir, 'users');
      await fs.mkdir(nestedDir, { recursive: true });
      const dcCode = 'return "<p>user: " + data.name + "</p>";';
      await fs.writeFile(path.join(nestedDir, 'profile.dc'), dcCode, 'utf8');

      const crypto = await import('crypto');
      const Config = (await import('../core/support/Config.js')).default;
      const appKey = Config.get('app.key');
      const hmac = crypto.createHmac('sha256', appKey).update(dcCode).digest('hex');
      await fs.writeFile(path.join(dcDir, 'manifest.json'), JSON.stringify({ 'users.profile.dc': hmac }));

      const prodEngine = new ViewEngine(null, { viewsPath: viewsDir, env: 'production', dcPath: dcDir });
      const html = await prodEngine.render('users.profile', { name: 'Hanako' });
      assert.ok(html.includes('user: Hanako'));
    } finally {
      await fs.rm(dcDir, { recursive: true, force: true });
    }
  });

  it('renderSync propagates runtime errors instead of swallowing them', async () => {
    await writeView('err_sync', '<p>{{ undefinedVar.property }}</p>');
    await engine.render('err_sync', { undefinedVar: { property: 'ok' } });
    assert.throws(
      () => engine.renderSync('err_sync', {}),
      err => err instanceof Error
    );
  });

  it('clearCache resets staticHeadContent', async () => {
    await writeView('head_reset', '<p>ok</p>');
    await engine.render('head_reset', {});
    assert.ok(typeof engine.staticHeadContent === 'string');
    engine.clearCache();
    assert.equal(engine.staticHeadContent, undefined);
  });

  it('does not expose _req on view context while binding req in renderSync', async () => {
    await writeView('req_desc', '<p>{{ title }}</p>');
    await engine.render('req_desc', { title: 'ok' });
    const cached = engine.compiledCache.get('req_desc');
    assert.ok(cached);
    const fakeReq = new Request({ url: '/test', method: 'GET', headers: {} });
    let capturedInternal = 'unset';
    let capturedReq = null;
    const origFn = cached.fn;
    cached.fn = function(context, ...rest) {
      capturedInternal = Object.getOwnPropertyDescriptor(context, '_req');
      capturedReq = context.req;
      return origFn.call(this, context, ...rest);
    };
    try {
      engine.renderSync('req_desc', { title: 'ok' }, fakeReq);
      assert.strictEqual(capturedInternal, undefined);
      assert.strictEqual(capturedReq, fakeReq);
    } finally {
      cached.fn = origFn;
    }
  });

  it('constructs from app instance directly via constructor injection', () => {
    const mockApp = {
      basePath: viewsDir,
      env: 'production',
      logger: { info: () => {} }
    };
    const e = new ViewEngine(mockApp);
    assert.equal(e.app, mockApp);
    assert.equal(e.viewsRoot, path.join(viewsDir, 'views'));
    assert.equal(e.dcPath, path.join(viewsDir, 'storage', 'framework', 'views'));
    assert.equal(e.env, 'production');
    assert.equal(e.logger, mockApp.logger);
  });

  it('recreates safeConfig when clearCache is called', () => {
    const origSafe = engine.safeConfig;
    engine.clearCache();
    assert.notEqual(engine.safeConfig, origSafe);
    assert.ok(typeof engine.safeConfig === 'object');
  });

  describe('context encoding and directive handling', () => {
    const originalAppConfig = Config.get('app');
    let ctxTmpDir;
    let ctxViewsDir;
    let ctxCoreErrorsDir;
    let ctxLangDir;
    let ctxDcDir;

    beforeEach(async () => {
      ctxTmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-views-ctx-'));
      ctxViewsDir = path.join(ctxTmpDir, 'views');
      ctxCoreErrorsDir = path.join(ctxTmpDir, 'core-errors');
      ctxLangDir = path.join(ctxTmpDir, 'lang');
      ctxDcDir = path.join(ctxTmpDir, 'dc');
      await fs.mkdir(ctxViewsDir, { recursive: true });
      await fs.mkdir(ctxCoreErrorsDir, { recursive: true });
      await fs.mkdir(path.join(ctxLangDir, 'en'), { recursive: true });
      await fs.mkdir(ctxDcDir, { recursive: true });
      await fs.writeFile(path.join(ctxCoreErrorsDir, '404.d'), 'CORE404', 'utf8');
      await fs.writeFile(path.join(ctxLangDir, 'en', 'messages.json'), JSON.stringify({ hello: 'hi' }), 'utf8');
      Config.register('app', { env: 'production', shield: false, locale: 'en', langPath: ctxLangDir, key: 'test-app-key-minimum-32-chars!!' });
    });

    afterEach(async () => {
      await cleanupTranslationWatchers();
      if (originalAppConfig) Config.register('app', originalAppConfig);
      await fs.rm(ctxTmpDir, { recursive: true, force: true });
    });

    async function ctxWriteView(name, content) {
      const filePath = path.join(ctxViewsDir, name.replace(/\./g, path.sep) + '.d');
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, content, 'utf8');
      return filePath;
    }

    function ctxMakeEngine(logger = null) {
      return new ViewEngine(null, { viewsPath: ctxViewsDir, env: 'production', coreErrorsPath: ctxCoreErrorsDir, logger });
    }

    it('url attributes keep legacy escaping and explicit safeUrl stays opt-in', async () => {
      const warnings = [];
      const logger = { warn: (m) => warnings.push(m), error: () => {}, info: () => {}, debug: () => {} };
      const engine = ctxMakeEngine(logger);
      await ctxWriteView('urlauto', '<a href="{{ u }}">x</a><img src="{{ u }}">');
      assert.equal(await engine.render('urlauto', { u: 'javascript:alert(1)' }), '<a href="javascript:alert(1)">x</a><img src="javascript:alert(1)">');
      assert.equal(await engine.render('urlauto', { u: 'data:image/png;base64,iVBORw0KGgo=' }), '<a href="data:image/png;base64,iVBORw0KGgo=">x</a><img src="data:image/png;base64,iVBORw0KGgo=">');
      assert.equal(await engine.render('urlauto', { u: 'https://example.com/?a=1&b=2' }), '<a href="https://example.com/?a=1&amp;b=2">x</a><img src="https://example.com/?a=1&amp;b=2">');
      assert.equal(await engine.render('urlauto', { u: '/local/path' }), '<a href="/local/path">x</a><img src="/local/path">');
      await ctxWriteView('urlsegment', '<a href="/files/{{n}}">x</a><div data="{{v}}">y</div>');
      assert.equal(await engine.render('urlsegment', { n: 'data:notes.txt', v: 'javascript:alert(1)' }), '<a href="/files/data:notes.txt">x</a><div data="javascript:alert(1)">y</div>');
      await ctxWriteView('urlexplicit', '<a href="{{ safeUrl(u) }}">x</a>');
      assert.equal(await engine.render('urlexplicit', { u: 'javascript:alert(1)' }), '<a href="#">x</a>');
      assert.equal(await engine.render('urlexplicit', { u: 'data:image/png;base64,iVBORw0KGgo=' }), '<a href="#">x</a>');
      assert.equal(warnings.length, 0, warnings.join('\n'));
    });

    it('encodes unquoted attributes automatically so breakouts stay inert', async () => {
      const engine = ctxMakeEngine();
      await ctxWriteView('unqauto', '<div id={{ v }}>x</div>');
      assert.equal(await engine.render('unqauto', { v: 'a onmouseover=alert(1)' }), '<div id=a&#32;onmouseover&#61;alert(1)>x</div>');
      assert.equal(await engine.render('unqauto', { v: 'plain' }), '<div id=plain>x</div>');
      await ctxWriteView('unqexplicit', '<div id={{ attr(v) }}>x</div>');
      assert.equal(await engine.render('unqexplicit', { v: 'a b' }), '<div id=a&amp;#32;b>x</div>');
    });

    it('encodes inline handler values so quotes cannot break out', async () => {
      const engine = ctxMakeEngine();
      await ctxWriteView('handlerauto', `<button onclick="f('{{ v }}')">x</button>`);
      assert.equal(await engine.render('handlerauto', { v: 'plain' }), `<button onclick="f('plain')">x</button>`);
      const hostile = await engine.render('handlerauto', { v: `';alert(1);//` });
      assert.equal(hostile, `<button onclick="f('\\&#039;;alert(1);\\/\\/')">x</button>`);
    });

    it('lexer state advances past interpolation-first unquoted values', async () => {
      const engine = ctxMakeEngine();
      const hostile = `');alert(1);//`;
      await ctxWriteView('stalebutton', `<button id={{bid}} onclick="del('{{nm}}')">x</button>`);
      assert.equal(await engine.render('stalebutton', { bid: 'b1', nm: 'plain' }), `<button id=b1 onclick="del('plain')">x</button>`);
      assert.equal(
        await engine.render('stalebutton', { bid: 'b1', nm: hostile }),
        `<button id=b1 onclick="del('\\&#039;);alert(1);\\/\\/')">x</button>`
      );
      await ctxWriteView('stalediv', `<div class={{c}} onclick="del('{{nm}}')">x</div>`);
      assert.equal(
        await engine.render('stalediv', { c: 'row', nm: hostile }),
        `<div class=row onclick="del('\\&#039;);alert(1);\\/\\/')">x</div>`
      );
      await ctxWriteView('staleanchor', '<a href={{u}} title="{{ttl}}">x</a>');
      assert.equal(await engine.render('staleanchor', { u: 'https://e.com/x', ttl: 'data:hello world' }), '<a href=https://e.com/x title="data:hello world">x</a>');
    });

    it('lexer state advances past directive-first unquoted values', async () => {
      const engine = ctxMakeEngine();
      const hostile = `');alert(1);//`;
      const escapedHandler = `del('\\&#039;);alert(1);\\/\\/')`;
      await ctxWriteView('stalet', `<div id=@t('hello') onclick="del('{{nm}}')">x</div>`);
      assert.equal(await engine.render('stalet', { nm: hostile }), `<div id=hello onclick="${escapedHandler}">x</div>`);
      await ctxWriteView('stalejson', `<div id=@json(v) onclick="del('{{nm}}')">x</div>`);
      assert.equal(await engine.render('stalejson', { v: 'x', nm: hostile }), `<div id="x" onclick="${escapedHandler}">x</div>`);
      await ctxWriteView('staleruby', `<div id=@ruby('x') onclick="del('{{nm}}')">x</div>`);
      assert.equal(await engine.render('staleruby', { nm: hostile }), `<div id=x onclick="${escapedHandler}">x</div>`);
      await ctxWriteView('staletitle', `<div id=@t('hello') title="{{ttl}}">x</div>`);
      assert.equal(await engine.render('staletitle', { ttl: 'a b' }), '<div id=hello title="a b">x</div>');
      await ctxWriteView('staleif', `<div id=@if(c){{bid}}@endif onclick="del('{{nm}}')">x</div>`);
      assert.equal(await engine.render('staleif', { c: true, bid: 'b 1', nm: hostile }), `<div id=b&#32;1 onclick="${escapedHandler}">x</div>`);
    });

    it('attribute sequence matrix keeps each interpolation in its own context', async () => {
      const engine = ctxMakeEngine();
      const hostile = `');alert(1);//`;
      const escapedHandler = `del('\\&#039;);alert(1);\\/\\/')`;
      await ctxWriteView('seqquotedfirst', `<button title="t" onclick="del('{{nm}}')">x</button>`);
      assert.ok((await engine.render('seqquotedfirst', { nm: hostile })).includes(escapedHandler));
      await ctxWriteView('seqstaticprefix', `<div data-x=a{{bid}} onclick="del('{{nm}}')">x</div>`);
      assert.ok((await engine.render('seqstaticprefix', { bid: 'z', nm: hostile })).includes(escapedHandler));
      await ctxWriteView('sequpper', `<DIV ID = {{bid}} ONCLICK="del('{{nm}}')">x</DIV>`);
      assert.ok((await engine.render('sequpper', { bid: 'b', nm: hostile })).includes(escapedHandler));
      await ctxWriteView('seqquotedthenunquoted', '<div title="a {{x}}" id={{y}}>z</div>');
      assert.equal(await engine.render('seqquotedthenunquoted', { x: 'a"b', y: 'a b' }), '<div title="a a&quot;b" id=a&#32;b>z</div>');
      await ctxWriteView('sequnquotedthenquoted', '<div id={{y}} title="{{x}}">z</div>');
      assert.equal(await engine.render('sequnquotedthenquoted', { y: 'ok', x: '" onmouseover="alert(1)' }), '<div id=ok title="&quot; onmouseover=&quot;alert(1)">z</div>');
    });

    it('context survives directives inside href and script values', async () => {
      const engine = ctxMakeEngine();
      await ctxWriteView('ifhref', '<a href="@if(c){{u}}@endif">x</a>');
      assert.equal(await engine.render('ifhref', { c: true, u: 'javascript:alert(1)' }), '<a href="javascript:alert(1)">x</a>');
      assert.equal(await engine.render('ifhref', { c: false, u: '/x' }), '<a href="">x</a>');
      await ctxWriteView('ifscript', '<script>@if(c)var s = "{{v}}";@endif</script>');
      const scriptHtml = await engine.render('ifscript', { c: true, v: '`${alert(1)}`' });
      assert.ok(scriptHtml.includes('\\${alert(1)}\\`'), scriptHtml);
      await ctxWriteView('commentctx', '<!-- {{v}} -->');
      assert.equal(await engine.render('commentctx', { v: '--> <b>x</b>' }), '<!-- --&gt; &lt;b&gt;x&lt;/b&gt; -->');
    });

    it('explicit safeUrl works wherever written and stays opt-in elsewhere', async () => {
      const engine = ctxMakeEngine();
      await ctxWriteView('urlternary', '<a href="{{ c ? u : safeUrl(u) }}">x</a>');
      assert.equal(await engine.render('urlternary', { c: true, u: 'javascript:alert(1)' }), '<a href="javascript:alert(1)">x</a>');
      assert.equal(await engine.render('urlternary', { c: false, u: 'javascript:alert(1)' }), '<a href="#">x</a>');
      assert.equal(await engine.render('urlternary', { c: true, u: '/x' }), '<a href="/x">x</a>');
      await ctxWriteView('urlliteralmention', `<a href="{{ 'safeUrl(' + u }}">x</a>`);
      assert.equal(await engine.render('urlliteralmention', { u: 'javascript:alert(1)' }), '<a href="safeUrl(javascript:alert(1)">x</a>');
      assert.equal(await engine.render('urlliteralmention', { u: '/x' }), '<a href="safeUrl(/x">x</a>');
    });

    it('encodes script interpolation so template literal breakouts stay inert', async () => {
      const engine = ctxMakeEngine();
      await ctxWriteView('scriptauto', '<script>const s = `{{ v }}`; const n = {{ count }};</script>');
      const hostile = await engine.render('scriptauto', { v: '`${alert(1)}`', count: 3 });
      assert.ok(hostile.includes('\\${alert(1)}\\`'), hostile);
      assert.ok(!hostile.includes('`${alert'), hostile);
      assert.ok(hostile.includes('const n = 3;'), hostile);
      await ctxWriteView('scriptexplicit', `<script>var s = "{{ escapeJs(v) }}";</script>`);
      assert.equal(await engine.render('scriptexplicit', { v: 'x' }), '<script>var s = "x";</script>');
    });

    it('keeps interpolation tokens literal inside @js blocks', async () => {
      const engine = ctxMakeEngine();
      await ctxWriteView('jsblock', `@js const s = "{{name}}"; const r = "{!! name !!}"; __out += s + "|" + r; @endjs`);
      assert.equal(await engine.render('jsblock', { name: 'x' }), '{{ name }}|{!! name !!}');
    });

    it('loop index survives continue and $last works for generators', async () => {
      const engine = ctxMakeEngine();
      await ctxWriteView('loopcont', `@foreach(const item of items)@js if (item.skip) { continue; } @endjs{{ $index }}:{{ item.name }};@endforeach`);
      const html = await engine.render('loopcont', { items: [{ name: 'a' }, { name: 'b', skip: true }, { name: 'c' }] });
      assert.equal(html, '0:a;2:c;');
      function* gen() { yield 1; yield 2; }
      await ctxWriteView('loopgen', '@foreach(const n of gen){{ $index }}:{{ $last }};@endforeach');
      assert.equal(await engine.render('loopgen', { gen: gen() }), '0:false;1:true;');
    });

    it('ignores extends, yield and include inside scripts and expressions', async () => {
      const engine = ctxMakeEngine();
      await ctxWriteView('fakeshapes', `<code>@extends('layout')</code><script>const s = "@yield('x')"; const t = "@include('part')";</script>{{ "@yield('y')" }}`);
      const html = await engine.render('fakeshapes', {});
      assert.ok(html.includes(`@extends('layout')`), html);
      assert.ok(html.includes(`"@yield('x')"`), html);
      assert.ok(html.includes(`"@include('part')"`), html);
      assert.ok(html.includes(`@yield(&#039;y&#039;)`), html);
    });

    it('real extends, yield and include still compose', async () => {
      const engine = ctxMakeEngine();
      await ctxWriteView('layout', `<main>@yield('content')</main>`);
      await ctxWriteView('part', '<em>partial</em>');
      await ctxWriteView('child', `@extends('layout')@section('content')<p>@include('part')</p>@endsection`);
      assert.equal(await engine.render('child', {}), '<main><p><em>partial</em></p></main>');
    });

    it('csrf injection survives quoted greater-than signs and dynamic methods', async () => {
      const compiler = new ViewCompiler(ctxViewsDir, { env: 'production', coreErrorsPath: ctxCoreErrorsDir, outputDir: ctxDcDir });
      await ctxWriteView('formquoted', '<form method="post" data-note="a>b"><button>x</button></form>');
      const quotedBody = (await compiler[SYM_COMPILE_VIEW_TO_CODE]('formquoted')).body;
      assert.ok(quotedBody.includes('data-note="a>b">` + csrfField'), quotedBody);
      await ctxWriteView('formdyn', '<form method="{{ m }}"><button>x</button></form>');
      const dynBody = (await compiler[SYM_COMPILE_VIEW_TO_CODE]('formdyn')).body;
      assert.ok(dynBody.includes('">` + csrfField'), dynBody);
      await ctxWriteView('formget', '<form method="get"><button>x</button></form>');
      const getBody = (await compiler[SYM_COMPILE_VIEW_TO_CODE]('formget')).body;
      assert.ok(!getBody.includes('+ csrfField'), getBody);
    });
  });
});