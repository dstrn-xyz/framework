/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bridgePath = path.join(__dirname, '../core/js/native.js');
const polyfillCode = fs.readFileSync(bridgePath, 'utf8');

describe('ios native polyfill', () => {
    let window;

    before(() => {
        window = {
            __dstrn_callbacks: {},
            webkit: {
                messageHandlers: {
                    dstrn: {
                        postMessage: (msg) => {
                            window.__lastMsg = msg;
                        }
                    }
                }
            },
            localStorage: {
                _data: {},
                getItem: (k) => window.localStorage._data[k] || null,
                setItem: (k, v) => window.localStorage._data[k] = v
            },
            atob: (str) => Buffer.from(str, 'base64').toString('binary'),
            btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
            indexedDB: { open: () => ({}) }
        };

        global.window = window;
        global.localStorage = window.localStorage;
        global.TextDecoder = class { decode(buf) { return Buffer.from(buf).toString(); } };
        global.TextEncoder = class { encode(str) { return Buffer.from(str); } };
        global.ArrayBuffer = ArrayBuffer;
        global.Uint8Array = Uint8Array;
        global.DataView = DataView;
        global.Promise = Promise;

        const fn = new Function('window', 'console', polyfillCode);
        fn(window, { log: () => {}, error: () => {} });
    });

    it('should initialize crypto.subtle stub on ios', () => {
        assert.ok(window.crypto.subtle);
    });

    it('should return all zeros hash from digest stub', async () => {
        const data = new TextEncoder().encode('hello from dframework');
        const hashBuffer = await window.crypto.subtle.digest('SHA-256', data);
        const hashHex = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
        assert.strictEqual(hashHex, '0000000000000000000000000000000000000000000000000000000000000000');
    });

    it('should initialize indexedDB mock on ios', () => {
        assert.ok(window.indexedDB);
        assert.strictEqual(typeof window.indexedDB.open, 'function');
    });

    it('transport-ios ignores calls from iframes', () => {
        const transportCode = fs.readFileSync(path.join(__dirname, '../core/js/polyfill/transport-ios.js'), 'utf8');
        let posted = false;
        const fakeWindow = {
            top: {},
            webkit: { messageHandlers: { dstrn: { postMessage: () => { posted = true; } } } }
        };
        const runTransport = new Function('window', transportCode);
        runTransport(fakeWindow);
        fakeWindow.__dstrn_transport({ test: 1 });
        assert.strictEqual(posted, false);
    });

    it('transport-ios dispatches messages to webkit message handler', () => {
        const transportCode = fs.readFileSync(path.join(__dirname, '../core/js/polyfill/transport-ios.js'), 'utf8');
        let postedMessage = null;
        const fakeWindow = {
            webkit: { messageHandlers: { dstrn: { postMessage: (msg) => { postedMessage = msg; } } } }
        };
        fakeWindow.top = fakeWindow;
        const runTransport = new Function('window', transportCode);
        runTransport(fakeWindow);
        fakeWindow.__dstrn_transport({ id: '123', module: 'dialog', method: 'alert' });
        assert.deepEqual(postedMessage, { id: '123', module: 'dialog', method: 'alert' });
    });

    it('transport-ios gracefully ignores calls when webkit handler is undefined', () => {
        const transportCode = fs.readFileSync(path.join(__dirname, '../core/js/polyfill/transport-ios.js'), 'utf8');
        const fakeWindow = { top: null };
        fakeWindow.top = fakeWindow;
        const runTransport = new Function('window', transportCode);
        runTransport(fakeWindow);
        assert.doesNotThrow(() => {
            fakeWindow.__dstrn_transport({ id: '123', module: 'dialog', method: 'alert' });
        });
    });
});
