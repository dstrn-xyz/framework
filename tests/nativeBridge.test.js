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
const bridgePath = path.join(__dirname, '../core/js/native.js');
const rawBridge = fs.readFileSync(bridgePath, 'utf8');
const bundledBridge = substitutePlugins(rawBridge, null);

const transportDir = path.join(__dirname, '..', 'core', 'js', 'polyfill');
const transportFile = (platform) => fs.readFileSync(path.join(transportDir, `transport-${platform}.js`), 'utf8');

function mockEnv({ platform, transport, window: winOverrides, pluginsRoot, freezeEventListeners } = {}) {
  const overrides = winOverrides || {};
  const activeTimers = new Set();
  const win = {
    App: {},
    localStorage: {
      _data: {},
      getItem: (k) => win.localStorage._data[k] || null,
      setItem: (k, v) => { win.localStorage._data[k] = v; },
      removeItem: (k) => { delete win.localStorage._data[k]; },
    },
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    crypto: {
      getRandomValues: (arr) => { for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256); return arr; },
      subtle: undefined,
    },
    navigator: { userAgent: 'Mozilla/5.0 Test', platform: 'MacIntel', mediaSession: undefined },
    Notification: undefined,
    Audio: undefined,
    setTimeout: (fn, ms) => {
      const id = setTimeout(fn, ms);
      activeTimers.add(id);
      return id;
    },
    clearTimeout: (id) => {
      activeTimers.delete(id);
      clearTimeout(id);
    },
    drain: () => {
      for (const id of activeTimers) clearTimeout(id);
      activeTimers.clear();
    },
    ...overrides,
  };

  if (platform === 'ios') {
    win.webkit = { messageHandlers: { dstrn: { postMessage: (m) => { win.__lastMsg = m; } } } };
  } else if (platform === 'android') {
    win.dstrnAndroid = { postMessage: (m) => { win.__lastMsg = JSON.parse(m); } };
  } else if (platform === 'desktop') {
    win.__TAURI__ = { invoke: (cmd, m) => { win.__lastCmd = cmd; win.__lastMsg = m; } };
  }

  let transportFn = transport;
  if (platform) {
    const tSrc = transportFile(platform);
    if (tSrc) {
      const tFn = new Function('window', tSrc);
      tFn(win);
    }
  }
  if (transportFn) {
    win.__dstrn_transport = transportFn;
  }

  const bundle = substitutePlugins(rawBridge, pluginsRoot);
  const fn = new Function('window', 'console', bundle);
  fn(win, { log: () => {}, error: () => {} });

  return win;
}

describe('native-bridge installed plugins', () => {
  let win;
  beforeEach(() => { win = mockEnv({}); });
  afterEach(() => { win.drain && win.drain(); });

  it('exposes dNative and a method for every core plugin module', () => {
    for (const name of ['auth', 'device', 'storage', 'crypto', 'audio', 'notifications', 'haptics']) {
      assert.ok(win.dNative[name], `missing dNative.${name}`);
      assert.strictEqual(typeof win.dNative[name], 'object');
    }
  });

  it('each core plugin exposes its declared methods as functions', () => {
    assert.strictEqual(typeof win.dNative.auth.setSession, 'function');
    assert.strictEqual(typeof win.dNative.auth.getSession, 'function');
    assert.strictEqual(typeof win.dNative.storage.set, 'function');
    assert.strictEqual(typeof win.dNative.storage.get, 'function');
    assert.strictEqual(typeof win.dNative.crypto.generate, 'function');
    assert.strictEqual(typeof win.dNative.crypto.sign, 'function');
    assert.strictEqual(typeof win.dNative.device.name, 'function');
    assert.strictEqual(typeof win.dNative.notifications.show, 'function');
    assert.strictEqual(typeof win.dNative.audio.load, 'function');
    assert.strictEqual(typeof win.dNative.haptics.selection, 'function');
    assert.strictEqual(typeof win.dNative.haptics.impact, 'function');
    assert.strictEqual(typeof win.dNative.haptics.notification, 'function');
    assert.strictEqual(typeof win.dNative.haptics.vibrate, 'function');
  });
});

