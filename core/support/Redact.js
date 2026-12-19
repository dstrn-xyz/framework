/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

const SENSITIVE_KEYS = new Set([
  'password', 'password_confirmation', 'token', 'secret',
  'authorization', 'card_number', 'credit_card', 'cvv', 'cvc',
  'api_key', 'apikey', 'access_token', 'refresh_token',
  'pwd', 'pass', 'apitoken', 'hash', 'key', 'private_key',
  'privatekey', 'cookie', 'auth', 'remember_token', 'session', 'csrf'
]);
const SENSITIVE_NEEDLES = ['password', 'secret', 'token', 'apikey', 'creditcard', 'cardnumber', 'privatekey', 'hash'];
const MAX_REDACT_DEPTH = 4;
const MAX_REDACT_KEYS = 100;
const MAX_REDACT_ARRAY = 100;

export function isSensitiveKey(key, value, hidden = []) {
  if (typeof key !== 'string') return false;
  if (hidden.includes(key)) return true;
  const lower = key.toLowerCase();
  if (SENSITIVE_KEYS.has(lower)) return true;
  const compact = lower.replace(/[^a-z0-9]/g, '');
  if (compact !== lower && SENSITIVE_KEYS.has(compact)) return true;
  for (let i = 0; i < SENSITIVE_NEEDLES.length; i++) {
    if (compact.includes(SENSITIVE_NEEDLES[i])) return true;
  }
  if (compact === 'key' || compact.endsWith('key')) {
    if (typeof value === 'string' && value.length > 12) return true;
  }
  return false;
}

export function safeReadValue(obj, key) {
  try {
    return obj[key];
  } catch {
    return '[Unreadable]';
  }
}

function hasOwnKeys(obj) {
  try {
    for (const k in obj) {
      if (Object.hasOwn(obj, k)) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function readValue(value, key, safeRead) {
  return safeRead ? safeReadValue(value, key) : value[key];
}

function modelHidden(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  let ctor;
  try {
    ctor = value.constructor;
  } catch {
    return null;
  }
  if (!ctor || ctor === Object) return null;
  try {
    if (typeof ctor.getHidden === 'function') {
      const resolved = ctor.getHidden();
      if (Array.isArray(resolved)) return resolved.filter((item) => typeof item === 'string');
    }
  } catch { }
  const collected = new Set();
  let found = false;
  try {
    let current = ctor;
    while (current && current !== Function.prototype) {
      if (Array.isArray(current.hidden)) {
        found = true;
        for (const item of current.hidden) {
          if (typeof item === 'string') collected.add(item);
        }
      }
      current = Object.getPrototypeOf(current);
    }
  } catch { }
  return found ? [...collected] : null;
}

function isErrorValue(value) {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

function modelSource(value, hidden) {
  if (!hidden) return value;
  try {
    if (typeof value.toJSON !== 'function') return value;
    const json = value.toJSON();
    return json && typeof json === 'object' && !Array.isArray(json) ? json : value;
  } catch {
    return value;
  }
}

function walk(value, seen, depth, options) {
  if (typeof value !== 'object' || value === null) return value;
  if (Buffer.isBuffer(value)) {
    return options.bufferMode === 'passthrough' ? value : '[Buffer]';
  }
  if (options.leafPassthrough && (value instanceof Date || value instanceof RegExp)) {
    return value;
  }
  const diagnostic = options.overflowMode === 'diagnostic';
  if (!diagnostic && depth >= options.maxDepth) {
    return Array.isArray(value) ? '[Array]' : '[Object]';
  }
  if (seen.has(value)) return '[Circular]';
  if (isErrorValue(value) && options.onError) {
    seen.add(value);
    try {
      return options.onError(value, seen, depth, (child, childDepth) => walk(child, seen, childDepth, options));
    } finally {
      seen.delete(value);
    }
  }
  if (diagnostic && depth > options.maxDepth) {
    if (Array.isArray(value)) return value.length ? [0] : [];
    return hasOwnKeys(value) ? { _: 0 } : {};
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const len = Math.min(value.length, options.maxArray);
      if (options.preserveArrayLength) {
        const out = new Array(value.length);
        for (let i = 0; i < len; i++) {
          out[i] = walk(readValue(value, i, options.safeRead), seen, depth + 1, options);
        }
        return out;
      }
      const out = [];
      for (let i = 0; i < len; i++) {
        out.push(walk(readValue(value, i, options.safeRead), seen, depth + 1, options));
      }
      return out;
    }
    const ownHidden = modelHidden(value);
    const effectiveHidden = ownHidden && ownHidden.length > 0
      ? [...new Set([...(options.hidden || []), ...ownHidden])]
      : options.hidden;
    const source = modelSource(value, ownHidden);
    const copy = {};
    let keys;
    try {
      keys = Object.keys(source);
    } catch {
      return '[Unreadable]';
    }
    const len = Math.min(keys.length, options.maxKeys);
    for (let i = 0; i < len; i++) {
      const k = keys[i];
      const v = readValue(source, k, options.safeRead);
      if (isSensitiveKey(k, v, effectiveHidden)) {
        copy[k] = '[REDACTED]';
      } else if (typeof v === 'object' && v !== null) {
        const childOptions = k === 'attributes' && ownHidden ? { ...options, hidden: effectiveHidden } : options;
        copy[k] = walk(v, seen, depth + 1, childOptions);
      } else {
        copy[k] = v;
      }
    }
    return copy;
  } finally {
    seen.delete(value);
  }
}

export function redact(value, seen = new WeakSet(), depth = 0, options = {}) {
  const resolved = {
    maxDepth: options.maxDepth ?? MAX_REDACT_DEPTH,
    maxKeys: options.maxKeys ?? MAX_REDACT_KEYS,
    maxArray: options.maxArray ?? MAX_REDACT_ARRAY,
    hidden: options.hidden ?? [],
    overflowMode: options.overflowMode ?? 'placeholder',
    leafPassthrough: options.leafPassthrough ?? false,
    bufferMode: options.bufferMode ?? 'token',
    safeRead: options.safeRead ?? false,
    preserveArrayLength: options.preserveArrayLength ?? false,
    onError: options.onError ?? null
  };
  return walk(value, seen, depth, resolved);
}