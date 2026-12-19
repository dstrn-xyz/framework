/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Config from '../core/support/Config.js';
import Database from '../core/database/Database.js';
import { makeSchema } from '../core/database/Schema.js';

const require = createRequire(import.meta.url);
const hasSqlite = (() => {
  try {
    const s = require('node:sqlite');
    return Boolean(s && s.DatabaseSync);
  } catch {
    return false;
  }
})();

async function withGatedQuery(db, marker, fn) {
  const driver = db.driver;
  const original = driver.query.bind(driver);
  let releaseGate;
  const gate = new Promise(resolve => { releaseGate = resolve; });
  let gated = false;
  driver.query = async (sql, params, options = {}) => {
    const result = await original(sql, params, options);
    if (!gated && sql.includes(marker)) {
      gated = true;
      await gate;
    }
    return result;
  };
  const pending = fn();
  for (let i = 0; i < 200 && !gated; i++) await new Promise(resolve => setTimeout(resolve, 2));
  return {
    pending,
    release: () => releaseGate(),
    restore: () => { driver.query = original; },
    wasGated: () => gated
  };
}
import LruMap from '../core/support/LruMap.js';
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';
import { hashParams } from '../core/database/SqlHelpers.js';
import QueryAdvisor from '../core/database/QueryAdvisor.js';
import RequestContext from '../core/http/RequestContext.js';
import App from '../core/App.js';
import Request from '../core/http/Request.js';
import { getDriverState, reqBridge, setActiveApp, clearActiveApp, getActiveApp } from './_internals.js';
import { withQueryFlags } from '../core/database/ModelState.js';

