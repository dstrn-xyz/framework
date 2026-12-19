/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import DiagnosticError from '../diagnostics/DiagnosticError.js';
import RequestContext from '../http/RequestContext.js';
import Paginator from './Paginator.js';
import { resolveTimestampValue, uncastData, wrapColumn, escapeIdentifier } from './SqlHelpers.js';
import { resolvePivotId, compositeKeySignature, applyCompositeOrWhere } from '../support/ModelKey.js';
import {
  getModelClassState,
  getModelClassOps,
  getTableQueryState,
  readModelKey,
  SYM_MODEL_QUERY_STATE
} from './ModelState.js';

export const SYM_EAGER_LOAD = Symbol('eagerLoad');

export const CHAINABLE_QUERY_METHODS = [
  'where', 'orWhere', 'whereRaw', 'orWhereRaw', 'having', 'orHaving', 'havingRaw', 'orHavingRaw', 'orderByRaw',
  'whereHashed', 'orWhereHashed', 'whereNot', 'orWhereNot',
  'whereIn', 'whereNotIn', 'orWhereIn', 'orWhereNotIn', 'whereNull', 'orWhereNull',
  'whereNotNull', 'orWhereNotNull',
  'whereBetween', 'orWhereBetween', 'whereNotBetween', 'orWhereNotBetween', 'whereColumn', 'orWhereColumn',
  'groupBy', 'orderBy', 'limit', 'offset', 'distinct', 'select', 'selectRaw',
  'join', 'leftJoin', 'rightJoin', 'crossJoin', 'joinRaw',
  'whereExists', 'whereNotExists', 'orWhereExists', 'orWhereNotExists', 'selectSub', 'from'
];

export const TERMINAL_QUERY_METHODS = ['count', 'sum', 'avg', 'min', 'max', 'pluck', 'update', 'delete', 'increment', 'decrement', 'exists', 'doesntExist', 'toSql'];

