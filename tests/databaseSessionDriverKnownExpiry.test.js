/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import DatabaseSessionDriver from '../core/session/DatabaseSessionDriver.js';
import Config from '../core/support/Config.js';

describe('DatabaseSessionDriver known expiry lru cap', () => {
  function createMockDb(queries) {
    return {
      driverName: 'sqlite',
      query: async (sql, params) => {
        queries.push({ sql, params });
        return [];
      },
      grammar: {
        compileTableCreation: () => 'CREATE TABLE sessions (id TEXT)',
        compileTableIndexes: () => '',
        compilePostTableIndexes: () => [],
        supportsTransactionalSchema: false,
        compileUpsert: () => 'UPSERT sessions'
      }
    };
  }

  beforeEach(() => {
    Config.register('app', { key: 'test-db-sess-key-32-chars!!!!' });
  });

  it('evicts the oldest entry when exceeding the 10000 cap', async () => {
    const queries = [];
    const driver = new DatabaseSessionDriver(createMockDb(queries));
    await driver.ensureTable();

    const exp = Date.now() + 60000;
    for (let i = 0; i < 10000; i++) {
      await driver.save(`sid-${i}`, { v: i }, exp, true);
    }
    await driver.save('sid-10000', { v: 10000 }, exp, true);

    queries.length = 0;
    await driver.save('sid-1', { v: 1 }, exp);
    assert.equal(queries.some(q => q.sql.startsWith('SELECT expires_at')), false, 'sid-1 must still be cached');

    queries.length = 0;
    await driver.save('sid-0', { v: 0 }, exp);
    assert.equal(queries.some(q => q.sql.startsWith('SELECT expires_at')), true, 'oldest sid-0 must have been evicted');
  });

  it('updating an existing entry does not evict other entries', async () => {
    const queries = [];
    const driver = new DatabaseSessionDriver(createMockDb(queries));
    await driver.ensureTable();

    const t1 = Date.now() + 60000;
    const t2 = Date.now() + 999999;
    await driver.save('sid-0', { v: 0 }, t1, true);
    await driver.save('sid-1', { v: 1 }, t1, true);
    await driver.save('sid-0', { v: 2 }, t2, true);

    queries.length = 0;
    await driver.save('sid-1', { v: 1 }, t1);
    assert.equal(queries.some(q => q.sql.startsWith('SELECT expires_at')), false);
  });

  it('coalesces concurrent ensureTable calls onto a single promise', async () => {
    let queryCalls = 0;
    const mockDb = {
      driverName: 'sqlite',
      query: async () => {
        queryCalls++;
        await new Promise(r => setTimeout(r, 20));
        return [];
      },
      grammar: {
        compileTableCreation: () => 'CREATE TABLE sessions (id TEXT)',
        compileTableIndexes: () => '',
        compilePostTableIndexes: () => [],
        supportsTransactionalSchema: false,
      }
    };
    const testDriver = new DatabaseSessionDriver(mockDb);
    await Promise.all([
      testDriver.ensureTable(),
      testDriver.ensureTable(),
      testDriver.ensureTable()
    ]);
    await testDriver.ensureTable();
    assert.equal(queryCalls, 1);
  });

  it('destroy removes session id from known expiry cache', async () => {
    const queries = [];
    const testDriver = new DatabaseSessionDriver(createMockDb(queries));
    await testDriver.ensureTable();
    const exp = Date.now() + 60000;
    await testDriver.save('sid-cleanup', { a: 1 }, exp, true);

    await testDriver.destroy('sid-cleanup');

    queries.length = 0;
    await testDriver.save('sid-cleanup', { a: 2 }, exp);
    assert.equal(queries.some(q => q.sql.startsWith('SELECT expires_at')), true);
  });
});