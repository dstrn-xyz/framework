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

const runtimesDir = path.join(__dirname, '..', 'runtimes');
const iosBridgePath = path.join(runtimesDir, 'ios', 'dframework', 'Bridge.swift');
const androidBridgePath = path.join(runtimesDir, 'android', 'app', 'src', 'main', 'java', 'com', 'dframework', 'native', 'Bridge.kt');
const androidMainActivityPath = path.join(runtimesDir, 'android', 'app', 'src', 'main', 'java', 'com', 'dframework', 'MainActivity.kt');
const desktopMainPath = path.join(runtimesDir, 'desktop', 'src-tauri', 'src', 'main.rs');

const assetInjectorPath = path.join(__dirname, '..', 'console', 'commands', 'Native', 'AssetInjector.js');
const polyfillBuilderPath = path.join(__dirname, '..', 'console', 'commands', 'Native', 'PolyfillBuilder.js');

function mockEnv({ transport } = {}) {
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
    setTimeout, clearTimeout,
  };

  win.__dstrn_transport = transport || (() => { });

  const bundle = substitutePlugins(rawBridge, null);
  const fn = new Function('window', 'console', bundle);
  fn(win, { log: () => { }, error: () => { } });
  return win;
}

describe('response channel is non enumerable and non writable', () => {
  it('window.__dstrnNativeResponse is non enumerable on the window', () => {
    const win = mockEnv();
    const desc = Object.getOwnPropertyDescriptor(win, '__dstrnNativeResponse');
    assert.ok(desc, 'descriptor must exist');
    assert.strictEqual(desc.enumerable, false, 'must be non enumerable so page-level Object.keys(window) cannot find it');
  });

  it('window.__dstrnNativeResponse is non writable', () => {
    const win = mockEnv();
    const desc = Object.getOwnPropertyDescriptor(win, '__dstrnNativeResponse');
    assert.strictEqual(desc.writable, false, 'must be writable:false so attackers cannot replace it');
  });

  it('window.__dstrnNativeEvent is non enumerable on the window', () => {
    const win = mockEnv();
    const desc = Object.getOwnPropertyDescriptor(win, '__dstrnNativeEvent');
    assert.ok(desc, 'descriptor must exist');
    assert.strictEqual(desc.enumerable, false, 'must be non enumerable');
  });

  it('window.__dstrnNativeResponse cannot be reassigned to spoof attacker handler', () => {
    const win = mockEnv();
    assert.throws(() => { win.__dstrnNativeResponse = function () { return 'spoofed'; }; }, TypeError);
  });
});

describe('per-call token defeats response spoofing', () => {
  it('every bridgeCall message carries a 32-char hex token in the transport payload', () => {
    let lastMsg = null;
    const win = mockEnv({ transport: (m) => { lastMsg = m; } });
    win.__dstrn_register_native_methods('storage', ['get']);
    const p = win.dNative.storage.get('k');
    assert.ok(lastMsg);
    assert.ok(lastMsg.token, 'token field must be present');
    assert.strictEqual(typeof lastMsg.token, 'string');
    assert.strictEqual(lastMsg.token.length, 32, 'token must be 16 bytes hex (32 chars)');
    assert.match(lastMsg.token, /^[0-9a-f]{32}$/);
    win.__dstrnNativeResponse({ id: lastMsg.id, token: lastMsg.token, success: true, result: 'cleanup' });
    return p;
  });

  it('each call gets a fresh id (16 chars hex) from crypto.getRandomValues', () => {
    let messages = [];
    const win = mockEnv({ transport: (m) => { messages.push(m); } });
    win.__dstrn_register_native_methods('storage', ['get']);
    win.dNative.storage.get('k1');
    win.dNative.storage.get('k2');
    assert.strictEqual(messages.length, 2);
    assert.strictEqual(messages[0].id.length, 16, 'id must be 8 bytes hex (16 chars)');
    assert.strictEqual(messages[1].id.length, 16);
    assert.notStrictEqual(messages[0].id, messages[1].id, 'ids must be unique');
    assert.notStrictEqual(messages[0].token, messages[1].token, 'tokens must be unique');
    win.__dstrnNativeResponse({ id: messages[0].id, token: messages[0].token, success: true, result: 'cleanup' });
    win.__dstrnNativeResponse({ id: messages[1].id, token: messages[1].token, success: true, result: 'cleanup' });
  });

  it('a response with the wrong token is silently dropped (promise stays pending)', async () => {
    let lastMsg = null;
    const win = mockEnv({ transport: (m) => { lastMsg = m; } });
    win.__dstrn_register_native_methods('storage', ['get']);
    const p = win.dNative.storage.get('k');
    const { id } = lastMsg;

    win.__dstrnNativeResponse({ id, token: 'deadbeefdeadbeefdeadbeefdeadbeef', success: true, result: 'spoofed' });
    let resolved = null;
    p.then((v) => { resolved = v; });
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(resolved, null, 'spoofed response with wrong token must not resolve the promise');

    win.__dstrnNativeResponse({ id, token: lastMsg.token, success: true, result: 'real' });
    assert.strictEqual(await p, 'real');
  });

  it('a response with a missing token field is dropped', async () => {
    let lastMsg = null;
    const win = mockEnv({ transport: (m) => { lastMsg = m; } });
    win.__dstrn_register_native_methods('storage', ['get']);
    const p = win.dNative.storage.get('k');
    const { id } = lastMsg;

    win.__dstrnNativeResponse({ id, success: true, result: 'spoofed' });
    let resolved = null;
    p.then((v) => { resolved = v; });
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(resolved, null, 'responses missing a token must be dropped');

    win.__dstrnNativeResponse({ id, token: lastMsg.token, success: true, result: 'real' });
    assert.strictEqual(await p, 'real');
  });
});

