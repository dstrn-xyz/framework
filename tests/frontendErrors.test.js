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
import { fileURLToPath } from 'node:url';
import ViewEngine from '../core/views/ViewEngine.js';
import RequestPipeline from '../core/http/RequestPipeline.js';
import App from '../core/App.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import { MockElement, querySelectorAllNodes } from './_dom.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const utilsPath = path.join(__dirname, '../core/js/utils.js');
const utilsCode = fs.readFileSync(utilsPath, 'utf8');
const debugbarPath = path.join(__dirname, '../core/js/debugbar.js');
const debugbarCode = fs.readFileSync(debugbarPath, 'utf8');

describe('frontend error handling and stack traces', () => {
  describe('ViewEngine script tag annotation', () => {
    it('annotates inline script tags with data-view and data-source-line in local mode', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-test-fe-'));
      try {
        fs.mkdirSync(path.join(tmpDir, 'pages'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'pages', 'legal.d'), '<h1>Hello</h1>\n<div>\n  <script>\n    const a = 1;\n  </script>\n</div>');
        const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'local' });
        const rendered = await engine.render('pages.legal', {});
        assert.ok(rendered.includes('data-view="pages.legal.d"'), 'should have data-view attribute');
        assert.ok(rendered.includes('data-source-line="3"'), 'should have data-source-line matching script tag line');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('annotates inline scripts in views extending layouts with child view name and exact child line', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-test-layout-views-'));
      fs.mkdirSync(path.join(tmpDir, 'layouts'), { recursive: true });

      const layoutLines = Array.from({ length: 50 }, (_, i) => `<!-- layout line ${i + 1} -->`).join('\n');
      const layoutContent = `${layoutLines}\n<main>\n@yield('content')\n</main>\n<script>\nconst layoutScript = 1;\n</script>`;
      fs.writeFileSync(path.join(tmpDir, 'layouts', 'main.d'), layoutContent);

      const viewLines = Array.from({ length: 220 }, (_, i) => `<p>view line ${i + 1}</p>`).join('\n');
      const viewContent = `@extends('layouts.main')\n@section('content')\n${viewLines}\n<script>\nconst viewScript = 2;\n</script>\n@endsection`;
      fs.writeFileSync(path.join(tmpDir, 'legal.d'), viewContent);

      const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'local' });
      const rendered = await engine.render('legal', {});

      assert.ok(rendered.includes('data-view="legal.d"'), 'should have data-view="legal.d"');
      assert.ok(rendered.includes('data-source-line="223"'), 'should have data-source-line="223" for script in legal.d');
      assert.ok(rendered.includes('data-view="layouts.main.d"'), 'should have data-view="layouts.main.d"');
      assert.ok(rendered.includes('data-source-line="54"'), 'should have data-source-line="54" for script in layouts.main.d');

      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it('skips non executable script tags such as application/json', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-test-fe-'));
      try {
        fs.mkdirSync(path.join(tmpDir, 'pages'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'pages', 'legal.d'), '<script type="application/json" id="d-view-maps">{"1":{"line":1}}</script>\n<script>\nconst a = 1;\n</script>');
        const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'local' });
        const rendered = await engine.render('pages.legal', {});
        assert.ok(!rendered.includes('id="d-view-maps" data-view='), 'json script must not be annotated');
        assert.ok(rendered.includes('data-view="pages.legal.d"'), 'executable script must be annotated');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('does not annotate script tags in production mode', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-test-fe-'));
      try {
        fs.mkdirSync(path.join(tmpDir, 'pages'), { recursive: true });
        fs.writeFileSync(path.join(tmpDir, 'pages', 'legal.d'), '<h1>Hello</h1>\n<div>\n  <script>\n    const a = 1;\n  </script>\n</div>');
        const engine = new ViewEngine(null, { viewsPath: tmpDir, env: 'production' });
        const rendered = await engine.render('pages.legal', {});
        assert.ok(!rendered.includes('data-view='), 'should not have data-view in production');
        assert.ok(!rendered.includes('data-source-line='), 'should not have data-source-line in production');
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('RequestPipeline ViewSourceStage', () => {
    it('serves .d view files in local mode', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-test-views-'));
      fs.mkdirSync(path.join(tmpDir, 'views'), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, 'views', 'legal.d'), '<h1>Legal terms</h1>\n<script>const x = 1;</script>');

      const testApp = new App({
        basePath: tmpDir,
        viewsPath: path.join(tmpDir, 'views'),
        env: 'local',
        enableWatcher: false,
        enableQueue: false
      });
      try {
        const pipeline = new RequestPipeline(testApp, { coreDir: path.join(__dirname, '../core') });

        const req = new Request({ url: '/views/legal.d', method: 'GET', headers: {} }, testApp);
        let sentBody = '';
        let headers = {};
        const rawRes = {
          statusCode: 200,
          setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
          writeHead: (code, hdrs = {}) => {
            rawRes.statusCode = code;
            for (const [k, v] of Object.entries(hdrs)) headers[k.toLowerCase()] = v;
          },
          end: (b = '') => { sentBody = Buffer.isBuffer(b) ? b.toString('utf8') : String(b); }
        };
        const res = new Response(rawRes, testApp, req);

        await pipeline.execute(req, res);
        assert.equal(headers['content-type'], 'text/plain; charset=utf-8');
        assert.ok(sentBody.includes('<h1>Legal terms</h1>'));
      } finally {
        await testApp.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it('rejects path traversal in ViewSourceStage', async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-test-views-'));
      fs.mkdirSync(path.join(tmpDir, 'views'), { recursive: true });

      const testApp = new App({
        basePath: tmpDir,
        viewsPath: path.join(tmpDir, 'views'),
        env: 'local',
        enableWatcher: false,
        enableQueue: false
      });
      try {
        const pipeline = new RequestPipeline(testApp, { coreDir: path.join(__dirname, '../core') });

        const req = new Request({ url: '/views/../../secret.d', method: 'GET', headers: {} }, testApp);
        let rawStatus = 200;
        const rawRes = {
          statusCode: 200,
          setHeader() {},
          writeHead: (code) => { rawStatus = code; },
          end() {}
        };
        const res = new Response(rawRes, testApp, req);

        await pipeline.execute(req, res);
        assert.equal(res.statusCode || rawStatus, 404);
      } finally {
        await testApp.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe('utils.js call-site attribution', () => {
    it('cleans utils.js frames from throwing helpers so error points to caller', () => {
      const mockWin = { __DF_DEBUG__: true, dUtils: {} };
      const fn = new Function('window', 'document', 'navigator', 'localStorage', 'requestAnimationFrame', 'Intl', 'Event', 'HTMLElement', utilsCode);
      fn(mockWin, {}, {}, { getItem: () => null, setItem: () => { }, removeItem: () => { }, clear: () => { } }, () => { }, Intl, class { }, class { });
      const u = mockWin.dUtils;

      try {
        function callerFunction() {
          u.formatDate('invalid-date');
        }
        callerFunction();
        assert.fail('should have thrown');
      } catch (err) {
        assert.equal(err.message.includes('invalid date input'), true);
        assert.ok(!err.stack.includes('at formatDate'), 'stack must not start with formatDate internal frame');
      }
    });

    it('cleans distance errors to point to caller', () => {
      const mockWin = { __DF_DEBUG__: true, dUtils: {} };
      const fn = new Function('window', 'document', 'navigator', 'localStorage', 'requestAnimationFrame', 'Intl', 'Event', 'HTMLElement', utilsCode);
      fn(mockWin, {}, {}, { getItem: () => null, setItem: () => { }, removeItem: () => { }, clear: () => { } }, () => { }, Intl, class { }, class { });
      const u = mockWin.dUtils;

      try {
        function myDistanceCaller() {
          u.distance(123, 456);
        }
        myDistanceCaller();
        assert.fail('should have thrown');
      } catch (err) {
        assert.ok(!err.stack.includes('at distance'), 'stack must not include distance internal frame');
      }
    });

    it('select throws with clean caller stack on invalid selector', () => {
      const mockWin = { __DF_DEBUG__: true, dUtils: {} };
      const mockDoc = {
        querySelector: () => { throw new DOMException("The provided selector is invalid", "SyntaxError"); }
      };
      const fn = new Function('window', 'document', 'navigator', 'localStorage', 'requestAnimationFrame', 'Intl', 'Event', 'HTMLElement', utilsCode);
      fn(mockWin, mockDoc, {}, { getItem: () => null, setItem: () => { }, removeItem: () => { }, clear: () => { } }, () => { }, Intl, class { }, class { });
      const u = mockWin.dUtils;

      try {
        function mySelectCaller() {
          u.select(':::invalid');
        }
        mySelectCaller();
        assert.fail('should have thrown');
      } catch (err) {
        assert.ok(!err.stack.includes('at select '), 'stack must not contain internal select frame');
      }
    });
  });

  describe('debugbar.js stack trace classification and deduplication', () => {
    const upgradeNode = (node) => {
      if (!node || node._dbarUpgraded) return node;
      node._dbarUpgraded = true;
      if (node.nodeType === 1) {
        node.replaceWith = function (...nodes) {
          const parent = this.parentNode;
          if (!parent) return;
          for (const n of nodes) parent.insertBefore(n, this);
          parent.removeChild(this);
        };
        const origInsertBefore = node.insertBefore.bind(node);
        node.insertBefore = function (newChild, refChild) {
          if (newChild && (newChild.tagName === 'FRAGMENT' || newChild.nodeType === 11)) {
            const list = [...newChild.childNodes];
            newChild.childNodes = [];
            newChild.children = [];
            for (const item of list) origInsertBefore(upgradeNode(item), refChild);
            return newChild;
          }
          return origInsertBefore(upgradeNode(newChild), refChild);
        };
        const serializeNode = (n) => {
          if (!n) return '';
          if (n.nodeType === 3) return n.textContent || n._textContent || '';
          if (n.nodeType === 8) return `<!--${n._textContent || ''}-->`;
          const tag = (n.tagName || 'div').toLowerCase();
          const attrs = [];
          if (n.id) attrs.push(`id="${n.id}"`);
          if (n.classList?._classes?.size) attrs.push(`class="${Array.from(n.classList._classes).join(' ')}"`);
          n._attrs?.forEach((v, k) => {
            if (k !== 'id' && k !== 'class') attrs.push(`${k}="${v}"`);
          });
          const open = attrs.length ? `<${tag} ${attrs.join(' ')}>` : `<${tag}>`;
          const inner = n.childNodes?.length ? n.childNodes.map(serializeNode).join('') : (n._innerHTML || n._textContent || '');
          return `${open}${inner}</${tag}>`;
        };
        const origSetInner = Object.getOwnPropertyDescriptor(MockElement.prototype, 'innerHTML').set;
        Object.defineProperty(node, 'innerHTML', {
          get: () => node.childNodes?.length ? node.childNodes.map(serializeNode).join('') : (node._innerHTML || node._textContent || ''),
          set(val) {
            origSetInner.call(this, val);
            this.childNodes.forEach(upgradeNode);
            if (this.tagName === 'TEMPLATE' && this.content) {
              upgradeNode(this.content);
              this.content.replaceChildren(...this.childNodes.map(c => c.cloneNode(true)));
            }
          },
          configurable: true
        });
        node.cloneNode = function (deep = true) {
          const clone = upgradeNode(new MockElement(this.tagName));
          this._attrs.forEach((v, k) => clone.setAttribute(k, v));
          this.classList._classes.forEach(c => clone.classList.add(c));
          for (const [k, v] of this.style._props) clone.style.setProperty(k, v);
          for (const prop of Object.keys(this.style)) {
            if (prop !== '_props') clone.style[prop] = this.style[prop];
          }
          clone._textContent = this._textContent;
          clone._innerHTML = this._innerHTML;
          clone.value = this._value;
          clone.checked = this._checked;
          clone.disabled = this._disabled;
          if (deep && this.childNodes) {
            this.childNodes.forEach(c => clone.appendChild(c.nodeType === 1 ? upgradeNode(c).cloneNode(true) : c.cloneNode(true)));
          }
          return clone;
        };
      }
      if (node.childNodes) node.childNodes.forEach(upgradeNode);
      return node;
    };

    const setupDebugbarMock = (opts = {}) => {
      const storage = new Map();
      if (opts.config) storage.set('d-debugbar-config', JSON.stringify(opts.config));
      const listeners = new Map();
      const head = upgradeNode(new MockElement('HEAD'));
      const body = upgradeNode(new MockElement('BODY'));
      const htmlEl = upgradeNode(new MockElement('HTML'));
      htmlEl.appendChild(head);
      htmlEl.appendChild(body);

      if (opts.bodyHtml) {
        body.innerHTML = opts.bodyHtml;
      }
      if (opts.viewMaps) {
        const vmEl = upgradeNode(new MockElement('SCRIPT'));
        vmEl.setAttribute('id', 'd-view-maps');
        vmEl.textContent = JSON.stringify(opts.viewMaps);
        body.appendChild(vmEl);
      }
      if (opts.payload) {
        const pEl = upgradeNode(new MockElement('SCRIPT'));
        pEl.setAttribute('id', 'd-debugbar-payload');
        pEl.textContent = JSON.stringify(opts.payload);
        body.appendChild(pEl);
      }

      const mockDoc = {
        head,
        body,
        documentElement: htmlEl,
        readyState: 'complete',
        hidden: false,
        createElement: (tag) => upgradeNode(new MockElement(tag)),
        querySelector: (sel) => querySelectorAllNodes(htmlEl, sel)[0] || null,
        querySelectorAll: (sel) => querySelectorAllNodes(htmlEl, sel),
        getElementById: (id) => querySelectorAllNodes(htmlEl, `#${id}`)[0] || null,
        addEventListener: () => { },
        removeEventListener: () => { },
        contains: (t) => htmlEl.contains(t)
      };

      const mockWin = {
        localStorage: { getItem: (k) => storage.get(k) || null, setItem: (k, v) => storage.set(k, v) },
        navigator: { clipboard: { writeText: async () => { } } },
        addEventListener: (type, cb) => {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(cb);
        },
        removeEventListener: (type, cb) => {
          const list = listeners.get(type);
          if (list) {
            const idx = list.indexOf(cb);
            if (idx !== -1) list.splice(idx, 1);
          }
        },
        dispatchEvent: (ev) => {
          const list = listeners.get(ev.type) || [];
          for (const cb of [...list]) cb(ev);
          return true;
        },
        console: { log: () => { }, info: () => { }, warn: () => { }, error: () => { } },
        location: opts.location || { href: 'http://localhost/', pathname: '/' },
        requestAnimationFrame: () => 0,
        cancelAnimationFrame: () => { },
        performance: { now: () => Date.now(), getEntriesByType: () => [] },
        fetch: opts.fetch || (async () => ({ status: 200, headers: new Map([['content-type', 'application/json']]), clone: () => ({ text: async () => '{}' }) }))
      };

      if (Array.isArray(opts.scopes)) {
        mockWin.addEventListener('d-spa:inspect-scopes', (e) => {
          if (e && e.detail) e.detail.scopes = opts.scopes;
        });
      }

      const rafQueue = [];
      const flushRaf = () => {
        const pending = rafQueue.splice(0, rafQueue.length);
        for (const cb of pending) cb();
      };
      const rafFn = (cb) => { rafQueue.push(cb); return rafQueue.length; };
      const prevEventTarget = global.EventTarget;
      const prevRaf = global.requestAnimationFrame;
      const prevCancelRaf = global.cancelAnimationFrame;
      global.EventTarget = class { addEventListener() { } removeEventListener() { } };
      const noop = () => 0;
      global.requestAnimationFrame = rafFn;
      global.cancelAnimationFrame = noop;
      try {
        const fn = new Function('window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', debugbarCode);
        fn(mockWin, mockDoc, rafFn, noop, mockWin.performance, noop, noop, opts.setTimeout || noop, opts.clearTimeout || noop);
      } finally {
        global.EventTarget = prevEventTarget;
        global.requestAnimationFrame = prevRaf;
        global.cancelAnimationFrame = prevCancelRaf;
      }
      return { mockWin, mockDoc, bar: mockDoc.querySelector('#d-debugbar'), flushRaf };
    };

    it('classifies frontend frames into view, component, native, shield, and app while stripping runner frames', () => {
      const { mockWin, mockDoc } = setupDebugbarMock({ config: { expanded: true, activeTab: 'console' } });

      const err = new Error('test error');
      err.stack = [
        'Error: test error',
        '    at renderView (http://localhost/views/legal.d:238:5)',
        '    at dCombobox.open (http://localhost/js/components/dCombobox.js:42:10)',
        '    at dNative.auth.login (http://localhost/js/native.js:15:3)',
        '    at solvePow (http://localhost/js/shield.js:88:12)',
        '    at customUserScript (http://localhost/js/main.js:10:1)',
        '    at executeInlineScript (http://localhost/js/dstrn.js:550:1)',
        '    at doSwap (http://localhost/js/dstrn.js:780:1)',
        '    at fetchAndNavigate (http://localhost/js/dstrn.js:980:1)'
      ].join('\n');

      mockWin.dispatchEvent({ type: 'd-debugbar:error', detail: { err, context: 'test' } });
      const detail = mockDoc.querySelector('[data-con-detail]');
      assert.ok(detail, 'console error detail should render');
      const html = detail.innerHTML;
      assert.ok(html.includes('[view]'));
      assert.ok(html.includes('views/legal.d'));
      assert.ok(html.includes('238'));
      assert.ok(html.includes('[component]'));
      assert.ok(html.includes('components/dCombobox.js'));
      assert.ok(html.includes('[native]'));
      assert.ok(html.includes('js/native.js'));
      assert.ok(html.includes('[shield]'));
      assert.ok(html.includes('js/shield.js'));
      assert.ok(html.includes('[app]'));
      assert.ok(html.includes('js/main.js'));
      assert.ok(!html.includes('dstrn.js'), 'runner frames must be stripped');
    });

    it('excludes dstrn.js and debugbar.js frames from reported errors and stack traces', () => {
      const { mockWin, mockDoc } = setupDebugbarMock({ config: { expanded: true, activeTab: 'console' } });
      const stackTrace = [
        "SyntaxError: Failed to execute 'querySelector' on 'Document': '#' is not a valid selector.",
        '    at eval (VM253988 docs.js:12:35)',
        '    at Array.map (<anonymous>)',
        '    at eval (VM253988 docs.js:10:26)',
        '    at select (http://localhost:8250/storage/framework/public/js/dstrn.js:10546:12)',
        '    at HTMLButtonElement.dispatch (http://localhost:8250/js/dstrn.js:450:12)',
        '    at async dstrn.js:862:25',
        '    at win.console.<computed> (http://localhost/js/debugbar.js:503:15)'
      ].join('\n');

      const testErr = new Error("Failed to execute 'querySelector' on 'Document': '#' is not a valid selector.");
      testErr.stack = stackTrace;
      mockWin.dispatchEvent({ type: 'd-debugbar:error', detail: { err: testErr, context: 'dSPA:error' } });

      const row = mockDoc.querySelector('[data-con-container]');
      assert.ok(row);
      assert.ok(row.innerHTML.includes('dSPA:error'));
      assert.ok(row.innerHTML.includes('docs.js'));
      assert.ok(!row.innerHTML.includes('dstrn.js'));
      assert.ok(!row.innerHTML.includes('debugbar.js'));
    });

    it('cleans runtime stack on window error and unhandled rejection events in dstrn runtime', () => {
      const listeners = {};
      const reported = [];
      const mockWin = {
        addEventListener: (event, handler) => {
          listeners[event] = handler;
        },
        removeEventListener: () => { },
        dispatchEvent: (ev) => {
          if (ev?.type === 'd-debugbar:error') reported.push(ev.detail);
          return true;
        },
        dSPA: {},
        location: { href: 'http://localhost/', origin: 'http://localhost' }
      };

      const mockDoc = {
        addEventListener: () => { },
        documentElement: { lang: 'en' }
      };

      const origMO = global.MutationObserver;
      global.MutationObserver = class {
        observe() { }
        disconnect() { }
      };

      try {
        const dstrnCode = fs.readFileSync(path.join(__dirname, '../core/js/dstrn.js'), 'utf8');
        const fn = new Function('window', '__DF_DEBUG__', 'document', 'MutationObserver', dstrnCode);
        fn(mockWin, true, mockDoc, global.MutationObserver);

        assert.equal(typeof listeners.error, 'function');
        assert.equal(typeof listeners.unhandledrejection, 'function');

        const err1 = new Error('client script error');
        err1.stack = 'Error: client script error\n    at eval (app.js:10:5)\n    at dstrn.js:100:1';
        listeners.error({ error: err1 });

        assert.equal(reported.length, 1);
        assert.equal(reported[0].context, 'dSPA:error');
        assert.ok(!reported[0].err.stack.includes('dstrn.js'));

        const err2 = new Error('async promise rejection');
        err2.stack = 'Error: async promise rejection\n    at eval (service.js:42:1)\n    at dstrn.js:200:1';
        listeners.unhandledrejection({ reason: err2 });

        assert.equal(reported.length, 2);
        assert.equal(reported[1].context, 'dSPA:rejection');
        assert.ok(!reported[1].err.stack.includes('dstrn.js'));
      } finally {
        global.MutationObserver = origMO;
      }
    });

    it('highlights html tags and attributes after escaping in debugbar html helper', async () => {
      const { mockWin, mockDoc, bar } = setupDebugbarMock({
        config: { expanded: true, activeTab: 'network' },
        fetch: async () => ({
          status: 200,
          headers: new Map([['content-type', 'text/html']]),
          clone: () => ({ text: async () => '<div class="header">title</div>' })
        })
      });
      await mockWin.fetch('/page');
      bar.onclick({ target: mockDoc.querySelector('.dbar-net-card') });
      bar.onclick({ target: mockDoc.querySelector('[data-cmd="set-net-tab"][data-net-tab="response"]') });
      const html = bar.innerHTML;
      assert.ok(html.includes('&lt;<span class="text-accent bold">div</span>') || html.includes('text-accent bold'));
      assert.ok(html.includes('text-blue') && html.includes('class'));
      assert.ok(html.includes('text-green') && html.includes('header'));
    });

    it('translates view lines using __dbar_viewMaps in debugbar.js', () => {
      const { mockWin, mockDoc } = setupDebugbarMock({
        config: { expanded: true, activeTab: 'console' },
        viewMaps: {
          'pages.legal': {
            map: {
              '50': { file: 'pages.legal', line: 238 }
            }
          }
        }
      });

      const err = new Error('test error');
      err.stack = [
        'Error: test error',
        '    at renderView (http://localhost/views/pages/legal.d:50:5)'
      ].join('\n');

      mockWin.dispatchEvent({ type: 'd-debugbar:error', detail: { err, context: 'view' } });
      const detail = mockDoc.querySelector('[data-con-detail]');
      assert.ok(detail);
      assert.ok(detail.innerHTML.includes('[view]'));
      assert.ok(detail.innerHTML.includes('238'));
    });

    it('renders preclassified server frames directly in debugbar stack helper and server logs tab', () => {
      const serverFrames = [
        { category: 'controller', fnName: 'HomeController.index', filePath: 'controllers/HomeController.js', lineNum: '88' }
      ];
      const { bar } = setupDebugbarMock({
        config: { expanded: true, activeTab: 'server' },
        payload: {
          queries: [],
          advisor: [],
          logs: [{
            level: 'error',
            msg: 'test is not defined (in HomeController.index)',
            stack: '▸ [controller]   HomeController.index   controllers/HomeController.js:88',
            frames: serverFrames,
            ts: '19:53:01'
          }]
        }
      });

      const logsHtml = bar.innerHTML;
      assert.ok(logsHtml.includes('[controller]'));
      assert.ok(logsHtml.includes('HomeController.index'));
      assert.ok(logsHtml.includes('controllers/HomeController.js'));
      assert.ok(logsHtml.includes(':88'));
      assert.ok(!logsHtml.includes('storage/framework/hot'));
    });

    it('renders diagnostic metadata above server frames and omits empty detail containers in server logs tab', () => {
      const { bar } = setupDebugbarMock({
        config: { expanded: true, activeTab: 'server' },
        payload: {
          queries: [],
          advisor: [],
          logs: [
            {
              level: 'error',
              msg: 'Unknown column foo',
              diagnostics: [
                { label: 'for', value: 'users.foo' },
                { label: 'tip', value: 'check migrations' }
              ],
              frames: [
                { category: 'controller', fnName: 'UserController.index', filePath: 'controllers/UserController.js', lineNum: '42' }
              ],
              ts: '19:53:01'
            },
            {
              level: 'error',
              msg: 'connect ECONNREFUSED',
              diagnostics: [
                { label: 'for', value: 'database_connection' },
                { label: 'tip', value: 'verify credentials' }
              ],
              frames: [],
              stack: '    for: database_connection\n    tip: verify credentials',
              ts: '19:53:02'
            },
            {
              level: 'error',
              msg: 'internal failure',
              frames: [],
              stack: 'Error: internal failure\n    at internal (node:internal/process:1:1)',
              ts: '19:53:03'
            }
          ]
        }
      });

      const logsHtml = bar.innerHTML;
      assert.ok(logsHtml.includes('users.foo'));
      assert.ok(logsHtml.includes('check migrations'));
      assert.ok(logsHtml.includes('controllers/UserController.js'));
      assert.ok(logsHtml.indexOf('users.foo') < logsHtml.indexOf('controllers/UserController.js'));
      assert.ok(logsHtml.includes('database_connection'));
      assert.ok(logsHtml.includes('verify credentials'));

      const detailBoxes = logsHtml.match(/class="ml-15 border-left-s pl-1 mt-025 fs-08"/g) || [];
      assert.equal(detailBoxes.length, 2);
    });

    it('deduplicates errors between win.onerror and console.error in debugbar Store', () => {
      const { mockWin, mockDoc } = setupDebugbarMock({ config: { expanded: true, activeTab: 'console' } });

      const err = new Error('SyntaxError: test failure');
      mockWin.console.error(err);
      mockWin.onerror('SyntaxError: test failure', 'legal.d', 238, 1, err);

      const rows = mockDoc.querySelectorAll('[data-con-container]').filter(r => r.textContent.includes('SyntaxError: test failure'));
      assert.equal(rows.length, 1, 'duplicate error must be deduplicated in store');
    });

    it('deduplicates unhandled rejections and window errors between dstrn runtime and debugbar', () => {
      const { mockWin, mockDoc } = setupDebugbarMock({ config: { expanded: true, activeTab: 'console' } });
      const listeners = {};
      const origAdd = mockWin.addEventListener;
      mockWin.addEventListener = (event, handler) => {
        listeners[event] = handler;
        origAdd?.(event, handler);
      };
      mockWin.dSPA = {};
      mockWin.__DF_DEBUG__ = true;

      const dstrnCode = fs.readFileSync(path.join(__dirname, '../core/js/dstrn.js'), 'utf8');
      const origMO = global.MutationObserver;
      global.MutationObserver = class { observe() { } disconnect() { } };
      try {
        const fn = new Function('window', '__DF_DEBUG__', 'document', 'MutationObserver', dstrnCode);
        fn(mockWin, true, mockDoc, global.MutationObserver);

        const rejErr = new Error('async promise rejected');
        rejErr.stack = 'Error: async promise rejected\n    at eval (app.js:20:1)';
        listeners.unhandledrejection({ reason: rejErr });
        mockWin.onunhandledrejection({ reason: rejErr });

        const syncErr = new Error('runtime uncaught failure');
        syncErr.stack = 'Error: runtime uncaught failure\n    at eval (app.js:30:1)';
        listeners.error({ error: syncErr, message: syncErr.message });
        mockWin.onerror(`Uncaught Error: ${syncErr.message}`, 'app.js', 30, 1, syncErr);

        const rows = mockDoc.querySelectorAll('[data-con-container]');
        assert.equal(rows.filter(r => r.textContent.includes('async promise rejected')).length, 1);
        assert.equal(rows.filter(r => r.textContent.includes('runtime uncaught failure')).length, 1);
      } finally {
        global.MutationObserver = origMO;
      }
    });

    it('preserves distinct errors with identical messages originating from different call sites', () => {
      const { mockWin, mockDoc } = setupDebugbarMock({ config: { expanded: true, activeTab: 'console' } });
      const err1 = new Error('not found');
      err1.stack = 'Error: not found\n    at getUser (users.js:10:5)\n    at app.js:2:1';

      const err2 = new Error('not found');
      err2.stack = 'Error: not found\n    at getOrder (orders.js:45:3)\n    at app.js:5:1';

      mockWin.onerror('Uncaught Error: not found', 'users.js', 10, 5, err1);
      mockWin.onerror('Uncaught Error: not found', 'orders.js', 45, 3, err2);

      const rows = mockDoc.querySelectorAll('[data-con-container]').filter(r => r.textContent.includes('not found'));
      assert.equal(rows.length, 2, 'errors from distinct call sites must both be stored');
    });

    it('skips redundant cleanStackString when error is tagged with __df_cleaned__', () => {
      const { mockWin, mockDoc } = setupDebugbarMock({ config: { expanded: true, activeTab: 'console' } });
      const preCleaned = new Error('already cleaned error');
      preCleaned.stack = 'Error: already cleaned error\n    at app.js:1:1';
      Object.defineProperty(preCleaned, '__df_cleaned__', { value: true, enumerable: false });

      mockWin.dispatchEvent({ type: 'd-debugbar:error', detail: { err: preCleaned, context: 'dSPA:error' } });
      const row = mockDoc.querySelector('[data-con-container]');
      assert.ok(row && row.textContent.includes('already cleaned error'));
      assert.ok(row.innerHTML.includes('app.js'));
    });

    it('preserves user anonymous functions and event listener call sites in cleanStackString', () => {
      const { mockWin, mockDoc } = setupDebugbarMock({ config: { expanded: true, activeTab: 'console' } });
      const userStack = [
        'Error: button click failure',
        '    at HTMLButtonElement.<anonymous> (http://localhost:8250/js/app.js:42:15)',
        '    at Array.forEach (<anonymous>)',
        '    at dispatchEvent (http://localhost:8250/js/dstrn.js:100:1)'
      ].join('\n');

      const testErr = new Error('button click failure');
      testErr.stack = userStack;
      mockWin.dispatchEvent({ type: 'd-debugbar:error', detail: { err: testErr, context: 'app' } });

      const detail = mockDoc.querySelector('[data-con-detail]');
      assert.ok(detail);
      assert.ok(detail.innerHTML.includes('js/app.js'));
      assert.ok(detail.innerHTML.includes('42'));
      assert.ok(!detail.innerHTML.includes('dstrn.js'));
    });

    it('computes scope count and retrieves active scopes from __dSPA_SCOPES', () => {
      const mockNode = { tagName: 'DIV', id: 'main-content', className: 'flex-column p-1', nodeType: 1 };
      const { bar } = setupDebugbarMock({
        config: { expanded: true, activeTab: 'scope' },
        scopes: [{
          id: 'scope-1',
          name: 'pages.feed',
          isInitial: false,
          aborted: false,
          timeouts: 2,
          intervals: 1,
          rafs: 1,
          node: mockNode,
          created: Date.now() - 5000,
          domListeners: [{ target: mockNode, type: 'click' }],
          socketEvents: ['post:created', 'chat:message']
        }]
      });

      const html = bar.innerHTML;
      assert.ok(html.includes('pages.feed'));
      assert.ok(html.includes('post:created'));
      assert.ok(html.includes('chat:message'));
    });

    it('renders scope tab before dom tab in debugbar tabs header', () => {
      setupDebugbarMock({ scopes: [{ id: 's1', name: 'app', aborted: false }] });
      const scopeIndex = debugbarCode.indexOf("this.tab('scope'");
      const domIndex = debugbarCode.indexOf("this.tab('dom'");
      assert.ok(scopeIndex !== -1, 'scope tab must be present');
      assert.ok(domIndex !== -1, 'dom tab must be present');
      assert.ok(scopeIndex < domIndex, 'scope tab must precede dom tab');
    });

    it('renders scope split pane with scope cards and 3d isometric stage', () => {
      const mockNode = { tagName: 'ARTICLE', id: 'track-card', className: 'card', nodeType: 1 };
      const { bar } = setupDebugbarMock({
        config: { expanded: true, activeTab: 'scope' },
        scopes: [{
          id: 's-track',
          name: 'partials.track',
          isInitial: false,
          aborted: false,
          timeouts: 1,
          intervals: 0,
          rafs: 0,
          node: mockNode,
          created: Date.now() - 1000,
          domListeners: [{ target: mockNode, type: 'pointerdown' }],
          socketEvents: ['track:play']
        }]
      });

      const html = bar.innerHTML;
      assert.ok(html.includes('data-scope-id="s-track"'), 'must include scope card');
      assert.ok(html.includes('partials.track'), 'must display scope name');
      assert.ok(html.includes('dbar-iso-stage'), 'must contain 3d isometric stage');
      assert.ok(html.includes('dbar-iso-layer'), 'must contain 3d isometric layer');
      assert.ok(html.includes('data-cmd="terminate-scope"'), 'must include terminate button');
      assert.ok(html.includes('track:play'), 'must display socket events');
    });

    it('handles empty active scopes state gracefully in scope tab', () => {
      const { bar } = setupDebugbarMock({ config: { expanded: true, activeTab: 'scope' }, scopes: [] });
      assert.ok(bar.innerHTML.includes('no active scopes detected'), 'must display empty message when no scopes exist');
    });

    it('marks initial scope as immutable and prevents termination', () => {
      const { bar } = setupDebugbarMock({
        config: { expanded: true, activeTab: 'scope' },
        scopes: [{
          id: '1',
          name: 'initial',
          isInitial: true,
          aborted: false,
          timeouts: 0,
          intervals: 0,
          rafs: 0,
          node: { tagName: 'BODY', nodeType: 1 },
          created: Date.now(),
          domListeners: [],
          socketEvents: []
        }]
      });

      const html = bar.innerHTML;
      assert.ok(html.includes('initial'), 'must display initial scope indicator');
      assert.ok(!html.includes('data-cmd="terminate-scope" data-scope-id="1"'), 'initial scope must not have terminate button');
    });

    it('renders window root context layer in the 3d isometric stage', () => {
      const { bar } = setupDebugbarMock({
        config: { expanded: true, activeTab: 'scope' },
        location: { href: 'http://localhost/dashboard/stats', pathname: '/dashboard/stats' },
        scopes: [{
          id: '1',
          name: 'initial',
          isInitial: true,
          aborted: false,
          timeouts: 0,
          intervals: 0,
          rafs: 0,
          domListeners: [],
          socketEvents: []
        }]
      });

      const html = bar.innerHTML;
      assert.ok(html.includes('initial'), 'must include initial scope');
      assert.ok(html.includes('/dashboard/stats'), 'must include window location path');
      assert.ok(html.includes('dbar-iso-layer-hit'), 'must use separated hit target for 3d layers');
      assert.ok(html.includes('dbar-iso-layer-plate'), 'must use inner plate for 3d transformation');
    });

    it('resolves script target nodes to parent container in getActiveScopes', () => {
      const parentContainer = { id: 'spa-container', tagName: 'DIV', className: 'bg-container p-15', nodeType: 1 };
      const { bar } = setupDebugbarMock({
        config: { expanded: true, activeTab: 'scope' },
        scopes: [{
          id: '2',
          name: '#spa-container',
          isInitial: false,
          aborted: false,
          timeouts: 0,
          intervals: 0,
          rafs: 0,
          node: parentContainer,
          domListeners: [],
          socketEvents: []
        }]
      });

      assert.ok(bar.innerHTML.includes('#spa-container'));
    });

    it('renders empty network tab placeholder when no network requests recorded', () => {
      const { bar } = setupDebugbarMock({ config: { expanded: true, activeTab: 'network' } });
      assert.ok(bar.innerHTML.includes('no network requests recorded'));
    });

    it('renders master detail split pane and filters in network tab', async () => {
      const { mockWin, bar } = setupDebugbarMock({
        config: { expanded: true, activeTab: 'network' },
        fetch: async (url) => ({
          status: url.includes('users') ? 500 : 200,
          headers: new Map([['content-type', 'application/json']]),
          clone: () => ({ text: async () => '{}' })
        })
      });
      await mockWin.fetch('/api/v1/tracks');
      await mockWin.fetch('/api/v1/users', { method: 'POST', body: JSON.stringify({ username: 'satou' }) });

      const html = bar.innerHTML;
      assert.ok(html.includes('dbar-net-layout'), 'must contain split pane layout');
      assert.ok(html.includes('dbar-net-list'), 'must contain left list pane');
      assert.ok(html.includes('dbar-net-detail'), 'must contain right detail pane');
      assert.ok(html.includes('data-cmd="set-net-filter" data-filter="all"'), 'must include all filter');
      assert.ok(html.includes('data-cmd="set-net-filter" data-filter="fetch"'), 'must include fetch filter');
      assert.ok(html.includes('data-cmd="set-net-filter" data-filter="errors"'), 'must include errors filter');
      assert.ok(html.includes('select a request from the list to inspect details'), 'must display placeholder when no item is selected');
      assert.ok(html.includes('/api/v1/tracks'));
      assert.ok(html.includes('/api/v1/users'));
    });

    it('renders inspector sub tabs and detail content when a request is selected', async () => {
      const { mockWin, mockDoc, bar } = setupDebugbarMock({
        config: { expanded: true, activeTab: 'network' },
        fetch: async () => ({
          status: 200,
          headers: new Map([['content-type', 'application/json'], ['x-custom', 'header']]),
          clone: () => ({ text: async () => JSON.stringify({ token: 'jwt-abc', success: true }) })
        })
      });

      await mockWin.fetch('http://localhost/api/v1/auth/login', {
        method: 'POST',
        headers: { authorization: 'Bearer token123', 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'user@dstrn.xyz', pass: 'secret' })
      });

      const card = mockDoc.querySelector('.dbar-net-card');
      assert.ok(card);
      bar.onclick({ target: card });

      assert.ok(bar.innerHTML.includes('general'), 'must render general header section');
      assert.ok(bar.innerHTML.includes('response headers'), 'must render response headers section');
      assert.ok(bar.innerHTML.includes('request headers'), 'must render request headers section');
      assert.ok(bar.innerHTML.includes('data-cmd="copy-net-content"'), 'must include copy url button');

      bar.onclick({ target: mockDoc.querySelector('[data-cmd="set-net-tab"][data-net-tab="payload"]') });
      assert.ok(bar.innerHTML.includes('request payload'), 'must render payload section');
      assert.ok(bar.innerHTML.includes('user@dstrn.xyz'), 'must display payload content');

      bar.onclick({ target: mockDoc.querySelector('[data-cmd="set-net-tab"][data-net-tab="response"]') });
      assert.ok(bar.innerHTML.includes('response body'), 'must render response body section');
      assert.ok(bar.innerHTML.includes('jwt-abc'), 'must display response content');

      bar.onclick({ target: mockDoc.querySelector('[data-cmd="set-net-tab"][data-net-tab="initiator"]') });
      assert.ok(bar.innerHTML.includes('initiator call site'), 'must render initiator section');
    });

    it('filters requests by search keyword and filter pills in network tab', async () => {
      const { mockWin, mockDoc, bar } = setupDebugbarMock({
        config: { expanded: true, activeTab: 'network' },
        fetch: async (url) => ({
          status: url.includes('upload') ? 500 : 200,
          headers: new Map([['content-type', 'application/json']]),
          clone: () => ({ text: async () => '{}' })
        })
      });

      await mockWin.fetch('/api/v1/tracks');
      await mockWin.fetch('/api/v1/upload', { method: 'POST' });

      bar.onclick({ target: mockDoc.querySelector('[data-cmd="set-net-filter"][data-filter="errors"]') });
      let cards = mockDoc.querySelectorAll('.dbar-net-card');
      assert.equal(cards.length, 1);
      assert.ok(cards[0].textContent.includes('/api/v1/upload'));

      bar.onclick({ target: mockDoc.querySelector('[data-cmd="set-net-filter"][data-filter="fetch"]') });
      cards = mockDoc.querySelectorAll('.dbar-net-card');
      assert.equal(cards.length, 1);
      assert.ok(cards[0].textContent.includes('/api/v1/tracks'));

      bar.onclick({ target: mockDoc.querySelector('[data-cmd="set-net-filter"][data-filter="all"]') });
      const searchInput = mockDoc.querySelector('.dbar-net-search-input');
      searchInput.value = 'upload';
      bar.dispatchEvent({ type: 'input', target: searchInput });
      cards = mockDoc.querySelectorAll('.dbar-net-card');
      assert.equal(cards.length, 1);
      assert.ok(cards[0].textContent.includes('/api/v1/upload'));
    });

    it('restores original button nodes after rapid copy clicks', async () => {
      let timerCallback = null;
      let activeTimer = null;
      const { mockWin, mockDoc, bar } = setupDebugbarMock({
        config: { expanded: true, activeTab: 'network' },
        setTimeout: (cb) => { timerCallback = cb; activeTimer = 42; return activeTimer; },
        clearTimeout: (id) => { if (id === activeTimer) activeTimer = null; },
        fetch: async () => ({
          status: 200,
          headers: new Map([['content-type', 'application/json']]),
          clone: () => ({ text: async () => '{"ok":true}' })
        })
      });

      await mockWin.fetch('http://localhost/api/v1/ping');
      bar.onclick({ target: mockDoc.querySelector('.dbar-net-card') });
      const copyBtn = mockDoc.querySelector('[data-cmd="copy-net-content"]');
      assert.ok(copyBtn);
      const origChildren = [...copyBtn.childNodes];

      bar.onclick({ target: copyBtn });
      assert.equal(activeTimer, 42);
      bar.onclick({ target: copyBtn });
      timerCallback();
      assert.equal(copyBtn.childNodes.length, origChildren.length);
    });

    it('parses webkit stack frames while filtering internal bundle and native frames', () => {
      const { mockWin, mockDoc } = setupDebugbarMock({ config: { expanded: true, activeTab: 'console' } });
      const jscStack = [
        'initPairing@http://localhost:8250/js/app.js:18:12',
        'asyncFunctionResume@[native code]',
        'buildFacadeMethod@http://localhost:8250/js/dstrn.js:102:5',
        'global code@http://localhost:8250/views/pair.d:44:3'
      ].join('\n');

      const err = new Error('webkit err');
      err.stack = jscStack;
      mockWin.dispatchEvent({ type: 'd-debugbar:error', detail: { err, context: 'jsc' } });

      const detail = mockDoc.querySelector('[data-con-detail]');
      assert.ok(detail);
      assert.ok(detail.innerHTML.includes('initPairing'));
      assert.ok(detail.innerHTML.includes('js/app.js'));
      assert.ok(detail.innerHTML.includes('18'));
      assert.ok(detail.innerHTML.includes('[view]'));
      assert.ok(detail.innerHTML.includes('views/pair.d'));
      assert.ok(detail.innerHTML.includes('44'));
      assert.ok(!detail.innerHTML.includes('dstrn.js'));
    });

    it('omits empty stack trace drawer when error entry has no stack frames', () => {
      const { mockWin, mockDoc, bar } = setupDebugbarMock({ config: { expanded: true, activeTab: 'console' } });
      mockWin.dispatchEvent({ type: 'd-debugbar:error', detail: { err: { message: 'plain error without stack' }, context: 'test' } });
      assert.ok(!bar.innerHTML.includes('stack trace:'));
      assert.equal(mockDoc.querySelectorAll('[data-con-id]').length, 0);

      const errInternal = new Error('error with only internal frames');
      errInternal.stack = 'Error: internal\n    at doSwap (http://localhost/js/dstrn.js:10:2)';
      mockWin.dispatchEvent({ type: 'd-debugbar:error', detail: { err: errInternal, context: 'test' } });
      assert.ok(!bar.innerHTML.includes('stack trace:'));
    });

    it('bypasses tauri ipc fetch calls without recording network errors', async () => {
      let ipcCalled = 0;
      const origFetch = async () => {
        ipcCalled++;
        throw new TypeError('Load failed');
      };
      const { mockWin, mockDoc } = setupDebugbarMock({
        config: { expanded: true, activeTab: 'network' },
        fetch: origFetch
      });

      await assert.rejects(() => mockWin.fetch('ipc://localhost/native_call', { method: 'POST' }), /Load failed/);
      assert.equal(ipcCalled, 1);
      assert.equal(mockDoc.querySelectorAll('.dbar-net-card').length, 0);
      assert.equal(mockDoc.querySelectorAll('[data-con-container]').length, 0);
    });
  });

  describe('debugbar.js surgical DOM updates', () => {
    const upgradeDomNode = (node) => {
      if (!node || node._dbarUpgraded) return node;
      node._dbarUpgraded = true;
      if (node.nodeType === 1) {
        node.replaceWith = function (...nodes) {
          const parent = this.parentNode;
          if (!parent) return;
          for (const n of nodes) {
            parent.insertBefore(n, this);
          }
          parent.removeChild(this);
        };
        const origInsertBefore = node.insertBefore.bind(node);
        node.insertBefore = function (newChild, refChild) {
          if (newChild && (newChild.tagName === 'FRAGMENT' || newChild.nodeType === 11)) {
            const list = [...newChild.childNodes];
            newChild.childNodes = [];
            newChild.children = [];
            for (const item of list) origInsertBefore(upgradeDomNode(item), refChild);
            return newChild;
          }
          return origInsertBefore(upgradeDomNode(newChild), refChild);
        };
        const serializeNode = (n) => {
          if (!n) return '';
          if (n.nodeType === 3) return n.textContent || n._textContent || '';
          if (n.nodeType === 8) return `<!--${n._textContent || ''}-->`;
          const tag = (n.tagName || 'div').toLowerCase();
          const attrs = [];
          if (n.id) attrs.push(`id="${n.id}"`);
          if (n.classList?._classes?.size) attrs.push(`class="${Array.from(n.classList._classes).join(' ')}"`);
          n._attrs?.forEach((v, k) => {
            if (k !== 'id' && k !== 'class') attrs.push(`${k}="${v}"`);
          });
          const open = attrs.length ? `<${tag} ${attrs.join(' ')}>` : `<${tag}>`;
          const inner = n.childNodes?.length ? n.childNodes.map(serializeNode).join('') : (n._innerHTML || n._textContent || '');
          return `${open}${inner}</${tag}>`;
        };
        const origSetInner = Object.getOwnPropertyDescriptor(MockElement.prototype, 'innerHTML').set;
        Object.defineProperty(node, 'innerHTML', {
          get: () => node.childNodes?.length ? node.childNodes.map(serializeNode).join('') : (node._innerHTML || node._textContent || ''),
          set(val) {
            origSetInner.call(this, val);
            this.childNodes.forEach(upgradeDomNode);
            if (this.tagName === 'TEMPLATE' && this.content) {
              upgradeDomNode(this.content);
              this.content.replaceChildren(...this.childNodes.map(c => c.cloneNode(true)));
            }
          },
          configurable: true
        });
        node.cloneNode = function (deep = true) {
          const clone = upgradeDomNode(new MockElement(this.tagName));
          this._attrs.forEach((v, k) => clone.setAttribute(k, v));
          this.classList._classes.forEach(c => clone.classList.add(c));
          for (const [k, v] of this.style._props) clone.style.setProperty(k, v);
          for (const prop of Object.keys(this.style)) {
            if (prop !== '_props') clone.style[prop] = this.style[prop];
          }
          clone._textContent = this._textContent;
          clone._innerHTML = this._innerHTML;
          clone.value = this._value;
          clone.checked = this._checked;
          clone.disabled = this._disabled;
          if (deep && this.childNodes) {
            this.childNodes.forEach(c => clone.appendChild(c.nodeType === 1 ? upgradeDomNode(c).cloneNode(true) : c.cloneNode(true)));
          }
          return clone;
        };
      }
      if (node.childNodes) node.childNodes.forEach(upgradeDomNode);
      return node;
    };

    const setupSurgicalEnv = (opts = {}) => {
      const storage = new Map();
      if (opts.config) storage.set('d-debugbar-config', JSON.stringify(opts.config));

      const listeners = new Map();
      const rafQueue = [];
      const flushRaf = () => {
        const pending = rafQueue.splice(0, rafQueue.length);
        for (const cb of pending) cb();
      };

      const head = upgradeDomNode(new MockElement('HEAD'));
      const body = upgradeDomNode(new MockElement('BODY'));
      const htmlEl = upgradeDomNode(new MockElement('HTML'));
      htmlEl.appendChild(head);
      htmlEl.appendChild(body);

      const docListeners = new Map();
      const mockDoc = {
        head,
        body,
        documentElement: htmlEl,
        readyState: 'complete',
        hidden: false,
        createElement: (tag) => upgradeDomNode(new MockElement(tag)),
        querySelector: (sel) => querySelectorAllNodes(htmlEl, sel)[0] || null,
        querySelectorAll: (sel) => querySelectorAllNodes(htmlEl, sel),
        elementFromPoint: () => opts.hoverTarget || null,
        addEventListener: (type, cb) => {
          if (!docListeners.has(type)) docListeners.set(type, []);
          docListeners.get(type).push(cb);
        },
        removeEventListener: (type, cb) => {
          const list = docListeners.get(type);
          if (list) {
            const idx = list.indexOf(cb);
            if (idx !== -1) list.splice(idx, 1);
          }
        },
        dispatchEvent: (ev) => {
          const list = docListeners.get(ev.type) || [];
          for (const cb of [...list]) cb(ev);
          return true;
        },
        contains: (target) => htmlEl.contains(target)
      };

      const mockWin = {
        localStorage: { getItem: (k) => storage.get(k) || null, setItem: (k, v) => storage.set(k, v) },
        addEventListener: (type, cb) => {
          if (!listeners.has(type)) listeners.set(type, []);
          listeners.get(type).push(cb);
        },
        removeEventListener: (type, cb) => {
          const list = listeners.get(type);
          if (list) {
            const idx = list.indexOf(cb);
            if (idx !== -1) list.splice(idx, 1);
          }
        },
        dispatchEvent: (ev) => {
          const list = listeners.get(ev.type) || [];
          for (const cb of [...list]) cb(ev);
          return true;
        },
        console: { log: () => { }, info: () => { }, warn: () => { }, error: () => { } },
        location: { href: 'http://localhost/', pathname: '/' },
        performance: { now: () => 1000, getEntriesByType: () => [] },
        getComputedStyle: (el) => ({ display: 'block', getPropertyValue: () => '', ...(el?.style || {}) }),
        fetch: opts.fetch || (async () => ({ status: 200, headers: new Map([['content-type', 'application/json']]), clone: () => ({ text: async () => '{}' }) })),
        dComponent: opts.dComponent || { instances: new Set() }
      };

      if (opts.dComponent?.instances) {
        mockWin.addEventListener('d-component:inspect', (e) => {
          const c = e?.detail?.comp;
          if (c) {
            e.detail.meta = {
              uid: c._dc_uid,
              fxCount: c._dc_effects?.length || 0,
              lsCount: (c._dc_domListeners?.size || 0) + (c._dc_renderListeners?.size || 0)
            };
          }
        });
      }

      const rafFn = (cb) => {
        rafQueue.push(cb);
        return rafQueue.length;
      };
      const cancelRafFn = () => { };
      const noop = () => 0;

      const prevEventTarget = global.EventTarget;
      const prevRaf = global.requestAnimationFrame;
      const prevCancelRaf = global.cancelAnimationFrame;
      global.EventTarget = class {
        addEventListener() { }
        removeEventListener() { }
      };
      global.requestAnimationFrame = rafFn;
      global.cancelAnimationFrame = cancelRafFn;

      try {
        const fn = new Function('window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', debugbarCode);
        fn(mockWin, mockDoc, rafFn, cancelRafFn, mockWin.performance, noop, noop, noop, noop);
      } finally {
        global.EventTarget = prevEventTarget;
        global.requestAnimationFrame = prevRaf;
        global.cancelAnimationFrame = prevCancelRaf;
      }

      return { mockWin, mockDoc, flushRaf };
    };

    const makeMockComponent = (uid, tag, stateObj, propsObj = {}) => ({
      _dc_uid: String(uid),
      tagName: tag.toUpperCase(),
      id: '',
      innerHTML: '<div></div>',
      state: stateObj,
      constructor: { props: Object.fromEntries(Object.keys(propsObj).map(k => [k, {}])) },
      _dc_effects: [],
      _dc_domListeners: new Set(),
      _dc_renderListeners: new Set(),
      ...propsObj
    });

    it('coalesces component update storms and patches only changed component nodes without losing expanded state or sibling nodes', () => {
      const compA = makeMockComponent('1', 'd-counter', { count: 1 }, { label: 'alpha' });
      const compB = makeMockComponent('2', 'd-panel', { open: false }, { title: 'beta' });
      const instances = new Set([compA, compB]);

      const { mockWin, mockDoc, flushRaf } = setupSurgicalEnv({
        config: { expanded: true, activeTab: 'components' },
        dComponent: { instances }
      });

      const bar = mockDoc.querySelector('#d-debugbar');
      const tabStripBefore = bar.children[0];

      const headerA = mockDoc.querySelector('[data-comp-uid="1"]');
      bar.onclick({ target: headerA });
      assert.equal(bar.children[0], tabStripBefore, 'toggling component card must not rerender debugbar');

      const cardA = mockDoc.querySelector('[data-comp-card="1"]');
      const cardB = mockDoc.querySelector('[data-comp-card="2"]');
      const propsElA = mockDoc.querySelector('[data-comp-props="1"]');
      const stateElA = mockDoc.querySelector('[data-comp-state="1"]');
      assert.ok(mockDoc.querySelector('[data-comp-body="1"]'), 'compA should be expanded');

      compA.state.count = 2;
      mockWin.dispatchEvent({ type: 'd-component:updated' });
      mockWin.dispatchEvent({ type: 'd-component:updated' });
      mockWin.dispatchEvent({ type: 'd-component:updated' });
      flushRaf();

      assert.equal(bar.children[0], tabStripBefore, 'component updates must not rerender debugbar');
      assert.equal(mockDoc.querySelector('[data-comp-card="1"]'), cardA, 'cardA wrapper must remain identical');
      assert.equal(mockDoc.querySelector('[data-comp-card="2"]'), cardB, 'sibling cardB must remain untouched');
      assert.equal(mockDoc.querySelector('[data-comp-body="1"]') !== null, true, 'expanded cardA must stay expanded');
      assert.equal(mockDoc.querySelector('[data-comp-props="1"]'), propsElA, 'unchanged props node must not be replaced');
      assert.equal(mockDoc.querySelector('[data-comp-state="1"]'), stateElA, 'state container node must update children in place');
      assert.ok(stateElA.textContent.includes('2'), 'updated state value should render');
    });

    it('updates network list surgically on new requests and _debugbar payloads without replacing detail pane or search input', async () => {
      let resolveSecondFetch;
      let callIdx = 0;
      const fakeFetch = (url) => {
        callIdx++;
        if (callIdx === 1) {
          return Promise.resolve({
            status: 200,
            headers: new Map([['content-type', 'application/json']]),
            clone: () => ({ text: async () => JSON.stringify({ ok: true, _debugbar: { time: 12, queries: [], logs: [{ level: 'info', msg: 'one' }], viewData: null, advisor: [] } }) })
          });
        }
        return new Promise((resolve) => {
          resolveSecondFetch = () => resolve({
            status: 201,
            headers: new Map([['content-type', 'application/json']]),
            clone: () => ({ text: async () => JSON.stringify({ created: true, _debugbar: { time: 18, queries: [], logs: [{ level: 'info', msg: 'two' }], viewData: null, advisor: [] } }) })
          });
        });
      };

      const { mockWin, mockDoc, flushRaf } = setupSurgicalEnv({
        config: { expanded: true, activeTab: 'network' },
        fetch: fakeFetch
      });

      const bar = mockDoc.querySelector('#d-debugbar');
      await mockWin.fetch('/api/first');
      flushRaf();

      const tabStripBefore = bar.children[0];

      const firstCard = mockDoc.querySelector('.dbar-net-card');
      assert.ok(firstCard);
      bar.onclick({ target: firstCard });
      assert.equal(bar.children[0], tabStripBefore, 'selecting a network item must not rerender debugbar');

      const searchInput = mockDoc.querySelector('.dbar-net-search-input');
      const detailPane = mockDoc.querySelector('.dbar-net-detail');
      const detailContentBefore = detailPane.children[0];

      const secondPromise = mockWin.fetch('/api/second', { method: 'POST' });
      assert.equal(mockDoc.querySelectorAll('.dbar-net-card').length, 2, 'pending second request should append to list');
      assert.equal(mockDoc.querySelector('.dbar-net-search-input'), searchInput, 'search input node must stay mounted');
      assert.equal(mockDoc.querySelector('.dbar-net-detail'), detailPane, 'detail pane must stay mounted');
      assert.equal(detailPane.children[0], detailContentBefore, 'detail content for selected item must remain untouched');

      resolveSecondFetch();
      await secondPromise;
      flushRaf();

      assert.equal(bar.children[0], tabStripBefore, '_debugbar payload on fetch must not rerender debugbar');
      assert.equal(mockDoc.querySelector('.dbar-net-search-input'), searchInput, 'search input must survive completed request and _debugbar payload');
      assert.equal(detailPane.children[0], detailContentBefore, 'selected request detail must not rerender when another request completes');
      assert.equal(mockDoc.querySelector('[data-net-stat="total"]').textContent, '2');

      const tabBtn = mockDoc.querySelector('[data-cmd="set-net-tab"][data-net-tab="response"]');
      bar.onclick({ target: tabBtn });
      assert.equal(bar.children[0], tabStripBefore, 'switching network detail subtab must not rerender debugbar');
      assert.equal(mockDoc.querySelector('.dbar-net-search-input'), searchInput, 'switching detail subtab must preserve list and search input');
    });

    it('toggles console and socket details in place without replacing row containers', () => {
      const { mockWin, mockDoc } = setupSurgicalEnv({
        config: { expanded: true, activeTab: 'console' }
      });

      const bar = mockDoc.querySelector('#d-debugbar');
      mockWin.console.error(new Error('boom'));
      const rowContainer = mockDoc.querySelector('[data-con-container]');
      const toggleRow = mockDoc.querySelector('[data-con-id]');
      const detailEl = mockDoc.querySelector('[data-con-detail]');
      assert.ok(rowContainer && toggleRow && detailEl);
      assert.equal(detailEl.style.display, 'none');

      bar.onclick({ target: toggleRow });
      assert.equal(mockDoc.querySelector('[data-con-container]'), rowContainer, 'console row container must not be replaced on expand');
      assert.equal(detailEl.style.display, 'block');

      bar.onclick({ target: toggleRow });
      assert.equal(mockDoc.querySelector('[data-con-container]'), rowContainer, 'console row container must not be replaced on collapse');
      assert.equal(detailEl.style.display, 'none');
    });

    it('resets inspect button label after element selection while expanded and updates min n+1/advisor pills in single rAF', async () => {
      const targetEl = upgradeDomNode(new MockElement('BUTTON'));
      const { mockWin, mockDoc, flushRaf } = setupSurgicalEnv({
        config: { expanded: true, activeTab: 'console' },
        hoverTarget: targetEl,
        fetch: async () => ({
          status: 200,
          headers: new Map([['content-type', 'application/json']]),
          clone: () => ({
            text: async () => JSON.stringify({
              ok: true,
              _debugbar: {
                time: 24,
                queries: [{ sql: 'SELECT * FROM users', nPlusOne: { count: 4, table: 'users' } }],
                logs: [],
                viewData: null,
                advisor: [{ table: 'posts', columns: ['user_id'], indexName: 'idx_posts_user_id' }]
              }
            })
          })
        })
      });

      mockDoc.body.appendChild(targetEl);
      const bar = mockDoc.querySelector('#d-debugbar');
      const inspectBtn = mockDoc.querySelector('[data-cmd="inspect"]');
      assert.equal(inspectBtn.textContent.trim(), 'inspect');

      bar.onclick({ target: inspectBtn });
      assert.equal(inspectBtn.textContent.trim(), 'cancel');

      mockDoc.dispatchEvent({ type: 'mousemove', clientX: 10, clientY: 10 });
      mockDoc.dispatchEvent({
        type: 'click',
        target: targetEl,
        preventDefault: () => { },
        stopPropagation: () => { }
      });
      assert.equal(inspectBtn.textContent.trim(), 'inspect', 'inspect button must revert after element selection');

      const n1WrapBefore = mockDoc.querySelector('#dbar-min-n1-wrap');

      await mockWin.fetch('/api/with-advisor');
      flushRaf();
      assert.equal(mockDoc.querySelector('#dbar-min-n1-wrap'), n1WrapBefore, 'scheduleServerRefresh must update min bar directly without full rerender');
      assert.equal(mockDoc.querySelector('#dbar-min-n1-wrap').style.display, '');
      assert.equal(mockDoc.querySelector('#dbar-min-n1').textContent, '1 n+1');
      assert.equal(mockDoc.querySelector('#dbar-min-advisor-wrap').style.display, '');
      assert.equal(mockDoc.querySelector('#dbar-min-advisor').textContent, '1 advisor');
    });

    it('avoids zombie network cards when cleared mid-flight and serializes circular/BigInt state safely', async () => {
      let resolvePending;
      const { mockWin, mockDoc } = setupSurgicalEnv({
        config: { expanded: true, activeTab: 'network' },
        fetch: () => new Promise(resolve => {
          resolvePending = () => resolve({
            status: 200,
            headers: new Map([['content-type', 'application/json']]),
            clone: () => ({ text: async () => '{"ok":true}' })
          });
        })
      });

      const bar = mockDoc.querySelector('#d-debugbar');
      const reqPromise = mockWin.fetch('/api/slow');
      assert.equal(mockDoc.querySelectorAll('.dbar-net-card').length, 1);

      const clearBtn = mockDoc.querySelector('[data-cmd="clear-net"]');
      bar.onclick({ target: clearBtn });
      assert.equal(mockDoc.querySelectorAll('.dbar-net-card').length, 0);

      resolvePending();
      await reqPromise;
      assert.equal(mockDoc.querySelectorAll('.dbar-net-card').length, 0, 'cleared fetch must not re-append zombie card');

      const shared = { tag: 'x' };
      const circular = { step: 1n, a: shared, b: shared };
      circular.self = circular;
      const consoleTabBtn = mockDoc.querySelector('[data-debugbartab="console"]');
      bar.onclick({ target: consoleTabBtn });
      mockWin.console.log(circular);
      const consoleHtml = bar.innerHTML;
      assert.ok(consoleHtml.includes('[circular]') || consoleHtml.includes('[Circular]'));
      assert.ok(consoleHtml.includes('"1"') || consoleHtml.includes('1n'));
      assert.equal((consoleHtml.match(/(?:"|&quot;)x(?:"|&quot;)/g)?.length || 0) >= 2, true, 'shared non circular objects must render normally');

      const panel = mockDoc.querySelector('.dbar-panel');
      panel.scrollTop = 120;
      const netTabBtn = mockDoc.querySelector('[data-debugbartab="network"]');
      bar.onclick({ target: netTabBtn });
      assert.equal(panel.scrollTop, 0, 'switching tabs must reset panel scrollTop');
    });
  });
});