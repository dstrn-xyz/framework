/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { createStateAccessors, installState } from '../support/StateRecord.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';

export const SYM_MODEL_CLASS_STATE = Symbol('modelClassState');
export const SYM_MODEL_INSTANCE_STATE = Symbol('modelInstanceState');
export const SYM_MODEL_QUERY_STATE = Symbol('modelQueryState');
const SYM_DRIVER_STATE = Symbol('driverState');
const SYM_DB_STATE = Symbol('dbState');
const SYM_QUERY_FLAGS = Symbol('queryFlags');
export const SYM_TABLE_QUERY_STATE = Symbol('tableQueryState');

let classOpsGeneration = 0;
let modelDbGeneration = 0;

function createModelClassState(owner) {
  return {
    owner,
    lifecycleListeners: null,
    resolvedCasts: undefined,
    resolvedHidden: null,
    resolvedHiddenSet: null,
    relationNamesSet: null,
    relationsDefined: false,
    hasTimestamps: undefined,
    db: null,
    dummyInstance: null,
    definedAttrs: null,
    ops: null,
    resolvedOps: null,
    resolvedOpsGeneration: -1,
    resolvedDb: null,
    resolvedDbGeneration: -1,
    resolvedFactory: null
  };
}

function ownClassState(modelClass) {
  if (!modelClass || (typeof modelClass !== 'function' && typeof modelClass !== 'object')) return null;
  const state = modelClass[SYM_MODEL_CLASS_STATE];
  return state && state.owner === modelClass ? state : null;
}

export function getModelClassState(modelClass) {
  let state = ownClassState(modelClass);
  if (!state && modelClass && (typeof modelClass === 'function' || typeof modelClass === 'object')) {
    // a proxy wrapping a model class forwards the wrapped class descriptor
    // so the wrapped record is shared instead of shadowed on the proxy
    const desc = Object.getOwnPropertyDescriptor(modelClass, SYM_MODEL_CLASS_STATE);
    if (desc?.value && typeof desc.value === 'object') {
      state = desc.value;
    }
  }
  if (!state) {
    state = installState(modelClass, SYM_MODEL_CLASS_STATE, createModelClassState(modelClass));
  }
  return state;
}

export function registerModelClassOps(modelBase, ops) {
  const state = getModelClassState(modelBase);
  if (state) state.ops = ops;
  classOpsGeneration++;
}

function resolveInheritedClassValue(modelClass, generation, cacheField, generationField, pick) {
  if (!modelClass || (typeof modelClass !== 'function' && typeof modelClass !== 'object')) return null;
  const own = ownClassState(modelClass);
  if (own?.[cacheField] && own[generationField] === generation) return own[cacheField];
  let curr = modelClass;
  while (curr && curr !== Function.prototype) {
    const value = pick(curr[SYM_MODEL_CLASS_STATE]);
    if (value) {
      const target = getModelClassState(modelClass);
      if (target) {
        target[cacheField] = value;
        target[generationField] = generation;
      }
      return value;
    }
    curr = Object.getPrototypeOf(curr);
  }
  return null;
}

export function getModelClassOps(modelClass) {
  return resolveInheritedClassValue(modelClass, classOpsGeneration, 'resolvedOps', 'resolvedOpsGeneration', (state) => state?.ops);
}

export function getModelQueryState(qb) {
  if (!qb || typeof qb !== 'object') return null;
  return qb[SYM_MODEL_QUERY_STATE] ?? null;
}

export function getTableQueryState(tq) {
  if (!tq || typeof tq !== 'object') return null;
  return tq[SYM_TABLE_QUERY_STATE] ?? null;
}

export function readModelKey(model, col) {
  if (!model || typeof model !== 'object') return undefined;
  const val = model[col];
  if (val !== undefined) return val;
  const ops = getModelClassOps(model.constructor);
  return ops?.readAttr ? ops.readAttr(model, col) : undefined;
}

export function getModelDb(modelClass) {
  return resolveInheritedClassValue(modelClass, modelDbGeneration, 'resolvedDb', 'resolvedDbGeneration', (state) => state?.db);
}

export function setModelDb(modelClass, db) {
  const state = getModelClassState(modelClass);
  if (state) state.db = db;
  modelDbGeneration++;
}

