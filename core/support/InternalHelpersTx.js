/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import makeQueryBuilder from '../database/QueryBuilder.js';
import { createGrammar } from '../database/index.js';
import { buildInsertQuery } from '../database/SqlHelpers.js';
import { primaryKeyColumn } from '../database/SqlInspect.js';
import { ensureDbVerifiedTables } from '../database/ModelState.js';
import { getActiveApp, setActiveApp } from './RuntimeRegistry.js';
import { setAppDb, registerAppState, getAppState } from './AppState.js';

let _defaultGrammar = null;

function getDefaultGrammar() {
  return (_defaultGrammar ??= createGrammar('mysql'));
}

/**
 * wrap a raw pool connection in the minimal db shape so query builder
 * operations bind to a single transaction's connection
 * @param {object} baseDb - the app db instance providing cfg and queryCache
 * @param {*} conn - dedicated pooled connection or client in a transaction
 * @returns {object} db like wrapper with query, queryCache, cfg, table, driverName, driver, grammar
 */
export function makeTxDb(baseDb, conn) {
  let txQb;
  const txDb = {
    cfg: baseDb?.cfg || {},
    /**
     * active database driver name
     * @returns {string} driver name
     */
    get driverName() {
      return baseDb?.driverName;
    },
    /**
     * active database driver instance
     * @returns {object} driver instance
     */
    get driver() {
      return baseDb?.driver;
    },
    /**
     * active database query grammar
     * @returns {object} grammar instance
     */
    get grammar() {
      return baseDb?.grammar || getDefaultGrammar();
    },
    /**
     * active query cache instance
     * @returns {object|null} query cache
     */
    get queryCache() {
      return baseDb?.queryCache || null;
    },
    /**
     * active connection for the transaction
     * @returns {*} connection
     */
    get currentConnection() {
      return conn;
    },
    /**
     * check if table exists in database within transaction
     * @param {string} table - table name
     * @returns {Promise<boolean>}
     */
    async hasTable(table) {
      if (baseDb?.driver && typeof baseDb.driver.hasTable === 'function') {
        return baseDb.driver.hasTable(table, conn);
      }
      if (typeof baseDb?.hasTable === 'function') {
        return baseDb.hasTable(table);
      }
      return false;
    },
    /**
     * get all column names for a table within transaction
     * @param {string} table - table name
     * @returns {Promise<Set<string>>}
     */
    async getTableColumns(table) {
      if (baseDb?.driver && typeof baseDb.driver.getTableColumns === 'function') {
        return baseDb.driver.getTableColumns(table, conn);
      }
      if (typeof baseDb?.getTableColumns === 'function') {
        return baseDb.getTableColumns(table);
      }
      return new Set();
    },
    /**
     * get indexes for a table within transaction
     * @param {string} table - table name
     * @returns {Promise<Array<{ name: string, columns: string[], unique: boolean, primary: boolean }>>}
     */
    async getTableIndexes(table) {
      if (baseDb?.driver && typeof baseDb.driver.getTableIndexes === 'function') {
        return baseDb.driver.getTableIndexes(table, conn);
      }
      if (typeof baseDb?.getTableIndexes === 'function') {
        return baseDb.getTableIndexes(table);
      }
      return [];
    },
    /**
     * ensure table exists in database
     * @param {string} table - table name
     * @returns {Promise<void>}
     */
    async ensureTableExists(table) {
      if (typeof baseDb?.ensureTableExists === 'function') {
        return baseDb.ensureTableExists(table);
      }
      if (baseDb) {
        ensureDbVerifiedTables(baseDb).add(table);
      }
    },
    /**
     * ensure database exists on server
     * @returns {Promise<void>}
     */
    async ensureDatabaseExists() {
      if (typeof baseDb?.ensureDatabaseExists === 'function') {
        return baseDb.ensureDatabaseExists();
      }
    },
    /**
     * check if database exists
     * @returns {Promise<boolean>}
     */
    async databaseExists() {
      if (typeof baseDb?.databaseExists === 'function') {
        return baseDb.databaseExists();
      }
      return true;
    },
    /**
     * get primary key columns for a table
     * @param {string} table - table name
     * @returns {Promise<string|string[]>}
     */
    async getPrimaryKeys(table) {
      if (baseDb?.driver && typeof baseDb.driver.getPrimaryKeys === 'function') {
        return baseDb.driver.getPrimaryKeys(table, conn);
      }
      if (typeof baseDb?.getPrimaryKeys === 'function') {
        return baseDb.getPrimaryKeys(table, conn);
      }
      return 'id';
    },
    /**
     * execute query within transaction
     * @param {string} sql - sql statement
     * @param {Array} [params=[]] - bound parameters
     * @param {object} [options={}] - execution options
     * @returns {Promise<Array<object>|object>}
     */
    async query(sql, params = [], options = {}) {
      if (baseDb?.driver && typeof baseDb.query === 'function') {
        return baseDb.query(sql, params, { txConn: conn, ...options });
      }
      if (conn && typeof conn.query === 'function') {
        const res = await conn.query(sql, params);
        if (Array.isArray(res) && res.length === 2 && (Array.isArray(res[1]) || res[1] === undefined)) {
          return res[0];
        }
        return res ?? [];
      }
      if (typeof baseDb?.query === 'function') {
        return baseDb.query(sql, params, { txConn: conn, ...options });
      }
      return [];
    },
    /**
     * insert record into table within transaction
     * @param {string} table - table name
     * @param {object} data - column values
     * @param {object} [options={}] - execution options
     * @returns {Promise<object>}
     */
    async insert(table, data, options = {}) {
      if (typeof baseDb?.insert === 'function') {
        return baseDb.insert(table, data, { txConn: conn, ...options });
      }
      const grammar = this.grammar || baseDb?.grammar;
      if (grammar && typeof grammar.compileInsert === 'function') {
        const pk = typeof this.getPrimaryKeys === 'function' ? await this.getPrimaryKeys(table) : null;
        const pkCol = primaryKeyColumn(pk);
        const { sql, params } = buildInsertQuery(grammar, table, data, pkCol);
        return this.query(sql, params, { txConn: conn, table, ...options });
      }
      return { affectedRows: 0, insertId: 0 };
    },
    /**
     * create query builder scoped to transaction
     * @param {string} name - table name
     * @returns {object} table query builder
     */
    table(name) {
      if (!txQb) txQb = makeQueryBuilder(txDb);
      return txQb.table(name);
    }
  };
  return txDb;
}

