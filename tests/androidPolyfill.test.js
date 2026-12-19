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

describe('android native polyfill', () => {
    let window;

    before(() => {
        window = {
            location: { origin: 'http://localhost' },
            __dstrn_callbacks: {},
            atob: (str) => Buffer.from(str, 'base64').toString('binary'),
            btoa: (str) => Buffer.from(str, 'binary').toString('base64'),
            dstrnAndroid: {
                postMessage: (msg) => {
                    const data = JSON.parse(msg);
                    window.__lastMsg = data;
                }
            },
            localStorage: {
                _data: {},
                getItem: (k) => window.localStorage._data[k] || null,
                setItem: (k, v) => window.localStorage._data[k] = v
            }
        };

        global.window = window;
        global.localStorage = window.localStorage;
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

    it('should initialize crypto.subtle stub on android', () => {
        assert.ok(window.crypto.subtle);
    });

    it('should return all zeros hash from digest stub', async () => {
        const data = new TextEncoder().encode('hello from dframework');
        const hashBuffer = await window.crypto.subtle.digest('SHA-256', data);
        const hashHex = Array.from(new Uint8Array(hashBuffer)).map(b => b.toString(16).padStart(2, '0')).join('');
        assert.strictEqual(hashHex, '0000000000000000000000000000000000000000000000000000000000000000');
    });

    it('should stub importKey/exportKey/generateKey', async () => {
        const key = await window.crypto.subtle.importKey('raw', new Uint8Array([1]), {name:'HMAC'}, false, ['sign']);
        assert.ok(key);
        const keyPair = await window.crypto.subtle.generateKey({name:'ECDSA'}, true, ['sign']);
        assert.ok(keyPair.publicKey);
        assert.ok(keyPair.privateKey);
    });
});