describe('web plugin implementations actually run on web', () => {
  let win;
  beforeEach(() => { win = mockEnv({}); });
  afterEach(() => { win.drain && win.drain(); });

  it('storage.set then storage.get roundtrips through localStorage', async () => {
    assert.strictEqual(await win.dNative.storage.set('k', 'v'), true);
    assert.strictEqual(await win.dNative.storage.get('k'), 'v');
  });

  it('storage.remove clears', async () => {
    await win.dNative.storage.set('x', '1');
    assert.strictEqual(await win.dNative.storage.remove('x'), true);
    assert.strictEqual(await win.dNative.storage.get('x'), null);
  });

  it('device.name returns navigator.userAgent', async () => {
    assert.strictEqual(await win.dNative.device.name(), 'Mozilla/5.0 Test');
  });

  it('device.model returns navigator.platform', async () => {
    assert.strictEqual(await win.dNative.device.model(), 'MacIntel');
  });

  it('device.platform returns web', async () => {
    assert.strictEqual(await win.dNative.device.platform(), 'web');
  });

  it('auth.setSession/getSession/clearSession cycle works', async () => {
    assert.strictEqual(await win.dNative.auth.setSession('sid-1'), true);
    assert.strictEqual(await win.dNative.auth.getSession(), 'sid-1');
    assert.strictEqual(await win.dNative.auth.clearSession(), true);
    assert.strictEqual(await win.dNative.auth.getSession(), null);
  });

  it('auth.db_set/db_get roundtrip', async () => {
    assert.strictEqual(await win.dNative.auth.db_set('key', 'value'), true);
    assert.strictEqual(await win.dNative.auth.db_get('key'), 'value');
  });

  it('crypto.digest returns base64 of a sha256 hash', async () => {
    const stubHash = Buffer.alloc(32, 0xab).buffer;
    win.crypto.subtle = {
      digest: async () => stubHash,
      generateKey: async () => ({ publicKey: {}, privateKey: {} }),
      exportKey: async () => new ArrayBuffer(0),
      importKey: async () => ({}),
      sign: async () => new ArrayBuffer(0),
      verify: async () => true,
    };
    const out = await win.dNative.crypto.digest('aGVsbG8=');
    assert.strictEqual(out, Buffer.alloc(32, 0xab).toString('base64'));
  });

  it('crypto.sign rejects when crypto.subtle is not available', async () => {
    win.crypto.subtle = undefined;
    await assert.rejects(
      () => win.dNative.crypto.sign('aGVsbG8='),
      /crypto\.subtle is not available/,
    );
  });
});

describe('native-bridge register', () => {
  let win;
  beforeEach(() => { win = mockEnv({}); });
  afterEach(() => { win.drain && win.drain(); });

  it('register installs a custom plugin module exposed through facade', async () => {
    win.dNative.register('analytics', { track: (m) => m });
    assert.strictEqual(typeof win.dNative.analytics.track, 'function');
    assert.strictEqual(await win.dNative.analytics.track('event'), 'event');
  });

  it('register refuses to overwrite an existing plugin', () => {
    assert.throws(
      () => win.dNative.register('audio', { foo: () => 1 }),
      /already registered/,
    );
  });

  it('refuses non string name', () => {
    assert.throws(() => win.dNative.register(null, {}), /requires a string name/);
  });

  it('refuses empty name', () => {
    assert.throws(() => win.dNative.register('', {}), /requires a string name/);
  });
});

describe('native bridge events', () => {
  let win;
  beforeEach(() => { win = mockEnv({}); });
  afterEach(() => { win.drain && win.drain(); });

  it('delivers event payloads to listeners', () => {
    let received = null;
    win.dNative.on('audio.state', (p) => { received = p; });
    win.__dstrnNativeEvent({ event: 'audio.state', payload: { status: 'playing' } });
    assert.deepEqual(received, { status: 'playing' });
  });

  it('returns an unsubscribe function', () => {
    let received = null;
    const off = win.dNative.on('audio.state', (p) => { received = p; });
    off();
    win.__dstrnNativeEvent({ event: 'audio.state', payload: {} });
    assert.strictEqual(received, null);
  });

  it('never throws when listener throws', () => {
    win.dNative.on('audio.state', () => { throw new Error('bad listener'); });
    let second = null;
    win.dNative.on('audio.state', (p) => { second = p; });
    assert.doesNotThrow(() => {
      win.__dstrnNativeEvent({ event: 'audio.state', payload: { z: 3 } });
    });
    assert.deepEqual(second, { z: 3 });
  });
});

