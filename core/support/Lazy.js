/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { getBoundMethod } from './RuntimeRegistry.js';

const _cache = new Map();

function wrapModule(m) {
  const def = m?.default;
  if (def !== undefined && (typeof def === 'object' || typeof def === 'function') && def !== null) {
    return new Proxy(def, {
      get(target, prop, receiver) {
        if (prop in target) {
          const value = Reflect.get(target, prop, target);
          return typeof value === 'function' ? getBoundMethod(target, prop, value) : value;
        }
        return Reflect.get(m, prop, receiver);
      },
      has(target, prop) {
        return prop in target || (m !== null && typeof m === 'object' && prop in m);
      }
    });
  }
  return def ?? m;
}

export async function lazyImport(specifier, callerUrl = null) {
  const target = callerUrl && specifier.startsWith('.') ? new URL(specifier, callerUrl).href : specifier;
  const cached = _cache.get(target);
  if (cached) return cached;

  const promise = import(target).then((m) => {
    const mod = wrapModule(m);
    _cache.set(target, mod);
    return mod;
  }).catch((err) => {
    _cache.delete(target);
    throw err;
  });

  _cache.set(target, promise);
  return promise;
}