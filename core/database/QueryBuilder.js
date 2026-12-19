/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Hash from '../support/Hash.js';
import Config from '../support/Config.js';
import app from '../facades/app.js';
import { sanitizeColumn, sanitizeTable, escapeIdentifier, wrapColumn, wrapTable } from './SqlHelpers.js';
import { parseTableAlias, normalizePrimaryKey, primaryKeyColumn } from './SqlInspect.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import Paginator from './Paginator.js';
import RequestContext from '../http/RequestContext.js';
import Grammar from './Grammar.js';
import { getDbVerifiedTables, SYM_TABLE_QUERY_STATE } from './ModelState.js';

const SYM_HASH_VALUE = Symbol('hashValue');

let defaultGrammar = null;
function getDefaultGrammar() {
  return (defaultGrammar ??= new Grammar());
}

function resolveDefaultHashFields() {
  const configured = Config.get('app.hashFields');
  if (Array.isArray(configured)) return configured;
  return ['password'];
}

const ALLOWED_OPERATORS = new Set(['=', '<', '>', '<=', '>=', '<>', '!=', 'LIKE', 'NOT LIKE', 'IN', 'NOT IN', 'IS', 'IS NOT', 'LIKE BINARY', 'BETWEEN', 'NOT BETWEEN']);
const BCRYPT_HASH_PATTERN = /^\$2[abyx]?\$\d{2}\$[./A-Za-z0-9]{53}$/;

const NULLABLE_OPERATORS = new Set(['=', '!=', '<>', 'IS', 'IS NOT']);

function normalizeOperator(operator) {
  const upper = String(operator).toUpperCase();
  if (!ALLOWED_OPERATORS.has(upper)) {
    throw new DiagnosticError(
      `unknown operator "${operator}"`,
      {
        for: 'where.operator',
        received: operator,
        expected: Array.from(ALLOWED_OPERATORS).join(', '),
        tip: 'use one of the supported comparison operators'
      }
    );
  }
  return upper;
}

function assertNullableOperator(operator, context) {
  const upper = String(operator).toUpperCase();
  if (!NULLABLE_OPERATORS.has(upper)) {
    throw new DiagnosticError(
      `operator "${operator}" cannot be used with null`,
      {
        for: context,
        received: operator,
        expected: '=, !=, <>, IS, IS NOT when the value is null',
        tip: 'comparing with null using = or != compiles to IS NULL or IS NOT NULL'
      }
    );
  }
  return upper;
}

function parseMathAmount(amount, opName) {
  let parsed = null;
  if (typeof amount === 'number') parsed = amount;
  else if (typeof amount === 'string' && amount.trim() !== '') parsed = Number(amount.trim());
  if (parsed === null || !Number.isFinite(parsed)) {
    throw new DiagnosticError(
      `${opName}() expects a finite number`,
      {
        for: opName,
        received: amount,
        expected: 'a finite number or numeric string',
        tip: `pass a numeric amount like .${opName}(5)`
      }
    );
  }
  return parsed;
}

function shiftBinaryArgs(argsLength, operator, value, defaultOp = '=') {
  if (argsLength === 2) {
    return [defaultOp, operator];
  }
  return [operator, value];
}

function joinClauses(clauses) {
  return clauses.map((c, i) => i ? `${c.boolean} ${c.sql}` : c.sql).join(' ');
}

/**
 * create a query builder bound to a database instance
 * @param {DB} db - database connection
 * @returns {{ table: (name: string) => TableQuery, raw: (sql: string, params?: Array) => Promise<Array<object>> }}
 */
export default function makeQueryBuilder(db) {
  return {
    /**
     * start a table scoped query builder
     * @param {string} name - table name
     * @returns {TableQuery}
     */
    table(name) {
      return new TableQuery(db, name);
    },
    /**
     * execute a raw parameterized query via the bound db
     * @param {string} sql - sql with ? placeholders
     * @param {Array} [params=[]] - parameter bindings
     * @returns {Promise<Array<object>>} result rows
     */
    async raw(sql, params = []) {
      return db.query(sql, params);
    }
  };
}

/**
 * represents an advanced join clause with multi condition ON and WHERE expressions
 */
class JoinClause {
  #type;
  #grammar;
  #table;
  #clauses;
  #params;

  /**
   * create join clause instance
   * @param {string} type - join type
   * @param {string} table - table name
   * @param {object} [grammar=null] - query grammar instance
   */
  constructor(type, table, grammar = null) {
    this.#type = type;
    this.#grammar = grammar;
    this.#table = wrapTable(table, grammar);
    this.#clauses = [];
    this.#params = [];
  }

  #wrapColumn(col) {
    return wrapColumn(col, this.#grammar);
  }

  /**
   * add an on condition to join clause
   * @param {string} first - first column
   * @param {string} operator - comparison operator
   * @param {string} [second] - second column
   * @returns {JoinClause}
   */
  on(first, operator, second) {
    return this.#addOn('AND', first, operator, second, arguments.length);
  }

  /**
   * add an or on condition to join clause
   * @param {string} first - first column
   * @param {string} operator - comparison operator
   * @param {string} [second] - second column
   * @returns {JoinClause}
   */
  orOn(first, operator, second) {
    return this.#addOn('OR', first, operator, second, arguments.length);
  }

  /**
   * add a where condition to join clause
   * @param {string} column - column name
   * @param {*} operator - operator or value
   * @param {*} [value] - comparison value
   * @returns {JoinClause}
   */
  where(column, operator, value) {
    return this.#addWhere('AND', column, operator, value, arguments.length);
  }

  /**
   * add an or where condition to join clause
   * @param {string} column - column name
   * @param {*} operator - operator or value
   * @param {*} [value] - comparison value
   * @returns {JoinClause}
   */
  orWhere(column, operator, value) {
    return this.#addWhere('OR', column, operator, value, arguments.length);
  }

  /**
   * add a where null condition to join clause
   * @param {string} column - column name
   * @returns {JoinClause}
   */
  whereNull(column) {
    return this.#addWhereNull('AND', column, false);
  }

  /**
   * add an or where null condition to join clause
   * @param {string} column - column name
   * @returns {JoinClause}
   */
  orWhereNull(column) {
    return this.#addWhereNull('OR', column, false);
  }

  /**
   * add a where not null condition to join clause
   * @param {string} column - column name
   * @returns {JoinClause}
   */
  whereNotNull(column) {
    return this.#addWhereNull('AND', column, true);
  }

  /**
   * add an or where not null condition to join clause
   * @param {string} column - column name
   * @returns {JoinClause}
   */
  orWhereNotNull(column) {
    return this.#addWhereNull('OR', column, true);
  }

  #addWhereNull(boolean, column, not) {
    this.#clauses.push({ boolean, sql: `${this.#wrapColumn(column)} IS ${not ? 'NOT ' : ''}NULL` });
    return this;
  }

  #addOn(boolean, first, operator, second, argsLength) {
    [operator, second] = shiftBinaryArgs(argsLength, operator, second);
    const op = normalizeOperator(operator);
    this.#clauses.push({
      boolean,
      sql: `${this.#wrapColumn(first)} ${op} ${this.#wrapColumn(second)}`
    });
    return this;
  }

  #addWhere(boolean, column, operator, value, argsLength) {
    [operator, value] = shiftBinaryArgs(argsLength, operator, value);
    if (value === undefined) {
      throw new DiagnosticError(
        `join where clause for "${column}" received undefined value`,
        {
          for: 'JoinClause.where',
          received: undefined,
          expected: 'a defined value or null',
          tip: 'pass null explicitly for IS NULL comparisons or check variable definitions'
        }
      );
    }
    const op = normalizeOperator(operator);
    if (value === null) {
      assertNullableOperator(op, 'JoinClause.where');
      this.#clauses.push({
        boolean,
        sql: `${this.#wrapColumn(column)} ${op === '!=' || op === '<>' || op === 'IS NOT' ? 'IS NOT' : 'IS'} NULL`
      });
    } else {
      this.#clauses.push({
        boolean,
        sql: `${this.#wrapColumn(column)} ${op} ?`
      });
      this.#params.push(value);
    }
    return this;
  }

  /**
   * compile join clause to sql and parameter bindings
   * @returns {{ sql: string, params: Array }}
   */
  compile() {
    if (!this.#clauses.length) return { sql: '', params: [] };
    return {
      sql: `${this.#type} ${this.#table} ON ${joinClauses(this.#clauses)}`,
      params: this.#params
    };
  }
}

/** table scoped query builder with autohashing for sensitive fields */
class TableQuery {
  #state;

  get [SYM_TABLE_QUERY_STATE]() {
    return #state in this ? this.#state : undefined;
  }

  set [SYM_TABLE_QUERY_STATE](value) {
    this.#state = value;
  }

