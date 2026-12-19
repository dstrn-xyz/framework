/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import util from 'util';
import path from 'path';
import fs from 'fs';
import CacheBuster from '../views/CacheBuster.js';
import { extractTable, stripTablePrefix } from '../database/SqlInspect.js';
import { redact, isSensitiveKey, safeReadValue } from '../support/Redact.js';
import { projectBasePath } from '../support/BasePath.js';

export default class DiagnosticError extends Error {

  static #MAX_STRING_LEN = 200;
  static #MAX_ARRAY_ITEMS = 20;
  static #MAX_OBJECT_KEYS = 50;
  static #DEFAULT_DEPTH = 2;

  static #redactOptions(hidden) {
    return {
      maxDepth: DiagnosticError.#DEFAULT_DEPTH,
      maxKeys: DiagnosticError.#MAX_OBJECT_KEYS,
      maxArray: DiagnosticError.#MAX_ARRAY_ITEMS,
      hidden,
      overflowMode: 'diagnostic',
      leafPassthrough: true,
      bufferMode: 'passthrough',
      safeRead: true,
      preserveArrayLength: true,
      onError: (err, seen, depth, walkChild) => DiagnosticError.#redactError(err, seen, hidden, depth, walkChild)
    };
  }

  static #redactError(err, seen, hidden, depth, walkChild) {
    let keys;
    try {
      keys = Object.keys(err);
    } catch {
      return err;
    }
    const hasCause = Object.hasOwn(err, 'cause');
    if (keys.length === 0 && !hasCause) return err;

    const msg = safeReadValue(err, 'message');
    const copy = new Error(typeof msg === 'string' ? msg : String(msg ?? ''));
    const name = safeReadValue(err, 'name');
    if (typeof name === 'string' && name) {
      Object.defineProperty(copy, 'name', { value: name, writable: true, enumerable: false, configurable: true });
    }
    const stack = safeReadValue(err, 'stack');
    if (typeof stack === 'string') {
      Object.defineProperty(copy, 'stack', { value: stack, writable: true, enumerable: false, configurable: true });
    }
    if (depth > DiagnosticError.#DEFAULT_DEPTH) return copy;

    if (hasCause) {
      const causeVal = safeReadValue(err, 'cause');
      Object.defineProperty(copy, 'cause', {
        value: walkChild(causeVal, depth + 1),
        writable: true,
        enumerable: false,
        configurable: true
      });
    }

    const limit = Math.min(keys.length, DiagnosticError.#MAX_OBJECT_KEYS);
    for (let i = 0; i < limit; i++) {
      const k = keys[i];
      if (k === 'name' || k === 'message' || k === 'stack' || k === 'cause') continue;
      const v = safeReadValue(err, k);
      copy[k] = isSensitiveKey(k, v, hidden) ? '[REDACTED]' : walkChild(v, depth + 1);
    }
    return copy;
  }

  static #truncateValue(value, hidden = []) {
    if (value === null || value === undefined) return String(value);
    if (typeof value === 'string') {
      return value.length <= DiagnosticError.#MAX_STRING_LEN ? value : `${value.slice(0, 200)}…(${value.length} chars)`;
    }
    if (typeof value !== 'object') {
      return String(value);
    }
    if (value instanceof Date || value instanceof RegExp || Buffer.isBuffer(value)) {
      return util.inspect(value, {
        depth: DiagnosticError.#DEFAULT_DEPTH,
        maxArrayLength: DiagnosticError.#MAX_ARRAY_ITEMS,
        maxStringLength: DiagnosticError.#MAX_STRING_LEN,
        breakLength: 200,
        compact: true,
        sorted: false
      });
    }
    const redacted = redact(value, new WeakSet(), 0, DiagnosticError.#redactOptions(hidden));
    return util.inspect(redacted, {
      depth: DiagnosticError.#DEFAULT_DEPTH,
      maxArrayLength: DiagnosticError.#MAX_ARRAY_ITEMS,
      maxStringLength: DiagnosticError.#MAX_STRING_LEN,
      breakLength: 200,
      compact: true,
      sorted: false
    });
  }
  /**
   * create a diagnostic error
   * @param {string} message - error description
   * @param {object} [options={}] - error metadata
   */
  constructor(message, options = {}) {
    super(message);
    this.name = 'DiagnosticError';
    this.code = 'DF_DIAGNOSTIC';
    this.isDiagnostic = true;
    if (options.for !== undefined) this.for = options.for;
    if ('received' in options) this.received = options.received;
    if (options.expected !== undefined) this.expected = options.expected;
    if (options.tip !== undefined) this.tip = options.tip;
    if (options.at !== undefined) this.at = options.at;
    if (options.cause) this.cause = options.cause;
    if (options.status) this.status = options.status;
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, this.constructor);
    }
  }

  static #isCandidateStackLine(l, projectRoot, projectRootReal) {
    if (!l.startsWith('at ')) return false;
    if (l.includes('node_modules') || l.includes('node:internal') || l.includes('node:events')) return false;
    if (l.includes(`${path.sep}core${path.sep}`) || l.includes('/core/') || l.includes('\\core\\') || l.includes('DiagnosticError.js')) return false;
    return l.includes(projectRoot)
      || l.includes(projectRootReal)
      || l.includes('/app/')
      || l.includes('/controllers/')
      || l.includes('/models/')
      || l.includes('/routes/')
      || l.includes('/jobs/')
      || l.includes('/storage/framework/hot/')
      || l.includes('storage/framework/hot/')
      || l.includes('.hot.')
      || l.includes('view:///');
  }

  static #normalizeStackLoc(rawLoc, projectRoot, projectRootReal) {
    let loc = rawLoc.replace(/^file:\/\//, '').replace(/\?[^:]+/, '');
    const viewMatch = loc.match(/^view:\/\/\/([^:]+)\.d(?::(\d+))?(?::(\d+))?/);
    if (viewMatch) {
      const vPath = `views/${viewMatch[1].replace(/\./g, '/')}.d`;
      const line = viewMatch[2] ? `:${viewMatch[2]}` : '';
      const col = viewMatch[3] ? `:${viewMatch[3]}` : '';
      return `${vPath}${line}${col}`;
    }
    loc = CacheBuster.resolve(loc, projectRoot);
    if (loc.startsWith(projectRoot + path.sep)) {
      return loc.slice(projectRoot.length + 1);
    }
    if (loc.startsWith(projectRootReal + path.sep)) {
      return loc.slice(projectRootReal.length + 1);
    }
    return loc;
  }

  /**
   * build the diagnostic thrown when a guarded property is assigned to
   * @param {'request'|'app'} scope
   * @param {string} prop
   * @returns {DiagnosticError}
   */
  static readonly(scope, prop) {
    const prefix = scope === 'request' ? 'req' : 'app';
    return new DiagnosticError(
      `cannot overwrite readonly ${scope} property "${prop}"`,
      {
        for: `${prefix}.${prop}`,
        received: prop,
        expected: 'read access only',
        tip: `read ${prefix}.${prop} instead of assigning to it`
      }
    );
  }

  /**
   * extract user application callsite from error stack trace
   * @param {string|string[]} stack - error stack trace
   * @returns {string|null} callsite location
   */
  static findCallSite(stack) {
    if (!stack) return null;
    const lines = typeof stack === 'string' ? stack.split('\n') : stack;
    const projectRoot = projectBasePath();
    let projectRootReal = projectRoot;
    try {
      projectRootReal = fs.realpathSync(projectRoot);
    } catch {}

    for (const line of lines) {
      const l = line.trim();
      if (!this.#isCandidateStackLine(l, projectRoot, projectRootReal)) continue;

      const parenMatch = l.match(/^at\s+(?:async\s+)?(.+?)\s+\((.+)\)$/);
      if (parenMatch) {
        let fnName = parenMatch[1].replace(/^async\s+/, '').replace(/\bProxy\./, '');
        let loc = this.#normalizeStackLoc(parenMatch[2], projectRoot, projectRootReal);
        if (fnName.startsWith('file://') || fnName.startsWith('/') || fnName.startsWith(projectRoot)) {
          return loc;
        }
        return `${loc} (${fnName})`;
      }

      const simpleMatch = l.match(/^at\s+(?:async\s+)?(.+)$/);
      if (simpleMatch) {
        return this.#normalizeStackLoc(simpleMatch[1], projectRoot, projectRootReal);
      }
    }
    return null;
  }

  /**
   * render formatted diagnostic error lines for terminal output
   * @param {Error} err - error instance
   * @param {string[]} [hidden=[]] - keys to redact
   * @returns {string[]|null} formatted lines
   */
  static render(err, hidden = []) {
    if (!err || !err.isDiagnostic) return null;
    const lines = [];
    if (err.for !== undefined && err.for !== null && err.for !== '') {
      lines.push(`    for: ${err.for}`);
    }
    if ('received' in err) {
      lines.push(`    received: ${DiagnosticError.#truncateValue(err.received, hidden)}`);
    }
    if (err.expected !== undefined && err.expected !== null && err.expected !== '') {
      let expStr;
      if (err.expected instanceof RegExp) expStr = err.expected.toString();
      else if (typeof err.expected === 'string') expStr = err.expected;
      else expStr = DiagnosticError.#truncateValue(err.expected, hidden);
      lines.push(`    expected: ${expStr}`);
    }
    if (err.tip) lines.push(`    tip: ${err.tip}`);
    if (err.at) lines.push(`    at: ${err.at}`);
    return lines.length ? lines : null;
  }

  /**
   * convert low level database error into rich diagnostic error
   * @param {Error} err - database driver error
   * @param {object} [context={}] - query execution context
   * @returns {DiagnosticError|Error}
   */
  static fromDatabaseError(err, context = {}) {
    if (!err) return err;
    if (err.isDiagnostic) return err;

    const msg = err.sqlMessage || err.message || 'database error';
    const code = err.code || '';
    const sql = context.sql || err.sql || '';
    const params = context.params || err.values;

    let table = context.table;
    if (!table && sql) {
      table = extractTable(sql);
    }

    let target;
    let received;
    let expected;
    let tip;

    const unknownCol = msg.match(/Unknown column '([^']+)'/i) || msg.match(/column "([^"]+)" of relation "[^"]+" does not exist/i) || msg.match(/column "([^"]+)" does not exist/i) || msg.match(/no such column:\s*([\w.]+)/i);
    const tableMatch = msg.match(/Table '([^']+)' doesn't exist/i) || msg.match(/relation "([^"]+)" does not exist/i) || msg.match(/no such table:\s*(\w+)/i);
    const dupMatch = msg.match(/Duplicate entry '([^']*)' for key '([^']*)'/i) || msg.match(/duplicate key value violates unique constraint "([^"]*)"/i) || msg.match(/UNIQUE constraint failed:\s*([\w.]+)/i);
    const nullMatch = msg.match(/Column '([^']+)' cannot be null/i) || msg.match(/null value in column "([^"]+)"/i) || msg.match(/NOT NULL constraint failed:\s*([\w.]+)/i);
    const defMatch = msg.match(/Field '([^']+)' doesn't have a default value/i);
    const lenMatch = msg.match(/Data too long for column '([^']+)'/i) || msg.match(/value too long for type/i);
    const isFkDeleteError = code === 'ER_ROW_IS_REFERENCED_2' || code === 'ER_ROW_IS_REFERENCED' || /cannot delete or update a parent row/i.test(msg);
    const isFkError = code === 'ER_NO_REFERENCED_ROW_2' || code === 'ER_NO_REFERENCED_ROW' || code === '23503' || /foreign key constraint fails/i.test(msg) || /violates foreign key constraint/i.test(msg) || /FOREIGN KEY constraint failed/i.test(msg);

    if (unknownCol || code === 'ER_BAD_FIELD_ERROR' || code === '42703') {
      const col = stripTablePrefix(unknownCol ? unknownCol[1] : 'column', table);
      target = table ? `${table}.${col}` : col;
      if (context.received !== undefined) {
        received = context.received;
      } else if (params && params.length > 0) {
        received = params.length === 1 ? params[0] : params;
      } else if (sql) {
        received = sql;
      } else {
        received = col;
      }
      expected = `a column that exists in table ${table ? `"${table}"` : 'schema'}`;
      tip = `table ${table ? `"${table}"` : 'schema'} does not have column "${col}"; check migrations, schema, or model definition`;
    } else if (tableMatch || code === 'ER_NO_SUCH_TABLE' || code === '42P01') {
      const fullTable = tableMatch ? tableMatch[1] : (table || 'table');
      const tblName = fullTable.includes('.') ? fullTable.split('.').pop() : fullTable;
      target = tblName;
      received = context.received !== undefined ? context.received : (sql || tblName);
      expected = 'a table that exists in database';
      tip = `run migrations with "dstrn migrate" to create table "${tblName}"`;
    } else if (dupMatch || code === 'ER_DUP_ENTRY' || code === '23505' || code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY') {
      const keyName = stripTablePrefix(dupMatch ? (dupMatch[2] || dupMatch[1]) : 'unique_constraint', table);
      const dupVal = dupMatch && dupMatch[2] ? dupMatch[1] : (params && params.length === 1 ? params[0] : undefined);
      target = table ? `${table}.${keyName}` : keyName;
      received = dupVal;
      expected = `a unique value for ${table ? `table "${table}" column ` : ''}${keyName}`;
      tip = `duplicate value ${dupVal !== undefined ? `"${dupVal}" ` : ''}violates unique constraint on "${keyName}"`;
    } else if (isFkDeleteError) {
      target = table ? `${table}.foreign_key` : 'foreign_key';
      received = params && params.length > 0 ? (params.length === 1 ? params[0] : params) : undefined;
      expected = 'no child records referencing this row before deleting';
      tip = 'cannot delete or update parent row while dependent child records exist';
    } else if (isFkError) {
      target = table ? `${table}.foreign_key` : 'foreign_key';
      received = params && params.length > 0 ? (params.length === 1 ? params[0] : params) : undefined;
      expected = 'referenced parent row to exist';
      tip = 'foreign key constraint failed; ensure the referenced parent record exists';
    } else if (nullMatch || code === 'ER_BAD_NULL_ERROR' || code === '23502' || code === 'SQLITE_CONSTRAINT_NOTNULL') {
      const col = stripTablePrefix(nullMatch ? nullMatch[1] : 'column', table);
      target = table ? `${table}.${col}` : col;
      received = null;
      expected = `a non null value for column "${col}"`;
      tip = `column "${col}" in table ${table ? `"${table}"` : 'schema'} cannot be null; provide a value or make it nullable in migration`;
    } else if (defMatch || code === 'ER_NO_DEFAULT_FOR_FIELD') {
      const col = defMatch ? defMatch[1] : 'field';
      target = table ? `${table}.${col}` : col;
      received = undefined;
      expected = `a value for required column "${col}"`;
      tip = `column "${col}" in table ${table ? `"${table}"` : 'schema'} is required and has no default value; provide a value or define defaultTo() in migration`;
    } else if (lenMatch || code === 'ER_DATA_TOO_LONG' || code === '22001') {
      const col = lenMatch ? lenMatch[1] : 'column';
      target = table ? `${table}.${col}` : col;
      received = params && params.length > 0 ? (params.length === 1 ? params[0] : params) : undefined;
      expected = 'value within maximum column length';
      tip = `data exceeds maximum column length for "${col}" defined in migration schema`;
    } else if (code === 'ER_PARSE_ERROR' || code === '42601' || /syntax error/i.test(msg) || /You have an error in your SQL syntax/i.test(msg)) {
      target = table ? `${table} query` : 'sql';
      received = sql || undefined;
      expected = 'valid SQL query syntax';
      tip = 'check SQL query syntax and parameter bindings';
    } else if (code === 'ECONNREFUSED' || code === 'ER_ACCESS_DENIED_ERROR' || code === '28P01' || /Access denied for user/i.test(msg) || /password authentication failed/i.test(msg) || /connect ECONNREFUSED/i.test(msg)) {
      target = 'database_connection';
      received = context.connection || err.address || undefined;
      expected = 'valid database credentials and running database server';
      tip = 'verify DB_HOST, DB_USER, DB_PASS, and DB_NAME in .env';
    } else if (/Bind parameters must not contain undefined/i.test(msg)) {
      target = table ? `${table} bindings` : 'query bindings';
      received = params;
      expected = 'defined values or null for SQL NULL (not undefined)';
      tip = 'query parameter binding received undefined; pass null explicitly or check variable definitions';
    } else {
      target = table ? `${table} query` : 'query';
      received = params && params.length > 0 ? params : (sql || undefined);
      tip = 'verify database query and table schema';
    }

    const callSite = context.at || DiagnosticError.findCallSite(context.callerStack) || DiagnosticError.findCallSite(err.stack) || DiagnosticError.findCallSite((new Error()).stack);
    const diag = new DiagnosticError(msg, {
      for: target,
      received,
      expected,
      tip,
      at: callSite || undefined,
      cause: err
    });

    if (context.callerStack) diag.callerStack = context.callerStack;
    else if (err.stack) diag.callerStack = err.stack;

    if (code) diag.code = code;
    if (err.errno) diag.errno = err.errno;
    if (err.sqlState) diag.sqlState = err.sqlState;
    if (sql) diag.sql = sql;
    if (params) diag.params = params;
    if (table) diag.table = table;

    return diag;
  }

  /**
   * format value for diagnostic display
   * @param {*} value - value to format
   * @param {string[]} [hidden=[]] - keys to redact
   * @returns {string} formatted value
   */
  static formatValue(value, hidden = []) {
    return DiagnosticError.#truncateValue(value, hidden);
  }
}