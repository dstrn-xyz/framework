/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Grammar from './Grammar.js';
import { sqlValue } from './SqlHelpers.js';

export default class MySqlGrammar extends Grammar {
  identifierQuote = '`';

  /**
   * format value for mysql queries
   * @param {*} val - value to format
   * @returns {string} formatted value string
   */
  formatValue(val) {
    return sqlValue(val, false, false);
  }

  /**
   * compile insert query for mysql
   * @param {string} table - table name
   * @param {string[]} columns - column names
   * @returns {string} compiled sql
   */
  compileInsert(table, columns) {
    if (!columns || columns.length === 0) {
      return `INSERT INTO ${this.wrapTable(table)} VALUES ()`;
    }
    return super.compileInsert(table, columns);
  }

  /**
   * compile mysql table creation statement
   * @param {string} tableName - table name
   * @param {string} columnsSql - columns ddl
   * @param {string} indexSql - indexes ddl
   * @param {string} foreignKeySql - foreign keys ddl
   * @returns {string} compiled create table sql
   */
  compileTableCreation(tableName, columnsSql, indexSql, foreignKeySql) {
    const combined = [columnsSql, indexSql, foreignKeySql].filter(Boolean).join(',\n  ');
    return `CREATE TABLE IF NOT EXISTS ${this.wrapIdentifier(tableName)} (\n  ${combined}\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`;
  }

  /**
   * compile mysql rename table statement
   * @param {string} from - old table name
   * @param {string} to - new table name
   * @returns {string} compiled rename table sql
   */
  compileRenameTable(from, to) {
    return `RENAME TABLE ${this.wrapIdentifier(from)} TO ${this.wrapIdentifier(to)};`;
  }

  /**
   * compile mysql column definition
   * @param {object} col - column schema object
   * @returns {string} compiled column sql
   */
  compileColumn(col) {
    let type = col.type;
    if (col.length && !type.includes('(')) type += `(${col.length})`;
    let def = `${this.wrapIdentifier(col.name)} ${type}`;
    if (col.unsigned) def += ' UNSIGNED';
    if (col.autoIncrement) def += ' NOT NULL AUTO_INCREMENT';
    else if (!col.nullable) def += ' NOT NULL';
    else def += ' NULL';
    if (col.default !== undefined && col.default !== null) def += ` DEFAULT ${this.formatValue(col.default)}`;
    if (col.extra) def += ` ${col.extra}`;
    if (col.comment) def += ` COMMENT ${this.formatValue(col.comment)}`;
    return def;
  }

  /**
   * whether mysql natively supports limit and join on updates and deletes
   * @returns {boolean}
   */
  get supportsLimitJoinOnMutation() {
    return true;
  }

  /**
   * whether mysql natively supports order by on direct mutations with limit
   * @returns {boolean}
   */
  get supportsOrdersOnMutation() {
    return true;
  }


  /**
   * compile mysql upsert statement using on duplicate key update
   * @param {string} table - table name
   * @param {string[]} columns - column names
   * @param {string[]} updateColumns - columns to update on conflict
   * @param {string[]} [conflictColumns=['id']] - conflict target columns
   * @returns {string} compiled sql
   */
  compileUpsert(table, columns, updateColumns, conflictColumns = ['id']) {
    const cols = columns.map(c => this.wrapColumn(c)).join(', ');
    const placeholders = columns.map(() => '?').join(', ');
    const updateClause = updateColumns.map(c => `${this.wrapColumn(c)} = VALUES(${this.wrapColumn(c)})`).join(', ');
    return `INSERT INTO ${this.wrapTable(table)} (${cols}) VALUES (${placeholders}) ON DUPLICATE KEY UPDATE ${updateClause}`;
  }

  /**
   * compile mysql explain query
   * @param {string} sql - query string
   * @returns {string} compiled explain sql
   */
  compileExplain(sql) {
    return `EXPLAIN FORMAT=TRADITIONAL ${sql}`;
  }