function createDriverStateRecord() {
  return {
    verifiedTables: new Set(),
    loadTablesPromise: null,
    pkCache: new Map(),
    pkPromises: new Map(),
    columnCache: new Map(),
    columnPromises: new Map(),
    probeCache: new Map(),
    probePromises: new Map(),
    lastTableLoadError: null,
    pool: null
  };
}

const driverStateAccessors = createStateAccessors(SYM_DRIVER_STATE, createDriverStateRecord);

export function getDriverState(driver) {
  if (!driver || typeof driver !== 'object') return null;
  return driverStateAccessors.ensure(driver);
}

function readDriverState(driver) {
  if (!driver || typeof driver !== 'object') return null;
  return driver[SYM_DRIVER_STATE] ?? null;
}

function ownDbRecord(db) {
  if (!db || typeof db !== 'object') return null;
  return db[SYM_DB_STATE] ?? null;
}

const dbStateAccessors = createStateAccessors(SYM_DB_STATE, () => ({ activeDriver: null, pendingVerified: null }));

function ensureDbRecord(db) {
  return dbStateAccessors.ensure(db);
}

function resolveDbDriver(db) {
  if (!db || typeof db !== 'object') return null;
  const record = ownDbRecord(db);
  if (record?.activeDriver) return record.activeDriver;
  const desc = Object.getOwnPropertyDescriptor(db, 'driver');
  return desc && 'value' in desc ? desc.value : null;
}

export function setActiveDbDriver(db, driver) {
  if (!db || typeof db !== 'object') return;
  const record = ensureDbRecord(db);
  if (!driver) {
    record.activeDriver = null;
    return;
  }
  record.activeDriver = driver;
  const pending = record.pendingVerified;
  if (pending && pending.size > 0) {
    const target = getDriverState(driver).verifiedTables;
    for (const t of pending) target.add(t);
    record.pendingVerified = null;
  }
}

export function getDbVerifiedTables(db) {
  if (!db || typeof db !== 'object') return null;
  const driver = resolveDbDriver(db);
  if (driver) {
    const state = readDriverState(driver);
    if (state) return state.verifiedTables;
  }
  return ownDbRecord(db)?.pendingVerified ?? null;
}

export function ensureDbVerifiedTables(db) {
  if (!db || typeof db !== 'object') return new Set();
  const driver = resolveDbDriver(db);
  if (driver) {
    const state = readDriverState(driver);
    if (state) return state.verifiedTables;
  }
  const record = ensureDbRecord(db);
  if (!record.pendingVerified) record.pendingVerified = new Set();
  return record.pendingVerified;
}

export function withQueryFlags(flags, extra = {}) {
  const opts = { ...extra };
  installState(opts, SYM_QUERY_FLAGS, flags);
  return opts;
}

export function getQueryFlags(opts) {
  if (!opts || typeof opts !== 'object') return null;
  return opts[SYM_QUERY_FLAGS] ?? null;
}

// migration and seeder runs swap process global bindings so runs serialize behind one in-process lock shared by both runners
let runLockTail = Promise.resolve();
let activeRunHolder = null;
const runLockStorage = new AsyncLocalStorage();

export function withRunLock(fn) {
  // holder identity distinguishes a genuinely nested call from a detached continuation of a finished run that still carries the old store
  const holder = runLockStorage.getStore();
  if (holder && holder === activeRunHolder) {
    throw new DiagnosticError('nested migration or seeder runs are not allowed inside a running migration or seeder', {
      for: 'migrations.lock',
      received: 'nested run',
      expected: 'a single top level migration or seeder run',
      tip: 'move the nested run out of the migration or seeder body'
    });
  }
  const run = runLockTail.then(async () => {
    const token = {};
    activeRunHolder = token;
    try {
      return await runLockStorage.run(token, fn);
    } finally {
      if (activeRunHolder === token) activeRunHolder = null;
    }
  });
  runLockTail = run.then(() => { }, () => { });
  return run;
}

export function copyQueryFlags(src, target) {
  const flags = getQueryFlags(src);
  if (flags && target && typeof target === 'object') {
    const existing = target[SYM_QUERY_FLAGS];
    if (existing && existing !== flags) {
      for (const key of Object.keys(existing)) delete existing[key];
      Object.assign(existing, flags);
    } else if (!existing) {
      installState(target, SYM_QUERY_FLAGS, flags);
    }
  }
  return target;
}