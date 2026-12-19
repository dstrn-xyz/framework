/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { sanitizeTable, buildInsertQuery, resolveInsertId } from './SqlHelpers.js';
import { extractTable, primaryKeyColumn, hasReturningClause } from './SqlInspect.js';
import { getDriverState } from './ModelState.js';

export default class Driver {
  #state;

  /**
   * create a driver instance
   * @param {object} config - database connection configuration
   * @param {object} grammar - query grammar instance
   */
  constructor(config, grammar, hooks = {}) {
    this.config = config;
    this.grammar = grammar;
    this.#state = getDriverState(this);
    if (hooks.fetchPrimaryKeys) this.#state.fetchPrimaryKeys = hooks.fetchPrimaryKeys;
    if (hooks.fetchTableColumns) this.#state.fetchTableColumns = hooks.fetchTableColumns;
    if (hooks.fetchTableNames) this.#state.fetchTableNames = hooks.fetchTableNames;
  }

  /**
   * clear cached table metadata and primary keys
   */
  clearCaches() {
    this.#state.verifiedTables.clear();
    this.#state.loadTablesPromise = null;
    this.#state.pkCache.clear();
    this.#state.pkPromises.clear();
    this.#state.columnCache.clear();
    this.#state.columnPromises.clear();
    this.#state.probeCache?.clear();
    this.#state.probePromises?.clear();
  }

  /**
   * whether driver requires returning clause for insert ids
   * @returns {boolean}
   */
  get needsInsertReturning() {
    return false;
  }

  /**
   * human readable connection descriptor for error diagnostics
   * @returns {string} connection descriptor
   */
  get connectionDescriptor() {
    return 'database';
  }

  /**
   * disconnect from database
   * @returns {Promise<void>}
   */
  async disconnect() {
    this.clearCaches();
    const pool = this.#state.pool;
    if (pool && typeof pool.end === 'function') {
      await pool.end();
      this.#state.pool = null;
    }
  }

  /**
   * run a probe through a cache and in flight promise map so concurrent callers share one probe
   * @param {Map} cache - settled probe results
   * @param {Map} promises - in flight probe promises
   * @param {string} key - probe key
   * @param {Function} load - probe loader
   * @param {Function} [shouldCache] - whether the loaded value may be cached
   * @returns {Promise<*>}
   */
  async memoizedProbe(cache, promises, key, load, shouldCache = () => true) {
    if (cache.has(key)) return cache.get(key);
    if (promises.has(key)) return promises.get(key);
    let promise;
    const isCurrent = () => promises.get(key) === promise;
    promise = (async () => {
      const value = await load(isCurrent);
      // a probe settled after caches were cleared must not repopulate them with pre clear results
      if (shouldCache(value) && promises.get(key) === promise) cache.set(key, value);
      return value;
    })();
    promises.set(key, promise);
    const cleanup = () => {
      if (promises.get(key) === promise) promises.delete(key);
    };
    promise.then(cleanup, cleanup);
    return promise;
  }

  /**
   * whether a statement result carries returning rows
   * @param {string} sql - executed sql
   * @param {*} rows - driver result rows
   * @returns {boolean}
   */
  hasReturningResult(sql, rows) {
    return hasReturningClause(sql) || (Array.isArray(rows) && rows.length > 0);
  }

  /**
   * attach affected row counts and the resolved insert id to returning rows
   * @param {Array<object>} rows - returned rows
   * @param {string} sql - executed sql
   * @param {object} [options={}] - finalize options
   * @returns {Promise<Array<object>>}
   */
  async finalizeReturningRows(rows, sql, { affectedRows, changedRows, txConn = null, table = null } = {}) {
    const isInsert = /^\s*INSERT\b/i.test(typeof sql === 'string' ? sql : '');
    const resolvedAffected = affectedRows ?? rows.length;
    rows.affectedRows = resolvedAffected;
    rows.changedRows = changedRows ?? resolvedAffected;
    if (rows.length > 0 && isInsert) {
      const targetTable = table || extractTable(sql);
      let pkCol = null;
      if (targetTable) {
        const pk = await this.getPrimaryKeys(targetTable, txConn);
        pkCol = primaryKeyColumn(pk);
      }
      rows.insertId = resolveInsertId(rows[0], pkCol);
    } else {
      rows.insertId = 0;
    }
    return rows;
  }

