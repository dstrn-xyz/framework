/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { createRequire } from 'module';
import Driver from './Driver.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { sanitizeTable, validateIdentifier, groupIndexColumns } from './SqlHelpers.js';
import { formatPrimaryKeyResult, hasReturningClause, isSelectQuery, stripSqlComments } from './SqlInspect.js';
import { getDriverState } from './ModelState.js';

const require = createRequire(import.meta.url);
let mysqlModule = null;

function getMySql() {
  if (mysqlModule) return mysqlModule;
  try {
    const mod = require('mysql2/promise');
    mysqlModule = mod.default || mod;
    return mysqlModule;
  } catch {
    throw new DiagnosticError('mysql driver requires mysql2 package', {
      for: 'database.driver',
      expected: 'mysql2 package installed',
      tip: 'run "npm install mysql2"'
    });
  }
}

export default class MySqlDriver extends Driver {
  #state;

  /**
   * create a mysql driver instance
   * @param {object} config - mysql connection options
   * @param {object} grammar - query grammar instance
   */
  constructor(config, grammar) {
    super(config, grammar, {
      fetchTableNames: (txConn) => this.#fetchTableNames(txConn),
      fetchPrimaryKeys: (table, txConn) => this.#fetchPrimaryKeys(table, txConn),
      fetchTableColumns: (table, txConn) => this.#fetchTableColumns(table, txConn)
    });
    this.#state = getDriverState(this);
    this.#state.pool = null;
  }

  /**
   * human readable connection descriptor for error diagnostics
   * @returns {string} connection descriptor
   */
  get connectionDescriptor() {
    return `${this.config.host || 'localhost'}:${this.config.user || 'root'}`;
  }

