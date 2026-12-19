/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { escapeIdentifier, sqlValue, raw, validateIdentifier } from './SqlHelpers.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import MySqlGrammar from './MySqlGrammar.js';
import app from '../facades/app.js';
import { getActiveApp } from '../support/RuntimeRegistry.js';

let cachedDefaultGrammar = null;

function resolveGrammar(grammar = null, db = null) {
  if (grammar) return grammar;
  if (db?.grammar) return db.grammar;
  const appDb = app('database') || app('db');
  if (appDb?.grammar) return appDb.grammar;
  if (!cachedDefaultGrammar) {
    cachedDefaultGrammar = new MySqlGrammar();
  }
  return cachedDefaultGrammar;
}

const warnedDecimalColumns = new Set();

function warnSqliteDecimalColumns(db, tableName, columns) {
  if (db?.driverName !== 'sqlite') return;
  for (const col of columns || []) {
    if (typeof col?.type !== 'string' || !col.type.toUpperCase().startsWith('DECIMAL')) continue;
    const key = `${tableName}.${col.name}`;
    if (warnedDecimalColumns.has(key)) continue;
    warnedDecimalColumns.add(key);
    console.warn(`sqlite stores decimal column "${col.name}" on table "${tableName}" as real without precision enforcement`);
  }
}

class TableColumn {
  /**
   * create a table column definition
   * @param {string} type - column data type
   * @param {string} name - column name
   * @param {object} [opts={}] - column configuration options
   */
  constructor(type, name, opts = {}) {
    validateIdentifier(name, 'column name');
    this.type = type;
    this.name = name;
    if (opts.length !== undefined && opts.length !== null) {
      if (!/^\d+(?:\s*,\s*\d+)?$/.test(String(opts.length))) {
        throw new DiagnosticError(`invalid column length "${opts.length}"`, {
          for: 'column length',
          received: opts.length,
          expected: 'numeric length or precision, e.g. 255 or 10,2'
        });
      }
    }
    this.length = opts.length;
    this.enumValues = Array.isArray(opts.enumValues) ? [...opts.enumValues] : null;
    this.unsigned = !!opts.unsigned;
    this.nullable = opts.nullable ?? null;
    this.default = opts.default;
    this.unique = !!opts.unique;
    this.autoIncrement = !!opts.autoIncrement;
    this.comment = opts.comment;
    this.extra = opts.extra || '';
    this.isModify = !!opts.modify;
  }

  /**
   * mark column for modification
   * @returns {TableColumn} chainable
   */
  modify() {
    this.isModify = true;
    return this;
  }

  /**
   * compile column definition to sql
   * @param {object} [grammar=defaultGrammar] - query grammar
   * @returns {string} sql column definition
   */
  toSql(grammar = null) {
    const resolved = resolveGrammar(grammar);
    if (resolved && typeof resolved.compileColumn === 'function') {
      return resolved.compileColumn(this);
    }
    let col = `${escapeIdentifier(this.name)} ${this.type}`;
    if (this.length && !this.type.includes('(')) col += `(${this.length})`;
    if (this.unsigned) col += ' UNSIGNED';
    if (this.autoIncrement) col += ' NOT NULL AUTO_INCREMENT';
    else if (!this.nullable) col += ' NOT NULL';
    else col += ' NULL';
    if (this.default !== undefined && this.default !== null) col += ` DEFAULT ${sqlValue(this.default)}`;
    if (this.extra) col += ` ${this.extra}`;
    if (this.comment) col += ` COMMENT ${sqlValue(this.comment)}`;
    return col;
  }
}

const ALLOWED_FOREIGN_ACTIONS = new Set(['CASCADE', 'SET NULL', 'RESTRICT', 'NO ACTION', 'SET DEFAULT']);

class ForeignKey {
  /**
   * create a foreign key definition
   * @param {string} column - referencing column name
   */
  constructor(column) {
    validateIdentifier(column, 'column name');
    this.column = column;
    this.referencesColumn = null;
    this.onTable = null;
    this.onDeleteAction = null;
    this.onUpdateAction = null;
  }