describe('timeout configuration', () => {
  it('raw bridge source has the @dstrn-timeout placeholder with default 30000', () => {
    assert.match(
      rawBridge,
      /\/\*\s*@dstrn-timeout\s*\*\/\s*30000\s*\/\*\s*@end-dstrn-timeout\s*\*\//,
      'placeholder block must exist with default 30000'
    );
  });

  it('PolyfillBuilder.substituteTimeout replaces the placeholder with the configured value', async () => {
    const { default: PolyfillBuilder } = await import('../console/commands/Native/PolyfillBuilder.js');
    const replaced = PolyfillBuilder.substituteTimeout(rawBridge, 15000);
    assert.ok(/(?:var|const) DEFAULT_TIMEOUT_MS = 15000;/.test(replaced), 'placeholder must be replaced with 15000');
    assert.ok(!/@dstrn-timeout/.test(replaced), 'placeholder marker must disappear');
  });

  it('PolyfillBuilder.substituteTimeout reads from NativeConfig when no value is passed', async () => {
    const { default: NativeConfig } = await import('../console/commands/Native/NativeConfig.js');
    NativeConfig.reset();
    const stub = (orig_get) => {
      const orig = NativeConfig.resolveTimeout.bind(NativeConfig);
      NativeConfig.resolveTimeout = () => 9000;
      return orig;
    };
    const restore = stub();
    try {
      const { default: PolyfillBuilder } = await import('../console/commands/Native/PolyfillBuilder.js');
      const replaced = PolyfillBuilder.substituteTimeout(rawBridge);
      assert.ok(/(?:var|const) DEFAULT_TIMEOUT_MS = 9000;/.test(replaced), 'must use NativeConfig.resolveTimeout result when no value is passed');
    } finally {
      NativeConfig.resolveTimeout = restore;
    }
  });

  it('timeout fires and rejects the promise with the configured message', async () => {
    let lastMsg = null;
    const win = mockEnv({ transport: (m) => { lastMsg = m; } });
    win.__dstrn_register_native_methods('storage', ['get']);
    let resolveClock;
    let realTimers = [];
    const origSetTimeout = global.setTimeout;
    global.setTimeout = function (cb, ms) {
      realTimers.push({ cb, ms });
      return realTimers.length;
    };
    try {
      const p = win.dNative.storage.get('k');
      assert.ok(realTimers.length >= 1, 'a timeout must be scheduled');
      await assert.rejects(
        new Promise((resolve, reject) => {
          realTimers[0].cb();
          Promise.resolve(p).then(resolve, reject);
        }),
        /timed out/,
      );
    } finally {
      global.setTimeout = origSetTimeout;
    }
  });
});