  /**
   * run a root transaction through dialect hooks, routing nested calls to savepoints
   * @param {Function} fn - transaction callback
   * @param {object} txStorage - async local storage instance
   * @param {object} hooks - dialect transaction lifecycle hooks
   * @returns {Promise<*>}
   */
  async runRootTransaction(fn, txStorage, hooks) {
    const parentStore = txStorage.getStore();
    const nestedConn = hooks.nestedConn ? hooks.nestedConn(parentStore) : parentStore?.conn;
    if (parentStore?.conn && nestedConn) {
      return this.runInSavepoint(txStorage, parentStore, nestedConn, (sql) => hooks.exec(nestedConn, sql), fn, { releaseAfterRollback: hooks.releaseAfterRollback === true });
    }

    let conn;
    try {
      conn = await hooks.acquire();
    } catch (err) {
      throw this.wrapError(err);
    }

    let begun = false;
    let txErr;
    let rollbackFailed = false;
    let rollbackError;
    try {
      await hooks.begin(conn);
      begun = true;
      const rootStore = hooks.createStore ? hooks.createStore(conn) : { conn, depth: 1, savepointCount: 0 };
      const result = await txStorage.run(rootStore, () => fn(conn));
      await hooks.commit(conn);
      return result;
    } catch (err) {
      txErr = err;
      if (begun || hooks.rollbackOnBeginFailure === true) {
        try {
          await hooks.rollback(conn);
        } catch (rbErr) {
          rollbackFailed = true;
          rollbackError = rbErr;
          this.attachRollbackError(err, rbErr);
        }
      }
      throw err;
    } finally {
      if (typeof hooks.release === 'function') {
        await hooks.release(conn, { rollbackFailed, rollbackError, error: txErr });
      }
    }
  }

  /**
   * whether a root transaction is currently active on this driver
   * @returns {boolean}
   */
  get hasActiveTransaction() {
    return false;
  }

  /**
   * attach a rollback failure to the original error when the error can carry properties
   * @param {*} err - error thrown by the transaction callback
   * @param {*} rollbackErr - error thrown while rolling back
   * @returns {*} the original error
   */
  attachRollbackError(err, rollbackErr) {
    if (err && (typeof err === 'object' || typeof err === 'function')) {
      try { err.rollbackError = rollbackErr; } catch { }
    }
    return err;
  }

  /**
   * run a callback inside a nested savepoint on an existing transaction connection
   * @param {object} txStorage - async local storage instance
   * @param {object} parentStore - active transaction store
   * @param {*} conn - transaction connection handed to the callback
   * @param {Function} exec - statement runner bound to the connection
   * @param {Function} fn - transaction callback
   * @param {object} [options] - savepoint options
   * @returns {Promise<*>}
   */
  async runInSavepoint(txStorage, parentStore, conn, exec, fn, { releaseAfterRollback = false } = {}) {
    const prevLock = parentStore.savepointLock || Promise.resolve();
    let releaseLock;
    parentStore.savepointLock = new Promise(resolve => { releaseLock = resolve; });
    await prevLock.catch(() => { });
    try {
      const savepointId = (parentStore.savepointCount || 0) + 1;
      parentStore.savepointCount = savepointId;
      const savepointName = `sp_${savepointId}`;
      await exec(`SAVEPOINT ${savepointName}`);
      const childStore = {
        conn,
        depth: parentStore.depth + 1,
        savepointCount: savepointId
      };
      try {
        const result = await txStorage.run(childStore, () => fn(conn));
        await exec(`RELEASE SAVEPOINT ${savepointName}`);
        return result;
      } catch (err) {
        try {
          await exec(`ROLLBACK TO SAVEPOINT ${savepointName}`);
          if (releaseAfterRollback) await exec(`RELEASE SAVEPOINT ${savepointName}`);
        } catch (rollbackErr) {
          this.attachRollbackError(err, rollbackErr);
        }
        throw err;
      }
    } finally {
      releaseLock();
    }
  }

  /**
   * execute a parameterized query
   * @param {string} sql - query string with placeholders
   * @param {Array} [params=[]] - bound parameter values
   * @param {object} [options={}] - query execution options
   * @returns {Promise<Array<object>|object>}
   */
  async query(sql, params, options = {}) { }

  /**
   * compile sql and parameters for inserting data
   * @param {string} table - table name
   * @param {object} [data={}] - column values
   * @param {*} [txConn=null] - active transaction connection
   * @returns {Promise<{ sql: string, params: Array<*>, table: string }>}
   */
  async compileInsertData(table, data = {}, txConn = null) {
    const sanitizedTable = sanitizeTable(table);
    let pkCol = null;
    if (this.needsInsertReturning) {
      const pk = await this.getPrimaryKeys(sanitizedTable, txConn);
      pkCol = primaryKeyColumn(pk);
    }
    const { sql, params } = buildInsertQuery(this.grammar, sanitizedTable, data, pkCol);
    return { sql, params, table: sanitizedTable };
  }

  /**
   * execute callback inside database transaction
   * @param {Function} fn - transaction callback
   * @param {object} txStorage - async local storage for transaction context
   * @returns {Promise<*>}
   */
  async transaction(fn, txStorage) { }

