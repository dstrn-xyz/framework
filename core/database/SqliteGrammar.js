/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Grammar from './Grammar.js';
import { sqlValue } from './SqlHelpers.js';

export default class SqliteGrammar extends Grammar {
  identifierQuote = '`';

  /**
   * format value for sqlite queries
   * @param {*} val - value to format
   * @returns {string} formatted value string
   */
  formatValue(val) {
    return sqlValue(val, false, true);
  }



  /**
   * compile column data type for sqlite
   * @param {object|string} col - column schema object or type name
   * @returns {string} compiled sqlite data type
   */
  compileColumnType(col) {
    const raw = typeof col === 'string' ? col : (col?.type || 'VARCHAR');
    let type = String(raw).toUpperCase();
    if (type.startsWith('TINYINT') || type === 'BOOL' || type === 'BOOLEAN') type = 'INTEGER';
    else if (type === 'INT' || type === 'BIGINT') type = 'INTEGER';
    // enum compiles to text on this driver with values enforced by a generated check constraint
    else if (type === 'JSON' || type.startsWith('ENUM')) type = 'TEXT';
    else if (type === 'FLOAT' || type === 'DOUBLE' || type.startsWith('DECIMAL')) type = 'REAL';

    if (col && typeof col === 'object' && col.length && !type.includes('(') && (type === 'VARCHAR' || type === 'CHAR')) {
      type += `(${col.length})`;
    }
    return type;
  }

  /**
   * compile sqlite explain query plan statement
   * @param {string} sql - query string
   * @returns {string} compiled explain sql
   */
  compileExplain(sql) {
    return `EXPLAIN QUERY PLAN ${sql}`;
  }

  /**
   * whether sqlite supports transactional schema alterations
   * @returns {boolean}
   */
  get supportsTransactionalSchema() {
    return true;
  }

  /**
   * compile sqlite column definition
   * @param {object} col - column schema object
   * @returns {string} compiled column sql
   */
  compileColumn(col) {
    if (col.autoIncrement && !col.isCompositePrimary) {
      return `${this.wrapIdentifier(col.name)} INTEGER PRIMARY KEY AUTOINCREMENT`;
    }

    const type = this.compileColumnType(col);
    let def = `${this.wrapIdentifier(col.name)} ${type}`;
    if (!col.nullable) def += ' NOT NULL';
    else def += ' NULL';
    def += this.compileEnumCheck(col);

    if (col.default !== undefined && col.default !== null) {
      def += ` DEFAULT ${this.formatValue(col.default)}`;
    }

    return def;
  }

  /**
   * whether sqlite supports modifying existing column definitions
   * @returns {boolean}
   */
  get supportsAlterModifyColumn() {
    return false;
  }

  /**
   * whether sqlite supports altering foreign keys
   * @returns {boolean}
   */
  get supportsAlterForeignKey() {
    return false;
  }

  /**
   * whether sqlite supports altering primary keys
   * @returns {boolean}
   */
  get supportsAlterPrimaryKey() {
    return false;
  }

  /**
   * compile sqlite inline table indexes for create table
   * @param {Array<object>} indexes - index definitions
   * @param {Array<object>} [columns=[]] - column definitions
   * @returns {string} compiled index ddl
   */
  compileTableIndexes(indexes, columns = []) {
    return indexes.map(idx => {
      const cols = idx.cols.map(c => this.wrapIdentifier(c)).join(', ');
      if (idx.type === 'unique') {
        return `UNIQUE (${cols})`;
      }
      if (idx.type === 'primary') {
        if (columns.some(c => c.autoIncrement && idx.cols.includes(c.name))) return '';
        return `PRIMARY KEY (${cols})`;
      }
      return '';
    }).filter(Boolean).join(',\n  ');
  }



  /**
   * compile sqlite table alteration statements
   * @param {string} tableName - table name
   * @param {object} tb - table builder instance
   * @returns {string[]} array of sql queries to execute
   */
  compileTableAlteration(tableName, tb) {
    const queries = [];
    for (const dropIdx of tb.dropIndexes || []) {
      queries.push(this.compileDropIndex(tableName, dropIdx));
    }
    for (const col of tb.dropColumnsList || []) {
      queries.push(this.compileDropColumn(tableName, col));
    }
    for (const { from, to } of tb.renameColumns || []) {
      queries.push(this.compileRenameColumn(tableName, from, to));
    }
    const additions = tb.columns.filter(c => !c.isModify);
    for (const c of additions) {
      queries.push(this.compileAddColumn(tableName, c.toSql(this)));
    }
    for (const idx of tb.indexes) {
      const cols = idx.cols.map(c => this.wrapIdentifier(c)).join(', ');
      if (idx.type === 'index') {
        const idxName = idx.name || `idx_${tableName}_${idx.cols.join('_')}`;
        queries.push(`CREATE INDEX IF NOT EXISTS ${this.wrapIdentifier(idxName)} ON ${this.wrapIdentifier(tableName)} (${cols});`);
      } else if (idx.type === 'unique') {
        const idxName = idx.name || `uniq_${tableName}_${idx.cols.join('_')}`;
        queries.push(`CREATE UNIQUE INDEX IF NOT EXISTS ${this.wrapIdentifier(idxName)} ON ${this.wrapIdentifier(tableName)} (${cols});`);
      }
    }
    return queries;
  }

  compileLimitOffset(limit, offset) {
    if (offset !== null && offset !== undefined && (limit === null || limit === undefined)) {
      return ` LIMIT -1 OFFSET ${parseInt(offset, 10)}`;
    }
    return super.compileLimitOffset(limit, offset);
  }
}