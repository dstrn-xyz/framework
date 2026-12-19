/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { createRequire } from 'module';
import Driver from './Driver.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { sanitizeTable, validateIdentifier } from './SqlHelpers.js';
import { formatPrimaryKeyResult, isSelectQuery } from './SqlInspect.js';
import { getDriverState } from './ModelState.js';

const require = createRequire(import.meta.url);
let pgModule = null;

function getPg() {
  if (pgModule) return pgModule;
  try {
    const mod = require('pg');
    pgModule = mod.default || mod;
    return pgModule;
  } catch {
    throw new DiagnosticError('postgresql driver requires pg package', {
      for: 'database.driver',
      expected: 'pg package installed',
      tip: 'run "npm install pg"'
    });
  }
}

export default class PostgreSqlDriver extends Driver {
  #state;

  /**
   * create postgresql driver instance
   * @param {object} config - postgresql connection options
   * @param {object} grammar - query grammar
   */
  constructor(config, grammar) {
    super(config, grammar, {
      fetchPrimaryKeys: (table, txConn) => this.#fetchPrimaryKeys(table, txConn),
      fetchTableColumns: (table, txConn) => this.#fetchTableColumns(table, txConn),
      fetchTableNames: (txConn) => this.#fetchTableNames(txConn)
    });
    this.#state = getDriverState(this);
    this.#state.pool = null;
  }

  /**
   * whether driver requires returning clause for insert ids
   * @returns {boolean}
   */
  get needsInsertReturning() {
    return true;
  }

  /**
   * human readable connection descriptor for error diagnostics
   * @returns {string} connection descriptor
   */
  get connectionDescriptor() {
    return `${this.config.host || 'localhost'}:${this.config.user || 'postgres'}`;
  }

