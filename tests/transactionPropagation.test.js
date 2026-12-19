/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Database from '../core/database/Database.js';
import Model from '../core/database/Model.js';
import Config from '../core/support/Config.js';
import { getDriverState, setActiveApp, clearActiveApp } from './_internals.js';

const require = createRequire(import.meta.url);
const hasSqlite = (() => {
  try {
    const s = require('node:sqlite');
    return Boolean(s && s.DatabaseSync);
  } catch {
    return false;
  }
})();

describe('transaction connection propagation', () => {
  let db;
  let poolQueries;
  let connQueries;
  let mockConn;

  beforeEach(() => {
    poolQueries = [];
    connQueries = [];
    mockConn = {
      async beginTransaction() {
        connQueries.push({ method: 'beginTransaction' });
      },
      async commit() {
        connQueries.push({ method: 'commit' });
      },
      async rollback() {
        connQueries.push({ method: 'rollback' });
      },
      async query(sql, params = []) {
        connQueries.push({ method: 'query', sql, params });
        if (/DESCRIBE/i.test(sql)) {
          return [[{ Field: 'id', Key: 'PRI' }]];
        }
        if (/SHOW TABLES/i.test(sql)) {
          return [[{ Tables_in_test: 'users' }]];
        }
        return [[{ id: 1, name: 'satou' }]];
      },
      async execute(sql, params = []) {
        connQueries.push({ method: 'execute', sql, params });
        if (/INSERT/i.test(sql)) {
          return [{ insertId: 10, affectedRows: 1 }];
        }
        if (/UPDATE/i.test(sql) || /DELETE/i.test(sql)) {
          return [{ affectedRows: 1 }];
        }
        if (/DESCRIBE/i.test(sql)) {
          return [[{ Field: 'id', Key: 'PRI' }]];
        }
        return [[{ id: 10, name: 'satou' }]];
      },
      release() {
        connQueries.push({ method: 'release' });
      }
    };

    db = new Database();
    getDriverState(db.driver).pool = {
      async getConnection() {
        return mockConn;
      },
      async execute(sql, params = []) {
        poolQueries.push({ method: 'execute', sql, params });
        if (/INSERT/i.test(sql)) {
          return [{ insertId: 1, affectedRows: 1 }];
        }
        if (/DESCRIBE/i.test(sql)) {
          return [[{ Field: 'id', Key: 'PRI' }]];
        }
        return [[{ id: 1, name: 'tarou' }]];
      },
      async query(sql, params = []) {
        poolQueries.push({ method: 'query', sql, params });
        if (/DESCRIBE/i.test(sql)) {
          return [[{ Field: 'id', Key: 'PRI' }]];
        }
        if (/SHOW TABLES/i.test(sql)) {
          return [[{ Tables_in_test: 'users' }]];
        }
        return [[{ id: 1, name: 'tarou' }]];
      }
    };
  });

  afterEach(async () => {
    await db.close();
    clearActiveApp();
  });

  it('tracks transaction state and depth via inTransaction and transactionDepth', async () => {
    assert.equal(db.inTransaction(), false);
    assert.equal(db.transactionDepth, 0);
    assert.equal(db.currentConnection, null);

    await db.transaction(async (conn) => {
      assert.equal(db.inTransaction(), true);
      assert.equal(db.transactionDepth, 1);
      assert.equal(db.currentConnection, mockConn);

      await db.transaction(async () => {
        assert.equal(db.inTransaction(), true);
        assert.equal(db.transactionDepth, 2);
        assert.equal(db.currentConnection, mockConn);
      });

      assert.equal(db.inTransaction(), true);
      assert.equal(db.transactionDepth, 1);
      assert.equal(db.currentConnection, mockConn);
    });

    assert.equal(db.inTransaction(), false);
    assert.equal(db.transactionDepth, 0);
    assert.equal(db.currentConnection, null);
  });

  it('routes raw queries and query builder queries to transaction connection', async () => {
    await db.query('SELECT * FROM users');
    assert.equal(poolQueries.length, 1);
    assert.equal(connQueries.length, 0);

    await db.transaction(async () => {
      await db.query('SELECT * FROM users');
      await db.table('users').where('id', 10).get();
      await db.insert('users', { name: 'tarou' });
    });

    assert.equal(poolQueries.length, 1);
    const connExecutes = connQueries.filter(q => q.method === 'execute');
    assert.equal(connExecutes.length, 3);
  });

  it('transparently propagates transaction connection to active record models', async () => {
    setActiveApp({ db, models: {}, env: 'testing' });

    class User extends Model {
      static table = 'users';
      static guarded = [];
    }

    await db.transaction(async () => {
      const user = await User.create({ name: 'satou' });
      assert.ok(user instanceof User);
      await user.save({ name: 'satou updated' });
      await User.where('id', 10).first();
      await user.delete();
    });

    assert.equal(poolQueries.length, 0);
    const connExecutes = connQueries.filter(q => q.method === 'execute');
    assert.ok(connExecutes.length >= 4);
    assert.ok(connQueries.some(q => q.method === 'beginTransaction'));
    assert.ok(connQueries.some(q => q.method === 'commit'));
  });

  it('handles nested transactions using mysql savepoints', async () => {
    await db.transaction(async () => {
      await db.query('INSERT INTO users (name) VALUES (?)', ['outer']);

      await db.transaction(async () => {
        await db.query('INSERT INTO users (name) VALUES (?)', ['inner']);
      });

      await db.query('INSERT INTO users (name) VALUES (?)', ['outer 2']);
    });

    const queries = connQueries.map(q => q.sql || q.method);
    assert.ok(queries.includes('beginTransaction'));
    assert.ok(queries.includes('SAVEPOINT sp_1'));
    assert.ok(queries.includes('RELEASE SAVEPOINT sp_1'));
    assert.ok(queries.includes('commit'));
    assert.ok(queries.includes('release'));
  });

  it('rolls back to savepoint on inner transaction error and allows outer to commit', async () => {
    let outerCompleted = false;

    await db.transaction(async () => {
      await db.query('INSERT INTO users (name) VALUES (?)', ['outer']);

      try {
        await db.transaction(async () => {
          await db.query('INSERT INTO users (name) VALUES (?)', ['inner failing']);
          throw new Error('inner failure');
        });
      } catch (err) {
        assert.equal(err.message, 'inner failure');
      }

      await db.query('INSERT INTO users (name) VALUES (?)', ['outer recover']);
      outerCompleted = true;
    });

    assert.equal(outerCompleted, true);
    const queries = connQueries.map(q => q.sql || q.method);
    assert.ok(queries.includes('SAVEPOINT sp_1'));
    assert.ok(queries.includes('ROLLBACK TO SAVEPOINT sp_1'));
    assert.ok(!queries.includes('RELEASE SAVEPOINT sp_1'));
    assert.ok(queries.includes('commit'));
  });

  it('bypasses query cache inside transactions for fresh reads', async () => {
    db.queryCache.set('cached-key', { rows: [{ id: 999, name: 'stale' }], ts: Date.now(), tables: ['users'] });

    await db.transaction(async () => {
      const rows = await db.query('SELECT * FROM users', [], { cache: true });
      assert.equal(rows[0].id, 10);
    });
  });

  it('keeps concurrent transactions completely isolated in separate async contexts', async () => {
    const conn1Queries = [];
    const conn2Queries = [];

    const mockConn1 = {
      async beginTransaction() { conn1Queries.push('begin'); },
      async commit() { conn1Queries.push('commit'); },
      async rollback() { },
      async execute(sql, params) { conn1Queries.push({ sql, params }); return [[{ id: 1, name: 'tx1' }]]; },
      async query(sql) { return [[{ Field: 'id', Key: 'PRI' }]]; },
      release() { conn1Queries.push('release'); }
    };

    const mockConn2 = {
      async beginTransaction() { conn2Queries.push('begin'); },
      async commit() { conn2Queries.push('commit'); },
      async rollback() { },
      async execute(sql, params) { conn2Queries.push({ sql, params }); return [[{ id: 2, name: 'tx2' }]]; },
      async query(sql) { return [[{ Field: 'id', Key: 'PRI' }]]; },
      release() { conn2Queries.push('release'); }
    };

    let checkoutCount = 0;
    getDriverState(db.driver).pool.getConnection = async () => {
      checkoutCount++;
      return checkoutCount === 1 ? mockConn1 : mockConn2;
    };

    await Promise.all([
      db.transaction(async () => {
        await db.query('SELECT * FROM users WHERE id = ?', [1]);
        await db.query('UPDATE users SET name = ? WHERE id = ?', ['updated1', 1]);
      }),
      db.transaction(async () => {
        await db.query('SELECT * FROM users WHERE id = ?', [2]);
        await db.query('UPDATE users SET name = ? WHERE id = ?', ['updated2', 2]);
      })
    ]);

    assert.equal(conn1Queries.filter(q => q.sql).length, 2);
    assert.equal(conn2Queries.filter(q => q.sql).length, 2);
    assert.equal(conn1Queries.find(q => q.sql?.startsWith('SELECT'))?.params[0], 1);
    assert.equal(conn2Queries.find(q => q.sql?.startsWith('SELECT'))?.params[0], 2);
  });

  it('handles multi level savepoint nesting up to depth 3', async () => {
    await db.transaction(async () => {
      assert.equal(db.transactionDepth, 1);
      await db.transaction(async () => {
        assert.equal(db.transactionDepth, 2);
        await db.transaction(async () => {
          assert.equal(db.transactionDepth, 3);
          await db.query('SELECT 1');
        });
        assert.equal(db.transactionDepth, 2);
      });
      assert.equal(db.transactionDepth, 1);
    });

    const queries = connQueries.map(q => q.sql || q.method);
    assert.ok(queries.includes('SAVEPOINT sp_1'));
    assert.ok(queries.includes('SAVEPOINT sp_2'));
    assert.ok(queries.includes('RELEASE SAVEPOINT sp_2'));
    assert.ok(queries.includes('RELEASE SAVEPOINT sp_1'));
    assert.ok(queries.includes('commit'));
  });

  it('resumes pool queries after transaction rollback', async () => {
    let threw = false;
    try {
      await db.transaction(async () => {
        await db.query('INSERT INTO users (name) VALUES (?)', ['will fail']);
        throw new Error('boom');
      });
    } catch {
      threw = true;
    }

    assert.equal(threw, true);
    assert.equal(db.inTransaction(), false);
    assert.equal(db.transactionDepth, 0);
    assert.equal(db.currentConnection, null);

    await db.query('SELECT * FROM users');
    assert.equal(poolQueries.length, 1);
  });
});

describe('transaction sqlite sibling nested rollback', { skip: !hasSqlite ? 'sqlite requires node:sqlite' : false }, () => {
  let db;

  beforeEach(async () => {
    Config.register('app', { key: 'test-app-key-32-bytes-long-for-tests!!' });
    db = new Database({ driver: 'sqlite', name: ':memory:' });
    setActiveApp({ db, models: {}, env: 'testing' });
  });

  afterEach(async () => {
    if (db) await db.close();
    clearActiveApp();
  });

  it('does not commit a failed sibling nested transaction', async () => {
    await db.query('CREATE TABLE tx_items (id INTEGER PRIMARY KEY AUTOINCREMENT, val TEXT)');
    await db.transaction(async () => {
      await Promise.all([
        db.transaction(async () => {
          await db.query("INSERT INTO tx_items (val) VALUES ('committed')");
        }),
        db.transaction(async () => {
          await db.query("INSERT INTO tx_items (val) VALUES ('failed')");
          throw new Error('sibling fail');
        }).catch(() => { })
      ]);
    });
    const rows = await db.table('tx_items').get();
    assert.deepEqual(rows.map(r => r.val), ['committed']);
  });
});