  /**
   * retrieve primary key column names for a table
   * @param {string} table - table name
   * @param {*} [txConn=null] - active transaction connection
   * @returns {Promise<string|string[]>}
   */
  async getPrimaryKeys(table, txConn = null) {
    const cleanTable = sanitizeTable(table);
    // a null result means unknown here (missing table or failed probe) so it must never be cached as definitive
    return this.memoizedProbe(
      this.#state.pkCache,
      this.#state.pkPromises,
      cleanTable,
      () => (this.#state.fetchPrimaryKeys ? this.#state.fetchPrimaryKeys(cleanTable, txConn) : 'id'),
      (pk) => pk !== null && pk !== undefined
    );
  }

  /**
   * get all column names for a table
   * @param {string} table - table name
   * @param {*} [txConn=null] - active transaction connection
   * @returns {Promise<Set<string>>}
   */
  async getTableColumns(table, txConn = null) {
    const cleanTable = sanitizeTable(table);
    // an empty column set means unknown here (missing table or failed probe) so it must never be cached as definitive
    return this.memoizedProbe(
      this.#state.columnCache,
      this.#state.columnPromises,
      cleanTable,
      () => (this.#state.fetchTableColumns ? this.#state.fetchTableColumns(cleanTable, txConn) : new Set()),
      (columns) => Boolean(columns && columns.size > 0)
    );
  }

  /**
   * check if table has a specific column
   * @param {string} table - table name
   * @param {string} column - column name
   * @param {*} [txConn=null] - active transaction connection
   * @returns {Promise<boolean>}
   */
  async hasColumn(table, column, txConn = null) {
    const columns = await this.getTableColumns(table, txConn);
    return columns.has(column.toLowerCase());
  }

  /**
   * check if table exists in database
   * @param {string} table - table name
   * @param {*} [txConn=null] - active transaction connection
   * @returns {Promise<boolean>}
   */
  async hasTable(table, txConn = null) {
    return false;
  }

  /**
   * get indexes for a table
   * @param {string} table - table name
   * @param {*} [txConn=null] - active transaction connection
   * @returns {Promise<Array<{ name: string, columns: string[], unique: boolean, primary: boolean }>>}
   */
  async getTableIndexes(table, txConn = null) {
    return [];
  }

  /**
   * ensure database exists on server
   * @returns {Promise<void>}
   */
  async ensureDatabaseExists() { }

  /**
   * check if database exists
   * @returns {Promise<boolean>}
   */
  async databaseExists() { return true; }

  /**
   * get all user table names in database
   * @param {*} [txConn=null] - active transaction connection
   * @returns {Promise<string[]>} table names
   */
  async getTableNames(txConn = null) {
    return this.#state.fetchTableNames ? this.#state.fetchTableNames(txConn) : [];
  }

  /**
   * verify table exists in database
   * @param {string} table - table name
   * @param {*} [txConn=null] - active transaction connection
   * @returns {Promise<void>}
   */
  async ensureTableExists(table, txConn = null) {
    if (this.#state.verifiedTables.has(table)) return;

    if (!this.#state.loadTablesPromise) {
      this.#state.loadTablesPromise = (async () => {
        try {
          this.#state.lastTableLoadError = null;
          const names = await this.getTableNames(txConn);
          for (let i = 0; i < names.length; i++) {
            if (names[i]) this.#state.verifiedTables.add(names[i]);
          }
        } catch (err) {
          this.#state.lastTableLoadError = err;
        } finally {
          this.#state.loadTablesPromise = null;
        }
      })();
    }

    await this.#state.loadTablesPromise;
    if (this.#state.verifiedTables.has(table)) return;

    let singleError = null;
    let exists = false;
    try {
      exists = await this.hasTable(table, txConn);
    } catch (err) {
      singleError = err;
    }

    if (!exists) {
      if (singleError) throw singleError;
      if (this.#state.lastTableLoadError) throw this.#state.lastTableLoadError;
      const dbName = this.config?.name || 'database';
      throw new DiagnosticError(`table '${table}' does not exist in database '${dbName}'`, {
        for: 'table',
        received: table,
        expected: `a table that exists in database "${dbName}"`,
        tip: 'did you forget to run migrations? run "dstrn migrate:status"'
      });
    }
    this.#state.verifiedTables.add(table);
  }

  /**
   * drop all tables and views in database
   * @param {*} [txConn=null] - active transaction connection
   * @returns {Promise<void>}
   */
  async dropAllTables(txConn = null) { }

  /**
   * wrap raw database error into diagnostic error
   * @param {Error} err - database error
   * @param {string} [sql=''] - executed sql
   * @param {Array} [params=[]] - bound parameters
   * @param {object} [options={}] - context options
   * @returns {DiagnosticError|Error}
   */
  wrapError(err, sql = '', params = [], options = {}) {
    if (!err || err.isDiagnostic) return err;
    let table = options.table;
    if (!table && sql) {
      const extracted = extractTable(sql);
      if (extracted && extracted !== '*') {
        table = extracted;
      }
    }
    return DiagnosticError.fromDatabaseError(err, {
      sql,
      params,
      table,
      at: options.at,
      callerStack: options.callerStack || err.stack || (new Error()).stack,
      connection: this.connectionDescriptor
    });
  }
}