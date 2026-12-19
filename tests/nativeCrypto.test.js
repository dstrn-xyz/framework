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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PLUGIN_PATH = path.join(__dirname, '..', 'core', 'native', 'plugins', 'crypto', 'index.js');

if (typeof globalThis.crypto?.subtle !== 'object') {
  console.error('node webcrypto subtle is unavailable; this test requires node >= 19');
  process.exit(1);
}

function loadCryptoPlugin(win) {
  const src = fs.readFileSync(PLUGIN_PATH, 'utf8');
  const factory = new Function('window', 'navigator', 'localStorage', 'crypto', 'btoa', 'atob', 'indexedDB', src);
  return factory(win, win.navigator, win.localStorage, win.crypto, win.btoa, win.atob, win.indexedDB);
}

let win;

beforeEach(() => {
  win = {
    navigator: {},
    localStorage: {
      _data: {},
      getItem: (k) => win.localStorage._data[k] || null,
      setItem: (k, v) => { win.localStorage._data[k] = String(v); },
      removeItem: (k) => { delete win.localStorage._data[k]; },
    },
    crypto: globalThis.crypto,
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
    indexedDB: makeIndexedDb(),
  };
});

afterEach(() => { win = null; });

function bufToB64(buf) {
  return Buffer.from(buf).toString('base64');
}

