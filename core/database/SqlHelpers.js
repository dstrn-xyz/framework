/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import DiagnosticError from '../diagnostics/DiagnosticError.js';
import Hash from '../support/Hash.js';
import app from '../facades/app.js';
import { parseTableAlias } from './SqlInspect.js';
import { getModelClassOps } from './ModelState.js';

const ALLOWED_SQL_FUNCTIONS = new Set([
  'CURRENT_TIMESTAMP',
  'CURRENT_DATE',
  'CURRENT_TIME',
  'NOW()',
  'UUID()',
  'UUID_SHORT()',
  'UNIX_TIMESTAMP()',
  'UTC_TIMESTAMP()',
  'UTC_DATE()',
  'UTC_TIME()',
  'RAND()',
  'NULL',
  'TRUE',
  'FALSE',
  'DEFAULT',
]);
const SQL_RAW_SYMBOL = Symbol.for('dframework.sqlRaw');

/**
 * wrap a value as a raw sql expression, bypassing escaping
 * only use for framework controlled values, never user input
 * @param {string} expr - raw sql expression
 * @returns {{ [SQL_RAW_SYMBOL]: true, value: string }}
 */
export function raw(expr) {
  const normalized = String(expr).trim().toUpperCase();
  if (!ALLOWED_SQL_FUNCTIONS.has(normalized)) {
    throw new DiagnosticError(
      `sql raw expression is not in the allow list`,
      {
        for: 'expr',
        received: expr,
        expected: Array.from(ALLOWED_SQL_FUNCTIONS).join(', '),
      }
    );
  }
  return { [SQL_RAW_SYMBOL]: true, value: normalized };
}

/**
 * securely escape an identifier like a column or table name
 * @param {string} id - identifier name
 * @param {object} [grammar=null] - optional query grammar instance
 * @returns {string} escaped identifier
 */
export function escapeIdentifier(id, grammar = null) {
  if (id === '*') return '*';
  if (grammar && typeof grammar.wrapIdentifier === 'function') {
    return grammar.wrapIdentifier(id);
  }
  if (!grammar) {
    try {
      const g = app('database')?.grammar || app('db')?.grammar;
      if (g && typeof g.wrapIdentifier === 'function') {
        return g.wrapIdentifier(id);
      }
    } catch { }
  }
  return '`' + String(id).replace(/`/g, '``') + '`';
}

/**
 * sanitize a column name to prevent sql injection in dynamic identifiers
 * @param {string} col - column name
 * @returns {string} sanitized column name
 */
export const sanitizeColumn = (col) => {
  const str = String(col);
  const parts = str.split('.');
  if (parts.length > 2) {
    throw new DiagnosticError(
      `only table.column form is supported`,
      {
        for: 'col',
        received: str,
        expected: '"column" or "table.column" form',
        tip: 'deeply qualified column references like a.b.c are not supported; split into separate calls'
      }
    );
  }
  if (parts.length === 2) {
    return parts.map(part => part.replace(/[^a-zA-Z0-9_]/g, '')).join('.');
  }
  return str.replace(/[^a-zA-Z0-9_]/g, '');
};

/**
 * sanitize a table name to prevent sql injection in dynamic identifiers
 * @param {string} name - table name
 * @returns {string} sanitized table name
 */
export const sanitizeTable = (name) => {
  if (typeof name !== 'string' || name.length === 0) {
    throw new DiagnosticError(
      `table name must be a non empty string`,
      {
        for: 'name',
        received: name,
        expected: 'a non empty string',
        tip: 'pass a table name like "users" or read from Model.tableName()'
      }
    );
  }
  const out = name.replace(/[^a-zA-Z0-9_]/g, '');
  if (out.length === 0) {
    throw new DiagnosticError(
      `invalid table name`,
      {
        for: 'name',
        received: name,
        expected: 'letters, digits, or underscores',
        tip: 'table names cannot contain only special characters; use a real identifier'
      }
    );
  }
  return out;
};

/**
 * validate column, table, or index identifier
 * @param {string} id - identifier name
 * @param {string} [fieldName='identifier'] - field descriptor for error reporting
 * @returns {string} validated identifier
 */
export function validateIdentifier(id, fieldName = 'identifier') {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_]+$/.test(id)) {
    throw new DiagnosticError(
      `invalid ${fieldName} '${id}'`,
      {
        for: fieldName,
        received: id,
        expected: 'alphanumeric characters and underscores only',
        tip: `${fieldName} may only contain letters, numbers, and underscores`
      }
    );
  }
  return id;
}

