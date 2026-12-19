/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 */

import { types } from 'node:util';

// canonical state storage: one record per object under one module-owned
// non enumerable symbol with an immutable binding. the record fields stay
// mutable, the binding never changes after installation. leaf module with
// no framework imports so every state module can depend on it without cycles

function differentRecordError() {
  const frames = new Error().stack.split('\n').slice(3, 6).join(' ');
  return new TypeError(`state symbol already installed on target with a different record (${frames})`);
}

function defineState(obj, symbol, record) {
  try {
    Object.defineProperty(obj, symbol, {
      value: record,
      writable: false,
      enumerable: false,
      configurable: false
    });
  } catch (err) {
    throw new TypeError(`cannot install state record on target (${err.message})`, { cause: err });
  }
}

function assignViaAccessor(obj, symbol, record, desc) {
  if (typeof desc.set !== 'function') {
    throw new TypeError('state symbol already installed on target without a setter');
  }
  let current;
  try {
    current = obj[symbol];
  } catch {
    current = undefined;
  }
  if (current && typeof current === 'object') {
    if (current === record) return current;
    // a proxy forwards the wrapped target descriptor so the wrapped record stays canonical
    if (types.isProxy(obj)) return current;
    throw differentRecordError();
  }
  try {
    obj[symbol] = record;
  } catch {
    defineState(obj, symbol, record);
  }
  return record;
}

function findPrototypeAccessor(obj, symbol) {
  let proto = Object.getPrototypeOf(obj);
  while (proto) {
    const desc = Object.getOwnPropertyDescriptor(proto, symbol);
    if (desc) return 'value' in desc ? null : desc;
    proto = Object.getPrototypeOf(proto);
  }
  return null;
}

export function installState(obj, symbol, record) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) {
    throw new TypeError('cannot install state on a non object target');
  }
  if (!record || typeof record !== 'object') {
    throw new TypeError('state record must be an object');
  }
  const existing = Object.getOwnPropertyDescriptor(obj, symbol);
  if (existing) {
    if (!('value' in existing)) {
      return assignViaAccessor(obj, symbol, record, existing);
    }
    if (existing.value && typeof existing.value === 'object') {
      if (existing.value === record) return existing.value;
      // a proxy forwards the wrapped target descriptor so the wrapped record stays canonical
      if (types.isProxy(obj)) return existing.value;
      throw differentRecordError();
    }
    throw new TypeError('state symbol already installed on target without a record');
  }
  const protoDesc = findPrototypeAccessor(obj, symbol);
  if (protoDesc) {
    return assignViaAccessor(obj, symbol, record, protoDesc);
  }
  defineState(obj, symbol, record);
  return record;
}

export function hasOwnState(obj, symbol) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return false;
  return Object.getOwnPropertyDescriptor(obj, symbol) !== undefined;
}

// shared register get ensure trio so state modules do not each reimplement
// the same guards around installState
export function createStateAccessors(symbol, createRecord = null) {
  function register(obj, record) {
    if (!obj || (typeof obj !== 'object' && typeof obj !== 'function') || !record || typeof record !== 'object') return null;
    return installState(obj, symbol, record);
  }
  function get(obj) {
    if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return null;
    return obj[symbol] ?? null;
  }
  function ensure(obj) {
    let state = get(obj);
    if (!state && createRecord) {
      state = register(obj, createRecord());
    }
    return state;
  }
  return { register, get, ensure };
}