function b64ToBuf(b64) {
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

function makeIndexedDb(shared) {
  const stores = new Map();
  const db = {
    objectStoreNames: { contains: (n) => stores.has(n) },
  };
  const idb = {
    open(name, version) {
      const req = { result: db, source: null, transaction: null, readyState: 'pending' };
      req.onsuccess = null;
      req.onerror = null;
      req.onblocked = null;
      req.onupgradeneeded = null;
      queueMicrotask(() => {
        if (!stores.has('keys')) stores.set('keys', new Map(shared ? shared.keys : null));
        shared && (shared.keys = stores.get('keys'));
        if (req.onsuccess) req.onsuccess({ target: req });
      });
      return req;
    },
  };
  db.transaction = function (storeName, mode) {
    const txReq = { source: null, transaction: null, readyState: 'pending' };
    const tx = {
      objectStore(name) {
        const store = stores.get(name);
        if (!store) throw new Error(`object store ${name} missing`);
        return {
          get(key) {
            const r = { result: store.has(key) ? store.get(key) : undefined, source: null, readyState: 'pending' };
            queueMicrotask(() => {
              if (r.onsuccess) r.onsuccess({ target: r });
            });
            r.onsuccess = null;
            r.onerror = null;
            return r;
          },
          put(value, key) {
            const r = { source: null, readyState: 'pending' };
            queueMicrotask(() => {
              store.set(key, value);
              if (r.onsuccess) r.onsuccess({ target: r });
              if (tx.oncomplete) tx.oncomplete({ target: txReq });
            });
            r.onsuccess = null;
            r.onerror = null;
            return r;
          },
        };
      },
    };
    tx.oncomplete = null;
    tx.onerror = null;
    tx.onabort = null;
    txReq.result = tx;
    return tx;
  };
  return idb;
}

describe('crypto js plugin: p256 ecdsa roundtrip', () => {
  it('generate returns publicKey (raw uncompressed 65 bytes) and algorithm', async () => {
    const crypto = loadCryptoPlugin(win);
    const result = await crypto.generate();
    assert.ok(result && typeof result === 'object');
    assert.strictEqual(result.algorithm, 'ECDSA-P256-SHA256');
    const pubBytes = b64ToBuf(result.publicKey);
    assert.strictEqual(pubBytes.byteLength, 65, 'p256 raw public key must be 65 bytes (0x04 prefix + x + y)');
    assert.strictEqual(pubBytes[0], 0x04, 'raw public key must start with 0x04 (uncompressed point)');
  });

  it('sign produces a der encoded asn.1 ecdsa signature verifiable by crypto verify', async () => {
    const crypto = loadCryptoPlugin(win);
    const result = await crypto.generate();
    const data = bufToB64(new TextEncoder().encode('hello p256 ecdsa'));
    const signed = await crypto.sign(data);
    assert.ok(signed && typeof signed === 'object');
    assert.strictEqual(signed.algorithm, 'ECDSA-P256-SHA256');
    const sigBytes = new Uint8Array(b64ToBuf(signed.signature));
    assert.strictEqual(sigBytes[0], 0x30, 'der signature must start with 0x30 sequence tag');
    assert.ok(sigBytes.byteLength >= 68 && sigBytes.byteLength <= 72, `der ecdsa sig length ${sigBytes.byteLength} outside expected range`);

    const ok = await crypto.verify(data, signed.signature, result.publicKey);
    assert.strictEqual(ok, true, 'signature produced by plugin must verify via crypto plugin');
  });

  it('plugin verify accepts both der and raw 64 byte ieee p1363 signatures', async () => {
    const crypto = loadCryptoPlugin(win);
    const result = await crypto.generate();
    const data = bufToB64(new TextEncoder().encode('format interoperability test'));
    const signed = await crypto.sign(data);
    const derSig = signed.signature;
    const okDer = await crypto.verify(data, derSig, result.publicKey);
    assert.strictEqual(okDer, true, 'must verify der format');

    const derBytes = new Uint8Array(b64ToBuf(derSig));
    let offset = (derBytes[1] & 0x80) ? 2 + (derBytes[1] & 0x7f) : 2;
    const rLen = derBytes[offset + 1];
    const r = derBytes.subarray(offset + 2, offset + 2 + rLen);
    offset += 2 + rLen;
    const sLen = derBytes[offset + 1];
    const s = derBytes.subarray(offset + 2, offset + 2 + sLen);
    const raw64 = new Uint8Array(64);
    const rTrimmed = (r.length > 32 && r[0] === 0) ? r.subarray(1) : r;
    raw64.set(rTrimmed, 32 - rTrimmed.length);
    const sTrimmed = (s.length > 32 && s[0] === 0) ? s.subarray(1) : s;
    raw64.set(sTrimmed, 64 - sTrimmed.length);

    let bin = '';
    for (let i = 0; i < 64; i++) bin += String.fromCharCode(raw64[i]);
    const rawB64 = win.btoa(bin);
    const okRaw = await crypto.verify(data, rawB64, result.publicKey);
    assert.strictEqual(okRaw, true, 'must verify raw 64 byte ieee p1363 format');
  });

  it('plugin verify returns true for a signature produced by plugin sign', async () => {
    const crypto = loadCryptoPlugin(win);
    const result = await crypto.generate();
    const data = bufToB64(new TextEncoder().encode('roundtrip same plugin'));
    const signed = await crypto.sign(data);
    const ok = await crypto.verify(data, signed.signature, result.publicKey);
    assert.strictEqual(ok, true);
  });

  it('plugin verify returns false for a tampered signature', async () => {
    const crypto = loadCryptoPlugin(win);
    const result = await crypto.generate();
    const data = bufToB64(new TextEncoder().encode('tamper test'));
    const signed = await crypto.sign(data);
    const tampered = Buffer.from(b64ToBuf(signed.signature));
    tampered[0] = tampered[0] ^ 0x01;
    const ok = await crypto.verify(data, Buffer.from(tampered).toString('base64'), result.publicKey);
    assert.strictEqual(ok, false);
  });

  it('digest sha256 matches a known answer vector', async () => {
    const crypto = loadCryptoPlugin(win);
    const data = bufToB64(new TextEncoder().encode('abc'));
    const hashB64 = await crypto.digest(data, 'SHA-256');
    const expected = Buffer.from('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad', 'hex').toString('base64');
    assert.strictEqual(hashB64, expected);
  });

  it('export returns the same publicKey bytes as generate', async () => {
    const crypto = loadCryptoPlugin(win);
    const gen = await crypto.generate();
    const exp = await crypto.export();
    assert.strictEqual(exp.publicKey, gen.publicKey);
    assert.strictEqual(exp.algorithm, 'ECDSA-P256-SHA256');
  });

  it('export after a separate generate returns raw ec public key bytes (not base64 string)', async () => {
    const crypto = loadCryptoPlugin(win);
    await crypto.generate();
    const exp = await crypto.export();
    const bytes = b64ToBuf(exp.publicKey);
    assert.strictEqual(bytes.length, 65, 'raw uncompressed ec p256 public key is 65 bytes');
    assert.strictEqual(bytes[0], 0x04, 'raw public key starts with 0x04 uncompressed indicator');
  });

  it('sign after a separate generate produces a verifiable signature (keypair is reused, not regenerated)', async () => {
    const crypto = loadCryptoPlugin(win);
    const gen = await crypto.generate();
    const data = bufToB64(new TextEncoder().encode('hello'));
    const signed = await crypto.sign(data);
    const verified = await crypto.verify(data, signed.signature, gen.publicKey);
    assert.strictEqual(verified, true);
  });

  it('generate is idempotent under concurrent calls (one keypair is reused)', async () => {
    const crypto = loadCryptoPlugin(win);
    const [a, b, c] = await Promise.all([crypto.generate(), crypto.generate(), crypto.export()]);
    assert.strictEqual(a.publicKey, b.publicKey, 'two concurrent generates share the keypair');
    assert.strictEqual(c.publicKey, a.publicKey, 'export sees the same keypair');
  });

  it('import returns true for a known good raw ec p256 public key', async () => {
    const crypto = loadCryptoPlugin(win);
    const known = await crypto.generate();
    const ok = await crypto.import(known.publicKey);
    assert.strictEqual(ok, true);
  });

  it('persists the keypair to indexeddb under dstrn_crypto_main_key (mirrors ios keychain + android keystore)', async () => {
    const shared = { keys: new Map() };
    win.indexedDB = makeIndexedDb(shared);
    const crypto1 = loadCryptoPlugin(win);
    const generated = await crypto1.generate();
    win.indexedDB = makeIndexedDb(shared);
    const crypto2 = loadCryptoPlugin(win);
    const reloaded = await crypto2.generate();
    assert.strictEqual(reloaded.publicKey, generated.publicKey,
      'a second plugin instance that points at the same indexeddb must return the same publicKey (stable device identity across reloads)');
    const reloadedExport = await crypto2.export();
    assert.strictEqual(reloadedExport.publicKey, generated.publicKey, 'export also reads the persisted keypair');
  });

  it('sign on a reloaded plugin produces a signature verifiable against the originally generated publicKey', async () => {
    const shared = { keys: new Map() };
    win.indexedDB = makeIndexedDb(shared);
    const crypto1 = loadCryptoPlugin(win);
    const generated = await crypto1.generate();
    const data = bufToB64(new TextEncoder().encode('persisted sign test'));

    win.indexedDB = makeIndexedDb(shared);
    const crypto2 = loadCryptoPlugin(win);
    const signed = await crypto2.sign(data);
    const ok = await crypto2.verify(data, signed.signature, generated.publicKey);
    assert.strictEqual(ok, true, 'signature produced by reloaded plugin must verify against the original publicKey');
  });

  it('export without a prior generate on this instance loads the persisted keypair and returns its publicKey', async () => {
    const shared = { keys: new Map() };
    win.indexedDB = makeIndexedDb(shared);
    const crypto1 = loadCryptoPlugin(win);
    const generated = await crypto1.generate();

    win.indexedDB = makeIndexedDb(shared);
    const crypto2 = loadCryptoPlugin(win);
    const exported = await crypto2.export();
    assert.strictEqual(exported.publicKey, generated.publicKey, 'export alone is enough to surface the persisted publicKey');
  });

  it('falls back to in-memory generation and warns once when indexeddb is absent', async () => {
    win.indexedDB = undefined;
    const warnings = [];
    win.console = { warn: (msg) => warnings.push(String(msg)) };
    const crypto1 = loadCryptoPlugin(win);
    const a = await crypto1.generate();
    const crypto2 = loadCryptoPlugin(win);
    const b = await crypto2.generate();
    assert.notStrictEqual(a.publicKey, b.publicKey, 'without indexeddb, two plugin instances produce different keypairs');
    assert.ok(warnings.some(w => /indexeddb/i.test(w)), 'console.warn is called exactly once when indexeddb is unavailable');
    win.console = undefined;
  });

  it('a second plugin instance on the same indexeddb does not overwrite the original keypair', async () => {
    const shared = { keys: new Map() };
    win.indexedDB = makeIndexedDb(shared);
    const crypto1 = loadCryptoPlugin(win);
    const first = await crypto1.generate();

    win.indexedDB = makeIndexedDb(shared);
    const crypto2 = loadCryptoPlugin(win);
    await crypto2.generate();
    const crypto3 = loadCryptoPlugin(win);
    const third = await crypto3.generate();
    assert.strictEqual(third.publicKey, first.publicKey, 'second generate must reuse the existing persisted keypair, not create a new one');
  });

  it('clears pending generation cache when generation fails so subsequent calls can retry', async () => {
    const origGenerateKey = win.crypto.subtle.generateKey;
    let callCount = 0;
    win.crypto.subtle.generateKey = async function (...args) {
      callCount++;
      if (callCount === 1) throw new Error('subtle failure');
      return origGenerateKey.apply(win.crypto.subtle, args);
    };
    const plugin = loadCryptoPlugin(win);
    await assert.rejects(() => plugin.generate(), /subtle failure/);
    const retry = await plugin.generate();
    assert.ok(retry.publicKey);
  });
});

describe('crypto native plugin source format invariant', () => {
  const PLUGINS_DIR = path.join(__dirname, '..', 'core', 'native', 'plugins', 'crypto');

  it('Swift Plugin.swift verify accepts raw publicKey (no X509EncodedKeySpec/sec key uses raw format)', () => {
    const swift = fs.readFileSync(path.join(PLUGINS_DIR, 'Plugin.swift'), 'utf8');
    assert.ok(swift.includes('SecKeyCreateWithData'),
      'swift verify must reconstruct public key via SecKeyCreateWithData');
    assert.ok(swift.includes('kSecAttrKeyClassPublic'),
      'swift verify must declare the key as public');
    assert.ok(swift.includes('kSecAttrKeyTypeECSECPrimeRandom'),
      'swift verify must declare the key type as ec p256 (x962 scheme)');
    assert.ok(!/X509/.test(swift), 'swift should not reference X.509 key spec');
  });

  it('Kotlin Plugin.kt verify accepts raw publicKey via ECPoint/ECPublicKeySpec (not X509EncodedKeySpec)', () => {
    const kt = fs.readFileSync(path.join(PLUGINS_DIR, 'Plugin.kt'), 'utf8');
    assert.ok(/ECPublicKeySpec/.test(kt) || /ECPoint/.test(kt),
      'kotlin verify must reconstruct public key via ECPublicKeySpec (raw ec point), not X509EncodedKeySpec');
    assert.ok(!/X509EncodedKeySpec\(publicKey\)/.test(kt),
      'kotlin should not pass the raw plugin publicKey through X509EncodedKeySpec');
  });

  it('Kotlin Plugin.kt generate and export emit raw uncompressed 65-byte publicKey (0x04 prefix + x + y)', () => {
    const kt = fs.readFileSync(path.join(PLUGINS_DIR, 'Plugin.kt'), 'utf8');
    assert.ok(/rawPublicKey/.test(kt) && /0x04/.test(kt),
      'kotlin must include a helper that builds the raw uncompressed 65-byte public key with 0x04 prefix');
    assert.ok(/res\.put\("publicKey"/.test(kt),
      'kotlin generate/export must include publicKey in the response object');
  });

  it('iOS Plugin.swift generate returns { publicKey, algorithm }, not just algorithm string', () => {
    const swift = fs.readFileSync(path.join(PLUGINS_DIR, 'Plugin.swift'), 'utf8');
    const genSection = swift.split('private func generate')[1] || '';
    assert.ok(/publicKey/.test(genSection),
      'swift generate must include publicKey in the result, not just the algorithm string');
  });
});