  /**
   * lazy getter for mysql connection pool
   * @returns {import('mysql2/promise').Pool} connection pool
   */
  get pool() {
    if (!this.#state.pool) {
      const mysql = getMySql();
      const { driver, pass, name, batching, ...restConfig } = this.config;
      this.#state.pool = mysql.createPool({
        waitForConnections: true,
        queueLimit: 0,
        enableKeepAlive: true,
        keepAliveInitialDelay: 10000,
        charset: 'utf8mb4',
        timezone: '+00:00',
        decimalNumbers: true,
        maxIdle: 5,
        idleTimeout: 60000,
        ...restConfig,
        host: this.config.host || 'localhost',
        port: this.config.port ? Number(this.config.port) : 3306,
        user: this.config.user || 'root',
        password: this.config.pass || '',
        database: this.config.name,
        connectionLimit: this.config.connectionLimit || 10
      });
    }
    return this.#state.pool;
  }

  /**
   * execute a parameterized query on pool or active transaction
   * @param {string} sql - sql string
   * @param {Array} [params=[]] - parameters
   * @param {object} [options={}] - query options
   * @returns {Promise<Array<object>|object>}
   */
  async query(sql, params = [], options = {}) {
    const executor = options.txConn || this.pool;
    const cleanSql = typeof sql === 'string' ? stripSqlComments(sql).trim().replace(/;+\s*$/, '') : '';
    const isMetadataQuery = Boolean(options.useTextProtocol || /^\s*(?:SHOW|DESCRIBE|EXPLAIN)\b/i.test(cleanSql));
    const fn = (isMetadataQuery || typeof executor.execute !== 'function') && typeof executor.query === 'function'
      ? executor.query.bind(executor)
      : (typeof executor.execute === 'function' ? executor.execute.bind(executor) : executor.query.bind(executor));
    const [rows] = await fn(sql, params);

    const isSelect = isSelectQuery(cleanSql);
    if (isSelect) {
      return Array.isArray(rows) ? rows : [];
    }

    if (hasReturningClause(cleanSql) && Array.isArray(rows)) {
      return this.finalizeReturningRows(rows, cleanSql, { txConn: options.txConn, table: options.table });
    }

    if (rows && typeof rows === 'object' && !Array.isArray(rows)) {
      return {
        affectedRows: Number(rows.affectedRows) || 0,
        changedRows: rows.changedRows !== undefined ? (Number(rows.changedRows) || 0) : (Number(rows.affectedRows) || 0),
        insertId: Number(rows.insertId) || 0
      };
    }

    return Array.isArray(rows) ? rows : [];
  }

  /**
   * execute callback inside mysql transaction with savepoint support
   * @param {Function} fn - callback
   * @param {object} txStorage - async local storage instance
   * @returns {Promise<*>}
   */
  async transaction(fn, txStorage) {
    return this.runRootTransaction(fn, txStorage, {
      acquire: () => this.pool.getConnection(),
      begin: (conn) => conn.beginTransaction(),
      commit: (conn) => conn.commit(),
      rollback: (conn) => conn.rollback(),
      // a failed rollback leaves unknown transaction state so the connection must be destroyed instead of returning to the pool
      release: (conn, { rollbackFailed }) => {
        if (rollbackFailed && typeof conn.destroy === 'function') conn.destroy();
        else if (typeof conn.release === 'function') conn.release();
      },
      exec: (conn, sql) => conn.query(sql),
      rollbackOnBeginFailure: true
    });
  }

  /**
   * create database if not present
   * @returns {Promise<void>}
   */
  async ensureDatabaseExists() {
    const database = this.config.name;
    if (!database) {
      throw new DiagnosticError('database name not specified in config', {
        for: 'database.name',
        expected: 'a non empty string in database.name',
        tip: 'set DB_NAME in .env'
      });
    }
    validateIdentifier(database, 'database.name');
    try {
      const mysql = getMySql();
      const conn = await mysql.createConnection({
        host: this.config.host || 'localhost',
        port: this.config.port ? Number(this.config.port) : 3306,
        user: this.config.user || 'root',
        password: this.config.pass || ''
      });
      try {
        await conn.query(`CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
      } finally {
        await conn.end();
      }
    } catch (err) {
      if (err.isDiagnostic) throw err;
      throw this.wrapError(err, 'CREATE DATABASE', [], { table: database });
    }
  }

  /**
   * check if configured database exists
   * @returns {Promise<boolean>}
   */
  async databaseExists() {
    const database = this.config.name;
    if (!database) return false;
    try {
      const mysql = getMySql();
      const conn = await mysql.createConnection({
        host: this.config.host || 'localhost',
        port: this.config.port ? Number(this.config.port) : 3306,
        user: this.config.user || 'root',
        password: this.config.pass || ''
      });
      try {
        const [rows] = await conn.execute(
          'SELECT SCHEMA_NAME FROM information_schema.schemata WHERE SCHEMA_NAME = ?',
          [database]
        );
        return rows.length > 0;
      } finally {
        await conn.end();
      }
    } catch (err) {
      if (err.isDiagnostic) throw err;
      throw this.wrapError(err, 'SELECT SCHEMA_NAME', [database], { table: database });
    }
  }

  /**
   * check if table exists in database
   * @param {string} table - table name
   * @param {*} [txConn=null] - transaction connection
   * @returns {Promise<boolean>}
   */
  async hasTable(table, txConn = null) {
    const cleanTable = sanitizeTable(table);
    const executor = txConn || this.pool;
    const [rows] = await executor.query(
      'SELECT COUNT(*) as cnt FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?',
      [cleanTable]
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
    const executor = txConn || this.pool;
    const [rows] = await executor.query(`SHOW INDEX FROM \`${cleanTable}\``);
    return groupIndexColumns(rows);
  }

  async #fetchTableNames(txConn = null) {
    const executor = txConn || this.pool;
    const [rows] = await executor.query('SHOW TABLES');
    const names = [];
    for (let i = 0; i < (rows || []).length; i++) {
      const val = Object.values(rows[i])[0];
      if (val) names.push(val);
    }
    return names;
  }

  async #fetchDescribeRows(cleanTable, txConn = null) {
    const key = `describe:${cleanTable}`;
    return this.memoizedProbe(this.#state.probeCache, this.#state.probePromises, key, async (isCurrent) => {
      const executor = txConn || this.pool;
      const [rows] = await executor.query(`DESCRIBE \`${cleanTable}\``);
      const describeRows = rows || [];
      if (describeRows.length > 0 && isCurrent()) {
        const cols = describeRows.filter(r => r.Key === 'PRI').map(r => r.Field);
        const pkResult = formatPrimaryKeyResult(cols);
        if (pkResult !== null) this.#state.pkCache.set(cleanTable, pkResult);
        this.#state.columnCache.set(cleanTable, new Set(describeRows.map(r => (r.Field || '').toLowerCase())));
      }
      return describeRows;
    }, (rows) => rows.length > 0);
  }

  async #fetchPrimaryKeys(table, txConn = null) {
    try {
      const cleanTable = sanitizeTable(table);
      const rows = await this.#fetchDescribeRows(cleanTable, txConn);
      const cols = (rows || []).filter(r => r.Key === 'PRI').map(r => r.Field);
      return formatPrimaryKeyResult(cols);
    } catch (err) {
      if (err?.code === 'ER_NO_SUCH_TABLE' || err?.errno === 1146) return null;
      throw err;
    }
  }

  async #fetchTableColumns(table, txConn = null) {
    try {
      const cleanTable = sanitizeTable(table);
      const rows = await this.#fetchDescribeRows(cleanTable, txConn);
      return new Set((rows || []).map(r => (r.Field || '').toLowerCase()));
    } catch {
      return new Set();
    }
  }

  /**
   * drop all tables and views in database
   * @param {*} [txConn=null] - transaction connection
   * @returns {Promise<void>}
   */
  async dropAllTables(txConn = null) {
    const executor = txConn || this.pool;
    const conn = typeof executor.getConnection === 'function' ? await executor.getConnection() : executor;
    try {
      await conn.query('SET FOREIGN_KEY_CHECKS = 0');
      try {
        const [rows] = await conn.query('SHOW FULL TABLES');
        const tables = [];
        const views = [];
        for (const row of rows) {
          const [name, type] = Object.values(row);
          if (type === 'VIEW') views.push(this.grammar.wrapIdentifier(name));
          else tables.push(this.grammar.wrapIdentifier(name));
        }
        if (views.length > 0) await conn.query(`DROP VIEW IF EXISTS ${views.join(', ')}`);
        if (tables.length > 0) await conn.query(`DROP TABLE IF EXISTS ${tables.join(', ')}`);
      } finally {
        await conn.query('SET FOREIGN_KEY_CHECKS = 1');
      }
    } catch (err) {
      if (err.isDiagnostic) throw err;
      throw this.wrapError(err, 'SHOW FULL TABLES');
    } finally {
      if (conn !== executor && typeof conn.release === 'function') conn.release();
    }
    this.clearCaches();
  }
}