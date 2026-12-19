/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import DB from '../core/database/Database.js';
import RequestContext from '../core/http/RequestContext.js';
import QueryBatcher from '../core/database/QueryBatcher.js';
import Model from '../core/database/Model.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import RequestPipeline from '../core/http/RequestPipeline.js';
import { getDriverState, setModelDb } from './_internals.js';

class MockApp {
  constructor() {
    this.env = 'testing';
    this._debugEnabled = false;
    this._staticAssets = { enabled: false };
    this.router = { staticRoutes: new Map(), route: () => { } };
  }
}

describe('Request Query Deduplication', () => {
  it('deduplicates identical SELECT queries within the same RequestContext', async () => {
    const db = new DB();
    let queryCount = 0;

    getDriverState(db.driver).pool = {
      async execute(sql, params) {
        queryCount++;
        return [[{ id: 1, name: 'Satou' }]];
      }
    };

    const mockReq = new Request({ method: 'GET', url: '/', headers: {} }, null);

    await RequestContext.run(mockReq, async () => {
      const res1 = await db.query('SELECT * FROM `users` WHERE `id` = ?', [1]);
      const res2 = await db.query('SELECT * FROM `users` WHERE `id` = ?', [1]);
      const res3 = await db.query('SELECT * FROM `users` WHERE `id` = ?', [1]);

      assert.equal(queryCount, 1);
      assert.deepEqual(res1, [{ id: 1, name: 'Satou' }]);
      assert.deepEqual(res2, [{ id: 1, name: 'Satou' }]);
      assert.deepEqual(res3, [{ id: 1, name: 'Satou' }]);
    });

    assert.equal(queryCount, 1);
  });

  it('invalidates request cache when a mutating query runs on the affected table', async () => {
    const db = new DB();
    let queryCount = 0;
    let currentName = 'Satou';

    getDriverState(db.driver).pool = {
      async execute(sql, params) {
        queryCount++;
        if (/UPDATE/i.test(sql)) {
          currentName = params[0];
          return [{ affectedRows: 1 }];
        }
        return [[{ id: 1, name: currentName }]];
      }
    };

    const mockReq = new Request({ method: 'GET', url: '/', headers: {} }, null);

    await RequestContext.run(mockReq, async () => {
      const res1 = await db.query('SELECT * FROM `users` WHERE `id` = ?', [1]);
      assert.equal(res1[0].name, 'Satou');
      assert.equal(queryCount, 1);

      await db.query('UPDATE `users` SET `name` = ? WHERE `id` = ?', ['Tarou', 1]);
      assert.equal(queryCount, 2);

      const res2 = await db.query('SELECT * FROM `users` WHERE `id` = ?', [1]);
      assert.equal(res2[0].name, 'Tarou');
      assert.equal(queryCount, 3);
    });
  });

  it('bypasses memoization for FOR UPDATE locking queries', async () => {
    const db = new DB();
    let queryCount = 0;

    getDriverState(db.driver).pool = {
      async execute(sql, params) {
        queryCount++;
        return [[{ id: 1, balance: 100 }]];
      }
    };

    const mockReq = new Request({ method: 'GET', url: '/', headers: {} }, null);

    await RequestContext.run(mockReq, async () => {
      await db.query('SELECT * FROM `accounts` WHERE `id` = ? FOR UPDATE', [1]);
      await db.query('SELECT * FROM `accounts` WHERE `id` = ? FOR UPDATE', [1]);
      assert.equal(queryCount, 2);
    });
  });

  it('returns independent object copies from request query cache', async () => {
    const db = new DB();
    let queryCount = 0;

    getDriverState(db.driver).pool = {
      async execute() {
        queryCount++;
        return [[{ id: 1, name: 'satou', password: 'secret-hash' }]];
      }
    };

    const mockReq = new Request({ method: 'GET', url: '/', headers: {} }, null);

    await RequestContext.run(mockReq, async () => {
      const rows1 = await db.query('SELECT * FROM `users` WHERE `id` = ?', [1]);
      assert.equal(queryCount, 1);
      assert.equal(rows1[0].password, 'secret-hash');

      delete rows1[0].password;
      rows1[0].name = 'modified';

      const rows2 = await db.query('SELECT * FROM `users` WHERE `id` = ?', [1]);
      assert.equal(queryCount, 1);
      assert.equal(rows2[0].password, 'secret-hash');
      assert.equal(rows2[0].name, 'satou');
    });
  });

  it('serves global query cache hits during web requests when cache is enabled', async () => {
    const db = new DB();
    let queryCount = 0;

    getDriverState(db.driver).pool = {
      async execute() {
        queryCount++;
        return [[{ id: 1, title: 'framework' }]];
      }
    };

    const mockReq1 = new Request({ method: 'GET', url: '/', headers: {} }, null);
    const mockReq2 = new Request({ method: 'GET', url: '/', headers: {} }, null);

    await RequestContext.run(mockReq1, async () => {
      const res1 = await db.query('SELECT * FROM `settings` WHERE `id` = ?', [1], { cache: true, ttl: 5000 });
      assert.equal(queryCount, 1);
      assert.deepEqual(res1, [{ id: 1, title: 'framework' }]);
    });

    await RequestContext.run(mockReq2, async () => {
      const res2 = await db.query('SELECT * FROM `settings` WHERE `id` = ?', [1], { cache: true, ttl: 5000 });
      assert.equal(queryCount, 1);
      assert.deepEqual(res2, [{ id: 1, title: 'framework' }]);
    });

    assert.equal(queryCount, 1);
  });

  it('disambiguates cache keys for different date and object parameters', async () => {
    const db = new DB();
    let queryCount = 0;

    getDriverState(db.driver).pool = {
      async execute() {
        queryCount++;
        return [[{ count: queryCount }]];
      }
    };

    const mockReq = new Request({ method: 'GET', url: '/', headers: {} }, null);

    await RequestContext.run(mockReq, async () => {
      const d1 = new Date('2026-01-01T00:00:00.000Z');
      const d2 = new Date('2026-02-01T00:00:00.000Z');

      const res1 = await db.query('SELECT * FROM `logs` WHERE `created_at` > ?', [d1]);
      const res2 = await db.query('SELECT * FROM `logs` WHERE `created_at` > ?', [d2]);

      assert.equal(queryCount, 2);
      assert.equal(res1[0].count, 1);
      assert.equal(res2[0].count, 2);

      const resNum = await db.query('SELECT * FROM `users` WHERE `id` = ?', [123]);
      const resStr = await db.query('SELECT * FROM `users` WHERE `id` = ?', ['123']);

      assert.equal(queryCount, 4);
      assert.equal(resNum[0].count, 3);
      assert.equal(resStr[0].count, 4);
    });
  });

});