  /**
   * define referenced foreign key column and table
   * @param {string} column - referenced column name
   * @param {string} table - referenced table name
   * @returns {ForeignKey} chainable
   */
  references(column, table) {
    validateIdentifier(column, 'column name');
    validateIdentifier(table, 'table name');
    this.referencesColumn = column;
    this.onTable = table;
    return this;
  }

  /**
   * define on delete action
   * @param {string} action - cascade action
   * @returns {ForeignKey} chainable
   */
  onDelete(action) {
    const upper = typeof action === 'string' ? action.trim().toUpperCase() : '';
    if (!ALLOWED_FOREIGN_ACTIONS.has(upper)) {
      throw new DiagnosticError(
        `invalid foreign key onDelete action "${action}"`,
        {
          for: 'foreign.onDelete',
          received: action,
          expected: 'CASCADE, SET NULL, RESTRICT, NO ACTION, or SET DEFAULT',
          tip: 'use a valid foreign key action clause'
        }
      );
    }
    this.onDeleteAction = upper;
    return this;
  }

  /**
   * define on update action
   * @param {string} action - cascade action
   * @returns {ForeignKey} chainable
   */
  onUpdate(action) {
    const upper = typeof action === 'string' ? action.trim().toUpperCase() : '';
    if (!ALLOWED_FOREIGN_ACTIONS.has(upper)) {
      throw new DiagnosticError(
        `invalid foreign key onUpdate action "${action}"`,
        {
          for: 'foreign.onUpdate',
          received: action,
          expected: 'CASCADE, SET NULL, RESTRICT, NO ACTION, or SET DEFAULT',
          tip: 'use a valid foreign key action clause'
        }
      );
    }
    this.onUpdateAction = upper;
    return this;
  }

  /**
   * compile foreign key definition to sql
   * @param {object} [grammar=defaultGrammar] - query grammar
   * @returns {string} sql foreign key definition
   */
  toSql(grammar = null) {
    const resolved = resolveGrammar(grammar);
    if (!this.referencesColumn || !this.onTable) {
      throw new DiagnosticError(
        `foreign key on "${this.column}" missing references()`,
        {
          for: 'foreign',
          received: { column: this.column, referencesColumn: this.referencesColumn, onTable: this.onTable },
          expected: 'foreign("col").references("refCol", "table") before calling toSql()',
          tip: 'chain .references() after .foreign() to declare the referenced column and table'
        }
      );
    }

    const wrap = (id) => (resolved && typeof resolved.wrapIdentifier === 'function' ? resolved.wrapIdentifier(id) : escapeIdentifier(id));
    let sql =
      `FOREIGN KEY (${wrap(this.column)}) ` +
      `REFERENCES ${wrap(this.onTable)}(${wrap(this.referencesColumn)})`;

    if (this.onDeleteAction) {
      sql += ` ON DELETE ${this.onDeleteAction}`;
    }

    if (this.onUpdateAction) {
      sql += ` ON UPDATE ${this.onUpdateAction}`;
    }

    return sql;
  }
}

class TableBuilder {
  /**
   * create a table schema builder
   */
  constructor() {
    this.columns = [];
    this.indexes = [];
    this.dropIndexes = [];
    this.foreignKeys = [];
    this.dropForeignKeys = [];
    this.dropColumnsList = [];
    this.renameColumns = [];
    this.modifyColumns = [];
    this.primarySet = false;
  }

  /**
   * add an auto incrementing big integer primary key column
   * @param {string} [name='id'] - column name
   * @returns {TableBuilder} chainable
   */
  id(name = 'id') {
    return this.bigIncrements(name);
  }

  /**
   * add an auto incrementing integer primary key column
   * @param {string} [name='id'] - column name
   * @returns {TableBuilder} chainable
   */
  increments(name = 'id') {
    const col = new TableColumn('INT', name, { autoIncrement: true, unsigned: true, primary: true });
    this.columns.push(col);
    this.#addPrimary(name);
    return this;
  }

