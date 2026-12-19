/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import crypto from 'node:crypto';
import DB from './Database.js';
import Hash from '../support/Hash.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { inferTableName, snakeCase } from '../support/Inflector.js';
import { resolveTimestampValue, resolveInsertId, uncastData } from './SqlHelpers.js';
import app from '../facades/app.js';
import { formatDate } from '../support/Helpers.js';
import Env from '../support/Env.js';
import { parseDate } from '../support/InternalHelpers.js';
import { resolveRelationKey, resolveForeignKey, applyRelationConditions } from '../support/ModelKey.js';
import ModelQueryBuilder, { CHAINABLE_QUERY_METHODS, TERMINAL_QUERY_METHODS, SYM_EAGER_LOAD } from './ModelQueryBuilder.js';
import { createPendingFactory } from './Factory.js';
import {
  getModelClassState,
  registerModelClassOps,
  getModelDb,
  setModelDb,
  getModelQueryState,
  SYM_MODEL_INSTANCE_STATE
} from './ModelState.js';
import { getActiveApp } from '../support/RuntimeRegistry.js';

let ModelProxy;
const HYDRATE_SENTINEL = Symbol('model_hydrate');

class Model {
  static ModelQueryBuilder = ModelQueryBuilder;

  /**
   * attributes to hide from json serialization
   * @type {string[]}
   */
  static hidden = ['password', 'token', 'secret', 'api_key', 'remember_token'];
  static visible = null;
  static casts = {};
  static fillable = [];
  static guarded = ['*'];

