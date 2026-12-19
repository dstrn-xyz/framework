/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import RequestContext from '../http/RequestContext.js';
import { wrapTable, wrapColumn, hashParams } from './SqlHelpers.js';
import { ensureRequestCold } from '../http/RequestState.js';
import { withQueryFlags } from './ModelState.js';
import { cloneRows } from '../support/InternalHelpersUtil.js';

const MAX_BATCH_VALUES = 1024;

// groups are keyed by database instance so queries from different connections never merge onto the first caller connection
const DB_IDS = new WeakMap();
let nextDbId = 1;

function dbIdFor(db) {
  if (!db || (typeof db !== 'object' && typeof db !== 'function')) return 0;
  let id = DB_IDS.get(db);
  if (!id) {
    id = nextDbId++;
    DB_IDS.set(db, id);
  }
  return id;
}

// batched rows are matched back by stringified column value so only plain scalar params round trip exactly through that matching
function isBatchableValue(value) {
  const type = typeof value;
  if (type === 'string' || type === 'bigint') return true;
  return type === 'number' && Number.isFinite(value);
}

function looseBatchKey(value) {
  const text = String(value).trim();
  const numeric = text.match(/^([+-]?)(\d+(?:\.\d*)?|\.\d+)(?:[eE]([+-]?\d+))?$/);
  if (numeric) {
    const mantissa = numeric[2];
    const dotIndex = mantissa.indexOf('.');
    const intPart = dotIndex >= 0 ? mantissa.slice(0, dotIndex) : mantissa;
    const fracPart = dotIndex >= 0 ? mantissa.slice(dotIndex + 1) : '';
    let digits = (intPart + fracPart).replace(/^0+/, '');
    if (digits === '') return 'n:0';
    let exponent = (numeric[3] ? BigInt(numeric[3]) : 0n) - BigInt(fracPart.length);
    const trimmed = digits.replace(/0+$/, '');
    exponent += BigInt(digits.length - trimmed.length);
    digits = trimmed;
    const sign = numeric[1] === '-' ? '-' : '';
    return `n:${sign}${digits}e${exponent}`;
  }
  return `s:${text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()}`;
}

