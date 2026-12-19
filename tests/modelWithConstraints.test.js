/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Config from '../core/support/Config.js';
import { setActiveApp, clearActiveApp, setTableQueryState } from './_internals.js';

let Model;
const mockQueryResults = new Map();

function setupMockDb() {
  const createTableQuery = (tableName) => {
    const tq = {
      _table: tableName,
      _wheres: [],
      _orders: [],
      _selects: ['*'],

      clone() {
        const copy = createTableQuery(tableName);
        copy._wheres = [...tq._wheres];
        copy._orders = [...tq._orders];
        copy._selects = [...tq._selects];
        return copy;
      },

      where(col, op, val) {
        if (arguments.length === 2) { val = op; op = '='; }
        tq._wheres.push({ type: 'basic', column: col, operator: op || '=', value: val });
        return tq;
      },
      whereIn(col, vals) {
        tq._wheres.push({ type: 'whereIn', column: col, values: vals, operator: 'IN' });
        return tq;
      },
      orderBy(col, direction = 'ASC') {
        tq._orders.push({ column: col, direction: direction.toUpperCase() });
        return tq;
      },
      select(...cols) {
        tq._selects = cols.flat();
        return tq;
      },
      async get() {
        const fn = mockQueryResults.get(tableName);
        let rows = fn ? fn(tq._wheres, tq._orders) : [];
        if (tq._orders.length > 0) {
          rows = [...rows].sort((a, b) => {
            for (const order of tq._orders) {
              const valA = a[order.column];
              const valB = b[order.column];
              if (valA < valB) return order.direction === 'ASC' ? -1 : 1;
              if (valA > valB) return order.direction === 'ASC' ? 1 : -1;
            }
            return 0;
          });
        }
        return rows;
      }
    };
    setTableQueryState(tq, { wheres: tq._wheres, orders: tq._orders });
    return tq;
  };

  const db = {
    table(tableName) {
      return createTableQuery(tableName);
    },
    async query() {
      return [];
    }
  };

  setActiveApp({
    db,
    env: 'production',
    models: {},
    socketRouter: null
  });

  return db;
}