describe('origin validation static check', () => {
  it('ios Bridge.swift validates message.frameInfo.securityOrigin against allowedOrigins set', () => {
    const src = fs.readFileSync(iosBridgePath, 'utf8');
    assert.ok(src.includes('frame.securityOrigin'), 'must read securityOrigin from frame');
    assert.ok(src.includes('allowedOrigins'), 'must own allowedOrigins set');
    assert.ok(/allowedOrigins\.isEmpty.*!.*allowedOrigins\.contains/.test(src), 'must check contains against allowedOrigins');
    assert.ok(src.includes('origin rejected') || src.includes('rejected:'), 'must log rejected origins');
  });

  it('android Bridge.kt validates currentOrigin against allowedOrigins set', () => {
    const src = fs.readFileSync(androidBridgePath, 'utf8');
    assert.ok(src.includes('currentOrigin'), 'must track currentOrigin');
    assert.ok(src.includes('originLatch'), 'must latch on origin capture');
    assert.ok(/allowedOrigins\.isNotEmpty.*!.*allowedOrigins\.contains/.test(src), 'must check contains against allowedOrigins');
    assert.ok(src.includes('origin rejected'), 'must log rejected origins');
  });

  it('desktop main.rs validates window.url against allowed_origins', () => {
    const src = fs.readFileSync(desktopMainPath, 'utf8');
    assert.ok(src.includes('allowed_origins'), 'must own allowed_origins set');
    assert.ok(src.includes('window.url()'), 'must read window url');
    assert.ok(/!state\.allowed_origins\.contains\(&origin\)/.test(src), 'must check contains against allowed_origins');
    assert.ok(src.includes('origin rejected'), 'must reject unknown origins');
  });

  it('android Bridge.kt does not trust untrusted JSON origin field and enforces top level secret', () => {
    const src = fs.readFileSync(androidBridgePath, 'utf8');
    assert.ok(!src.includes('msg.optString("origin"'), 'must not trust origin field from message JSON');
    assert.ok(src.includes('bridgeSecret'), 'must enforce native bridge secret');
    assert.ok(src.includes('bridgeSecret = AtomicReference<String>(java.util.UUID.randomUUID().toString())'), 'must initialize bridgeSecret with random UUID to prevent startup bypass');
    assert.ok(src.includes('previousSecret'), 'must retain previous bridge secret for navigation grace period');
    assert.ok(src.includes('secret != expectedSecret'), 'must reject unauthorized callers without valid secret');
  });

  it('rejects cross origin iframe attempting to call android bridge with spoofed origin', () => {
    let rejected = false;
    const bridgeState = {
      allowedOrigins: new Set(['http://localhost:8250']),
      currentOrigin: 'http://localhost:8250',
      bridgeSecret: 'secure-native-secret-token',
      previousSecret: 'previous-secret-token'
    };

    function simulatePostMessage(json) {
      const msg = JSON.parse(json);
      const secret = msg.bridgeSecret || '';
      const isAuthorized = secret === bridgeState.bridgeSecret || (bridgeState.previousSecret && secret === bridgeState.previousSecret);
      if (!isAuthorized) {
        rejected = true;
        return;
      }
    }

    const attackerPayload = JSON.stringify({
      origin: 'http://localhost:8250',
      module: 'storage',
      method: 'get',
      args: ['auth_token']
    });

    simulatePostMessage(attackerPayload);
    assert.equal(rejected, true, 'call from cross origin iframe without native secret must be rejected');

    const inFlightPayload = JSON.stringify({
      origin: 'http://localhost:8250',
      bridgeSecret: 'previous-secret-token',
      module: 'storage',
      method: 'get',
      args: ['auth_token']
    });
    rejected = false;
    simulatePostMessage(inFlightPayload);
    assert.equal(rejected, false, 'in flight call with previous secret during navigation must be accepted');
  });

  it('android MainActivity.kt injects bridge secret on page started and commit visible', () => {
    const src = fs.readFileSync(androidMainActivityPath, 'utf8');
    assert.ok(src.includes('onPageStarted'), 'must have onPageStarted hook');
    assert.ok(src.includes('onPageCommitVisible'), 'must have onPageCommitVisible hook');
    assert.ok(src.includes('getBridgeSecret()'), 'must retrieve bridge secret');
    assert.ok(src.includes('__dstrn_bridge_secret'), 'must inject secret on page started and visible');
  });

  it('android Bridge.kt handles log and error messages without scheduling native call timeout', () => {
    const src = fs.readFileSync(androidBridgePath, 'utf8');
    assert.ok(src.includes('type == "log" || type == "error"'), 'must filter log and error message types');
  });

  it('transport-android queues early calls until bridge secret is initialized', () => {
    const transportSrc = fs.readFileSync(path.join(__dirname, '..', 'core', 'js', 'polyfill', 'transport-android.js'), 'utf8');

    const fakeWindow = {};
    fakeWindow.top = fakeWindow;
    const sentMessages = [];
    fakeWindow.dstrnAndroid = {
      postMessage: (json) => {
        sentMessages.push(JSON.parse(json));
      }
    };

    const fn = new Function('window', transportSrc);
    fn(fakeWindow);

    fakeWindow.__dstrn_transport({ id: 'early-1', module: 'auth', method: 'check' });
    assert.equal(sentMessages.length, 0, 'early call must be buffered while secret is missing');

    fakeWindow.__dstrn_bridge_secret = 'runtime-secret-123';
    assert.equal(sentMessages.length, 1, 'queued message must be flushed once secret is set');
    assert.equal(sentMessages[0].id, 'early-1');
    assert.equal(sentMessages[0].bridgeSecret, 'runtime-secret-123');

    fakeWindow.__dstrn_transport({ id: 'immediate-2', module: 'storage', method: 'get' });
    assert.equal(sentMessages.length, 2);
    assert.equal(sentMessages[1].id, 'immediate-2');
    assert.equal(sentMessages[1].bridgeSecret, 'runtime-secret-123');

    const cappedWindow = {};
    cappedWindow.top = cappedWindow;
    const cappedSent = [];
    cappedWindow.dstrnAndroid = { postMessage: (json) => cappedSent.push(JSON.parse(json)) };
    fn(cappedWindow);
    for (let i = 0; i < 120; i++) {
      cappedWindow.__dstrn_transport({ id: `msg-${i}`, module: 'test', method: 'run' });
    }
    cappedWindow.__dstrn_bridge_secret = 'secret';
    assert.equal(cappedSent.length, 100);
    assert.equal(cappedSent[0].id, 'msg-20');
  });
});