describe('Compound QueryBatcher', () => {
  it('batches queries with dynamic keys and static secondary IN filters', async () => {
    const batcher = new QueryBatcher();
    let executedSql = '';
    let executedParams = [];

    const fakeDb = {
      async query(sql, params) {
        executedSql = sql;
        executedParams = params;
        return [
          { id: 10, track_id: 704, type: 'cover_small', url: 's704.jpg' },
          { id: 11, track_id: 704, type: 'cover_large', url: 'l704.jpg' },
          { id: 12, track_id: 705, type: 'cover_small', url: 's705.jpg' }
        ];
      }
    };

    const p1 = batcher.tryDefer('SELECT * FROM `track_assets` WHERE `track_id` = ? AND `type` IN (?, ?)', [704, 'cover_small', 'cover_large'], fakeDb);
    const p2 = batcher.tryDefer('SELECT * FROM `track_assets` WHERE `track_id` = ? AND `type` IN (?, ?)', [705, 'cover_small', 'cover_large'], fakeDb);

    assert.ok(p1 instanceof Promise);
    assert.ok(p2 instanceof Promise);

    const [assets704, assets705] = await Promise.all([p1, p2]);

    assert.equal(assets704.length, 2);
    assert.equal(assets704[0].track_id, 704);
    assert.equal(assets705.length, 1);
    assert.equal(assets705[0].track_id, 705);

    assert.match(executedSql, /SELECT \* FROM `track_assets` WHERE `track_id` IN \(\?, \?\) AND `type` IN \(\?, \?\)/);
    assert.deepEqual(executedParams, [704, 705, 'cover_small', 'cover_large']);
  });
});