describe('Model with constraints and order preservation', () => {
  beforeEach(async () => {
    Config.register('app', { key: 'test-key' });
    mockQueryResults.clear();
    setupMockDb();

    const mod = await import(`../core/database/Model.js?t=${Date.now()}`);
    Model = mod.default;
  });

  afterEach(() => {
    clearActiveApp();
  });

  it('supports with() with query constraint closure and preserves ascending order', async () => {
    class User extends Model {
      static table = 'users';
      posts() { return this.hasMany(Post, 'user_id'); }
    }
    class Post extends Model {
      static table = 'posts';
    }

    mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
    mockQueryResults.set('posts', (wheres) => {
      const whereIn = wheres.find(w => w.type === 'whereIn');
      if (whereIn) {
        return [
          { id: 2, user_id: 1, title: 'Zebra', views: 50 },
          { id: 1, user_id: 1, title: 'Apple', views: 100 }
        ];
      }
      return [];
    });

    const users = await User.with('posts', q => q.orderBy('title', 'asc')).get();
    assert.equal(users.length, 1);
    const posts = users[0].posts;
    assert.equal(posts.length, 2);
    assert.equal(posts[0].title, 'Apple');
    assert.equal(posts[1].title, 'Zebra');
  });

  it('preserves descending order defined in with() constraint', async () => {
    class User extends Model {
      static table = 'users';
      posts() { return this.hasMany(Post, 'user_id'); }
    }
    class Post extends Model {
      static table = 'posts';
    }

    mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
    mockQueryResults.set('posts', (wheres) => {
      const whereIn = wheres.find(w => w.type === 'whereIn');
      if (whereIn) {
        return [
          { id: 1, user_id: 1, title: 'Apple', views: 10 },
          { id: 2, user_id: 1, title: 'Banana', views: 500 },
          { id: 3, user_id: 1, title: 'Cherry', views: 250 }
        ];
      }
      return [];
    });

    const users = await User.with('posts', q => q.orderBy('views', 'desc')).get();
    const posts = users[0].posts;
    assert.equal(posts.length, 3);
    assert.equal(posts[0].views, 500);
    assert.equal(posts[1].views, 250);
    assert.equal(posts[2].views, 10);
  });

  it('supports object syntax with closure constraints', async () => {
    class User extends Model {
      static table = 'users';
      posts() { return this.hasMany(Post, 'user_id'); }
    }
    class Post extends Model {
      static table = 'posts';
    }

    mockQueryResults.set('users', () => [{ id: 1, name: 'Tarou' }]);
    mockQueryResults.set('posts', (wheres) => {
      const activeFilter = wheres.find(w => w.column === 'active');
      if (activeFilter && activeFilter.value === 1) {
        return [
          { id: 1, user_id: 1, title: 'Active Post 1', active: 1 },
          { id: 2, user_id: 1, title: 'Active Post 2', active: 1 }
        ];
      }
      return [
        { id: 3, user_id: 1, title: 'Inactive', active: 0 }
      ];
    });

    const users = await User.with({
      posts: q => q.where('active', 1)
    }).get();

    assert.equal(users.length, 1);
    const posts = users[0].posts;
    assert.equal(posts.length, 2);
    assert.equal(posts[0].title, 'Active Post 1');
  });

  it('supports nested relation constraints with closures', async () => {
    class User extends Model {
      static table = 'users';
      posts() { return this.hasMany(Post, 'user_id'); }
    }
    class Post extends Model {
      static table = 'posts';
      comments() { return this.hasMany(Comment, 'post_id'); }
    }
    class Comment extends Model {
      static table = 'comments';
    }

    mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
    mockQueryResults.set('posts', () => [{ id: 10, user_id: 1, title: 'First' }]);
    mockQueryResults.set('comments', (wheres) => {
      const approvedFilter = wheres.find(w => w.column === 'approved');
      if (approvedFilter && approvedFilter.value === 1) {
        return [{ id: 100, post_id: 10, body: 'great', approved: 1 }];
      }
      return [
        { id: 100, post_id: 10, body: 'great', approved: 1 },
        { id: 101, post_id: 10, body: 'spam', approved: 0 }
      ];
    });

    const users = await User.with('posts.comments', q => q.where('approved', 1)).get();
    assert.equal(users.length, 1);
    const post = users[0].posts[0];
    const comments = post.comments;
    assert.equal(comments.length, 1);
    assert.equal(comments[0].body, 'great');
  });

  it('supports table qualified column ordering', async () => {
    class User extends Model {
      static table = 'users';
      posts() { return this.hasMany(Post, 'user_id'); }
    }
    class Post extends Model {
      static table = 'posts';
    }

    mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
    mockQueryResults.set('posts', () => [
      { id: 1, user_id: 1, title: 'Zebra' },
      { id: 2, user_id: 1, title: 'Apple' },
      { id: 3, user_id: 1, title: 'Mango' }
    ]);

    const users = await User.with('posts', q => q.orderBy('posts.title', 'asc')).get();
    const posts = users[0].posts;
    assert.equal(posts.length, 3);
    assert.equal(posts[0].title, 'Apple');
    assert.equal(posts[1].title, 'Mango');
    assert.equal(posts[2].title, 'Zebra');
  });

  it('supports multi argument with() calls with paired callbacks without crashing', async () => {
    class User extends Model {
      static table = 'users';
      posts() { return this.hasMany(Post, 'user_id'); }
      tags() { return this.hasMany(Tag, 'user_id'); }
    }
    class Post extends Model {
      static table = 'posts';
    }
    class Tag extends Model {
      static table = 'tags';
    }

    mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
    mockQueryResults.set('posts', () => [{ id: 1, user_id: 1, title: 'First' }]);
    mockQueryResults.set('tags', () => [{ id: 10, user_id: 1, label: 'news' }]);

    const users = await User.with('posts', q => q.orderBy('title', 'asc'), 'tags').get();
    assert.equal(users.length, 1);
    assert.equal(users[0].posts.length, 1);
    assert.equal(users[0].tags.length, 1);
  });

  it('does not mutate relation query builder wheres during eager loading', async () => {
    class User extends Model {
      static table = 'users';
      posts() { return this.hasMany(Post, 'user_id'); }
    }
    class Post extends Model {
      static table = 'posts';
    }

    mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
    mockQueryResults.set('posts', () => [{ id: 1, user_id: 1, title: 'First' }]);

    let capturedQuery;
    await User.with('posts', q => {
      capturedQuery = q;
    }).get();

    assert.ok(capturedQuery);
    const whereIn = capturedQuery.query._wheres.find(w => w.type === 'whereIn');
    assert.equal(whereIn, undefined);
  });
});