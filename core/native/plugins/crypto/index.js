/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 *
 * crypto plugin: js reference implementation
 * ecdsa p256 sha256 using web crypto. the generated keypair is persisted to
 * indexeddb under the alias "dstrn_crypto_main_key" so device identity is
 * stable across page reloads, matching the ios keychain and android keystore
 * behavior in core/native/plugins/crypto/Plugin.{swift,kt}.
 */

var ALGORITHM = 'ECDSA-P256-SHA256';
var ALGO = { name: 'ECDSA', namedCurve: 'P-256' };
var SIGN_ALGO = { name: 'ECDSA', hash: 'SHA-256' };
var DIGEST_DEFAULT = 'SHA-256';
var KEY_ALIAS = 'dstrn_crypto_main_key';
var DB_NAME = 'dstrn_crypto';
var DB_VERSION = 1;
var STORE_NAME = 'keys';

var keyPairPromise = null;
var pendingGenerate = null;
var dbReady = null;
var warnedNoIDB = false;

function bufToB64(buf) {
  var bytes = new Uint8Array(buf);
  var s = '';
  for (var i = 0; i < bytes.byteLength; i++) s += String.fromCharCode(bytes[i]);
  return window.btoa(s);
}

function b64ToBuf(b64) {
  var bin = window.atob(b64);
  var buf = new Uint8Array(bin.length);
  for (var i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

function encodeDerInteger(bytes) {
  var start = 0;
  while (start < bytes.length - 1 && bytes[start] === 0) start++;
  var trimmed = bytes.subarray(start);
  var needsPadding = (trimmed[0] & 0x80) !== 0;
  var len = needsPadding ? trimmed.length + 1 : trimmed.length;
  var out = new Uint8Array(2 + len);
  out[0] = 0x02;
  out[1] = len;
  if (needsPadding) {
    out[2] = 0x00;
    out.set(trimmed, 3);
  } else {
    out.set(trimmed, 2);
  }
  return out;
}

function rawToDer(rawBuf) {
  var raw = new Uint8Array(rawBuf);
  if (raw.length !== 64) return rawBuf;
  var r = encodeDerInteger(raw.subarray(0, 32));
  var s = encodeDerInteger(raw.subarray(32, 64));
  var out = new Uint8Array(2 + r.length + s.length);
  out[0] = 0x30;
  out[1] = r.length + s.length;
  out.set(r, 2);
  out.set(s, 2 + r.length);
  return out.buffer;
}

function copyPadded(src, dest, destOffset) {
  var start = (src.length > 32 && src[0] === 0) ? 1 : 0;
  var trimmed = src.subarray(start);
  var pad = 32 - trimmed.length;
  if (pad > 0) {
    dest.fill(0, destOffset, destOffset + pad);
    dest.set(trimmed, destOffset + pad);
  } else {
    dest.set(trimmed.subarray(0, 32), destOffset);
  }
}

function derToRaw(derBuf) {
  var der = new Uint8Array(derBuf);
  if (der.length === 64) return derBuf;
  if (der.length < 8 || der[0] !== 0x30) return derBuf;
  var offset = (der[1] & 0x80) ? 2 + (der[1] & 0x7f) : 2;
  if (der[offset] !== 0x02) return derBuf;
  var rLen = der[offset + 1];
  var rBytes = der.subarray(offset + 2, offset + 2 + rLen);
  offset += 2 + rLen;
  if (der[offset] !== 0x02) return derBuf;
  var sLen = der[offset + 1];
  var sBytes = der.subarray(offset + 2, offset + 2 + sLen);
  var raw = new Uint8Array(64);
  copyPadded(rBytes, raw, 0);
  copyPadded(sBytes, raw, 32);
  return raw.buffer;
}

function subtle() {
  return (window.crypto && window.crypto.subtle) ? window.crypto.subtle : null;
}

function ensureSubtle() {
  if (!subtle()) return Promise.reject(new Error('crypto.subtle is not available on this platform (needs a secure context)'));
  return Promise.resolve();
}

function openDb() {
  if (dbReady) return dbReady;
  if (typeof window.indexedDB === 'undefined' || !window.indexedDB) {
    dbReady = Promise.resolve(null);
    return dbReady;
  }
  dbReady = new Promise(function (resolve, reject) {
    var req = window.indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = function () {
      var db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { resolve(null); };
    req.onblocked = function () { resolve(null); };
  });
  return dbReady;
}

function dbGet(key) {
  return openDb().then(function (db) {
    if (!db) return null;
    return new Promise(function (resolve) {
      var tx = db.transaction(STORE_NAME, 'readonly');
      var req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = function () { resolve(req.result || null); };
      req.onerror = function () { resolve(null); };
    });
  });
}

function dbPut(key, value) {
  return openDb().then(function (db) {
    if (!db) return false;
    return new Promise(function (resolve) {
      var tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = function () { resolve(true); };
      tx.onerror = function () { resolve(false); };
      tx.onabort = function () { resolve(false); };
    });
  });
}

function loadFromDb() {
  return dbGet(KEY_ALIAS).then(function (record) {
    if (!record || !record.priv) return null;
    var priv = Object.assign({}, record.priv);
    delete priv.key_ops;
    delete priv.ext;
    var pub = Object.assign({}, record.pub);
    delete pub.key_ops;
    delete pub.ext;
    return subtle().importKey('jwk', priv, ALGO, true, ['sign']).then(function (privateKey) {
      return subtle().importKey('jwk', pub, ALGO, true, ['verify']).then(function (publicKey) {
        return { privateKey: privateKey, publicKey: publicKey };
      });
    });
  });
}

function persistToDb(kp) {
  return subtle().exportKey('jwk', kp.privateKey).then(function (privJwk) {
    return subtle().exportKey('jwk', kp.publicKey).then(function (pubJwk) {
      return dbPut(KEY_ALIAS, { priv: privJwk, pub: pubJwk });
    });
  });
}

function exportPublic(kp) {
  return subtle().exportKey('raw', kp.publicKey).then(function (raw) {
    return { publicKey: bufToB64(raw), algorithm: ALGORITHM };
  });
}

function generateImpl() {
  if (pendingGenerate) return pendingGenerate;
  pendingGenerate = ensureSubtle().then(function () {
    var idb = typeof window.indexedDB !== 'undefined' && window.indexedDB;
    if (!idb && !warnedNoIDB) {
      warnedNoIDB = true;
      if (window.console && window.console.warn) {
        window.console.warn('[dstrn/crypto] indexeddb is unavailable; keypair will not survive reloads');
      }
    }
    return loadFromDb();
  }).then(function (existing) {
    if (existing) return existing;
    return subtle().generateKey(ALGO, true, ['sign', 'verify']);
  }).then(function (kp) {
    keyPairPromise = Promise.resolve(kp);
    if (typeof window.indexedDB !== 'undefined' && window.indexedDB) {
      persistToDb(kp).then(function () {});
    }
    return exportPublic(kp);
  }).catch(function (err) {
    pendingGenerate = null;
    throw err;
  });
  return pendingGenerate;
}

function currentKeyPair() {
  if (keyPairPromise) return keyPairPromise;
  return generateImpl().then(function () {
    return keyPairPromise;
  });
}

return {
  generate: function () { return generateImpl(); },

  sign: function (data) {
    return currentKeyPair().then(function (kp) {
      return subtle().sign(SIGN_ALGO, kp.privateKey, b64ToBuf(data));
    }).then(function (sig) {
      return { signature: bufToB64(rawToDer(sig)), algorithm: ALGORITHM };
    });
  },

  verify: function (data, signature, publicKey) {
    return ensureSubtle().then(function () {
      return subtle().importKey('raw', b64ToBuf(publicKey), ALGO, false, ['verify']);
    }).then(function (key) {
      return subtle().verify(SIGN_ALGO, key, derToRaw(b64ToBuf(signature)), b64ToBuf(data));
    });
  },

  digest: function (data, algo) {
    return ensureSubtle().then(function () {
      return subtle().digest(algo || DIGEST_DEFAULT, b64ToBuf(data));
    }).then(function (hash) {
      return bufToB64(hash);
    });
  },

  export: function () {
    return currentKeyPair().then(function (kp) {
      return exportPublic(kp);
    });
  },

  import: function (publicKey) {
    return ensureSubtle().then(function () {
      return subtle().importKey('raw', b64ToBuf(publicKey), ALGO, false, ['verify']);
    }).then(function () {
      return true;
    });
  },
};