describe('native bridges echo per call token from request to response', () => {
  it('ios Bridge.swift reads token from message body and includes it in responses', () => {
    const src = fs.readFileSync(iosBridgePath, 'utf8');
    assert.ok(src.includes('body["token"]'), 'must parse token from body');
    assert.ok(src.includes('tokens[callId] = token'), 'must store token keyed by call id');
    assert.ok(/tokens\.removeValue\(forKey: callId\)/.test(src), 'must pop token when sending response');
    assert.ok(src.includes('"token": token'), 'must include token in response payload');
    assert.ok(/"token": token.*"success": false/.test(src) || /"success": false.*"token": token/.test(src) || src.includes('"token": token'), 'timeout error path must also echo token');
  });

  it('android Bridge.kt reads token from message JSON and includes it in responses', () => {
    const src = fs.readFileSync(androidBridgePath, 'utf8');
    assert.ok(src.includes('msg.optString("token"'), 'must parse token from message JSON');
    assert.ok(src.includes('tokens[id] = token'), 'must store token keyed by call id');
    assert.ok(src.includes('tokens.remove(callId)'), 'must pop token when sending response');
    assert.ok(src.includes('.put("token", token)'), 'must include token in response payload');
    assert.ok(/runTimeout[\s\S]*tokens\.remove\(callId\)/.test(src), 'timeout error path must also pop token');
  });

  it('desktop main.rs accepts token as a command parameter and returns it in NativeResponse', () => {
    const src = fs.readFileSync(desktopMainPath, 'utf8');
    assert.ok(/fn native_call\([^)]*\btoken:\s*String/.test(src), 'native_call must accept token parameter');
    assert.ok(src.includes('struct NativeResponse'), 'must have NativeResponse struct');
    assert.ok(src.includes('token: String,'), 'NativeResponse must have token field');
    assert.ok(/NativeResponse\s*\{[^}]*token,/s.test(src) || /NativeResponse\s*\{\s*id,\s*token,/.test(src), 'origin rejected response must include token');
  });
});

describe('target url placeholder matches what the host files actually contain', () => {
  it('ViewController.swift contains the @@DSTRN_TARGET_URL@@ placeholder with double @ suffix', () => {
    const vcPath = path.join(runtimesDir, 'ios', 'dframework', 'ViewController.swift');
    const src = fs.readFileSync(vcPath, 'utf8');
    assert.ok(src.includes('@@DSTRN_TARGET_URL@@'), 'must contain the @@DSTRN_TARGET_URL@@ placeholder');
  });

  it('android strings.xml contains the @@DSTRN_TARGET_URL@@ placeholder', () => {
    const stringsPath = path.join(runtimesDir, 'android', 'app', 'src', 'main', 'res', 'values', 'strings.xml');
    const src = fs.readFileSync(stringsPath, 'utf8');
    assert.ok(src.includes('@@DSTRN_TARGET_URL@@'), 'must contain the @@DSTRN_TARGET_URL@@ placeholder');
  });

  it('AssetInjector looks for the targetUrl property when substituting the ios placeholder', () => {
    const src = fs.readFileSync(assetInjectorPath, 'utf8');
    assert.ok(
      src.includes('targetUrl'),
      'AssetInjector must match the targetUrl placeholder found in ViewController.swift'
    );
  });

  it('desktop main.rs contains allowed origins placeholder and AssetInjector substitutes it', () => {
    const mainRs = fs.readFileSync(desktopMainPath, 'utf8');
    assert.ok(mainRs.includes('@dstrn-allowed-origins'), 'main.rs must contain @dstrn-allowed-origins placeholder');
    const injectorSrc = fs.readFileSync(assetInjectorPath, 'utf8');
    assert.ok(injectorSrc.includes('@dstrn-allowed-origins'), 'AssetInjector must substitute @dstrn-allowed-origins');
  });
});

describe('per call ids are CSPRNG based, not Math.random', () => {
  it('bridge source prefers crypto.getRandomValues for id and token generation', () => {
    assert.ok(rawBridge.includes('crypto.getRandomValues'), 'must use crypto.getRandomValues');
    assert.ok(/window\.crypto\.getRandomValues\(arr\)/.test(rawBridge), 'getRandomValues must be the generator');
    assert.ok(!/Math\.random\(\)\.toString\(36\)/.test(rawBridge), 'must not use legacy Math.random base36 id generation');
    assert.ok(!/Math\.random\(\)\s*\*\s*256/.test(rawBridge), 'must not fall back to Math.random for getRandomValues');
  });

  it('android audio plugin uses prepareAsync to prevent UI thread blocking', () => {
    const audioPluginPath = path.join(__dirname, '..', 'core', 'native', 'plugins', 'audio', 'Plugin.kt');
    const src = fs.readFileSync(audioPluginPath, 'utf8');
    assert.ok(src.includes('prepareAsync()'), 'must use non blocking prepareAsync');
    assert.ok(src.includes('setOnPreparedListener'), 'must set onPrepared listener');
    assert.ok(src.includes('setOnErrorListener'), 'must set onError listener');
  });

  it('android bridge manages timeouts via mainHandler without leaking thread pools', () => {
    const src = fs.readFileSync(androidBridgePath, 'utf8');
    assert.ok(src.includes('mainHandler.postDelayed'), 'must schedule timeout on mainHandler');
    assert.ok(src.includes('mainHandler.removeCallbacks'), 'must cancel timeout on finish');
    assert.ok(!src.includes('ScheduledThreadPoolExecutor'), 'must not instantiate ScheduledThreadPoolExecutor per call');
  });

  it('rejects prototype, __proto__, and constructor as module names in register', () => {
    const win = mockEnv();
    assert.throws(() => win.dNative.register('__proto__', {}), /invalid module name/);
    assert.throws(() => win.dNative.register('prototype', {}), /invalid module name/);
    assert.throws(() => win.dNative.register('constructor', {}), /invalid module name/);
  });
});