  /**
   * @param {DB} db - database connection
   * @param {string} table - table name
   * @param {string[]} [hashFields] - fields autohashed on insert/update
   */
  constructor(db, table, hashFields = null) {
    this.db = db;
    this.table = table;
    this.hashFields = hashFields || resolveDefaultHashFields();
    this.#state = {
      selects: ['*'],
      rawSelects: [],
      wheres: [],
      groups: [],
      havings: [],
      orders: [],
      limit: null,
      offset: null,
      distinct: false,
      joins: []
    };
  }

  /**
   * set or override target table
   * @param {string} table - table name
   * @returns {TableQuery} chainable
   */
  from(table) {
    this.table = table;
    return this;
  }

  /**
   * awaits the query results when the builder is awaited directly
   * @param {(rows: Array<object>) => any} [onFulfilled]
   * @param {(err: Error) => any} [onRejected]
   * @returns {Promise<Array<object>>}
   */
  then(onFulfilled, onRejected) {
    return this.get().then(onFulfilled, onRejected);
  }

  /**
   * async iteration over the executed query rows
   * @yields {object}
   */
  async *[Symbol.asyncIterator]() {
    const rows = await this.get();
    for (const row of rows) yield row;
  }

  /**
   * set the columns to select (defaults to * when called with no args)
   * @param {string[]} columns - column names
   * @returns {TableQuery} chainable
   */
  select(...columns) {
    this.#state.selects = columns.flat();
    return this;
  }

  /**
   * append a raw sql expression to the select clause
   * @param {string} expression - raw sql fragment (e.g. `COUNT(id) as total`)
   * @param {Array} [bindings=[]] - parameter bindings for the expression
   * @returns {TableQuery} chainable
   */
  selectRaw(expression, bindings = []) {
    if (this.#state.selects.length === 1 && this.#state.selects[0] === '*') {
      this.#state.selects = [];
    }
    this.#state.rawSelects.push({ expression, bindings });
    return this;
  }

  /**
   * mark the query as distinct, optionally setting the selected columns
   * @param {string[]} [columns] - column names to select
   * @returns {TableQuery} chainable
   */
  distinct(...columns) {
    this.#state.distinct = true;
    if (columns.length > 0) {
      this.#state.selects = columns.flat();
    }
    return this;
  }

  /**
   * clone the current query instance
   * @returns {TableQuery} cloned query instance
   */
  clone() {
    // state arrays are copied but the condition objects inside them stay shared, so post clone mutation of a nested condition affects both builders
    const q = new TableQuery(this.db, this.table, this.hashFields);
    q.#state.selects = [...this.#state.selects];
    q.#state.rawSelects = [...this.#state.rawSelects];
    q.#state.wheres = [...this.#state.wheres];
    q.#state.groups = [...this.#state.groups];
    q.#state.havings = [...this.#state.havings];
    q.#state.orders = [...this.#state.orders];
    q.#state.limit = this.#state.limit;
    q.#state.offset = this.#state.offset;
    q.#state.distinct = this.#state.distinct;
    q.#state.joins = [...this.#state.joins];
    return q;
  }

  #addWhere({ boolean = 'AND', not = false, column, operator, value, argsLength = 0 }) {
    if (typeof column === 'function') {
      const subQuery = new TableQuery(this.db, this.table, this.hashFields);
      column(subQuery);
      this.#state.wheres.push({ boolean, type: 'group', not, query: subQuery });
      return this;
    }

    if (argsLength === 1 && typeof column === 'object' && column !== null) {
      const keys = Object.keys(column);
      if (keys.length > 0) {
        for (let i = 0; i < keys.length; i++) {
          const k = keys[i];
          if (column[k] === undefined) {
            throw new DiagnosticError(
              `${not ? 'whereNot' : 'where'} condition for "${k}" received undefined value`,
              {
                for: not ? 'TableQuery.whereNot' : 'TableQuery.where',
                received: undefined,
                expected: 'a defined value or null',
                tip: 'pass null explicitly for IS NULL comparisons or check variable definitions'
              }
            );
          }
        }
        this.#state.wheres.push({ boolean, type: not ? 'notGroup' : 'basic', data: { ...column } });
      }
      return this;
    }

    if (argsLength > 0) {
      if (argsLength === 2 || (argsLength === 1 && typeof column === 'string')) {
        [operator, value] = shiftBinaryArgs(2, operator, value, not ? '!=' : '=');
      } else if (not) {
        const opMap = { '=': '!=', '!=': '=', '<>': '=', '<': '>=', '>': '<=', '<=': '>', '>=': '<', 'LIKE': 'NOT LIKE', 'NOT LIKE': 'LIKE', 'IN': 'NOT IN', 'NOT IN': 'IN', 'IS': 'IS NOT', 'IS NOT': 'IS' };
        operator = opMap[normalizeOperator(operator)] || '!=';
      }

      if (value === undefined) {
        throw new DiagnosticError(
          `where clause for "${column}" received undefined value`,
          {
            for: 'TableQuery.where',
            received: undefined,
            expected: 'a defined value or null',
            tip: 'pass null explicitly for IS NULL comparisons or check variable definitions'
          }
        );
      }

      if (value === null) {
        const upperOp = assertNullableOperator(operator, 'TableQuery.where');
        const isNegated = ['!=', '<>', 'IS NOT'].includes(upperOp);
        this.#state.wheres.push({ boolean, type: 'null', column, operator: isNegated ? 'IS NOT' : 'IS' });
      } else {
        const op = normalizeOperator(operator);
        this.#state.wheres.push({ boolean, type: 'advanced', column, operator: op, value });
      }
    }
    return this;
  }

  /**
   * add an AND where condition (supports column/operator/value, object map, or closure callback)
   * @param {string|object|Function} column - column name, object map, or subquery closure
   * @param {string} [operator] - operator or value (if only 2 args)
   * @param {*} [value] - value if operator is provided
   * @returns {TableQuery} chainable
   */
  where(column, operator, value) {
    return this.#addWhere({ boolean: 'AND', not: false, column, operator, value, argsLength: arguments.length });
  }

  /**
   * add a negated AND where condition
   * @param {string|object|Function} column - column name, object map, or subquery closure
   * @param {string} [operator] - operator or value (if only 2 args)
   * @param {*} [value] - value if operator is provided
   * @returns {TableQuery} chainable
   */
  whereNot(column, operator, value) {
    return this.#addWhere({ boolean: 'AND', not: true, column, operator, value, argsLength: arguments.length });
  }

  /**
   * add a hashed column comparison where clause
   * @param {string} column - column name 
   * @param {string} [operator] - operator or value (if only 2 args)
   * @param {*} [value] - value if operator is provided
   * @returns {TableQuery} chainable
   */
  whereHashed(column, operator, value) {
    [operator, value] = shiftBinaryArgs(arguments.length, operator, value);
    return this.where(column, operator, Hash.fast(value));
  }

  /**
   * add an OR where condition
   * @param {string|object|Function} column - column name, object map, or subquery closure
   * @param {string} [operator] - operator or value (if only 2 args)
   * @param {*} [value] - value if operator is provided
   * @returns {TableQuery} chainable
   */
  orWhere(column, operator, value) {
    return this.#addWhere({ boolean: 'OR', not: false, column, operator, value, argsLength: arguments.length });
  }

  /**
   * add a hashed OR where condition
   * @param {string} column - column name 
   * @param {string} [operator] - operator or value (if only 2 args)
   * @param {*} [value] - value if operator is provided
   * @returns {TableQuery} chainable
   */
  orWhereHashed(column, operator, value) {
    [operator, value] = shiftBinaryArgs(arguments.length, operator, value);
    return this.orWhere(column, operator, Hash.fast(value));
  }

  /**
   * add a negated OR where condition
   * @param {string|object|Function} column - column name, object map, or subquery closure
   * @param {string} [operator] - operator or value (if only 2 args)
   * @param {*} [value] - value if operator is provided
   * @returns {TableQuery} chainable
   */
  orWhereNot(column, operator, value) {
    return this.#addWhere({ boolean: 'OR', not: true, column, operator, value, argsLength: arguments.length });
  }

  #addWhereRaw(boolean, expression, bindings = []) {
    this.#state.wheres.push({
      boolean,
      type: 'raw',
      expression,
      bindings: Array.isArray(bindings) ? bindings : [bindings]
    });
    return this;
  }

  /**
   * add raw where clause with bindings
   * @param {string} expression - raw sql expression
   * @param {Array} [bindings=[]] - parameter bindings
   * @returns {TableQuery} chainable
   */
  whereRaw(expression, bindings = []) {
    return this.#addWhereRaw('AND', expression, bindings);
  }

  /**
   * add raw or where clause with bindings
   * @param {string} expression - raw sql expression
   * @param {Array} [bindings=[]] - parameter bindings
   * @returns {TableQuery} chainable
   */
  orWhereRaw(expression, bindings = []) {
    return this.#addWhereRaw('OR', expression, bindings);
  }

  #addWhereIn({ boolean = 'AND', operator = 'IN', column, values }) {
    if (typeof values === 'function') {
      const subQuery = new TableQuery(this.db, this.table, this.hashFields);
      values(subQuery);
      this.#state.wheres.push({ boolean, type: 'whereInSub', column, operator, query: subQuery });
      return this;
    }

    if (values instanceof TableQuery) {
      this.#state.wheres.push({ boolean, type: 'whereInSub', column, operator, query: values });
      return this;
    }

    if (!Array.isArray(values)) {
      const methodName = `${boolean === 'OR' ? 'orW' : 'w'}here${operator === 'IN' ? 'In' : 'NotIn'}`;
      throw new DiagnosticError(
        `${methodName}() expects an array of values or a subquery callback for column "${column}"`,
        {
          for: 'values',
          received: values,
          expected: 'array or subquery function',
          tip: `pass an array e.g. ${methodName}('id', [1, 2, 3]) or a closure ${methodName}('id', q => q.from(...))`
        }
      );
    }

    if (values.includes(undefined)) {
      const methodName = `${boolean === 'OR' ? 'orW' : 'w'}here${operator === 'IN' ? 'In' : 'NotIn'}`;
      throw new DiagnosticError(
        `${methodName}() for "${column}" received undefined value`,
        {
          for: `TableQuery.${methodName}`,
          received: undefined,
          expected: 'defined values or null',
          tip: 'pass null explicitly for IS NULL comparisons or check variable definitions'
        }
      );
    }

    this.#state.wheres.push({ boolean, type: 'whereIn', column, values: [...values], operator });
    return this;
  }

  /**
   * add an AND IN clause for column values or subquery
   * @param {string} column - column name to test
   * @param {Array|Function|TableQuery} values - values array or subquery callback
   * @returns {TableQuery} chainable
   */
  whereIn(column, values) {
    return this.#addWhereIn({ boolean: 'AND', operator: 'IN', column, values });
  }

  /**
   * add an AND NOT IN clause for column values or subquery
   * @param {string} column - column name to test
   * @param {Array|Function|TableQuery} values - values array or subquery callback
   * @returns {TableQuery} chainable
   */
  whereNotIn(column, values) {
    return this.#addWhereIn({ boolean: 'AND', operator: 'NOT IN', column, values });
  }

  /**
   * add an OR IN clause
   * @param {string} column - column name to test
   * @param {Array|Function|TableQuery} values - values array or subquery callback
   * @returns {TableQuery} chainable
   */
  orWhereIn(column, values) {
    return this.#addWhereIn({ boolean: 'OR', operator: 'IN', column, values });
  }

  /**
   * add an OR NOT IN clause
   * @param {string} column - column name to test
   * @param {Array|Function|TableQuery} values - values array or subquery callback
   * @returns {TableQuery} chainable
   */
  orWhereNotIn(column, values) {
    return this.#addWhereIn({ boolean: 'OR', operator: 'NOT IN', column, values });
  }

  #addWhereExists({ boolean = 'AND', not = false, callback }) {
    let query;
    if (typeof callback === 'function') {
      query = new TableQuery(this.db, this.table, this.hashFields);
      callback(query);
    } else if (callback instanceof TableQuery) {
      query = callback;
    } else {
      throw new DiagnosticError('whereExists expects a callback or query builder', {
        for: 'callback',
        received: callback,
        expected: 'subquery closure or TableQuery',
        tip: "pass a subquery closure e.g. whereExists(q => q.from('orders').whereColumn('orders.user_id', 'users.id'))"
      });
    }
    this.#state.wheres.push({ boolean, type: 'exists', not, query });
    return this;
  }

  /**
   * add an AND EXISTS (subquery) clause
   * @param {Function|TableQuery} callback - subquery closure or query builder
   * @returns {TableQuery} chainable
   */
  whereExists(callback) {
    return this.#addWhereExists({ boolean: 'AND', not: false, callback });
  }

  /**
   * add an AND NOT EXISTS (subquery) clause
   * @param {Function|TableQuery} callback - subquery closure or query builder
   * @returns {TableQuery} chainable
   */
  whereNotExists(callback) {
    return this.#addWhereExists({ boolean: 'AND', not: true, callback });
  }

  /**
   * add an OR EXISTS (subquery) clause
   * @param {Function|TableQuery} callback - subquery closure or query builder
   * @returns {TableQuery} chainable
   */
  orWhereExists(callback) {
    return this.#addWhereExists({ boolean: 'OR', not: false, callback });
  }

  /**
   * add an OR NOT EXISTS (subquery) clause
   * @param {Function|TableQuery} callback - subquery closure or query builder
   * @returns {TableQuery} chainable
   */
  orWhereNotExists(callback) {
    return this.#addWhereExists({ boolean: 'OR', not: true, callback });
  }

  /**
   * apply given callback when the condition is truthy
   * @param {*} value - condition value
   * @param {(query: TableQuery, value: any) => any} callback - callback to execute if condition is truthy
   * @param {((query: TableQuery, value: any) => any)} [defaultCallback] - fallback callback if condition is falsy
   * @returns {TableQuery} chainable
   */
  when(value, callback, defaultCallback) {
    if (value) {
      callback(this, value);
    } else if (defaultCallback) {
      defaultCallback(this, value);
    }
    return this;
  }

  /**
   * apply given callback when the condition is falsy
   * @param {*} value - condition value
   * @param {(query: TableQuery, value: any) => any} callback - callback to execute if condition is falsy
   * @param {((query: TableQuery, value: any) => any)} [defaultCallback] - fallback callback if condition is truthy
   * @returns {TableQuery} chainable
   */
  unless(value, callback, defaultCallback) {
    if (!value) {
      callback(this, value);
    } else if (defaultCallback) {
      defaultCallback(this, value);
    }
    return this;
  }

  /**
   * add a subquery select expression with alias
   * @param {Function|TableQuery} query - subquery closure or query builder instance
   * @param {string} as - alias name
   * @returns {TableQuery} chainable
   */
  selectSub(query, as) {
    let sub;
    if (typeof query === 'function') {
      sub = new TableQuery(this.db, this.table, this.hashFields);
      query(sub);
    } else if (query instanceof TableQuery) {
      sub = query;
    } else {
      throw new DiagnosticError('selectSub expects a callback or query builder', {
        for: 'query',
        received: query,
        expected: 'subquery closure or TableQuery',
        tip: "pass a closure e.g. selectSub(q => q.from('orders').selectRaw('COUNT(*)').whereColumn('orders.user_id', 'users.id'), 'orders_count')"
      });
    }
    const { sql, params } = sub.#buildSelectInternal(false, false);
    return this.selectRaw(`(${sql}) AS ${this.#wrapColumn(as)}`, params);
  }

  #addWhereNull(boolean, column, not) {
    this.#state.wheres.push({ boolean, type: 'null', column, operator: not ? 'IS NOT' : 'IS' });
    return this;
  }

  /**
   * add an AND IS NULL clause
   * @param {string} column - column name
   * @returns {TableQuery} chainable
   */
  whereNull(column) {
    return this.#addWhereNull('AND', column, false);
  }

  /**
   * add an OR IS NULL clause
   * @param {string} column - column name
   * @returns {TableQuery} chainable
   */
  orWhereNull(column) {
    return this.#addWhereNull('OR', column, false);
  }

  /**
   * add an AND IS NOT NULL clause
   * @param {string} column - column name
   * @returns {TableQuery} chainable
   */
  whereNotNull(column) {
    return this.#addWhereNull('AND', column, true);
  }

  /**
   * add an OR IS NOT NULL clause
   * @param {string} column - column name
   * @returns {TableQuery} chainable
   */
  orWhereNotNull(column) {
    return this.#addWhereNull('OR', column, true);
  }

  #validateBetween(column, values, methodName) {
    if (!Array.isArray(values) || values.length !== 2) {
      throw new DiagnosticError(
        `${methodName}() on "${column}" expects an array of exactly two values`,
        {
          for: 'values',
          received: values,
          expected: '[min, max]',
          tip: `${methodName}('age', [18, 65]) or use null instead of undefined for an open bound`
        }
      );
    }
    if (values[0] === undefined || values[1] === undefined) {
      throw new DiagnosticError(
        `${methodName}() on "${column}" received an undefined bound`,
        {
          for: 'values',
          received: values,
          expected: '[min, max] with both values defined (use null for sql NULL, not undefined)',
          tip: 'js undefined is dropped by parameter binding; pass null explicitly to keep the bound'
        }
      );
    }
  }

  #addBetween(boolean, not, column, values, methodName) {
    this.#validateBetween(column, values, methodName);
    this.#state.wheres.push({ boolean, type: 'advanced', column, operator: not ? 'NOT BETWEEN' : 'BETWEEN', value: values });
    return this;
  }

  /**
   * add an AND BETWEEN clause: `column BETWEEN ? AND ?`
   * @param {string} column - column name
   * @param {[any, any]} values - exactly two values [min, max]
   * @returns {TableQuery} chainable
   */
  whereBetween(column, values) {
    return this.#addBetween('AND', false, column, values, 'whereBetween');
  }

  /**
   * add an OR BETWEEN clause
   * @param {string} column - column name
   * @param {[any, any]} values - exactly two values [min, max]
   * @returns {TableQuery} chainable
   */
  orWhereBetween(column, values) {
    return this.#addBetween('OR', false, column, values, 'orWhereBetween');
  }

  /**
   * add an AND NOT BETWEEN clause: `column NOT BETWEEN ? AND ?`
   * @param {string} column - column name
   * @param {[any, any]} values - exactly two values [min, max]
   * @returns {TableQuery} chainable
   */
  whereNotBetween(column, values) {
    return this.#addBetween('AND', true, column, values, 'whereNotBetween');
  }

  /**
   * add an OR NOT BETWEEN clause
   * @param {string} column - column name
   * @param {[any, any]} values - exactly two values [min, max]
   * @returns {TableQuery} chainable
   */
  orWhereNotBetween(column, values) {
    return this.#addBetween('OR', true, column, values, 'orWhereNotBetween');
  }

  #addWhereColumn(boolean, column, operator, otherColumn, argsLength) {
    [operator, otherColumn] = shiftBinaryArgs(argsLength, operator, otherColumn);
    if (otherColumn === undefined) {
      throw new DiagnosticError(
        'whereColumn comparison column cannot be undefined',
        {
          for: 'otherColumn',
          received: 'undefined',
          expected: 'a valid column name string',
          tip: 'pass a column name as the comparison target in whereColumn'
        }
      );
    }
    if (otherColumn === null) {
      throw new DiagnosticError(
        'whereColumn comparison column cannot be null',
        {
          for: 'otherColumn',
          received: null,
          expected: 'a valid column name string',
          tip: 'use whereNull() or whereNotNull() for null comparisons'
        }
      );
    }
    const op = normalizeOperator(operator);
    this.#state.wheres.push({ boolean, type: 'column', column, operator: op, value: otherColumn });
    return this;
  }

  /**
   * add a column comparison where clause
   * @param {string} column - first column
   * @param {string} [operator] - operator or second column (if only 2 args)
   * @param {string} [otherColumn] - second column
   * @returns {TableQuery} chainable
   */
  whereColumn(column, operator, otherColumn) {
    return this.#addWhereColumn('AND', column, operator, otherColumn, arguments.length);
  }

  /**
   * add an OR column comparison where clause
   * @param {string} column - first column
   * @param {string} [operator] - operator or second column (if only 2 args)
   * @param {string} [otherColumn] - second column
   * @returns {TableQuery} chainable
   */
  orWhereColumn(column, operator, otherColumn) {
    return this.#addWhereColumn('OR', column, operator, otherColumn, arguments.length);
  }

  /**
   * set the GROUP BY columns
   * @param {string[]} columns - column names
   * @returns {TableQuery} chainable
   */
  groupBy(...columns) {
    this.#state.groups = columns.flat();
    return this;
  }

  #assertHavingValue(column, operator, value) {
    if (value === undefined) {
      throw new DiagnosticError(
        `having clause for "${column}" received undefined value`,
        {
          for: 'TableQuery.having',
          received: undefined,
          expected: 'a defined value or null',
          tip: 'pass null explicitly for IS NULL comparisons or check variable definitions'
        }
      );
    }
    if ((operator === 'IN' || operator === 'NOT IN') && !Array.isArray(value)) {
      throw new DiagnosticError(
        `having() with ${operator} on "${column}" expects an array of values`,
        {
          for: 'TableQuery.having',
          received: value,
          expected: 'an array of values',
          tip: `pass an array e.g. having('${column}', '${operator}', [1, 2])`
        }
      );
    }
    if ((operator === 'BETWEEN' || operator === 'NOT BETWEEN') && (!Array.isArray(value) || value.length !== 2 || value[0] === undefined || value[1] === undefined)) {
      throw new DiagnosticError(
        `having() with ${operator} on "${column}" expects an array of exactly two defined values`,
        {
          for: 'TableQuery.having',
          received: value,
          expected: '[min, max] with both values defined',
          tip: `pass [min, max] e.g. having('${column}', '${operator}', [1, 10])`
        }
      );
    }
  }

  #addHaving(boolean, column, operator, value, argsLength) {
    [operator, value] = shiftBinaryArgs(argsLength, operator, value);
    const op = normalizeOperator(operator);
    this.#assertHavingValue(column, op, value);
    if (value === null) assertNullableOperator(op, 'TableQuery.having');
    this.#state.havings.push({ boolean, type: 'basic', column, operator: op, value });
    return this;
  }

  /**
   * add having condition to query
   * @param {string} column - column name
   * @param {*} operator - operator or value
   * @param {*} [value] - comparison value
   * @returns {TableQuery} chainable
   */
  having(column, operator, value) {
    return this.#addHaving('AND', column, operator, value, arguments.length);
  }

  /**
   * add or having condition to query
   * @param {string} column - column name
   * @param {*} operator - operator or value
   * @param {*} [value] - comparison value
   * @returns {TableQuery} chainable
   */
  orHaving(column, operator, value) {
    return this.#addHaving('OR', column, operator, value, arguments.length);
  }

  #addHavingRaw(boolean, expression, bindings = []) {
    this.#state.havings.push({
      boolean,
      type: 'raw',
      expression,
      bindings: Array.isArray(bindings) ? bindings : [bindings]
    });
    return this;
  }

  /**
   * add raw having condition to query
   * @param {string} expression - raw sql expression
   * @param {Array} [bindings=[]] - parameter bindings
   * @returns {TableQuery} chainable
   */
  havingRaw(expression, bindings = []) {
    return this.#addHavingRaw('AND', expression, bindings);
  }

  /**
   * add raw or having condition to query
   * @param {string} expression - raw sql expression
   * @param {Array} [bindings=[]] - parameter bindings
   * @returns {TableQuery} chainable
   */
  orHavingRaw(expression, bindings = []) {
    return this.#addHavingRaw('OR', expression, bindings);
  }

  /**
   * push an ORDER BY clause
   * @param {string} column - column name to sort by
   * @param {string} [direction='ASC'] - sort direction, 'ASC' or 'DESC'
   * @returns {TableQuery} chainable
   */
  orderBy(column, direction = 'ASC') {
    const dir = typeof direction === 'string' ? direction.toUpperCase() : '';
    if (dir !== 'ASC' && dir !== 'DESC') {
      throw new DiagnosticError(
        `orderBy() for "${column}" received invalid direction "${String(direction)}"`,
        {
          for: 'TableQuery.orderBy',
          received: direction,
          expected: "'ASC' or 'DESC'",
          tip: "pass 'ASC' or 'DESC' as the direction"
        }
      );
    }
    this.#state.orders.push({ column, direction: dir });
    return this;
  }

  /**
   * push raw order by expression
   * @param {string} expression - raw sql expression
   * @param {Array} [bindings=[]] - parameter bindings
   * @returns {TableQuery} chainable
   */
  orderByRaw(expression, bindings = []) {
    this.#state.orders.push({
      type: 'raw',
      expression,
      bindings: Array.isArray(bindings) ? bindings : [bindings]
    });
    return this;
  }

  /**
   * cap the number of returned rows
   * @param {number} n - max rows; null disables any LIMIT clause
   * @returns {TableQuery} chainable
   */
  limit(n) {
    if (n === null || n === undefined) {
      this.#state.limit = null;
      return this;
    }
    const parsed = typeof n === 'number' ? n : parseInt(n, 10);
    if (!Number.isInteger(parsed) || parsed < 0) {
      throw new DiagnosticError(
        'limit() expects a non negative integer or null',
        {
          for: 'limit',
          received: n,
          expected: 'non negative integer or null',
          tip: 'pass a non negative integer like .limit(10) or null to disable limit'
        }
      );
    }
    this.#state.limit = parsed;
    return this;
  }

  /**
   * skip rows before returning the rest
   * @param {number} n - rows to skip; null disables any OFFSET clause
   * @returns {TableQuery} chainable
   */
  offset(n) {
    if (n === null || n === undefined) {
      this.#state.offset = null;
      return this;
    }
    const parsed = typeof n === 'number' ? n : parseInt(n, 10);
    if (!Number.isInteger(parsed) || parsed < 0) {
      throw new DiagnosticError(
        'offset() expects a non negative integer or null',
        {
          for: 'offset',
          received: n,
          expected: 'non negative integer or null',
          tip: 'pass a non negative integer like .offset(20) or null to disable offset'
        }
      );
    }
    this.#state.offset = parsed;
    return this;
  }

  /**
   * add an INNER JOIN clause
   * @param {string} table - table name or table with alias
   * @param {string} first - first column
   * @param {string} [operator] - operator or second column (if only 3 args)
   * @param {string} [second] - second column
   * @returns {TableQuery} chainable
   */
  join(table, first, operator, second) {
    return this.#addJoin('INNER JOIN', table, first, operator, second);
  }

  /**
   * add a LEFT JOIN clause
   * @param {string} table - table name or table with alias
   * @param {string} first - first column
   * @param {string} [operator] - operator or second column (if only 3 args)
   * @param {string} [second] - second column
   * @returns {TableQuery} chainable
   */
  leftJoin(table, first, operator, second) {
    return this.#addJoin('LEFT JOIN', table, first, operator, second);
  }

  /**
   * add a RIGHT JOIN clause
   * @param {string} table - table name or table with alias
   * @param {string} first - first column
   * @param {string} [operator] - operator or second column (if only 3 args)
   * @param {string} [second] - second column
   * @returns {TableQuery} chainable
   */
  rightJoin(table, first, operator, second) {
    return this.#addJoin('RIGHT JOIN', table, first, operator, second);
  }

  /**
   * add a CROSS JOIN clause
   * @param {string} table - table name
   * @returns {TableQuery} chainable
   */
  crossJoin(table) {
    this.#state.joins.push({ type: 'CROSS JOIN', table: this.#wrapTable(table) });
    return this;
  }

  /**
   * add a raw JOIN clause
   * @param {string} expression - raw join clause
   * @param {Array} [bindings=[]] - parameter bindings for the join clause
   * @returns {TableQuery} chainable
   */
  joinRaw(expression, bindings = []) {
    this.#state.joins.push({ type: 'RAW', expression, bindings });
    return this;
  }

  #addJoin(type, table, first, operator, second) {
    if (typeof first === 'function') {
      const join = new JoinClause(type, table, this.db?.grammar);
      first(join);
      this.#state.joins.push({ type: 'JOIN_CLAUSE', join });
      return this;
    }
    if (second === undefined) {
      second = operator;
      operator = '=';
    }
    const op = normalizeOperator(operator);
    this.#state.joins.push({
      type,
      table: this.#wrapTable(table),
      first: this.#wrapColumn(first),
      operator: op,
      second: this.#wrapColumn(second)
    });
    return this;
  }

  #buildJoins() {
    let sql = '';
    const params = [];
    for (const j of this.#state.joins) {
      if (j.type === 'RAW') {
        sql += ` ${j.expression}`;
        if (j.bindings?.length) params.push(...j.bindings);
      } else if (j.type === 'CROSS JOIN') {
        sql += ` CROSS JOIN ${j.table}`;
      } else if (j.type === 'JOIN_CLAUSE') {
        const compiled = j.join.compile();
        if (compiled.sql) {
          sql += ` ${compiled.sql}`;
          if (compiled.params.length) params.push(...compiled.params);
        }
      } else {
        sql += ` ${j.type} ${j.table} ON ${j.first} ${j.operator} ${j.second}`;
      }
    }
    return { joinSql: sql, joinParams: params };
  }

  #ensureTable() {
    const { tableName } = parseTableAlias(this.table);
    if (!tableName) {
      sanitizeTable(this.table);
    }
    if (getDbVerifiedTables(this.db)?.has(tableName)) return;
    if (typeof this.db?.ensureTableExists === 'function') {
      return this.db.ensureTableExists(tableName);
    }
  }

  /**
   * execute the built select query
   * @returns {Promise<Array>} query results
   */
  async get() {
    await this.#ensureTable();
    const { sql, params } = this.#buildSelect();
    return this.db.query(sql, params, { table: this.table });
  }

  #buildSelect() {
    return this.#buildSelectInternal(true, false);
  }

  /**
   * get the raw compiled sql string for the select query
   * @returns {string} compiled sql
   */
  toSql() {
    const rawSql = this.#buildSelect().sql;
    return this.db?.grammar ? this.db.grammar.prepareSql(rawSql) : rawSql;
  }

  #buildSelectWithCount() {
    return this.#buildSelectInternal(false, true);
  }

  #buildSelectInternal(starIsAll, withCount) {
    const parts = [];
    const rawParams = [];

    if (this.#state.selects.length) {
      const { tableName, alias } = parseTableAlias(this.table);
      const tableRef = alias || tableName;
      parts.push(...this.#state.selects.map(c => c === '*'
        ? (starIsAll ? '*' : `${this.#wrapIdentifier(tableRef)}.*`)
        : this.#wrapColumn(c)));
    }

    for (const raw of this.#state.rawSelects) {
      parts.push(raw.expression);
      rawParams.push(...raw.bindings);
    }

    if (withCount) parts.push('COUNT(*) OVER() AS _total_count');

    const columns = parts.length ? parts.join(', ') : '*';
    const { whereSql, params } = this.#buildWhere();

    let sql = `SELECT ${this.#state.distinct ? 'DISTINCT ' : ''}${columns} FROM ${this.#wrapTable(this.table)}`;

    const { joinSql, joinParams } = this.#buildJoins();
    if (joinSql) sql += joinSql;

    if (whereSql) sql += whereSql;

    if (this.#state.groups.length) {
      sql += ` GROUP BY ${this.#state.groups.map(g => this.#wrapColumn(g)).join(', ')}`;
    }

    const { havingSql, havingParams } = this.#buildHavings();
    if (havingSql) sql += havingSql;

    const { orderSql, orderParams } = this.#buildOrders();
    if (orderSql) sql += orderSql;

    const grammar = this.db?.grammar || this.grammar || getDefaultGrammar();
    sql += grammar.compileLimitOffset(this.#state.limit, this.#state.offset);

    return { sql, params: [...rawParams, ...joinParams, ...params, ...havingParams, ...orderParams] };
  }

  #buildOrders() {
    if (!this.#state.orders.length) return { orderSql: '', orderParams: [] };
    const orderParams = [];
    const orderStrs = this.#state.orders.map(o => {
      if (o.type === 'raw') {
        if (o.bindings?.length) orderParams.push(...o.bindings);
        return o.expression;
      }
      return `${this.#wrapColumn(o.column)} ${o.direction}`;
    });
    return { orderSql: ` ORDER BY ${orderStrs.join(', ')}`, orderParams };
  }

  #compileSubqueryCondition(tableName, alias, pkCols, joinSql, whereSql) {
    if (!pkCols || pkCols.length === 0) {
      throw new DiagnosticError(
        `cannot perform limited or joined mutation on "${tableName}" without a primary key`,
        {
          for: `${tableName}.mutation`,
          expected: 'a primary key column on the table',
          tip: 'add a primary key to the table or perform mutation without limit/join'
        }
      );
    }
    const qualifier = alias ? this.#wrapIdentifier(alias) : this.#wrapTable(tableName);
    const tableRef = alias ? `${this.#wrapTable(tableName)} AS ${this.#wrapIdentifier(alias)}` : this.#wrapTable(tableName);
    const pkTarget = pkCols.length > 1
      ? `(${pkCols.map(c => this.#wrapIdentifier(c)).join(', ')})`
      : this.#wrapIdentifier(pkCols[0]);
    const subTarget = pkCols.map(c => `${qualifier}.${this.#wrapIdentifier(c)}`).join(', ');
    const { orderSql, orderParams } = this.#buildOrders();
    const limitSql = this.#state.limit !== null ? ` LIMIT ${Number(this.#state.limit)}` : '';
    const conditionSql = `WHERE ${pkTarget} IN (SELECT ${subTarget} FROM ${tableRef}${joinSql}${whereSql}${orderSql}${limitSql})`;
    return { conditionSql, orderParams };
  }

  #wrapIdentifier(val) {
    return escapeIdentifier(val, this.db?.grammar);
  }

  #wrapColumn(val) {
    return wrapColumn(val, this.db?.grammar);
  }

  #wrapTable(val) {
    return wrapTable(val, this.db?.grammar);
  }

  #buildHavings() {
    if (!this.#state.havings.length) return { havingSql: '', havingParams: [] };
    const clauses = [];
    const havingParams = [];
    for (const h of this.#state.havings) {
      if (h.type === 'raw') {
        clauses.push({ boolean: h.boolean || 'AND', sql: h.expression });
        if (h.bindings?.length) havingParams.push(...h.bindings);
      } else if (h.value === null) {
        const negated = h.operator === '!=' || h.operator === '<>' || h.operator === 'IS NOT';
        clauses.push({ boolean: h.boolean || 'AND', sql: `${this.#wrapColumn(h.column)} ${negated ? 'IS NOT' : 'IS'} NULL` });
      } else if (h.operator === 'IN' || h.operator === 'NOT IN') {
        this.#assertHavingValue(h.column, h.operator, h.value);
        if (h.value.length === 0) {
          clauses.push({ boolean: h.boolean || 'AND', sql: h.operator === 'IN' ? '0 = 1' : '1 = 1' });
        } else {
          clauses.push({ boolean: h.boolean || 'AND', sql: `${this.#wrapColumn(h.column)} ${h.operator} (${h.value.map(() => '?').join(', ')})` });
          havingParams.push(...h.value);
        }
      } else if (h.operator === 'BETWEEN' || h.operator === 'NOT BETWEEN') {
        this.#assertHavingValue(h.column, h.operator, h.value);
        clauses.push({ boolean: h.boolean || 'AND', sql: `${this.#wrapColumn(h.column)} ${h.operator} ? AND ?` });
        havingParams.push(h.value[0], h.value[1]);
      } else {
        clauses.push({ boolean: h.boolean || 'AND', sql: `${this.#wrapColumn(h.column)} ${h.operator} ?` });
        havingParams.push(h.value);
      }
    }
    return { havingSql: ` HAVING ${joinClauses(clauses)}`, havingParams };
  }

  /**
   * execute the select query with an appended COUNT(*) OVER() window column
   * @returns {Promise<{ rows: Array<object>, total: number }>} rows (with `_total_count` stripped) plus the total count
   */
  async getWithCount() {
    await this.#ensureTable();
    const { sql, params } = this.#buildSelectWithCount();
    const rows = await this.db.query(sql, params, { table: this.table });
    const total = rows.length > 0 ? Number(rows[0]._total_count) : 0;
    for (const row of rows) delete row._total_count;
    return { rows, total };
  }

  /**
   * run the query for one page and wrap the rows in a paginator
   * @param {number} [perPage=10] - items per page
   * @param {string} [pageName=page] - query parameter carrying the current page in the request context
   * @returns {Promise<Paginator>} paginator with rows, total count and current page
   */
  async paginate(perPage = 10, pageName = 'page') {
    const req = RequestContext.get();
    let page = parseInt(req?.query?.[pageName] ?? req?.[pageName] ?? 1, 10);
    if (isNaN(page) || page < 1) page = 1;
    const offset = (page - 1) * perPage;
    const qb = this.clone();
    qb.limit(perPage).offset(offset);
    const { rows, total } = await qb.getWithCount();
    let actualTotal = total;
    if (rows.length === 0) {
      actualTotal = await qb.count();
    }
    return new Paginator(rows, actualTotal, perPage, page, { pageName });
  }

  #buildWhere() {
    return this.#buildStructuredWhere(this.#state.wheres);
  }

  #compileEqualityPairs(data) {
    const entries = Object.entries(data);
    const parts = [];
    const params = [];
    for (let i = 0; i < entries.length; i++) {
      const [key, val] = entries[i];
      if (val === null) {
        parts.push(`${this.#wrapColumn(key)} IS NULL`);
      } else {
        parts.push(`${this.#wrapColumn(key)} = ?`);
        params.push(val);
      }
    }
    return { parts, params };
  }

  #compileWhereClause(w, params) {
    if (w.type === 'raw') {
      if (w.bindings && w.bindings.length > 0) {
        params.push(...w.bindings);
      }
      return w.expression;
    }

    if (w.type === 'basic') {
      const { parts, params: clauseParams } = this.#compileEqualityPairs(w.data);
      if (parts.length === 0) return '';
      params.push(...clauseParams);
      return parts.length === 1 ? parts[0] : `(${parts.join(' AND ')})`;
    }

    if (w.type === 'notGroup') {
      const { parts, params: clauseParams } = this.#compileEqualityPairs(w.data);
      params.push(...clauseParams);
      return `NOT (${parts.join(' AND ')})`;
    }

    if (w.type === 'group') {
      const { whereSql: innerSql, params: innerParams } = w.query.#buildWhere();
      if (!innerSql) return '';
      const expression = innerSql.replace(/^\s*WHERE\s+/i, '');
      params.push(...innerParams);
      return w.not ? `NOT (${expression})` : `(${expression})`;
    }

    if (w.type === 'exists') {
      const { sql: subSql, params: subParams } = w.query.#buildSelectInternal(false, false);
      params.push(...subParams);
      return `${w.not ? 'NOT EXISTS' : 'EXISTS'} (${subSql})`;
    }

    if (w.type === 'whereInSub') {
      const { sql: subSql, params: subParams } = w.query.#buildSelectInternal(false, false);
      params.push(...subParams);
      return `${this.#wrapColumn(w.column)} ${w.operator} (${subSql})`;
    }

    if (w.type === 'null') {
      return `${this.#wrapColumn(w.column)} ${w.operator} NULL`;
    }

    if (w.type === 'column') {
      return `${this.#wrapColumn(w.column)} ${w.operator} ${this.#wrapColumn(w.value)}`;
    }

    if (w.type === 'whereIn') {
      if (w.values && w.values.length > 0) {
        params.push(...w.values);
        return `${this.#wrapColumn(w.column)} ${w.operator} (${w.values.map(() => '?').join(', ')})`;
      }
      return w.operator === 'IN' ? '0 = 1' : '1 = 1';
    }

    if (w.operator === 'BETWEEN' || w.operator === 'NOT BETWEEN') {
      params.push(w.value[0], w.value[1]);
      return `${this.#wrapColumn(w.column)} ${w.operator} ? AND ?`;
    }

    params.push(w.value);
    return `${this.#wrapColumn(w.column)} ${w.operator || '='} ?`;
  }

  #buildStructuredWhere(where) {
    const clauses = [];
    const params = [];

    const wheres = Array.isArray(where) ? where : (where?.wheres || []);
    for (let i = 0; i < wheres.length; i++) {
      const w = wheres[i];
      const clauseParams = [];
      const sql = this.#compileWhereClause(w, clauseParams);
      if (!sql) continue;
      params.push(...clauseParams);
      clauses.push({ boolean: w.boolean || 'AND', sql });
    }

    if (!clauses.length) return { whereSql: '', params: [] };
    return { whereSql: ` WHERE ${joinClauses(clauses)}`, params };
  }

  #buildExternalWhere(where) {
    if (where.wheres) {
      const structured = this.#buildStructuredWhere(where);
      return { whereSql: structured.whereSql, whereParams: structured.params };
    }

    const { whereSql: builderWhereSql, params: builderParams } = this.#buildWhere();
    const keys = Object.keys(where);
    if (!keys.length) {
      return { whereSql: builderWhereSql, whereParams: builderParams };
    }

    const clauses = [];
    const whereParams = [];
    for (const k of keys) {
      if (where[k] === null) {
        clauses.push(`${this.#wrapColumn(k)} IS NULL`);
      } else {
        clauses.push(`${this.#wrapColumn(k)} = ?`);
        whereParams.push(where[k]);
      }
    }

    if (builderWhereSql) {
      return {
        whereSql: `${builderWhereSql} AND ${clauses.join(' AND ')}`,
        whereParams: [...builderParams, ...whereParams]
      };
    }

    return {
      whereSql: ` WHERE ${clauses.join(' AND ')}`,
      whereParams
    };
  }

  async #processRowHashes(row, action = 'insert', tableName = null) {
    // callers that already parsed the alias (batch insert) pass it in so the
    // table name is not reparsed for every row
    const name = tableName || parseTableAlias(this.table).tableName;
    const processed = {};
    for (const key in row) {
      let val = row[key];
      // checked here so every mutation entry point (insert, update, increment
      // extras) rejects undefined the same way instead of failing in the driver
      if (val === undefined) {
        const target = action === 'insert' ? `into "${name}"` : `"${name}"`;
        throw new DiagnosticError(
          `${action} ${target} received undefined value for column "${key}"`,
          {
            for: `TableQuery.${action}`,
            received: undefined,
            expected: 'a defined value or null',
            tip: 'pass null explicitly to store NULL or remove the key from the data'
          }
        );
      }
      const wrapped = val !== null && typeof val === 'object' && Object.hasOwn(val, SYM_HASH_VALUE);
      if (val !== null && val !== undefined && (wrapped || this.hashFields.includes(key))) {
        val = wrapped ? val[SYM_HASH_VALUE] : val;
        if (typeof val === 'string' && BCRYPT_HASH_PATTERN.test(val)) {
          processed[key] = val;
        } else {
          processed[key] = await Hash.make(val);
        }
      } else {
        processed[key] = val;
      }
    }
    return processed;
  }

  // strip hashed fields from notification payloads (not sensitive key redaction, see support/Redact.js)
  #stripHashFields(data) {
    const safe = { ...data };
    for (let i = 0; i < this.hashFields.length; i++) {
      delete safe[this.hashFields[i]];
    }
    return safe;
  }

  #extractWherePayload(where = {}, baseData = {}) {
    const changed = { ...baseData };
    for (const w of this.#state.wheres) {
      if (w.type === 'basic') Object.assign(changed, w.data);
      else if (w.type === 'advanced' && w.value !== undefined) changed[w.column] = w.value;
    }
    for (const [k, v] of Object.entries(where)) {
      if (typeof v !== 'object') changed[k] = v;
    }
    return this.#stripHashFields(changed);
  }

  #directMutation() {
    return this.db?.grammar?.supportsLimitJoinOnMutation ?? true;
  }

  #assertMutationSupported(action) {
    if (this.#state.havings.length > 0) {
      throw new DiagnosticError(
        `having() cannot be used on ${action}`,
        {
          for: `QueryBuilder.${action}`,
          tip: `remove having from the ${action} query or select matching ids first and mutate by id`
        }
      );
    }
    // offset and bare order by have no mutation semantics on any engine so they are rejected instead of silently dropped
    if (this.#state.offset !== null) {
      throw new DiagnosticError(
        `${this.db?.driverName || 'database'} does not support offset on ${action}`,
        {
          for: `QueryBuilder.${action}`,
          tip: `remove offset from ${action} query or select ids first and mutate by id`
        }
      );
    }
    if (this.#state.orders.length > 0 && this.#state.limit === null) {
      throw new DiagnosticError(
        `${this.db?.driverName || 'database'} does not support order by without limit on ${action}`,
        {
          for: `QueryBuilder.${action}`,
          tip: `add limit to ${action} query or remove order by`
        }
      );
    }
    // mysql takes the direct mutation path yet still rejects limit combined with join there, instead of silently dropping one clause
    if (this.#directMutation() && this.#state.limit !== null && this.#state.joins.length > 0) {
      throw new DiagnosticError(
        `${this.db?.driverName || 'database'} does not support limit with join on ${action}`,
        {
          for: `QueryBuilder.${action}`,
          tip: `remove limit or join from ${action} query`
        }
      );
    }
  }

  #notify(event, payload) {
    const router = app()?.socketRouter;
    if (router) {
      const { tableName } = parseTableAlias(this.table);
      router.liveNotify(tableName, event, payload);
    }
  }

  // engines without native limit or join on mutations rewrite through an id subquery so limit and join shape the selection, not the update itself
  #needsSubqueryMutation() {
    return !this.#directMutation() && (this.#state.limit !== null || this.#state.joins.length > 0);
  }

  #buildMutationTail(canOrder = false) {
    const supportsOrders = this.db?.grammar ? Boolean(this.db.grammar.supportsOrdersOnMutation) : true;
    const shouldOrder = canOrder && supportsOrders && this.#state.limit !== null && this.#state.joins.length === 0;
    const { orderSql, orderParams } = shouldOrder ? this.#buildOrders() : { orderSql: '', orderParams: [] };
    const limitSql = (this.#state.limit !== null && this.#state.joins.length === 0) ? ` LIMIT ${Number(this.#state.limit)}` : '';
    return { orderSql, orderParams, limitSql };
  }

  async #runUpdate(setStr, setParams, where, changedPayload) {
    const { tableName, alias } = parseTableAlias(this.table);
    const { whereSql, whereParams } = this.#buildExternalWhere(where);
    const { joinSql, joinParams } = this.#buildJoins();
    let result;

    if (this.#needsSubqueryMutation()) {
      const pk = typeof this.db?.getPrimaryKeys === 'function' ? await this.db.getPrimaryKeys(tableName) : 'id';
      const pkCols = normalizePrimaryKey(pk);
      const { conditionSql, orderParams } = this.#compileSubqueryCondition(tableName, alias, pkCols, joinSql, whereSql);
      const sql = `UPDATE ${this.#wrapTable(tableName)} SET ${setStr} ${conditionSql}`;
      result = await this.db.query(sql, [...setParams, ...joinParams, ...whereParams, ...orderParams], { table: tableName });
    } else {
      const { orderSql, orderParams, limitSql } = this.#buildMutationTail(true);
      const sql = `UPDATE ${this.#wrapTable(this.table)}${joinSql} SET ${setStr}${whereSql}${orderSql}${limitSql}`;
      // mysql join clause precedes set clause in direct update syntax
      result = await this.db.query(sql, [...joinParams, ...setParams, ...whereParams, ...orderParams], { table: this.table });
    }

    this.#notify('update', changedPayload);
    return result;
  }

  /**
   * insert one or more records into the database, autohash sensitive fields
   * @param {object|object[]} data - object of column/value pairs or array of objects
   * @returns {Promise<object>} mysql2 `ResultSetHeader`
   */
  async insert(data) {
    await this.#ensureTable();
    if (Array.isArray(data)) {
      if (data.length === 0) return { affectedRows: 0, insertId: 0 };

      const { tableName } = parseTableAlias(this.table);
      const pk = typeof this.db?.getPrimaryKeys === 'function' ? await this.db.getPrimaryKeys(tableName) : 'id';
      const pkCol = primaryKeyColumn(pk);

      const columns = [...new Set(data.flatMap(row => Object.keys(row)))];
      if (columns.length === 0) {
        // default values cannot be repeated in one values list on every engine so empty rows insert one statement each
        const executeEmpty = async () => {
          let affectedRows = 0;
          let insertId = 0;
          for (let i = 0; i < data.length; i++) {
            const sql = this.db?.grammar
              ? this.db.grammar.compileInsert(tableName, [], pkCol)
              : `INSERT INTO \`${tableName}\` VALUES ()`;
            const res = await this.db.query(sql, [], { table: tableName });
            affectedRows += Number(res?.affectedRows) || 0;
            if (res?.insertId) insertId = res.insertId;
          }
          return { affectedRows, changedRows: affectedRows, insertId };
        };
        const emptyAlreadyInTx = typeof this.db?.inTransaction === 'function' && this.db.inTransaction();
        if (data.length > 1 && !emptyAlreadyInTx && typeof this.db?.transaction === 'function') {
          return await this.db.transaction(executeEmpty);
        }
        return executeEmpty();
      }
      const processedData = await Promise.all(data.map(row => this.#processRowHashes(row, 'insert', tableName)));

      const insertGroups = new Map();
      processedData.forEach((row, index) => {
        const rowColumns = Object.keys(row);
        const signature = rowColumns.join('\u0000');
        let group = insertGroups.get(signature);
        if (!group) {
          group = { columns: rowColumns, rows: [] };
          insertGroups.set(signature, group);
        }
        group.rows.push({ row, index });
      });
      const statementCount = [...insertGroups.values()].reduce((total, group) => {
        if (group.columns.length === 0) return total + group.rows.length;
        const perChunk = Math.max(1, Math.min(500, Math.floor(10000 / group.columns.length)));
        return total + Math.ceil(group.rows.length / perChunk);
      }, 0);
      const executeChunks = async () => {
        let merged = null;
        let totalAffected = 0;
        let totalChanged = 0;
        let firstInsertId = 0;
        const orderedResults = new Array(processedData.length);
        let orderedFilled = 0;
        const recordResult = (result, chunkEntries = null) => {
          if (Array.isArray(result)) {
            if (!merged) merged = [];
            merged.push(...result);
            if (chunkEntries && result.length === chunkEntries.length) {
              chunkEntries.forEach((entry, i) => {
                if (orderedResults[entry.index] === undefined) orderedFilled++;
                orderedResults[entry.index] = result[i];
              });
            }
            totalAffected += Number(result.affectedRows) || result.length;
            totalChanged += result.changedRows !== undefined ? (Number(result.changedRows) || 0) : (Number(result.affectedRows) || result.length);
          } else {
            merged = result;
            totalAffected += Number(result?.affectedRows) || 0;
            totalChanged += result?.changedRows !== undefined ? (Number(result.changedRows) || 0) : (Number(result?.affectedRows) || 0);
          }
          if (!firstInsertId && result?.insertId) firstInsertId = result.insertId;
        };
        for (const group of insertGroups.values()) {
          if (group.columns.length === 0) {
            for (const entry of group.rows) {
              const emptySql = this.db?.grammar
                ? this.db.grammar.compileInsert(tableName, [], pkCol)
                : `INSERT INTO \`${tableName}\` VALUES ()`;
              recordResult(await this.db.query(emptySql, [], { table: tableName }), [entry]);
            }
            continue;
          }
          const rowsPerChunk = Math.max(1, Math.min(500, Math.floor(10000 / group.columns.length)));
          for (let start = 0; start < group.rows.length; start += rowsPerChunk) {
            const chunk = group.rows.slice(start, start + rowsPerChunk);
            const sql = this.db?.grammar
              ? this.db.grammar.compileInsertBatch(tableName, group.columns, chunk.length, pkCol)
              : `INSERT INTO \`${tableName}\` (${group.columns.map(col => `\`${sanitizeColumn(col)}\``).join(', ')}) VALUES ${chunk.map(() => `(${group.columns.map(() => '?').join(', ')})`).join(', ')}`;
            const values = chunk.flatMap(entry => group.columns.map(col => entry.row[col]));
            recordResult(await this.db.query(sql, values, { table: tableName }), chunk);
          }
        }
        const ordered = orderedFilled === processedData.length ? orderedResults : null;
        return { merged, ordered, totalAffected, totalChanged, firstInsertId };
      };
      // multi chunk batches run inside one transaction so a later chunk failure cannot leave earlier chunks committed
      const chunkCount = statementCount;
      const alreadyInTx = typeof this.db?.inTransaction === 'function' && this.db.inTransaction();
      const outcome = (chunkCount > 1 && !alreadyInTx && typeof this.db?.transaction === 'function')
        ? await this.db.transaction(executeChunks)
        : await executeChunks();
      const { merged, ordered, totalAffected, totalChanged, firstInsertId } = outcome;

      const cols = {};
      for (const col of columns) {
        if (!this.hashFields.includes(col)) cols[col] = true;
      }
      this.#notify('insert', cols);

      if (Array.isArray(merged)) {
        const resolvedRows = ordered || merged;
        resolvedRows.affectedRows = totalAffected;
        resolvedRows.changedRows = totalChanged;
        resolvedRows.insertId = firstInsertId;
        return resolvedRows;
      }
      return { ...(merged || {}), affectedRows: totalAffected, changedRows: totalChanged, insertId: firstInsertId };
    }
    return this.#insertRow(data);
  }

  async #insertRow(row) {
    const { tableName } = parseTableAlias(this.table);
    const processed = await this.#processRowHashes(row, 'insert', tableName);
    const result = await this.db.insert(tableName, processed);
    this.#notify('insert', this.#stripHashFields(processed));
    return result;
  }

  /**
   * save with new data (alias for `update`)
   * @param {object} data - column/value pairs to update
   * @returns {Promise<object>} `ResultSetHeader` (same as `update`)
   */
  async save(newData) {
    return this.update(newData);
  }

  /**
   * update rows matching a where clause, autohash sensitive fields
   * @param {object} data - columns to update
   * @param {object} [where={}] - conditions
   * @returns {Promise<object>} `ResultSetHeader` (with `affectedRows`, `changedRows`, `insertId`, `warningStatus`)
   */
  async update(data, where = {}) {
    await this.#ensureTable();
    this.#assertMutationSupported('update');
    const processed = await this.#processRowHashes(data, 'update');

    const setKeys = Object.keys(processed);
    if (setKeys.length === 0) {
      return { affectedRows: 0, changedRows: 0 };
    }
    const setStr = setKeys.map(k => `${this.#wrapColumn(k)} = ?`).join(',');
    const setParams = setKeys.map(k => processed[k]);
    const changed = this.#extractWherePayload(where, processed);
    return this.#runUpdate(setStr, setParams, where, changed);
  }

  async #mathMutation(column, amount = 1, extra = {}, where = {}, operator = '+') {
    const opName = operator === '+' ? 'increment' : 'decrement';
    const num = parseMathAmount(amount, opName);
    await this.#ensureTable();
    this.#assertMutationSupported(opName);
    const col = sanitizeColumn(column);
    const processed = await this.#processRowHashes(extra, 'update');

    const extraKeys = Object.keys(processed);
    const extraSet = extraKeys.length ? ', ' + extraKeys.map(k => `${this.#wrapColumn(k)} = ?`).join(', ') : '';
    const extraParams = extraKeys.map(k => processed[k]);
    const delta = operator === '+' ? num : -num;

    const setStr = `${this.#wrapColumn(col)} = ${this.#wrapColumn(col)} ${operator} ?${extraSet}`;
    const setParams = [num, ...extraParams];
    const changed = this.#extractWherePayload(where, { [col]: delta, ...processed });
    return this.#runUpdate(setStr, setParams, where, changed);
  }

  /**
   * increment a column by a given amount
   * @param {string} column - column name
   * @param {number} [amount=1] - increment amount
   * @param {object} [extra={}] - extra column/values to update
   * @param {object} [where={}] - conditions
   * @returns {Promise<object>} `ResultSetHeader`
   */
  async increment(column, amount = 1, extra = {}, where = {}) {
    return this.#mathMutation(column, amount, extra, where, '+');
  }

  /**
   * decrement a column by a given amount
   * @param {string} column - column name
   * @param {number} [amount=1] - decrement amount
   * @param {object} [extra={}] - extra column/values to update
   * @param {object} [where={}] - conditions
   * @returns {Promise<object>} `ResultSetHeader`
   */
  async decrement(column, amount = 1, extra = {}, where = {}) {
    return this.#mathMutation(column, amount, extra, where, '-');
  }

  /**
   * override which fields are autohashed
   * @param {string[]} fields - field names
   * @returns {TableQuery} chainable
   */
  setHashFields(fields) {
    this.hashFields = fields;
    return this;
  }

  /**
   * select the first row matching conditions
   * @param {object} [where={}] - column/value conditions
   * @returns {Promise<object|null>} row or null
   */
  async first(where = {}) {
    const qb = this.clone();
    if (where && Object.keys(where).length > 0) qb.where(where);
    qb.#state.limit = 1;
    const results = await qb.get();
    return results[0] || null;
  }

  /**
   * execute query with a condition and limit 1 returning first row or null
   * @param {string|object} column - column name or condition object
   * @param {*} [operatorOrValue] - operator or value
   * @param {*} [value] - value when operator is provided
   * @returns {Promise<object|null>} first row or null
   */
  async firstWhere(column, operatorOrValue, value) {
    const qb = this.clone();
    if (value !== undefined) {
      qb.where(column, operatorOrValue, value);
    } else if (operatorOrValue !== undefined) {
      qb.where(column, '=', operatorOrValue);
    } else {
      qb.where(column);
    }
    return qb.first();
  }

  /**
   * fetch the most recent rows ordered by a column descending
   * @param {number|null} [count=null] - number of rows; null returns a single row
   * @param {string} [column='created_at'] - column to order by
   * @returns {Promise<object|object[]|null>} row(s) or null
   */
  async latest(count = null, column = 'created_at') {
    const qb = this.clone();
    qb.orderBy(column, 'DESC');
    if (count === null || count === undefined) {
      qb.#state.limit = 1;
      const results = await qb.get();
      return results[0] || null;
    }
    const n = parseInt(count, 10);
    if (Number.isFinite(n) && n > 0) qb.#state.limit = n;
    return qb.get();
  }

  /**
   * extract a single column from all matching rows
   * @param {string} column - column name to pluck
   * @returns {Promise<Array>} array of column values
   */
  async pluck(column) {
    await this.#ensureTable();
    const prevSelects = this.#state.selects;
    const prevRawSelects = this.#state.rawSelects;
    this.#state.selects = [];
    this.#state.rawSelects = [{ expression: `${this.#wrapColumn(column)} AS value`, bindings: [] }];
    try {
      const { sql, params } = this.#buildSelectInternal(true, false);
      const rows = await this.db.query(sql, params, { table: this.table });
      return rows.map(r => r.value);
    } finally {
      this.#state.selects = prevSelects;
      this.#state.rawSelects = prevRawSelects;
    }
  }

  async #aggregate(fn, column = '*') {
    await this.#ensureTable();
    const { whereSql, params } = this.#buildWhere();
    const { havingSql, havingParams } = this.#buildHavings();
    const { joinSql, joinParams } = this.#buildJoins();
    const colAlias = fn.toUpperCase() === 'COUNT' ? 'cnt' : 'val';
    const distinctPrefix = (this.#state.distinct && column !== '*') ? 'DISTINCT ' : '';
    const colExpr = column === '*' ? '*' : `${distinctPrefix}${this.#wrapColumn(column)}`;
    const sql = `SELECT ${fn}(${colExpr}) as ${colAlias} FROM ${this.#wrapTable(this.table)}${joinSql}${whereSql}${havingSql}`;
    const allParams = [...joinParams, ...params, ...havingParams];
    if (this.#state.groups.length) {
      const groupSql = ` GROUP BY ${this.#state.groups.map(g => this.#wrapColumn(g)).join(', ')}`;
      const rows = await this.db.query(`${sql}${groupSql}`, allParams, { table: this.table });
      return rows;
    }
    const rows = await this.db.query(sql, allParams, { table: this.table });
    return rows?.[0]?.[colAlias] ?? null;
  }

  /**
   * determine if any matching records exist
   * @returns {Promise<boolean>}
   */
  async exists() {
    await this.#ensureTable();
    const clone = this.clone();
    clone.#state.selects = [];
    clone.#state.rawSelects = [{ expression: '1 as exist_check', bindings: [] }];
    clone.#state.orders = [];
    clone.#state.limit = 1;
    clone.#state.offset = null;
    const rows = await clone.get();
    return Array.isArray(rows) && rows.length > 0;
  }

  /**
   * determine if no matching records exist
   * @returns {Promise<boolean>}
   */
  async doesntExist() {
    return !(await this.exists());
  }

  /**
   * count matching records using sql COUNT(*)
   * @param {string} [column='*'] - column name or *
   * @returns {Promise<number>}
   */
  async count(column = '*') {
    if (this.#state.groups.length) {
      const rows = await this.#aggregate('COUNT', column);
      return rows?.length || 0;
    }
    const val = await this.#aggregate('COUNT', column);
    return val !== null ? Number(val) : 0;
  }

  /**
   * calculate the sum of values for a column
   * @param {string} column - column name
   * @returns {Promise<number>} sum or 0
   */
  async sum(column) {
    const val = await this.#aggregate('SUM', column);
    return val !== null ? Number(val) : 0;
  }

  /**
   * calculate the average value for a column
   * @param {string} column - column name
   * @returns {Promise<number|null>} average or null
   */
  async avg(column) {
    const val = await this.#aggregate('AVG', column);
    return val !== null ? Number(val) : null;
  }

  /**
   * find the minimum value of a column
   * @param {string} column - column name
   * @returns {Promise<any>} minimum value or null
   */
  async min(column) {
    return this.#aggregate('MIN', column);
  }

  /**
   * find the maximum value of a column
   * @param {string} column - column name
   * @returns {Promise<any>} maximum value or null
   */
  async max(column) {
    return this.#aggregate('MAX', column);
  }

  /**
   * delete rows matching conditions (requires at least one condition)
   * @param {object} [where={}] - column/value conditions
   * @returns {Promise<object>} mysql2 `ResultSetHeader` (with `affectedRows`, `warningStatus`)
   */
  async delete(where = {}) {
    await this.#ensureTable();
    this.#assertMutationSupported('delete');
    const { whereSql, whereParams } = this.#buildExternalWhere(where);

    if (!whereSql) {
      throw new DiagnosticError(
        `delete on "${this.table}" requires a where clause`,
        {
          for: 'where',
          received: where,
          expected: 'non empty where conditions or a chained .where() call',
          tip: 'chain .where() before .delete() or pass .delete({ id: 7 }) to prevent accidental full table deletes'
        }
      );
    }

    const { joinSql, joinParams } = this.#buildJoins();
    const { tableName, alias } = parseTableAlias(this.table);
    let result;

    if (this.#needsSubqueryMutation()) {
      const pk = typeof this.db?.getPrimaryKeys === 'function' ? await this.db.getPrimaryKeys(tableName) : 'id';
      const pkCols = normalizePrimaryKey(pk);
      const { conditionSql, orderParams } = this.#compileSubqueryCondition(tableName, alias, pkCols, joinSql, whereSql);
      const sql = `DELETE FROM ${this.#wrapTable(tableName)} ${conditionSql}`;
      result = await this.db.query(sql, [...joinParams, ...whereParams, ...orderParams], { table: tableName });
    } else {
      const { orderSql, orderParams, limitSql } = this.#buildMutationTail(!alias);
      const escapedTable = alias ? `${this.#wrapTable(tableName)} AS ${this.#wrapIdentifier(alias)}` : this.#wrapTable(tableName);
      const targetIdentifier = alias ? this.#wrapIdentifier(alias) : this.#wrapTable(tableName);

      const prefix = (this.#directMutation() && (this.#state.joins.length > 0 || alias))
        ? `DELETE ${targetIdentifier} FROM ${escapedTable}`
        : `DELETE FROM ${escapedTable}`;
      const sql = `${prefix}${joinSql}${whereSql}${orderSql}${limitSql}`;
      result = await this.db.query(sql, [...joinParams, ...whereParams, ...orderParams], { table: this.table });
    }

    this.#notify('delete', this.#extractWherePayload(where));
    return result;
  }
}

/**
 * wrap a value to force bcrypt hashing on insert
 * @param {string} value - plaintext value to hash
 * @returns {object}
 */
export function hash(value) {
  const wrapper = { value };
  Object.defineProperty(wrapper, SYM_HASH_VALUE, { value });
  return Object.freeze(wrapper);
}