/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import QueryBatcher from '../core/database/QueryBatcher.js';
import Request from '../core/http/Request.js';
import RequestContext from '../core/http/RequestContext.js';

describe('QueryBatcher', () => {
  it('returns null for non SELECT queries', () => {
    const batcher = new QueryBatcher();
    assert.equal(batcher.tryDefer('UPDATE users SET name = ? WHERE id = ?', [1], {}), null);
    assert.equal(batcher.tryDefer('INSERT INTO users (name) VALUES (?)', ['a'], {}), null);
    assert.equal(batcher.tryDefer('DELETE FROM users WHERE id = ?', [1], {}), null);
  });

  it('returns null for SELECTs with complex WHERE clauses', () => {
    const batcher = new QueryBatcher();
    assert.equal(batcher.tryDefer('SELECT * FROM users WHERE name = ? AND age = ?', ['a', 20], {}), null);
    assert.equal(batcher.tryDefer('SELECT * FROM users WHERE id = ? OR name = ?', [1, 'a'], {}), null);
  });

  it('returns null for SELECTs with aliased columns (pluck projection)', () => {
    const batcher = new QueryBatcher();
    const pluckSql = 'SELECT `following_id` AS value FROM `followers` WHERE `follower_id` = ?';
    assert.equal(batcher.tryDefer(pluckSql, [1], {}), null);
  });

  it('returns null for SELECTs with expressions (count projection)', () => {
    const batcher = new QueryBatcher();
    const countSql = 'SELECT COUNT(*) as cnt FROM `users` WHERE `id` = ?';
    assert.equal(batcher.tryDefer(countSql, [1], {}), null);
  });

  it('still defers bare column lookups containing lookup column', () => {
    const batcher = new QueryBatcher();
    const bareColSql = 'SELECT `id`, `email` FROM `users` WHERE `id` = ?';
    const result = batcher.tryDefer(bareColSql, [1], { async query() { return []; } });
    assert.ok(result instanceof Promise);
  });

  it('returns null for projections omitting lookup column', () => {
    const batcher = new QueryBatcher();
    const bareColSql = 'SELECT `email` FROM `users` WHERE `id` = ?';
    assert.equal(batcher.tryDefer(bareColSql, [1], {}), null);
  });

  it('defers simple SELECT WHERE col = ? queries', async () => {
    const batcher = new QueryBatcher();
    let queryCalled = false;
    const fakeDb = {
      async query(sql, params) {
        queryCalled = true;
        assert.match(sql, /IN \(\?,\s*\?\)/);
        assert.deepEqual(params, [1, 2]);
        return [
          { id: 1, name: 'Satou' },
          { id: 2, name: 'Tarou' }
        ];
      }
    };

    const p1 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb);
    const p2 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [2], fakeDb);

    assert.ok(p1 instanceof Promise);
    assert.ok(p2 instanceof Promise);

    const [rows1, rows2] = await Promise.all([p1, p2]);

    assert.equal(rows1.length, 1);
    assert.equal(rows1[0].name, 'Satou');
    assert.equal(rows2.length, 1);
    assert.equal(rows2[0].name, 'Tarou');
    assert.ok(queryCalled);
  });

  it('deduplicates values in the same batch', async () => {
    const batcher = new QueryBatcher();
    let queryCount = 0;
    const fakeDb = {
      async query(sql, params) {
        queryCount++;
        assert.deepEqual(params, [1]);
        return [{ id: 1, name: 'Satou' }];
      }
    };

    const p1 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb);
    const p2 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb);

    const [rows1, rows2] = await Promise.all([p1, p2]);

    assert.equal(rows1.length, 1);
    assert.equal(rows1[0].name, 'Satou');
    assert.equal(rows2.length, 1);
    assert.equal(rows2[0].name, 'Satou');
    assert.equal(queryCount, 1);
  });

  it('resolves batch correctly across mixed numeric and string param types', async () => {
    const batcher = new QueryBatcher();
    const fakeDb = {
      async query(sql, params) {
        return [{ id: 1, name: 'Satou' }, { id: 2, name: 'Tarou' }];
      }
    };
    const p1 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', ['1'], fakeDb);
    const p2 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [2], fakeDb);
    const [rows1, rows2] = await Promise.all([p1, p2]);
    assert.equal(rows1.length, 1);
    assert.equal(rows1[0].name, 'Satou');
    assert.equal(rows2.length, 1);
    assert.equal(rows2[0].name, 'Tarou');
  });

  it('filters out null row values without key collision', async () => {
    const batcher = new QueryBatcher();
    const fakeDb = {
      async query(sql, params) {
        return [{ id: null, name: 'Ghost' }, { id: 'null', name: 'LiteralNull' }];
      }
    };
    const p1 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', ['null'], fakeDb);
    const p2 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', ['other'], fakeDb);
    const [rows1, rows2] = await Promise.all([p1, p2]);
    assert.equal(rows1.length, 1);
    assert.equal(rows1[0].name, 'LiteralNull');
    assert.equal(rows2.length, 0);
  });

  it('executes original query for a single value group', async () => {
    const batcher = new QueryBatcher();
    let querySql = '';
    const fakeDb = {
      async query(sql, params) {
        querySql = sql;
        return [{ id: 1, name: 'Satou' }];
      }
    };

    const result = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb);

    assert.ok(result instanceof Promise);
    const rows = await result;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].name, 'Satou');
    assert.match(querySql, /WHERE `id` = \?/);
    assert.doesNotMatch(querySql, /IN/);
  });

  it('separates batches by table', async () => {
    const batcher = new QueryBatcher();
    const queries = [];
    const fakeDb = {
      async query(sql, params) {
        queries.push({ sql, params });
        if (sql.includes('users')) return params.map(id => ({ id, name: `user${id}` }));
        return params.map(id => ({ id, title: `post${id}` }));
      }
    };

    const p1 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb);
    const p2 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [2], fakeDb);
    const p3 = batcher.tryDefer('SELECT * FROM `posts` WHERE `id` = ?', [10], fakeDb);
    const p4 = batcher.tryDefer('SELECT * FROM `posts` WHERE `id` = ?', [20], fakeDb);

    const [users1, users2, posts1, posts2] = await Promise.all([p1, p2, p3, p4]);

    assert.equal(users1[0].name, 'user1');
    assert.equal(users2[0].name, 'user2');
    assert.equal(posts1[0].title, 'post10');
    assert.equal(posts2[0].title, 'post20');
    assert.equal(queries.length, 2);
  });

  it('separates batches by column', async () => {
    const batcher = new QueryBatcher();
    const queries = [];
    const fakeDb = {
      async query(sql, params) {
        queries.push(sql);
        return params.map(v => ({ id: v }));
      }
    };

    batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb);
    batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [2], fakeDb);
    batcher.tryDefer('SELECT * FROM `users` WHERE `email` = ?', ['a@b',], fakeDb);
    batcher.tryDefer('SELECT * FROM `users` WHERE `email` = ?', ['c@d',], fakeDb);

    await new Promise(r => setTimeout(r, 20));

    assert.equal(queries.length, 2);
    assert.match(queries[0], /`id` IN/);
    assert.match(queries[1], /`email` IN/);
  });

  it('resolves with empty array for values not in result', async () => {
    const batcher = new QueryBatcher();
    const fakeDb = {
      async query() {
        return [{ id: 1, name: 'exists' }];
      }
    };

    const p1 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb);
    const p2 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [999], fakeDb);

    const [rows1, rows2] = await Promise.all([p1, p2]);

    assert.equal(rows1.length, 1);
    assert.equal(rows2.length, 0);
  });

  it('returns independent array copies so concurrent callers cannot mutate shared results', async () => {
    const batcher = new QueryBatcher();
    const fakeDb = {
      async query(sql, params) {
        if (sql.includes('IN')) {
          return params.map(id => ({ id, name: `user${id}` }));
        }
        return [{ id: params[0], name: `user${params[0]}` }];
      }
    };

    const [s1, s2] = await Promise.all([
      batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb),
      batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb)
    ]);
    s1.push({ id: 999, name: 'mutated' });
    assert.equal(s2.length, 1);

    const [m1, m2, m3] = await Promise.all([
      batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [10], fakeDb),
      batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [10], fakeDb),
      batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [20], fakeDb)
    ]);
    m1.pop();
    assert.equal(m2.length, 1);
    assert.equal(m3.length, 1);
  });

  it('close deactivates and clears groups', () => {
    const batcher = new QueryBatcher();
    batcher.close();
    assert.equal(batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], {}), null);
  });

  it('returns null when inactive', () => {
    const batcher = new QueryBatcher();
    batcher.close();
    assert.equal(batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], {}), null);
  });

  it('returns null for queries with LIMIT clause to bypass batching', () => {
    const batcher = new QueryBatcher();
    assert.equal(batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ? LIMIT 1', [1], {}), null);
    assert.equal(batcher.tryDefer('SELECT * FROM `posts` WHERE `user_id` = ? LIMIT 1', [1], {}), null);
    assert.equal(batcher.tryDefer('SELECT * FROM `posts` WHERE `user_id` = ? LIMIT 0', [1], {}), null);
    assert.equal(batcher.tryDefer('SELECT * FROM `posts` WHERE `user_id` = ? LIMIT 10', [1], {}), null);
  });

  it('returns null for null or undefined param values', () => {
    const batcher = new QueryBatcher();
    assert.equal(batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [null], {}), null);
    assert.equal(batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [undefined], {}), null);
  });

  it('resolves sequential queries to the same table:column after initial flush', async () => {
    const batcher = new QueryBatcher();
    const calls = [];
    const fakeDb = {
      async query(sql, params) {
        calls.push({ sql, params });
        if (sql.includes('IN')) {
          return params.map(id => ({ id, name: `user${id}` }));
        }
        return [{ id: params[0], name: `user${params[0]}` }];
      }
    };

    const rows1 = await batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb);
    assert.equal(rows1[0].name, 'user1');

    const p2 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [2], fakeDb);
    const p3 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [3], fakeDb);
    const [rows2, rows3] = await Promise.all([p2, p3]);
    assert.equal(rows2[0].name, 'user2');
    assert.equal(rows3[0].name, 'user3');
  });

  it('propagates db errors to deferred callers (5.16)', async () => {
    const batcher = new QueryBatcher();
    const fakeDb = {
      async query() { throw new Error('table missing'); }
    };

    const p1 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb);
    const p2 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [2], fakeDb);

    assert.ok(p1 instanceof Promise);
    await assert.rejects(() => p1, /table missing/);
    await assert.rejects(() => p2, /table missing/);
  });

  it('propagates db errors for a single value group (5.16)', async () => {
    const batcher = new QueryBatcher();
    const fakeDb = {
      async query() { throw new Error('conn lost'); }
    };

    const p1 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb);
    await assert.rejects(() => p1, /conn lost/);
  });

  it('defers WHERE col IN (?, ?, ?) queries and merges with single value calls', async () => {
    const batcher = new QueryBatcher();
    const calls = [];
    const fakeDb = {
      async query(sql, params) {
        calls.push({ sql, params });
        return params.map(id => ({ id, name: `user${id}` }));
      }
    };

    const inRows = batcher.tryDefer(
      'SELECT * FROM `users` WHERE `id` IN (?, ?, ?)',
      [4, 5, 6],
      fakeDb
    );
    const singleRows = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [7], fakeDb);

    const [inResult, singleResult] = await Promise.all([inRows, singleRows]);

    assert.equal(calls.length, 1, 'exactly one batched query is fired');
    assert.match(calls[0].sql, /IN \(\?, \?, \?, \?\)/);
    assert.deepEqual(calls[0].params.sort((a, b) => a - b), [4, 5, 6, 7]);
    assert.equal(inResult.length, 3);
    assert.equal(singleResult.length, 1);
    assert.equal(singleResult[0].name, 'user7');
  });

  it('merges two IN queries on the same column into one batch', async () => {
    const batcher = new QueryBatcher();
    let queryCount = 0;
    const fakeDb = {
      async query(sql, params) {
        queryCount++;
        return params.map(id => ({ id }));
      }
    };

    const p1 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` IN (?, ?)', [1, 2], fakeDb);
    const p2 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` IN (?, ?)', [3, 4], fakeDb);

    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(queryCount, 1);
    assert.equal(r1.length, 2);
    assert.equal(r2.length, 2);
    assert.deepEqual(r1.map(r => r.id).sort((a, b) => a - b), [1, 2]);
    assert.deepEqual(r2.map(r => r.id).sort((a, b) => a - b), [3, 4]);
  });

  it('returns null for IN queries with null params', () => {
    const batcher = new QueryBatcher();
    assert.equal(
      batcher.tryDefer('SELECT * FROM `users` WHERE `id` IN (?, ?)', [1, null], {}),
      null
    );
    assert.equal(
      batcher.tryDefer('SELECT * FROM `users` WHERE `id` IN (?, ?)', [undefined, 2], {}),
      null
    );
  });

  it('returns null for IN queries mixed with AND', () => {
    const batcher = new QueryBatcher();
    const sql = 'SELECT * FROM `users` WHERE `id` IN (?, ?) AND `status` = ?';
    assert.equal(batcher.tryDefer(sql, [1, 2, 'active'], { async query() { return []; } }), null);
  });

  it('rejects pending resolvers when close() is called', async () => {
    const batcher = new QueryBatcher();
    const fakeDb = {
      async query() { return []; }
    };

    const p1 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb);
    const p2 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [2], fakeDb);

    batcher.close();

    await assert.rejects(() => p1, /batcher closed/i);
    await assert.rejects(() => p2, /batcher closed/i);
    assert.equal(batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [3], fakeDb), null);
  });

  it('invokes onBatch hook on flush with count and timing', async () => {
    const batcher = new QueryBatcher();
    const events = [];
    batcher.onBatch = (info) => events.push(info);

    const fakeDb = {
      async query(sql, params) {
        return params.map(id => ({ id }));
      }
    };

    batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb);
    batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [2], fakeDb);

    await new Promise(r => setTimeout(r, 20));

    assert.equal(events.length, 1);
    assert.equal(events[0].table, 'users');
    assert.equal(events[0].column, 'id');
    assert.equal(events[0].count, 2);
    assert.deepEqual(events[0].values.sort((a, b) => a - b), [1, 2]);
    assert.equal(typeof events[0].ms, 'number');
    assert.ok(events[0].ms >= 0);
  });

  it('invokes onBatch hook with error info on failure', async () => {
    const batcher = new QueryBatcher();
    const events = [];
    batcher.onBatch = (info) => events.push(info);

    const fakeDb = {
      async query() { throw new Error('boom'); }
    };

    const p = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb);
    await assert.rejects(() => p, /boom/);

    assert.equal(events.length, 1);
    assert.equal(events[0].count, 1);
    assert.ok(events[0].error instanceof Error);
  });

  it('flushes multiple groups in the same microtask', async () => {
    const batcher = new QueryBatcher();
    const flushesByGroup = {};
    const fakeDb = {
      async query(sql, params) {
        const tableNameMatch = sql.match(/FROM `(\w+)`/);
        const table = tableNameMatch ? tableNameMatch[1] : 'unknown';
        flushesByGroup[table + ':' + sql] = (flushesByGroup[table + ':' + sql] || 0) + 1;
        return params.map(id => ({ id }));
      }
    };

    batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb);
    batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [2], fakeDb);
    batcher.tryDefer('SELECT * FROM `posts` WHERE `id` = ?', [10], fakeDb);
    batcher.tryDefer('SELECT * FROM `posts` WHERE `id` = ?', [20], fakeDb);

    await new Promise(r => setTimeout(r, 20));

    const allFlushes = Object.values(flushesByGroup);
    assert.equal(allFlushes.length, 2, 'a single dispatch fires exactly two group queries');
  });

  it('never merges queries across different database instances', async () => {
    const batcher = new QueryBatcher();
    const callsA = [];
    const callsB = [];
    const fakeDbA = {
      async query(sql, params) {
        callsA.push({ sql, params });
        return params.map(id => ({ id, source: 'a' }));
      }
    };
    const fakeDbB = {
      async query(sql, params) {
        callsB.push({ sql, params });
        return params.map(id => ({ id, source: 'b' }));
      }
    };

    const p1 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDbA);
    const p2 = batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [2], fakeDbB);

    const [rows1, rows2] = await Promise.all([p1, p2]);
    assert.equal(rows1[0].source, 'a');
    assert.equal(rows2[0].source, 'b');
    assert.equal(callsA.length, 1);
    assert.equal(callsB.length, 1);
    assert.deepEqual(callsA[0].params, [1]);
    assert.deepEqual(callsB[0].params, [2]);
  });

  it('bails to a direct query for boolean date buffer and object params', () => {
    const batcher = new QueryBatcher();
    const fakeDb = { async query() { return []; } };
    const sql = 'SELECT * FROM `users` WHERE `id` = ?';
    assert.equal(batcher.tryDefer(sql, [true], fakeDb), null);
    assert.equal(batcher.tryDefer(sql, [new Date()], fakeDb), null);
    assert.equal(batcher.tryDefer(sql, [Buffer.from('x')], fakeDb), null);
    assert.equal(batcher.tryDefer(sql, [{ id: 1 }], fakeDb), null);
    assert.equal(batcher.tryDefer('SELECT * FROM `users` WHERE `id` IN (?, ?)', [1, false], fakeDb), null);
    assert.ok(batcher.tryDefer(sql, ['42'], fakeDb) instanceof Promise);
  });
});

describe('QueryBatcher.forRequest', () => {
  afterEach(() => {
    delete globalThis.__dframework_app;
  });

  it('creates batcher on the request object', () => {
    const req = new Request({ method: 'GET', url: '/', headers: {} }, null);
    RequestContext.run(req, () => {
      const b1 = QueryBatcher.forRequest();
      const b2 = QueryBatcher.forRequest();
      assert.ok(b1 instanceof QueryBatcher);
      assert.equal(b1, b2);
    });
  });

  it('returns null outside request context', () => {
    assert.equal(QueryBatcher.forRequest(), null);
  });
});