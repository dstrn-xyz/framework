/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Grammar from './Grammar.js';
import LruMap from '../support/LruMap.js';

let placeholderCache = null;

function getPlaceholderCache() {
  if (!placeholderCache) {
    placeholderCache = new LruMap(500);
  }
  return placeholderCache;
}

export default class PostgreSqlGrammar extends Grammar {
  /**
   * prepare sql string by converting parameter placeholders to positional dollars
   * @param {string} sql - query string
   * @returns {string} converted sql string
   */
  prepareSql(sql) {
    return this.convertPlaceholders(sql);
  }

  /**
   * convert sql placeholders to postgresql dollar parameters
   * @param {string} sql - input sql string
   * @returns {string} converted sql string
   */
  convertPlaceholders(sql) {
    if (typeof sql !== 'string') return '';
    if (!sql.includes('?') && !sql.includes('`')) return sql;
    const cache = getPlaceholderCache();
    const cached = cache.get(sql);
    if (cached !== undefined) return cached;
    let index = 1;
    let inSingleQuote = false;
    let isEscapeString = false;
    let inDoubleQuote = false;
    let dollarQuoteTag = null;
    let inLineComment = false;
    let inBlockComment = false;
    let blockCommentDepth = 0;
    let out = '';

    for (let i = 0; i < sql.length; i++) {
      const ch = sql[i];
      const next = sql[i + 1];

      if (inLineComment) {
        out += ch;
        if (ch === '\n') inLineComment = false;
        continue;
      }

      if (inBlockComment) {
        out += ch;
        if (ch === '/' && next === '*') {
          out += next;
          i++;
          blockCommentDepth++;
        } else if (ch === '*' && next === '/') {
          out += next;
          i++;
          blockCommentDepth--;
          if (blockCommentDepth <= 0) {
            inBlockComment = false;
            blockCommentDepth = 0;
          }
        }
        continue;
      }

      if (dollarQuoteTag) {
        if (sql.startsWith(dollarQuoteTag, i)) {
          out += dollarQuoteTag;
          i += dollarQuoteTag.length - 1;
          dollarQuoteTag = null;
        } else {
          out += ch;
        }
        continue;
      }

      if (!inSingleQuote && !inDoubleQuote) {
        if (ch === '-' && next === '-') {
          inLineComment = true;
          out += '--';
          i++;
          continue;
        }
        if (ch === '/' && next === '*') {
          inBlockComment = true;
          blockCommentDepth = 1;
          out += '/*';
          i++;
          continue;
        }
        if (ch === '$') {
          const dollarMatch = sql.slice(i).match(/^\$([a-zA-Z0-9_]*)\$/);
          if (dollarMatch) {
            dollarQuoteTag = dollarMatch[0];
            out += dollarQuoteTag;
            i += dollarQuoteTag.length - 1;
            continue;
          }
        }
      }

      if (inSingleQuote && isEscapeString && ch === '\\' && next !== undefined) {
        out += ch + next;
        i++;
        continue;
      }

      if (ch === "'") {
        if (inSingleQuote) {
          if (next === "'") {
            out += "''";
            i++;
            continue;
          }
          inSingleQuote = false;
          isEscapeString = false;
        } else if (!inDoubleQuote) {
          inSingleQuote = true;
          const prevChar = i > 0 ? sql[i - 1] : '';
          isEscapeString = (prevChar === 'E' || prevChar === 'e') && (i === 1 || /[\s,(=+\-*/%<>]/.test(sql[i - 2]));
        }
        out += ch;
        continue;
      }

      if (ch === '"') {
        if (inDoubleQuote) {
          if (next === '"') {
            out += '""';
            i++;
            continue;
          }
          inDoubleQuote = false;
        } else if (!inSingleQuote) {
          inDoubleQuote = true;
        }
        out += ch;
        continue;
      }

      if (ch === '`' && !inSingleQuote && !inDoubleQuote) {
        out += '"';
        continue;
      }

      if (ch === '\\' && !inSingleQuote && !inDoubleQuote && next === '?') {
        out += '?';
        i++;
        continue;
      }

      if (ch === '?' && !inSingleQuote && !inDoubleQuote) {
        if (next === '|' || next === '&') {
          out += ch + next;
          i++;
        } else if (next === '?') {
          out += '?';
          i++;
        } else {
          out += `$${index++}`;
        }
        continue;
      }

      out += ch;
    }

    cache.set(sql, out);
    return out;
  }

  /**
   * compile insert query for postgresql
   * @param {string} table - table name
   * @param {string[]} columns - column names
   * @param {string} [returning=null] - returning column
   * @returns {string} compiled sql
   */
  compileInsert(table, columns, returning = 'id') {
    const returnCols = Array.isArray(returning)
      ? returning.map(c => this.wrapIdentifier(c)).join(', ')
      : (returning ? this.wrapIdentifier(returning) : '');
    const returnClause = returnCols ? ` RETURNING ${returnCols}` : '';
    if (!columns || columns.length === 0) {
      return `INSERT INTO ${this.wrapTable(table)} DEFAULT VALUES${returnClause}`;
    }
    const cols = columns.map(c => this.wrapColumn(c)).join(', ');
    const placeholders = columns.map(() => '?').join(', ');
    return `INSERT INTO ${this.wrapTable(table)} (${cols}) VALUES (${placeholders})${returnClause}`;
  }

  /**
   * compile batch insert query for postgresql
   * @param {string} table - table name
   * @param {string[]} columns - column names
   * @param {number} rowCount - number of rows
   * @param {string} [returning='id'] - returning column
   * @returns {string} compiled sql
   */
  compileInsertBatch(table, columns, rowCount, returning = 'id') {
    const returnCols = Array.isArray(returning)
      ? returning.map(c => this.wrapIdentifier(c)).join(', ')
      : (returning ? this.wrapIdentifier(returning) : '');
    const returnClause = returnCols ? ` RETURNING ${returnCols}` : '';
    const cols = columns.map(c => this.wrapColumn(c)).join(', ');
    const rowPlaceholder = `(${columns.map(() => '?').join(', ')})`;
    const placeholders = Array.from({ length: rowCount }, () => rowPlaceholder).join(', ');
    return `INSERT INTO ${this.wrapTable(table)} (${cols}) VALUES ${placeholders}${returnClause}`;
  }



  /**
   * compile column data type for postgresql
   * @param {object|string} col - column schema object or type
   * @returns {string} compiled data type
   */
  compileColumnType(col) {
    const raw = typeof col === 'string' ? col : (col?.type || 'VARCHAR');
    let type = String(raw).toUpperCase();
    if (col && typeof col === 'object' && col.autoIncrement) {
      return (type === 'BIGINT' || type.includes('BIG')) ? 'BIGSERIAL' : 'SERIAL';
    }
    if (type === 'INT') type = 'INTEGER';
    else if (type.startsWith('TINYINT') || type === 'BOOL') type = 'BOOLEAN';
    else if (type === 'DATETIME') type = 'TIMESTAMP';
    else if (type === 'JSON') type = 'JSONB';
    else if (type.startsWith('DECIMAL')) {
      const paren = type.match(/DECIMAL(\(\s*\d+\s*(?:,\s*\d+\s*)?\))/i);
      type = paren ? `NUMERIC${paren[1]}` : 'NUMERIC';
    }
    // enum compiles to varchar on this driver with values enforced by a generated check constraint
    else if (type.startsWith('ENUM')) type = 'VARCHAR(255)';

    if (col && typeof col === 'object' && col.length && !type.includes('(') && (type === 'VARCHAR' || type === 'CHAR' || type === 'DECIMAL' || type === 'NUMERIC')) {
      type += `(${col.length})`;
    }
    return type;
  }

  /**
   * whether postgresql supports transactional schema alterations
   * @returns {boolean}
   */
  get supportsTransactionalSchema() {
    return true;
  }

  /**
   * compile postgresql column definition
   * @param {object} col - column schema object
   * @returns {string} compiled column sql
   */
  compileColumn(col) {
    const type = this.compileColumnType(col);
    if (col.autoIncrement && !col.isCompositePrimary) {
      return `${this.wrapIdentifier(col.name)} ${type} PRIMARY KEY`;
    }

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
   * compile postgresql drop index statement
   * @param {string} table - table name
   * @param {string} indexName - index name
   * @returns {string} compiled sql
   */
  compileDropIndex(table, indexName) {
    return `DROP INDEX IF EXISTS ${this.wrapIdentifier(indexName)};`;
  }

  /**
   * compile postgresql table alteration statements
   * @param {string} tableName - table name
   * @param {object} tb - table builder instance
   * @returns {string[]} array of sql queries to execute
   */
  compileTableAlteration(tableName, tb) {
    const queries = [];
    for (const dropIdx of tb.dropIndexes || []) {
      queries.push(`ALTER TABLE ${this.wrapTable(tableName)} DROP CONSTRAINT IF EXISTS ${this.wrapIdentifier(dropIdx)};`);
      queries.push(this.compileDropIndex(tableName, dropIdx));
    }
    for (const { from, to } of tb.renameColumns || []) {
      queries.push(this.compileRenameColumn(tableName, from, to));
    }
    const clauses = [];
    for (const fkName of tb.dropForeignKeys || []) {
      clauses.push(`DROP CONSTRAINT ${this.wrapIdentifier(fkName)}`);
    }
    for (const col of tb.dropColumnsList || []) {
      clauses.push(`DROP COLUMN ${this.wrapIdentifier(col)}`);
    }
    const directModifies = tb.modifyColumns || [];
    const fluentModifies = tb.columns.filter(c => c.isModify);
    for (const c of [...directModifies, ...fluentModifies]) {
      clauses.push(`ALTER COLUMN ${this.wrapIdentifier(c.name)} TYPE ${this.compileColumnType(c)}`);
      if (c.nullable === false) {
        clauses.push(`ALTER COLUMN ${this.wrapIdentifier(c.name)} SET NOT NULL`);
      } else if (c.nullable === true) {
        clauses.push(`ALTER COLUMN ${this.wrapIdentifier(c.name)} DROP NOT NULL`);
      }
      if (c.default !== undefined && c.default !== null) {
        clauses.push(`ALTER COLUMN ${this.wrapIdentifier(c.name)} SET DEFAULT ${this.formatValue(c.default)}`);
      }
    }
    for (const c of tb.columns.filter(c => !c.isModify)) {
      clauses.push(`ADD COLUMN ${c.toSql(this)}`);
    }
    for (const idx of tb.indexes) {
      const cols = idx.cols.map(c => this.wrapIdentifier(c)).join(',');
      if (idx.type === 'unique') {
        clauses.push(idx.name ? `ADD CONSTRAINT ${this.wrapIdentifier(idx.name)} UNIQUE (${cols})` : `ADD UNIQUE (${cols})`);
      } else if (idx.type === 'primary') {
        clauses.push(idx.name ? `ADD CONSTRAINT ${this.wrapIdentifier(idx.name)} PRIMARY KEY (${cols})` : `ADD PRIMARY KEY (${cols})`);
      }
    }
    for (const fk of tb.foreignKeys) {
      clauses.push(`ADD ${fk.toSql(this)}`);
    }
    if (clauses.length > 0) {
      queries.push(`ALTER TABLE ${this.wrapTable(tableName)} ${clauses.join(', ')};`);
    }
    for (const idx of tb.indexes) {
      if (idx.type === 'index') {
        const cols = idx.cols.map(c => this.wrapIdentifier(c)).join(', ');
        const idxName = idx.name || `idx_${tableName}_${idx.cols.join('_')}`;
        queries.push(`CREATE INDEX IF NOT EXISTS ${this.wrapIdentifier(idxName)} ON ${this.wrapIdentifier(tableName)} (${cols});`);
      }
    }
    return queries;
  }
}