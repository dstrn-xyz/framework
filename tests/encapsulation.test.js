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
import Model from '../core/database/Model.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import Session from '../core/session/Session.js';
import App from '../core/App.js';
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';
import Router from '../core/http/Router.js';
import SocketRouter from '../core/socket/SocketRouter.js';
import Scheduler from '../core/queue/Scheduler.js';
import Storage from '../core/storage/Storage.js';
import Config from '../core/support/Config.js';
import { withGlobalTxContext } from '../core/support/InternalHelpers.js';
import { updateAppState } from '../core/support/AppState.js';
import { SYM_REQUEST_STATE } from '../core/http/RequestState.js';
import { SYM_RESPONSE_STATE, SYM_MARK_SENT, SYM_FLUSH_PENDING } from '../core/http/ResponseState.js';
import { SYM_ROUTER_STATE } from '../core/http/RouterState.js';
import { SYM_MODEL_CLASS_STATE } from '../core/database/ModelState.js';
import ViewCompiler from '../core/views/ViewCompiler.js';
import { appBridge, clearActiveApp, getActiveApp, getQueryFlags, reqBridge, setActiveApp } from './_internals.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function assertNoUnderscoreOwnKeys(obj, label) {
  const keys = Reflect.ownKeys(obj).filter(k => typeof k === 'string' && k.startsWith('_'));
  assert.deepEqual(keys, [], `${label} must not expose underscore-prefixed own keys`);
}

