/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

(function () {
  if (typeof window === 'undefined') return;
  if (window.dNative) return;
  window.__dstrn_initialized = true;

  const isNative = Boolean(
    window.__dstrn_transport ||
    window.dstrn_native ||
    (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.dstrn) ||
    window.dstrnAndroid ||
    window.__TAURI__
  );
  if (isNative) {
    window.dstrn_native = true;
  }

  if (!window.crypto) window.crypto = {};
  if (!window.crypto.subtle) {
    const zeros = function () { return Promise.resolve(new ArrayBuffer(32)); };
    window.crypto.subtle = {
      digest: zeros,
      importKey: function () { return Promise.resolve({}); },
      exportKey: zeros,
      generateKey: function () { return Promise.resolve({ publicKey: {}, privateKey: {} }); },
      sign: zeros,
      verify: function () { return Promise.resolve(false); }
    };
  }

  if (window.__dstrn_transport && !window.__dstrn_console_patched && typeof console !== 'undefined') {
    window.__dstrn_console_patched = true;
    const oldLog = console.log;
    console.log = function () {
      const msg = Array.from(arguments).join(' ');
      try { window.__dstrn_transport({ type: 'log', message: msg }); } catch { }
      if (oldLog) oldLog.apply(console, arguments);
    };
    const oldErr = console.error;
    console.error = function () {
      const msg = Array.from(arguments).join(' ');
      try { window.__dstrn_transport({ type: 'error', message: msg }); } catch { }
      if (oldErr) oldErr.apply(console, arguments);
    };
  }

  const DEFAULT_TIMEOUT_MS = /* @dstrn-timeout */ 30000 /* @end-dstrn-timeout */;

  const callbacks = Object.create(null);
  const eventListeners = Object.create(null);

  function randomHex(byteLen) {
    if (!window.crypto || typeof window.crypto.getRandomValues !== 'function') {
      throw new Error('crypto: getRandomValues is unavailable');
    }
    const arr = new Uint8Array(byteLen);
    window.crypto.getRandomValues(arr);
    let s = '';
    for (let j = 0; j < byteLen; j++) {
      const b = arr[j] & 0xff;
      s += (b < 16 ? '0' : '') + b.toString(16);
    }
    return s;
  }

  function cleanNativeStack(err) {
    if (!err || !err.stack) return err;
    const lines = String(err.stack).split('\n');
    const filtered = lines.filter(function (l, i) {
      if (i === 0) return true;
      return !l.includes('buildFacadeMethod') && !l.includes('bridgeCall');
    });
    try { err.stack = filtered.join('\n'); } catch { }
    return err;
  }

  function handleResponse(json) {
    let res = json;
    if (typeof json === 'string') {
      try { res = JSON.parse(json); } catch { return; }
    }
    if (!res || typeof res !== 'object') return;
    const entry = callbacks[res.id];
    if (!entry) return;
    if (res.token !== entry.token) return;
    delete callbacks[res.id];
    if (entry.timer) clearTimeout(entry.timer);
    if (res.success) {
      entry.resolve(res.result);
      return;
    }
    entry.reject(cleanNativeStack(new Error(res.result || res.error || 'native call failed')));
  }

  function handleEvent(json) {
    let data = json;
    if (typeof json === 'string') {
      try { data = JSON.parse(json); } catch { return; }
    }
    if (!data || typeof data !== 'object' || !data.event) return;
    const listeners = eventListeners[data.event];
    if (!listeners) return;
    for (let i = 0; i < listeners.length; i++) {
      try { listeners[i](data.payload); } catch { }
    }
  }

  Object.defineProperty(window, '__dstrnNativeResponse', {
    value: handleResponse,
    enumerable: false,
    configurable: false,
    writable: false
  });

  Object.defineProperty(window, '__dstrnNativeEvent', {
    value: handleEvent,
    enumerable: false,
    configurable: false,
    writable: false
  });

  function bridgeCall(module, method, args) {
    return new Promise(function (resolve, reject) {
      const id = randomHex(8);
      const token = randomHex(16);
      const timer = setTimeout(function () {
        const entry = callbacks[id];
        if (!entry) return;
        delete callbacks[id];
        entry.reject(cleanNativeStack(new Error('native: ' + module + '.' + method + ' timed out after ' + DEFAULT_TIMEOUT_MS + 'ms')));
      }, DEFAULT_TIMEOUT_MS);

      callbacks[id] = { resolve: resolve, reject: reject, timer: timer, token: token };

      try {
        if (typeof window.__dstrn_transport === 'function') {
          window.__dstrn_transport({
            id: id,
            token: token,
            module: module,
            method: method,
            args: args || []
          });
        } else {
          clearTimeout(timer);
          delete callbacks[id];
          reject(cleanNativeStack(new Error('native: ' + module + '.' + method + ' has no transport on web')));
        }
      } catch (err) {
        clearTimeout(timer);
        delete callbacks[id];
        reject(cleanNativeStack(err));
      }
    });
  }

  function stripComments(source) {
    let result = '';
    let inString = null;
    let inBlockComment = false;
    let inLineComment = false;
    let escape = false;

    for (let i = 0; i < source.length; i++) {
      const ch = source[i];
      const next = i + 1 < source.length ? source[i + 1] : '';

      if (inLineComment) {
        if (ch === '\n' || ch === '\r') {
          inLineComment = false;
          result += ch;
        }
        continue;
      }

      if (inBlockComment) {
        if (ch === '*' && next === '/') {
          inBlockComment = false;
          i++;
        }
        continue;
      }

      if (inString) {
        result += ch;
        if (escape) {
          escape = false;
        } else if (ch === '\\') {
          escape = true;
        } else if (ch === inString) {
          inString = null;
        }
        continue;
      }

      if (ch === "'" || ch === '"' || ch === '`') {
        inString = ch;
        result += ch;
        continue;
      }

      if (ch === '/' && next === '/') {
        inLineComment = true;
        i++;
        continue;
      }

      if (ch === '/' && next === '*') {
        inBlockComment = true;
        i++;
        continue;
      }

      result += ch;
    }

    return result;
  }

  function getParamNames(fn) {
    if (typeof fn !== 'function') return [];
    const str = stripComments(fn.toString().trim());

    const arrowMatch = str.match(/^(?:async\s+)?([a-zA-Z0-9_$]+)\s*=>/);
    if (arrowMatch) return [arrowMatch[1]];

    const openIdx = str.indexOf('(');
    if (openIdx === -1) return [];

    let depth = 0;
    let inString = null;
    let closeIdx = -1;
    for (let i = openIdx; i < str.length; i++) {
      const ch = str[i];
      const prev = i > 0 ? str[i - 1] : '';
      if (inString) {
        if (ch === inString && prev !== '\\') inString = null;
      } else if (ch === "'" || ch === '"' || ch === '`') {
        inString = ch;
      } else if (ch === '(') {
        depth++;
      } else if (ch === ')') {
        depth--;
        if (depth === 0) {
          closeIdx = i;
          break;
        }
      }
    }
    if (closeIdx === -1) return [];

    const paramsStr = str.slice(openIdx + 1, closeIdx).trim();
    if (!paramsStr) return [];

    const chunks = [];
    let cur = '';
    let pDepth = 0;
    let bDepth = 0;
    let kDepth = 0;
    inString = null;
    for (let i = 0; i < paramsStr.length; i++) {
      const ch = paramsStr[i];
      const prev = i > 0 ? paramsStr[i - 1] : '';
      if (inString) {
        if (ch === inString && prev !== '\\') inString = null;
        cur += ch;
      } else if (ch === "'" || ch === '"' || ch === '`') {
        inString = ch;
        cur += ch;
      } else if (ch === '(') {
        pDepth++;
        cur += ch;
      } else if (ch === ')') {
        pDepth--;
        cur += ch;
      } else if (ch === '{') {
        bDepth++;
        cur += ch;
      } else if (ch === '}') {
        bDepth--;
        cur += ch;
      } else if (ch === '[') {
        kDepth++;
        cur += ch;
      } else if (ch === ']') {
        kDepth--;
        cur += ch;
      } else if (ch === ',' && pDepth === 0 && bDepth === 0 && kDepth === 0) {
        chunks.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) chunks.push(cur.trim());

    return chunks.map(function (chunk) {
      let p = chunk.trim();
      let eqIdx = -1;
      let pD = 0;
      let bD = 0;
      let kD = 0;
      let inStr = null;
      for (let j = 0; j < p.length; j++) {
        const c = p[j];
        const pr = j > 0 ? p[j - 1] : '';
        if (inStr) {
          if (c === inStr && pr !== '\\') inStr = null;
        } else if (c === "'" || c === '"' || c === '`') {
          inStr = c;
        } else if (c === '(') pD++;
        else if (c === ')') pD--;
        else if (c === '{') bD++;
        else if (c === '}') bD--;
        else if (c === '[') kD++;
        else if (c === ']') kD--;
        else if (c === '=' && pD === 0 && bD === 0 && kD === 0) {
          eqIdx = j;
          break;
        }
      }
      if (eqIdx !== -1) p = p.slice(0, eqIdx).trim();
      if (p.startsWith('...')) p = p.slice(3).trim();
      return p;
    }).filter(Boolean);
  }

  function packArgsToParams(fn, args) {
    const paramNames = getParamNames(fn);
    const params = {};
    for (let i = 0; i < args.length; i++) {
      const k = i < paramNames.length ? paramNames[i] : ('arg' + i);
      params[k] = args[i];
    }
    return params;
  }

  function runJsImpl(jsImpl, method, args) {
    try {
      return Promise.resolve(jsImpl[method].apply(jsImpl, args));
    } catch (e) {
      return Promise.reject(cleanNativeStack(e));
    }
  }

  function isUnknownMethodError(err) {
    return Boolean(err && err.message && String(err.message).toLowerCase().indexOf('unknown method') !== -1);
  }

  function bridgeWithFallback(module, method, jsImpl, nativeMethods, args) {
    const params = packArgsToParams(jsImpl && jsImpl[method], args);
    return bridgeCall(module, method, [params]).catch(function (err) {
      if (!isUnknownMethodError(err) || !jsImpl || typeof jsImpl[method] !== 'function') throw err;
      if (nativeMethods) delete nativeMethods[method];
      return runJsImpl(jsImpl, method, args);
    });
  }

  const nativeRoot = {
    call: function (module, method, args) {
      const jsImpl = __DSTRN_PLUGINS__[module];
      const fn = jsImpl && jsImpl[method];
      let rawArgs = args || [];
      if (!Array.isArray(rawArgs)) rawArgs = [rawArgs];
      const nativeMethods = __DSTRN_NATIVE_METHODS__[module];
      if (nativeMethods && nativeMethods[method]) {
        return bridgeWithFallback(module, method, jsImpl, nativeMethods, rawArgs);
      }
      if (jsImpl && typeof jsImpl[method] === 'function') {
        return runJsImpl(jsImpl, method, rawArgs);
      }
      const params = packArgsToParams(fn, rawArgs);
      return bridgeCall(module, method, [params]);
    },
    on: function (event, callback) {
      if (typeof event !== 'string' || typeof callback !== 'function') return function () { };
      if (!eventListeners[event]) eventListeners[event] = [];
      eventListeners[event].push(callback);
      return function () {
        const arr = eventListeners[event];
        if (!arr) return;
        const idx = arr.indexOf(callback);
        if (idx !== -1) arr.splice(idx, 1);
      };
    },
    register: function (name, impl) {
      if (!name || typeof name !== 'string') {
        throw new Error('native: register requires a string name');
      }
      if (name === '__proto__' || name === 'prototype' || name === 'constructor') {
        throw new Error('native: invalid module name');
      }
      if (nativeRoot[name]) {
        throw new Error('native: module ' + name + ' already registered');
      }
      installPluginFacade(nativeRoot, name, impl);
    }
  };

  Object.defineProperty(window, 'dNative', {
    value: nativeRoot,
    configurable: false,
    writable: false,
    enumerable: false
  });

  function installPluginFacade(root, name, jsImpl) {
    root[name] = makeModule(name, jsImpl, __DSTRN_NATIVE_METHODS__[name] || {});
  }

  function makeModule(name, jsImpl, nativeMethods) {
    const facade = {};
    const nm = nativeMethods || {};
    if (jsImpl && typeof jsImpl === 'object') {
      for (const m in jsImpl) {
        if (typeof jsImpl[m] !== 'function') continue;
        buildFacadeMethod(facade, name, m, jsImpl, nm);
      }
    }
    return facade;
  }

  function buildFacadeMethod(facade, module, method, jsImpl, nativeMethods) {
    facade[method] = function () {
      const args = Array.prototype.slice.call(arguments);
      if (nativeMethods && nativeMethods[method]) {
        return bridgeWithFallback(module, method, jsImpl, nativeMethods, args);
      }
      if (jsImpl && typeof jsImpl[method] === 'function') {
        return runJsImpl(jsImpl, method, args);
      }
      return Promise.reject(cleanNativeStack(new Error('native: ' + module + '.' + method + ' has no implementation')));
    };
  }

  const __DSTRN_PLUGINS__ = Object.create(null);
  const __DSTRN_NATIVE_METHODS__ = Object.create(null);

  if (typeof window !== 'undefined') {
    try {
      Object.defineProperty(window, '__DSTRN_NATIVE_METHODS__', {
        get: function () {
          const copy = Object.create(null);
          for (const k in __DSTRN_NATIVE_METHODS__) {
            copy[k] = Object.assign({}, __DSTRN_NATIVE_METHODS__[k]);
          }
          return copy;
        },
        enumerable: false,
        configurable: false
      });
    } catch { }
  }

  Object.defineProperty(window, '__dstrn_install_plugins', {
    value: function (plugins) {
      for (const name in plugins) {
        if (!Object.prototype.hasOwnProperty.call(plugins, name) || name === '__proto__' || name === 'prototype' || name === 'constructor') continue;
        __DSTRN_PLUGINS__[name] = plugins[name];
        installPluginFacade(nativeRoot, name, plugins[name]);
      }
    },
    enumerable: false,
    configurable: false,
    writable: false
  });

  function registerSingle(module, methods) {
    if (!module || module === '__proto__' || module === 'prototype' || module === 'constructor') return;
    const list = Array.isArray(methods) ? methods : Object.keys(methods || {});
    const set = __DSTRN_NATIVE_METHODS__[module] || Object.create(null);
    for (let i = 0; i < list.length; i++) {
      const name = list[i];
      if (name && name !== '__proto__' && name !== 'prototype' && name !== 'constructor') {
        set[name] = true;
      }
    }
    __DSTRN_NATIVE_METHODS__[module] = set;
    if (__DSTRN_PLUGINS__[module]) {
      installPluginFacade(nativeRoot, module, __DSTRN_PLUGINS__[module]);
    }
  }

  Object.defineProperty(window, '__dstrn_register_native_methods', {
    value: function (module, methods) {
      let mapping = module;
      if (typeof mapping === 'string') {
        const trimmed = mapping.trim();
        if (trimmed.charCodeAt(0) === 123) {
          try { mapping = JSON.parse(trimmed); } catch { }
        }
      }
      if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) || methods !== undefined) {
        registerSingle(module, methods);
        return;
      }
      const keys = Object.keys(mapping);
      for (let i = 0; i < keys.length; i++) {
        registerSingle(keys[i], mapping[keys[i]]);
      }
    },
    enumerable: false,
    configurable: false,
    writable: false
  });

  /* @dstrn-plugins */ /* @end-dstrn-plugins */

  function isCryptoKey(k) {
    return Boolean(k && typeof k === 'object' && (k.type === 'public' || k.type === 'private' || k.type === 'secret') && k.algorithm);
  }

  function isCryptoKeyPair(k) {
    return Boolean(k && typeof k === 'object' && k.publicKey && k.privateKey && isCryptoKey(k.publicKey) && isCryptoKey(k.privateKey));
  }

  function deserializeDbValue(v) {
    if (typeof v !== 'string' || !v) return Promise.resolve(v);
    let obj;
    try {
      obj = JSON.parse(v);
    } catch {
      return Promise.resolve(v);
    }
    if (!obj || typeof obj !== 'object') return Promise.resolve(v);
    const nativeCrypto = window.crypto && window.crypto.subtle;
    if (obj._isNativeCryptoKeyPair && nativeCrypto) {
      return Promise.all([
        nativeCrypto.importKey('jwk', obj.publicKeyJwk, obj.algorithm, obj.extractable, obj.publicUsages || []),
        nativeCrypto.importKey('jwk', obj.privateKeyJwk, obj.algorithm, obj.extractable, obj.privateUsages || [])
      ]).then(function (keys) {
        return { publicKey: keys[0], privateKey: keys[1] };
      }).catch(function () {
        return undefined;
      });
    }
    if (obj._isNativeCryptoKey && nativeCrypto) {
      return nativeCrypto.importKey('jwk', obj.jwk, obj.algorithm, obj.extractable, obj.usages || []).catch(function () {
        return undefined;
      });
    }
    if (obj._isArrayBuffer) {
      return Promise.resolve(b64toBuf(obj.b64));
    }
    if (obj._isString) {
      return Promise.resolve(obj.val);
    }
    return Promise.resolve(obj);
  }

  function serializeDbValue(value) {
    const cname = value && value.constructor ? value.constructor.name : '';
    const nativeCrypto = window.crypto && window.crypto.subtle;
    if (isCryptoKeyPair(value)) {
      if (!nativeCrypto) return Promise.resolve(JSON.stringify({ _cryptoKey: true }));
      return Promise.all([
        nativeCrypto.exportKey('jwk', value.publicKey),
        nativeCrypto.exportKey('jwk', value.privateKey)
      ]).then(function (keys) {
        return JSON.stringify({
          _isNativeCryptoKeyPair: true,
          publicKeyJwk: keys[0],
          privateKeyJwk: keys[1],
          algorithm: value.publicKey.algorithm,
          extractable: value.publicKey.extractable,
          publicUsages: value.publicKey.usages,
          privateUsages: value.privateKey.usages
        });
      });
    }
    if (isCryptoKey(value) || cname === 'CryptoKey') {
      if (!nativeCrypto) return Promise.resolve(JSON.stringify({ _cryptoKey: true }));
      return nativeCrypto.exportKey('jwk', value).then(function (jwk) {
        return JSON.stringify({
          _isNativeCryptoKey: true,
          jwk: jwk,
          type: value.type,
          algorithm: value.algorithm,
          extractable: value.extractable,
          usages: value.usages
        });
      });
    }
    if (cname === 'ArrayBuffer') {
      return Promise.resolve(JSON.stringify({ _isArrayBuffer: true, b64: bufToB64(value) }));
    }
    if (typeof value === 'string') {
      return Promise.resolve(JSON.stringify({ _isString: true, val: value }));
    }
    return Promise.resolve(JSON.stringify(value));
  }

  function patchIndexedDB(idb) {
    idb.open = function () {
      const req = { onsuccess: null, onerror: null, onupgradeneeded: null };
      const mockDB = {
        transaction: function () {
          return {
            objectStore: function () {
              return {
                get: function (key) {
                  const r = { onsuccess: null, onerror: null };
                  bridgeCall('auth', 'db_get', [{ key: String(key) }])
                    .then(deserializeDbValue)
                    .then(function (val) {
                      r.result = val;
                      if (r.onsuccess) r.onsuccess({ target: r });
                    })
                    .catch(function () {
                      r.result = undefined;
                      if (r.onsuccess) r.onsuccess({ target: r });
                    });
                  return r;
                },
                put: function (value, key) {
                  const r = { onsuccess: null, onerror: null };
                  serializeDbValue(value)
                    .then(function (serialized) {
                      return bridgeCall('auth', 'db_set', [{ key: String(key), value: serialized }]);
                    })
                    .then(function () {
                      if (r.onsuccess) r.onsuccess({ target: r });
                    })
                    .catch(function () {
                      if (r.onerror) r.onerror({ target: r });
                    });
                  return r;
                }
              };
            }
          };
        },
        objectStoreNames: { contains: function () { return true; } },
        createObjectStore: function () { }
      };

      setTimeout(function () {
        req.result = mockDB;
        if (req.onsuccess) req.onsuccess({ target: req });
      }, 0);
      return req;
    };
  }

  function b64toBuf(b64) {
    const bin = window.atob(b64);
    const buf = new ArrayBuffer(bin.length);
    const view = new Uint8Array(buf);
    for (let i = 0; i < bin.length; i++) view[i] = bin.charCodeAt(i);
    return buf;
  }

  function bufToB64(buf) {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.byteLength; i++) s += String.fromCharCode(bytes[i]);
    return window.btoa(s);
  }

  if (isNative) {
    if (typeof window !== 'undefined') {
      if (!window.indexedDB) window.indexedDB = {};
      patchIndexedDB(window.indexedDB);
    } else if (typeof indexedDB !== 'undefined' && indexedDB) {
      patchIndexedDB(indexedDB);
    }
  }

  if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) {
    console.log('[native] runtime initialized (web)');
  }
})();