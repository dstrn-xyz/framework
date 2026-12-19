/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import assert from 'node:assert/strict';

export default class DatabaseAssertions {
  /**
   * @param {object} [app=null] - app instance or database connection used for assertions
   */
  constructor(app = null) {
    this.app = app;
  }

  #getDb() {
    if (this.app && (typeof this.app.table === 'function' || typeof this.app.query === 'function')) {
      return this.app;
    }
    return this.app?.db || null;
  }

  async #countRecords(table, match = {}) {
    const db = this.#getDb();
    assert.ok(db, 'database connection is not available for assertions');

    if (typeof db.table === 'function') {
      let query = db.table(table);
      if (typeof match === 'object' && match !== null) {
        for (const [col, val] of Object.entries(match)) {
          query = query.where(col, val);
        }
      }
      return await query.count();
    }

    if (typeof db.query === 'function') {
      const grammar = db.grammar;
      const wrapTbl = (t) => (grammar && typeof grammar.wrapTable === 'function') ? grammar.wrapTable(t) : `"${t}"`;
      const wrapCol = (c) => (grammar && typeof grammar.wrapColumn === 'function') ? grammar.wrapColumn(c) : `"${c}"`;
      const keys = Object.keys(match || {});
      const whereClause = keys.length > 0 ? ` WHERE ${keys.map(k => `${wrapCol(k)} = ?`).join(' AND ')}` : '';
      const params = keys.map(k => match[k]);
      const rows = await db.query(`SELECT COUNT(*) as count FROM ${wrapTbl(table)}${whereClause}`, params);
      const first = rows?.[0];
      if (keys.length === 0) {
        if (!first || typeof first !== 'object') {
          throw new Error(`count query for table "${table}" returned no count row`);
        }
        const rawCount = first.count ?? first['COUNT(*)'];
        if (rawCount === undefined || rawCount === null || rawCount === '' || typeof rawCount === 'boolean' || typeof rawCount === 'object') {
          throw new Error(`count query for table "${table}" returned a row without a count column`);
        }
        const count = Number(rawCount);
        if (!Number.isFinite(count)) {
          throw new Error(`count query for table "${table}" returned a non numeric count`);
        }
        return count;
      }
      const rawCount = first?.count ?? first?.['COUNT(*)'];
      if (rawCount !== undefined && rawCount !== null && rawCount !== '' && typeof rawCount !== 'boolean') {
        const count = Number(rawCount);
        if (!Number.isFinite(count)) {
          throw new Error(`count query for table "${table}" returned a non numeric count`);
        }
        return count;
      }
      return Array.isArray(rows) && keys.length > 0 ? rows.length : 0;
    }

    throw new Error('database instance does not support table() or query()');
  }

  /**
   * assert the table holds at least one record matching the given columns
   * @param {string} table - table name
   * @param {object} [match] - column equality conditions
   * @returns {Promise<DatabaseAssertions>} this instance for chaining
   * @throws {AssertionError} when no record matches or no database is available
   */
  async assertDatabaseHas(table, match) {
    const count = await this.#countRecords(table, match);
    assert.ok(
      count > 0,
      `expected table "${table}" to contain a record matching ${JSON.stringify(match)}, but found 0 matches`
    );
    return this;
  }

  /**
   * assert the table holds no record matching the given columns
   * @param {string} table - table name
   * @param {object} [match] - column equality conditions
   * @returns {Promise<DatabaseAssertions>} this instance for chaining
   * @throws {AssertionError} when a record matches or no database is available
   */
  async assertDatabaseMissing(table, match) {
    const count = await this.#countRecords(table, match);
    assert.strictEqual(
      count,
      0,
      `expected table "${table}" to have no records matching ${JSON.stringify(match)}, but found ${count} records`
    );
    return this;
  }

  /**
   * assert the table holds exactly the expected number of records
   * @param {string} table - table name
   * @param {number} expected - expected record count
   * @returns {Promise<DatabaseAssertions>} this instance for chaining
   * @throws {AssertionError} when the count differs or no database is available
   */
  async assertDatabaseCount(table, expected) {
    const count = await this.#countRecords(table);
    assert.strictEqual(
      count,
      expected,
      `expected table "${table}" to have ${expected} records, but found ${count}`
    );
    return this;
  }
}