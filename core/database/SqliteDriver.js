/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import Driver from './Driver.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { sanitizeTable } from './SqlHelpers.js';
import { hasReturningClause, formatPrimaryKeyResult, extractTable, isSelectQuery, extractInsertColumns } from './SqlInspect.js';
import LruMap from '../support/LruMap.js';
import { projectBasePath } from '../support/BasePath.js';
import { getDriverState } from './ModelState.js';

const require = createRequire(import.meta.url);
let SqliteConstructor = null;

function getSqliteConstructor() {
  if (SqliteConstructor) return SqliteConstructor;

  try {
    const nodeSqlite = require('node:sqlite');
    if (nodeSqlite && typeof nodeSqlite.DatabaseSync === 'function') {
      SqliteConstructor = nodeSqlite.DatabaseSync;
      return SqliteConstructor;
    }
  } catch { }

  throw new DiagnosticError('sqlite driver requires node:sqlite (node >= 22.5.0)', {
    for: 'database.driver',
    expected: 'built in node:sqlite module available in node 22.5.0 or higher',
    tip: 'on node versions where node:sqlite is flag gated run with NODE_OPTIONS=--experimental-sqlite (dstrn serve, simulate and test add it to their child processes automatically) or upgrade node'
  });
}

export default class SqliteDriver extends Driver {
  #state;
  #db = null;
  #statements;
  #txLock;
  #rootTxActive = 0;
  #rowProducingCache = new WeakMap();

  /**
   * create sqlite driver instance
   * @param {object} config - sqlite configuration
   * @param {object} grammar - query grammar
   */
  constructor(config, grammar) {
    super(config, grammar, {
      fetchPrimaryKeys: (table, txConn) => this.#fetchPrimaryKeys(table, txConn),
      fetchTableColumns: (table, txConn) => this.#fetchTableColumns(table, txConn),
      fetchTableNames: (txConn) => this.#fetchTableNames(txConn)
    });
    this.#state = getDriverState(this);
    this.#statements = new LruMap(200);
    this.#txLock = Promise.resolve();
  }

  /**
   * clear cached prepared statements
   */
  clearStatements() {
    this.#statements.clear();
  }

