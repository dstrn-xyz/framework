/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { substitutePlugins } from '../core/native/PluginInjector.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const stubPath = path.join(__dirname, '../core/js/native.js');
const rawStub = fs.readFileSync(stubPath, 'utf8');
const bundledStub = substitutePlugins(rawStub, null);

function mockEnv({ window: winOverrides, pluginsRoot } = {}) {
  const overrides = winOverrides || {};
  const win = {
    App: {},
    __DSTRN_NATIVE_METHODS__: {},
    __DF_DEBUG__: true,
    logCalls: [],
    localStorage: {
      _data: {},
      getItem: (k) => win.localStorage._data[k] || null,
      setItem: (k, v) => { win.localStorage._data[k] = v; },
      removeItem: (k) => { delete win.localStorage._data[k]; },
    },
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    navigator: { userAgent: 'Mozilla/5.0 Test', platform: 'MacIntel' },
    crypto: { getRandomValues: (arr) => { for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256); return arr; }, subtle: undefined },
    Notification: undefined, Audio: undefined,
    setTimeout, clearTimeout,
    ...overrides,
  };
  win.console = { log: (...args) => win.logCalls.push(args.join(' ')), error: () => {} };
  global.window = win;
  global.console = win.console;
  global.__DF_DEBUG__ = true;
  global.localStorage = win.localStorage;
  global.atob = win.atob;
  global.btoa = win.btoa;

  const src = substitutePlugins(rawStub, pluginsRoot);
  const fn = new Function('window', 'console', src);
  fn(win, win.console);
  return win;
}

describe('web entry core/js/native.js', () => {
  let win;
  beforeEach(() => { win = mockEnv(); });
  afterEach(() => {
    delete global.window;
    delete global.console;
    delete global.__DF_DEBUG__;
    delete global.localStorage;
    delete global.atob;
    delete global.btoa;
  });

  it('declares single dNative root with call/on/register', () => {
    assert.ok(win.dNative);
    assert.strictEqual(typeof win.dNative.call, 'function');
    assert.strictEqual(typeof win.dNative.on, 'function');
    assert.strictEqual(typeof win.dNative.register, 'function');
  });

  it('logs runtime initialized (web) in debug mode', () => {
    assert.ok(win.logCalls.some((s) => /runtime initialized \(web\)/.test(s)));
  });

  it('exposes every core plugin as a method-bearing module', () => {
    for (const name of ['auth', 'device', 'storage', 'crypto', 'audio', 'notifications', 'haptics']) {
      assert.ok(win.dNative[name], `missing dNative.${name}`);
    }
  });

  it('storage.set/get/remove run the js impl against localStorage on web', async () => {
    assert.strictEqual(await win.dNative.storage.set('k', 'v'), true);
    assert.strictEqual(await win.dNative.storage.get('k'), 'v');
    assert.strictEqual(await win.dNative.storage.remove('k'), true);
    assert.strictEqual(await win.dNative.storage.get('k'), null);
  });

  it('device.name/model/platform run js impl returning web values', async () => {
    assert.strictEqual(await win.dNative.device.name(), 'Mozilla/5.0 Test');
    assert.strictEqual(await win.dNative.device.model(), 'MacIntel');
    assert.strictEqual(await win.dNative.device.platform(), 'web');
  });

  it('auth session cycle works on web', async () => {
    assert.strictEqual(await win.dNative.auth.setSession('sid'), true);
    assert.strictEqual(await win.dNative.auth.getSession(), 'sid');
    assert.strictEqual(await win.dNative.auth.clearSession(), true);
    assert.strictEqual(await win.dNative.auth.getSession(), null);
  });

  it('register builds a new module', async () => {
    win.dNative.register('myplugin', { ping: () => 'pong' });
    assert.strictEqual(typeof win.dNative.myplugin.ping, 'function');
    assert.strictEqual(await win.dNative.myplugin.ping(), 'pong');
  });

  it('register refuses to overwrite existing module', () => {
    assert.throws(
      () => win.dNative.register('audio', { foo: () => 1 }),
      /already registered/,
    );
  });

  it('register refuses duplicate', () => {
    win.dNative.register('myplugin', { foo: () => 1 });
    assert.throws(
      () => win.dNative.register('myplugin', { bar: () => 2 }),
      /already registered/,
    );
  });

  it('register refuses empty name', () => {
    assert.throws(() => win.dNative.register('', {}), /requires a string name/);
  });

  it('idempotent load does not redefine dNative', () => {
    const first = win.dNative;
    const fn = new Function('window', 'console', bundledStub);
    fn(win, win.console);
    assert.strictEqual(win.dNative, first);
  });

  it('parallels the webview bridge: __dstrn_install_plugins works for new outside plugins', async () => {
    win.__dstrn_install_plugins({ myplugin: { ping: () => 'pong2' } });
    assert.strictEqual(await win.dNative.myplugin.ping(), 'pong2');
  });

  it('user plugin merges with core plugins via substitutePlugins', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-stub-'));
    try {
      const userRoot = path.join(tmp, 'plugins');
      fs.mkdirSync(path.join(userRoot, 'myextplugin'), { recursive: true });
      fs.writeFileSync(path.join(userRoot, 'myextplugin', 'index.js'), 'return { hi: function () { return "hi"; } };');

      const w = mockEnv({ pluginsRoot: userRoot });
      assert.strictEqual(await w.dNative.myextplugin.hi(), 'hi');
      assert.ok(w.dNative.storage, 'core plugins still available alongside user plugins');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
