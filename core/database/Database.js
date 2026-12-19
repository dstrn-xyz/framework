/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import makeQueryBuilder from './QueryBuilder.js';
import Config from '../support/Config.js';
import Hash from '../support/Hash.js';
import { sanitizeTable, validateIdentifier, hashParams } from './SqlHelpers.js';
import { normalizeSqlShape, extractTables, isSelectQuery, stripSqlComments } from './SqlInspect.js';
import { getCallerCallSite, cloneRows } from '../support/InternalHelpers.js';
import RequestContext from '../http/RequestContext.js';
import QueryBatcher from './QueryBatcher.js';
import QueryAdvisor from './QueryAdvisor.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import LruMap from '../support/LruMap.js';
import { getDebugMeta } from '../support/RuntimeState.js';
import { getRequestCold, ensureRequestCold } from '../http/RequestState.js';
import { getActiveApp } from '../support/RuntimeRegistry.js';
import { copyQueryFlags, getQueryFlags, setActiveDbDriver } from './ModelState.js';
import { createDriver, createGrammar } from './index.js';

const QUERY_CACHE_MAX_SIZE = 200;
const QUERY_CACHE_MAX_ROWS = 1000;
const DEFAULT_QUERY_OPTS = Object.freeze({});

const PUBLIC_QUERY_OPTIONS = new Set(['cache', 'ttl']);
const RESERVED_QUERY_OPTIONS = new Set(['txConn', 'callerStack', 'table']);

function rejectUnknownQueryOptions(options) {
  for (const key in options) {
    if (PUBLIC_QUERY_OPTIONS.has(key) || RESERVED_QUERY_OPTIONS.has(key)) continue;
    throw new DiagnosticError(`unknown query option "${key}"`, {
      for: 'query.options',
      received: key,
      expected: 'cache, ttl',
      tip: 'query options are limited to cache and ttl; internal flags are applied with withQueryFlags()'
    });
  }
}
const QUERY_CACHE_SWEEP_MS = 60000;
const QUERY_CACHE_DEFAULT_TTL = 500;

export default class DB {
  #driverName;
  #driver;
  #queryCacheMaxSize;
  #queryCacheMaxRows;
  #queryCache;
  #tableGenerations = new Map();
  #txStorage;
  #cacheSweepTimer;
  #closed = false;