  /**
   * add an auto incrementing big integer primary key column
   * @param {string} [name='id'] - column name
   * @returns {TableBuilder} chainable
   */
  bigIncrements(name = 'id') {
    const col = new TableColumn('BIGINT', name, { autoIncrement: true, unsigned: true, primary: true });
    this.columns.push(col);
    this.#addPrimary(name);
    return this;
  }

  /**
   * add an integer column
   * @param {string} name - column name
   * @param {number} [length=null] - column length
   * @returns {TableBuilder} chainable
   */
  integer(name, length = null) { this.columns.push(new TableColumn('INT', name, { length })); return this; }

  /**
   * add a big integer column
   * @param {string} name - column name
   * @returns {TableBuilder} chainable
   */
  bigInteger(name) { this.columns.push(new TableColumn('BIGINT', name)); return this; }

  /**
   * add a float column
   * @param {string} name - column name
   * @param {number} [precision=null] - column precision
   * @returns {TableBuilder} chainable
   */
  float(name, precision = null) { this.columns.push(new TableColumn('FLOAT', name, { length: precision })); return this; }

  /**
   * add a decimal column
   * @param {string} name - column name
   * @param {string} [precision='10,2'] - column precision
   * @returns {TableBuilder} chainable
   */
  decimal(name, precision = '10,2') { this.columns.push(new TableColumn('DECIMAL', name, { length: precision })); return this; }

  /**
   * add a boolean column
   * @param {string} name - column name
   * @returns {TableBuilder} chainable
   */
  boolean(name) { this.columns.push(new TableColumn('TINYINT', name, { length: 1 })); return this; }

  /**
   * add a string column
   * @param {string} name - column name
   * @param {number} [length=255] - column length
   * @returns {TableBuilder} chainable
   */
  string(name, length = 255) { this.columns.push(new TableColumn('VARCHAR', name, { length })); return this; }

  /**
   * add a text column
   * @param {string} name - column name
   * @returns {TableBuilder} chainable
   */
  text(name) { this.columns.push(new TableColumn('TEXT', name)); return this; }

  /**
   * add a json column
   * @param {string} name - column name
   * @returns {TableBuilder} chainable
   */
  json(name) { this.columns.push(new TableColumn('JSON', name)); return this; }

  /**
   * add an enum column
   * @param {string} name - column name
   * @param {string[]} values - allowed values
   * @returns {TableBuilder} chainable
   */
  enum(name, values) {
    if (!Array.isArray(values) || values.length === 0) {
      throw new DiagnosticError(
        `enum column "${name}" requires a non empty array of values`,
        {
          for: 'values',
          received: values,
          expected: 'a non empty array of allowed string values',
          tip: `define enum values like table.enum('${name}', ['active', 'inactive'])`
        }
      );
    }
    const escaped = values.map(v => sqlValue(v)).join(',');
    this.columns.push(new TableColumn(`ENUM(${escaped})`, name, { enumValues: [...values] }));
    return this;
  }

  /**
   * add a datetime column
   * @param {string} name - column name
   * @returns {TableBuilder} chainable
   */
  datetime(name) { this.columns.push(new TableColumn('DATETIME', name)); return this; }

  /**
   * add a date column
   * @param {string} name - column name
   * @returns {TableBuilder} chainable
   */
  date(name) { this.columns.push(new TableColumn('DATE', name)); return this; }

  /**
   * add a time column
   * @param {string} name - column name
   * @returns {TableBuilder} chainable
   */
  time(name) { this.columns.push(new TableColumn('TIME', name)); return this; }