/**
 * escape a table name, supporting optional alias
 * @param {string} table - table name (can include alias like "table as alias")
 * @param {Function} [wrap=escapeIdentifier] - identifier wrapping function
 * @returns {string} escaped table name
 */
export function escapeTable(table, wrap = escapeIdentifier) {
  const { tableName, schema, alias } = parseTableAlias(table);
  const tableExpr = schema ? `${wrap(schema)}.${wrap(tableName)}` : wrap(tableName);
  return alias ? `${tableExpr} AS ${wrap(alias)}` : tableExpr;
}

/**
 * escape a column name, supporting table.column form, aliases, and '*' wildcard
 * @param {string} col - column name or table.column (with optional alias)
 * @param {Function} [wrap=escapeIdentifier] - identifier wrapping function
 * @returns {string} escaped column expression
 */
export function escapeColumn(col, wrap = escapeIdentifier) {
  const str = String(col).trim();
  if (str === '*') return '*';

  const asMatch = str.match(/^(.+?)\s+(?:as\s+)?([a-zA-Z0-9_]+)$/i);
  if (asMatch) {
    const colExpr = asMatch[1].trim();
    const alias = asMatch[2].trim();
    return `${escapeColumn(colExpr, wrap)} AS ${wrap(alias)}`;
  }

  const parts = str.split('.');
  if (parts.length > 2) {
    throw new DiagnosticError(
      'only table.column form is supported',
      {
        for: 'col',
        received: str,
        expected: '"column" or "table.column" form',
        tip: 'deeply qualified column references like a.b.c are not supported; split into separate calls'
      }
    );
  }
  if (parts.length === 2) {
    const table = parts[0].replace(/[^a-zA-Z0-9_]/g, '');
    if (parts[1].trim() === '*') return `${wrap(table)}.*`;
    const column = parts[1].replace(/[^a-zA-Z0-9_]/g, '');
    return `${wrap(table)}.${wrap(column)}`;
  }
  return wrap(str.replace(/[^a-zA-Z0-9_]/g, ''));
}

/**
 * wrap a column using grammar or fallback to escapeColumn
 * @param {string} val - column name
 * @param {object} [grammar=null] - query grammar instance
 * @returns {string} wrapped column
 */
export function wrapColumn(val, grammar = null) {
  if (grammar && typeof grammar.wrapColumn === 'function') {
    return grammar.wrapColumn(val);
  }
  return escapeColumn(val);
}

/**
 * wrap a table using grammar or fallback to escapeTable
 * @param {string} val - table name
 * @param {object} [grammar=null] - query grammar instance
 * @returns {string} wrapped table
 */
export function wrapTable(val, grammar = null) {
  if (grammar && typeof grammar.wrapTable === 'function') {
    return grammar.wrapTable(val);
  }
  return escapeTable(val);
}

/**
 * format a value for use in a raw sql query
 * string values are always escaped, sql functions require raw() wrapper
 * @param {*} val - value to format
 * @param {boolean} [booleanKeyword=false] - whether to format booleans as TRUE/FALSE instead of 1/0
 * @param {boolean} [isAnsi=false] - whether to use standard ansi sql string escaping
 * @returns {string} safely formatted string
 */