  static #warnedTables = new Set();
  static #PASSTHROUGH_PROPS = new Set(['name', 'prototype', 'constructor', 'toString', 'then']);
  static #QUERY_METHODS = new Set([
    'all', 'find', 'get', 'first', 'firstWhere', 'firstOrCreate', 'updateOrCreate', 'latest', 'paginate', 'with', 'when', 'unless',
    ...CHAINABLE_QUERY_METHODS.filter(m => m !== 'table'),
    ...TERMINAL_QUERY_METHODS
  ]);
  static #CAST_ALIASES = {
    array: 'json',
    object: 'json',
    bool: 'boolean',
    integer: 'int',
    double: 'float',
    real: 'float',
    timestamp: 'datetime'
  };

  static {
    const modelOps = {
      readAttr: (instance, key) => (#state in instance ? instance.#state.attributes[key] : undefined),
      getRelations: (instance) => (#state in instance ? instance.#state.relations : null),
      ensureRelations: (instance) => (#state in instance ? (instance.#state.relations ||= {}) : null),
      hasInstanceRecord: (instance) => #state in instance,
      hydrate: (ModelClass, row) => Model.#hydrateModel(ModelClass, row),
      hydrateBatch: (ModelClass, rows, extractPivot) => Model.#hydrateBatch(ModelClass, rows, extractPivot),
      defineAttributeAccessors: (modelClass, keys) => Model.#defineAttributeAccessors(modelClass, keys),
      uncastValue: (modelClass, value, type) => Model.#uncastValue(modelClass, value, type),
      defineRelationProperty: (target, name) => Model.#defineRelationProperty(target, name),
      instanceRecord: (instance) => (#state in instance ? instance.#state : null)
    };
    registerModelClassOps(Model, modelOps);

    // subclasses are proxied so query statics forward to a builder bound to the subclass, models never redeclare them
    ModelProxy = new Proxy(Model, {
      get(target, prop, receiver) {
        if (typeof prop === 'string') {
          if (Model.#PASSTHROUGH_PROPS.has(prop)) {
            return Reflect.get(target, prop, receiver);
          }

          const currentApp = getActiveApp();
          if (currentApp && currentApp.env === 'local' && receiver !== target && receiver.name && currentApp.models && !currentApp.models[receiver.name]) {
            currentApp.models[receiver.name] = receiver;
          }

          if (prop === 'query') {
            return () => new (receiver.ModelQueryBuilder || target.ModelQueryBuilder)(receiver);
          }

          if (Model.#QUERY_METHODS.has(prop)) {
            return (...args) => {
              const qb = new (receiver.ModelQueryBuilder || target.ModelQueryBuilder)(receiver);
              return qb[prop](...args);
            };
          }

          // findBy<Column> is synthesized here so models get dynamic finders without generated methods on every subclass
          if (prop.startsWith('findBy') && prop.length > 6) {
            const column = snakeCase(prop.slice(6));
            return (value) => receiver.where({ [column]: value }).first();
          }
        }
        return Reflect.get(target, prop, receiver);
      }
    });

    registerModelClassOps(ModelProxy, modelOps);
  }

  #state;

  get [SYM_MODEL_INSTANCE_STATE]() {
    return #state in this ? this.#state : undefined;
  }

  set [SYM_MODEL_INSTANCE_STATE](value) {
    this.#state = value;
  }

  // the explicit set separates caller assignment from defaults and hydration, which is what stops timestamp handling from overwriting a deliberate updated_at
  static #markExplicit(instance, key) {
    if (!instance.#state.explicitAttrs) {
      instance.#state.explicitAttrs = new Set();
    }
    instance.#state.explicitAttrs.add(key);
  }

  static #isExplicit(instance, key) {
    return Boolean(instance.#state.explicitAttrs?.has(key));
  }

  static #clearExplicit(instance) {
    if (instance.#state.explicitAttrs) {
      instance.#state.explicitAttrs.clear();
    }
  }

  static #parseNumeric(value, isFloat) {
    if (value === '') return null;
    const n = isFloat ? parseFloat(value) : parseInt(value, 10);
    return isNaN(n) ? value : n;
  }

  static #parseNumericStrict(value, isFloat) {
    if (value === '') return null;
    let text = null;
    if (typeof value === 'number' || typeof value === 'bigint') text = String(value);
    else if (typeof value === 'string') text = value.trim();
    const pattern = isFloat ? /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/ : /^[+-]?\d+$/;
    if (text === null || !pattern.test(text) || !Number.isFinite(Number(text))) {
      throw new DiagnosticError(
        `cannot cast value "${value}" to ${isFloat ? 'float' : 'int'}`,
        {
          for: 'cast',
          received: value,
          expected: isFloat ? 'a finite number' : 'an integer',
          tip: 'pass a fully numeric value for numeric casts'
        }
      );
    }
    return Number(text);
  }

  static #wrapError(err, modelClass, operation, received, tip) {
    if (err?.name === 'SkipSeederError') {
      throw err;
    }
    if (err.isDiagnostic) {
      if (!err.at) err.at = DiagnosticError.findCallSite((new Error()).stack);
      throw err;
    }
    throw new DiagnosticError(
      `${modelClass.name}.${operation}() failed: ${err.message}`,
      {
        for: `${modelClass.tableName()}.${operation}`,
        received,
        cause: err,
        tip: tip || `check table schema for "${modelClass.tableName()}" or model definition`
      }
    );
  }

  static #getTimestampsSetting(modelClass) {
    if (modelClass.timestamps === true) return true;
    if (modelClass.timestamps === false) return false;
    return getModelClassState(modelClass).hasTimestamps;
  }

  static async #resolveTimestampsActive(instance) {
    const modelClass = instance.constructor;
    const setting = Model.#getTimestampsSetting(modelClass);
    if (setting !== undefined) return setting;
    const attrs = instance.#state.attributes;
    if (attrs.updated_at !== undefined) return true;

    const classState = getModelClassState(modelClass);
    const db = modelClass.db();
    if (typeof db?.getTableColumns === 'function') {
      try {
        const cols = await db.getTableColumns(modelClass.tableName());
        // an empty column set means the probe could not see the table yet so the failure must not be cached as a definitive answer
        if (!cols || cols.size === 0) return false;
        const has = cols.has('updated_at');
        classState.hasTimestamps = has;
        return has;
      } catch {
        return false;
      }
    }
    if (typeof db?.driver?.hasColumn === 'function') {
      try {
        const has = Boolean(await db.driver.hasColumn(modelClass.tableName(), 'updated_at', db.currentConnection));
        if (has) classState.hasTimestamps = true;
        return has;
      } catch {
        return false;
      }
    }
    return false;
  }

  static #getLifecycleListeners(modelClass, event) {
    const classState = getModelClassState(modelClass);
    if (!classState.lifecycleListeners) {
      classState.lifecycleListeners = new Map();
    }
    if (!classState.lifecycleListeners.has(event)) {
      classState.lifecycleListeners.set(event, []);
    }
    return classState.lifecycleListeners.get(event);
  }

  static #getAllLifecycleListeners(modelClass, event) {
    let curr = modelClass;
    const chain = [];
    while (curr && curr !== Function.prototype) {
      const classState = getModelClassState(curr);
      const listeners = classState?.lifecycleListeners?.get(event);
      if (listeners && listeners.length > 0) {
        chain.unshift(listeners);
      }
      curr = Object.getPrototypeOf(curr);
    }
    if (chain.length === 0) return [];
    return chain.flat();
  }

  static async #fireLifecycle(modelClass, event, model) {
    const listeners = [...Model.#getAllLifecycleListeners(modelClass, event)];
    for (const listener of listeners) {
      const result = await listener(model);
      if (result === false) return false;
    }
    if (model && typeof model[event] === 'function') {
      const result = await model[event]();
      if (result === false) return false;
    }
    return true;
  }

  static #castValue(value, type) {
    if (value === null || value === undefined) return value;
    const normalized = Model.#CAST_ALIASES[type] || type;
    switch (normalized) {
      case 'json': {
        if (typeof value === 'object') return value;
        if (typeof value !== 'string') return value;
        if (value === '') return null;
        try {
          return JSON.parse(value);
        } catch {
          return value;
        }
      }
      case 'boolean': {
        return Env.parseBoolean(value, Boolean(value));
      }
      case 'int':
        return Model.#parseNumeric(value, false);
      case 'float':
        return Model.#parseNumeric(value, true);
      case 'string':
        return String(value);
      case 'date':
      case 'datetime': {
        if (value === '' || value === null || value === undefined) return value === '' ? null : value;
        if (value instanceof Date) return value;
        const d = parseDate(value);
        return d || value;
      }
      default:
        return value;
    }
  }

  static #uncastValue(modelClass, value, type) {
    if (value === null || value === undefined) return value;
    const normalized = Model.#CAST_ALIASES[type] || type;
    switch (normalized) {
      case 'json':
        return JSON.stringify(value);
      case 'boolean': {
        const isPgsql = typeof modelClass?.db === 'function' && modelClass.db()?.driverName === 'pgsql';
        const parsed = Env.parseBoolean(value, Boolean(value));
        return isPgsql ? parsed : (parsed ? 1 : 0);
      }
      case 'int':
        return Model.#parseNumericStrict(value, false);
      case 'float':
        return Model.#parseNumericStrict(value, true);
      case 'string':
        return String(value);
      case 'date': {
        if (value === '' || value === null || value === undefined) return value === '' ? null : value;
        const d = parseDate(value);
        return d ? formatDate(d, false) : value;
      }
      case 'datetime': {
        if (value === '' || value === null || value === undefined) return value === '' ? null : value;
        const d = parseDate(value);
        return d ? formatDate(d, true) : value;
      }
      default:
        return value;
    }
  }

  static #castAttribute(instance, key, value, casts) {
    const castType = (casts || instance.constructor.getCasts())?.[key];
    if (!castType) {
      return value;
    }
    return Model.#castValue(value, castType);
  }

  static #uncastAttribute(instance, key, value, casts) {
    return uncastData(instance.constructor, { [key]: value }, casts)[key];
  }

  static #hasPrototypeDescriptor(proto, key) {
    let curr = proto;
    while (curr && curr !== Object.prototype) {
      if (Object.hasOwn(curr, key)) return true;
      curr = Object.getPrototypeOf(curr);
    }
    return false;
  }

  static #defineAttributeAccessors(modelClass, keys) {
    if (!keys || keys.length === 0) return;
    const classState = getModelClassState(modelClass);
    if (!classState.definedAttrs) {
      classState.definedAttrs = new Set();
    }
    const defined = classState.definedAttrs;
    const proto = modelClass.prototype;
    for (const key of keys) {
      if (defined.has(key)) continue;
      defined.add(key);
      if (key.startsWith('_')) continue;
      if (Model.#hasPrototypeDescriptor(proto, key)) continue;
      Object.defineProperty(proto, key, {
        get() {
          return #state in this ? this.#state.attributes[key] : undefined;
        },
        set(v) {
          if (!(#state in this)) return;
          this.#state.attributes[key] = Model.#castAttribute(this, key, v);
          Model.#markExplicit(this, key);
        },
        enumerable: false,
        configurable: true
      });
    }
  }

  static #getRelationNames(modelClass) {
    const classState = getModelClassState(modelClass);
    if (classState.relationNamesSet) {
      return classState.relationNamesSet;
    }
    const set = new Set();
    classState.relationNamesSet = set;
    if (Array.isArray(modelClass.relations)) {
      for (const rel of modelClass.relations) set.add(rel);
      return set;
    }
    if (!modelClass.prototype) return set;
    const reserved = new Set([
      'constructor', 'delete', 'save', 'update', 'toJSON', 'hash', 'load',
      'belongsTo', 'hasMany', 'hasOne', 'belongsToMany'
    ]);
    const relRegex = /\bthis\s*\.\s*(?:hasMany|belongsTo|hasOne|belongsToMany)\s*\(/;
    let curr = modelClass.prototype;
    while (curr && curr !== Model.prototype && curr !== Object.prototype) {
      const propNames = Object.getOwnPropertyNames(curr);
      for (const prop of propNames) {
        if (reserved.has(prop) || prop.startsWith('_') || set.has(prop)) continue;
        const desc = Object.getOwnPropertyDescriptor(curr, prop);
        if (desc && typeof desc.value === 'function') {
          const fnStr = Function.prototype.toString.call(desc.value);
          if (relRegex.test(fnStr)) {
            set.add(prop);
          }
        }
      }
      curr = Object.getPrototypeOf(curr);
    }
    return set;
  }

  static #readRelationProxyProp(self, name, fn, p, r) {
    const relations = self.#state.relations;
    const current = relations?.[name];
    if (current != null) {
      if (Array.isArray(current)) {
        if (p === 'length') return current.length;
        if (typeof p === 'string' && /^\d+$/.test(p)) return current[parseInt(p, 10)];
        if (p in current) {
          const val = current[p];
          return typeof val === 'function' ? val.bind(current) : val;
        }
        if (p === Symbol.iterator) return current[Symbol.iterator].bind(current);
      } else if (p in current) {
        const val = current[p];
        const isRelProxy = current instanceof Model && current.#state.cachedRelationAccessors?.[p] === val;
        return typeof val === 'function' && p !== 'constructor' && !isRelProxy ? val.bind(current) : val;
      }
    }
    if (p === 'then') {
      if (relations && (name in relations)) {
        return (onFulfilled, onRejected) => Promise.resolve(relations[name]).then(onFulfilled, onRejected);
      }
      const qb = fn();
      const qState = getModelQueryState(qb);
      if (qState && qState.relationName === null) qState.relationName = name;
      return qb.then.bind(qb);
    }
    if (current === null && p !== 'apply' && p !== 'bind' && p !== 'call') {
      return undefined;
    }
    return Reflect.get(fn, p, r);
  }

  static #defineRelationProperty(target, name) {
    const modelClass = typeof target === 'function' ? target : target.constructor;
    const proto = modelClass.prototype;
    const existingDesc = Object.getOwnPropertyDescriptor(proto, name);
    if (existingDesc && existingDesc.get) return;

    let curr = proto;
    let method = null;
    while (curr && curr !== Object.prototype) {
      const desc = Object.getOwnPropertyDescriptor(curr, name);
      if (desc) {
        if (typeof desc.value === 'function') {
          method = desc.value;
        }
        break;
      }
      curr = Object.getPrototypeOf(curr);
    }
    if (!method) return;

    Object.defineProperty(proto, name, {
      get() {
        if (!this.#state.cachedRelationAccessors) this.#state.cachedRelationAccessors = {};
        let cachedAccessor = this.#state.cachedRelationAccessors[name];
        if (!cachedAccessor) {
          const self = this;
          const boundMethod = method.bind(self);
          cachedAccessor = new Proxy(boundMethod, {
            get(fn, p, r) {
              return Model.#readRelationProxyProp(self, name, fn, p, r);
            },
            set(fn, p, val) {
              const current = self.#state.relations?.[name];
              if (current != null && typeof current === 'object') {
                current[p] = val;
                return true;
              }
              return false;
            },
            apply(fn, thisArg, args) {
              const qb = fn(...args);
              const qState = getModelQueryState(qb);
              if (qState && qState.relationName === null) qState.relationName = name;
              return qb;
            }
          });
          this.#state.cachedRelationAccessors[name] = cachedAccessor;
        }
        return cachedAccessor;
      },
      set(val) {
        if (!this.#state.relations) this.#state.relations = {};
        this.#state.relations[name] = val;
      },
      enumerable: false,
      configurable: true
    });
  }

  static #ensureRelationsDefined(modelClass) {
    const classState = getModelClassState(modelClass);
    if (!classState || classState.relationsDefined) return;
    const relNames = Model.#getRelationNames(modelClass);
    for (const relName of relNames) {
      Model.#defineRelationProperty(modelClass, relName);
    }
    classState.relationsDefined = true;
  }

  static #hydrateModel(ModelClass, row) {
    const instance = new ModelClass(row);
    instance.#state.persisted = true;
    Model.#clearExplicit(instance);
    return instance;
  }

  static #hydrateBatch(ModelClass, rows, extractPivot = false) {
    const len = rows.length;
    if (len === 0) return [];
    const casts = ModelClass.getCasts();
    const pk = ModelClass.primaryKey || 'id';
    const pkKeys = Array.isArray(pk) ? pk : [pk];
    Model.#ensureRelationsDefined(ModelClass);

    const classState = getModelClassState(ModelClass);
    let definedAttrs = classState.definedAttrs;
    const firstKeys = Object.keys(rows[0]);
    const attrKeys = extractPivot ? firstKeys.filter(k => !k.startsWith('_pivot_')) : firstKeys;
    if (!definedAttrs) {
      Model.#defineAttributeAccessors(ModelClass, attrKeys);
      Model.#defineAttributeAccessors(ModelClass, pkKeys);
      definedAttrs = classState.definedAttrs;
    } else {
      let missing = false;
      for (let i = 0; i < attrKeys.length; i++) {
        if (!definedAttrs.has(attrKeys[i])) {
          missing = true;
          break;
        }
      }
      if (!missing) {
        for (let i = 0; i < pkKeys.length; i++) {
          if (!definedAttrs.has(pkKeys[i])) {
            missing = true;
            break;
          }
        }
      }
      if (missing) {
        Model.#defineAttributeAccessors(ModelClass, attrKeys);
        Model.#defineAttributeAccessors(ModelClass, pkKeys);
      }
    }

    const results = new Array(len);
    let extraKeys = null;
    for (let i = 0; i < len; i++) {
      const row = rows[i];
      const instance = new ModelClass(HYDRATE_SENTINEL);
      instance.#state.persisted = true;
      const attrs = instance.#state.attributes;
      let pivotData = null;
      let hasPivot = false;
      const rowKeys = Object.keys(row);
      for (let j = 0; j < rowKeys.length; j++) {
        const k = rowKeys[j];
        if (extractPivot && k.startsWith('_pivot_')) {
          if (!pivotData) pivotData = {};
          pivotData[k.slice(7)] = row[k];
          hasPivot = true;
          continue;
        }
        attrs[k] = Model.#castAttribute(null, k, row[k], casts);
        if (!definedAttrs.has(k)) {
          if (!extraKeys) extraKeys = [];
          extraKeys.push(k);
        }
      }
      if (hasPivot) {
        instance.pivot = pivotData;
      }
      results[i] = instance;
    }
    if (extraKeys) {
      Model.#defineAttributeAccessors(ModelClass, extraKeys);
    }
    return results;
  }

  static #flushProperties(instance, casts) {
    const attrs = instance.#state.attributes;
    const ownProps = Object.getOwnPropertyNames(instance);
    for (const key of ownProps) {
      if (key.startsWith('_') || key === 'pivot') continue;
      const val = instance[key];
      if (typeof val !== 'function') {
        attrs[key] = Model.#castAttribute(instance, key, val, casts);
        Model.#markExplicit(instance, key);
        delete instance[key];
      }
    }
    Model.#defineAttributeAccessors(instance.constructor, Object.keys(attrs));
  }

  static #buildPersistData(instance, casts) {
    return uncastData(instance.constructor, instance.#state.attributes, casts);
  }

  static #applyTimestamps(instance, data, isNew, casts, hasExplicitUpdatedAt = false, usesTs = false) {
    if (!usesTs) return;
    const attrs = instance.#state.attributes;
    const now = new Date();
    if (isNew) {
      if (data.created_at === undefined && attrs.created_at === undefined) {
        const formattedCreated = resolveTimestampValue(instance.constructor, now, 'created_at');
        data.created_at = formattedCreated;
        attrs.created_at = Model.#castAttribute(instance, 'created_at', formattedCreated, casts);
      }
      if (data.updated_at === undefined && attrs.updated_at === undefined) {
        const formattedUpdated = resolveTimestampValue(instance.constructor, now, 'updated_at');
        data.updated_at = formattedUpdated;
        attrs.updated_at = Model.#castAttribute(instance, 'updated_at', formattedUpdated, casts);
      }
      Model.#defineAttributeAccessors(instance.constructor, ['created_at', 'updated_at']);
      return;
    }
    if (!hasExplicitUpdatedAt) {
      const formatted = resolveTimestampValue(instance.constructor, now, 'updated_at');
      data.updated_at = formatted;
      attrs.updated_at = Model.#castAttribute(instance, 'updated_at', formatted, casts);
      Model.#defineAttributeAccessors(instance.constructor, ['updated_at']);
    }
  }

  static #applyUuid(instance, data, pk) {
    const attrs = instance.#state.attributes;
    if (instance.constructor.keyType === 'uuid' && pk && typeof pk === 'string' && (attrs[pk] === undefined || attrs[pk] === null)) {
      const generatedUuid = crypto.randomUUID();
      attrs[pk] = generatedUuid;
      data[pk] = generatedUuid;
      Model.#defineAttributeAccessors(instance.constructor, [pk]);
    }
  }

  static #mergeAttributes(instance, newData, casts) {
    if (!newData || typeof newData !== 'object') return false;
    const attrs = instance.#state.attributes;
    const hasExplicit = Object.hasOwn(newData, 'updated_at');
    const filtered = instance.constructor.filterAttributes(newData);
    for (const key of Object.keys(filtered)) {
      attrs[key] = Model.#castAttribute(instance, key, filtered[key], casts);
      Model.#markExplicit(instance, key);
    }
    return hasExplicit;
  }

  static async #fireBeforeSave(instance, isNew) {
    if (await Model.#fireLifecycle(instance.constructor, 'saving', instance) === false) return false;
    const event = isNew ? 'creating' : 'updating';
    return await Model.#fireLifecycle(instance.constructor, event, instance) !== false;
  }

  static #affectedRowCount(result) {
    if (typeof result === 'number') return result;
    if (Array.isArray(result)) {
      if (typeof result.affectedRows === 'number') return result.affectedRows;
      return result.length;
    }
    if (result && typeof result === 'object') {
      if (typeof result.affectedRows === 'number') return result.affectedRows;
      if (typeof result.rowCount === 'number') return result.rowCount;
      if (typeof result.changes === 'number') return result.changes;
    }
    return null;
  }

  static async #rowExistsForWhere(instance, where) {
    const table = instance.constructor.db().table(instance.constructor.tableName());
    let query = typeof table.where === 'function' ? table.where(where) : table;
    if (typeof query.first === 'function') {
      if (typeof query.select === 'function') {
        try {
          const selected = query.select(...Object.keys(where));
          if (selected && typeof selected.first === 'function') query = selected;
        } catch {
          // a failing select narrowing must not mask the plain existence probe
        }
      }
      const row = await query.first();
      return Array.isArray(row) ? row.length > 0 : row != null;
    }
    if (typeof query.get === 'function') {
      const rows = await query.get();
      return Array.isArray(rows) ? rows.length > 0 : rows != null;
    }
    return false;
  }

  static async #performUpdate(instance, data, pk) {
    const where = await Model.#buildPrimaryKeyWhere(instance, 'save', pk);
    for (const key of Object.keys(where)) {
      delete data[key];
    }
    const result = await instance.constructor.db().table(instance.constructor.tableName()).update(data, where);
    if (Model.#affectedRowCount(result) === 0 && !(await Model.#rowExistsForWhere(instance, where))) {
      throw new DiagnosticError(
        `cannot update ${instance.constructor.name}: no row matched the primary key`,
        {
          for: `${instance.constructor.tableName()}.save`,
          received: where,
          expected: 'an existing row matching the primary key',
          tip: 'the row may have been deleted or the primary key attributes do not match a stored row'
        }
      );
    }
  }

  static async #performInsert(instance, data, pk) {
    const attrs = instance.#state.attributes;
    if (!Array.isArray(pk)) {
      Model.#applyUuid(instance, data, pk);
    }
    const result = await instance.constructor.db().table(instance.constructor.tableName()).insert(data);
    if (!Array.isArray(pk) && pk && (attrs[pk] === undefined || attrs[pk] === null)) {
      const resolvedPk = resolveInsertId(result, pk);
      if (resolvedPk) {
        attrs[pk] = resolvedPk;
        Model.#defineAttributeAccessors(instance.constructor, [pk]);
      }
    }
    instance.#state.persisted = true;
  }

  static async #fireAfterSave(instance, isNew) {
    const event = isNew ? 'created' : 'updated';
    await Model.#fireLifecycle(instance.constructor, event, instance);
    await Model.#fireLifecycle(instance.constructor, 'saved', instance);
  }

  static async #buildPrimaryKeyWhere(instance, actionName, pk = null) {
    const attrs = instance.#state.attributes;
    if (!pk) {
      pk = await instance.constructor.getPrimaryKeyName();
    }
    if (!pk) {
      throw new DiagnosticError(
        `cannot ${actionName} ${instance.constructor.name}: table "${instance.constructor.tableName()}" has no primary key`,
        {
          for: instance.constructor.tableName(),
          received: null,
          expected: 'a table with a primary key column',
          tip: `use ${instance.constructor.name}.where(conditions).${actionName}() to ${actionName} rows without a primary key`
        }
      );
    }
    const where = {};
    if (Array.isArray(pk)) {
      for (const key of pk) {
        const val = attrs[key] ?? instance[key];
        if (val === undefined || val === null) {
          throw new DiagnosticError(
            `cannot ${actionName} ${instance.constructor.name}: composite primary key part "${key}" is missing`,
            {
              for: key,
              received: val,
              expected: `a non null value for primary key column "${key}"`,
              tip: `load a persisted model before calling ${actionName} or set this.${key}`
            }
          );
        }
        where[key] = val;
      }
    } else {
      const idValue = attrs[pk] ?? instance[pk];
      if (idValue === undefined || idValue === null) {
        throw new DiagnosticError(
          `cannot ${actionName} ${instance.constructor.name}: no value for primary key "${pk}"`,
          {
            for: pk,
            received: idValue,
            expected: `a non null value for the primary key column "${pk}"`,
            tip: 'the instance was never saved or the column was not loaded from the row'
          }
        );
      }
      where[pk] = idValue;
    }
    return where;
  }

  static async #applyMathUpdate(instance, column, amount = 1, extra = {}, isIncrement = true) {
    const attrs = instance.#state.attributes;
    const action = isIncrement ? 'increment' : 'decrement';
    let parsedAmount = null;
    if (typeof amount === 'number') parsedAmount = amount;
    else if (typeof amount === 'string' && amount.trim() !== '') parsedAmount = Number(amount.trim());
    if (parsedAmount === null || !Number.isFinite(parsedAmount)) {
      throw new DiagnosticError(
        `${action}() expects a finite number`,
        {
          for: action,
          received: amount,
          expected: 'a finite number or numeric string',
          tip: `pass a numeric amount like .${action}(5)`
        }
      );
    }
    const num = parsedAmount;
    const where = await Model.#buildPrimaryKeyWhere(instance, action);
    const snapshot = { ...attrs };
    const current = Number(attrs[column] ?? instance[column]) || 0;
    attrs[column] = isIncrement ? current + num : current - num;
    delete instance[column];
    Model.#defineAttributeAccessors(instance.constructor, [column]);
    const extraData = {};
    if (extra && typeof extra === 'object') {
      const casts = instance.constructor.getCasts();
      for (const k of Object.keys(extra)) {
        delete instance[k];
        attrs[k] = Model.#castAttribute(instance, k, extra[k], casts);
        extraData[k] = Model.#uncastAttribute(instance, k, attrs[k], casts);
      }
      Model.#defineAttributeAccessors(instance.constructor, Object.keys(extra));
    }
    if (await Model.#resolveTimestampsActive(instance) && column !== 'updated_at' && !('updated_at' in extraData)) {
      const now = new Date();
      extraData.updated_at = resolveTimestampValue(instance.constructor, now);
      attrs.updated_at = Model.#castAttribute(instance, 'updated_at', extraData.updated_at);
      Model.#defineAttributeAccessors(instance.constructor, ['updated_at']);
    }
    const table = instance.constructor.db().table(instance.constructor.tableName()).where(where);
    try {
      const result = await (isIncrement ? table.increment(column, num, extraData) : table.decrement(column, num, extraData));
      if (Model.#affectedRowCount(result) === 0 && !(await Model.#rowExistsForWhere(instance, where))) {
        throw new DiagnosticError(
          `cannot ${action} ${instance.constructor.name}: no row matched the primary key`,
          {
            for: `${instance.constructor.tableName()}.${action}`,
            received: where,
            expected: 'an existing row matching the primary key',
            tip: 'the row may have been deleted or the primary key attributes do not match a stored row'
          }
        );
      }
      return result;
    } catch (err) {
      instance.#state.attributes = snapshot;
      throw err;
    }
  }

  static #buildRelation(instance, type, relatedModel, meta, applyArgs = null) {
    const qb = new (instance.constructor.ModelQueryBuilder || ModelQueryBuilder)(relatedModel);
    if (applyArgs) {
      applyRelationConditions(qb.query, instance, applyArgs[0], applyArgs[1]);
    }
    const qState = getModelQueryState(qb) ?? qb;
    qState.relation = { type, RelatedModel: relatedModel, ...meta };
    qState.ownerInstance = instance;
    return qb;
  }

  /**
   * resolve all visible attributes defined on the model
   * @returns {string[]|null}
   */
  static getVisible() {
    let curr = this;
    while (curr && curr !== Function.prototype) {
      if (Object.hasOwn(curr, 'visible') && Array.isArray(curr.visible)) {
        return curr.visible;
      }
      curr = Object.getPrototypeOf(curr);
    }
    return Array.isArray(this.visible) ? this.visible : null;
  }

  static #getHiddenSet(modelClass) {
    const classState = getModelClassState(modelClass);
    if (classState.resolvedHiddenSet) return classState.resolvedHiddenSet;
    const hidden = new Set();
    let current = modelClass;
    while (current && current !== Function.prototype) {
      if (Array.isArray(current.hidden)) {
        for (const item of current.hidden) {
          hidden.add(item);
        }
      }
      current = Object.getPrototypeOf(current);
    }
    classState.resolvedHiddenSet = hidden;
    classState.resolvedHidden = Array.from(hidden);
    return hidden;
  }

  /**
   * resolve all hidden attributes inherited across the prototype chain
   * @returns {string[]} array of hidden attribute names
   */
  static getHidden() {
    const classState = getModelClassState(this);
    if (!classState.resolvedHidden) {
      Model.#getHiddenSet(this);
    }
    return classState.resolvedHidden;
  }

  /**
   * determine if model class uses timestamps
   * @returns {boolean}
   */
  static usesTimestamps() {
    return Model.#getTimestampsSetting(this) === true;
  }

  /**
   * determine if model instance uses timestamps
   * @returns {boolean}
   */
  usesTimestamps() {
    const setting = Model.#getTimestampsSetting(this.constructor);
    if (setting !== undefined) return setting;
    const attrs = this.#state.attributes;
    if (attrs?.updated_at !== undefined) {
      getModelClassState(this.constructor).hasTimestamps = true;
      return true;
    }
    return false;
  }

  /**
   * determine if attribute can be mass assigned
   * @param {string} key - attribute name
   * @returns {boolean}
   */
  static #assertFillableDeclaration(modelClass) {
    if (typeof modelClass.fillable === 'function') {
      throw new DiagnosticError(
        `model ${modelClass.name} defines fillable as a method`,
        {
          for: 'fillable',
          received: 'function',
          expected: 'static fillable = [...] array',
          tip: 'declare fillable as a static array property like static fillable = [\'name\']'
        }
      );
    }
  }

  static isFillable(key) {
    Model.#assertFillableDeclaration(this);
    const fillable = this.fillable || [];
    const guarded = this.guarded || [];

    if (fillable.length > 0) {
      if (guarded.includes(key)) return false;
      return fillable.includes(key);
    }
    if (guarded.includes('*')) {
      return false;
    }
    return !guarded.includes(key);
  }

  /**
   * filter attributes allowed for mass assignment
   * @param {object} data - attributes to filter
   * @returns {object}
   */
  static filterAttributes(data) {
    Model.#assertFillableDeclaration(this);
    if (!data || typeof data !== 'object') return {};
    const filtered = {};
    for (const key of Object.keys(data)) {
      if (this.isFillable(key)) {
        filtered[key] = data[key];
      }
    }
    return filtered;
  }

  /**
   * register a creating lifecycle hook
   * @param {Function} fn - hook callback
   * @returns {typeof Model}
   */
  static creating(fn) { Model.#getLifecycleListeners(this, 'creating').push(fn); return this; }

  /**
   * register a created lifecycle hook
   * @param {Function} fn - hook callback
   * @returns {typeof Model}
   */
  static created(fn) { Model.#getLifecycleListeners(this, 'created').push(fn); return this; }

  /**
   * register an updating lifecycle hook
   * @param {Function} fn - hook callback
   * @returns {typeof Model}
   */
  static updating(fn) { Model.#getLifecycleListeners(this, 'updating').push(fn); return this; }

  /**
   * register an updated lifecycle hook
   * @param {Function} fn - hook callback
   * @returns {typeof Model}
   */
  static updated(fn) { Model.#getLifecycleListeners(this, 'updated').push(fn); return this; }

  /**
   * register a saving lifecycle hook
   * @param {Function} fn - hook callback
   * @returns {typeof Model}
   */
  static saving(fn) { Model.#getLifecycleListeners(this, 'saving').push(fn); return this; }

  /**
   * register a saved lifecycle hook
   * @param {Function} fn - hook callback
   * @returns {typeof Model}
   */
  static saved(fn) { Model.#getLifecycleListeners(this, 'saved').push(fn); return this; }

  /**
   * register a deleting lifecycle hook
   * @param {Function} fn - hook callback
   * @returns {typeof Model}
   */
  static deleting(fn) { Model.#getLifecycleListeners(this, 'deleting').push(fn); return this; }

  /**
   * register a deleted lifecycle hook
   * @param {Function} fn - hook callback
   * @returns {typeof Model}
   */
  static deleted(fn) { Model.#getLifecycleListeners(this, 'deleted').push(fn); return this; }

  /**
   * resolve cast configuration across inheritance hierarchy
   * @returns {object}
   */
  static getCasts() {
    const classState = getModelClassState(this);
    if (classState.resolvedCasts !== undefined) return classState.resolvedCasts;
    let proto = this;
    const chain = [];
    while (proto && proto !== Function.prototype) {
      if (Object.hasOwn(proto, 'casts') && proto.casts) {
        chain.unshift(proto.casts);
      }
      proto = Object.getPrototypeOf(proto);
    }
    const merged = {};
    for (const c of chain) {
      Object.assign(merged, c);
    }
    classState.resolvedCasts = merged;
    return merged;
  }

  /**
   * get the primary key column name
   * @returns {Promise<string|string[]|null>}
   */
  static async getPrimaryKeyName() {
    if (this.primaryKey !== undefined) return this.primaryKey;
    const db = this.db();
    if (typeof db?.getPrimaryKeys === 'function') {
      const pk = await db.getPrimaryKeys(this.tableName());
      return pk || null;
    }
    if (typeof db?.getTableColumns === 'function') {
      const cols = await db.getTableColumns(this.tableName());
      if (cols && !cols.has('id')) return null;
    }
    return 'id';
  }

  /**
   * create a new model instance
   * @param {object} [data={}] - initial attributes
   */
  constructor(data = {}) {
    this.#state = {
      attributes: {},
      relations: null,
      persisted: false,
      cachedRelationAccessors: null,
      explicitAttrs: null
    };
    if (data === HYDRATE_SENTINEL) return;
    const attrs = this.#state.attributes;
    const casts = this.constructor.getCasts();
    for (const key of Object.keys(data)) {
      attrs[key] = Model.#castAttribute(this, key, data[key], casts);
    }
    const pk = this.constructor.primaryKey || 'id';
    const pkKeys = Array.isArray(pk) ? pk : [pk];
    Model.#defineAttributeAccessors(this.constructor, [...Object.keys(data), ...pkKeys]);
    Model.#ensureRelationsDefined(this.constructor);
  }

  /**
   * get the shared database instance
   * @returns {DB}
   */
  static db() {
    const currentApp = app();
    if (currentApp) return currentApp.db;
    const existing = getModelDb(this);
    if (existing) return existing;
    const created = new DB();
    // store the fallback on the base class so every subclass inherits the same shared instance
    setModelDb(Model, created);
    return created;
  }

  /**
   * resolve the table name for this model
   * @returns {string|null} returns the static `table` override when set, otherwise the inferred plural name; `null` for the abstract base `Model`
   */
  static tableName() {
    if (this.table) return this.table;
    if (!this.name || this.name === 'Model') return null;
    const inferred = inferTableName(this.name);
    const env = app('env');
    if (env === 'local' || env === 'development') {
      if (!Model.#warnedTables.has(this.name)) {
        Model.#warnedTables.add(this.name);
        console.warn(`model "${this.name}" is using inferred table name "${inferred}" (set static table or override tableName() to silence)`);
      }
    }
    return inferred;
  }

  /**
   * begin querying the model
   * @returns {ModelQueryBuilder} query builder instance
   */
  static query() {
    return new this.ModelQueryBuilder(this);
  }

  /**
   * create a factory builder for this model
   * @param {number|null} [count=null] - number of instances to generate
   * @returns {Proxy} pending factory builder
   */
  static factory(count = null) {
    return createPendingFactory(this, count);
  }

  /**
   * insert a new record and return the model instance
   * @param {object} data - column/value pairs
   * @returns {Promise<Model>} the created model
   */
  static async #assertCreateProducedId(instance, data) {
    const modelClass = instance.constructor;
    const pk = await modelClass.getPrimaryKeyName();
    const attrs = instance.#state.attributes;
    if (pk && !Array.isArray(pk) && (attrs[pk] === undefined || attrs[pk] === null)) {
      const db = modelClass.db();
      let hasCol = true;
      if (typeof db?.getTableColumns === 'function') {
        const cols = await db.getTableColumns(modelClass.tableName());
        if (cols && !cols.has(String(pk).toLowerCase())) {
          hasCol = false;
        }
      }
      if (hasCol) {
        throw new DiagnosticError(
          `${modelClass.name}.create() returned no insertId and data does not include the primary key column "${pk}"`,
          {
            for: 'data',
            received: data,
            expected: `either an AUTO_INCREMENT primary key on "${pk}" or "${pk}" present in data`,
            tip: `check the migration for table "${modelClass.tableName()}" (ensure the primary key is AUTO_INCREMENT) or pass ${pk} explicitly`
          }
        );
      }
    }
  }

  static async create(data) {
    const filtered = this.filterAttributes(data);
    const instance = new this(filtered);
    const ok = await instance.save();
    if (ok === false) return null;
    await Model.#assertCreateProducedId(instance, data);
    return instance;
  }

  /**
   * create a new model instance bypassing mass assignment guards (framework internal callers with developer controlled attributes only)
   * @param {object} data - column/value pairs
   * @returns {Promise<Model>} the created model
   */
  static async forceCreate(data) {
    const instance = new this();
    instance.forceFill(data);
    const ok = await instance.save();
    if (ok === false) return null;
    await Model.#assertCreateProducedId(instance, data);
    return instance;
  }

  /**
   * assign attributes bypassing mass assignment guards
   * @param {object} data - column/value pairs
   * @returns {Model} this instance
   */
  forceFill(data) {
    if (!data || typeof data !== 'object') return this;
    const casts = this.constructor.getCasts();
    const attrs = this.#state.attributes;
    for (const key of Object.keys(data)) {
      attrs[key] = Model.#castAttribute(this, key, data[key], casts);
      Model.#markExplicit(this, key);
    }
    Model.#defineAttributeAccessors(this.constructor, Object.keys(data));
    return this;
  }

  /**
   * save the model (insert if new, update if existing)
   * @param {object} [newData] - optional attributes to merge before saving
   * @returns {Promise<boolean>} whether save completed successfully
   */
  async save(newData) {
    const casts = this.constructor.getCasts();
    const snapshot = { ...this.#state.attributes };
    const hasExplicitFromNew = Model.#mergeAttributes(this, newData, casts);
    const hasExplicitUpdatedAt = hasExplicitFromNew || Model.#isExplicit(this, 'updated_at') || Object.hasOwn(this, 'updated_at');

    Model.#flushProperties(this, casts);

    const pk = await this.constructor.getPrimaryKeyName();
    const isNew = !this.#state.persisted;

    if (await Model.#fireBeforeSave(this, isNew) === false) {
      this.#state.attributes = snapshot;
      return false;
    }

    Model.#flushProperties(this, casts);

    const data = Model.#buildPersistData(this, casts);
    const usesTs = await Model.#resolveTimestampsActive(this);
    Model.#applyTimestamps(this, data, isNew, casts, hasExplicitUpdatedAt, usesTs);

    try {
      if (isNew) {
        await Model.#performInsert(this, data, pk);
      } else {
        await Model.#performUpdate(this, data, pk);
      }
    } catch (err) {
      // snapshot restore is scoped to the database write so a failed write leaves the instance exactly as before the call
      this.#state.attributes = snapshot;
      this.#state.persisted = !isNew;
      Model.#wrapError(err, this.constructor, 'save', this.#state.attributes, `check table schema for "${this.constructor.tableName()}" and ensure all updated columns exist`);
    }

    // the row is persisted at this point so after save listener failures propagate without rolling instance state back
    Model.#clearExplicit(this);
    try {
      await Model.#fireAfterSave(this, isNew);
    } catch (err) {
      Model.#wrapError(err, this.constructor, 'save', this.#state.attributes, `check table schema for "${this.constructor.tableName()}" and ensure all updated columns exist`);
    }
    return true;
  }

  /**
   * update the model with new data and save to database
   * @param {object} data - column/value pairs to update
   * @returns {Promise<boolean>} whether update succeeded
   */
  async update(data) {
    return this.save(data);
  }

  /**
   * increment a column on this model and persist to database
   * @param {string} column - column name
   * @param {number} [amount=1] - increment amount
   * @param {object} [extra={}] - extra column/values to update
   * @returns {Promise<object>} query result
   */
  async increment(column, amount = 1, extra = {}) {
    return Model.#applyMathUpdate(this, column, amount, extra, true);
  }

  /**
   * decrement a column on this model and persist to database
   * @param {string} column - column name
   * @param {number} [amount=1] - decrement amount
   * @param {object} [extra={}] - extra column/values to update
   * @returns {Promise<object>} query result
   */
  async decrement(column, amount = 1, extra = {}) {
    return Model.#applyMathUpdate(this, column, amount, extra, false);
  }

  /**
   * update the model updated_at timestamp in the database
   * @returns {Promise<boolean>}
   */
  async touch() {
    const usesTs = await Model.#resolveTimestampsActive(this);
    if (!usesTs) return false;
    const formatted = resolveTimestampValue(this.constructor, new Date(), 'updated_at');
    const where = await Model.#buildPrimaryKeyWhere(this, 'touch');
    const table = this.constructor.db().table(this.constructor.tableName());
    const result = typeof table.where === 'function'
      ? await table.where(where).update({ updated_at: formatted })
      : await table.update({ updated_at: formatted }, where);
    if (Model.#affectedRowCount(result) === 0 && !(await Model.#rowExistsForWhere(this, where))) {
      return false;
    }
    this.#state.attributes.updated_at = Model.#castAttribute(this, 'updated_at', formatted);
    delete this.updated_at;
    Model.#defineAttributeAccessors(this.constructor, ['updated_at']);
    return true;
  }

  /**
   * delete the model from database
   * @returns {Promise<boolean>}
   */
  async delete() {
    if (await Model.#fireLifecycle(this.constructor, 'deleting', this) === false) return false;
    const where = await Model.#buildPrimaryKeyWhere(this, 'delete');
    const result = await this.constructor.db().table(this.constructor.tableName()).delete(where);
    this.#state.persisted = false;
    if (Model.#affectedRowCount(result) === 0) {
      return true;
    }
    await Model.#fireLifecycle(this.constructor, 'deleted', this);
    return true;
  }

  /**
   * hash an attribute in place using bcrypt
   * @param {string} field - attribute name to hash
   * @returns {Promise<void>}
   */
  async hash(field) {
    if (!this[field] || typeof this[field] !== 'string') {
      throw new DiagnosticError(
        `cannot hash attribute "${field}": value must be a non empty string`,
        {
          for: field,
          received: this[field],
          expected: 'a non empty string value to hash',
          tip: `set this.${field} before calling hash("${field}") or check the attribute name`
        }
      );
    }
    this[field] = await Hash.make(this[field]);
  }

  /**
   * get the primary key value of this instance
   * @returns {*|object|null} key value, an object of column values for composite keys, null when a composite part is missing
   */
  getKey() {
    const pk = this.constructor.primaryKey || 'id';
    const attrs = this.#state.attributes || {};
    if (Array.isArray(pk)) {
      const keys = {};
      for (const col of pk) {
        const val = this[col] ?? attrs[col];
        if (val === undefined || val === null) return null;
        keys[col] = val;
      }
      return keys;
    }
    return this[pk] ?? attrs[pk] ?? this.id;
  }

  /**
   * define a one to many relationship
   * @param {typeof Model} relatedModel - related model class
   * @param {string|string[]} foreignKey - foreign key on the related table
   * @param {string|string[]} [localKey='id'] - local key on this table
   * @returns {ModelQueryBuilder} query builder with relationship metadata
   */
  hasMany(relatedModel, foreignKey, localKey = 'id') {
    const resolvedForeignKey = resolveForeignKey(this.constructor, foreignKey);
    const resolvedLocalKey = resolveRelationKey(this.constructor.primaryKey, resolvedForeignKey, localKey);
    return Model.#buildRelation(this, 'hasMany', relatedModel, { foreignKey: resolvedForeignKey, localKey: resolvedLocalKey }, [resolvedLocalKey, resolvedForeignKey]);
  }

  /**
   * define a one to one relationship
   * @param {typeof Model} relatedModel - related model class
   * @param {string|string[]} [foreignKey] - foreign key on the related table
   * @param {string|string[]} [localKey='id'] - local key on this table
   * @returns {ModelQueryBuilder} query builder with relationship metadata
   */
  hasOne(relatedModel, foreignKey, localKey = 'id') {
    const resolvedForeignKey = resolveForeignKey(this.constructor, foreignKey);
    const resolvedLocalKey = resolveRelationKey(this.constructor.primaryKey, resolvedForeignKey, localKey);
    return Model.#buildRelation(this, 'hasOne', relatedModel, { foreignKey: resolvedForeignKey, localKey: resolvedLocalKey }, [resolvedLocalKey, resolvedForeignKey]);
  }

  /**
   * define a belongs to relationship
   * @param {typeof Model} relatedModel - related model class
   * @param {string|string[]} [foreignKey] - foreign key on this table
   * @param {string|string[]} [ownerKey='id'] - primary key on the related table
   * @returns {ModelQueryBuilder} query builder with relationship metadata
   */
  belongsTo(relatedModel, foreignKey, ownerKey = 'id') {
    const resolvedForeignKey = resolveForeignKey(relatedModel, foreignKey);
    const resolvedOwnerKey = resolveRelationKey(relatedModel.primaryKey, resolvedForeignKey, ownerKey);
    return Model.#buildRelation(this, 'belongsTo', relatedModel, { foreignKey: resolvedForeignKey, ownerKey: resolvedOwnerKey }, [resolvedForeignKey, resolvedOwnerKey]);
  }

  /**
   * define a many to many relationship
   * @param {typeof Model} relatedModel - related model class
   * @param {string} [pivotTable] - intermediate table name
   * @param {string} [foreignPivotKey] - foreign key of the parent model on the pivot table
   * @param {string} [relatedPivotKey] - foreign key of the related model on the pivot table
   * @param {string} [parentKey='id'] - primary key of the parent model
   * @param {string} [relatedKey='id'] - primary key of the related model
   * @returns {ModelQueryBuilder} query builder with relationship metadata
   */
  belongsToMany(relatedModel, pivotTable, foreignPivotKey, relatedPivotKey, parentKey = 'id', relatedKey = 'id') {
    const parentModel = this.constructor;
    const parentSingular = parentModel.name ? snakeCase(parentModel.name) : 'parent';
    const relatedSingular = relatedModel.name ? snakeCase(relatedModel.name) : 'related';

    const resolvedForeignPivotKey = resolveForeignKey(parentModel, foreignPivotKey);
    const resolvedRelatedPivotKey = resolveForeignKey(relatedModel, relatedPivotKey);
    const resolvedPivotTable = pivotTable || [parentSingular, relatedSingular].sort().join('_');
    const resolvedParentKey = resolveRelationKey(parentModel.primaryKey, resolvedForeignPivotKey, parentKey);
    const resolvedRelatedKey = resolveRelationKey(relatedModel.primaryKey, resolvedRelatedPivotKey, relatedKey);

    return Model.#buildRelation(this, 'belongsToMany', relatedModel, {
      pivotTable: resolvedPivotTable,
      foreignPivotKey: resolvedForeignPivotKey,
      relatedPivotKey: resolvedRelatedPivotKey,
      parentKey: resolvedParentKey,
      relatedKey: resolvedRelatedKey,
      pivotColumns: []
    });
  }

  /**
   * convert model to json, filtering out hidden attributes
   * @returns {object} model data without hidden attributes
   */
  toJSON() {
    const result = {};
    const attrs = this.#state.attributes;
    const relations = this.#state.relations;
    const visible = this.constructor.getVisible();
    const hiddenSet = Model.#getHiddenSet(this.constructor);
    const isAllowed = (k) => visible ? visible.includes(k) : !hiddenSet.has(k);

    if (visible) {
      for (let i = 0; i < visible.length; i++) {
        const key = visible[i];
        if (typeof key !== 'string' || key.startsWith('_') || key === 'pivot' || key === 'constructor') continue;
        if (relations && key in relations) continue;
        if (attrs && Object.hasOwn(attrs, key)) {
          result[key] = attrs[key];
        } else if (key in this && typeof this[key] !== 'function') {
          const desc = Object.getOwnPropertyDescriptor(this, key);
          if (!desc || desc.enumerable !== false) {
            result[key] = this[key];
          }
        }
      }
    } else {
      if (attrs) {
        for (const key in attrs) {
          if (!Object.hasOwn(attrs, key)) continue;
          if (key.startsWith('_') || key === 'pivot' || key === 'constructor') continue;
          if (relations && key in relations) continue;
          if (hiddenSet.has(key)) continue;
          result[key] = attrs[key];
        }
      }
      const ownKeys = Object.keys(this);
      for (let i = 0; i < ownKeys.length; i++) {
        const key = ownKeys[i];
        if (attrs && Object.hasOwn(attrs, key)) continue;
        if (key.startsWith('_') || key === 'pivot' || key === 'constructor') continue;
        if (relations && key in relations) continue;
        if (hiddenSet.has(key)) continue;
        if (typeof this[key] !== 'function') {
          result[key] = this[key];
        }
      }
    }

    const pivot = attrs?.pivot ?? this.pivot;
    if (pivot && isAllowed('pivot')) {
      result.pivot = pivot;
    }

    if (relations) {
      for (const [key, val] of Object.entries(relations)) {
        if (key.includes(':') || !isAllowed(key)) continue;
        if (Array.isArray(val)) {
          result[key] = val.map(m => m && m.toJSON ? m.toJSON() : m);
        } else {
          result[key] = val && val.toJSON ? val.toJSON() : val;
        }
      }
    }

    return result;
  }

  /**
   * eager load relations on the current model instance
   * @param {string[]} relations - relationship names
   * @returns {Promise<Model>} this instance
   */
  async load(...relations) {
    const qb = new (this.constructor.ModelQueryBuilder || ModelQueryBuilder)(this.constructor);
    qb.with(...relations);
    await (typeof qb?.[SYM_EAGER_LOAD] === 'function' ? qb[SYM_EAGER_LOAD]([this]) : null);
    return this;
  }
}

export default ModelProxy;