describe('database query classification', () => {
  const db = new Database({ host: 'localhost', name: 'test' });

  it('correctly classifies SELECT, SHOW, DESCRIBE, EXPLAIN as isSelect', async () => {
    getDriverState(db.driver).pool = {
      async execute(sql, params) {
        return [[]];
      }
    };

    db.queryCache.clear();
    await db.query('SELECT * FROM users', [], { cache: true });
    assert.equal(db.queryCache.size, 1);

    db.queryCache.clear();
    await db.query('WITH cte AS (SELECT 1) SELECT * FROM cte', [], { cache: true });
    assert.equal(db.queryCache.size, 1);

    db.queryCache.clear();
    await db.query('SHOW TABLES', [], { cache: true });
    assert.equal(db.queryCache.size, 1);
  });

  it('correctly classifies mutations as not isSelect', async () => {
    db.queryCache.clear();
    db.queryCache.set('some-key', { rows: [], ts: Date.now(), tables: ['users'] });

    getDriverState(db.driver).pool = {
      async execute(sql, params) {
        return [[]];
      }
    };

    await db.query('UPDATE users SET name = ? WHERE id = ?', ['Satou', 1]);
    assert.equal(db.queryCache.size, 0);
  });

  it('invalidates cached entries for SELECT, INSERT, UPDATE, DELETE tables', async () => {
    getDriverState(db.driver).pool = { async execute() { return [[]]; } };
    db.queryCache.clear();
    db.queryCache.set('u', { rows: [], ts: Date.now(), tables: ['users'] });
    db.queryCache.set('p', { rows: [], ts: Date.now(), tables: ['posts'] });
    db.queryCache.set('c', { rows: [], ts: Date.now(), tables: ['comments'] });
    db.queryCache.set('o', { rows: [], ts: Date.now(), tables: ['orders'] });

    await db.query('INSERT INTO users (name) VALUES (?)', ['a']);
    assert.equal(db.queryCache.has('u'), false);
    assert.equal(db.queryCache.has('p'), true);

    await db.query('UPDATE posts SET title = ?', ['b']);
    assert.equal(db.queryCache.has('p'), false);

    await db.query('DELETE FROM comments WHERE id = ?', [1]);
    assert.equal(db.queryCache.has('c'), false);

    await db.query('DELETE `users` FROM `users` INNER JOIN `orders` ON `orders`.`user_id` = `users`.`id`');
    assert.equal(db.queryCache.has('o'), true);
  });

  it('invalidates cached entries with schema.table for INSERT/UPDATE/DELETE', async () => {
    getDriverState(db.driver).pool = { async execute() { return [[]]; } };
    db.queryCache.clear();
    db.queryCache.set('u', { rows: [], ts: Date.now(), tables: ['users'] });
    db.queryCache.set('p', { rows: [], ts: Date.now(), tables: ['posts'] });
    db.queryCache.set('c', { rows: [], ts: Date.now(), tables: ['comments'] });

    await db.query('INSERT INTO myapp.users (name) VALUES (?)', ['a']);
    assert.equal(db.queryCache.has('u'), false);
    await db.query('UPDATE myapp.posts SET title = ?', ['b']);
    assert.equal(db.queryCache.has('p'), false);
    await db.query('DELETE FROM myapp.comments WHERE id = ?', [1]);
    assert.equal(db.queryCache.has('c'), false);
  });

  it('rejects underscore prefixed query options', async () => {
    await assert.rejects(
      () => db.query('SELECT 1', [], { _skipBatch: true }),
      (err) => err instanceof DiagnosticError && err.isDiagnostic === true && err.received === '_skipBatch'
    );
    await assert.rejects(
      () => db.query('SELECT 1', [], { _anything: 1 }),
      (err) => err instanceof DiagnosticError && err.received === '_anything'
    );
  });

  it('query cache key is bounded for large params', async () => {
    db.queryCache.clear();
    getDriverState(db.driver).pool = {
      async execute(sql, params) { return [[{ id: 1, name: 'a' }]]; }
    };
    const big = 'x'.repeat(64 * 1024);
    const t0 = Date.now();
    await db.query('SELECT * FROM users WHERE name = ?', [big], { cache: true });
    const t1 = Date.now();
    assert.ok(t1 - t0 < 100, `cache key for big param took ${t1 - t0}ms`);
    assert.equal(db.queryCache.size, 1);
  });

  it('prevents query cache collision when earlier parameters are large', () => {
    const largeStringA = 'a'.repeat(9000);
    const largeStringB = 'b'.repeat(9000);

    const key1 = hashParams([largeStringA, 1]);
    const key2 = hashParams([largeStringA, 2]);
    const key3 = hashParams([largeStringB, 1]);

    assert.notEqual(key1, key2);
    assert.notEqual(key1, key3);
    assert.notEqual(key2, key3);
  });

  it('computes distinct parameter hashes for different Uint8Array contents with same length', () => {
    const u1 = new Uint8Array([1, 2, 3, 4]);
    const u2 = new Uint8Array([4, 3, 2, 1]);
    const buf1 = Buffer.from([1, 2, 3, 4]);

    const key1 = hashParams([u1]);
    const key2 = hashParams([u2]);
    const keyBuf = hashParams([buf1]);

    assert.notEqual(key1, key2);
    assert.equal(key1, keyBuf);
  });

  it('insert rejects invalid table names', async () => {
    getDriverState(db.driver).pool = { async execute() { return [[]]; } };
    await assert.rejects(() => db.insert('!@#', { name: 'a' }), /invalid table name/);
    await assert.rejects(() => db.insert('', { name: 'a' }), /non empty string/);
    await assert.rejects(() => db.insert(null, { name: 'a' }), /non empty string/);
  });

  it('insert strips to a sanitized table name and runs the query', async () => {
    let capturedSql = null;
    getDriverState(db.driver).pool = { async execute(sql) { capturedSql = sql; return [[{ insertId: 1, affectedRows: 1 }]]; } };
    await db.insert('users', { name: 'a' });
    assert.ok(capturedSql.includes('`users`'));
  });

  it('insert invalidates query cache for the affected table', async () => {
    getDriverState(db.driver).pool = { async execute() { return [[{ insertId: 1, affectedRows: 1 }]]; } };
    db.queryCache.set('users:active', { tables: ['users'], result: [{ id: 1 }] });
    assert.equal(db.queryCache.has('users:active'), true);
    await db.insert('users', { name: 'tarou' });
    assert.equal(db.queryCache.has('users:active'), false);
  });

  it('insert generates INSERT INTO table VALUES () when data is an empty object', async () => {
    let capturedSql = null;
    let capturedParams = null;
    getDriverState(db.driver).pool = {
      async execute(sql, params) {
        capturedSql = sql;
        capturedParams = params;
        return [[{ insertId: 1, affectedRows: 1 }]];
      }
    };
    await db.insert('logs', {});
    assert.equal(capturedSql, 'INSERT INTO `logs` VALUES ()');
    assert.deepEqual(capturedParams, []);
  });

  it('transaction attaches rollback error and calls release on success', async () => {
    let released = false;
    let beginCalled = false;
    let commitCalled = false;
    const fakePool = {
      async getConnection() {
        beginCalled = true;
        return {
          async beginTransaction() { },
          async commit() { commitCalled = true; },
          async rollback() { },
          release() { released = true; }
        };
      }
    };
    getDriverState(db.driver).pool = fakePool;
    const result = await db.transaction(async (conn) => 'ok');
    assert.equal(result, 'ok');
    assert.ok(beginCalled);
    assert.ok(commitCalled);
    assert.ok(released);
  });

  it('transaction attaches rollback error when fn throws and rollback fails', async () => {
    let released = false;
    const rollbackErr = new Error('rollback failed');
    const fakePool = {
      async getConnection() {
        return {
          async beginTransaction() { },
          async commit() { },
          async rollback() { throw rollbackErr; },
          release() { released = true; }
        };
      }
    };
    getDriverState(db.driver).pool = fakePool;
    const fnErr = new Error('fn failed');
    let caught = null;
    try {
      await db.transaction(async () => { throw fnErr; });
    } catch (e) {
      caught = e;
    }
    assert.equal(caught, fnErr);
    assert.equal(caught.rollbackError, rollbackErr);
    assert.ok(released);
  });
});