class ModelQueryBuilder {
  static #RELATION_STRATEGIES = {
    hasMany: { many: true, sourceCols: m => m.localKey, targetCols: m => m.foreignKey },
    hasOne: { many: false, sourceCols: m => m.localKey, targetCols: m => m.foreignKey },
    belongsTo: { many: false, sourceCols: m => m.foreignKey, targetCols: m => m.ownerKey },
    belongsToMany: {
      many: true,
      sourceCols: m => m.parentKey,
      targetCols: m => {
        if (Array.isArray(m.foreignPivotKey)) return m.foreignPivotKey.map(k => `${m.pivotTable}.${k}`);
        if (Array.isArray(m.parentKey)) return m.parentKey.map(k => `${m.pivotTable}.${k}`);
        return `${m.pivotTable}.${m.foreignPivotKey}`;
      }
    }
  };

  static #MISSING_RELATION_DEFAULTS = {
    count: 0,
    sum: 0,
    exists: false,
    doesntExist: true,
    pluck: [],
    avg: null,
    min: null,
    max: null
  };

  static {
    for (const method of CHAINABLE_QUERY_METHODS) {
      ModelQueryBuilder.prototype[method] = function (...args) {
        if (typeof this.query[method] === 'function') {
          this.query[method](...args);
        }
        this.#state.constrained = true;
        return this;
      };
    }

    for (const method of TERMINAL_QUERY_METHODS) {
      if (method in ModelQueryBuilder.prototype) continue;
      ModelQueryBuilder.prototype[method] = function (...args) {
        const state = this.#state;
        if (state.relation && state.ownerInstance) {
          const key = state.relation.type === 'belongsTo'
            ? state.relation.foreignKey
            : (state.relation.type === 'belongsToMany' ? state.relation.parentKey : state.relation.localKey);
          const missing = Array.isArray(key)
            ? key.some(k => readModelKey(state.ownerInstance, k) == null)
            : readModelKey(state.ownerInstance, key) == null;
          if (missing) {
            if (method === 'delete') {
              throw new DiagnosticError(
                `cannot delete relation "${state.relationName || 'relation'}" on unpersisted ${state.ownerInstance?.constructor?.name || 'Model'}`,
                {
                  for: `${this.tableName || 'model'}.delete`,
                  tip: 'save the parent model before deleting related records'
                }
              );
            }
            if (method in ModelQueryBuilder.#MISSING_RELATION_DEFAULTS) {
              return Promise.resolve(ModelQueryBuilder.#MISSING_RELATION_DEFAULTS[method]);
            }
          }
        }
        this.#prepareBelongsToManyQuery();
        if (typeof this.query[method] === 'function') {
          return this.query[method](...args);
        }
        return null;
      };
    }
  }

  static #isDuplicateError(err) {
    return Boolean(err && (
      err.code === 'ER_DUP_ENTRY' ||
      err.code === 'SQLITE_CONSTRAINT' ||
      err.code === '23505' ||
      /duplicate|unique/i.test(err.message || '')
    ));
  }

  static #sortModels(list, orders, meta = null) {
    if (!orders || orders.length === 0 || list.length <= 1) return list;
    return list.sort((a, b) => {
      for (let i = 0; i < orders.length; i++) {
        const { column, direction } = orders[i];
        const colName = typeof column === 'string' && column.includes('.') ? column.split('.').pop() : column;
        const isPivotCol = meta && meta.type === 'belongsToMany' && typeof column === 'string' && (
          column.startsWith(`${meta.pivotTable}.`) ||
          column.startsWith('pivot.')
        );
        const valA = isPivotCol ? (a.pivot ? a.pivot[colName] : a[colName]) : (a[colName] ?? (a.pivot ? a.pivot[colName] : undefined));
        const valB = isPivotCol ? (b.pivot ? b.pivot[colName] : b[colName]) : (b[colName] ?? (b.pivot ? b.pivot[colName] : undefined));
        if (valA === valB) continue;
        if (valA === null || valA === undefined) return direction === 'DESC' ? 1 : -1;
        if (valB === null || valB === undefined) return direction === 'DESC' ? -1 : 1;
        if (valA > valB) return direction === 'DESC' ? -1 : 1;
        if (valA < valB) return direction === 'DESC' ? 1 : -1;
      }
      return 0;
    });
  }

  static async #batchWhereIn(query, col, keys) {
    if (keys.length <= 500) {
      return query.clone().whereIn(col, keys).get();
    }
    const allRows = [];
    for (let i = 0; i < keys.length; i += 500) {
      const chunk = keys.slice(i, i + 500);
      const sub = query.clone();
      const rows = await sub.whereIn(col, chunk).get();
      allRows.push(...rows);
    }
    return allRows;
  }

  static async #batchCompositeQuery(query, models, sourceCols, targetCols) {
    const seen = new Set();
    const validModels = [];
    for (let i = 0; i < models.length; i++) {
      const sig = compositeKeySignature(models[i], sourceCols);
      if (sig && !seen.has(sig)) {
        seen.add(sig);
        validModels.push(models[i]);
      }
    }
    if (validModels.length === 0) return null;
    if (validModels.length <= 500) {
      const sub = query.clone();
      applyCompositeOrWhere(sub, validModels, sourceCols, targetCols);
      return sub.get();
    }
    const allRows = [];
    for (let i = 0; i < validModels.length; i += 500) {
      const chunk = validModels.slice(i, i + 500);
      const sub = query.clone();
      applyCompositeOrWhere(sub, chunk, sourceCols, targetCols);
      const rows = await sub.get();
      allRows.push(...rows);
    }
    return allRows;
  }

  static #cleanPivotExtra(item, meta) {
    if (Array.isArray(item)) return {};
    const extra = { ...item };
    delete extra.id;
    const relKeys = Array.isArray(meta.relatedKey) ? meta.relatedKey : [meta.relatedKey];
    for (const k of relKeys) { if (k) delete extra[k]; }
    const pvtKeys = Array.isArray(meta.relatedPivotKey) ? meta.relatedPivotKey : [meta.relatedPivotKey];
    for (const k of pvtKeys) { if (k) delete extra[k]; }
    return extra;
  }

  static #normalizePivotItem(item, meta) {
    if (typeof item !== 'object' || item === null) {
      return { id: item, extra: {}, item };
    }
    const id = resolvePivotId(item, meta);
    if (typeof item.getKey === 'function') {
      return { id, extra: item.pivot || {}, item };
    }
    return { id, extra: ModelQueryBuilder.#cleanPivotExtra(item, meta), item };
  }

  static #normalizePivotTargets(ids, meta) {
    const targets = [];
    if (typeof ids === 'object' && ids !== null && typeof ids.getKey === 'function') {
      const id = resolvePivotId(ids, meta);
      targets.push({ id, extra: ids.pivot || {}, item: ids });
    } else if (Array.isArray(ids)) {
      for (const item of ids) {
        targets.push(ModelQueryBuilder.#normalizePivotItem(item, meta));
      }
    } else if (typeof ids === 'object' && ids !== null) {
      for (const [id, extra] of Object.entries(ids)) {
        targets.push({ id, extra: typeof extra === 'object' && extra !== null ? extra : {}, item: id });
      }
    } else if (ids !== null && ids !== undefined) {
      targets.push({ id: ids, extra: {}, item: ids });
    }
    return targets;
  }

  static #readPivotValue(source, sourceKey, pivotColumn, fallback, index) {
    const indexedFallback = Array.isArray(fallback)
      ? fallback[index]
      : (fallback && typeof fallback === 'object'
        ? (fallback[sourceKey] ?? fallback[pivotColumn])
        : (index === 0 ? fallback : undefined));
    if (Array.isArray(source)) return source[index] ?? indexedFallback;
    if (source && typeof source === 'object') {
      if (typeof sourceKey === 'string') {
        const value = readModelKey(source, sourceKey);
        if (value !== undefined) return value;
      }
      const byPivotColumn = readModelKey(source, pivotColumn);
      if (byPivotColumn !== undefined) return byPivotColumn;
      if (typeof source.getKey === 'function') {
        const key = source.getKey();
        if (key && typeof key === 'object') {
          if (typeof sourceKey === 'string' && key[sourceKey] !== undefined) return key[sourceKey];
          if (key[pivotColumn] !== undefined) return key[pivotColumn];
        } else if (key !== undefined && index === 0) {
          return key;
        }
      }
    }
    return indexedFallback;
  }

  static #expandPivotKeys(row, pivotKey, sourceKey, source, fallback) {
    const pivotCols = Array.isArray(pivotKey) ? pivotKey : [pivotKey];
    for (let i = 0; i < pivotCols.length; i++) {
      const srcCol = Array.isArray(sourceKey) ? sourceKey[i] : sourceKey;
      row[pivotCols[i]] = ModelQueryBuilder.#readPivotValue(source, srcCol, pivotCols[i], fallback, i);
    }
  }

  static #assertRelatedKeyShapesMatch(meta, method) {
    const relatedKeyIsArray = Array.isArray(meta.relatedKey);
    const relatedPivotIsArray = Array.isArray(meta.relatedPivotKey);
    if (relatedKeyIsArray !== relatedPivotIsArray || (relatedKeyIsArray && meta.relatedKey.length !== meta.relatedPivotKey.length)) {
      throw new DiagnosticError(`cannot ${method} with mismatched composite related key definitions`, {
        for: 'belongsToMany.relatedKey',
        received: { relatedKey: meta.relatedKey, relatedPivotKey: meta.relatedPivotKey },
        expected: 'relatedKey and relatedPivotKey both single-column or both arrays of equal length',
        tip: 'declare the composite related key and pivot key columns together'
      });
    }
  }

  static #buildPivotRow(meta, ownerInstance, ownerId, target, extras) {
    const row = {};
    ModelQueryBuilder.#expandPivotKeys(row, meta.foreignPivotKey, meta.parentKey, ownerInstance, ownerId);
    ModelQueryBuilder.#expandPivotKeys(row, meta.relatedPivotKey, meta.relatedKey, target.item ?? target.id, target.id);
    return Object.assign(row, extras);
  }

  static #normalizeWith(args) {
    const normalized = [];
    for (let i = 0; i < args.length; i++) {
      const item = args[i];
      if (typeof item === 'string') {
        const next = args[i + 1];
        const hasConstraint = typeof next === 'function';
        normalized.push({ name: item, constraint: hasConstraint ? next : null });
        if (hasConstraint) i++;
      } else if (Array.isArray(item)) {
        for (const name of item) normalized.push({ name, constraint: null });
      } else if (typeof item === 'object' && item !== null) {
        for (const [name, constraint] of Object.entries(item)) {
          normalized.push({ name, constraint: typeof constraint === 'function' ? constraint : null });
        }
      }
    }
    return normalized;
  }

  static #assertConstraintKeepsGroupingKey(relQuery, meta, relationName) {
    if (!meta || meta.type === 'belongsToMany') return;
    const strategy = ModelQueryBuilder.#RELATION_STRATEGIES[meta.type];
    if (!strategy) return;
    const targetColsRaw = strategy.targetCols(meta);
    const required = (Array.isArray(targetColsRaw) ? targetColsRaw : [targetColsRaw])
      .filter(col => typeof col === 'string')
      .map(col => (col.includes('.') ? col.split('.').pop() : col).toLowerCase());
    if (required.length === 0) return;
    const state = getTableQueryState(relQuery.query);
    if (!state) return;
    const selects = state.selects || [];
    if (selects.length === 0 && !(state.rawSelects && state.rawSelects.length > 0)) return;
    const selected = new Set();
    for (const entry of selects) {
      if (typeof entry !== 'string') continue;
      const trimmed = entry.trim();
      if (trimmed === '*' || trimmed.endsWith('.*')) return;
      const aliasMatch = trimmed.match(/\bas\s+["'`]?([\w]+)["'`]?\s*$/i);
      if (aliasMatch) {
        selected.add(aliasMatch[1].toLowerCase());
        continue;
      }
      const col = trimmed.includes('.') ? trimmed.split('.').pop() : trimmed;
      selected.add(col.replace(/["`[\]]/g, '').toLowerCase());
    }
    for (const raw of state.rawSelects || []) {
      const expr = typeof raw === 'string' ? raw : raw?.expression;
      if (typeof expr !== 'string') continue;
      const trimmedRaw = expr.trim();
      if (trimmedRaw === '*' || /(?:^|,)\s*(?:distinct\s+|all\s+)?(?:[\w$."`]+?\.\*|\*)(?=\s*(?:,|$))/i.test(trimmedRaw)) return;
      const lower = expr.toLowerCase();
      for (const col of required) {
        if (new RegExp(`(^|[^\\w])${col}([^\\w]|$)`).test(lower) || lower.includes(`.${col}`)) {
          selected.add(col);
        }
      }
    }
    const missing = required.filter(col => !selected.has(col));
    if (missing.length === 0) return;
    throw new DiagnosticError(
      `with() constraint for relation "${relationName}" selects away required grouping column(s) ${missing.join(', ')}`,
      {
        for: `${relationName}.select`,
        received: selects.length > 0 ? selects : (state.rawSelects || []).map(raw => (typeof raw === 'string' ? raw : raw?.expression)).filter(Boolean),
        expected: `selects including ${required.join(', ')}`,
        tip: `add ${missing.join(', ')} to the constraint select so eager loading can group ${relationName} rows`
      }
    );
  }

  static async #loadRelation(relQuery, meta, models) {
    const strategy = ModelQueryBuilder.#RELATION_STRATEGIES[meta.type];
    if (!strategy) return { mapping: {}, isComposite: false, sourceCols: null, many: false };
    const { many } = strategy;
    const sourceCols = strategy.sourceCols(meta);
    const targetCols = strategy.targetCols(meta);
    const isComposite = Array.isArray(sourceCols) && Array.isArray(targetCols) && sourceCols.length === targetCols.length;
    const orders = getTableQueryState(relQuery.query)?.orders || [];
    const relState = getTableQueryState(relQuery.query);
    const hasLimitWindow = relState?.limit != null || relState?.offset != null;

    let relatedModels;
    if (hasLimitWindow) {
      relatedModels = [];
      if (isComposite) {
        const seenComposite = new Set();
        for (const model of models) {
          const sig = compositeKeySignature(model, sourceCols);
          if (!sig || seenComposite.has(sig)) continue;
          seenComposite.add(sig);
          const sub = relQuery.clone();
          applyCompositeOrWhere(sub, [model], sourceCols, targetCols);
          relatedModels.push(...await sub.get());
        }
      } else {
        const keys = [...new Set(models.map(m => readModelKey(m, sourceCols)).filter(k => k !== null && k !== undefined))];
        for (const key of keys) {
          const sub = relQuery.clone();
          relatedModels.push(...await sub.where(targetCols, key).get());
        }
      }
      if (relatedModels.length === 0 && isComposite) {
        const anyValid = models.some(m => compositeKeySignature(m, sourceCols));
        if (!anyValid) return { mapping: {}, isComposite, sourceCols, many };
      }
    } else if (isComposite) {
      relatedModels = await ModelQueryBuilder.#batchCompositeQuery(relQuery, models, sourceCols, targetCols);
      if (!relatedModels) return { mapping: {}, isComposite, sourceCols, many };
    } else {
      const keys = [...new Set(models.map(m => readModelKey(m, sourceCols)).filter(k => k !== null && k !== undefined))];
      if (keys.length === 0) return { mapping: {}, isComposite, sourceCols, many };
      relatedModels = await ModelQueryBuilder.#batchWhereIn(relQuery, targetCols, keys);
    }

    const grouped = {};
    const pivotCols = meta.type === 'belongsToMany'
      ? (Array.isArray(meta.foreignPivotKey) ? meta.foreignPivotKey : (Array.isArray(meta.parentKey) ? meta.parentKey : meta.foreignPivotKey))
      : null;
    for (let i = 0; i < relatedModels.length; i++) {
      const rm = relatedModels[i];
      const k = meta.type === 'belongsToMany'
        ? (isComposite ? compositeKeySignature(rm.pivot, pivotCols) : (rm.pivot ? rm.pivot[meta.foreignPivotKey] : null))
        : (isComposite ? compositeKeySignature(rm, targetCols) : readModelKey(rm, targetCols));
      if (k == null) continue;
      if (many) {
        grouped[k] = grouped[k] || [];
        grouped[k].push(rm);
      } else if (!grouped[k]) {
        grouped[k] = rm;
      }
    }

    if (many && orders.length > 0) {
      for (const k in grouped) ModelQueryBuilder.#sortModels(grouped[k], orders, meta);
    }

    return { mapping: grouped, isComposite, sourceCols, many };
  }

  #state;

  /**
   * create a model query builder instance
   * @param {typeof Model} modelClass - model class to bind
   */
  constructor(modelClass) {
    this.modelClass = modelClass;
    this.tableName = modelClass.tableName();
    this.query = modelClass.db().table(this.tableName);
    this.#state = {
      withs: [],
      withConstraints: null,
      relationName: null,
      ownerInstance: null,
      relation: null,
      constrained: false,
      belongsToManyJoined: false,
      belongsToManyForeignSet: false
    };
  }

  get [SYM_MODEL_QUERY_STATE]() {
    return #state in this ? this.#state : undefined;
  }

  set [SYM_MODEL_QUERY_STATE](value) {
    this.#state = value;
  }

  [SYM_EAGER_LOAD](models) {
    return this.#eagerLoad(models);
  }

  #isSingleRelation() {
    return this.#state.relation?.type === 'belongsTo' || this.#state.relation?.type === 'hasOne';
  }

  #getCachedRelation(relKey) {
    if (this.#state.constrained || !relKey) return undefined;
    const owner = this.#state.ownerInstance;
    const ownerRelations = getModelClassOps(owner.constructor)?.getRelations?.(owner);
    if (!ownerRelations || ownerRelations[relKey] === undefined) return undefined;
    return ownerRelations[relKey];
  }

  /**
   * proxy thenable semantics for awaiting a model query directly
   * @param {(value: Model|Model[]|null) => any} [onFulfilled]
   * @param {(err: Error) => any} [onRejected]
   * @returns {Promise<Model|Model[]|null>}
   */
  then(onFulfilled, onRejected) {
    const rel = this.#state.relation;
    const relKey = this.#state.relationName || (rel ? `${rel.type}:${rel.RelatedModel?.name || ''}:${rel.foreignKey || rel.foreignPivotKey || ''}` : null);
    const cached = this.#getCachedRelation(relKey);
    if (cached !== undefined) {
      const result = this.#isSingleRelation()
        ? (Array.isArray(cached) ? cached[0] || null : cached)
        : (Array.isArray(cached) ? cached : cached === null ? [] : [cached]);
      return Promise.resolve(result).then(onFulfilled, onRejected);
    }
    if (this.#hasMissingRelationKeys()) {
      const result = this.#isSingleRelation() ? null : [];
      this.#cacheRelation(result, relKey);
      return Promise.resolve(result).then(onFulfilled, onRejected);
    }
    return this.get().then(results => {
      const result = this.#isSingleRelation() ? (results[0] || null) : results;
      this.#cacheRelation(result, relKey);
      return result;
    }).then(onFulfilled, onRejected);
  }

  /**
   * async iteration over the fetched model instances
   * @yields {Model}
   */
  async *[Symbol.asyncIterator]() {
    const models = await this.get();
    for (const model of models) yield model;
  }

  #cacheRelation(result, relKey = null) {
    if (this.#state.constrained || !this.#state.ownerInstance) return;
    const owner = this.#state.ownerInstance;
    const ownerOps = getModelClassOps(owner.constructor);
    const ownerRelations = ownerOps?.ensureRelations?.(owner);
    if (!ownerRelations) return;
    if (this.#state.relationName) {
      ownerRelations[this.#state.relationName] = result;
      ownerOps.defineRelationProperty(owner, this.#state.relationName);
    }
    if (relKey) {
      ownerRelations[relKey] = result;
    }
  }

  /**
   * create a shallow clone of the query builder
   * @returns {ModelQueryBuilder}
   */
  clone() {
    const qb = new this.modelClass.ModelQueryBuilder(this.modelClass);
    qb.tableName = this.tableName;
    qb.query = typeof this.query?.clone === 'function' ? this.query.clone() : this.query;
    const targetState = qb.#state;
    targetState.withs = [...this.#state.withs];
    targetState.withConstraints = this.#state.withConstraints ? new Map(this.#state.withConstraints) : null;
    targetState.relationName = this.#state.relationName;
    targetState.ownerInstance = this.#state.ownerInstance;
    targetState.relation = this.#state.relation ? { ...this.#state.relation, pivotColumns: [...(this.#state.relation.pivotColumns || [])] } : null;
    targetState.constrained = this.#state.constrained;
    targetState.belongsToManyJoined = this.#state.belongsToManyJoined;
    targetState.belongsToManyForeignSet = this.#state.belongsToManyForeignSet;
    return qb;
  }

  /**
   * apply callback when condition is truthy
   * @param {*} value - condition value
   * @param {(query: ModelQueryBuilder, value: any) => any} callback
   * @param {((query: ModelQueryBuilder, value: any) => any)} [defaultCallback]
   * @returns {ModelQueryBuilder} chainable
   */
  when(value, callback, defaultCallback) {
    if (value) {
      callback(this, value);
    } else if (defaultCallback) {
      defaultCallback(this, value);
    }
    return this;
  }

  /**
   * apply callback when condition is falsy
   * @param {*} value - condition value
   * @param {(query: ModelQueryBuilder, value: any) => any} callback
   * @param {((query: ModelQueryBuilder, value: any) => any)} [defaultCallback]
   * @returns {ModelQueryBuilder} chainable
   */
  unless(value, callback, defaultCallback) {
    if (!value) {
      callback(this, value);
    } else if (defaultCallback) {
      defaultCallback(this, value);
    }
    return this;
  }

  /**
   * eager load related models when the query runs
   * @param {string[]} relations - relationship names (supports dot notation for nested loads)
   * @returns {ModelQueryBuilder} chainable
   */
  with(...relations) {
    for (const { name, constraint } of ModelQueryBuilder.#normalizeWith(relations)) {
      this.#state.withs.push(name);
      if (constraint) {
        if (!this.#state.withConstraints) this.#state.withConstraints = new Map();
        this.#state.withConstraints.set(name, constraint);
      }
    }
    if (this.#state.relationName) this.#state.constrained = true;
    return this;
  }

  /**
   * specify additional pivot columns to retrieve in belongsToMany relations
   * @param {string[]} columns - pivot column names
   * @returns {ModelQueryBuilder} chainable
   */
  withPivot(...columns) {
    if (this.#state.relation && this.#state.relation.type === 'belongsToMany') {
      const cols = columns.flat();
      this.#state.relation.pivotColumns.push(...cols);
    }
    return this;
  }

  #prepareBelongsToManyQuery() {
    if (!this.#state.relation || this.#state.relation.type !== 'belongsToMany' || this.#state.belongsToManyJoined) return;
    const meta = this.#state.relation;
    const relatedPivotKeys = Array.isArray(meta.relatedPivotKey) ? meta.relatedPivotKey : [meta.relatedPivotKey];
    const relatedKeys = Array.isArray(meta.relatedKey) ? meta.relatedKey : [meta.relatedKey];

    if (relatedPivotKeys.length > 1 || relatedKeys.length > 1) {
      this.query.join(meta.pivotTable, (join) => {
        const count = Math.max(relatedPivotKeys.length, relatedKeys.length);
        for (let i = 0; i < count; i++) {
          const rpk = relatedPivotKeys[i] || relatedPivotKeys[0];
          const rk = relatedKeys[i] || relatedKeys[0];
          join.on(`${meta.pivotTable}.${rpk}`, '=', `${this.tableName}.${rk}`);
        }
      });
    } else {
      this.query.join(meta.pivotTable, `${meta.pivotTable}.${relatedPivotKeys[0]}`, '=', `${this.tableName}.${relatedKeys[0]}`);
    }

    const selects = getTableQueryState(this.query)?.selects;
    if (selects && selects.length === 1 && selects[0] === '*') {
      this.query.select(`${this.tableName}.*`);
    }
    const grammar = this.query.grammar || this.query.db?.grammar;
    const foreignPivotKeys = Array.isArray(meta.foreignPivotKey) ? meta.foreignPivotKey : [meta.foreignPivotKey];
    for (const fpk of foreignPivotKeys) {
      const colExpr = wrapColumn(`${meta.pivotTable}.${fpk}`, grammar);
      const aliasExpr = escapeIdentifier(`_pivot_${fpk}`, grammar);
      this.query.selectRaw(`${colExpr} AS ${aliasExpr}`);
    }
    for (const rpk of relatedPivotKeys) {
      const colExpr = wrapColumn(`${meta.pivotTable}.${rpk}`, grammar);
      const aliasExpr = escapeIdentifier(`_pivot_${rpk}`, grammar);
      this.query.selectRaw(`${colExpr} AS ${aliasExpr}`);
    }
    for (const col of meta.pivotColumns || []) {
      const colExpr = wrapColumn(`${meta.pivotTable}.${col}`, grammar);
      const aliasExpr = escapeIdentifier(`_pivot_${col}`, grammar);
      this.query.selectRaw(`${colExpr} AS ${aliasExpr}`);
    }
    const parentVal = this.#state.ownerInstance ? readModelKey(this.#state.ownerInstance, meta.parentKey) : undefined;
    if (parentVal !== undefined && parentVal !== null && !this.#state.belongsToManyForeignSet) {
      if (Array.isArray(meta.parentKey) && Array.isArray(parentVal)) {
        for (let i = 0; i < foreignPivotKeys.length; i++) {
          this.query.where(`${meta.pivotTable}.${foreignPivotKeys[i]}`, parentVal[i]);
        }
      } else {
        this.query.where(`${meta.pivotTable}.${foreignPivotKeys[0]}`, parentVal);
      }
      this.#state.belongsToManyForeignSet = true;
    }
    this.#state.belongsToManyJoined = true;
  }

  #hydrateRows(rows) {
    if (!rows || rows.length === 0) return [];
    const ops = getModelClassOps(this.modelClass);
    const isBtm = this.#state.relation?.type === 'belongsToMany';
    if (typeof ops?.hydrateBatch === 'function') {
      return ops.hydrateBatch(this.modelClass, rows, isBtm);
    }
    return rows.map(r => ops.hydrate(this.modelClass, r));
  }

  #hasMissingRelationKeys() {
    if (!this.#state.relation || !this.#state.ownerInstance) return false;
    const key = this.#state.relation.type === 'belongsTo'
      ? this.#state.relation.foreignKey
      : (this.#state.relation.type === 'belongsToMany' ? this.#state.relation.parentKey : this.#state.relation.localKey);
    return Array.isArray(key)
      ? key.some(k => readModelKey(this.#state.ownerInstance, k) == null)
      : readModelKey(this.#state.ownerInstance, key) == null;
  }

  /**
   * retrieve all models, optionally selecting specific columns
   * @param {...string|string[]} columns - optional column names to select
   * @returns {Promise<Model[]>}
   */
  async all(...columns) {
    if (columns.length > 0) {
      const flat = columns.flat();
      if (flat.length > 0) {
        return this.select(...flat).get();
      }
    }
    return this.get();
  }

  /**
   * execute the query and return hydrated model instances (eager loads relations if registered)
   * @returns {Promise<Model[]>}
   */
  async get() {
    try {
      const cached = this.#getCachedRelation(this.#state.relationName);
      if (cached !== undefined) {
        return Array.isArray(cached) ? cached : cached === null ? [] : [cached];
      }
      if (this.#hasMissingRelationKeys()) {
        const res = this.#isSingleRelation() ? null : [];
        this.#cacheRelation(res);
        return [];
      }
      this.#prepareBelongsToManyQuery();
      const rows = await this.query.get();
      let models = this.#hydrateRows(rows);
      if (this.#state.withs.length > 0 && models.length > 0) {
        models = await this.#eagerLoad(models);
      }
      if (this.#state.relationName) {
        const relData = this.#isSingleRelation() ? (models[0] || null) : models;
        this.#cacheRelation(relData);
      }
      return models;
    } catch (err) {
      if (err.isDiagnostic) throw err;
      throw new DiagnosticError(
        `query failed for ${this.modelClass?.name || 'Model'}: ${err.message}`,
        {
          for: `${this.tableName || 'model'}.query`,
          cause: err,
          tip: `verify query conditions and schema for table "${this.tableName}"`
        }
      );
    }
  }

  /**
   * find a record by primary key using current query constraints
   * @param {number|string|object} id - primary key value
   * @returns {Promise<Model|null>}
   */
  async find(id) {
    if (id === null || id === undefined) {
      throw new DiagnosticError(
        `${this.modelClass?.name || 'Model'}.find() requires a non null id argument`,
        {
          for: 'id',
          received: id,
          expected: 'a non null primary key value (string or number)',
          tip: 'check that the value came back from the database and was not deleted underneath you'
        }
      );
    }
    const pk = await this.modelClass.getPrimaryKeyName();
    if (!pk) {
      throw new DiagnosticError(
        `${this.modelClass?.name || 'Model'}.find() cannot find record: table "${this.tableName}" has no primary key`,
        {
          for: `${this.tableName}`,
          received: id,
          expected: 'a table with a primary key column',
          tip: `use ${this.modelClass?.name || 'Model'}.where(conditions) to query tables without a primary key`
        }
      );
    }
    if (Array.isArray(pk)) {
      let keyObj = id;
      if (typeof keyObj === 'string' && keyObj.startsWith('{') && keyObj.endsWith('}')) {
        try { keyObj = JSON.parse(keyObj); } catch { }
      }
      if (typeof keyObj === 'object' && keyObj !== null && typeof keyObj.getKey === 'function') {
        keyObj = keyObj.getKey();
      }
      if (typeof keyObj !== 'object' || keyObj === null) {
        throw new DiagnosticError(
          `${this.modelClass?.name || 'Model'}.find() for composite primary key requires an object with all key parts`,
          {
            for: 'id',
            received: id,
            expected: `object with all key parts: { ${pk.join(', ')} }`,
            tip: `pass an object literal like ${this.modelClass?.name || 'Model'}.find({ ${pk.map(k => `${k}: <value>`).join(', ')} })`
          }
        );
      }
      const missing = pk.filter(k => readModelKey(keyObj, k) == null);
      if (missing.length > 0) {
        throw new DiagnosticError(
          `${this.modelClass?.name || 'Model'}.find() for composite primary key is missing key parts`,
          {
            for: 'id',
            received: id,
            expected: `object with all key parts: { ${pk.join(', ')} }`,
            tip: `missing keys: ${missing.join(', ')}`
          }
        );
      }
      const condition = {};
      for (let i = 0; i < pk.length; i++) {
        condition[pk[i]] = readModelKey(keyObj, pk[i]);
      }
      const qb = this.clone();
      qb.where(condition);
      return qb.first();
    }
    try {
      const qb = this.clone();
      qb.where({ [pk]: id });
      return await qb.first();
    } catch (err) {
      if (err.isDiagnostic) {
        if (!err.for || err.for === pk || err.for === 'column') {
          err.for = `${this.tableName}.${pk}`;
        }
        if (err.received === pk || err.received === undefined) {
          err.received = id;
        }
        if (!err.at) {
          err.at = DiagnosticError.findCallSite((new Error()).stack);
        }
        throw err;
      }
      throw err;
    }
  }

  /**
   * execute the query with a LIMIT 1 and return the first model or null
   * @returns {Promise<Model|null>}
   */
  async first() {
    const qb = this.clone();
    qb.limit(1);
    const results = await qb.get();
    return results.length ? results[0] : null;
  }

  /**
   * execute query with a condition and limit 1 returning first model or null
   * @param {string|object} column - column name or condition object
   * @param {*} [operatorOrValue] - operator or value
   * @param {*} [value] - value when operator is provided
   * @returns {Promise<Model|null>}
   */
  async firstWhere(column, operatorOrValue, value) {
    const qb = this.clone();
    if (value !== undefined) {
      qb.where(column, operatorOrValue, value);
    } else if (operatorOrValue !== undefined) {
      qb.where(column, '=', operatorOrValue);
    } else {
      qb.where(column);
    }
    return qb.first();
  }

  /**
   * get the raw compiled sql string for the query
   * @returns {string} compiled sql
   */
  toSql() {
    this.#prepareBelongsToManyQuery();
    return this.query.toSql();
  }

  /**
   * determine if any matching records exist
   * @returns {Promise<boolean>}
   */
  async exists() {
    if (this.#hasMissingRelationKeys()) return false;
    this.#prepareBelongsToManyQuery();
    return this.query.exists();
  }

  /**
   * determine if no matching records exist
   * @returns {Promise<boolean>}
   */
  async doesntExist() {
    if (this.#hasMissingRelationKeys()) return true;
    this.#prepareBelongsToManyQuery();
    return this.query.doesntExist();
  }

  /**
   * fetch the most recent rows ordered by a column descending
   * @param {number|null} [count=null] - number of rows; null returns a single model
   * @param {string} [column='created_at'] - column to order by
   * @returns {Promise<Model|Model[]|null>} single model when `count` is null, model array when count > 0, null when no rows match
   */
  async latest(count = null, column = 'created_at') {
    const qb = this.clone();
    qb.orderBy(column, 'DESC');
    if (count === null || count === undefined) {
      qb.limit(1);
      const results = await qb.get();
      return results.length ? results[0] : null;
    }
    const n = parseInt(count, 10);
    if (Number.isFinite(n) && n > 0) qb.limit(n);
    return qb.get();
  }

  #extractWhereAttributes() {
    const extracted = {};
    const wheres = getTableQueryState(this.query)?.wheres || [];
    for (const w of wheres) {
      if (w.type === 'basic' && w.data) {
        for (const [key, val] of Object.entries(w.data)) {
          const col = key.includes('.') ? key.slice(key.lastIndexOf('.') + 1) : key;
          extracted[col] = val;
        }
      } else if (w.type === 'advanced' && (w.operator === '=' || !w.operator) && w.value !== undefined) {
        const col = typeof w.column === 'string' && w.column.includes('.')
          ? w.column.slice(w.column.lastIndexOf('.') + 1)
          : w.column;
        extracted[col] = w.value;
      }
    }
    return extracted;
  }

  /**
   * find the first model matching `attributes`; create it (with `values` merged) when none exists
   * @param {object} attributes - columns used to search
   * @param {object} [values={}] - extra columns appended when creating
   * @returns {Promise<Model>}
   */
  async firstOrCreate(attributes, values = {}) {
    const queryAttrs = this.#extractWhereAttributes();
    const cleanAttrs = {};
    if (attributes) {
      for (const [key, val] of Object.entries(attributes)) {
        const col = key.includes('.') ? key.slice(key.lastIndexOf('.') + 1) : key;
        cleanAttrs[col] = val;
      }
    }
    const searchAttrs = { ...queryAttrs, ...cleanAttrs };
    if (attributes && Object.keys(attributes).length > 0) this.where(attributes);
    const instance = await this.first();
    if (instance) return instance;
    try {
      // search attributes are developer specified match keys so the create path bypasses mass assignment guards like forceFill
      const createInput = { ...searchAttrs, ...values };
      return await (typeof this.modelClass.forceCreate === 'function'
        ? this.modelClass.forceCreate(createInput)
        : this.modelClass.create(createInput));
    } catch (err) {
      if (ModelQueryBuilder.#isDuplicateError(err)) {
        const found = await new this.modelClass.ModelQueryBuilder(this.modelClass).where(searchAttrs).first();
        if (found) return found;
      }
      throw err;
    }
  }

  /**
   * update the first model matching `attributes`; create it (with `values` merged) when none exists
   * @param {object} attributes - columns used to search
   * @param {object} [values={}] - columns to set on update or on create
   * @returns {Promise<Model>}
   */
  async updateOrCreate(attributes, values = {}) {
    const queryAttrs = this.#extractWhereAttributes();
    const cleanAttrs = {};
    if (attributes) {
      for (const [key, val] of Object.entries(attributes)) {
        const col = key.includes('.') ? key.slice(key.lastIndexOf('.') + 1) : key;
        cleanAttrs[col] = val;
      }
    }
    const searchAttrs = { ...queryAttrs, ...cleanAttrs };
    if (attributes && Object.keys(attributes).length > 0) this.where(attributes);
    const applyForced = async (target) => {
      if (typeof target?.forceFill === 'function') {
        target.forceFill(values);
        await target.save();
      } else {
        await target.update(values);
      }
    };
    const instance = await this.first();
    if (instance) {
      await applyForced(instance);
      return instance;
    }
    try {
      const createInput = { ...searchAttrs, ...values };
      return await (typeof this.modelClass.forceCreate === 'function'
        ? this.modelClass.forceCreate(createInput)
        : this.modelClass.create(createInput));
    } catch (err) {
      if (ModelQueryBuilder.#isDuplicateError(err)) {
        const found = await new this.modelClass.ModelQueryBuilder(this.modelClass).where(searchAttrs).first();
        if (found) {
          await applyForced(found);
          return found;
        }
      }
      throw err;
    }
  }

  #assertBelongsToMany(method) {
    if (!this.#state.relation || this.#state.relation.type !== 'belongsToMany') {
      throw new DiagnosticError(`${method}() can only be called on a belongsToMany relationship`, {
        for: method,
        received: this.#state.relation?.type,
        expected: 'belongsToMany relationship',
        tip: 'ensure the relationship is defined with this.belongsToMany()'
      });
    }
    return this.#state.relation;
  }

  #resolveOwnerId(meta, method) {
    const owner = this.#state.ownerInstance;
    if (owner && Array.isArray(meta.parentKey)) {
      const keyObject = {};
      let missing = false;
      for (const col of meta.parentKey) {
        let value = readModelKey(owner, col);
        if ((value === null || value === undefined) && typeof owner.getKey === 'function' && typeof owner.getKey() === 'object') {
          value = owner.getKey()?.[col];
        }
        keyObject[col] = value;
        if (value === null || value === undefined) missing = true;
      }
      if (!missing && method === 'attach') return keyObject;
      if (!missing) {
        throw new DiagnosticError(`cannot ${method} with a composite primary key parent`, {
          for: meta.parentKey.join(','),
          received: keyObject,
          expected: `a single-column parent key for ${method}()`,
          tip: `composite ${method} is not supported; detach or sync through explicit pivot table queries`
        });
      }
      const prep = method === 'attach' ? 'to' : (method === 'detach' ? 'from' : 'on');
      const gerund = method === 'attach' ? 'attaching' : (method === 'detach' ? 'detaching' : 'syncing');
      throw new DiagnosticError(`cannot ${method} ${prep} model without a primary key`, {
        for: meta.parentKey.join(','),
        received: keyObject,
        expected: 'persisted model with primary key',
        tip: `save the parent model before ${gerund} related records`
      });
    }
    const ownerId = owner
      ? (readModelKey(owner, meta.parentKey) ?? (typeof owner.getKey === 'function' && typeof owner.getKey() === 'object' ? owner.getKey()?.[meta.parentKey] : null))
      : null;
    if (ownerId === null || ownerId === undefined) {
      const prep = method === 'attach' ? 'to' : (method === 'detach' ? 'from' : 'on');
      const gerund = method === 'attach' ? 'attaching' : (method === 'detach' ? 'detaching' : 'syncing');
      throw new DiagnosticError(`cannot ${method} ${prep} model without a primary key`, {
        for: meta.parentKey,
        received: ownerId,
        expected: 'persisted model with primary key',
        tip: `save the parent model before ${gerund} related records`
      });
    }
    return ownerId;
  }

  #clearOwnerRelationCache() {
    const owner = this.#state.ownerInstance;
    const ownerRelations = getModelClassOps(owner.constructor)?.getRelations?.(owner);
    if (ownerRelations && this.#state.relationName) {
      delete ownerRelations[this.#state.relationName];
    }
  }

  /**
   * attach related model id(s) with pivot attributes
   * @param {number|string|Array|object} ids - related model id(s) or map of ids to pivot attributes
   * @param {object} [attributes={}] - additional pivot attributes
   * @returns {Promise<Array>} inserted row objects
   */
  async attach(ids, attributes = {}) {
    const meta = this.#assertBelongsToMany('attach');
    ModelQueryBuilder.#assertRelatedKeyShapesMatch(meta, 'attach');
    const ownerId = this.#resolveOwnerId(meta, 'attach');
    const targets = ModelQueryBuilder.#normalizePivotTargets(ids, meta);
    if (targets.length === 0) return [];

    const rows = targets.map(target => ModelQueryBuilder.#buildPivotRow(
      meta,
      this.#state.ownerInstance,
      ownerId,
      target,
      { ...attributes, ...target.extra }
    ));

    const db = this.modelClass.db();
    await db.table(meta.pivotTable).insert(rows.length === 1 ? rows[0] : rows);
    this.#clearOwnerRelationCache();
    return rows;
  }

  /**
   * detach related model id(s) from the pivot table
   * @param {number|string|Array|null} [ids=null] - related model id(s) to remove, or null to detach all
   * @returns {Promise<number>} affected rows count
   */
  async detach(ids = null) {
    const meta = this.#assertBelongsToMany('detach');
    const ownerId = this.#resolveOwnerId(meta, 'detach');
    if (Array.isArray(ids) && ids.length === 0) return 0;
    if (ids != null && (Array.isArray(meta.relatedPivotKey) || Array.isArray(meta.relatedKey))) {
      throw new DiagnosticError('cannot detach composite pivot keys by id', {
        for: (Array.isArray(meta.relatedPivotKey) ? meta.relatedPivotKey : meta.relatedKey).join(','),
        received: ids,
        expected: 'a single-column related pivot key for detach()',
        tip: 'detach composite pivot rows through explicit pivot table queries, or call detach() with no ids to remove all'
      });
    }
    const db = this.modelClass.db();
    let q = db.table(meta.pivotTable).where(meta.foreignPivotKey, ownerId);

    if (ids !== null && ids !== undefined) {
      if (Array.isArray(ids)) {
        if (ids.length === 0) return 0;
        const resolvedIds = ids.map(item => resolvePivotId(item, meta));
        q = q.whereIn(meta.relatedPivotKey, resolvedIds);
      } else {
        const singleId = resolvePivotId(ids, meta);
        q = q.where(meta.relatedPivotKey, singleId);
      }
    }

    const result = await q.delete();
    this.#clearOwnerRelationCache();
    return result?.affectedRows ?? (typeof result === 'number' ? result : 1);
  }

  /**
   * sync pivot associations, detaching missing IDs and updating attributes
   * @param {Array|object} ids - target ids array or map of id to attributes
   * @param {boolean} [detaching=true] - whether to detach unlisted IDs
   * @returns {Promise<{ attached: Array, detached: Array, updated: Array }>}
   */
  async sync(ids, detaching = true) {
    const meta = this.#assertBelongsToMany('sync');
    ModelQueryBuilder.#assertRelatedKeyShapesMatch(meta, 'sync');
    const ownerId = this.#resolveOwnerId(meta, 'sync');
    const targets = ModelQueryBuilder.#normalizePivotTargets(ids, meta);
    const targetKeyOf = (target) => {
      if (Array.isArray(meta.relatedKey)) {
        const parts = meta.relatedKey.map((srcCol, i) => ModelQueryBuilder.#readPivotValue(
          target.item,
          srcCol,
          Array.isArray(meta.relatedPivotKey) ? meta.relatedPivotKey[i] : undefined,
          target.id,
          i
        ));
        if (parts.some(v => v === null || v === undefined)) {
          throw new DiagnosticError('cannot sync composite pivot target without a complete related key', {
            for: meta.relatedKey.join(','),
            received: target.item ?? target.id,
            expected: 'a target carrying every related key column',
            tip: 'pass model instances or objects with all composite related key values'
          });
        }
        return JSON.stringify(parts.map(v => String(v)));
      }
      return String(target.id);
    };
    const targetMap = new Map();
    for (const target of targets) {
      targetMap.set(targetKeyOf(target), target);
    }

    const db = this.modelClass.db();
    const executeInTx = typeof db.transaction === 'function' ? (fn) => db.transaction(fn) : (fn) => fn();

    return await executeInTx(async () => {
      const existingRows = await db.table(meta.pivotTable).where(meta.foreignPivotKey, ownerId).get();
      const existingIds = existingRows.map(r => Array.isArray(meta.relatedPivotKey)
        ? JSON.stringify(meta.relatedPivotKey.map(col => String(r[col] ?? '')))
        : String(r[meta.relatedPivotKey]));

      const targetIds = [...targetMap.keys()];
      const toAttach = targetIds.filter(id => !existingIds.includes(id));
      const toDetach = detaching ? existingIds.filter(id => !targetIds.includes(id)) : [];
      const toUpdate = targetIds.filter(id => existingIds.includes(id) && Object.keys(targetMap.get(id).extra).length > 0);

      if (Array.isArray(meta.relatedPivotKey) && (toDetach.length > 0 || toUpdate.length > 0)) {
        throw new DiagnosticError('cannot detach or update composite pivot keys through sync()', {
          for: meta.relatedPivotKey.join(','),
          received: [...toDetach, ...toUpdate],
          expected: 'a single-column related pivot key for sync detach and update',
          tip: 'detach or update composite pivot rows through explicit pivot table queries'
        });
      }

      if (toDetach.length > 0) {
        await db.table(meta.pivotTable)
          .where(meta.foreignPivotKey, ownerId)
          .whereIn(meta.relatedPivotKey, toDetach)
          .delete();
      }

      if (toAttach.length > 0) {
        const attachRows = toAttach.map(strId => {
          const item = targetMap.get(strId);
          return ModelQueryBuilder.#buildPivotRow(meta, this.#state.ownerInstance, ownerId, item, item.extra);
        });
        await db.table(meta.pivotTable).insert(attachRows);
      }

      if (toUpdate.length > 0) {
        // rows carrying identical pivot extras share one whereIn update instead of one update per row
        const stableKey = (value) => Array.isArray(value)
          ? `[${value.map(stableKey).join(',')}]`
          : (value && typeof value === 'object' && !(value instanceof Date)
            ? `{${Object.keys(value).sort().map(k => `${JSON.stringify(k)}:${stableKey(value[k])}`).join(',')}}`
            : JSON.stringify(value));
        const groups = new Map();
        for (const strId of toUpdate) {
          const item = targetMap.get(strId);
          const extra = item.extra;
          if (Object.keys(extra).length === 0) continue;
          const groupKey = stableKey(extra);
          let group = groups.get(groupKey);
          if (!group) {
            group = { extra, ids: [] };
            groups.set(groupKey, group);
          }
          group.ids.push(item.id);
        }
        for (const group of groups.values()) {
          if (group.ids.length === 1) {
            await db.table(meta.pivotTable)
              .where(meta.foreignPivotKey, ownerId)
              .where(meta.relatedPivotKey, group.ids[0])
              .update(group.extra);
          } else {
            await db.table(meta.pivotTable)
              .where(meta.foreignPivotKey, ownerId)
              .whereIn(meta.relatedPivotKey, group.ids)
              .update(group.extra);
          }
        }
      }

      this.#clearOwnerRelationCache();

      const displayId = (key) => (Array.isArray(meta.relatedKey) ? targetMap.get(key)?.id : key);
      return {
        attached: toAttach.map(displayId),
        detached: toDetach,
        updated: toUpdate.map(displayId)
      };
    });
  }

  /**
   * paginate this query, reading `page` from the request context
   * @param {number} [perPage=10] - rows per page
   * @param {string} [pageName='page'] - query parameter name for page number
   * @returns {Promise<{ data: Model[], total: number, per_page: number, current_page: number, last_page: number, next_page_url: string|null, prev_page_url: string|null }>}
   */
  async paginate(perPage = 10, pageName = 'page') {
    const req = RequestContext.get();
    let page = parseInt(req?.query?.[pageName] ?? req?.[pageName] ?? 1, 10);
    if (isNaN(page) || page < 1) page = 1;
    if (this.#hasMissingRelationKeys()) {
      return new Paginator([], 0, perPage, page, { pageName });
    }
    const offset = (page - 1) * perPage;
    const qb = this.clone();
    qb.#prepareBelongsToManyQuery();
    qb.limit(perPage).offset(offset);
    const { rows, total } = await qb.query.getWithCount();
    let actualTotal = total;
    if (rows.length === 0) {
      actualTotal = await qb.query.count();
    }
    let models = qb.#hydrateRows(rows);
    if (qb.#state.withs.length > 0 && models.length > 0) {
      models = await qb.#eagerLoad(models);
    }
    return new Paginator(models, actualTotal, perPage, page, { pageName });
  }

  async #eagerLoad(models) {
    const classState = getModelClassState(this.modelClass);
    if (!classState.dummyInstance) {
      classState.dummyInstance = new this.modelClass();
    }
    const dummy = classState.dummyInstance;
    const groupedRelations = {};
    for (const relationPath of this.#state.withs) {
      const parts = relationPath.split('.');
      const current = parts[0];
      const nested = parts.slice(1).join('.');
      if (!groupedRelations[current]) groupedRelations[current] = [];
      if (nested) groupedRelations[current].push(nested);
    }

    const entries = Object.entries(groupedRelations);
    const tasks = entries.map(([relationName, nestedRelations]) => {
      if (typeof dummy[relationName] !== 'function') {
        throw new DiagnosticError(
          `relation "${relationName}" is not defined on model ${this.modelClass.name}`,
          {
            for: 'with',
            received: relationName,
            expected: `a method on ${this.modelClass.name} returning a relationship (hasMany, belongsTo, hasOne, belongsToMany)`,
            tip: `add \`${relationName}() { return this.belongsToMany(...) }\` to ${this.modelClass.name} or remove "${relationName}" from the with() list`
          }
        );
      }
      const relQuery = dummy[relationName]();
      const relState = relQuery.#state;
      relState.ownerInstance = null;
      const meta = relState.relation;
      if (!meta) {
        throw new DiagnosticError(
          `${relationName}() on ${this.modelClass.name} did not return a valid relationship`,
          {
            for: relationName,
            received: relQuery,
            expected: 'a ModelQueryBuilder produced by hasMany, belongsTo, hasOne, or belongsToMany',
            tip: `make sure ${this.modelClass.name}.${relationName}() returns this.hasMany()/belongsTo()/hasOne()/belongsToMany()`
          }
        );
      }
      if (this.#state.withConstraints && this.#state.withConstraints.has(relationName)) {
        const constraint = this.#state.withConstraints.get(relationName);
        constraint(relQuery);
        ModelQueryBuilder.#assertConstraintKeepsGroupingKey(relQuery, meta, relationName);
      }
      if (nestedRelations.length) {
        for (const n of nestedRelations) {
          const fullPath = `${relationName}.${n}`;
          if (this.#state.withConstraints && this.#state.withConstraints.has(fullPath)) {
            relQuery.with({ [n]: this.#state.withConstraints.get(fullPath) });
          } else {
            relQuery.with(n);
          }
        }
      }
      return { relationName, relQuery, meta };
    });

    const results = await Promise.all(tasks.map(async ({ relationName, relQuery, meta }) => {
      const loaded = await ModelQueryBuilder.#loadRelation(relQuery, meta, models);
      return { relationName, ...loaded };
    }));

    const modelOps = getModelClassOps(this.modelClass);
    const definedRelClasses = new Set();
    for (const { relationName, mapping, isComposite, sourceCols, many } of results) {
      const map = mapping || {};
      modelOps?.defineRelationProperty(this.modelClass, relationName);
      definedRelClasses.clear();
      definedRelClasses.add(this.modelClass);
      for (const model of models) {
        const ctor = model.constructor;
        const instanceOps = ctor === this.modelClass ? modelOps : (getModelClassOps(ctor) || modelOps);
        const relations = instanceOps.ensureRelations(model);
        const k = isComposite
          ? compositeKeySignature(model, sourceCols)
          : readModelKey(model, sourceCols);
        relations[relationName] = (k != null && map[k]) ? map[k] : (many ? [] : null);
        if (!definedRelClasses.has(ctor)) {
          definedRelClasses.add(ctor);
          instanceOps?.defineRelationProperty(ctor, relationName);
        }
      }
    }
    return models;
  }

  #uncastData(data) {
    return uncastData(this.modelClass, data);
  }

  #assertOwnerPersisted(action) {
    if (this.#hasMissingRelationKeys()) {
      const gerund = action === 'update' ? 'updating' : `${action}ing`;
      throw new DiagnosticError(
        `cannot ${action} relation "${this.#state.relationName || 'relation'}" on unpersisted ${this.#state.ownerInstance?.constructor?.name || 'Model'}`,
        {
          for: `${this.tableName || 'model'}.${action}`,
          tip: `save the parent model before ${gerund} related records`
        }
      );
    }
  }

  async #resolveUsesTimestamps() {
    const modelClass = this.modelClass;
    if (!modelClass) return false;
    if (modelClass.timestamps === true) return true;
    if (modelClass.timestamps === false) return false;
    const classState = getModelClassState(modelClass);
    if (classState.hasTimestamps !== undefined) return classState.hasTimestamps;
    if (typeof modelClass.usesTimestamps === 'function' && modelClass.usesTimestamps()) return true;
    const db = typeof modelClass.db === 'function' ? modelClass.db() : null;
    if (typeof db?.getTableColumns === 'function') {
      try {
        const cols = await db.getTableColumns(modelClass.tableName());
        // an empty probe is inconclusive so it is not cached and matches the instance save probe rule
        if (!cols || cols.size === 0) return false;
        const has = cols.has('updated_at');
        classState.hasTimestamps = has;
        return has;
      } catch {
        return false;
      }
    }
    return false;
  }

  async #withTimestamp(data, skipColumn = null) {
    const result = this.#uncastData(data || {});
    if (skipColumn !== 'updated_at' && !('updated_at' in result) && await this.#resolveUsesTimestamps()) {
      result.updated_at = resolveTimestampValue(this.modelClass);
    }
    return result;
  }

  /**
   * update records matching query, injecting updated_at if model uses timestamps
   * @param {object} data - columns to update
   * @param {object} [where={}] - conditions
   * @returns {Promise<object>}
   */
  async update(data, where = {}) {
    // builder level mutation is intentionally unguarded because the fields are coded explicitly by the developer
    this.#assertOwnerPersisted('update');
    this.#prepareBelongsToManyQuery();
    return this.query.update(await this.#withTimestamp(data), where);
  }

  /**
   * increment column on records matching query, injecting updated_at if model uses timestamps
   * @param {string} column - column name
   * @param {number} [amount=1] - increment amount
   * @param {object} [extra={}] - extra column/values to update
   * @param {object} [where={}] - conditions
   * @returns {Promise<object>}
   */
  async increment(column, amount = 1, extra = {}, where = {}) {
    this.#assertOwnerPersisted('increment');
    this.#prepareBelongsToManyQuery();
    return this.query.increment(column, amount, await this.#withTimestamp(extra, column), where);
  }

  /**
   * decrement column on records matching query, injecting updated_at if model uses timestamps
   * @param {string} column - column name
   * @param {number} [amount=1] - decrement amount
   * @param {object} [extra={}] - extra column/values to update
   * @param {object} [where={}] - conditions
   * @returns {Promise<object>}
   */
  async decrement(column, amount = 1, extra = {}, where = {}) {
    this.#assertOwnerPersisted('decrement');
    this.#prepareBelongsToManyQuery();
    return this.query.decrement(column, amount, await this.#withTimestamp(extra, column), where);
  }
}

export default ModelQueryBuilder;