  /**
   * make column not nullable
   * @returns {TableBuilder} chainable
   */
  notNullable() { this.#last().nullable = false; return this; }

  /**
   * make column nullable
   * @returns {TableBuilder} chainable
   */
  nullable() { this.#last().nullable = true; return this; }

  /**
   * make column unsigned
   * @returns {TableBuilder} chainable
   */
  unsigned() { this.#last().unsigned = true; return this; }

  /**
   * set column default value
   * @param {*} val - default value
   * @returns {TableBuilder} chainable
   */
  defaultTo(val) { this.#last().default = val; return this; }

  /**
   * add unique index
   * @param {string|string[]} [columnsOrName=null] - column names or unique index name
   * @param {string} [name=null] - unique index name
   * @returns {TableBuilder} chainable
   */
  unique(columnsOrName = null, name = null) {
    if (Array.isArray(columnsOrName)) {
      for (const col of columnsOrName) validateIdentifier(col, 'column name');
      if (name) validateIdentifier(name, 'index name');
      this.indexes.push({ type: 'unique', cols: columnsOrName, name });
    } else if (name !== null && name !== undefined) {
      validateIdentifier(columnsOrName, 'column name');
      validateIdentifier(name, 'index name');
      this.indexes.push({ type: 'unique', cols: [columnsOrName], name });
    } else if (typeof columnsOrName === 'string') {
      if (this.columns.length > 0 && !this.columns.some(c => c.name === columnsOrName)) {
        const col = this.#last();
        col.unique = true;
        validateIdentifier(columnsOrName, 'index name');
        this.indexes.push({ type: 'unique', cols: [col.name], name: columnsOrName });
      } else {
        validateIdentifier(columnsOrName, 'column name');
        this.indexes.push({ type: 'unique', cols: [columnsOrName], name: null });
      }
    } else {
      const col = this.#last();
      col.unique = true;
      this.indexes.push({ type: 'unique', cols: [col.name], name: null });
    }
    return this;
  }

  /**
   * add standard index
   * @param {string|string[]} [columnsOrName=null] - column names or index name
   * @param {string} [name=null] - index name
   * @returns {TableBuilder} chainable
   */
  index(columnsOrName = null, name = null) {
    if (Array.isArray(columnsOrName)) {
      for (const col of columnsOrName) validateIdentifier(col, 'column name');
      if (name) validateIdentifier(name, 'index name');
      this.indexes.push({ type: 'index', cols: columnsOrName, name });
    } else if (name !== null && name !== undefined) {
      validateIdentifier(columnsOrName, 'column name');
      validateIdentifier(name, 'index name');
      this.indexes.push({ type: 'index', cols: [columnsOrName], name });
    } else if (typeof columnsOrName === 'string') {
      if (this.columns.length > 0 && !this.columns.some(c => c.name === columnsOrName)) {
        const col = this.#last();
        validateIdentifier(columnsOrName, 'index name');
        this.indexes.push({ type: 'index', cols: [col.name], name: columnsOrName });
      } else {
        validateIdentifier(columnsOrName, 'column name');
        this.indexes.push({ type: 'index', cols: [columnsOrName], name: null });
      }
    } else {
      const col = this.#last();
      this.indexes.push({ type: 'index', cols: [col.name], name: null });
    }
    return this;
  }

  /**
   * drop index by name
   * @param {string} name - index name
   * @returns {TableBuilder} chainable
   */
  dropIndex(name) {
    if (name) {
      validateIdentifier(name, 'index name');
      this.dropIndexes.push(name);
    }
    return this;
  }

  /**
   * drop foreign key constraint by name
   * @param {string} name - constraint name
   * @returns {TableBuilder} chainable
   */
  dropForeign(name) {
    if (name) {
      validateIdentifier(name, 'foreign key name');
      this.dropForeignKeys.push(name);
    }
    return this;
  }

  /**
   * drop column by name
   * @param {string} name - column name
   * @returns {TableBuilder} chainable
   */
  dropColumn(name) {
    if (name) {
      validateIdentifier(name, 'column name');
      this.dropColumnsList.push(name);
    }
    return this;
  }

  /**
   * drop multiple columns by name
   * @param {string[]} names - column names
   * @returns {TableBuilder} chainable
   */
  dropColumns(...names) {
    const flattened = names.flat();
    for (const name of flattened) {
      validateIdentifier(name, 'column name');
      this.dropColumnsList.push(name);
    }
    return this;
  }

  /**
   * rename column
   * @param {string} from - existing column name
   * @param {string} to - new column name
   * @returns {TableBuilder} chainable
   */
  renameColumn(from, to) {
    if (from && to) {
      validateIdentifier(from, 'column name');
      validateIdentifier(to, 'column name');
      this.renameColumns.push({ from, to });
    }
    return this;
  }

  /**
   * modify column definition
   * @param {string|TableColumn} name - column name or TableColumn instance
   * @param {string} [type] - new column type
   * @param {object} [opts={}] - column options
   * @returns {TableBuilder} chainable
   */
  modify(name, type, opts = {}) {
    if (name && typeof name === 'object' && name instanceof TableColumn) {
      name.isModify = true;
      this.modifyColumns.push(name);
      return this;
    }
    if (typeof name === 'string' && type) {
      validateIdentifier(name, 'column name');
      this.modifyColumns.push(new TableColumn(type, name, opts));
      return this;
    }
    const col = this.#last();
    col.isModify = true;
    return this;
  }

  /**
   * add primary key
   * @param {string|string[]} [columnsOrName=null] - column names or primary key name
   * @returns {TableBuilder} chainable
   */
  primary(columnsOrName = null) {
    if (Array.isArray(columnsOrName)) {
      for (const col of columnsOrName) validateIdentifier(col, 'column name');
      this.#addPrimary(columnsOrName, null);
    } else if (typeof columnsOrName === 'string') {
      validateIdentifier(columnsOrName, 'column name');
      this.#addPrimary(columnsOrName, null);
    } else {
      const col = this.#last();
      this.#addPrimary(col.name, null);
    }
    return this;
  }

  /**
   * add comment
   * @param {string} text - comment text
   * @returns {TableBuilder} chainable
   */
  comment(text) { this.#last().comment = text; return this; }

  /**
   * add extra sql
   * @param {string} sql - extra sql
   * @returns {TableBuilder} chainable
   */
  extra(sql) { this.#last().extra = sql; return this; }

  /**
   * add timestamps
   * @returns {TableBuilder} chainable
   */
  timestamps() {
    this.columns.push(new TableColumn('DATETIME', 'created_at', { default: raw('CURRENT_TIMESTAMP') }));
    const updatedAtCol = new TableColumn('DATETIME', 'updated_at', { default: raw('CURRENT_TIMESTAMP') });
    updatedAtCol.extra = 'ON UPDATE CURRENT_TIMESTAMP';
    this.columns.push(updatedAtCol);
    return this;
  }

  /**
   * add foreign key
   * @param {string} column - column name
   * @returns {ForeignKey} chainable
   */
  foreign(column) {
    const fk = new ForeignKey(column);
    this.foreignKeys.push(fk);
    return fk;
  }

  #last() {
    if (!this.columns.length) {
      throw new DiagnosticError(
        'no columns defined yet for modifier',
        {
          for: 'modifier',
          received: 'modifier called before any column',
          expected: 'call .string/.integer/.etc. before .notNullable()/.defaultTo()/.unique()',
          tip: 'modifiers attach to the most recently added column; add a column first'
        }
      );
    }
    return this.columns[this.columns.length - 1];
  }

  #addPrimary(cols, name = null) {
    if (this.primarySet) {
      throw new DiagnosticError(
        'primary key already declared for table',
        {
          for: 'primary',
          received: cols,
          expected: 'exactly one primary key declaration per table builder',
          tip: 'remove the duplicate primary() call; use .increments("id") for a single column auto increment PK'
        }
      );
    }
    const colArr = Array.isArray(cols) ? cols : [cols];
    this.indexes.push({ type: 'primary', cols: colArr, name });
    this.primarySet = true;
  }
}

/**
 * create schema builder bound to database instance
 * @param {object} db - database instance
 * @returns {object} schema builder methods
 */
export function makeSchema(db) {
  const grammar = resolveGrammar(null, db);

  return {
    /**
     * create table
     * @param {string} tableName - table name
     * @param {Function} callback - builder callback
     * @returns {Promise<void>}
     */
    async create(tableName, callback) {
      validateIdentifier(tableName, 'table name');
      const tb = new TableBuilder();
      await Promise.resolve(callback(tb));
      warnSqliteDecimalColumns(db, tableName, tb.columns);
      const primaryIdx = tb.indexes.find(idx => idx.type === 'primary');
      if (primaryIdx && primaryIdx.cols.length > 1) {
        for (const col of tb.columns) {
          if (primaryIdx.cols.includes(col.name)) {
            col.isCompositePrimary = true;
          }
        }
      }
      const colsSql = tb.columns.map(c => c.toSql(grammar)).join(',\n  ');
      const idxSql = typeof grammar.compileTableIndexes === 'function'
        ? grammar.compileTableIndexes(tb.indexes, tb.columns)
        : '';
      const fkSql = tb.foreignKeys.map(fk => fk.toSql(grammar)).join(',\n  ');
      const sql = grammar.compileTableCreation(tableName, colsSql, idxSql, fkSql);
      const res = await db.query(sql);

      if (typeof grammar.compilePostTableIndexes === 'function') {
        const postIdxSqls = grammar.compilePostTableIndexes(tableName, tb.indexes);
        for (const createIdxSql of postIdxSqls) {
          await db.query(createIdxSql);
        }
      }

      db.driver?.clearStatements?.();
      db.driver?.clearCaches?.();
      return res;
    },

    /**
     * drop table
     * @param {string} tableName - table name
     * @returns {Promise<void>}
     */
    async drop(tableName) {
      validateIdentifier(tableName, 'table name');
      const res = await db.query(grammar.compileDropTable(tableName));
      db.driver?.clearStatements?.();
      db.driver?.clearCaches?.();
      return res;
    },

    /**
     * drop table if exists
     * @param {string} tableName - table name
     * @returns {Promise<void>}
     */
    async dropIfExists(tableName) {
      validateIdentifier(tableName, 'table name');
      return this.drop(tableName);
    },

    /**
     * rename table
     * @param {string} from - old table name
     * @param {string} to - new table name
     * @returns {Promise<void>}
     */
    async rename(from, to) {
      validateIdentifier(from, 'table name');
      validateIdentifier(to, 'table name');
      const res = await db.query(grammar.compileRenameTable(from, to));
      db.driver?.clearStatements?.();
      db.driver?.clearCaches?.();
      return res;
    },

    /**
     * check if table exists
     * @param {string} tableName - table name
     * @returns {Promise<boolean>}
     */
    async hasTable(tableName) {
      validateIdentifier(tableName, 'table name');
      if (db?.driver && typeof db.driver.hasTable === 'function') {
        return db.driver.hasTable(tableName, db.currentConnection);
      }
      return false;
    },

    /**
     * check if column exists on table
     * @param {string} tableName - table name
     * @param {string} columnName - column name
     * @returns {Promise<boolean>}
     */
    async hasColumn(tableName, columnName) {
      validateIdentifier(tableName, 'table name');
      validateIdentifier(columnName, 'column name');
      if (db?.driver && typeof db.driver.hasColumn === 'function') {
        return db.driver.hasColumn(tableName, columnName, db.currentConnection);
      }
      return false;
    },

    /**
     * alter table
     * @param {string} tableName - table name
     * @param {Function} callback - builder callback
     * @returns {Promise<void>}
     */
    async table(tableName, callback) {
      validateIdentifier(tableName, 'table name');
      const tb = new TableBuilder();
      await Promise.resolve(callback(tb));

      try {
        if (!grammar.supportsAlterModifyColumn) {
          if (tb.modifyColumns.length > 0 || tb.columns.some(c => c.isModify)) {
            throw new DiagnosticError(
              `sqlite does not support modifying column types on table "${tableName}"`,
              {
                for: `${tableName}.modify`,
                expected: 'rebuilding the table with new column definition',
                tip: 'sqlite does not support ALTER TABLE MODIFY COLUMN; create a new table and copy existing rows'
              }
            );
          }
        }
        if (!grammar.supportsAlterForeignKey) {
          if (tb.foreignKeys.length > 0) {
            throw new DiagnosticError(
              `sqlite does not support adding foreign keys to existing table "${tableName}"`,
              {
                for: `${tableName}.foreign`,
                expected: 'declaring foreign keys in table creation schema',
                tip: 'sqlite does not support ALTER TABLE ADD FOREIGN KEY; declare foreign keys inside Schema.create'
              }
            );
          }
          if (tb.dropForeignKeys && tb.dropForeignKeys.length > 0) {
            throw new DiagnosticError(
              `sqlite does not support dropping foreign keys on table "${tableName}"`,
              {
                for: `${tableName}.dropForeign`,
                expected: 'rebuilding the table without foreign key constraint',
                tip: 'sqlite does not support ALTER TABLE DROP FOREIGN KEY; recreate the table and migrate data'
              }
            );
          }
        }
        if (!grammar.supportsAlterPrimaryKey) {
          if (tb.primarySet || tb.indexes.some(idx => idx.type === 'primary')) {
            const engine = db.driverName || 'database engine';
            throw new DiagnosticError(
              `${engine} does not support adding primary keys to existing table "${tableName}"`,
              {
                for: `${tableName}.primary`,
                expected: 'declaring primary key in table creation schema',
                tip: `${engine} does not support ALTER TABLE ADD PRIMARY KEY; declare primary keys inside Schema.create`
              }
            );
          }
        }

        warnSqliteDecimalColumns(db, tableName, tb.columns.filter(c => !c.isModify));
        const queries = typeof grammar.compileTableAlteration === 'function'
          ? grammar.compileTableAlteration(tableName, tb)
          : [];

        const runAlterations = async () => {
          for (const q of queries) {
            await db.query(q);
          }
        };

        if (typeof db.transaction === 'function' && grammar.supportsTransactionalSchema) {
          await db.transaction(runAlterations);
        } else {
          await runAlterations();
        }
      } catch (err) {
        const msg = (err?.message || '').toLowerCase();
        const droppedCol = tb.dropColumnsList?.[0];
        if (droppedCol && (msg.includes('foreign key constraint') || msg.includes('needed in a foreign key constraint') || err?.errno === 1828 || err?.errno === 1829 || err?.errno === 1553)) {
          throw new DiagnosticError(
            `cannot drop column "${droppedCol}" on table "${tableName}" because it is referenced by a foreign key constraint`,
            {
              for: `${tableName}.${droppedCol}`,
              cause: err,
              tip: `drop the foreign key constraint before dropping column "${droppedCol}"`
            }
          );
        }
        if (droppedCol && msg.includes('index') && (msg.includes('depend') || msg.includes('requires'))) {
          throw new DiagnosticError(
            `cannot drop column "${droppedCol}" on table "${tableName}" because an index depends on it`,
            {
              for: `${tableName}.${droppedCol}`,
              cause: err,
              tip: `drop the index before dropping column "${droppedCol}"`
            }
          );
        }
        throw err;
      } finally {
        db.driver?.clearStatements?.();
        db.driver?.clearCaches?.();
      }
    }
  };
}

/**
 * schema builder proxy providing fluent ddl operations against active database
 * @type {ReturnType<typeof makeSchema>}
 */
const Schema = new Proxy(makeSchema, {
  get(target, prop) {
    if (prop === 'then') return undefined;
    if (typeof prop === 'symbol' || prop in target) return target[prop];
    const db = app('db') || getActiveApp()?.db || null;
    if (!db) {
      throw new DiagnosticError(`cannot access Schema.${String(prop)} without active database connection`, {
        for: 'Schema',
        expected: 'active database connection booted on application',
        tip: 'ensure App.boot() or database connection is initialized before accessing Schema'
      });
    }
    const instance = makeSchema(db);
    const val = instance[prop];
    return typeof val === 'function' ? val.bind(instance) : val;
  },
  apply(target, thisArg, args) {
    return Reflect.apply(target, thisArg, args);
  }
});

export { Schema };
export default Schema;