describe('database query cache LRU eviction', () => {
  let db;

  beforeEach(() => {
    Config.register('database', { queryCache: { maxEntries: 3 } });
    db = new Database();
    getDriverState(db.driver).pool = { async execute() { return [[]]; } };
  });

  it('global query cache is an LruMap sized by database.queryCache.maxEntries', () => {
    assert.ok(db.queryCache instanceof LruMap);
    assert.equal(db.queryCache.maxSize, 3);
  });

  it('evicts least recently used cached entry on overflow via direct set/get API', () => {
    const cache = db.queryCache;
    cache.clear();
    cache.set('a', { rows: [], ts: Date.now(), tables: [] });
    cache.set('b', { rows: [], ts: Date.now(), tables: [] });
    cache.set('c', { rows: [], ts: Date.now(), tables: [] });
    cache.get('a');
    cache.set('d', { rows: [], ts: Date.now(), tables: [] });
    assert.equal(cache.size, 3);
    assert.equal(cache.has('a'), true, 'a was touched and must survive');
    assert.equal(cache.has('b'), false, 'b is the LRU entry and must be evicted');
    assert.equal(cache.has('c'), true);
    assert.equal(cache.has('d'), true);
  });

  it('cached SELECT hit repositions the entry without re reading from pool', async () => {
    let executeCalls = 0;
    getDriverState(db.driver).pool = { async execute() { executeCalls++; return [[{ id: 1 }]]; } };
    db.queryCache.clear();
    await db.query('SELECT * FROM a', [], { cache: true });
    await db.query('SELECT * FROM b', [], { cache: true });
    await db.query('SELECT * FROM c', [], { cache: true });

    executeCalls = 0;
    await db.query('SELECT * FROM a', [], { cache: true });
    assert.equal(executeCalls, 0, 'second SELECT a must be a cache hit and skip pool.execute');

    await db.query('SELECT * FROM d', [], { cache: true });
    assert.equal(executeCalls, 1, 'd is uncached and must hit pool exactly once');
    assert.equal(db.queryCache.size, 3);
  });

  it('mutation invalidates matching table entries through LruMap.entries()', async () => {
    getDriverState(db.driver).pool = { async execute() { return [[]]; } };
    db.queryCache.clear();
    db.queryCache.set('k1', { rows: [], ts: Date.now(), tables: ['users'] });
    db.queryCache.set('k2', { rows: [], ts: Date.now(), tables: ['posts'] });
    db.queryCache.set('k3', { rows: [], ts: Date.now(), tables: ['users'] });

    await db.query('UPDATE users SET x = 1', []);
    assert.equal(db.queryCache.has('k1'), false, 'users entry k1 must be invalidated by UPDATE users');
    assert.equal(db.queryCache.has('k2'), true, 'posts entry k2 must survive UPDATE users');
    assert.equal(db.queryCache.has('k3'), false, 'users entry k3 must be invalidated by UPDATE users');
  });

  it('clears query cache when driverName changes', () => {
    db.queryCache.set('sample', { rows: [{ id: 1 }], ts: Date.now(), tables: ['users'] });
    assert.equal(db.queryCache.size, 1);
    db.driverName = 'pgsql';
    assert.equal(db.queryCache.size, 0);
  });
});