describe('framework internal state encapsulation', () => {
  it('hides internal Model fields from external reads and reflection', () => {
    class EncapUser extends Model {
      static table = 'users';
      static fillable = ['name'];
    }
    const user = new EncapUser({ name: 'alice' });

    assert.equal(user._relations, undefined);
    assert.equal(user._attributes, undefined);
    assert.equal(user._persisted, undefined);
    assert.equal(user._db, undefined);
    assert.equal(EncapUser._db, undefined);
    assertNoUnderscoreOwnKeys(user, 'Model instance');
    assertNoUnderscoreOwnKeys(EncapUser, 'Model class');
  });

  it('hides internal Request, Response, and Session fields', () => {
    const req = new Request({ url: '/hello', method: 'GET', headers: {} });
    assert.equal(req._req, undefined);
    assert.equal(req._app, undefined);
    assert.equal(req._route, undefined);
    assertNoUnderscoreOwnKeys(req, 'Request');

    const res = new Response({ setHeader() {}, end() {} }, null, req);
    assert.equal(res._res, undefined);
    assert.equal(res._req, undefined);
    assert.equal(res._sent, undefined);
    assert.equal(res.raw, undefined);
    assertNoUnderscoreOwnKeys(res, 'Response');

    for (const [prop, val] of [
      ['headers', {}],
      ['ip', '127.0.0.1'],
      ['isNative', true],
      ['isSPA', true],
      ['isAjax', true],
      ['query', {}],
      ['cookies', {}],
      ['page', 2],
      ['socket', {}],
      ['trackingId', 'track-1'],
      ['session', {}],
      ['app', {}]
    ]) {
      assert.throws(() => { req[prop] = val; }, (err) => err instanceof DiagnosticError && err.isDiagnostic === true);
    }

    const fresh = new Request({ url: '/hello', method: 'GET', headers: {} });
    fresh.res = { send() {} };
    assert.throws(() => { fresh.res = { send() {} }; }, (err) => err instanceof DiagnosticError && err.isDiagnostic === true);

    const router = new Router();
    assert.equal(router.routes, undefined);
    assert.equal(router.staticRoutes, undefined);
    assert.equal(router.namedRoutes, undefined);
    assert.equal(router.routeTrie, undefined);
    assert.equal(router.hasDomainOrPortRoutes, undefined);
    assert.equal(router.fallbackRouter, undefined);
    assert.equal(router.currentPrefix, undefined);
    assert.throws(() => { router.app = {}; }, (err) => err instanceof DiagnosticError && err.isDiagnostic === true);

    const session = new Session({ get: async () => ({}) }, { secret: 'test-secret' });
    assert.equal(session._sessionData, undefined);
    assert.equal(session._sid, undefined);
    assertNoUnderscoreOwnKeys(session, 'Session');
  });

  it('hides internal App fields and globalThis.__dframework_app', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-encap-'));
    try {
      const app = new App({ rootDir: tmpDir });
      assert.equal(app._router, undefined);
      assert.equal(app._db, undefined);
      assert.equal(app._server, undefined);
      assert.equal(globalThis.__dframework_app, undefined);
      for (const prop of ['router', 'socketRouter', 'views', 'errorHandler', 'sessionStore', 'mail', 'tracker', 'models', 'db', 'queue', 'logger']) {
        assert.throws(() => { app[prop] = {}; }, (err) => err instanceof DiagnosticError && err.isDiagnostic === true);
      }
      assertNoUnderscoreOwnKeys(app, 'App');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('hides mutable runtime state on socket router, scheduler and storage', () => {
    const socketRouter = new SocketRouter({});
    for (const prop of ['events', 'wss', 'clients', 'currentMiddleware']) {
      assert.equal(socketRouter[prop], undefined, `SocketRouter.${prop} must not be public`);
    }

    const scheduler = new Scheduler(null, {});
    for (const prop of ['tasks', 'timers', 'started', 'stopped', 'commandsPath', 'options']) {
      assert.equal(scheduler[prop], undefined, `Scheduler.${prop} must not be public`);
    }

    for (const prop of ['disks', 'symlinkChecked', 'basePath']) {
      assert.equal(Storage[prop], undefined, `Storage.${prop} must not be public`);
    }
  });

  it('does not leak __dSPA_SCOPES, __dbar_*, or _dc_* globals on window or elements', () => {
    const dstrnCode = fs.readFileSync(path.join(__dirname, '../core/js/dstrn.js'), 'utf8');
    const debugbarCode = fs.readFileSync(path.join(__dirname, '../core/js/debugbar.js'), 'utf8');

    const listeners = {};
    const win = {
      location: { href: 'http://localhost/', origin: 'http://localhost', pathname: '/' },
      addEventListener: (t, cb) => { (listeners[t] ||= []).push(cb); },
      removeEventListener: () => {},
      dispatchEvent: (ev) => { (listeners[ev?.type] || []).forEach(fn => fn(ev)); return true; },
      localStorage: { getItem: () => null, setItem: () => {} },
      console: { log() {}, info() {}, warn() {}, error() {} },
      performance: { now: () => 0, getEntriesByType: () => [] },
      setTimeout: global.setTimeout,
      clearTimeout: global.clearTimeout,
      setInterval: global.setInterval,
      clearInterval: global.clearInterval,
      requestAnimationFrame: () => 0,
      cancelAnimationFrame: () => {},
      DOMParser: class { parseFromString() { return { body: { firstChild: null }, querySelector: () => null, querySelectorAll: () => [] }; } },
      MutationObserver: class { observe() {} disconnect() {} },
      customElements: { define() {}, get: () => null },
      dSPA: {}
    };
    const makeStubEl = (tag) => ({
      tagName: String(tag || 'DIV').toUpperCase(),
      nodeType: 1,
      style: {},
      dataset: {},
      childNodes: [],
      children: [],
      classList: { add() {}, remove() {}, contains: () => false },
      setAttribute() {},
      getAttribute: () => null,
      removeAttribute() {},
      addEventListener() {},
      removeEventListener() {},
      appendChild(c) { this.childNodes.push(c); return c; },
      replaceChildren() {},
      querySelector: () => null,
      querySelectorAll: () => []
    });
    const doc = {
      head: makeStubEl('HEAD'),
      body: makeStubEl('BODY'),
      documentElement: makeStubEl('HTML'),
      readyState: 'complete',
      createElement: (t) => makeStubEl(t),
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
      contains: () => true
    };

    const prevEventTarget = global.EventTarget;
    global.EventTarget = class { addEventListener() {} removeEventListener() {} };
    try {
      new Function('window', 'document', '__DF_DEBUG__', 'MutationObserver', 'DOMParser', 'customElements', 'Event', 'HTMLElement', dstrnCode)(
        win, doc, true, win.MutationObserver, win.DOMParser, win.customElements, class {}, class {}
      );
      new Function('window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', debugbarCode)(
        win, doc, () => 0, () => {}, win.performance, () => 0, () => {}, () => 0, () => {}
      );
    } finally {
      global.EventTarget = prevEventTarget;
    }

    assert.equal(win.__dSPA_SCOPES, undefined);
    assert.equal(win.__dbar_utils, undefined);
    assert.equal(win.__dbar_store, undefined);
    assert.equal(win.__dbar_ui, undefined);
    assert.equal(win.__dbar_reportError, undefined);
    assert.equal(win.__dbar_viewMaps, undefined);
    assert.equal(doc.body.__dspa_scope, undefined);
  });

  it('keeps appBridge safe under plain tx context objects and resets cloned request caches', async () => {
    const prevApp = getActiveApp();
    clearActiveApp();
    try {
      await withGlobalTxContext({ fake: true }, {}, async () => {
        const current = getActiveApp();
        assert.equal(appBridge.isDebugEnabled(current), false);
        assert.equal(appBridge.isClosed(current), true);
        assert.doesNotThrow(() => Config.register('encap_test_ns', { ok: true }));
        assert.doesNotThrow(() => Config.register('encap_test_ns', { ok: true }));
      });
    } finally {
      if (prevApp) setActiveApp(prevApp);
      else clearActiveApp();
    }

    const srcReq = new Request({ url: '/ws', method: 'GET', headers: {} });
    const srcCold = reqBridge.ensureCold(srcReq);
    srcCold.dbQueryCache = new Map([['k', { rows: [] }]]);
    srcCold.queryBatcher = { active: true };

    const clonedReq = new Request(null, null);
    assert.doesNotThrow(() => reqBridge.cloneCold(null, clonedReq));
    reqBridge.cloneCold(srcReq, clonedReq);
    const clonedCold = reqBridge.getCold(clonedReq);
    assert.equal(clonedCold.dbQueryCache, null);
    assert.equal(clonedCold.queryBatcher, null);
  });

  it('keeps internal query flags private and avoids async allocations on clean route settlement', () => {
    assert.equal(getQueryFlags({ _skipBatch: true }), null);

    const req = new Request({ url: '/fast', method: 'GET', headers: {} });
    assert.equal(reqBridge.getCold(req), null);
  });

  it('exposes no internal seam on framework classes', () => {
    for (const [label, cls] of [
      ['Request', Request],
      ['Response', Response],
      ['Model', Model],
      ['Scheduler', Scheduler],
      ['ViewCompiler', ViewCompiler],
      ['SocketRouter', SocketRouter],
      ['Session', Session]
    ]) {
      assert.equal(cls.internal, undefined, `${label} must not expose an internal seam`);
      assert.equal(Object.hasOwn(cls, 'internal'), false, `${label} must not own an internal seam`);
    }
  });

  it('refuses to patch state on unregistered app-like objects', () => {
    const fake = {};
    assert.equal(updateAppState(fake, { db: { fake: true } }), false);
    assert.equal(fake.db, undefined);
  });

  it('exposes no internal state through reflection', () => {
    const req = new Request({ url: '/reflect', method: 'GET', headers: {} });
    const res = new Response(null, null, req);
    const router = new Router();

    assert.deepEqual(Object.getOwnPropertySymbols(req), [], 'Request carries no own state symbol');
    assert.deepEqual(Object.getOwnPropertySymbols(Request.prototype), [SYM_REQUEST_STATE], 'Request prototype carries only its state accessor');
    assert.deepEqual(Object.getOwnPropertySymbols(Response.prototype), [SYM_RESPONSE_STATE, SYM_MARK_SENT, SYM_FLUSH_PENDING], 'Response prototype carries only its state accessor and symbol delegators');
    assert.deepEqual(Object.getOwnPropertySymbols(res), [], 'Response carries no own state symbol');
    assert.deepEqual(Object.getOwnPropertySymbols(Router.prototype), [], 'Router must not carry symbol state');
    assert.deepEqual(Object.getOwnPropertySymbols(router), [SYM_ROUTER_STATE], 'Router carries only its non enumerable state symbol');
    assert.deepEqual(Object.getOwnPropertySymbols(Model), [SYM_MODEL_CLASS_STATE], 'Model carries only its class state record');

    for (const [obj, sym, label] of [
      [req, SYM_REQUEST_STATE, 'Request'],
      [res, SYM_RESPONSE_STATE, 'Response'],
      [router, SYM_ROUTER_STATE, 'Router']
    ]) {
      assert.equal(Object.getOwnPropertySymbols({ ...obj }).includes(sym), false, `${label} spread must not copy state`);
    }

    const reqDesc = Object.getOwnPropertyDescriptor(Request.prototype, SYM_REQUEST_STATE);
    assert.equal(reqDesc.enumerable, false, 'Request state accessor must be non enumerable');
    assert.equal(typeof reqDesc.get, 'function', 'Request state must be prototype accessor backed');
    assert.equal(Object.getOwnPropertyDescriptor(req, SYM_REQUEST_STATE), undefined, 'Request instance must not own a state symbol property');

    const routerDesc = Object.getOwnPropertyDescriptor(router, SYM_ROUTER_STATE);
    assert.equal(routerDesc.enumerable, false, 'Router state symbol must be non enumerable');
    assert.equal(routerDesc.writable, false, 'Router state binding must be immutable');
  });
});