const SELECT_BASE_RE = /^\s*SELECT\s+(\*|["`]\w+["`](?:,\s*["`]\w+["`])*)\s+FROM\s+["`](\w+)["`]\s+WHERE\s+(.+?)(?:\s+LIMIT\s+(\d+))?\s*$/is;
const EQ_CLAUSE_RE = /^\s*["`](\w+)["`]\s*=\s*\?\s*$/is;
const IN_CLAUSE_RE = /^\s*["`](\w+)["`]\s+IN\s*\(\s*(\?\s*(?:,\s*\?\s*)*)\)\s*$/is;

// only narrow select shapes are batched and every rejection falls through to a direct query preserving exact driver semantics
function parseSelect(sql) {
  if (sql.indexOf('WHERE') === -1 && sql.indexOf('where') === -1) return null;
  const m = sql.match(SELECT_BASE_RE);
  if (!m) return null;

  const projection = m[1];
  const table = m[2];
  const whereBody = m[3].trim();
  const limit = m[4] ? parseInt(m[4], 10) : null;
  if (limit !== null) return null;

  if (/\bOR\b/i.test(whereBody)) return null;

  const clauseStrs = whereBody.split(/\s+AND\s+/i);
  if (clauseStrs.length === 0) return null;

  const parsedClauses = [];
  for (const raw of clauseStrs) {
    const eqMatch = raw.match(EQ_CLAUSE_RE);
    if (eqMatch) {
      parsedClauses.push({ type: 'eq', column: eqMatch[1], paramCount: 1, rawSql: raw.trim() });
      continue;
    }
    const inMatch = raw.match(IN_CLAUSE_RE);
    if (inMatch) {
      const pCount = (inMatch[2].match(/\?/g) || []).length;
      if (pCount === 0) return null;
      parsedClauses.push({ type: 'in', column: inMatch[1], paramCount: pCount, rawSql: raw.trim() });
      continue;
    }
    return null;
  }

  const batchColumn = parsedClauses[0].column;
  if (projection.trim() !== '*') {
    const projectedCols = projection.split(',').map(c => c.trim().replace(/^["`]|["`]$/g, ''));
    if (!projectedCols.includes(batchColumn)) return null;
  }

  if (parsedClauses.length === 1) {
    const single = parsedClauses[0];
    return {
      table,
      projection,
      column: single.column,
      op: single.type,
      paramCount: single.paramCount,
      dynamicOffset: 0,
      staticSql: ''
    };
  }

  if (parsedClauses[0].type !== 'eq') return null;

  const dynamicClause = parsedClauses[0];
  const dynamicOffset = 0;
  const staticClauses = [];
  let offset = dynamicClause.paramCount;

  for (let i = 1; i < parsedClauses.length; i++) {
    const c = parsedClauses[i];
    staticClauses.push({ ...c, offset });
    offset += c.paramCount;
  }

  const staticSql = staticClauses.map(c => c.rawSql).join(' AND ');

  return {
    table,
    projection,
    column: dynamicClause.column,
    op: dynamicClause.type,
    paramCount: dynamicClause.paramCount,
    dynamicOffset,
    staticSql,
    staticClauses
  };
}

function QueryBatcherNow() {
  return Date.now();
}

class BatchGroup {
  constructor(table, column, projection = '*', staticSql = '', staticParams = []) {
    this.table = table;
    this.column = column;
    this.projection = projection;
    this.staticSql = staticSql;
    this.staticParams = staticParams;
    this.uniqueValues = [];
    this.resolvers = new Map();
  }

  add(value) {
    let list = this.resolvers.get(value);
    if (!list) {
      list = [];
      this.resolvers.set(value, list);
      this.uniqueValues.push(value);
    }

    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    list.push([value, resolve, reject]);
    return promise;
  }

  flush(db, onBatch) {
    const values = this.uniqueValues;
    const resolvers = this.resolvers;
    this.uniqueValues = [];
    this.resolvers = new Map();

    const hasHook = typeof onBatch === 'function';
    const t0 = hasHook ? QueryBatcherNow() : 0;

    return this.#executeWith(db, values, resolvers).then(() => {
      if (hasHook) {
        onBatch({
          table: this.table,
          column: this.column,
          projection: this.projection,
          staticSql: this.staticSql,
          staticParams: this.staticParams,
          count: values.length,
          values,
          ms: QueryBatcherNow() - t0
        });
      }
    }).catch((err) => {
      for (const list of resolvers.values()) {
        for (const entry of list) entry[2](err);
      }
      if (hasHook) {
        onBatch({
          table: this.table,
          column: this.column,
          projection: this.projection,
          staticSql: this.staticSql,
          staticParams: this.staticParams,
          count: values.length,
          values,
          ms: QueryBatcherNow() - t0,
          error: err
        });
      }
    });
  }

  rejectAll(err) {
    for (const list of this.resolvers.values()) {
      for (const entry of list) entry[2](err);
    }
    this.uniqueValues = [];
    this.resolvers = new Map();
  }

  async #executeWith(db, values, resolvers) {
    const proj = this.projection || '*';
    const hasStatic = this.staticSql && this.staticSql.length > 0;
    const staticClause = hasStatic ? ` AND ${this.staticSql}` : '';
    const tableExpr = wrapTable(this.table, db.grammar);
    const colExpr = wrapColumn(this.column, db.grammar);

    if (values.length === 1) {
      const value = values[0];
      const sql = `SELECT ${proj} FROM ${tableExpr} WHERE ${colExpr} = ?${staticClause}`;
      const queryParams = hasStatic ? [value, ...this.staticParams] : [value];
      // skip flags stop the merged query from re entering the batcher or double counting in query tracking
      const rows = await db.query(sql, queryParams, withQueryFlags({ skipBatch: true, skipTrack: true }));
      const resList = rows || [];
      for (const list of resolvers.values()) {
        for (const entry of list) {
          entry[1](cloneRows(resList));
        }
      }
      return;
    }

    const placeholders = Array.from({ length: values.length }, () => '?').join(', ');
    const sql = `SELECT ${proj} FROM ${tableExpr} WHERE ${colExpr} IN (${placeholders})${staticClause}`;
    const queryParams = hasStatic ? [...values, ...this.staticParams] : values;
    const rows = await db.query(sql, queryParams, withQueryFlags({ skipBatch: true, skipTrack: true }));

    // rows are matched back by stringified column value because drivers disagree on int vs string for the same id
    const byKey = new Map();
    for (const row of rows || []) {
      const val = row[this.column];
      if (val === null || val === undefined) continue;
      const key = String(val);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(row);
    }

    const requestedKeys = new Set();
    const looseSeen = new Set();
    let needsFallback = false;
    for (const value of resolvers.keys()) {
      if (value === null || value === undefined) continue;
      requestedKeys.add(String(value));
      const looseKey = looseBatchKey(value);
      if (looseSeen.has(looseKey)) needsFallback = true;
      looseSeen.add(looseKey);
    }
    if (!needsFallback) {
      for (const key of byKey.keys()) {
        if (!requestedKeys.has(key)) {
          needsFallback = true;
          break;
        }
      }
    }

    if (needsFallback) {
      const fallbackEntries = [...resolvers.entries()].filter(([value]) => value !== null && value !== undefined);
      const fallbackResults = await Promise.all(fallbackEntries.map(async ([value]) => {
        const singleSql = `SELECT ${proj} FROM ${tableExpr} WHERE ${colExpr} = ?${staticClause}`;
        const singleParams = hasStatic ? [value, ...this.staticParams] : [value];
        const singleRows = await db.query(singleSql, singleParams, withQueryFlags({ skipBatch: true, skipTrack: true }));
        return singleRows || [];
      }));
      fallbackEntries.forEach(([, list], index) => {
        for (const entry of list) {
          entry[1](cloneRows(fallbackResults[index]));
        }
      });
      for (const [value, list] of resolvers) {
        if (value === null || value === undefined) {
          for (const entry of list) entry[1]([]);
        }
      }
      return;
    }

    for (const [value, list] of resolvers) {
      if (value === null || value === undefined) {
        for (const entry of list) entry[1]([]);
        continue;
      }
      const result = byKey.get(String(value)) || [];
      for (const entry of list) {
        entry[1](cloneRows(result));
      }
    }
  }
}

export default class QueryBatcher {
  #groups;
  #active;
  #pendingGroups;
  #flushScheduled;

  /** create an empty batcher, flushing merged selects on a microtask tick */
  constructor() {
    this.#groups = new Map();
    this.#active = true;
    this.#pendingGroups = new Set();
    this.#flushScheduled = false;
    this.onBatch = null;
  }

  /**
   * get (or lazily create) the batcher bound to the current request context
   * @returns {QueryBatcher|null} the request bound batcher, or null when no request context is active
   */
  static forRequest() {
    const req = RequestContext.get();
    if (!req) return null;
    const reqCold = ensureRequestCold(req);
    if (!reqCold) return null;
    if (!reqCold.queryBatcher) reqCold.queryBatcher = new QueryBatcher();
    return reqCold.queryBatcher;
  }

  /**
   * attempt to defer a select into the current request batch
   * @param {string} sql - parameterized select sql
   * @param {Array} params - bindings aligned with sql placeholders
   * @param {DB} db - database instance used to execute the merged query
   * @returns {Promise<Array<object>>|null}
   */
  tryDefer(sql, params, db) {
    if (!this.#active) return null;
    if (!/^\s*SELECT\b/i.test(sql)) return null;

    const parsed = parseSelect(sql);
    if (!parsed) return null;

    let staticParams = [];
    let staticHash = '';
    if (parsed.staticClauses && parsed.staticClauses.length > 0) {
      for (const sc of parsed.staticClauses) {
        const slice = params.slice(sc.offset, sc.offset + sc.paramCount);
        for (const sv of slice) {
          if (sv === null || sv === undefined) return null;
          staticParams.push(sv);
        }
      }
      staticHash = hashParams(staticParams);
    }

    if (parsed.op === 'eq') {
      const value = params.length > 0 ? params[parsed.dynamicOffset] : null;
      if (value === null || value === undefined) return null;
      if (!isBatchableValue(value)) return null;
      return this.#addGroup(parsed, [value], parsed.staticSql, staticParams, staticHash, db);
    }

    const offset = parsed.dynamicOffset;
    const values = params.slice(offset, offset + parsed.paramCount);
    for (let i = 0; i < values.length; i++) {
      if (values[i] === null || values[i] === undefined) return null;
      if (!isBatchableValue(values[i])) return null;
    }
    return this.#addGroup(parsed, values, parsed.staticSql, staticParams, staticHash, db);
  }

  #addGroup(parsed, values, staticSql, staticParams, staticHash, db) {
    const key = `${dbIdFor(db)}:${parsed.table}:${parsed.projection || '*'}:${parsed.column}:${staticSql || ''}:${staticHash || ''}`;
    let entry = this.#groups.get(key);
    if (!entry) {
      entry = {
        group: new BatchGroup(parsed.table, parsed.column, parsed.projection || '*', staticSql || '', staticParams || []),
        db
      };
      this.#groups.set(key, entry);
    }
    const { group } = entry;

    const uniqueValues = values.length > 1 ? [...new Set(values)] : values;
    let promise;
    if (uniqueValues.length === 1) {
      promise = group.add(uniqueValues[0]);
      this.#scheduleFlush(entry);
      if (group.uniqueValues.length >= MAX_BATCH_VALUES) {
        this.#flushGroupNow(entry);
      }
    } else {
      let resolveAll;
      let rejectAll;
      promise = new Promise((res, rej) => { resolveAll = res; rejectAll = rej; });
      const subPromises = [];
      for (const v of uniqueValues) {
        subPromises.push(group.add(v));
        this.#scheduleFlush(entry);
        if (group.uniqueValues.length >= MAX_BATCH_VALUES) {
          this.#flushGroupNow(entry);
        }
      }
      Promise.all(subPromises).then((grouped) => {
        const flat = grouped.reduce((acc, rows) => { for (const r of rows) acc.push(r); return acc; }, []);
        resolveAll(flat);
      }).catch(rejectAll);
    }
    return promise;
  }

  #scheduleFlush(entry) {
    if (!this.#flushScheduled) {
      this.#flushScheduled = true;
      // the microtask window is the whole trick
      // selects issued before the stack yields flush together per database table projection column and static clause group
      queueMicrotask(() => this.#drainPending());
    }
    this.#pendingGroups.add(entry);
  }

  #flushGroupNow(entry) {
    this.#pendingGroups.delete(entry);
    entry.group.flush(entry.db, this.onBatch);
  }

  #drainPending() {
    const entries = Array.from(this.#pendingGroups);
    this.#pendingGroups = new Set();
    this.#flushScheduled = false;
    for (const entry of entries) {
      entry.group.flush(entry.db, this.onBatch);
    }
  }

  /**
   * deactivate the batcher and reject any pending deferred call with a "batcher closed" error
   * called by the request pipeline after a request completes to prevent leaks across requests
   * @returns {void}
   */
  close() {
    this.#active = false;
    const err = new Error('query batcher closed');
    for (const entry of this.#groups.values()) {
      entry.group.rejectAll(err);
    }
    this.#groups.clear();
    this.#pendingGroups = new Set();
    this.#flushScheduled = false;
  }
}