describe('database port configuration', () => {
  it('defaults port to 3306 when not specified in config', () => {
    Config.register('database', { host: 'localhost', user: 'root', pass: '', name: 'test' });
    const db = new Database();
    assert.equal(db.cfg.port, 3306);
  });

  it('uses custom port when specified as number in config', () => {
    Config.register('database', { host: 'localhost', port: 3307, user: 'root', pass: '', name: 'test' });
    const db = new Database();
    assert.equal(db.cfg.port, 3307);
  });

  it('casts string port from env/config to number', () => {
    Config.register('database', { host: 'localhost', port: '3308', user: 'root', pass: '', name: 'test' });
    const db = new Database();
    assert.equal(db.cfg.port, 3308);
  });
});

describe('database dropAllTables', () => {
  it('disables foreign keys and drops all tables and views in batch statements', async () => {
    const executed = [];
    const db = new Database();
    getDriverState(db.driver).pool = {
      getConnection: async () => ({
        beginTransaction: async () => { },
        commit: async () => { },
        rollback: async () => { },
        release: () => { },
        query: async (sql) => {
          executed.push(sql);
          if (sql === 'SHOW FULL TABLES') {
            return [[
              { Tables_in_db: 'users', Table_type: 'BASE TABLE' },
              { Tables_in_db: 'posts', Table_type: 'BASE TABLE' },
              { Tables_in_db: 'active_users', Table_type: 'VIEW' }
            ]];
          }
          return [];
        }
      })
    };

    await db.dropAllTables();
    assert.equal(executed[0], 'SET FOREIGN_KEY_CHECKS = 0');
    assert.ok(executed.includes('DROP VIEW IF EXISTS `active_users`'));
    assert.ok(executed.includes('DROP TABLE IF EXISTS `users`, `posts`'));
    assert.equal(executed[executed.length - 1], 'SET FOREIGN_KEY_CHECKS = 1');
  });

  it('does not instantiate driver on close when uninitialized', async () => {
    const db = new Database({ host: '127.0.0.1', port: 1 });
    await db.close();
    assert.equal(db.inTransaction(), false);
  });

  it('rejects queries containing undefined bind parameters', async () => {
    const db = new Database();
    await assert.rejects(
      () => db.query('SELECT * FROM users WHERE id = ?', [undefined]),
      {
        name: 'DiagnosticError',
        message: 'bind parameters must not contain undefined'
      }
    );
  });

  it('does not run query advisor on transaction connection queries', async () => {
    const origApp = getActiveApp();
    const origAnalyze = QueryAdvisor.analyze;
    let advisorCalls = 0;
    let testApp = null;
    try {
      Config.register('app', { env: 'local', debug: true });
      testApp = new App({ enableWatcher: false, enableQueue: false });
      QueryAdvisor.analyze = () => { advisorCalls++; };
      const db = new Database();
      getDriverState(db.driver).pool = {
        async execute() { return [[]]; },
        async query() { return [[]]; }
      };

      const req = new Request({ url: '/', method: 'GET', headers: {} }, testApp);
      reqBridge.ensureCold(req).debug = { queries: [] };
      await RequestContext.run(req, async () => {
        await db.query('SELECT * FROM users', [], { txConn: { execute: async () => [[]], query: async () => [[]] } });
        assert.equal(advisorCalls, 0);

        await db.query('SELECT * FROM users', []);
        assert.equal(advisorCalls, 1);
      });
    } finally {
      if (testApp) await testApp.close();
      if (origApp) setActiveApp(origApp);
      else clearActiveApp();
      Config.register('app', {});
      QueryAdvisor.analyze = origAnalyze;
    }
  });

  it('preserves withQueryFlags skipTrack across db.insert', async () => {
    const origApp = getActiveApp();
    let testApp = null;
    try {
      Config.register('app', { env: 'local', debug: true });
      testApp = new App({ enableWatcher: false, enableQueue: false });
      const db = new Database();
      getDriverState(db.driver).pool = {
        async execute() { return [{ insertId: 1 }]; },
        async query() { return [{ insertId: 1 }]; }
      };

      const req = new Request({ url: '/', method: 'GET', headers: {} }, testApp);
      const cold = reqBridge.ensureCold(req);
      cold.debug = { queries: [] };

      await RequestContext.run(req, async () => {
        await db.insert('audit_logs', { action: 'ping' }, withQueryFlags({ skipTrack: true }));
        assert.equal(cold.debug.queries.length, 0);

        await db.insert('audit_logs', { action: 'tracked' });
        assert.equal(cold.debug.queries.length, 1);
      });
    } finally {
      if (testApp) await testApp.close();
      if (origApp) setActiveApp(origApp);
      else clearActiveApp();
      Config.register('app', {});
    }
  });
});