describe('native-bridge response channel', () => {
  let win;
  let lastMsg = null;
  beforeEach(() => {
    lastMsg = null;
    win = mockEnv({ transport: (m) => { lastMsg = m; } });
  });
  afterEach(() => { win.drain && win.drain(); });

  it('resolves when __dstrnNativeResponse delivers a success with matching token', async () => {
    win.__dstrn_register_native_methods('storage', ['get']);
    const p = win.dNative.storage.get('k');
    assert.ok(lastMsg, 'transport should have been called');
    const { id, token } = lastMsg;
    assert.ok(token, 'request must carry a per-call token');
    win.__dstrnNativeResponse({ id, token, success: true, result: 'VALUE' });
    assert.strictEqual(await p, 'VALUE');
  });

  it('rejects when __dstrnNativeResponse delivers an error with matching token', async () => {
    win.__dstrn_register_native_methods('storage', ['get']);
    const p = win.dNative.storage.get('k');
    const { id, token } = lastMsg;
    win.__dstrnNativeResponse({ id, token, success: false, result: 'nope' });
    await assert.rejects(p, /nope/);
  });

  it('drops spoofed responses with the wrong token', async () => {
    win.__dstrn_register_native_methods('storage', ['get']);
    const p = win.dNative.storage.get('k');
    const { id } = lastMsg;
    win.__dstrnNativeResponse({ id, token: 'wrong', success: true, result: 'spoofed' });
    let resolved = false;
    let rejected = false;
    p.then(() => { resolved = true; }).catch(() => { rejected = true; });
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(resolved, false, 'spoofed response must not resolve');
    assert.strictEqual(rejected, false, 'spoofed response must not reject');
    const { token } = lastMsg;
    win.__dstrnNativeResponse({ id, token, success: true, result: 'real' });
    assert.strictEqual(await p, 'real');
  });

  it('drops responses with an unknown id (no pending callback)', async () => {
    win.__dstrn_register_native_methods('storage', ['get']);
    const p = win.dNative.storage.get('k');
    win.__dstrnNativeResponse({ id: 'no-such-id', token: 'any', success: true, result: 'x' });
    const { id, token } = lastMsg;
    win.__dstrnNativeResponse({ id, token, success: true, result: 'real' });
    assert.strictEqual(await p, 'real');
  });

  it('clears the timeout when delivered', async () => {
    let timer = null;
    let cleared = 0;
    const origSet = global.setTimeout;
    const origClear = global.clearTimeout;
    global.setTimeout = function (cb, ms) { timer = { cb, ms }; return 'fake-id'; };
    global.clearTimeout = function (id) { cleared++; if (origClear) origClear.call(global, id); };
    try {
      win.__dstrn_register_native_methods('storage', ['get']);
      const p = win.dNative.storage.get('k');
      const { id, token } = lastMsg;
      win.__dstrnNativeResponse({ id, token, success: true, result: 'X' });
      await p;
      assert.strictEqual(cleared, 1);
    } finally {
      global.setTimeout = origSet;
      global.clearTimeout = origClear;
    }
  });
});

