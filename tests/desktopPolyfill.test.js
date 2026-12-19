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

describe('desktop native polyfill', () => {
    let window;

    before(() => {
        window = {
            __dstrn_callbacks: {},
            __TAURI__: {
                invoke: (cmd, msg) => {
                    window.__lastCmd = cmd;
                    window.__lastMsg = msg;
                }
            },
            localStorage: {
                _data: {},
                getItem: (k) => window.localStorage._data[k] || null,
                setItem: (k, v) => window.localStorage._data[k] = v
            },
            atob: (str) => Buffer.from(str, 'base64').toString('binary'),
            btoa: (str) => Buffer.from(str, 'binary').toString('base64')
        };

        global.window = window;
        global.TextDecoder = class { decode(buf) { return Buffer.from(buf).toString(); } };
        global.TextEncoder = class { encode(str) { return Buffer.from(str); } };
        global.ArrayBuffer = ArrayBuffer;
        global.Uint8Array = Uint8Array;
        global.Uint32Array = Uint32Array;
        global.DataView = DataView;
        global.Promise = Promise;

        const fn = new Function('window', 'console', polyfillCode);
        fn(window, { log: () => {}, error: () => {} });
    });

    it('should initialize crypto.subtle stub on desktop', () => {
        assert.ok(window.crypto.subtle);
    });

    it('should return all zeros hash from digest stub', async () => {
        const data = new TextEncoder().encode('hello from dframework');
        const hashBuffer = await window.crypto.subtle.digest('SHA-256', data);
        const hashHex = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
        assert.strictEqual(hashHex, '0000000000000000000000000000000000000000000000000000000000000000');
    });

    it('transport-desktop ignores calls from iframes and log messages', () => {
        const transportCode = fs.readFileSync(path.join(__dirname, '../core/js/polyfill/transport-desktop.js'), 'utf8');
        let invoked = false;
        const fakeWindow = {
            top: {},
            __TAURI__: { invoke: () => { invoked = true; } }
        };
        const run = new Function('window', transportCode);
        run(fakeWindow);
        fakeWindow.__dstrn_transport({ id: 1, type: 'action' });
        assert.strictEqual(invoked, false);

        fakeWindow.top = fakeWindow;
        fakeWindow.__dstrn_transport({ id: 2, type: 'log' });
        fakeWindow.__dstrn_transport({ id: 3, type: 'error' });
        assert.strictEqual(invoked, false);
    });

    it('transport-desktop invokes tauri native_call and handles resolved response', async () => {
        const transportCode = fs.readFileSync(path.join(__dirname, '../core/js/polyfill/transport-desktop.js'), 'utf8');
        let lastPayload = null;
        let responseReceived = null;
        const fakeWindow = {
            location: { origin: 'http://localhost' },
            __TAURI__: {
                core: {
                    invoke: async (cmd, payload) => {
                        lastPayload = { cmd, payload };
                        return { custom: 'result' };
                    }
                }
            },
            __dstrnNativeResponse: (res) => { responseReceived = res; }
        };
        fakeWindow.top = fakeWindow;
        const run = new Function('window', transportCode);
        run(fakeWindow);

        fakeWindow.__dstrn_transport({ id: 'req_1', token: 'tok_1', module: 'device', method: 'info', args: [{ detail: true }] });
        await new Promise(r => setTimeout(r, 10));

        assert.equal(lastPayload.cmd, 'native_call');
        assert.equal(lastPayload.payload.id, 'req_1');
        assert.equal(lastPayload.payload.token, 'tok_1');
        assert.equal(lastPayload.payload.module, 'device');
        assert.equal(lastPayload.payload.method, 'info');
        assert.deepEqual(lastPayload.payload.params, { detail: true });
        assert.equal(lastPayload.payload.frame_origin, 'http://localhost');
        assert.deepEqual(responseReceived, { custom: 'result' });
    });

    it('transport-desktop catches invoke error and reports failure', async () => {
        const transportCode = fs.readFileSync(path.join(__dirname, '../core/js/polyfill/transport-desktop.js'), 'utf8');
        let responseReceived = null;
        const fakeWindow = {
            __TAURI__: {
                invoke: async () => {
                    throw new Error('plugin execution failed');
                }
            },
            __dstrnNativeResponse: (res) => { responseReceived = res; }
        };
        fakeWindow.top = fakeWindow;
        const run = new Function('window', transportCode);
        run(fakeWindow);

        fakeWindow.__dstrn_transport({ id: 'req_2', token: 'tok_2', module: 'fs', method: 'read' });
        await new Promise(r => setTimeout(r, 10));

        assert.equal(responseReceived.id, 'req_2');
        assert.equal(responseReceived.token, 'tok_2');
        assert.equal(responseReceived.success, false);
        assert.ok(responseReceived.result.includes('plugin execution failed'));
    });
});