describe('database sqlite transaction visibility and ddl invalidation', () => {
  it('serializes outside context selects behind an active transaction and never caches the phantom after rollback', async () => {
    const db = new Database({ driver: 'sqlite', name: ':memory:' });
    try {
      await db.query('CREATE TABLE scores (id INTEGER PRIMARY KEY, score INTEGER)');
      let releaseTx;
      const gate = new Promise((res) => { releaseTx = res; });
      let outsideSettled = false;
      const txPromise = db.transaction(async () => {
        await db.query('INSERT INTO scores (score) VALUES (777)');
        await gate;
        throw new Error('rollback please');
      }).catch((err) => {
        assert.equal(err.message, 'rollback please');
      });
      await new Promise((r) => setTimeout(r, 30));
      const outsidePromise = db.query('SELECT COUNT(*) AS c FROM scores WHERE score = 777', [], { cache: true }).then((rows) => {
        outsideSettled = true;
        return rows;
      });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(outsideSettled, false);
      releaseTx();
      await txPromise;
      const rows = await outsidePromise;
      assert.equal(rows[0].c, 0);
      const cached = await db.query('SELECT COUNT(*) AS c FROM scores WHERE score = 777', [], { cache: true });
      assert.equal(cached[0].c, 0);
    } finally {
      await db.close().catch(() => {});
    }
  });

  it('clears statement and metadata caches after raw ddl through query', async () => {
    const db = new Database({ driver: 'sqlite', name: ':memory:' });
    try {
      await db.query('CREATE TABLE later (id INTEGER PRIMARY KEY, name TEXT)');
      const colsBefore = await db.getTableColumns('later');
      assert.equal(colsBefore.has('name'), true);
      await db.query('DROP TABLE later');
      await db.query('CREATE TABLE later (id INTEGER PRIMARY KEY, title TEXT)');
      const colsAfter = await db.getTableColumns('later');
      assert.equal(colsAfter.has('title'), true);
      assert.equal(colsAfter.has('name'), false);
      await db.query("INSERT INTO later (title) VALUES ('hello')");
      const rows = await db.query('SELECT * FROM later');
      assert.equal(rows[0].title, 'hello');
    } finally {
      await db.close().catch(() => {});
    }
  });

  it('throws on reuse after close', async () => {
    const db = new Database({ driver: 'sqlite', name: ':memory:' });
    await db.query('CREATE TABLE t (id INTEGER PRIMARY KEY)');
    await db.close();
    await assert.rejects(
      () => db.query('SELECT * FROM t'),
      (err) => err.isDiagnostic && /closed/.test(err.message)
    );

    db.driverName = db.driverName;
    const rows = await db.query('SELECT 1 AS one');
    assert.equal(rows[0].one, 1);
    await db.close();
  });

  it('omits bind params from tracking queries while keeping them on the local debug path', async () => {
    const origApp = getActiveApp();
    let testApp = null;
    try {
      Config.register('app', { env: 'local', debug: true });
      testApp = new App({ enableWatcher: false, enableQueue: false });
      const db = new Database();
      getDriverState(db.driver).pool = {
        async execute() { return [[]]; },
        async query() { return [[]]; }
      };

      const req = new Request({ url: '/', method: 'GET', headers: {} }, testApp);
      const cold = reqBridge.ensureCold(req);
      cold.debug = { queries: [] };
      cold.trackingQueries = [];

      await RequestContext.run(req, async () => {
        await db.query('SELECT * FROM users WHERE token = ?', ['secret-token']);
      });

      assert.equal(cold.trackingQueries.length, 1);
      assert.equal(cold.trackingQueries[0].sql, 'SELECT * FROM users WHERE token = ?');
      assert.equal('params' in cold.trackingQueries[0], false);
      assert.equal(typeof cold.trackingQueries[0].ms, 'number');
      assert.deepEqual(cold.debug.queries[0].params, ['secret-token']);
    } finally {
      if (testApp) await testApp.close();
      if (origApp) setActiveApp(origApp);
      else clearActiveApp();
      Config.register('app', {});
    }
  });

  it('keeps transaction connection out of tracked debug queries', async () => {
    const origApp = getActiveApp();
    let testApp = null;
    try {
      Config.register('app', { env: 'local', debug: true });
      testApp = new App({ enableWatcher: false, enableQueue: false });
      const db = new Database();
      getDriverState(db.driver).pool = {
        async execute() { return [[]]; },
        async query() { return [[]]; }
      };

      const req = new Request({ url: '/', method: 'GET', headers: {} }, testApp);
      const cold = reqBridge.ensureCold(req);
      cold.debug = { queries: [] };

      const txConn = {
        label: 'tx',
        async execute() { return [[]]; },
        async query() { return [[]]; }
      };
      txConn.self = txConn;
      await RequestContext.run(req, async () => {
        await db.query('SELECT * FROM users WHERE id = ?', [1], { txConn });
      });

      assert.equal(cold.debug.queries.length, 1);
      assert.equal(cold.debug.queries[0].tx, true);
      assert.equal('txConn' in cold.debug.queries[0], false);
      assert.equal(typeof JSON.stringify(cold.debug.queries), 'string');
    } finally {
      if (testApp) await testApp.close();
      if (origApp) setActiveApp(origApp);
      else clearActiveApp();
      Config.register('app', {});
    }
  });

  it('rejects unknown query options', async () => {
    const db = new Database({ driver: 'sqlite', name: ':memory:' });
    try {
      await assert.rejects(
        () => db.query('SELECT 1', [], { bogus: true }),
        (err) => err.isDiagnostic && /unknown query option/.test(err.message)
      );
    } finally {
      await db.close().catch(() => {});
    }
  });
});