  /**
   * initialize database management instance
   * @param {object} [customCfg=null] - custom connection options
   */
  constructor(customCfg = null) {
    this.#driverName = (customCfg && customCfg.driver) || Config.get('database.driver', 'mysql');
    this.cfg = customCfg || {
      driver: this.#driverName,
      host: Config.get('database.host', 'localhost'),
      port: Config.get('database.port') ? Number(Config.get('database.port')) : (this.#driverName === 'pgsql' ? 5432 : 3306),
      user: Config.get('database.user', this.#driverName === 'pgsql' ? 'postgres' : 'root'),
      pass: Config.get('database.pass', ''),
      name: Config.get('database.name', this.#driverName === 'sqlite' ? ':memory:' : undefined),
      waitForConnections: true,
      connectionLimit: Config.get('database.connectionLimit') || (Config.get('app.env') === 'production' ? 20 : 10),
      queueLimit: 0,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
      charset: 'utf8mb4',
      timezone: '+00:00',
      decimalNumbers: true,
      maxIdle: Config.get('database.maxIdle') || 5,
      idleTimeout: Config.get('database.idleTimeout') || 60000
    };
    this.grammar = createGrammar(this.#driverName);
    this.#driver = null;
    this.queryBuilder = makeQueryBuilder(this);
    this.#queryCacheMaxSize = Config.get('database.queryCache.maxEntries', QUERY_CACHE_MAX_SIZE);
    this.#queryCacheMaxRows = Config.get('database.queryCache.maxRows', QUERY_CACHE_MAX_ROWS);
    this.#queryCache = new LruMap(this.#queryCacheMaxSize);
    this.#txStorage = new AsyncLocalStorage();
    this.#startCacheSweep();
  }

  #startCacheSweep() {
    if (this.#cacheSweepTimer) return;
    this.#cacheSweepTimer = setInterval(() => this.#sweepGlobalCache(), QUERY_CACHE_SWEEP_MS);
    // the sweep timer is unrefed so cache expiry alone never keeps the process alive
    if (this.#cacheSweepTimer.unref) this.#cacheSweepTimer.unref();
  }

  /**
   * get the active database driver name
   * @returns {string} driver name
   */
  get driverName() {
    return this.#driverName;
  }

  /**
   * set the active database driver name and synchronize grammar
   * @param {string} name - driver name
   */
  set driverName(name) {
    if (this.#closed && this.#driverName === name) {
      this.#closed = false;
      this.#startCacheSweep();
      return;
    }
    if (this.#driverName !== name) {
      this.clearCaches();
      if (this.#driver && typeof this.#driver.disconnect === 'function') {
        // the setter cannot await so a failed disconnect is logged instead of silently dropped
        this.#driver.disconnect().catch((err) => {
          console.warn(`database driver disconnect failed during driver swap: ${err?.message || err}`);
        });
      }
      this.#closed = false;
      this.#startCacheSweep();
      this.#driverName = name;
      if (this.cfg) this.cfg.driver = name;
      this.grammar = createGrammar(name);
      this.#driver = null;
      setActiveDbDriver(this, null);
      this.queryBuilder = makeQueryBuilder(this);
    }
  }

  /**
   * get the active database driver instance
   * @returns {object} driver instance
   */
  get driver() {
    if (this.#closed) {
      throw new DiagnosticError('database connection is closed', {
        for: 'database',
        received: 'closed instance',
        expected: 'an open database connection',
        tip: 'create a new Database instance or assign driverName to reopen this instance'
      });
    }
    if (!this.#driver) {
      this.#driver = createDriver(this.#driverName, this.cfg, this.grammar);
      setActiveDbDriver(this, this.#driver);
    }
    return this.#driver;
  }

  /**
   * lazy getter for database pool or engine instance
   * @returns {*} connection pool
   */
  get pool() {
    return this.driver.pool || this.driver.db || this.driver;
  }

  #sweepGlobalCache() {
    if (this.#queryCache.size === 0) return;
    const now = Date.now();
    for (const [key, entry] of this.#queryCache.entries()) {
      const maxAge = entry.ttl || QUERY_CACHE_DEFAULT_TTL;
      if (now - entry.ts > maxAge) this.#queryCache.delete(key);
    }
  }

  /**
   * get the per request query cache
   * @returns {Map<string, { rows: Array<object>, ts: number, tables: string[] }>}
   */
  get queryCache() {
    // inside a request the cache lives on the request cold state and dies with it, outside a request every caller shares the global ttl swept cache
    const req = RequestContext.get();
    if (req) {
      const reqCold = ensureRequestCold(req);
      if (reqCold) {
        if (!reqCold.dbQueryCache) reqCold.dbQueryCache = new LruMap(this.#queryCacheMaxSize);
        return reqCold.dbQueryCache;
      }
    }
    return this.#queryCache;
  }

  /**
   * check if current async context is inside an active transaction
   * @returns {boolean}
   */
  inTransaction() {
    return Boolean(this.#txStorage.getStore()?.conn);
  }

  /**
   * get nesting depth of the current transaction
   * @returns {number}
   */
  get transactionDepth() {
    return this.#txStorage.getStore()?.depth || 0;
  }

  /**
   * get active transaction connection or null
   * @returns {*} active transaction connection
   */
  get currentConnection() {
    return this.#txStorage.getStore()?.conn || null;
  }

  /**
   * get primary key column names for a table
   * @param {string} table - table name
   * @param {*} [txConn=null] - transaction connection
   * @returns {Promise<string|string[]>}
   */
  async getPrimaryKeys(table, txConn = null) {
    const sanitized = sanitizeTable(table);
    return this.driver.getPrimaryKeys(sanitized, txConn || this.currentConnection);
  }

  /**
   * get all user table names in database
   * @param {*} [txConn=null] - transaction connection
   * @returns {Promise<string[]>} table names
   */
  async getTableNames(txConn = null) {
    return this.driver.getTableNames(txConn || this.currentConnection);
  }

  #trackQuery(sql, params, durationNs, extra = {}) {
    const req = RequestContext.get();
    const reqCold = req ? getRequestCold(req) : null;
    if (reqCold?.trackingQueries) {
      // bind params are deliberately omitted here because tracking exports can reach file sinks while the debug panel path below stays local only
      reqCold.trackingQueries.push({
        sql,
        ms: Math.round((Number(durationNs) / 1e6) * 100) / 100
      });
    }
    const debugState = reqCold?.debug;
    if (!debugState) return;

    const caller = extra.caller !== undefined ? extra.caller : getCallerCallSite();
    const { txConn, ...trackedExtra } = extra;
    const queryObj = {
      sql,
      params: params && params.length > 0 ? params : undefined,
      ms: Number(durationNs) / 1e6,
      caller: caller || undefined,
      ...trackedExtra
    };
    if (txConn) queryObj.tx = true;

    debugState.queries.push(queryObj);

    const debugMeta = getDebugMeta(debugState);
    if (!debugMeta.n1Map) debugMeta.n1Map = new Map();
    const normalized = normalizeSqlShape(sql);
    const callerFile = caller ? caller.split(':')[0] : '';
    const key = `${normalized}|${callerFile}`;
    let n1Entry = debugMeta.n1Map.get(key);
    if (!n1Entry) {
      n1Entry = { count: 0, queries: [], table: extractTables(sql)[0] || '', caller };
      debugMeta.n1Map.set(key, n1Entry);
    }
    n1Entry.count++;
    n1Entry.queries.push(queryObj);

    if (n1Entry.count >= 3) {
      for (const q of n1Entry.queries) {
        q.nPlusOne = {
          count: n1Entry.count,
          table: n1Entry.table,
          caller: n1Entry.caller,
          shape: normalized
        };
      }
    }

    const activeApp = getActiveApp();
    const inTx = Boolean(extra.txConn || this.#txStorage.getStore()?.conn);
    if (QueryAdvisor.isEnabled(activeApp) && extra.cached !== true && !inTx) {
      QueryAdvisor.analyze(this, sql, params);
    }
  }

  #trackBatch(info, req) {
    const debugState = req ? getRequestCold(req)?.debug : null;
    if (!debugState) return;
    const proj = info.projection || '*';
    const staticClause = info.staticSql ? ` AND ${info.staticSql}` : '';
    const sql = info.count > 1
      ? `SELECT ${proj} FROM ${this.grammar.wrapTable(info.table)} WHERE ${this.grammar.wrapColumn(info.column)} IN (?${', ?'.repeat(info.count - 1)})${staticClause}`
      : `SELECT ${proj} FROM ${this.grammar.wrapTable(info.table)} WHERE ${this.grammar.wrapColumn(info.column)} = ?${staticClause}`;
    const allParams = info.staticParams?.length ? [...(info.values || []), ...info.staticParams] : (info.values || []);
    debugState.queries.push({
      sql,
      params: allParams,
      ms: info.ms,
      batched: true,
      batchCount: info.count
    });
  }

  /**
   * create database if it does not already exist
   * @returns {Promise<void>}
   */
  async ensureDatabaseExists() {
    const isSqlite = this.driverName === 'sqlite';
    const database = this.cfg.name;
    if (!database && !isSqlite) {
      throw new DiagnosticError('database name not specified in config', {
        for: 'database.name',
        expected: 'a non empty string in database.name',
        tip: 'set DB_NAME in .env'
      });
    }
    if (database && !isSqlite) {
      validateIdentifier(database, 'database.name');
    }
    return this.driver.ensureDatabaseExists();
  }

  /**
   * check if configured database exists
   * @returns {Promise<boolean>}
   */
  async databaseExists() {
    return this.driver.databaseExists();
  }

  /**
   * drop all tables and views in database
   * @returns {Promise<void>}
   */
  async dropAllTables() {
    return this.driver.dropAllTables(this.currentConnection);
  }

  /**
   * verify table exists in database
   * @param {string} table - table name
   * @returns {Promise<void>}
   */
  async ensureTableExists(table) {
    const sanitized = sanitizeTable(table);
    return this.driver.ensureTableExists(sanitized, this.currentConnection);
  }

  /**
   * check if table exists in database
   * @param {string} table - table name
   * @returns {Promise<boolean>}
   */
  async hasTable(table) {
    const sanitized = sanitizeTable(table);
    return this.driver.hasTable(sanitized, this.currentConnection);
  }

  /**
   * get column names for a table
   * @param {string} table - table name
   * @returns {Promise<Set<string>>}
   */
  async getTableColumns(table) {
    const sanitized = sanitizeTable(table);
    return this.driver.getTableColumns(sanitized, this.currentConnection);
  }

  /**
   * get indexes for a table
   * @param {string} table - table name
   * @returns {Promise<Array<{ name: string, columns: string[], unique: boolean, primary: boolean }>>}
   */
  async getTableIndexes(table) {
    const sanitized = sanitizeTable(table);
    return this.driver.getTableIndexes(sanitized, this.currentConnection);
  }

  /**
   * get a query builder instance for a table
   * @param {string} name - table name
   * @returns {TableQuery} query builder bound to this db and the given table
   */
  table(name) {
    return this.queryBuilder.table(name);
  }

  #generationFor(table) {
    return this.#tableGenerations.get(String(table).toLowerCase()) || 0;
  }

  #captureTableGenerations(tables) {
    const captured = new Map();
    captured.set('*', this.#generationFor('*'));
    for (const table of tables || []) {
      const key = String(table).toLowerCase();
      if (!captured.has(key)) captured.set(key, this.#generationFor(key));
    }
    return captured;
  }

  #generationsUnchanged(captured) {
    for (const [table, generation] of captured) {
      if (this.#generationFor(table) !== generation) return false;
    }
    return true;
  }

  #bumpTableGenerations(tables) {
    const keys = new Set([...(tables || []), '*'].map(table => String(table).toLowerCase()));
    for (const key of keys) {
      this.#tableGenerations.set(key, this.#generationFor(key) + 1);
    }
  }

  #invalidateCachesForTables(affectedTables, req) {
    const reqCache = req ? getRequestCold(req)?.dbQueryCache : null;
    if (reqCache && reqCache.size > 0) {
      if (affectedTables.includes('*')) {
        reqCache.clear();
      } else {
        for (const [cacheKey, cached] of reqCache.entries()) {
          if (cached.tables.includes('*') || cached.tables.some(table => affectedTables.includes(table))) {
            reqCache.delete(cacheKey);
          }
        }
      }
    }
    if (this.#queryCache.size > 0) {
      if (affectedTables.includes('*')) {
        this.#queryCache.clear();
      } else {
        for (const [cacheKey, cached] of this.#queryCache.entries()) {
          if (cached.tables.includes('*') || cached.tables.some(table => affectedTables.includes(table))) {
            this.#queryCache.delete(cacheKey);
          }
        }
      }
    }
  }

  /**
   * execute a raw parameterized sql query
   * @param {string} sql - sql string with placeholders
   * @param {Array} [params=[]] - parameter values
   * @param {object} [options={}] - query options
   * @returns {Promise<Array<object>|object>}
   */
  async query(sql, params = [], options = DEFAULT_QUERY_OPTS) {
    if (params && params.length > 0) {
      for (let i = 0; i < params.length; i++) {
        if (params[i] === undefined) {
          throw new DiagnosticError('bind parameters must not contain undefined', {
            for: 'query.params',
            received: 'undefined',
            expected: 'a valid value or null',
            tip: 'ensure all parameter variables are defined before executing the query'
          });
        }
      }
    }
    const { cache = false, ttl = 500 } = options;
    if (options !== DEFAULT_QUERY_OPTS) rejectUnknownQueryOptions(options);
    const flags = getQueryFlags(options);
    const skipTrack = Boolean(flags?.skipTrack);
    const skipMemo = Boolean(flags?.skipMemo);
    const skipBatch = Boolean(flags?.skipBatch);
    const req = RequestContext.get();
    const reqCold = req ? getRequestCold(req) : null;
    const shouldTrack = (Boolean(reqCold?.debug) || Boolean(reqCold?.trackingQueries)) && !skipTrack;
    const shouldTrackCaller = Boolean(reqCold?.debug) && !skipTrack;
    const caller = shouldTrackCaller ? getCallerCallSite() : undefined;
    const txStore = this.#txStorage.getStore();
    const txConn = txStore?.conn || options.txConn;

    const isSelect = isSelectQuery(sql);
    const isLocking = isSelect && /\b(?:FOR\s+(?:UPDATE|SHARE|NO\s+KEY\s+UPDATE|KEY\s+SHARE)\b|LOCK\s+IN\s+SHARE\s+MODE\b)/i.test(sql);
    // a transaction active in another async context is invisible to this context's storage so the driver level flag gates memo storage instead
    const driverTxActive = !txConn && Boolean(this.#driver?.hasActiveTransaction);
    const memoCold = !txConn && !driverTxActive && isSelect && !isLocking && req && !skipMemo && options.cache !== false
      ? ensureRequestCold(req)
      : null;
    const allowRequestMemo = Boolean(memoCold);
    let queryCacheKey = null;
    const getCacheKey = () => (queryCacheKey ??= Hash.cyrb53(sql) + ':' + hashParams(params));

    if (allowRequestMemo) {
      if (!memoCold.dbQueryCache) memoCold.dbQueryCache = new LruMap(this.#queryCacheMaxSize);
      const cacheKey = getCacheKey();
      const cached = memoCold.dbQueryCache.get(cacheKey);

      if (cached) {
        if (shouldTrack) this.#trackQuery(sql, params, 0n, { cached: true, deduplicated: true, caller });
        return cloneRows(cached.rows);
      }
    }

    if (!txConn && isSelect && cache) {
      const cacheKey = getCacheKey();
      const cached = this.#queryCache.get(cacheKey);

      if (cached && (Date.now() - cached.ts < (cached.ttl || QUERY_CACHE_DEFAULT_TTL))) {
        if (shouldTrack) this.#trackQuery(sql, params, 0n, { cached: true, caller });
        return cloneRows(cached.rows);
      }
    }

    const batchingConfig = this.cfg.batching;
    const batchingEnabled = batchingConfig !== false && batchingConfig?.enabled !== false;
    if (!txConn && isSelect && !cache && !skipBatch && batchingEnabled) {
      const batcher = QueryBatcher.forRequest();
      if (batcher) {
        if (shouldTrack && batcher.onBatch === null) {
          batcher.onBatch = (info) => this.#trackBatch(info, req);
        }
        const deferred = batcher.tryDefer(sql, params, this);
        if (deferred) {
          return deferred;
        }
      }
    }

    const callerStack = options.callerStack || (new Error()).stack;

    const affectedTables = !isSelect ? extractTables(sql) : [];
    const capturedGenerations = isSelect && (allowRequestMemo || cache)
      ? this.#captureTableGenerations(extractTables(sql))
      : null;

    const t0 = shouldTrack ? process.hrtime.bigint() : 0n;
    let rows;
    try {
      rows = await this.driver.query(sql, params, { txConn, ...options });
    } catch (err) {
      throw this.driver.wrapError(err, sql, params, { callerStack, ...options });
    }
    if (shouldTrack) this.#trackQuery(sql, params, process.hrtime.bigint() - t0, { caller, txConn });
    // raw ddl executed through query bypasses Schema so statement and metadata caches are dropped here on success only
    const isDdl = /^\s*(?:CREATE|DROP|ALTER|RENAME|TRUNCATE)\b/i.test(sql)
      || (/^\s*(?:\/\*|--)/.test(sql) && /^\s*(?:CREATE|DROP|ALTER|RENAME|TRUNCATE)\b/i.test(stripSqlComments(sql)));
    if (isDdl) {
      this.#driver?.clearStatements?.();
      this.#driver?.clearCaches?.();
    }
    const result = rows || [];

    if (!isSelect) {
      if (affectedTables.length > 0) {
        this.#bumpTableGenerations(affectedTables);
        this.#invalidateCachesForTables(affectedTables, req);
      }
      return result;
    }

    const txActiveAtStore = Boolean(this.#driver?.hasActiveTransaction);
    if (allowRequestMemo || (!txConn && !txActiveAtStore && isSelect && cache)) {
      const isUnderRowLimit = !Array.isArray(result) || result.length <= this.#queryCacheMaxRows;
      const generationsIntact = !capturedGenerations || this.#generationsUnchanged(capturedGenerations);
      if (isUnderRowLimit && !txActiveAtStore && generationsIntact) {
        const selectTables = extractTables(sql);
        const cacheKey = getCacheKey();
        const cachedRows = cloneRows(result);
        if (allowRequestMemo) {
          memoCold.dbQueryCache.set(cacheKey, { rows: cachedRows, ts: Date.now(), tables: selectTables });
        }
        if (!txConn && isSelect && cache) {
          this.#queryCache.set(cacheKey, { rows: cachedRows, ts: Date.now(), tables: selectTables, ttl });
        }
      }
    }

    return result;
  }

  /**
   * insert row into a table
   * @param {string} table - table name
   * @param {object} data - column values
   * @param {object} [options={}] - execution options
   * @returns {Promise<object>}
   */
  async insert(table, data, options = {}) {
    const txStore = this.#txStorage.getStore();
    const txConn = options.txConn || txStore?.conn;
    const compiled = await this.driver.compileInsertData(table, data, txConn);
    const queryOpts = copyQueryFlags(options, { txConn, table: compiled.table, ...options });
    return this.query(compiled.sql, compiled.params, queryOpts);
  }

  /**
   * clear all internal query, metadata and statement caches
   */
  clearCaches() {
    this.#queryCache.clear();
    this.#driver?.clearCaches?.();
    this.#driver?.clearStatements?.();
  }

  /**
   * close the connection pool and clear cache
   * @returns {Promise<void>}
   */
  async close() {
    this.#closed = true;
    clearInterval(this.#cacheSweepTimer);
    this.#cacheSweepTimer = null;
    this.clearCaches();
    if (this.#driver) {
      await this.#driver.disconnect();
    }
  }

  /**
   * run inside a database transaction
   * @param {Function} fn - transaction callback
   * @returns {Promise<*>}
   */
  async transaction(fn) {
    return this.driver.transaction(fn, this.#txStorage);
  }
}