  #getStatement(sql) {
    let stmt = this.#statements.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this.#statements.set(sql, stmt);
    }
    return stmt;
  }

  async #acquireLock() {
    let releaseLock;
    const prevLock = this.#txLock;
    this.#txLock = new Promise(resolve => { releaseLock = resolve; });
    await prevLock.catch(() => {});
    return releaseLock;
  }

  /**
   * connection descriptor for diagnostic reporting
   * @returns {string}
   */
  get connectionDescriptor() {
    return this.config.name || 'sqlite';
  }

  /**
   * whether a root transaction currently holds this connection
   * @returns {boolean}
   */
  get hasActiveTransaction() {
    return this.#rootTxActive > 0;
  }

  #statementProducesRows(stmt) {
    let cached = this.#rowProducingCache.get(stmt);
    if (cached !== undefined) return cached;
    let result = null;
    // stmt.columns() only exists on newer node versions so older runtimes fall back to prefix classification by the caller
    if (typeof stmt.columns === 'function') {
      try { result = stmt.columns().length > 0; } catch { result = null; }
    }
    if (result !== null) this.#rowProducingCache.set(stmt, result);
    return result;
  }

  /**
   * lazy getter for sqlite database instance
   * @returns {object} sqlite instance
   */
  #resolveFilePath() {
    const rawTarget = this.config.name || ':memory:';
    if (rawTarget === ':memory:') return ':memory:';
    return path.isAbsolute(rawTarget)
      ? rawTarget
      : path.resolve(projectBasePath(), rawTarget);
  }

  get db() {
    if (!this.#db) {
      const Engine = getSqliteConstructor();
      const filePath = this.#resolveFilePath();
      if (filePath !== ':memory:') {
        const dir = path.dirname(filePath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      }

      this.#db = new Engine(filePath);
      // wal and busy_timeout are tuning pragmas and can be unavailable on read only media so those stay best effort
      if (filePath !== ':memory:') {
        try { this.#db.exec('PRAGMA journal_mode = WAL'); } catch { }
      }
      try {
        this.#db.exec('PRAGMA foreign_keys = ON');
      } catch (err) {
        throw new DiagnosticError('failed to enable sqlite foreign key enforcement', {
          for: 'database.driver',
          received: err?.message || String(err),
          expected: 'PRAGMA foreign_keys = ON to succeed',
          cause: err,
          tip: 'check that the sqlite build supports foreign key enforcement'
        });
      }
      try { this.#db.exec('PRAGMA busy_timeout = 5000'); } catch { }
    }
    return this.#db;
  }

  /**
   * close sqlite connection
   * @returns {Promise<void>}
   */
  async disconnect() {
    this.#statements.clear();
    this.clearCaches();
    if (this.#db && typeof this.#db.close === 'function') {
      this.#db.close();
      this.#db = null;
    }
  }

  /**
   * execute sqlite parameterized query
   * @param {string} sql - sql statement
   * @param {Array} [params=[]] - parameters
   * @param {object} [options={}] - options
   * @returns {Promise<Array<object>|object>}
   */
  async query(sql, params = [], options = {}) {
    const cleanSql = sql.trim().replace(/;+\s*$/, '');
    const isInsert = /^\s*INSERT\b/i.test(cleanSql);
    const hasReturning = hasReturningClause(cleanSql);
    const isSelect = isSelectQuery(cleanSql);
    const stmt = this.#getStatement(cleanSql);
    const normalizedParams = (!params || params.length === 0)
      ? []
      : params.map(val => {
        if (val === null) return null;
        if (typeof val === 'boolean') return val ? 1 : 0;
        if (typeof val === 'object') {
          if (val instanceof Date) return val.toISOString();
          if (Buffer.isBuffer(val) || val instanceof Uint8Array) return val;
          return JSON.stringify(val);
        }
        return val;
      });

    const columnDrivenRows = this.#statementProducesRows(stmt);
    const producesRows = columnDrivenRows ?? isSelect;
    // reads from other async contexts must queue behind an active root transaction or they observe uncommitted rows on this shared connection
    const needsLock = !options.txConn && (!isSelect || this.#rootTxActive > 0);
    const releaseLock = needsLock ? await this.#acquireLock() : null;

    try {
      if (!hasReturning && producesRows) {
        return stmt.all(...normalizedParams);
      }

      if (hasReturning) {
        const rows = stmt.all(...normalizedParams);
        return this.finalizeReturningRows(rows, cleanSql, { txConn: options.txConn, table: options.table });
      }

      const info = stmt.run(...normalizedParams);
      let insertId = 0;
      if (isInsert) {
        const insertCols = extractInsertColumns(cleanSql);
        const targetTable = options.table || extractTable(cleanSql);
        let pkCols = ['id'];
        if (targetTable) {
          const pk = this.#state.pkCache.has(targetTable) ? this.#state.pkCache.get(targetTable) : (typeof this.getPrimaryKeys === 'function' ? await this.getPrimaryKeys(targetTable, options.txConn) : null);
          if (pk) pkCols = Array.isArray(pk) ? pk.map(p => p.toLowerCase()) : [pk.toLowerCase()];
        }
        const hasExplicitId = pkCols.some(col => insertCols.includes(col));
        const lastId = Number(info.lastInsertRowid);
        if (!hasExplicitId) {
          insertId = info.changes === 0 ? 0 : ((info.changes > 1 && lastId > 0) ? (lastId - info.changes + 1) : lastId);
        }
      }
      return {
        affectedRows: info.changes,
        changedRows: info.changes,
        insertId
      };
    } finally {
      if (releaseLock) releaseLock();
    }
  }

  /**
   * execute callback inside sqlite transaction with savepoints
   * @param {Function} fn - callback
   * @param {object} txStorage - async local storage instance
   * @returns {Promise<*>}
   */
  async transaction(fn, txStorage) {
    const db = this.db;
    let releaseLock = null;
    return this.runRootTransaction(fn, txStorage, {
      acquire: async () => {
        releaseLock = await this.#acquireLock();
        this.#rootTxActive++;
        return db;
      },
      begin: () => { db.exec('SAVEPOINT sp_1'); },
      commit: () => { db.exec('RELEASE SAVEPOINT sp_1'); },
      rollback: () => {
        db.exec('ROLLBACK TO SAVEPOINT sp_1');
        db.exec('RELEASE SAVEPOINT sp_1');
      },
      release: () => {
        this.#rootTxActive--;
        if (releaseLock) releaseLock();
      },
      exec: (conn, sql) => { conn.exec(sql); },
      nestedConn: (parentStore) => parentStore?.conn,
      createStore: (conn) => ({ conn, depth: 1, savepointCount: 1 }),
      releaseAfterRollback: true
    });
  }

  async #fetchTableInfo(cleanTable, txConn = null) {
    const key = `tableInfo:${cleanTable}`;
    return this.memoizedProbe(this.#state.probeCache, this.#state.probePromises, key, async (isCurrent) => {
      try {
        const rows = await this.query(`PRAGMA table_info(${this.grammar.wrapIdentifier(cleanTable)})`, [], { txConn });
        const pks = (rows || []).filter(r => r.pk > 0).sort((a, b) => a.pk - b.pk).map(r => r.name);
        const pkResult = formatPrimaryKeyResult(pks);
        const colSet = new Set((rows || []).map(r => (r.name || '').toLowerCase()));
        // empty pragma results mean the table is missing or unknown so they must never be cached as definitive
        if (rows && rows.length > 0 && isCurrent()) {
          if (pkResult !== null) this.#state.pkCache.set(cleanTable, pkResult);
          if (colSet.size > 0) this.#state.columnCache.set(cleanTable, colSet);
        }
        return { pks: pkResult, columns: colSet };
      } catch {
        return { pks: null, columns: new Set() };
      }
    }, (info) => info.columns.size > 0);
  }

  async #fetchPrimaryKeys(table, txConn = null) {
    const cleanTable = sanitizeTable(table);
    const info = await this.#fetchTableInfo(cleanTable, txConn);
    return info.pks;
  }

  async #fetchTableColumns(table, txConn = null) {
    const cleanTable = sanitizeTable(table);
    const info = await this.#fetchTableInfo(cleanTable, txConn);
    return info.columns;
  }

  /**
   * ensure sqlite database target is accessible
   * @returns {Promise<void>}
   */
  async ensureDatabaseExists() {
    if (!this.#db) {
      void this.db;
    }
  }

  /**
   * check if sqlite database exists
   * @returns {Promise<boolean>}
   */
  async databaseExists() {
    const filePath = this.#resolveFilePath();
    if (filePath === ':memory:') return true;
    return fs.existsSync(filePath);
  }

  /**
   * check if table exists in database
   * @param {string} table - table name
   * @param {*} [txConn=null] - transaction connection
   * @returns {Promise<boolean>}
   */
  async hasTable(table, txConn = null) {
    const cleanTable = sanitizeTable(table);
    const rows = await this.query(
      "SELECT COUNT(*) as cnt FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?",
      [cleanTable],
      { txConn }
    );
    return Boolean(rows && rows[0] && rows[0].cnt > 0);
  }

  /**
   * get indexes for a table
   * @param {string} table - table name
   * @param {*} [txConn=null] - transaction connection
   * @returns {Promise<Array<{ name: string, columns: string[], unique: boolean, primary: boolean }>>}
   */
  async getTableIndexes(table, txConn = null) {
    const cleanTable = sanitizeTable(table);
    const list = await this.query(`PRAGMA index_list(${this.grammar.wrapIdentifier(cleanTable)})`, [], { txConn });
    const indexes = [];
    let hasPk = false;
    for (const r of list || []) {
      const info = await this.query(`PRAGMA index_info(${this.grammar.wrapIdentifier(r.name)})`, [], { txConn });
      const isPrimary = r.origin === 'pk';
      if (isPrimary) hasPk = true;
      indexes.push({
        name: r.name,
        unique: Boolean(r.unique),
        primary: isPrimary,
        columns: (info || []).map(c => c.name?.toLowerCase()).filter(Boolean)
      });
    }
    if (!hasPk) {
      const tableInfo = await this.#fetchTableInfo(cleanTable, txConn);
      const pkCols = tableInfo.pks ? (Array.isArray(tableInfo.pks) ? tableInfo.pks : [tableInfo.pks]) : [];
      if (pkCols.length > 0) {
        indexes.unshift({
          name: 'PRIMARY',
          unique: true,
          primary: true,
          columns: pkCols.map(c => c.toLowerCase())
        });
      }
    }
    return indexes;
  }

  async #fetchTableNames(txConn = null) {
    const rows = await this.query("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'", [], { txConn });
    return (rows || []).map(r => r.name).filter(Boolean);
  }

  /**
   * drop all user tables and views in sqlite database
   * @param {*} [txConn=null] - transaction connection
   * @returns {Promise<void>}
   */
  async dropAllTables(txConn = null) {
    this.#statements.clear();
    this.db.exec('PRAGMA foreign_keys = OFF');
    try {
      const rows = await this.query("SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'");
      for (const row of rows) {
        if (row.type === 'view') {
          this.db.exec(`DROP VIEW IF EXISTS ${this.grammar.wrapIdentifier(row.name)}`);
        } else {
          this.db.exec(`DROP TABLE IF EXISTS ${this.grammar.wrapIdentifier(row.name)}`);
        }
      }
    } finally {
      this.db.exec('PRAGMA foreign_keys = ON');
    }
    this.clearCaches();
  }
}