export function sqlValue(val, booleanKeyword = false, isAnsi = false) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'object' && val[SQL_RAW_SYMBOL] === true) return val.value;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) {
      throw new DiagnosticError(
        'cannot use a non finite number as a sql value',
        {
          for: 'default',
          received: String(val),
          expected: 'a finite number or null',
          tip: 'pass a finite default value or omit the default'
        }
      );
    }
    return String(val);
  }
  if (typeof val === 'boolean') return booleanKeyword ? (val ? 'TRUE' : 'FALSE') : (val ? '1' : '0');
  const str = typeof val === 'string' ? val : String(val);
  if (isAnsi) {
    return `'${str.replace(/'/g, "''")}'`;
  }
  const escaped = str
    .replace(/\\/g, '\\\\')
    .replace(/\0/g, '\\0')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/[\b]/g, '\\b')
    .replace(/\x1a/g, '\\Z')
    .replace(/'/g, "''");
  return `'${escaped}'`;
}

/**
 * build insert sql and parameter array from grammar and data
 * @param {object} grammar - query grammar instance
 * @param {string} table - table name
 * @param {object} data - column values
 * @param {string} [pkCol=null] - primary key column name
 * @returns {{ sql: string, params: Array, sanitizedTable: string }}
 */
export function buildInsertQuery(grammar, table, data, pkCol = null) {
  const sanitizedTable = sanitizeTable(table);
  const keys = Object.keys(data || {});
  const sql = grammar.compileInsert(sanitizedTable, keys, pkCol);
  const params = keys.map(k => data[k]);
  return { sql, params, sanitizedTable };
}

/**
 * resolve insert identifier from returned row
 * @param {object} row - returned row object
 * @param {string|null} [pkCol=null] - primary key column name
 * @returns {number|string} resolved insert id
 */
export function resolveInsertId(row, pkCol = null) {
  if (!row || typeof row !== 'object') return 0;
  if (row.insertId !== undefined && row.insertId !== null) {
    if (typeof row.insertId !== 'number' || row.insertId > 0) {
      return row.insertId;
    }
  }
  const target = Array.isArray(row)
    ? row[0]
    : (Array.isArray(row.rows) ? row.rows[0] : row);
  if (!target || typeof target !== 'object') return 0;
  let rawId;
  if (pkCol && target[pkCol] !== undefined) {
    rawId = target[pkCol];
  } else if (target.id !== undefined) {
    rawId = target.id;
  } else if (Object.keys(target).length === 1) {
    rawId = Object.values(target)[0];
  }
  if (rawId === undefined || rawId === null) return 0;
  if (typeof rawId === 'bigint') return rawId;
  if (typeof rawId === 'string') {
    if (isNaN(Number(rawId))) return rawId;
    // integer strings beyond the safe range keep their exact text form instead of losing precision through Number
    if (/^[+-]?\d+$/.test(rawId.trim()) && !Number.isSafeInteger(Number(rawId))) return rawId;
  }
  const num = Number(rawId);
  return isNaN(num) ? rawId : num;
}

/**
 * compute deterministic parameter cache key
 * @param {Array} params - query parameter values
 * @returns {string} parameter hash string
 */
export function hashParams(params) {
  if (!params || params.length === 0) return '0';
  let out = '';
  for (let i = 0; i < params.length; i++) {
    const v = params[i];
    let chunk;
    if (v === null || v === undefined) {
      chunk = 'n';
    } else if (typeof v === 'string') {
      chunk = v.length > 64 ? `s:${Hash.cyrb53(v)}` : `s:${v}`;
    } else if (typeof v === 'number') {
      chunk = `num:${v}`;
    } else if (typeof v === 'boolean') {
      chunk = `b:${v ? '1' : '0'}`;
    } else if (typeof v === 'bigint') {
      chunk = `bi:${v}`;
    } else if (v instanceof Date) {
      chunk = `d:${isNaN(v.getTime()) ? 'inv' : v.toISOString()}`;
    } else if (Buffer.isBuffer(v) || v instanceof Uint8Array) {
      const buf = Buffer.isBuffer(v) ? v : Buffer.from(v.buffer, v.byteOffset, v.byteLength);
      chunk = `buf:${v.length}:${Hash.cyrb53(buf.toString('binary'))}`;
    } else if (Array.isArray(v)) {
      chunk = `arr:${hashParams(v)}`;
    } else if (typeof v === 'object') {
      try {
        chunk = `obj:${Hash.cyrb53(JSON.stringify(v))}`;
      } catch {
        chunk = `obj:${Object.keys(v).length}`;
      }
    } else {
      chunk = 'o';
    }
    out += chunk + '|';
  }
  return Hash.cyrb53(out) + `:${params.length}`;
}