  /**
   * compile mysql drop index statement
   * @param {string} table - table name
   * @param {string} indexName - index name
   * @returns {string} compiled sql
   */
  compileDropIndex(table, indexName) {
    return `ALTER TABLE ${this.wrapTable(table)} DROP INDEX ${this.wrapIdentifier(indexName)};`;
  }

  /**
   * compile mysql inline table indexes for create table
   * @param {Array<object>} indexes - index definitions
   * @param {Array<object>} [columns=[]] - column definitions
   * @returns {string} compiled index ddl
   */
  compileTableIndexes(indexes, columns = []) {
    return indexes.map(idx => {
      const cols = idx.cols.map(c => this.wrapIdentifier(c)).join(', ');
      if (idx.type === 'unique') {
        return `UNIQUE KEY${idx.name ? ` ${this.wrapIdentifier(idx.name)}` : ''} (${cols})`;
      }
      if (idx.type === 'index') {
        return `KEY${idx.name ? ` ${this.wrapIdentifier(idx.name)}` : ''} (${cols})`;
      }
      if (idx.type === 'primary') {
        return `PRIMARY KEY (${cols})`;
      }
      return '';
    }).filter(Boolean).join(',\n  ');
  }

  /**
   * compile mysql post-table creation index statements
   * @returns {string[]}
   */
  compilePostTableIndexes() {
    return [];
  }

  /**
   * compile mysql table alteration statements
   * @param {string} tableName - table name
   * @param {object} tb - table builder instance
   * @returns {string[]} array of sql queries to execute
   */
  compileTableAlteration(tableName, tb) {
    const queries = [];
    for (const dropIdx of tb.dropIndexes || []) {
      queries.push(`ALTER TABLE ${this.wrapTable(tableName)} DROP INDEX ${this.wrapIdentifier(dropIdx)};`);
    }
    for (const fkName of tb.dropForeignKeys || []) {
      queries.push(`ALTER TABLE ${this.wrapTable(tableName)} DROP FOREIGN KEY ${this.wrapIdentifier(fkName)};`);
    }
    for (const { from, to } of tb.renameColumns || []) {
      queries.push(`ALTER TABLE ${this.wrapTable(tableName)} RENAME COLUMN ${this.wrapIdentifier(from)} TO ${this.wrapIdentifier(to)};`);
    }
    const clauses = [];
    for (const col of tb.dropColumnsList || []) {
      clauses.push(`DROP COLUMN ${this.wrapIdentifier(col)}`);
    }
    const directModifies = tb.modifyColumns || [];
    const fluentModifies = tb.columns.filter(c => c.isModify);
    for (const c of [...directModifies, ...fluentModifies]) {
      clauses.push(`MODIFY COLUMN ${c.toSql(this)}`);
    }
    for (const c of tb.columns.filter(c => !c.isModify)) {
      clauses.push(`ADD COLUMN ${c.toSql(this)}`);
    }
    for (const idx of tb.indexes) {
      const cols = idx.cols.map(c => this.wrapIdentifier(c)).join(',');
      if (idx.type === 'index') {
        clauses.push(`ADD INDEX${idx.name ? ` ${this.wrapIdentifier(idx.name)}` : ''} (${cols})`);
      } else if (idx.type === 'unique') {
        clauses.push(`ADD UNIQUE KEY${idx.name ? ` ${this.wrapIdentifier(idx.name)}` : ''} (${cols})`);
      } else if (idx.type === 'primary') {
        clauses.push(`ADD PRIMARY KEY (${cols})`);
      }
    }
    for (const fk of tb.foreignKeys) {
      clauses.push(`ADD ${fk.toSql(this)}`);
    }
    if (clauses.length > 0) {
      queries.push(`ALTER TABLE ${this.wrapTable(tableName)} ${clauses.join(', ')};`);
    }
    return queries;
  }

  compileLimitOffset(limit, offset) {
    if (offset !== null && offset !== undefined && (limit === null || limit === undefined)) {
      return ` LIMIT 18446744073709551615 OFFSET ${parseInt(offset, 10)}`;
    }
    return super.compileLimitOffset(limit, offset);
  }
}