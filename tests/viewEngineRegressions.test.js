import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import ViewEngine from '../core/views/ViewEngine.js';
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import RequestContext from '../core/http/RequestContext.js';
import Config from '../core/support/Config.js';
import RouteCompiler from '../core/http/RouteCompiler.js';
import Router from '../core/http/Router.js';
import App from '../core/App.js';
import { extractFreeIdentifiers } from '../core/support/Scanner.js';
import MemorySessionDriver from '../core/session/MemorySessionDriver.js';
import SessionStore from '../core/session/SessionStore.js';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { appBridge, clearActiveApp, getActiveApp, getDebugMeta, reqBridge, resBridge, routeBridge, setActiveApp, viewCompilerBridge } from './_internals.js';

describe('viewengine regression tests', () => {
  let tmpDir;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-reg-'));
    Config.register('app', { key: 'testsecretkeythatis32byteslong!!', env: 'local' });
  });

  describe('view engine csrf injection with dynamic attributes', () => {
    it('injects csrf input into form with dynamic action expression', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'dyn_action.d'),
        '<form action="{{ targetUrl }}" method="POST"><input type="text" name="name"></form>',
        'utf8'
      );

      const req = new Request({
        url: '/test',
        method: 'GET',
        headers: {},
      }, { sessionCookieName: 'sid' });
      req.csrfToken = () => 'token123';

      const html = await RequestContext.run(req, () => engine.render('dyn_action', { targetUrl: '/submit' }));
      assert.match(html, /<input type="hidden" name="_csrf" value="token123">/);
      assert.match(html, /action="\/submit"/);
    });

    it('injects csrf input into form with method before dynamic action', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'dyn_method_first.d'),
        '<form method="POST" action="{{ targetUrl }}"><button type="submit">send</button></form>',
        'utf8'
      );

      const req = new Request({
        url: '/test',
        method: 'GET',
        headers: {},
      }, { sessionCookieName: 'sid' });
      req.csrfToken = () => 'token123';

      const html = await RequestContext.run(req, () => engine.render('dyn_method_first', { targetUrl: '/save' }));
      assert.match(html, /<input type="hidden" name="_csrf" value="token123">/);
    });

    it('injects csrf input into d-form with dynamic id and class attributes', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'dyn_dform.d'),
        '<d-form id="{{ formId }}" class="{{ formClass }}" method="POST" action="/save"></d-form>',
        'utf8'
      );

      const req = new Request({
        url: '/test',
        method: 'GET',
        headers: {},
      }, { sessionCookieName: 'sid' });
      req.csrfToken = () => 'token123';

      const html = await RequestContext.run(req, () => engine.render('dyn_dform', { formId: 'f1', formClass: 'ajax-form' }));
      assert.match(html, /<input type="hidden" name="_csrf" value="token123">/);
    });

    it('injects csrf input into form with data-method attribute and post method', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'data_method_form.d'),
        '<form data-method="get" method="POST" action="/save"><button type="submit">save</button></form>',
        'utf8'
      );

      const req = new Request({ url: '/test', method: 'GET', headers: {} }, { sessionCookieName: 'sid' });
      req.csrfToken = () => 'token123';

      const html = await RequestContext.run(req, () => engine.render('data_method_form'));
      assert.match(html, /<input type="hidden" name="_csrf" value="token123">/);
    });

    it('skips csrf input when method is get despite data-method post', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'get_with_data_post.d'),
        '<form data-method="post" method="get" action="/search"><button type="submit">search</button></form>',
        'utf8'
      );

      const req = new Request({ url: '/test', method: 'GET', headers: {} }, { sessionCookieName: 'sid' });
      req.csrfToken = () => 'token123';

      const html = await RequestContext.run(req, () => engine.render('get_with_data_post'));
      assert.doesNotMatch(html, /<input type="hidden" name="_csrf"/);
    });

    it('injects csrf input when whitespace surrounds method equals sign', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'whitespace_method.d'),
        '<form action="/save" method = "POST"><button type="submit">save</button></form>',
        'utf8'
      );

      const req = new Request({ url: '/test', method: 'GET', headers: {} }, { sessionCookieName: 'sid' });
      req.csrfToken = () => 'token123';

      const html = await RequestContext.run(req, () => engine.render('whitespace_method'));
      assert.match(html, /<input type="hidden" name="_csrf" value="token123">/);
    });

    it('injects csrf input into form when method contains trailing whitespace', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'trailing_ws_form.d'),
        '<form method="post " action="/submit"><button type="submit">go</button></form>',
        'utf8'
      );

      const req = new Request({ url: '/test', method: 'GET', headers: {} }, { sessionCookieName: 'sid' });
      req.csrfToken = () => 'token123';

      const html = await RequestContext.run(req, () => engine.render('trailing_ws_form'));
      assert.match(html, /<input type="hidden" name="_csrf" value="token123">/);
    });
  });

  describe('view engine identifier extraction in template literals', () => {
    it('extracts variables following an object literal inside template interpolation', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'tpl_object.d'),
        '{{ `hello ${ { active: true } ? targetName : fallbackName }` }}',
        'utf8'
      );

      const html = await engine.render('tpl_object', { targetName: 'satou', fallbackName: 'tarou' });
      assert.equal(html.trim(), 'hello satou');
    });

    it('extracts variables following arrow function block inside template interpolation', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'tpl_arrow.d'),
        '{{ `sum: ${list.reduce((acc, x) => { return acc + x; }, 0)} label: ${label}` }}',
        'utf8'
      );

      const html = await engine.render('tpl_arrow', { list: [1, 2, 3], label: 'total' });
      assert.equal(html.trim(), 'sum: 6 label: total');
    });

    it('correctly identifies LHS destructuring declarations', () => {
      const code1 = 'const { a, b } = item;';
      const vars1 = extractFreeIdentifiers(code1);
      assert.deepEqual(vars1, ['item']);

      const code2 = 'let [ first, second ] = items;';
      const vars2 = extractFreeIdentifiers(code2);
      assert.deepEqual(vars2, ['items']);

      const code3 = 'const { user: { name } } = payload;';
      const vars3 = extractFreeIdentifiers(code3);
      assert.deepEqual(vars3, ['payload']);

      const code4 = 'const { a = fallback } = item;';
      const vars4 = extractFreeIdentifiers(code4);
      assert.deepEqual(vars4.sort(), ['fallback', 'item'].sort());

      const code5 = 'const obj = { a, b };';
      const vars5 = extractFreeIdentifiers(code5);
      assert.deepEqual(vars5.sort(), ['a', 'b'].sort());
    });

    it('extracts unicode identifiers correctly', () => {
      const vars = extractFreeIdentifiers('résumé + ユーザー');
      assert.deepEqual([...vars].sort(), ['résumé', 'ユーザー'].sort());
    });

    it('extracts identifiers prefixed with spread operator and skips regex literals', () => {
      const vars1 = extractFreeIdentifiers('[...items]');
      assert.deepEqual(vars1, ['items']);

      const vars2 = extractFreeIdentifiers('{ ...props, other: value }');
      assert.deepEqual(vars2.sort(), ['props', 'value'].sort());

      const vars3 = extractFreeIdentifiers('const pattern = /ignoredIdent\\/i/; return shown;');
      assert.deepEqual(vars3, ['shown']);
    });

    it('keeps format() helpers synchronous instead of matching substring t(', async () => {
      await fs.writeFile(path.join(tmpDir, 'sync_format.d'), '<p>{{ format("hello") }}</p>', 'utf8');
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      const { hasAsync, profile } = await viewCompilerBridge.compileViewToCode(engine.compiler, 'sync_format');
      assert.equal(hasAsync, false);
      assert.equal(profile.isAsync, false);
      assert.equal(profile.needsLocale, false);
    });
  });

  describe('cookie boundary validation in Request._getCookie', () => {
    it('does not match cookie name inside value of another cookie', () => {
      const req = new Request({
        url: '/',
        method: 'GET',
        headers: {
          cookie: 'track=data sid=malicious_cookie_value; sid=legitimate_session_id',
        },
      });

      assert.equal(reqBridge.getCookie(req, 'sid'), 'legitimate_session_id');
    });

    it('matches cookie when preceded by tabs or whitespace after semicolon', () => {
      const req = new Request({
        url: '/',
        method: 'GET',
        headers: {
          cookie: 'first=1;   \t  sid=session_value; last=2',
        },
      });

      assert.equal(reqBridge.getCookie(req, 'sid'), 'session_value');
    });

    it('returns undefined when cookie is not present', () => {
      const req = new Request({
        url: '/',
        method: 'GET',
        headers: {
          cookie: 'foo=bar; baz=qux',
        },
      });

      assert.equal(reqBridge.getCookie(req, 'sid'), undefined);
    });
  });

  describe('view engine view model support and prototype security', () => {
    it('accepts class instances and view models as view data', async () => {
      class ProfileViewModel {
        constructor() {
          this.username = 'tarou';
          this.role = 'admin';
        }
      }

      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'profile.d'),
        '<h1>{{ username }} ({{ role }})</h1>',
        'utf8'
      );

      const html = await engine.render('profile', new ProfileViewModel());
      assert.equal(html.trim(), '<h1>tarou (admin)</h1>');
    });

    it('rejects tampered own constructor property in view data', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'tamper.d'),
        '<h1>{{ title }}</h1>',
        'utf8'
      );

      const maliciousData = {
        title: 'hello',
        constructor: function FakeConstructor() { },
      };

      await assert.rejects(
        async () => {
          await engine.render('tamper', maliciousData);
        },
        /template security violation: 'constructor' has been tampered with/
      );
    });

    it('rejects constructor set to standard Object constructor in view data', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'tamper_object.d'),
        '<h1>{{ title }}</h1>',
        'utf8'
      );

      const maliciousData = {
        title: 'hello',
        constructor: Object
      };

      await assert.rejects(
        async () => {
          await engine.render('tamper_object', maliciousData);
        },
        /template security violation: 'constructor' has been tampered with/
      );
    });

    it('rejects dangerous keys in renderSync', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'syncview.d'),
        '<h1>{{ title }}</h1>',
        'utf8'
      );
      await engine.render('syncview', { title: 'preload' });

      assert.throws(
        () => {
          engine.renderSync('syncview', JSON.parse('{"title":"hello","__proto__":{}}'));
        },
        /template security violation '__proto__' is not allowed in view data/
      );

      assert.throws(
        () => {
          engine.renderSync('syncview', { title: 'hello', prototype: {} });
        },
        /template security violation 'prototype' is not allowed in view data/
      );

      assert.throws(
        () => {
          engine.renderSync('syncview', { title: 'hello', constructor: function Fake() { } });
        },
        /template security violation: 'constructor' has been tampered with/
      );
    });

    it('renderSync throws DiagnosticError if sync render produces a Promise', () => {
      const engine = new ViewEngine(null, { viewsPath: process.cwd() });
      engine.compiledCache.set('async_view', {
        fn: () => Promise.resolve('async content'),
        mtime: Date.now(),
        deps: [],
        body: '',
        lineMap: {},
        isAsync: false
      });

      assert.throws(
        () => engine.renderSync('async_view', {}),
        (err) => err instanceof DiagnosticError && err.message.includes('sync render produced a promise')
      );
    });

    it('rejects tampered compiled view file when hmac does not match manifest', async () => {
      const dcDir = path.join(tmpDir, 'tamper-dc');
      await fs.mkdir(dcDir, { recursive: true });
      const dcCode = 'return "original content";';
      await fs.writeFile(path.join(dcDir, 'tampered_view.dc'), dcCode, 'utf8');

      const crypto = await import('crypto');
      const appKey = Config.get('app.key');
      const hmac = crypto.createHmac('sha256', appKey).update(dcCode).digest('hex');
      await fs.writeFile(path.join(dcDir, 'manifest.json'), JSON.stringify({ 'tampered_view.dc': hmac }));

      await fs.writeFile(path.join(dcDir, 'tampered_view.dc'), 'return "injected malicious code";', 'utf8');

      const prodEngine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production', dcPath: dcDir });
      await assert.rejects(
        () => prodEngine.render('tampered_view'),
        (err) => {
          assert.ok(err instanceof DiagnosticError);
          assert.ok(err.message.includes('integrity verification failed for tampered_view'));
          return true;
        }
      );
    });
  });

  describe('route compiler session flush persistence', () => {
    it('always flushes dirty session in async handler even without static session signals', async () => {
      const driver = new MemorySessionDriver();
      const sessionStore = new SessionStore({ driver });

      Config.register('app', { env: 'production', key: 'testsecretkeythatis32byteslong!!' });
      const app = new App({
        basePath: tmpDir,
        viewsPath: tmpDir,
        sessionCookieName: 'sid',
        enableWatcher: false,
        enableQueue: false,
      });
      appBridge.setSessionStore(app, sessionStore);
      appBridge.setViews(app, new ViewEngine(null, { viewsPath: tmpDir }));
      appBridge.setErrorHandler(app, { handle: (err) => { throw err; } });
      try {

      const compiler = new RouteCompiler({
        dcPath: path.join(tmpDir, 'views'),
        rcPath: path.join(tmpDir, 'routes'),
        appKey: Config.get('app.key'),
      });

      const routeRouter = new Router();
      const route = routeRouter.post('/indirect-save', async (req, res) => {
        const helperMutateSession = async (r) => {
          await r.session.put('custom_key', 'custom_val');
        };
        await helperMutateSession(req);
        res.send('ok');
      }).route;
      route.pathPattern = '^/indirect-save$';
      routeBridge.setProfileOverride(route, {
        needsSession: false,
        needsPreviousUrl: false,
        needsFlash: false,
        needsBody: false,
        hasCsrf: false,
        hasShield: false,
        isHandlerAsync: true,
      });

      const compiledMap = await compiler.compile([route]);
      const compiledFn = compiledMap.get('POST:^/indirect-save$');
      assert.ok(compiledFn);

      const sid = 'test_sid_123';
      await sessionStore.set(sid, {});
      const rawReq = {
        url: '/indirect-save',
        method: 'POST',
        headers: {
          cookie: `sid=${sid}`,
        },
        on: (event, cb) => {
          if (event === 'end') cb();
          return rawReq;
        },
      };

      const req = new Request(rawReq, app);
      req.body = {};

      let sentBody = '';
      const res = new Response({ writeHead: () => {}, end: (b) => { sentBody = b; } }, app, req);

      await compiledFn(req, res, app, [route.handler], null);
      assert.equal(sentBody, 'ok');

      const savedData = await sessionStore.find(sid);
      assert.equal(savedData?.custom_key, 'custom_val');
      } finally {
        await app.close();
      }
    });
  });

  describe('view engine and compiler performance pass regressions', () => {
    it('emits csrf meta tag in head when view has no form tags', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'spa_head.d'),
        '<html><head><title>App</title></head><body><h1>SPA</h1></body></html>',
        'utf8'
      );
      const fakeReq = new Request({ url: '/', method: 'GET', headers: {} });
      fakeReq.csrfToken = () => 'token_abc_123';
      reqBridge.setRouteFlags(fakeReq, true, false);
      const html = await RequestContext.run(fakeReq, () => engine.render('spa_head'));
      assert.match(html, /<meta name="csrf-token" content="token_abc_123">/);
    });

    it('omits csrf meta tag and field when csrf is disabled on request', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'disabled_csrf.d'),
        '<html><head><title>App</title></head><body><form method="post"></form></body></html>',
        'utf8'
      );
      const fakeReq = new Request({ url: '/', method: 'GET', headers: {} });
      fakeReq.csrfToken = () => 'token_abc_123';
      reqBridge.setRouteFlags(fakeReq, false, false);
      const html = await RequestContext.run(fakeReq, () => engine.render('disabled_csrf'));
      assert.doesNotMatch(html, /csrf-token/);
      assert.doesNotMatch(html, /name="_csrf"/);
    });

    it('omits csrf when view data specifies csrf false', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'data_csrf_off.d'),
        '<html><head><title>App</title></head><body><h1>Disabled</h1></body></html>',
        'utf8'
      );
      const fakeReq = new Request({ url: '/', method: 'GET', headers: {} });
      fakeReq.csrfToken = () => 'token_abc_123';
      const html = await RequestContext.run(fakeReq, () => engine.render('data_csrf_off', { csrf: false }));
      assert.doesNotMatch(html, /csrf-token/);
    });

    it('concatenates adjacent unescaped expressions as strings without numeric addition', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'adjacent_unescaped.d'),
        '{!! a !!}{!! b !!}',
        'utf8'
      );
      const numHtml = await engine.render('adjacent_unescaped', { a: 1, b: 2 });
      assert.equal(numHtml, '12');

      const boolHtml = await engine.render('adjacent_unescaped', { a: true, b: true });
      assert.equal(boolHtml, 'truetrue');

      const zeroHtml = await engine.render('adjacent_unescaped', { a: 0, b: 5 });
      assert.equal(zeroHtml, '05');
    });

    it('avoids double execution and exception throwing on async views in _flushPending', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'async_single_run.d'),
        '<span>{{ track() }}</span><span>{{ await Promise.resolve("done") }}</span>',
        'utf8'
      );
      await engine.render('async_single_run', { track: () => {} });

      let callCount = 0;
      let sentBody = '';
      const app = new App({ basePath: tmpDir, viewsPath: tmpDir, env: 'production', enableWatcher: false, enableQueue: false });
      appBridge.setViews(app, engine);
      try {
        const mockRawRes = {
          cork: (fn) => fn(),
          writeStatus: () => {},
          writeHeader: () => {},
          end: (b) => { sentBody = b; },
          send: (status, headers, body) => { sentBody = body; }
        };

        const res = new Response(mockRawRes, app, null);
        res.render('async_single_run', {
          track: () => {
            callCount++;
            return 'ok';
          }
        });

        await resBridge.flushPending(res);
        assert.equal(callCount, 1);
        assert.match(sentBody, /<span>ok<\/span><span>done<\/span>/);
      } finally {
        await app.close();
      }
    });

    it('tracks rendered views in debug mode during renderSync for local environment', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'local' });
      await fs.writeFile(
        path.join(tmpDir, 'sync_debug.d'),
        '<h1>sync</h1>',
        'utf8'
      );
      await engine.render('sync_debug', {});

      const mockReq = new Request({ url: '/', method: 'GET', headers: {} });
      reqBridge.ensureCold(mockReq).debug = { renderedViews: new Set() };

      const html = engine.renderSync('sync_debug', {}, mockReq);
      assert.equal(html, '<h1>sync</h1>');
      assert.equal(reqBridge.getCold(mockReq).debug.renderedViews.has('sync_debug'), true);
    });

    it('hot reloads edited templates, layouts, and partials in local mode during _flushPending', async () => {
      await fs.mkdir(path.join(tmpDir, 'layouts'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'partials'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, 'layouts', 'dev.d'), '<html><head><title>L1</title></head><body>@yield("content")</body></html>', 'utf8');
      await fs.writeFile(path.join(tmpDir, 'partials', 'part.d'), '<span>P1</span>', 'utf8');
      await fs.writeFile(path.join(tmpDir, 'hot_page.d'), '@extends("layouts.dev")\n@section("content")<h1>V1</h1>@include("partials.part")@endsection', 'utf8');

      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'local' });
      const app = new App({ basePath: tmpDir, viewsPath: tmpDir, env: 'local', enableWatcher: false, enableQueue: false });
      appBridge.setViews(app, engine);
      try {
        const dispatch = async () => {
          let sentBody = '';
          const mockRawRes = {
            writeHead: () => {},
            end: (b) => { sentBody = b; }
          };
          const res = new Response(mockRawRes, app, new Request({ url: '/', method: 'GET', headers: {} }, app));
          res.render('hot_page', {});
          const pending = resBridge.flushPending(res);
          if (pending instanceof Promise) await pending;
          return sentBody;
        };

        const first = await dispatch();
        assert.match(first, /L1/);
        assert.match(first, /V1/);
        assert.match(first, /P1/);

        const futureTime = new Date(Date.now() + 2000);
        await fs.writeFile(path.join(tmpDir, 'hot_page.d'), '@extends("layouts.dev")\n@section("content")<h1>V2</h1>@include("partials.part")@endsection', 'utf8');
        await fs.utimes(path.join(tmpDir, 'hot_page.d'), futureTime, futureTime);
        await fs.writeFile(path.join(tmpDir, 'layouts', 'dev.d'), '<html><head><title>L2</title></head><body>@yield("content")</body></html>', 'utf8');
        await fs.utimes(path.join(tmpDir, 'layouts', 'dev.d'), futureTime, futureTime);
        await fs.writeFile(path.join(tmpDir, 'partials', 'part.d'), '<span>P2</span>', 'utf8');
        await fs.utimes(path.join(tmpDir, 'partials', 'part.d'), futureTime, futureTime);

        engine.compiledCache.get('hot_page').freshCheckedAt = 0;
        const second = await dispatch();
        assert.match(second, /L2/);
        assert.match(second, /V2/);
        assert.match(second, /P2/);
      } finally {
        await app.close();
      }
    });

    it('handles logical operators, ternaries, and assignments inside unescaped expressions', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'raw_precedence.d'),
        '{!! bio || "<p>none</p>" !!}|{!! ok && "<b>yes</b>" !!}|{!! show ? null : "fb" !!}|{!! show ? undefined : "fb" !!}|@js let x; @endjs{!! x = null !!}[{{ x === null }}]',
        'utf8'
      );

      const html = await engine.render('raw_precedence', { bio: '', ok: true, show: true });
      assert.equal(html, '<p>none</p>|<b>yes</b>|||[true]');
    });

    it('prevents Request prototype leakage while preserving own middleware properties in views', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'req_proto_guard.d'),
        'h:{{ typeof header }};p:{{ typeof page }};q:{{ typeof query }};c:{{ typeof constructor }};m:{{ role }}',
        'utf8'
      );

      const req = new Request({ url: '/?page=2&a=1', method: 'GET', headers: { host: 'localhost' } });
      req.role = 'editor';

      const asyncHtml = await RequestContext.run(req, () => engine.render('req_proto_guard'));
      assert.equal(asyncHtml, 'h:undefined;p:undefined;q:undefined;c:undefined;m:editor');

      const syncHtml = engine.renderSync('req_proto_guard', {}, req);
      assert.equal(syncHtml, 'h:undefined;p:undefined;q:undefined;c:undefined;m:editor');
    });

    it('isolates data.csrf, ignores underscore prefixed data keys, and blocks dangerous keys', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'csrf_form_safe.d'),
        '<form method="post"></form>',
        'utf8'
      );

      const req = new Request({ url: '/form', method: 'GET', headers: {} });
      req.csrfToken = () => 'tok_123';
      reqBridge.setRouteFlags(req, true, false);

      const disabledHtml = await RequestContext.run(req, () => engine.render('csrf_form_safe', { csrf: false }));
      assert.doesNotMatch(disabledHtml, /name="_csrf"/);
      assert.equal(reqBridge.isCsrfEnabled(req), true);

      const nextHtml = await RequestContext.run(req, () => engine.render('csrf_form_safe', { _csrf: false }));
      assert.match(nextHtml, /<input type="hidden" name="_csrf" value="tok_123">/);

      for (const badKey of ['global', 'globalThis', 'process', 'require']) {
        await assert.rejects(
          () => engine.render('csrf_form_safe', { [badKey]: {} }),
          /template security violation/
        );
      }
    });

    it('restores RequestContext during _flushPending renderSync when invoked after async settlement', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      let seenReq = null;
      engine.compiledCache.set('sync_ctx_check', {
        fn: () => {
          seenReq = RequestContext.get();
          return seenReq ? `ok:${seenReq.routeName}` : 'missing';
        },
        isAsync: false,
        usedVars: new Set()
      });

      Config.register('app', { env: 'production', key: 'testsecretkeythatis32byteslong!!' });
      let sentBody = '';
      const mockRawRes = { writeHead: () => {}, end: (b) => { sentBody = b; } };
      const req = new Request({ url: '/sync', method: 'GET', headers: {} });
      req.routeName = 'home';
      const app = new App({ basePath: tmpDir, viewsPath: tmpDir, env: 'production', enableWatcher: false, enableQueue: false });
      appBridge.setViews(app, engine);
      try {
        const res = new Response(mockRawRes, app, req);

        res.render('sync_ctx_check', {});
        resBridge.flushPending(res);

        assert.equal(sentBody, 'ok:home');
        assert.equal(RequestContext.get(), undefined);
      } finally {
        await app.close();
      }
    });

    it('normalizes slash view names against compiled manifest in production', async () => {
      const dcDir = path.join(tmpDir, 'slash-dc');
      await fs.mkdir(path.join(tmpDir, 'admin'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, 'admin', 'panel.d'), '<div>panel</div>', 'utf8');

      const { default: ViewCompiler } = await import('../core/views/ViewCompiler.js');
      const compiler = new ViewCompiler(tmpDir, { outputDir: dcDir, env: 'production' });
      await compiler.compileAll();

      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production', dcPath: dcDir });
      await engine.preload();

      const html = await engine.render('admin/panel', {});
      assert.equal(html.trim(), '<div>panel</div>');
    });

    it('keeps compiled views with await in html prose sync across preload and renderSync', async () => {
      const dcDir = path.join(tmpDir, 'prose-await-dc');
      await fs.writeFile(path.join(tmpDir, 'prose_await.d'), '<p>We await your reply soon.</p>', 'utf8');

      const { default: ViewCompiler } = await import('../core/views/ViewCompiler.js');
      const compiler = new ViewCompiler(tmpDir, { outputDir: dcDir, env: 'production' });
      await compiler.compileAll();

      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production', dcPath: dcDir });
      await engine.preload();

      assert.equal(engine.compiledCache.get('prose_await')?.isAsync, false);
      assert.equal(engine.renderSync('prose_await', {}), '<p>We await your reply soon.</p>');
    });

    it('supports top level class, generator declarations, and runtime globals in @js blocks', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'js_decls.d'),
        `@js
class ItemBox { constructor(v) { this.v = v; } }
function* seq() { yield 7; }
const kind = typeof globalThis;
const box = new ItemBox(seq().next().value);
@endjs
<span>{{ box.v }}:{{ kind }}</span>`,
        'utf8'
      );

      const html = await engine.render('js_decls', {});
      assert.equal(html.trim(), '<span>7:object</span>');
    });

    it('preserves caller render data immutability across withData and withErrors', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      engine.compiledCache.set('immut_view', {
        fn: (d) => `${d.title}:${d.extra}:${d.errors?.name || ''}`,
        isAsync: false,
        usedVars: new Set(['title', 'extra', 'errors']),
        injectableVars: ['title', 'extra', 'errors']
      });

      const shared = { title: 'base' };
      Config.register('app', { env: 'production', key: 'testsecretkeythatis32byteslong!!' });
      let sentBody = '';
      const mockRawRes = { writeHead: () => {}, end: (b) => { sentBody = b; } };
      const req = new Request({ url: '/immut', method: 'GET', headers: {} });
      const app = new App({ basePath: tmpDir, viewsPath: tmpDir, env: 'production', enableWatcher: false, enableQueue: false });
      appBridge.setViews(app, engine);
      try {
        const res = new Response(mockRawRes, app, req);
        resBridge.setInDispatch(res, true);

        res.render('immut_view', shared).withData({ extra: 'more' }).withErrors({ name: 'bad' });
        resBridge.flushPending(res);

        assert.equal(sentBody, 'base:more:bad');
        assert.deepEqual(shared, { title: 'base' });
      } finally {
        await app.close();
      }
    });

    it('auto flushes standalone render calls via setImmediate when outside dispatch', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      engine.compiledCache.set('standalone_view', {
        fn: (d) => `<p>${d.msg}</p>`,
        isAsync: false,
        usedVars: new Set(['msg']),
        injectableVars: ['msg']
      });

      Config.register('app', { env: 'production', key: 'testsecretkeythatis32byteslong!!' });
      let sentBody = '';
      const mockRawRes = { writeHead: () => {}, end: (b) => { sentBody = b; } };
      const req = new Request({ url: '/standalone', method: 'GET', headers: {} });
      const app = new App({ basePath: tmpDir, viewsPath: tmpDir, env: 'production', enableWatcher: false, enableQueue: false });
      try {
        appBridge.setViews(app, engine);
        const res = new Response(mockRawRes, app, req);

        res.render('standalone_view', { msg: 'hello' });
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));

        assert.equal(sentBody, '<p>hello</p>');
      } finally {
        await app.close();
      }
    });

    it('renders caller view data for web api global names like Event, File, Request, Response, and Headers', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'web_api_names.d'),
        '<p>{{ Event }}|{{ File }}|{{ Request }}|{{ Response }}|{{ Headers }}</p>',
        'utf8'
      );

      const html = await engine.render('web_api_names', {
        Event: 'Launch',
        File: 'notes.txt',
        Request: 'reqLabel',
        Response: 'okLabel',
        Headers: 'hdrLabel'
      });

      assert.equal(html, '<p>Launch|notes.txt|reqLabel|okLabel|hdrLabel</p>');
    });

    it('provides DB facade globally in compiled views without passing it in data', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'db_facade.d'),
        '@js\nconst result = DB.table("users");\n@endjs\n<p>{{ result }}</p>',
        'utf8'
      );

      const prevApp = getActiveApp();
      setActiveApp({
        db: {
          table: (name) => `table:${name}`
        }
      });
      try {
        const html = await engine.render('db_facade', {});
        assert.equal(html.trim(), '<p>table:users</p>');
      } finally {
        if (prevApp) {
          setActiveApp(prevApp);
        } else {
          clearActiveApp();
        }
      }
    });

    it('blocks side effect facades like Mail from view context', async () => {
      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
      await fs.writeFile(
        path.join(tmpDir, 'blocked_facades.d'),
        '@js\nconst isMailBlocked = typeof Mail === "undefined";\nconst isJobBlocked = typeof Job === "undefined";\n@endjs\n<p>{{ isMailBlocked && isJobBlocked }}</p>',
        'utf8'
      );

      const html = await engine.render('blocked_facades', {});
      assert.equal(html.trim(), '<p>true</p>');
    });
  });
});