describe('database sqlite query cache and schema constraints', { skip: !hasSqlite ? 'sqlite requires node:sqlite' : false }, () => {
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

  it('does not poison global cache with a pre-write read finishing after the write', async () => {
    await db.query('CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT)');
    await db.query("INSERT INTO items (id, val) VALUES (1, 'old')");
    const driver = db.driver;
    const originalQuery = driver.query.bind(driver);
    let releaseGate;
    const gate = new Promise(resolve => { releaseGate = resolve; });
    let gated = false;
    driver.query = async (sql, params, options = {}) => {
      const result = await originalQuery(sql, params, options);
      if (!gated && sql.includes('SELECT val FROM items')) {
        gated = true;
        await gate;
      }
      return result;
    };
    try {
      const pending = db.query('SELECT val FROM items WHERE id = ?', [1], { cache: true, ttl: 60000 });
      for (let i = 0; i < 100 && !gated; i++) await new Promise(resolve => setTimeout(resolve, 2));
      assert.equal(gated, true);
      await db.query("UPDATE items SET val = 'new' WHERE id = 1");
      releaseGate();
      const staleRead = await pending;
      assert.equal(staleRead[0].val, 'old');
      const after = await db.query('SELECT val FROM items WHERE id = ?', [1], { cache: true, ttl: 60000 });
      assert.equal(after[0].val, 'new');
    } finally {
      driver.query = originalQuery;
    }
  });

  it('does not poison caches with a gated union read finishing after a write', async () => {
    await db.query('CREATE TABLE union_a (id INTEGER PRIMARY KEY, val INTEGER)');
    await db.query('CREATE TABLE union_b (id INTEGER PRIMARY KEY, val INTEGER)');
    await db.query('INSERT INTO union_a (val) VALUES (1)');
    const unionSql = 'SELECT val FROM union_a UNION ALL SELECT val FROM union_b ORDER BY val';

    const gatedGlobal = await withGatedQuery(db, 'UNION ALL', () => db.query(unionSql, [], { cache: true, ttl: 60000 }));
    assert.equal(gatedGlobal.wasGated(), true);
    await db.query('INSERT INTO union_b (val) VALUES (2)');
    gatedGlobal.release();
    const firstGlobal = await gatedGlobal.pending;
    gatedGlobal.restore();
    assert.deepEqual(firstGlobal.map(r => r.val), [1]);
    const afterGlobal = await db.query(unionSql, [], { cache: true, ttl: 60000 });
    assert.deepEqual(afterGlobal.map(r => r.val), [1, 2]);

    await db.query('CREATE TABLE union_c (id INTEGER PRIMARY KEY, val INTEGER)');
    await db.query('CREATE TABLE union_d (id INTEGER PRIMARY KEY, val INTEGER)');
    await db.query('INSERT INTO union_c (val) VALUES (1)');
    const memoUnionSql = 'SELECT val FROM union_c UNION ALL SELECT val FROM union_d ORDER BY val';
    await RequestContext.run({}, async () => {
      const gatedMemo = await withGatedQuery(db, 'UNION ALL', () => db.query(memoUnionSql, [], { cache: true, ttl: 60000 }));
      assert.equal(gatedMemo.wasGated(), true);
      await db.query('INSERT INTO union_d (val) VALUES (2)');
      gatedMemo.release();
      const firstMemo = await gatedMemo.pending;
      gatedMemo.restore();
      assert.deepEqual(firstMemo.map(r => r.val), [1]);
      const afterMemo = await db.query(memoUnionSql, [], { cache: true, ttl: 60000 });
      assert.deepEqual(afterMemo.map(r => r.val), [1, 2]);
    });
  });

  it('expires global cache hits by stored ttl not caller ttl', async () => {
    await db.query('CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT)');
    await db.query("INSERT INTO items (id, val) VALUES (1, 'old')");
    const first = await db.query('SELECT val FROM items WHERE id = ?', [1], { cache: true, ttl: 1 });
    assert.equal(first[0].val, 'old');
    await db.driver.query("UPDATE items SET val = 'new' WHERE id = 1");
    await new Promise(resolve => setTimeout(resolve, 20));
    const second = await db.query('SELECT val FROM items WHERE id = ?', [1], { cache: true, ttl: 60000 });
    assert.equal(second[0].val, 'new');
  });

  it('enforces sqlite enum check constraints', async () => {
    const schema = makeSchema(db);
    await schema.create('enum_items', (t) => {
      t.id();
      t.enum('status', ['active', 'inactive']).defaultTo('active');
    });
    await db.query("INSERT INTO enum_items (status) VALUES ('active')");
    await assert.rejects(db.query("INSERT INTO enum_items (status) VALUES ('bogus')"));
    const rows = await db.table('enum_items').get();
    assert.equal(rows.length, 1);

    await schema.create('enum_alter_items', (t) => {
      t.id();
    });
    await schema.table('enum_alter_items', (t) => {
      t.enum('status', ['active', 'inactive']).nullable();
    });
    await db.query("INSERT INTO enum_alter_items (status) VALUES ('inactive')");
    await assert.rejects(db.query("INSERT INTO enum_alter_items (status) VALUES ('bogus')"));
  });

  it('warns at migration time for sqlite decimal columns', async () => {
    const schema = makeSchema(db);
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => { warnings.push(args.join(' ')); };
    try {
      await schema.create('price_warn_items', (t) => {
        t.id();
        t.decimal('amount');
      });
    } finally {
      console.warn = originalWarn;
    }
    assert.ok(warnings.some(w => w.includes('decimal') && w.includes('real')));
  });
});