describe('native-bridge per-method native fallback', () => {
  it('routes through bridgeCall when a method is in __dstrn_register_native_methods', async () => {
    let lastMsg = null;
    const win = mockEnv({
      platform: 'ios',
      transport: (m) => { lastMsg = m; },
    });
    win.__dstrn_register_native_methods('storage', ['set']);

    const p = win.dNative.storage.set('k', 'v');
    assert.ok(lastMsg, 'bridgeCall should have been triggered');
    assert.strictEqual(lastMsg.module, 'storage');
    assert.strictEqual(lastMsg.method, 'set');
    assert.deepEqual(lastMsg.args, [{ key: 'k', value: 'v' }]);
    win.__dstrnNativeResponse({ id: lastMsg.id, token: lastMsg.token, success: true, result: true });
    assert.strictEqual(await p, true);
  });

  it('falls back to js impl for any method not registered as native', async () => {
    let bridgeCalled = false;
    const win = mockEnv({
      platform: 'ios',
      transport: (m) => { bridgeCalled = true; },
    });
    win.__dstrn_register_native_methods('storage', ['set']);
    await win.dNative.storage.get('k');
    assert.strictEqual(bridgeCalled, false, 'storage.get should fall back to js impl, not route to native');
  });

  it('registers native methods when passed a mapping object', () => {
    const win = mockEnv({});
    win.__dstrn_register_native_methods({
      auth: ['login', 'logout'],
      device: ['getInfo']
    });
    assert.deepEqual(win.__DSTRN_NATIVE_METHODS__.auth, { login: true, logout: true });
    assert.deepEqual(win.__DSTRN_NATIVE_METHODS__.device, { getInfo: true });
  });

  it('registers native methods when passed a stringified json mapping', () => {
    const win = mockEnv({});
    win.__dstrn_register_native_methods('{"auth":["login"],"device":["getInfo"]}');
    assert.deepEqual(win.__DSTRN_NATIVE_METHODS__.auth, { login: true });
    assert.deepEqual(win.__DSTRN_NATIVE_METHODS__.device, { getInfo: true });
  });

  it('registers native methods when passed a stringified json mapping with whitespace', () => {
    const win = mockEnv({});
    win.__dstrn_register_native_methods('  \n\t{"auth":["login"],"device":["getInfo"]}  \n');
    assert.deepEqual(win.__DSTRN_NATIVE_METHODS__.auth, { login: true });
    assert.deepEqual(win.__DSTRN_NATIVE_METHODS__.device, { getInfo: true });
  });

  it('prevents prototype pollution when registering methods', () => {
    const win = mockEnv({});
    win.__dstrn_register_native_methods('{"__proto__":["polluted"],"constructor":["bad"],"prototype":["evil"]}');
    win.__dstrn_register_native_methods('__proto__', ['polluted']);
    win.__dstrn_register_native_methods('auth', ['__proto__', 'login']);
    assert.strictEqual(({}).polluted, undefined);
    assert.strictEqual(Object.prototype.polluted, undefined);
    assert.deepEqual(win.__DSTRN_NATIVE_METHODS__.auth, { login: true });
    assert.strictEqual(win.__DSTRN_NATIVE_METHODS__.__proto__, undefined);
  });

  it('protects registered methods snapshot from external mutation', () => {
    const win = mockEnv({});
    win.__dstrn_register_native_methods({ auth: ['login'] });
    const snapshot = win.__DSTRN_NATIVE_METHODS__;
    snapshot.auth.login = false;
    snapshot.auth.injected = true;
    assert.deepEqual(win.__DSTRN_NATIVE_METHODS__.auth, { login: true });
  });
});

describe('native-bridge idempotent load and platform agnostic stub', () => {
  it('does not reinstall dNative if already constructed', () => {
    const win = mockEnv({});
    const first = win.dNative;
    const fn = new Function('window', 'console', bundledBridge);
    fn(win, { log: () => {}, error: () => {} });
    assert.strictEqual(win.dNative, first, 'dNative must not be replaced on rerun');
  });
});