export async function withGlobalTxContext(txDb, txContext, fn, schema = null) {
  const existingApp = getActiveApp();
  const prevAppDb = existingApp?.db;
  let syntheticApp = null;
  if (!existingApp) {
    const syntheticState = { closed: true, db: txDb };
    syntheticApp = {};
    Object.defineProperty(syntheticApp, 'db', {
      enumerable: true,
      get: () => syntheticState.db,
      set: (value) => { syntheticState.db = value; }
    });
    registerAppState(syntheticApp, syntheticState);
    setActiveApp(syntheticApp);
  } else {
    if (!getAppState(existingApp)) {
      // plain app-like objects used by runners and tests: bind db to a
      // registered state record so reads during the transaction see txDb
      const boundState = { closed: true, db: prevAppDb };
      Object.defineProperty(existingApp, 'db', {
        enumerable: true,
        configurable: true,
        get: () => boundState.db,
        set: (value) => { boundState.db = value; }
      });
      registerAppState(existingApp, boundState);
    }
    setAppDb(existingApp, txDb);
  }

  if (schema) globalThis.Schema = schema;
  globalThis.table = txContext.table;
  globalThis.db = txDb;
  globalThis.query = txContext.query;
  if (txContext.call) globalThis.call = txContext.call;

  try {
    return await fn();
  } finally {
    if (!existingApp) {
      setActiveApp(null);
    } else {
      setAppDb(existingApp, prevAppDb);
    }
    if (schema) delete globalThis.Schema;
    delete globalThis.table;
    delete globalThis.db;
    delete globalThis.query;
    if (txContext.call) delete globalThis.call;
  }
}
