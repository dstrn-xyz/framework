/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { escapeTable, escapeColumn, sqlValue } from './SqlHelpers.js';

export default class Grammar {
  identifierQuote = '"';

  /**
   * wrap a single identifier in engine quotes
   * @param {string} value - identifier name
   * @returns {string} quoted identifier
   */
  wrapIdentifier(value) {
    if (value === '*') return '*';
    const q = this.identifierQuote || '"';
    return `${q}${String(value).replaceAll(q, q + q)}${q}`;
  }

  /**
   * wrap a table name with optional alias
   * @param {string} table - table name or table as alias
   * @returns {string} quoted table expression
   */
  wrapTable(table) {
    return escapeTable(table, id => this.wrapIdentifier(id));
  }

  /**
   * wrap a column expression with optional table prefix and alias
   * @param {string} col - column expression
   * @returns {string} quoted column expression
   */
  wrapColumn(col) {
    return escapeColumn(col, id => this.wrapIdentifier(id));
  }

  /**
   * format value for raw sql embedding
   * @param {*} val - value to format
   * @returns {string} formatted value string
   */
  formatValue(val) {
    return sqlValue(val, true, true);
  }

  /**
   * compile insert query
   * @param {string} table - table name
   * @param {string[]} columns - column names
   * @returns {string} compiled sql
   */
  compileInsert(table, columns) {
    if (!columns || columns.length === 0) {
      return `INSERT INTO ${this.wrapTable(table)} DEFAULT VALUES`;
    }
    const cols = columns.map(c => this.wrapColumn(c)).join(', ');
    const placeholders = columns.map(() => '?').join(', ');
    return `INSERT INTO ${this.wrapTable(table)} (${cols}) VALUES (${placeholders})`;
  }

  /**
   * compile batch insert query
   * @param {string} table - table name
   * @param {string[]} columns - column names
   * @param {number} rowCount - number of rows to insert
   * @returns {string} compiled sql
   */
  compileInsertBatch(table, columns, rowCount) {
    const cols = columns.map(c => this.wrapColumn(c)).join(', ');
    const rowPlaceholder = `(${columns.map(() => '?').join(', ')})`;
    const placeholders = Array.from({ length: rowCount }, () => rowPlaceholder).join(', ');
    return `INSERT INTO ${this.wrapTable(table)} (${cols}) VALUES ${placeholders}`;
  }

  /**
   * compile column type definition
   * @param {object} column - column schema object
   * @returns {string} compiled column type
   */
  compileColumnType(column) {
    return column.type;
  }

  enumValuesFor(column) {
    if (Array.isArray(column?.enumValues)) return column.enumValues;
    const type = typeof column === 'string' ? column : String(column?.type || '');
    const match = type.match(/^\s*ENUM\s*\((.*)\)\s*$/is);
    if (!match) return null;
    const inner = match[1];
    const values = [];
    let i = 0;
    while (i < inner.length) {
      while (i < inner.length && (inner[i] === ' ' || inner[i] === '\t' || inner[i] === ',' || inner[i] === '\n' || inner[i] === '\r')) i++;
      if (i >= inner.length) break;
      if (inner[i] !== "'") return null;
      i++;
      let value = '';
      let closed = false;
      while (i < inner.length) {
        const ch = inner[i];
        if (ch === '\\' && i + 1 < inner.length) {
          value += inner[i + 1];
          i += 2;
          continue;
        }
        if (ch === "'") {
          if (inner[i + 1] === "'") {
            value += "'";
            i += 2;
            continue;
          }
          closed = true;
          i++;
          break;
        }
        value += ch;
        i++;
      }
      if (!closed) return null;
      values.push(value);
    }
    return values.length > 0 ? values : null;
  }

  compileEnumCheck(column) {
    const values = this.enumValuesFor(column);
    if (!values || values.length === 0) return '';
    return ` CHECK (${this.wrapIdentifier(column.name)} IN (${values.map(v => this.formatValue(v)).join(', ')}))`;
  }

  /**
   * compile create table statement
   * @param {string} tableName - table name
   * @param {string} columnsSql - columns ddl
   * @param {string} indexSql - indexes ddl
   * @param {string} foreignKeySql - foreign keys ddl
   * @returns {string} compiled create table sql
   */
  compileTableCreation(tableName, columnsSql, indexSql, foreignKeySql) {
    const combined = [columnsSql, indexSql, foreignKeySql].filter(Boolean).join(',\n  ');
    return `CREATE TABLE IF NOT EXISTS ${this.wrapIdentifier(tableName)} (\n  ${combined}\n);`;
  }

  /**
   * compile drop table statement
   * @param {string} tableName - table name
   * @returns {string} compiled drop table sql
   */
  compileDropTable(tableName) {
    return `DROP TABLE IF EXISTS ${this.wrapIdentifier(tableName)};`;
  }

  /**
   * prepare sql string for engine execution
   * @param {string} sql - query string
   * @returns {string} prepared query string
   */
  prepareSql(sql) {
    return sql;
  }

  /**
   * whether engine natively supports limit and join on updates and deletes
   * @returns {boolean}
   */
  get supportsLimitJoinOnMutation() {
    return false;
  }

  /**
   * whether engine natively supports order by on direct mutations
   * @returns {boolean}
   */
  get supportsOrdersOnMutation() {
    return false;
  }


  /**
   * compile column definition
   * @param {object} col - column schema object
   * @returns {string} compiled column sql
   */
  compileColumn(col) {
    const type = this.compileColumnType(col);
    let def = `${this.wrapIdentifier(col.name)} ${type}`;
    if (!col.nullable) def += ' NOT NULL';
    else def += ' NULL';
    if (col.default !== undefined && col.default !== null) def += ` DEFAULT ${this.formatValue(col.default)}`;
    return def;
  }