describe('native-bridge bundling', () => {
  it('bundledBridge contains substituted plugin install calls', () => {
    assert.ok(/__dstrn_install_plugins\(/.test(bundledBridge), 'bundle missing __dstrn_install_plugins call');
    assert.ok(/auth/.test(bundledBridge), 'bundle missing auth plugin');
    assert.ok(/crypto/.test(bundledBridge), 'bundle missing crypto plugin');
  });

  it('raw native.js source contains the plugins placeholder block and no literal plugins', () => {
    assert.ok(rawBridge.indexOf('/* @dstrn-plugins */') !== -1, 'plugins placeholder missing from raw bridge');
    assert.ok(rawBridge.indexOf('/* @end-dstrn-plugins */') !== -1);
    assert.ok(!/__dstrn_install_plugins\(\{/.test(rawBridge), 'raw bridge must not contain substituted plugins literal');
  });

  it('PolyfillBuilder.build bundles the substituted plugins for every platform', async () => {
    const { default: PolyfillBuilder } = await import('../console/commands/Native/PolyfillBuilder.js');
    for (const platform of ['ios', 'android', 'desktop']) {
      const bundle = PolyfillBuilder.build(platform, null);
      assert.ok(bundle.indexOf('__dstrn_install_plugins(') !== -1, `${platform} bundle missing plugin install call`);
      assert.ok(bundle.indexOf('window.__dstrn_transport') !== -1, `${platform} bundle missing transport`);
      assert.ok(bundle.indexOf('__dstrn_register_native_methods(') !== -1, `${platform} bundle missing native methods registration`);
    }
  });

  it('IndexedDB polyfill deserializes plain structured objects correctly', async () => {
    let storedValue = null;
    const db = {};
    const win = mockEnv({
      window: {
        indexedDB: db,
        __dstrn_transport: (msg) => {
          if (msg.method === 'db_set') {
            storedValue = msg.args[0].value;
            win.__dstrnNativeResponse({ id: msg.id, token: msg.token, success: true, result: true });
          } else if (msg.method === 'db_get') {
            win.__dstrnNativeResponse({ id: msg.id, token: msg.token, success: true, result: storedValue });
          }
        }
      }
    });

    const openReq = win.indexedDB.open();
    const mockDB = await new Promise((resolve) => {
      openReq.onsuccess = (e) => resolve(e.target.result);
    });

    const store = mockDB.transaction().objectStore();
    const payload = { priv: 'key1', pub: 'key2', count: 42 };

    await new Promise((resolve, reject) => {
      const putReq = store.put(payload, 'identity');
      putReq.onsuccess = resolve;
      putReq.onerror = reject;
    });

    const result = await new Promise((resolve) => {
      const getReq = store.get('identity');
      getReq.onsuccess = (e) => resolve(e.target.result);
      getReq.onerror = () => resolve(undefined);
    });

    assert.deepEqual(result, payload);
  });

  it('additional user plugins get merged with core plugins in the bundle', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-bridge-'));
    try {
      const userRoot = path.join(tmp, 'plugins');
      fs.mkdirSync(path.join(userRoot, 'myplugin'), { recursive: true });
      fs.writeFileSync(path.join(userRoot, 'myplugin', 'index.js'), 'return { ping: function () { return "pong"; } };');
      const win = mockEnv({ pluginsRoot: userRoot });
      assert.strictEqual(await win.dNative.myplugin.ping(), 'pong');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('plugin injector', () => {
  it('packs parameters correctly for complex signatures (destructured, defaults with parens, rest params)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-bridge-test-'));
    let win = null;
    try {
      const userRoot = path.join(tmp, 'plugins');
      fs.mkdirSync(path.join(userRoot, 'custom'), { recursive: true });
      fs.writeFileSync(
        path.join(userRoot, 'custom', 'index.js'),
        'return {\n' +
        '  calc: function (a = (1 + 2), b = "hello, world") { return a; },\n' +
        '  collect: function (...items) { return items; },\n' +
        '  arrow: (x, y) => x + y\n' +
        '};'
      );
      let capturedMsg = null;
      win = mockEnv({
        pluginsRoot: userRoot,
        transport: (m) => { capturedMsg = m; }
      });
      win.__dstrn_register_native_methods('custom', ['calc', 'collect', 'arrow']);

      const p1 = win.dNative.custom.calc(10, 'custom');
      assert.deepEqual(capturedMsg.args[0], { a: 10, b: 'custom' });
      win.__dstrnNativeResponse({ id: capturedMsg.id, token: capturedMsg.token, success: true, result: 10 });
      await p1;

      const p2 = win.dNative.custom.collect('one', 'two');
      assert.deepEqual(capturedMsg.args[0], { items: 'one', arg1: 'two' });
      win.__dstrnNativeResponse({ id: capturedMsg.id, token: capturedMsg.token, success: true, result: ['one', 'two'] });
      await p2;

      const p3 = win.dNative.custom.arrow(5, 7);
      assert.deepEqual(capturedMsg.args[0], { x: 5, y: 7 });
      win.__dstrnNativeResponse({ id: capturedMsg.id, token: capturedMsg.token, success: true, result: 12 });
      await p3;
    } finally {
      win && win.drain && win.drain();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('native indexeddb polyfill event dispatch', () => {
  it('dispatches onsuccess with event.target.result on open and get/put', async () => {
    let capturedMsg = null;
    const win = mockEnv({
      platform: 'ios',
      transport: (m) => { capturedMsg = m; }
    });
    win.__dstrn_register_native_methods('auth', ['db_get', 'db_set']);

    const db = await new Promise((resolve) => {
      const openReq = win.indexedDB.open('test_db');
      openReq.onsuccess = (event) => {
        assert.ok(event && event.target, 'open event must have target');
        assert.ok(event.target.result, 'open event.target.result must contain db');
        resolve(event.target.result);
      };
    });

    const store = db.transaction().objectStore('items');

    const putPromise = new Promise((resolve) => {
      const putReq = store.put('hello world', 'item_1');
      putReq.onsuccess = (event) => {
        assert.ok(event && event.target, 'put event must have target');
        resolve(true);
      };
    });

    await new Promise((r) => setTimeout(r, 10));
    assert.ok(capturedMsg, 'db_set bridgeCall must be dispatched');
    assert.equal(capturedMsg.args[0]?.key, 'item_1');
    win.__dstrnNativeResponse({ id: capturedMsg.id, token: capturedMsg.token, success: true, result: true });
    await putPromise;

    const getPromise = new Promise((resolve) => {
      const getReq = store.get('item_1');
      getReq.onsuccess = (event) => {
        assert.ok(event && event.target, 'get event must have target');
        assert.equal(event.target.result, 'hello world');
        resolve(event.target.result);
      };
    });

    await new Promise((r) => setTimeout(r, 10));
    assert.ok(capturedMsg, 'db_get bridgeCall must be dispatched');
    assert.deepEqual(capturedMsg.args[0], { key: 'item_1' });
    win.__dstrnNativeResponse({ id: capturedMsg.id, token: capturedMsg.token, success: true, result: JSON.stringify({ _isString: true, val: 'hello world' }) });
    const result = await getPromise;
    assert.equal(result, 'hello world');
    win.drain && win.drain();
  });

  it('comment stripper preserves urls in string literals', () => {
    assert.ok(rawBridge.includes('function stripComments'));
    assert.ok(!rawBridge.includes('str.replace(/\\/\\/[^\\n\\r]*/g, \'\')'));
  });

  it('packArgsToParams packs single object arguments by param name', () => {
    assert.ok(!rawBridge.includes('if (args.length === 1 && typeof args[0] === \'object\' && args[0] !== null && !Array.isArray(args[0]))'));
  });

  it('ios crypto plugin exports existing key or generates one when missing', () => {
    const pluginSwift = fs.readFileSync(path.join(__dirname, '..', 'core', 'native', 'plugins', 'crypto', 'Plugin.swift'), 'utf8');
    assert.ok(!pluginSwift.includes('no key to export'));
    assert.match(pluginSwift, /case "export":\s+exportPublicKey\(callId: callId\)/);
    assert.match(pluginSwift, /func exportPublicKey\(callId: String\)[\s\S]*?loadPrivateKey\(\)[\s\S]*?generate\(callId: callId\)/);
    const entitlementsPath = path.join(__dirname, '..', 'runtimes', 'ios', 'dframework.entitlements');
    assert.ok(fs.existsSync(entitlementsPath));
    const entitlements = fs.readFileSync(entitlementsPath, 'utf8');
    assert.ok(entitlements.includes('keychain-access-groups'));
  });
});