describe('Model Relationship Memoization', () => {
  it('memoizes unconstrained relation query results on the model instance', async () => {
    class MockAlbum extends Model {
      static table = 'albums';
    }

    class MockTrack extends Model {
      static table = 'tracks';
      album() {
        return this.belongsTo(MockAlbum, 'album_id');
      }
    }

    let albumQueryCount = 0;
    const fakeDb = {
      table(name) {
        return {
          where() {
            return this;
          },
          async get() {
            albumQueryCount++;
            return [{ id: 5, title: 'Test Album' }];
          }
        };
      }
    };

    setModelDb(MockAlbum, fakeDb);

    const track = new MockTrack({ id: 1, title: 'Song 1', album_id: 5 });

    const album1 = await track.album();
    const album2 = await track.album();

    assert.equal(albumQueryCount, 1);
    assert.equal(album1.id, 5);
    assert.equal(album2.id, 5);
    assert.equal(album1, album2);
  });
});

describe('Cold Start Optimizations', () => {
  it('preloads all tables via single SHOW TABLES query on cold start and deduplicates concurrent checks', async () => {
    const db = new DB();
    let showTablesCount = 0;

    getDriverState(db.driver).pool = {
      async query(sql) {
        if (sql === 'SHOW TABLES') {
          showTablesCount++;
          await new Promise(r => setTimeout(r, 10));
          return [[
            { Tables_in_test: 'users' },
            { Tables_in_test: 'tracks' },
            { Tables_in_test: 'track_assets' },
            { Tables_in_test: 'artists' },
            { Tables_in_test: 'albums' }
          ]];
        }
        throw new Error(`unexpected query: ${sql}`);
      }
    };

    await Promise.all([
      db.ensureTableExists('users'),
      db.ensureTableExists('tracks'),
      db.ensureTableExists('track_assets'),
      db.ensureTableExists('artists'),
      db.ensureTableExists('albums')
    ]);

    assert.equal(showTablesCount, 1);
    await db.ensureTableExists('users');
    await db.ensureTableExists('tracks');
    await db.ensureTableExists('track_assets');
    await db.ensureTableExists('artists');
    await db.ensureTableExists('albums');
    assert.equal(showTablesCount, 1);
  });

  it('deduplicates concurrent DESCRIBE queries in Model.getPrimaryKeyName', async () => {
    class ColdStartModel extends Model {
      static table = 'concurrent_test';
    }

    let describeCount = 0;
    const db = new DB();
    getDriverState(db.driver).pool = {
      async query(sql) {
        if (sql.startsWith('DESCRIBE')) {
          describeCount++;
          await new Promise(r => setTimeout(r, 10));
          return [[
            { Field: 'id', Key: 'PRI' },
            { Field: 'title', Key: '' }
          ]];
        }
        return [[]];
      }
    };

    setModelDb(ColdStartModel, db);

    const [pk1, pk2, pk3, pk4] = await Promise.all([
      ColdStartModel.getPrimaryKeyName(),
      ColdStartModel.getPrimaryKeyName(),
      ColdStartModel.getPrimaryKeyName(),
      ColdStartModel.getPrimaryKeyName()
    ]);

    assert.equal(describeCount, 1);
    assert.equal(pk1, 'id');
    assert.equal(pk2, 'id');
    assert.equal(pk3, 'id');
    assert.equal(pk4, 'id');
  });

  it('does not cache queries exceeding maximum row count threshold', async () => {
    const db = new DB();
    let queryCount = 0;
    const largeRows = Array.from({ length: 1001 }, (_, i) => ({ id: i }));

    getDriverState(db.driver).pool = {
      async execute() {
        queryCount++;
        return [largeRows];
      }
    };

    const mockReq = new Request({ method: 'GET', url: '/', headers: {} }, null);

    await RequestContext.run(mockReq, async () => {
      const res1 = await db.query('SELECT * FROM `large_table`');
      assert.equal(queryCount, 1);
      assert.equal(res1.length, 1001);

      const res2 = await db.query('SELECT * FROM `large_table`');
      assert.equal(queryCount, 2);
      assert.equal(res2.length, 1001);
    });
  });
});