  /**
   * compile upsert statement
   * @param {string} table - table name
   * @param {string[]} columns - column names
   * @param {string[]} updateColumns - columns to update on conflict
   * @param {string[]} [conflictColumns=['id']] - conflict target columns
   * @returns {string} compiled sql
   */
  compileUpsert(table, columns, updateColumns, conflictColumns = ['id']) {
    const cols = columns.map(c => this.wrapColumn(c)).join(', ');
    const placeholders = columns.map(() => '?').join(', ');
    const conflictCols = conflictColumns.map(c => this.wrapColumn(c)).join(', ');
    const updateClause = updateColumns.map(c => `${this.wrapColumn(c)} = excluded.${this.wrapColumn(c)}`).join(', ');
    return `INSERT INTO ${this.wrapTable(table)} (${cols}) VALUES (${placeholders}) ON CONFLICT (${conflictCols}) DO UPDATE SET ${updateClause}`;
  }

  /**
   * compile explain statement
   * @param {string} sql - query string
   * @returns {string} compiled explain sql
   */
  compileExplain(sql) {
    return `EXPLAIN ${sql}`;
  }

  /**
   * compile add column statement
   * @param {string} table - table name
   * @param {string} columnSql - compiled column ddl
   * @returns {string} compiled sql
   */
  compileAddColumn(table, columnSql) {
    return `ALTER TABLE ${this.wrapTable(table)} ADD COLUMN ${columnSql};`;
  }

  /**
   * compile drop column statement
   * @param {string} table - table name
   * @param {string} column - column name
   * @returns {string} compiled sql
   */
  compileDropColumn(table, column) {
    return `ALTER TABLE ${this.wrapTable(table)} DROP COLUMN ${this.wrapIdentifier(column)};`;
  }

  /**
   * compile rename column statement
   * @param {string} table - table name
   * @param {string} from - old column name
   * @param {string} to - new column name
   * @returns {string} compiled sql
   */
  compileRenameColumn(table, from, to) {
    return `ALTER TABLE ${this.wrapTable(table)} RENAME COLUMN ${this.wrapIdentifier(from)} TO ${this.wrapIdentifier(to)};`;
  }

  /**
   * compile drop index statement
   * @param {string} table - table name
   * @param {string} indexName - index name
   * @returns {string} compiled sql
   */
  compileDropIndex(table, indexName) {
    return `DROP INDEX IF EXISTS ${this.wrapIdentifier(indexName)};`;
  }

  /**
   * compile rename table statement
   * @param {string} from - old table name
   * @param {string} to - new table name
   * @returns {string} compiled rename table sql
   */
  compileRenameTable(from, to) {
    return `ALTER TABLE ${this.wrapIdentifier(from)} RENAME TO ${this.wrapIdentifier(to)};`;
  }

  /**
   * whether engine supports modifying existing column definitions
   * @returns {boolean}
   */
  get supportsAlterModifyColumn() {
    return true;
  }

  /**
   * whether engine supports altering foreign keys
   * @returns {boolean}
   */
  get supportsAlterForeignKey() {
    return true;
  }

  /**
   * whether engine supports transactional schema alterations
   * @returns {boolean}
   */
  get supportsTransactionalSchema() {
    return false;
  }

  /**
   * whether engine supports altering primary keys
   * @returns {boolean}
   */
  get supportsAlterPrimaryKey() {
    return true;
  }

  /**
   * compile inline table indexes for create table
   * @param {Array<object>} indexes - index definitions
   * @param {Array<object>} [columns=[]] - column definitions
   * @returns {string} compiled index ddl
   */
  compileTableIndexes(indexes, columns = []) {
    return indexes.map(idx => {
      const cols = idx.cols.map(c => this.wrapIdentifier(c)).join(', ');
      if (idx.type === 'unique') {
        return idx.name ? `CONSTRAINT ${this.wrapIdentifier(idx.name)} UNIQUE (${cols})` : `UNIQUE (${cols})`;
      }
      if (idx.type === 'primary') {
        if (idx.cols.length === 1 && columns.some(c => c.autoIncrement && idx.cols.includes(c.name))) return '';
        return `PRIMARY KEY (${cols})`;
      }
      return '';
    }).filter(Boolean).join(',\n  ');
  }

  /**
   * compile post-table creation index statements
   * @param {string} tableName - table name
   * @param {Array<object>} indexes - index definitions
   * @returns {string[]} array of create index statements
   */
  compilePostTableIndexes(tableName, indexes) {
    const stmts = [];
    for (const idx of indexes) {
      if (idx.type === 'index') {
        const cols = idx.cols.map(c => this.wrapIdentifier(c)).join(', ');
        const idxName = idx.name || `idx_${tableName}_${idx.cols.join('_')}`;
        stmts.push(`CREATE INDEX IF NOT EXISTS ${this.wrapIdentifier(idxName)} ON ${this.wrapIdentifier(tableName)} (${cols});`);
      }
    }
    return stmts;
  }

  /**
   * compile table alteration statements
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
    return queries;
  }

  compileLimitOffset(limit, offset) {
    let sql = '';
    if (limit !== null && limit !== undefined) {
      sql += ` LIMIT ${parseInt(limit, 10)}`;
    }
    if (offset !== null && offset !== undefined) {
      sql += ` OFFSET ${parseInt(offset, 10)}`;
    }
    return sql;
  }
}