/**
 * resolve timestamp value formatted according to model cast rules
 * @param {object} modelClass - model class or constructor
 * @param {Date} [date=new Date()] - timestamp date instance
 * @param {string} [column=updated_at] - timestamp column whose cast rule formats the value
 * @returns {Date|string|number} formatted timestamp value
 */
export function resolveTimestampValue(modelClass, date = new Date(), column = 'updated_at') {
  const casts = typeof modelClass?.getCasts === 'function' ? modelClass.getCasts() : null;
  const castType = casts?.[column];
  const uncastValue = getModelClassOps(modelClass)?.uncastValue;
  if (castType && typeof uncastValue === 'function') {
    return uncastValue(modelClass, date, castType);
  }
  return date;
}

/**
 * uncast a data object for persistence using the model cast rules
 * @param {object} modelClass - model class or constructor
 * @param {object} data - column values
 * @param {object} [casts] - cast map override
 * @returns {object} uncast column values
 */
export function uncastData(modelClass, data, casts) {
  if (!data) return data;
  const resolvedCasts = casts ?? (typeof modelClass?.getCasts === 'function' ? modelClass.getCasts() : null);
  const uncastValue = getModelClassOps(modelClass)?.uncastValue;
  const result = { ...data };
  for (const key of Object.keys(result)) {
    const castType = resolvedCasts?.[key];
    if (castType && typeof uncastValue === 'function') {
      result[key] = uncastValue(modelClass, result[key], castType);
    } else if (result[key] !== null && typeof result[key] === 'object' && !(result[key] instanceof Date) && !Buffer.isBuffer(result[key]) && !(result[key] instanceof Uint8Array)) {
      result[key] = JSON.stringify(result[key]);
    }
  }
  return result;
}

/**
 * group raw index inspection rows into structured index definitions
 * @param {Array<object>} rows - raw index inspection rows
 * @param {object} [fields={}] - property name overrides
 * @returns {Array<{ name: string, unique: boolean, primary: boolean, columns: string[] }>}
 */
export function groupIndexColumns(rows, fields = {}) {
  const keyProp = fields.key || 'Key_name';
  const colProp = fields.column || 'Column_name';
  const nonUniqueProp = fields.nonUnique || 'Non_unique';
  const byKey = new Map();
  for (const row of rows || []) {
    const key = row[keyProp];
    if (!key) continue;
    if (!byKey.has(key)) {
      const isNonUnique = row[nonUniqueProp];
      byKey.set(key, {
        name: key,
        unique: isNonUnique !== undefined ? !isNonUnique : false,
        primary: key === 'PRIMARY',
        columns: []
      });
    }
    const col = row[colProp];
    if (col) {
      byKey.get(key).columns.push(String(col).toLowerCase());
    }
  }
  return Array.from(byKey.values());
}

export default {
  escapeIdentifier,
  escapeColumn,
  escapeTable,
  sqlValue,
  sanitizeColumn,
  sanitizeTable,
  validateIdentifier,
  raw,
  wrapColumn,
  wrapTable,
  buildInsertQuery,
  resolveInsertId,
  hashParams,
  resolveTimestampValue,
  uncastData,
  groupIndexColumns
};