  /**
   * lazy getter for postgresql connection pool
   * @returns {object} connection pool
   */
  get pool() {
    if (!this.#state.pool) {
      const pg = getPg();
      const { Pool } = pg;
      this.#state.pool = new Pool({
        host: this.config.host || 'localhost',
        port: this.config.port ? Number(this.config.port) : 5432,
        user: this.config.user || 'postgres',
        password: this.config.pass || '',
        database: this.config.name || 'postgres',
        max: this.config.connectionLimit || 10,
        idleTimeoutMillis: this.config.idleTimeout || 60000,
        ssl: this.config.ssl || false
      });
    }
    return this.#state.pool;
  }

  /**
   * execute parameterized postgresql query
   * @param {string} sql - sql statement
   * @param {Array} [params=[]] - parameters
   * @param {object} [options={}] - options
   * @returns {Promise<Array<object>|object>}
   */
  async query(sql, params = [], options = {}) {
    const executor = options.txConn || this.pool;
    const convertedSql = this.grammar.convertPlaceholders(sql);
    const res = await executor.query(convertedSql, params);
    const isSelect = isSelectQuery(sql);

    if (isSelect) {
      return res.rows || [];
    }

    if (this.hasReturningResult(sql, res?.rows)) {
      return this.finalizeReturningRows(res.rows || [], sql, {
        affectedRows: res.rowCount || 0,
        changedRows: res.rowCount || 0,
        txConn: options.txConn,
        table: options.table
      });
    }

    return {
      affectedRows: res.rowCount || 0,
      changedRows: res.rowCount || 0,
      insertId: 0
    };
  }

  /**
   * execute callback inside postgresql transaction
   * @param {Function} fn - callback
   * @param {object} txStorage - async local storage instance
   * @returns {Promise<*>}
   */
  async transaction(fn, txStorage) {
    return this.runRootTransaction(fn, txStorage, {
      acquire: () => this.pool.connect(),
      begin: (conn) => conn.query('BEGIN'),
      commit: (conn) => conn.query('COMMIT'),
      rollback: (conn) => conn.query('ROLLBACK'),
      // a failed rollback leaves unknown transaction state so the client must be destroyed even when the callback error cannot carry the rollback error
      release: (conn, { rollbackFailed, rollbackError, error }) => {
        if (typeof conn.release === 'function') conn.release(rollbackFailed ? (rollbackError || error || true) : false);
      },
      exec: (conn, sql) => conn.query(sql),
      rollbackOnBeginFailure: true
    });
  }

  async #fetchPrimaryKeys(table, txConn = null) {
    const cleanTable = sanitizeTable(table);
    const sql = `
      SELECT kcu.column_name
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu
        ON tc.constraint_name = kcu.constraint_name
        AND tc.table_schema = kcu.table_schema
      WHERE tc.constraint_type = 'PRIMARY KEY'
        AND tc.table_name = $1
        AND tc.table_schema = current_schema()
      ORDER BY kcu.ordinal_position
    `;
    const executor = txConn || this.pool;
    const res = await executor.query(sql, [cleanTable]);
    const cols = (res.rows || []).map(r => r.column_name);
    return formatPrimaryKeyResult(cols);
  }

  async #fetchTableColumns(table, txConn = null) {
    try {
      const cleanTable = sanitizeTable(table);
      const sql = 'SELECT column_name FROM information_schema.columns WHERE table_name = $1 AND table_schema = current_schema()';
      const executor = txConn || this.pool;
      const res = await executor.query(sql, [cleanTable]);
      return new Set((res.rows || []).map(r => (r.column_name || '').toLowerCase()));
    } catch {
      return new Set();
    }
  }

  /**
   * create postgresql database if not present
   * @returns {Promise<void>}
   */
  async ensureDatabaseExists() {
    const database = this.config.name;
    if (!database) return;
    validateIdentifier(database, 'database.name');
    const pg = getPg();
    const client = new pg.Client({
      host: this.config.host || 'localhost',
      port: this.config.port ? Number(this.config.port) : 5432,
      user: this.config.user || 'postgres',
      password: this.config.pass || '',
      database: 'postgres',
      ssl: this.config.ssl || false
    });
    try {
      await client.connect();
      const res = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
      if (res.rows.length === 0) {
        await client.query(`CREATE DATABASE "${database}"`);
      }
    } catch (err) {
      if (err.isDiagnostic) throw err;
      throw this.wrapError(err, 'CREATE DATABASE', [], { table: database });
    } finally {
      await client.end().catch(() => { });
    }
  }

  /**
   * check if postgresql database exists
   * @returns {Promise<boolean>}
   */
  async databaseExists() {
    const database = this.config.name;
    if (!database) return false;
    validateIdentifier(database, 'database.name');
    const pg = getPg();
    const client = new pg.Client({
      host: this.config.host || 'localhost',
      port: this.config.port ? Number(this.config.port) : 5432,
      user: this.config.user || 'postgres',
      password: this.config.pass || '',
      database: 'postgres',
      ssl: this.config.ssl || false
    });
    try {
      await client.connect();
      const res = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
      return res.rows.length > 0;
    } catch (err) {
      if (err.isDiagnostic) throw err;
      throw this.wrapError(err, 'SELECT 1 FROM pg_database', [database], { table: database });
    } finally {
      await client.end().catch(() => { });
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
    const res = await executor.query(
      'SELECT COUNT(*) as cnt FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = $1',
      [cleanTable]
    );
    const row = res.rows && res.rows[0];
    return Boolean(row && (row.cnt > 0 || row.count > 0));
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
    const sql = `
      SELECT
        c.relname AS indexname,
        i.indisunique AS is_unique,
        i.indisprimary AS is_primary,
        pg_get_indexdef(c.oid) AS indexdef
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_class t ON t.oid = i.indrelid
      JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE t.relname = $1
        AND n.nspname = current_schema()
    `;
    const res = await executor.query(sql, [cleanTable]);
    const indexes = [];
    for (const r of res.rows || []) {
      let def = r.indexdef || '';
      const whereIndex = def.search(/\s+WHERE\s+/i);
      if (whereIndex !== -1) {
        def = def.slice(0, whereIndex);
      }
      const match = def.match(/\((.*)\)$/);
      const columns = match ? match[1].split(',').map(s => s.trim().replace(/"/g, '').toLowerCase()) : [];
      indexes.push({
        name: r.indexname,
        unique: Boolean(r.is_unique),
        primary: Boolean(r.is_primary),
        columns
      });
    }
    return indexes;
  }

  async #fetchTableNames(txConn = null) {
    const executor = txConn || this.pool;
    const res = await executor.query("SELECT table_name AS tablename FROM information_schema.tables WHERE table_schema = current_schema() AND table_type IN ('BASE TABLE', 'VIEW')");
    return (res.rows || []).map(r => r.tablename).filter(Boolean);
  }

  /**
   * drop all tables and views in postgresql current schema
   * @param {*} [txConn=null] - transaction connection
   * @returns {Promise<void>}
   */
  async dropAllTables(txConn = null) {
    const executor = txConn || this.pool;
    const viewsRes = await executor.query('SELECT viewname FROM pg_views WHERE schemaname = current_schema()');
    const views = (viewsRes.rows || []).map(r => r.viewname);
    if (views.length > 0) {
      const dropViewsSql = views.map(v => `DROP VIEW IF EXISTS ${this.grammar.wrapIdentifier(v)} CASCADE`).join('; ');
      await executor.query(dropViewsSql);
    }
    const res = await executor.query('SELECT tablename FROM pg_tables WHERE schemaname = current_schema()');
    const tables = (res.rows || []).map(r => r.tablename);
    if (tables.length > 0) {
      const dropSql = tables.map(t => `DROP TABLE IF EXISTS ${this.grammar.wrapIdentifier(t)} CASCADE`).join('; ');
      await executor.query(dropSql);
    }
    this.clearCaches();
  }
}