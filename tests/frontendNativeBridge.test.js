/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { substitutePlugins } from '../core/native/PluginInjector.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bridgeCode = fs.readFileSync(path.join(__dirname, '../core/js/native.js'), 'utf8');

function makeWin(sent) {
  const win = {
    localStorage: {
      _data: { dstrn_storage_k: 'js-value' },
      getItem: (k) => (k in win.localStorage._data ? win.localStorage._data[k] : null),
      setItem: (k, v) => { win.localStorage._data[k] = v; },
      removeItem: (k) => { delete win.localStorage._data[k]; },
    },
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    crypto: {
      getRandomValues: (arr) => { for (let i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256); return arr; },
    },
    navigator: { userAgent: 'Mozilla/5.0 Test', platform: 'MacIntel', mediaSession: undefined },
    __dstrn_transport: (m) => { sent.push(m); },
  };
  const bundle = substitutePlugins(bridgeCode, null);
  new Function('window', 'console', bundle)(win, { log: () => {}, error: () => {} });
  return win;
}

function respond(win, msg, success, result) {
  win.__dstrnNativeResponse({ id: msg.id, token: msg.token, success, result });
}

describe('frontend native bridge polyfill', () => {
  let originalWindow;
  let transportMessages;

  beforeEach(() => {
    transportMessages = [];
    originalWindow = globalThis.window;

    globalThis.window = {
      crypto: {
        getRandomValues: (arr) => {
          const buf = crypto.randomBytes(arr.length);
          for (let i = 0; i < arr.length; i++) arr[i] = buf[i];
          return arr;
        }
      },
      __dstrn_transport: (msg) => {
        transportMessages.push(msg);
      },
      console: {
        log: () => {},
        error: () => {}
      }
    };
  });

  afterEach(() => {
    globalThis.window = originalWindow;
  });

  it('initializes native bridge slots and console intercepts', () => {
    new Function(bridgeCode)();

    assert.equal(window.dstrn_native, true);
    assert.equal(typeof window.__dstrnNativeResponse, 'function');
    assert.equal(typeof window.__dstrnNativeEvent, 'function');
  });

  it('routes native responses and validates token matching', () => {
    new Function(bridgeCode)();

    let eventPayload = null;
    assert.ok(window.dNative);

    const fn = (payload) => { eventPayload = payload; };
    window.__dstrnNativeEvent({ event: 'battery_changed', payload: { level: 98 } });
    assert.equal(eventPayload, null);

    window.__dstrnNativeResponse({ id: 'nonexistent', token: 'invalid', success: true, result: 123 });
  });

  it('captures logs into native transport', () => {
    new Function(bridgeCode)();

    console.log('system status ready');
    const logMsg = transportMessages.find(m => m.type === 'log');
    assert.ok(logMsg);
    assert.ok(logMsg.message.includes('system status ready'));

    console.error('fatal device malfunction');
    const errMsg = transportMessages.find(m => m.type === 'error');
    assert.ok(errMsg);
    assert.ok(errMsg.message.includes('fatal device malfunction'));
  });
});

describe('native bridge js fallback on unknown method', () => {
  it('falls back to js per method and unregisters only that method', async () => {
    const sent = [];
    const win = makeWin(sent);
    win.__dstrn_register_native_methods('storage', ['get', 'set']);

    const p = win.dNative.storage.get('k');
    assert.strictEqual(sent.length, 1);
    respond(win, sent[0], false, 'storage: unknown method get');
    assert.strictEqual(await p, 'js-value');

    assert.strictEqual(win.__DSTRN_NATIVE_METHODS__.storage.get, undefined);
    assert.strictEqual(win.__DSTRN_NATIVE_METHODS__.storage.set, true);

    assert.strictEqual(await win.dNative.storage.get('k'), 'js-value');
    assert.strictEqual(sent.length, 1, 'unregistered method must not call native again');
  });

  it('falls back through dNative.call as well', async () => {
    const sent = [];
    const win = makeWin(sent);
    win.__dstrn_register_native_methods('storage', ['get']);

    const p = win.dNative.call('storage', 'get', ['k']);
    respond(win, sent[0], false, 'storage: unknown method get');
    assert.strictEqual(await p, 'js-value');
  });

  it('does not fall back on other native errors', async () => {
    const sent = [];
    const win = makeWin(sent);
    win.__dstrn_register_native_methods('storage', ['get']);

    const p = win.dNative.storage.get('k');
    const assertion = assert.rejects(p, /nope/);
    respond(win, sent[0], false, 'nope');
    await assertion;
    assert.strictEqual(win.__DSTRN_NATIVE_METHODS__.storage.get, true);
  });

  it('still resolves native success without js fallback', async () => {
    const sent = [];
    const win = makeWin(sent);
    win.__dstrn_register_native_methods('storage', ['get']);

    const p = win.dNative.storage.get('k');
    respond(win, sent[0], true, 'native-value');
    assert.strictEqual(await p, 'native-value');
    assert.strictEqual(win.__DSTRN_NATIVE_METHODS__.storage.get, true);
  });
});
