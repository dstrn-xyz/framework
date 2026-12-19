/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

let activeApp = null;
let activeLogger = null;
const loadedEnvKeys = new Set();
const SYM_DEFERRED_BINDER = Symbol('deferredBinder');
const SYM_BOUND_METHODS = Symbol('boundMethods');
let hashResetters = null;
let translationCacheClearer = null;
let authCacheClearer = null;

export function getActiveApp() {
  return activeApp;
}

export function setActiveApp(app) {
  activeApp = app || null;
}

export function clearActiveApp(app = null) {
  if (!app || activeApp === app) {
    activeApp = null;
  }
}

export function getActiveLogger() {
  return activeLogger;
}

export function setActiveLogger(logger) {
  activeLogger = logger || null;
}

export function clearActiveLogger(logger = null) {
  if (!logger || activeLogger === logger) {
    activeLogger = null;
  }
}

export function getLoadedEnvKeys() {
  return loadedEnvKeys;
}

export function registerHashResetters(resetters) {
  hashResetters = resetters;
}

export function resetPepperCache() {
  if (hashResetters?.resetPepperCache) hashResetters.resetPepperCache();
}

export function resetEncryptionKeyCache() {
  if (hashResetters?.resetEncryptionKeyCache) hashResetters.resetEncryptionKeyCache();
}

export function registerTranslationCacheClearer(fn) {
  translationCacheClearer = fn;
}

export function clearTranslationCache() {
  if (translationCacheClearer) translationCacheClearer();
}

export function registerAuthCacheClearer(fn) {
  authCacheClearer = fn;
}

export function clearAuthCache() {
  if (authCacheClearer) authCacheClearer();
}

export function setDeferredBinder(map, fn) {
  if (!map || typeof fn !== 'function') return;
  let record = map[SYM_DEFERRED_BINDER];
  if (!record) {
    record = { fn: null };
    Object.defineProperty(map, SYM_DEFERRED_BINDER, { value: record });
  }
  record.fn = fn;
}

export function consumeDeferredBinder(map) {
  if (!map) return null;
  const record = map[SYM_DEFERRED_BINDER];
  if (!record?.fn) return null;
  const fn = record.fn;
  record.fn = null;
  return fn;
}

export const SYM_FACADE_MISS = Symbol('facadeMiss');

/**
 * build a delegating facade proxy over a lazily resolved target
 * specialGet handles named properties first and returns SYM_FACADE_MISS to fall through to resolve
 * fakeSlot handles the fake and restore properties before specialGet when provided
 * resolve returns the current delegation target or null, onMissing decides the no target outcome
 * set and delete delegate to the resolved target unless delegateSet or delegateDelete is false
 * @param {object} options - resolve, specialGet, specialHas, onMissing, hasProp, setProp, deleteProp, delegate flags and fakeSlot with activate and restore
 * @returns {object} facade proxy delegating bound methods to the resolved target
 */
export function makeFacadeProxy({ resolve, specialGet = null, specialHas = null, onMissing = null, hasProp = null, setProp = null, deleteProp = null, delegateSet = true, delegateDelete = true, fakeSlot = null }) {
  const resolveTarget = (prop) => (typeof resolve === 'function' ? resolve(prop) : null);
  return new Proxy({}, {
    get(target, prop) {
      if (fakeSlot) {
        if (prop === 'fake') return fakeSlot.activate;
        if (prop === 'restore') return fakeSlot.restore;
      }
      if (specialGet) {
        const special = specialGet(prop);
        if (special !== SYM_FACADE_MISS) return special;
      }
      const owner = resolveTarget(prop);
      if (!owner) {
        if (onMissing) return onMissing(prop);
        return undefined;
      }
      const val = owner[prop];
      return typeof val === 'function' ? getBoundMethod(owner, prop, val) : val;
    },
    set(target, prop, value) {
      if (setProp) return setProp(target, prop, value);
      if (delegateSet) {
        const owner = resolveTarget(prop);
        if (owner) {
          owner[prop] = value;
          return true;
        }
      }
      target[prop] = value;
      return true;
    },
    has(target, prop) {
      if (fakeSlot && (prop === 'fake' || prop === 'restore')) return true;
      if (specialHas?.(prop)) return true;
      if (hasProp) return hasProp(target, prop);
      const owner = resolveTarget(prop);
      return owner ? prop in owner : prop in target;
    },
    deleteProperty(target, prop) {
      if (deleteProp) return deleteProp(target, prop);
      if (delegateDelete) {
        const owner = resolveTarget(prop);
        if (owner) {
          return delete owner[prop];
        }
      }
      return delete target[prop];
    }
  });
}

export function getBoundMethod(target, prop, fn) {
  let cache = target[SYM_BOUND_METHODS];
  if (!cache) {
    if (!Object.isExtensible(target)) {
      return fn.bind(target);
    }
    cache = new Map();
    Object.defineProperty(target, SYM_BOUND_METHODS, { value: cache });
  }
  let entry = cache.get(prop);
  if (!entry || entry.fn !== fn) {
    entry = { fn, bound: fn.bind(target) };
    cache.set(prop, entry);
  }
  return entry.bound;
}