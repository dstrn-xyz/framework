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
import { getActiveApp, setActiveApp, clearActiveApp, getModelClassState, getModelClassOps, getModelQueryState, getModelQueryOps, setTableQueryState } from './_internals.js';

const require = createRequire(import.meta.url);
const hasSqlite = (() => {
  try {
    const s = require('node:sqlite');
    return Boolean(s && s.DatabaseSync);
  } catch {
    return false;
  }
})();

let modelStateAccessor = () => null;

function hydrate(ModelClass, data) {
  const instance = new ModelClass(data);
  const state = modelStateAccessor(instance);
  state.persisted = true;
  state.explicit?.clear();
  return instance;
}

let Model;
const mockQueryResults = new Map();
const mockInsertResults = new Map();

function setupMockDb() {
  const calls = [];

  const createTableQuery = (tableName) => {
    const tq = {
      _table: tableName,
      _selects: ['*'],
      _wheres: [],
      _orWheres: [],
      _groups: [],
      _orders: [],
      _limit: null,
      _offset: null,
      _distinct: false,
      hashFields: ['password', 'secret'],

      clone() {
        const copy = createTableQuery(tableName);
        copy._wheres = [...tq._wheres];
        copy._orWheres = [...tq._orWheres];
        copy._selects = [...tq._selects];
        copy._joins = [...(tq._joins || [])];
        copy._orders = [...tq._orders];
        return copy;
      },
      select(...cols) { tq._selects = cols.flat(); return tq; },
      selectRaw(expr, bindings = []) { tq._rawSelects = tq._rawSelects || []; tq._rawSelects.push({ expression: expr, bindings }); return tq; },
      where(col, op, val) {
        if (arguments.length === 1 && typeof col === 'object') {
          if (col && Object.keys(col).length > 0) tq._wheres.push({ type: 'basic', data: col });
        } else {
          if (arguments.length === 2) { val = op; op = '='; }
          if (val === null) tq._wheres.push({ type: 'null', column: col, operator: 'IS' });
          else tq._wheres.push({ type: 'advanced', column: col, operator: op || '=', value: val });
        }
        return tq;
      },
      orWhere(col, op, val) {
        if (arguments.length === 1 && typeof col === 'object') {
          tq._orWheres.push({ type: 'basic', data: col });
        } else {
          if (arguments.length === 2) { val = op; op = '='; }
          tq._orWheres.push({ type: 'advanced', column: col, operator: op || '=', value: val });
        }
        return tq;
      },
      whereIn(col, vals) { tq._wheres.push({ type: 'whereIn', column: col, values: vals, operator: 'IN' }); return tq; },
      whereNotIn(col, vals) { tq._wheres.push({ type: 'whereIn', column: col, values: vals, operator: 'NOT IN' }); return tq; },
      whereNull(col) { tq._wheres.push({ type: 'null', column: col, operator: 'IS' }); return tq; },
      orWhereNull(col) { tq._orWheres.push({ type: 'null', column: col, operator: 'IS' }); return tq; },
      whereNotNull(col) { tq._wheres.push({ type: 'null', column: col, operator: 'IS NOT' }); return tq; },
      orWhereNotNull(col) { tq._orWheres.push({ type: 'null', column: col, operator: 'IS NOT' }); return tq; },
      whereBetween(col, vals) { tq._wheres.push({ type: 'advanced', column: col, operator: 'BETWEEN', value: vals }); return tq; },
      orWhereBetween(col, vals) { tq._orWheres.push({ type: 'advanced', column: col, operator: 'BETWEEN', value: vals }); return tq; },
      whereNotBetween(col, vals) { tq._wheres.push({ type: 'advanced', column: col, operator: 'NOT BETWEEN', value: vals }); return tq; },
      orWhereNotBetween(col, vals) { tq._orWheres.push({ type: 'advanced', column: col, operator: 'NOT BETWEEN', value: vals }); return tq; },
      whereColumn(a, op, b) { tq._wheres.push({ type: 'column', first: a, operator: b ? op : '=', second: b || op }); return tq; },
      orWhereColumn(a, op, b) { tq._orWheres.push({ type: 'column', first: a, operator: b ? op : '=', second: b || op }); return tq; },
      whereHashed() { return tq; },
      orWhereHashed() { return tq; },
      join(table, first, op, second) {
        tq._joins = tq._joins || [];
        if (typeof first === 'function') {
          const clauses = [];
          first({
            on(f, o, s) { clauses.push({ first: f, operator: s ? o : '=', second: s || o }); return this; }
          });
          tq._joins.push({ type: 'JOIN_CLAUSE', table, clauses });
          return tq;
        }
        tq._joins.push({ type: 'INNER JOIN', table, first, operator: second ? op : '=', second: second || op });
        return tq;
      },
      leftJoin(table, first, op, second) { tq._joins = tq._joins || []; tq._joins.push({ type: 'LEFT JOIN', table, first, operator: second ? op : '=', second: second || op }); return tq; },
      rightJoin(table, first, op, second) { tq._joins = tq._joins || []; tq._joins.push({ type: 'RIGHT JOIN', table, first, operator: second ? op : '=', second: second || op }); return tq; },
      crossJoin(table) { tq._joins = tq._joins || []; tq._joins.push({ type: 'CROSS JOIN', table }); return tq; },
      joinRaw(expr, bindings) { tq._joins = tq._joins || []; tq._joins.push({ type: 'RAW', expression: expr, bindings }); return tq; },
      whereExists(cb) { tq._wheres.push({ type: 'exists', not: false, callback: cb }); return tq; },
      whereNotExists(cb) { tq._wheres.push({ type: 'exists', not: true, callback: cb }); return tq; },
      orWhereExists(cb) { tq._orWheres.push({ type: 'exists', not: false, callback: cb }); return tq; },
      orWhereNotExists(cb) { tq._orWheres.push({ type: 'exists', not: true, callback: cb }); return tq; },
      selectSub(query, as) { tq._selects.push(`(SUBQUERY) AS ${as}`); return tq; },
      from(name) { tq._table = name; return tq; },
      table(name) { return tq.from(name); },
      groupBy(...cols) { tq._groups = cols.flat(); return tq; },
      orderBy(col, dir = 'ASC') { tq._orders.push({ column: col, direction: dir }); return tq; },
      limit(n) { tq._limit = n; return tq; },
      offset(n) { tq._offset = n; return tq; },
      distinct() { tq._distinct = true; return tq; },
      setHashFields(f) { tq.hashFields = f; return tq; },

      async ensureTable() { },

      async get() {
        calls.push({ method: 'get', table: tableName, wheres: [...tq._wheres] });
        const key = tableName;

        if (mockQueryResults.has(key)) {
          const resultFn = mockQueryResults.get(key);
          if (typeof resultFn === 'function') return resultFn(tq._wheres, tq);
          return resultFn;
        }
        return [];
      },

      async first(where = {}) {
        if (where && Object.keys(where).length > 0) tq.where(where);
        tq._limit = 1;
        const results = await tq.get();
        return results[0] || null;
      },

      async insert(data) {
        calls.push({ method: 'insert', table: tableName, data });
        const key = tableName;
        if (mockInsertResults.has(key)) {
          const val = mockInsertResults.get(key);
          if (typeof val === 'function') return val(data);
          return val;
        }
        return { insertId: 1, affectedRows: 1 };
      },

      async update(data, where = {}) {
        calls.push({ method: 'update', table: tableName, data, where });
        return { affectedRows: 1 };
      },

      async delete(where = {}) {
        calls.push({ method: 'delete', table: tableName, where });
        return { affectedRows: 1 };
      },

      async increment(col, amount = 1, extra = {}) {
        calls.push({ method: 'increment', table: tableName, column: col, amount, extra, wheres: [...tq._wheres] });
        const n = Number(amount);
        const num = Number.isFinite(n) ? n : 1;
        const pk = tq._wheres.find(w => w.data?.id !== undefined)?.data?.id ?? tq._wheres.find(w => w.column === 'id')?.value ?? 1;
        const extraKeys = Object.keys(extra);
        const extraSql = extraKeys.length ? ', ' + extraKeys.map(k => `\`${k}\` = ?`).join(', ') : '';
        const extraVals = extraKeys.map(k => extra[k]);
        await db.query(`UPDATE \`${tableName}\` SET \`${col}\` = \`${col}\` + ?${extraSql} WHERE \`id\` = ?`, [num, ...extraVals, pk]);
        return { affectedRows: 1 };
      },

      async decrement(col, amount = 1, extra = {}) {
        calls.push({ method: 'decrement', table: tableName, column: col, amount, extra, wheres: [...tq._wheres] });
        const n = Number(amount);
        const num = Number.isFinite(n) ? n : 1;
        const pk = tq._wheres.find(w => w.data?.id !== undefined)?.data?.id ?? tq._wheres.find(w => w.column === 'id')?.value ?? 1;
        const extraKeys = Object.keys(extra);
        const extraSql = extraKeys.length ? ', ' + extraKeys.map(k => `\`${k}\` = ?`).join(', ') : '';
        const extraVals = extraKeys.map(k => extra[k]);
        await db.query(`UPDATE \`${tableName}\` SET \`${col}\` = \`${col}\` - ?${extraSql} WHERE \`id\` = ?`, [num, ...extraVals, pk]);
        return { affectedRows: 1 };
      },

      async count() {
        calls.push({ method: 'count', table: tableName, wheres: [...tq._wheres], joins: [...(tq._joins || [])] });
        const res = await tq.get();
        if (Array.isArray(res) && res.length === 1 && (res[0]?.val !== undefined || res[0]?.cnt !== undefined)) {
          return Number(res[0].val ?? res[0].cnt);
        }
        return Array.isArray(res) ? res.length : 0;
      },

      async sum(col) {
        calls.push({ method: 'sum', table: tableName, column: col });
        const res = await tq.get();
        return Array.isArray(res) && res[0]?.val !== undefined ? Number(res[0].val) : 0;
      },

      async avg(col) {
        calls.push({ method: 'avg', table: tableName, column: col });
        const res = await tq.get();
        return Array.isArray(res) && res[0]?.val !== undefined ? Number(res[0].val) : null;
      },

      async min(col) {
        calls.push({ method: 'min', table: tableName, column: col });
        const res = await tq.get();
        return Array.isArray(res) && res[0]?.val !== undefined ? res[0].val : null;
      },

      async max(col) {
        calls.push({ method: 'max', table: tableName, column: col });
        const res = await tq.get();
        return Array.isArray(res) && res[0]?.val !== undefined ? res[0].val : null;
      },

      async getWithCount() {
        calls.push({ method: 'getWithCount', table: tableName });
        const rows = await tq.get();
        const total = rows.length > 0 ? (rows[0]._total_count ?? rows.length) : 0;
        for (const row of rows) delete row._total_count;
        return { rows, total };
      },

      async pluck(col) {
        calls.push({ method: 'pluck', table: tableName, column: col, wheres: [...tq._wheres], joins: [...(tq._joins || [])] });
        const rows = await tq.get();
        return rows.map(r => r[col]).filter(v => v !== undefined);
      }
    };
    setTableQueryState(tq, { wheres: tq._wheres, orWheres: tq._orWheres, orders: tq._orders });
    return tq;
  };

  const db = {
    calls,
    table(name) { return createTableQuery(name); },
    async transaction(fn) {
      calls.push({ method: 'transaction' });
      return fn(db);
    },
    async query(sql, params = []) {
      calls.push({ method: 'query', sql, params });
      if (sql.includes('DESCRIBE')) {
        return [{ Field: 'id', Key: 'PRI' }];
      }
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

async function setupRealBuilderDb() {
  const { default: makeQueryBuilder } = await import('../core/database/QueryBuilder.js');
  const captured = [];
  const capturingDb = {
    cfg: { name: 'test' },
    async ensureTableExists() {},
    async query(sql, params = []) {
      captured.push({ sql, params });
      return { affectedRows: 1 };
    },
    table(name) {
      return makeQueryBuilder(capturingDb).table(name);
    }
  };
  const prevApp = getActiveApp();
  setActiveApp({ db: capturingDb, env: 'production', models: {}, socketRouter: null });
  return {
    captured,
    capturingDb,
    restore() {
      if (prevApp) setActiveApp(prevApp);
      else clearActiveApp();
    }
  };
}

describe('Model', () => {
  let db;

  beforeEach(async () => {
    Config.register('app', { key: 'test-key' });
    mockQueryResults.clear();
    mockInsertResults.clear();
    db = setupMockDb();

    const mod = await import(`../core/database/Model.js?t=${Date.now()}`);
    Model = mod.default;
    modelStateAccessor = (instance) => getModelClassOps(mod.default)?.instanceRecord(instance);
  });

  afterEach(() => {
    clearActiveApp();
  });

  describe('tableName', () => {
    it('auto pluralizes class name', () => {
      class User extends Model { }
      assert.equal(User.tableName(), 'users');
    });

    it('infers irregular and rule-based pluralization', () => {
      class Person extends Model { }
      class Ox extends Model { }
      class Category extends Model { }
      class BlogPost extends Model { }
      class Hero extends Model { }
      class Box extends Model { }
      class Knife extends Model { }

      assert.equal(Person.tableName(), 'people');
      assert.equal(Ox.tableName(), 'oxen');
      assert.equal(Category.tableName(), 'categories');
      assert.equal(BlogPost.tableName(), 'blog_posts');
      assert.equal(Hero.tableName(), 'heroes');
      assert.equal(Box.tableName(), 'boxes');
      assert.equal(Knife.tableName(), 'knives');
    });

    it('uses static table property when defined', () => {
      class Account extends Model { static table = 'accounts_table'; }
      assert.equal(Account.tableName(), 'accounts_table');
    });
  });

  describe('static query methods', () => {
    it('where() returns a thenable builder', async () => {
      class User extends Model { }
      mockQueryResults.set('users', [{ id: 1, name: 'Satou' }]);
      const results = await User.where({ active: 1 });
      assert.equal(results.length, 1);
      assert.equal(results[0].name, 'Satou');
    });

    it('all() returns model instances', async () => {
      class User extends Model { }
      mockQueryResults.set('users', [{ id: 1, name: 'Satou' }, { id: 2, name: 'Tarou' }]);
      const results = await User.all();
      assert.equal(results.length, 2);
      assert.ok(results[0] instanceof User);
    });

    it('orderBy() chains correctly', async () => {
      class User extends Model { }
      mockQueryResults.set('users', [{ id: 2 }, { id: 1 }]);
      const results = await User.orderBy('id', 'DESC');
      assert.equal(results.length, 2);
    });

    it('limit() chains correctly', async () => {
      class User extends Model { }
      mockQueryResults.set('users', [{ id: 1 }]);
      const results = await User.limit(5).get();
      assert.equal(results.length, 1);
    });

    it('distinct() chains correctly', async () => {
      class User extends Model { }
      mockQueryResults.set('users', [{ id: 1, role: 'admin' }, { id: 2, role: 'user' }]);
      const results = await User.distinct().get();
      assert.equal(results.length, 2);
      assert.ok(results[0] instanceof User);
    });

    it('distinct(column) selects and applies distinct', async () => {
      class User extends Model { }
      mockQueryResults.set('users', [{ role: 'admin' }, { role: 'user' }]);
      const results = await User.distinct('role').get();
      assert.equal(results.length, 2);
      assert.ok(results[0] instanceof User);
    });

    it('distinct(col1, col2) selects multiple columns and applies distinct', async () => {
      class User extends Model { }
      mockQueryResults.set('users', [{ role: 'admin', status: 'active' }]);
      const results = await User.distinct('role', 'status').get();
      assert.equal(results.length, 1);
      assert.ok(results[0] instanceof User);
    });

    it('firstOrCreate() returns existing or creates new', async () => {
      class User extends Model { }
      mockQueryResults.set('users', (wheres) => {
        if (wheres.length > 0 && wheres[0].data) {
          if (wheres[0].data.name === 'Satou') return [{ id: 1, name: 'Satou' }];
          if (wheres[0].data.id === 5) return [{ id: 5, name: 'Tarou', age: 20 }];
        }
        return [];
      });
      mockInsertResults.set('users', { insertId: 5 });

      const existing = await User.firstOrCreate({ name: 'Satou' });
      assert.equal(existing.id, 1);

      const created = await User.firstOrCreate({ name: 'Tarou' }, { age: 20 });
      assert.equal(created.id, 5);
      const call = db.calls.find(c => c.method === 'insert' && c.data.name === 'Tarou');
      assert.ok(call);
      assert.equal(call.data.age, 20);
    });

    it('firstOrCreate() recovers from duplicate entry race condition by refetching', async () => {
      class User extends Model { }
      let insertAttempts = 0;
      let existingRecord = null;

      mockQueryResults.set('users', (wheres) => {
        if (wheres.length > 0 && wheres[0].data && wheres[0].data.email === 'race@dstrn.xyz') {
          return existingRecord ? [existingRecord] : [];
        }
        return [];
      });

      const originalTable = db.table.bind(db);
      db.table = (name) => {
        const qb = originalTable(name);
        if (name === 'users') {
          const origInsert = qb.insert.bind(qb);
          qb.insert = async (data) => {
            if (data.email === 'race@dstrn.xyz') {
              insertAttempts++;
              existingRecord = { id: 42, email: 'race@dstrn.xyz', name: 'Concurrent' };
              const dupError = new Error("Duplicate entry 'race@dstrn.xyz' for key 'users_email_unique'");
              dupError.code = 'ER_DUP_ENTRY';
              throw dupError;
            }
            return origInsert(data);
          };
        }
        return qb;
      };

      const result = await User.firstOrCreate({ email: 'race@dstrn.xyz' }, { name: 'Concurrent' });
      assert.equal(result.id, 42);
      assert.equal(result.email, 'race@dstrn.xyz');
      assert.equal(insertAttempts, 1);
    });

    it('updateOrCreate() updates existing or creates new', async () => {
      class User extends Model { }
      mockQueryResults.set('users', (wheres) => {
        if (wheres.length > 0 && wheres[0].data) {
          if (wheres[0].data.name === 'Satou') return [{ id: 1, name: 'Satou' }];
          if (wheres[0].data.id === 5) return [{ id: 5, name: 'Tarou', age: 20 }];
        }
        return [];
      });
      mockInsertResults.set('users', { insertId: 5 });

      const updated = await User.updateOrCreate({ name: 'Satou' }, { age: 25 });
      assert.equal(updated.id, 1);
      const updateCall = db.calls.find(c => c.method === 'update' && c.data.age === 25);
      assert.ok(updateCall);

      const created = await User.updateOrCreate({ 'users.name': 'Tarou' }, { age: 20 });
      assert.equal(created.id, 5);
      const insertCall = db.calls.find(c => c.method === 'insert' && c.data.name === 'Tarou');
      assert.ok(insertCall);
      assert.equal(insertCall.data['users.name'], undefined);
    });

    it('latest(count) returns model instances ordered desc', async () => {
      class Post extends Model { }
      mockQueryResults.set('posts', [{ id: 3 }, { id: 2 }, { id: 1 }]);
      const rows = await Post.latest(3);
      assert.equal(rows.length, 3);
      assert.ok(rows[0] instanceof Post);
      assert.equal(rows[0].id, 3);
    });

    it('latest() with no count returns a single instance or null', async () => {
      class Post extends Model { }
      mockQueryResults.set('posts', [{ id: 7, title: 'newest' }]);
      const post = await Post.latest();
      assert.ok(post instanceof Post);
      assert.equal(post.id, 7);

      mockQueryResults.set('posts', []);
      const missing = await Post.latest();
      assert.equal(missing, null);
    });

    it('latest(count, column) returns array of model instances ordered by custom column desc', async () => {
      class Post extends Model { }
      mockQueryResults.set('posts', [{ id: 1 }]);
      const rows = await Post.latest(1, 'published_at');
      assert.ok(Array.isArray(rows));
      assert.equal(rows.length, 1);
      assert.ok(rows[0] instanceof Post);
    });

    it('latest() does not mutate original model query builder instance', async () => {
      class Post extends Model { }
      mockQueryResults.set('posts', [{ id: 10 }]);
      const query = Post.where('status', 'active');
      await query.latest();
      assert.equal(query.query._limit, null);
      assert.deepEqual(query.query._orders, []);
      await query.latest(3);
      assert.equal(query.query._limit, null);
      assert.deepEqual(query.query._orders, []);
    });
  });

  describe('find', () => {
    it('returns a model instance for existing record', async () => {
      class User extends Model { }
      mockQueryResults.set('users', (wheres) => {
        const idWhere = wheres.find(w => w.type === 'basic' && w.data.id);
        if (idWhere) return [{ id: idWhere.data.id, name: 'Satou' }];
        return [];
      });
      const user = await User.find(1);
      assert.ok(user instanceof User);
      assert.equal(user.name, 'Satou');
    });

    it('returns null for missing record', async () => {
      class User extends Model { }
      mockQueryResults.set('users', []);
      const user = await User.find(999);
      assert.equal(user, null);
    });

    it('throws without an id', async () => {
      class User extends Model { }
      await assert.rejects(() => User.find(null), /requires a non null id/);
      await assert.rejects(() => User.find(undefined), /requires a non null id/);
    });

    it('accepts falsy but defined ids like 0', async () => {
      class User extends Model { }
      mockQueryResults.set('users', [{ id: 0, name: 'zero' }]);
      const user = await User.find(0);
      assert.ok(user);
      assert.equal(user.id, 0);
    });

    it('supports eager loading with with().find(id)', async () => {
      class Url extends Model { static table = 'urls'; }
      class Track extends Model {
        static table = 'tracks';
        urls() { return this.hasMany(Url, 'track_id'); }
      }

      mockQueryResults.set('tracks', (wheres) => {
        const idWhere = wheres.find(w => w.type === 'basic' && w.data.id === 5);
        if (idWhere) return [{ id: 5, title: 'Test Track' }];
        return [];
      });
      mockQueryResults.set('urls', (wheres) => {
        const whereIn = wheres.find(w => w.type === 'whereIn');
        if (whereIn) return [{ id: 100, track_id: 5, url: 'https://cdn.dstrn.xyz/audio.mp3' }];
        return [];
      });

      const track = await Track.with('urls').find(5);
      assert.ok(track instanceof Track);
      assert.equal(track.id, 5);
      assert.equal(track.title, 'Test Track');
      const urls = await track.urls();
      assert.equal(urls.length, 1);
      assert.equal(urls[0].url, 'https://cdn.dstrn.xyz/audio.mp3');
    });

    it('supports chained where().find(id)', async () => {
      class User extends Model { static table = 'users'; }
      mockQueryResults.set('users', (wheres) => {
        const idWhere = wheres.find(w => w.type === 'basic' && w.data.id === 1);
        const activeWhere = wheres.find(w => w.type === 'advanced' && w.column === 'status' && w.value === 'active');
        if (idWhere && activeWhere) return [{ id: 1, name: 'Satou', status: 'active' }];
        return [];
      });

      const user = await User.where('status', 'active').find(1);
      assert.ok(user instanceof User);
      assert.equal(user.id, 1);

      const inactive = await User.where('status', 'inactive').find(1);
      assert.equal(inactive, null);
    });

    it('does not mutate query builder instance when calling find repeatedly', async () => {
      class User extends Model { static table = 'users'; }
      mockQueryResults.set('users', (wheres) => {
        const id1 = wheres.find(w => w.type === 'basic' && w.data.id === 1);
        const id2 = wheres.find(w => w.type === 'basic' && w.data.id === 2);
        const active = wheres.find(w => w.type === 'advanced' && w.column === 'status' && w.value === 'active');
        if (id1 && active && !id2) return [{ id: 1, name: 'Satou', status: 'active' }];
        if (id2 && active && !id1) return [{ id: 2, name: 'Suzuki', status: 'active' }];
        return [];
      });

      const baseQuery = User.where('status', 'active');
      const user1 = await baseQuery.find(1);
      const user2 = await baseQuery.find(2);

      assert.equal(user1?.id, 1);
      assert.equal(user2?.id, 2);
    });
  });

  describe('create', () => {
    it('inserts and returns a model instance', async () => {
      class User extends Model { }
      mockInsertResults.set('users', { insertId: 5, affectedRows: 1 });
      mockQueryResults.set('users', (wheres) => {
        const idWhere = wheres.find(w => w.type === 'basic' && w.data.id);
        if (idWhere && idWhere.data.id === 5) return [{ id: 5, name: 'New User' }];
        return [];
      });

      const user = await User.create({ name: 'New User' });
      assert.ok(user instanceof User);
      assert.equal(user.id, 5);
    });

    it('model layer passes undefined through and the query builder layer rejects it', async () => {
      class User extends Model { static guarded = []; }
      mockInsertResults.set('users', { insertId: 6, affectedRows: 1 });
      mockQueryResults.set('users', (wheres) => {
        const idWhere = wheres.find(w => w.type === 'basic' && w.data.id === 6);
        if (idWhere) return [{ id: 6, name: 'New User' }];
        return [];
      });

      const user = await User.create({ name: 'New User', nickname: undefined });
      assert.equal(user.id, 6);
      const insertCall = db.calls.find(c => c.method === 'insert');
      assert.ok(insertCall);
      assert.equal(Object.hasOwn(insertCall.data, 'nickname'), true);
      assert.equal(insertCall.data.nickname, undefined);
    });

    it('resolves non integer generated primary key from returning results', async () => {
      class Document extends Model { }
      const uuid = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
      mockInsertResults.set('documents', { id: uuid, insertId: 0, affectedRows: 1 });
      mockQueryResults.set('documents', (wheres) => {
        const idWhere = wheres.find(w => w.type === 'basic' && w.data.id === uuid);
        if (idWhere) return [{ id: uuid, title: 'Contract' }];
        return [];
      });

      const doc = await Document.create({ title: 'Contract' });
      assert.ok(doc instanceof Document);
      assert.equal(doc.id, uuid);
    });

    it('generates uuid primary key when model defines keyType as uuid', async () => {
      class Item extends Model {
        static keyType = 'uuid';
      }
      mockInsertResults.set('items', { insertId: 0, affectedRows: 1 });
      mockQueryResults.set('items', (wheres) => {
        const idWhere = wheres.find(w => w.type === 'basic' && w.data.id);
        if (idWhere) return [{ id: idWhere.data.id, name: 'Gadget' }];
        return [];
      });

      const item = await Item.create({ name: 'Gadget' });
      assert.ok(item instanceof Item);
      assert.ok(typeof item.id === 'string' && item.id.length > 20);
    });
  });

  describe('instance save', () => {
    it('inserts when no pk exists', async () => {
      class User extends Model { }
      mockInsertResults.set('users', { insertId: 10 });
      const user = new User({ name: 'Satou' });
      await user.save();
      assert.equal(user.id, 10);
    });

    it('populates created_at and updated_at on save when model uses timestamps', async () => {
      class Article extends Model {
        static timestamps = true;
      }
      mockInsertResults.set('articles', { insertId: 1 });
      const article = new Article({ title: 'News' });
      await article.save();
      assert.ok(article.created_at instanceof Date);
      assert.ok(article.updated_at instanceof Date);
      const insertCall = db.calls.find(c => c.method === 'insert' && c.table === 'articles');
      assert.ok(insertCall.data.created_at);
      assert.ok(insertCall.data.updated_at);
    });

    it('preserves existing timestamp values on save when provided', async () => {
      class Article extends Model {
        static timestamps = true;
      }
      mockInsertResults.set('articles', { insertId: 2 });
      const customDate = new Date('2025-01-01T00:00:00Z');
      const article = new Article({ title: 'Old News', created_at: customDate });
      await article.save();
      assert.equal(article.created_at, customDate);
      assert.ok(article.updated_at instanceof Date);
    });

    it('applies column specific timestamp formatting when model casts differ', async () => {
      class Article extends Model {
        static timestamps = true;
        static casts = {
          created_at: 'string',
          updated_at: 'date'
        };
      }
      mockInsertResults.set('articles', { insertId: 3 });
      const article = new Article({ title: 'Special News' });
      await article.save();
      assert.ok(article.created_at);
      assert.ok(article.updated_at);
    });

    it('generates uuid primary key on save when model defines keyType as uuid', async () => {
      class Item extends Model {
        static keyType = 'uuid';
      }
      mockInsertResults.set('items', { insertId: 0, affectedRows: 1 });
      const item = new Item({ name: 'Gadget' });
      await item.save();
      assert.ok(typeof item.id === 'string' && item.id.length > 20);
      assert.equal(item.getKey(), item.id);
    });

    it('resolves non integer primary key on save from returning results', async () => {
      class Document extends Model { }
      const uuid = 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11';
      mockInsertResults.set('documents', { id: uuid, insertId: 0, affectedRows: 1 });
      const doc = new Document({ title: 'Contract' });
      await doc.save();
      assert.equal(doc.id, uuid);
      assert.equal(doc.getKey(), uuid);
    });

    it('subsequent save on uuid model performs update instead of duplicate insert', async () => {
      class Item extends Model {
        static keyType = 'uuid';
      }
      mockInsertResults.set('items', { insertId: 0, affectedRows: 1 });
      const item = new Item({ name: 'Gadget' });
      await item.save();
      const initialId = item.id;
      item.name = 'Gadget Updated';
      await item.save();
      assert.equal(item.id, initialId);
      const updateCall = db.calls.find(c => c.method === 'update' && c.table === 'items');
      assert.ok(updateCall);
      assert.equal(updateCall.data.name, 'Gadget Updated');
    });

    it('inserts when instance has predefined primary key and updates on subsequent save', async () => {
      class User extends Model { }
      const user = new User({ id: 50, name: 'Satou' });
      await user.save();
      const insertCall = db.calls.find(c => c.method === 'insert' && c.table === 'users');
      assert.ok(insertCall);
      assert.equal(insertCall.data.id, 50);
      assert.equal(insertCall.data.name, 'Satou');

      user.name = 'Satou Updated';
      await user.save();
      const updateCall = db.calls.find(c => c.method === 'update' && c.table === 'users');
      assert.ok(updateCall);
      assert.equal(updateCall.data.name, 'Satou Updated');
      assert.deepEqual(updateCall.where, { id: 50 });
    });

    it('causes diagnostic error on primary key collision when saving record with predefined primary key', async () => {
      class User extends Model { }
      mockInsertResults.set('users', () => {
        const err = new Error("Duplicate entry '50' for key 'PRIMARY'");
        err.code = 'ER_DUP_ENTRY';
        throw err;
      });
      const user = new User({ id: 50, name: 'Satou' });
      await assert.rejects(async () => {
        await user.save();
      }, (err) => {
        return err.isDiagnostic === true;
      });
    });

    it('updates when pk exists', async () => {
      class User extends Model { }
      const user = hydrate(User,{ id: 1, name: 'Satou' });
      user.name = 'Satou Updated';
      await user.save();
      const updateCall = db.calls.find(c => c.method === 'update' && c.table === 'users');
      assert.ok(updateCall);
      assert.equal(updateCall.data.name, 'Satou Updated');
    });

    it('save with new data merges attributes', async () => {
      class User extends Model { static guarded = []; }
      const user = hydrate(User,{ id: 1, name: 'Old' });
      await user.save({ name: 'New', email: 'new@dstrn.xyz' });
      assert.equal(user.name, 'New');
      assert.equal(user.email, 'new@dstrn.xyz');
    });

    it('save snapshots attributes and restores on update failure', async () => {
      class User extends Model { }
      const user = hydrate(User,{ id: 1, name: 'Old' });
      const failingDb = {
        calls: [],
        table(name) {
          return {
            _table: name,
            _selects: ['*'],
            _wheres: [],
            _orWheres: [],
            _groups: [],
            _orders: [],
            _limit: null,
            _offset: null,
            _distinct: false,
            hashFields: ['password', 'secret'],
            where(col) { return this; },
            async first(where) { return Object.assign({}, modelStateAccessor(user).attributes); },
            async insert(data) { throw new Error('insert failed'); },
            async update(data, where) { throw new Error('update failed'); }
          };
        },
        async query(sql, params = []) {
          if (sql.includes('DESCRIBE')) return [{ Field: 'id', Key: 'PRI' }];
          return [];
        }
      };
      const originalApp = getActiveApp();
      setActiveApp({ ...originalApp, db: failingDb });
      try {
        await assert.rejects(() => user.save({ name: 'New', bad: 'data' }), /update failed/);
        assert.equal(user.name, 'Old');
        assert.equal(user.bad, undefined);
      } finally {
        setActiveApp(originalApp);
      }
    });

    it('save snapshots attributes and restores on insert failure', async () => {
      class User extends Model { }
      const user = new User({ name: 'Old' });
      const failingDb = {
        calls: [],
        table(name) {
          return {
            _table: name,
            _selects: ['*'],
            _wheres: [],
            _orWheres: [],
            _groups: [],
            _orders: [],
            _limit: null,
            _offset: null,
            _distinct: false,
            hashFields: ['password', 'secret'],
            where(col) { return this; },
            async first(where) { return null; },
            async insert(data) { throw new Error('insert failed'); },
            async update(data, where) { throw new Error('update failed'); }
          };
        },
        async query(sql, params = []) {
          if (sql.includes('DESCRIBE')) return [{ Field: 'id', Key: 'PRI' }];
          return [];
        }
      };
      const originalApp = getActiveApp();
      setActiveApp({ ...originalApp, db: failingDb });
      try {
        await assert.rejects(() => user.save({ name: 'New', bad: 'data' }), /insert failed/);
        assert.equal(user.name, 'Old');
        assert.equal(user.bad, undefined);
      } finally {
        setActiveApp(originalApp);
      }
    });
  });

  describe('instance delete', () => {
    it('deletes by pk', async () => {
      class User extends Model { }
      const user = hydrate(User,{ id: 5, name: 'Satou' });
      await user.delete();
      const deleteCall = db.calls.find(c => c.method === 'delete' && c.table === 'users');
      assert.ok(deleteCall);
    });

    it('throws without a pk', async () => {
      class User extends Model { }
      const user = new User({ name: 'No ID' });
      await assert.rejects(() => user.delete(), /cannot delete/);
    });

    it('marks instance unpersisted after delete so subsequent save attempts insert', async () => {
      class User extends Model { }
      const user = hydrate(User,{ id: 5, name: 'Satou' });
      assert.equal(modelStateAccessor(user).persisted, true);
      await user.delete();
      assert.equal(modelStateAccessor(user).persisted, false);

      await user.save();
      const insertCall = db.calls.find(c => c.method === 'insert' && c.table === 'users');
      assert.ok(insertCall);
      assert.equal(insertCall.data.id, 5);
      assert.equal(modelStateAccessor(user).persisted, true);
    });
  });

  describe('toJSON', () => {
    it('excludes hidden fields', () => {
      class User extends Model { static hidden = ['password', 'secret']; }
      const user = new User({ id: 1, name: 'Satou', password: 'hashed', secret: 'key' });
      const json = user.toJSON();
      assert.equal(json.name, 'Satou');
      assert.equal(json.password, undefined);
      assert.equal(json.secret, undefined);
    });

    it('only includes fields specified in visible allowlist', () => {
      class User extends Model { static visible = ['id', 'name']; }
      const user = new User({ id: 1, name: 'Satou', email: 'satou@dstrn.xyz', role: 'admin' });
      const json = user.toJSON();
      assert.equal(json.id, 1);
      assert.equal(json.name, 'Satou');
      assert.equal(json.email, undefined);
      assert.equal(json.role, undefined);
    });

    it('includes prototype getters when specified in visible allowlist', () => {
      class User extends Model {
        static visible = ['id', 'fullName'];
        get fullName() {
          return `${this.first_name} ${this.last_name}`;
        }
      }
      const user = new User({ id: 1, first_name: 'Tarou', last_name: 'Yamada' });
      const json = user.toJSON();
      assert.equal(json.id, 1);
      assert.equal(json.fullName, 'Tarou Yamada');
      assert.equal(json.first_name, undefined);
      assert.equal(json.last_name, undefined);
    });

    it('prioritizes visible allowlist over hidden list', () => {
      class User extends Model {
        static hidden = ['password', 'token'];
        static visible = ['id', 'token'];
      }
      const user = new User({ id: 1, name: 'Satou', password: 'secretpassword', token: 'allowlisted' });
      const json = user.toJSON();
      assert.equal(json.id, 1);
      assert.equal(json.token, 'allowlisted');
      assert.equal(json.name, undefined);
      assert.equal(json.password, undefined);
    });

    it('inherits hidden fields from parent classes', () => {
      class BaseEntity extends Model { }
      class Employee extends BaseEntity { static hidden = ['ssn']; }
      const emp = new Employee({ id: 1, name: 'Tanaka', password: 'secretpassword', token: 'tok123', ssn: '999-00-1111' });
      const json = emp.toJSON();
      assert.equal(json.name, 'Tanaka');
      assert.equal(json.password, undefined);
      assert.equal(json.token, undefined);
      assert.equal(json.ssn, undefined);
    });

    it('excludes internal _ properties', () => {
      class User extends Model { }
      const user = new User({ id: 1, name: 'Satou' });
      const json = user.toJSON();
      assert.equal(json.name, 'Satou');
      assert.equal(json._relations, undefined);
    });

    it('includes eager loaded relations', () => {
      class User extends Model { }
      const user = new User({ id: 1, name: 'Satou' });
      modelStateAccessor(user).relations = {
        posts: [
          new (class Post extends Model { })(
            { id: 10, title: 'post 1' }
          )
        ]
      };
      const json = user.toJSON();
      assert.ok(Array.isArray(json.posts));
      assert.equal(json.posts[0].title, 'post 1');
    });

    it('filters eager loaded relations and pivot when visible is defined', () => {
      class User extends Model { static visible = ['id', 'name']; }
      const user = new User({ id: 1, name: 'Satou' });
      user.pivot = { role: 'admin' };
      modelStateAccessor(user).relations = {
        posts: [new (class Post extends Model { })({ id: 10, title: 'post 1' })]
      };
      const json = user.toJSON();
      assert.equal(json.id, 1);
      assert.equal(json.name, 'Satou');
      assert.equal(json.pivot, undefined);
      assert.equal(json.posts, undefined);
    });

    it('includes relations and pivot when explicitly specified in visible', () => {
      class User extends Model { static visible = ['id', 'posts', 'pivot']; }
      const user = new User({ id: 1, name: 'Satou' });
      user.pivot = { role: 'admin' };
      modelStateAccessor(user).relations = {
        posts: [new (class Post extends Model { })({ id: 10, title: 'post 1' })]
      };
      const json = user.toJSON();
      assert.equal(json.id, 1);
      assert.equal(json.name, undefined);
      assert.deepEqual(json.pivot, { role: 'admin' });
      assert.equal(json.posts.length, 1);
      assert.equal(json.posts[0].title, 'post 1');
    });

    it('excludes relations and pivot when listed in hidden', () => {
      class User extends Model { static hidden = ['posts', 'pivot']; }
      const user = new User({ id: 1, name: 'Satou' });
      user.pivot = { role: 'admin' };
      modelStateAccessor(user).relations = {
        posts: [new (class Post extends Model { })({ id: 10, title: 'post 1' })]
      };
      const json = user.toJSON();
      assert.equal(json.name, 'Satou');
      assert.equal(json.pivot, undefined);
      assert.equal(json.posts, undefined);
    });

    it('omits relationship methods and functions from visible when relation is not loaded', () => {
      class Post extends Model { }
      class User extends Model {
        static visible = ['id', 'name', 'posts'];
        posts() {
          return this.hasMany(Post);
        }
        helperMethod() {
          return true;
        }
      }
      const user = new User({ id: 1, name: 'Satou' });
      const json = user.toJSON();
      assert.equal(json.id, 1);
      assert.equal(json.name, 'Satou');
      assert.equal(json.posts, undefined);
      assert.equal(typeof json.posts, 'undefined');
    });
  });

  describe('magic finders', () => {
    it('findByEmail delegates to where().first()', async () => {
      class User extends Model { }
      mockQueryResults.set('users', (wheres) => {
        const emailWhere = wheres.find(w => w.type === 'basic' && w.data.email);
        if (emailWhere) return [{ id: 1, email: emailWhere.data.email }];
        return [];
      });

      const user = await User.findByEmail('satou@dstrn.xyz');
      assert.ok(user);
      assert.equal(user.email, 'satou@dstrn.xyz');
    });

    it('findByName works for any column', async () => {
      class User extends Model { }
      mockQueryResults.set('users', (wheres) => {
        const nameWhere = wheres.find(w => w.type === 'basic' && w.data.name);
        if (nameWhere) return [{ id: 1, name: nameWhere.data.name }];
        return [];
      });

      const user = await User.findByName('Satou');
      assert.equal(user.name, 'Satou');
    });
  });

  describe('relationships', () => {
    it('hasMany returns a builder with relation metadata', () => {
      class Post extends Model { static table = 'posts'; }
      class User extends Model {
        static table = 'users';
        posts() { return this.hasMany(Post, 'user_id'); }
      }

      const user = new User({ id: 1 });
      const qb = user.posts();
      assert.ok(getModelQueryState(qb).relation);
      assert.equal(getModelQueryState(qb).relation.type, 'hasMany');
      assert.equal(getModelQueryState(qb).relation.foreignKey, 'user_id');
      assert.equal(getModelQueryState(qb).relation.localKey, 'id');
    });

    it('hasOne returns a builder with relation metadata', () => {
      class Profile extends Model { static table = 'profiles'; }
      class User extends Model {
        static table = 'users';
        profile() { return this.hasOne(Profile, 'user_id'); }
      }

      const user = new User({ id: 1 });
      const qb = user.profile();
      assert.ok(getModelQueryState(qb).relation);
      assert.equal(getModelQueryState(qb).relation.type, 'hasOne');
      assert.equal(getModelQueryState(qb).relation.foreignKey, 'user_id');
    });

    it('belongsTo returns a builder with relation metadata', () => {
      class User extends Model { static table = 'users'; }
      class Post extends Model {
        static table = 'posts';
        author() { return this.belongsTo(User, 'user_id'); }
      }

      const post = new Post({ id: 1, user_id: 5 });
      const qb = post.author();
      assert.ok(getModelQueryState(qb).relation);
      assert.equal(getModelQueryState(qb).relation.type, 'belongsTo');
      assert.equal(getModelQueryState(qb).relation.foreignKey, 'user_id');
      assert.equal(getModelQueryState(qb).relation.ownerKey, 'id');
    });

    it('hasMany with custom local key', () => {
      class Comment extends Model { static table = 'comments'; }
      class Post extends Model {
        static table = 'posts';
        comments() { return this.hasMany(Comment, 'post_uuid', 'uuid'); }
      }

      const post = new Post({ id: 1, uuid: 'abc-123' });
      const qb = post.comments();
      assert.equal(getModelQueryState(qb).relation.localKey, 'uuid');
      assert.equal(getModelQueryState(qb).relation.foreignKey, 'post_uuid');
    });

    it('belongsToMany returns a builder with relationship metadata and inferred defaults', () => {
      class Role extends Model { static table = 'roles'; }
      class User extends Model {
        static table = 'users';
        roles() { return this.belongsToMany(Role); }
      }

      const user = new User({ id: 1 });
      const qb = user.roles();
      assert.ok(getModelQueryState(qb).relation);
      assert.equal(getModelQueryState(qb).relation.type, 'belongsToMany');
      assert.equal(getModelQueryState(qb).relation.pivotTable, 'role_user');
      assert.equal(getModelQueryState(qb).relation.foreignPivotKey, 'user_id');
      assert.equal(getModelQueryState(qb).relation.relatedPivotKey, 'role_id');
      assert.equal(getModelQueryState(qb).relation.parentKey, 'id');
      assert.equal(getModelQueryState(qb).relation.relatedKey, 'id');
    });

    it('belongsToMany resolves custom primary keys on parent and related models', () => {
      class RoleWithCustomPk extends Model {
        static table = 'roles';
        static primaryKey = 'role_uuid';
      }
      class UserWithCustomPk extends Model {
        static table = 'users';
        static primaryKey = 'user_uuid';
        roles() { return this.belongsToMany(RoleWithCustomPk); }
      }

      const user = new UserWithCustomPk({ user_uuid: 'u-123' });
      const qb = user.roles();
      assert.equal(getModelQueryState(qb).relation.parentKey, 'user_uuid');
      assert.equal(getModelQueryState(qb).relation.relatedKey, 'role_uuid');
    });

    it('belongsToMany accepts explicit pivot table and keys', () => {
      class Permission extends Model { static table = 'permissions'; }
      class User extends Model {
        static table = 'users';
        permissions() { return this.belongsToMany(Permission, 'user_perms', 'usr_id', 'perm_id', 'custom_id', 'uuid'); }
      }

      const user = new User({ custom_id: 10 });
      const qb = user.permissions();
      assert.equal(getModelQueryState(qb).relation.pivotTable, 'user_perms');
      assert.equal(getModelQueryState(qb).relation.foreignPivotKey, 'usr_id');
      assert.equal(getModelQueryState(qb).relation.relatedPivotKey, 'perm_id');
      assert.equal(getModelQueryState(qb).relation.parentKey, 'custom_id');
      assert.equal(getModelQueryState(qb).relation.relatedKey, 'uuid');
    });

    it('withPivot registers additional pivot columns on belongsToMany query', () => {
      class Role extends Model { static table = 'roles'; }
      class User extends Model {
        static table = 'users';
        roles() { return this.belongsToMany(Role).withPivot('expires_at', 'level'); }
      }

      const user = new User({ id: 1 });
      const qb = user.roles();
      assert.deepEqual(getModelQueryState(qb).relation.pivotColumns, ['expires_at', 'level']);
    });

    it('belongsToMany quotes pivot columns and table identifiers in generated sql', async () => {
      class Role extends Model { static table = 'roles'; }
      class User extends Model {
        static table = 'users';
        roles() { return this.belongsToMany(Role, 'user_roles', 'user_id', 'role_id').withPivot('order', 'group'); }
      }
      const user = new User({ id: 1 });
      const qb = user.roles();
      await qb.get();
      const rawExpressions = qb.query._rawSelects.map(s => s.expression);
      assert.ok(rawExpressions.some(e => /[`"]user_roles[`"]\.[`"]order[`"]\s+AS\s+[`"]_pivot_order[`"]/.test(e)));
      assert.ok(rawExpressions.some(e => /[`"]user_roles[`"]\.[`"]group[`"]\s+AS\s+[`"]_pivot_group[`"]/.test(e)));
    });

    it('caches relationship under relation name on property await', async () => {
      class User extends Model { static table = 'users'; }
      class Post extends Model {
        static table = 'posts';
        author() { return this.belongsTo(User, 'user_id'); }
      }

      mockQueryResults.set('users', () => [{ id: 5, name: 'Alice' }]);

      const post = new Post({ id: 1, user_id: 5 });
      const author = await post.author;
      assert.ok(author);
      assert.equal(author.name, 'Alice');
      assert.equal(post.author.name, 'Alice');
      assert.equal(post.author.name, 'Alice');
      assert.equal(post.toJSON().author.name, 'Alice');
    });

    it('belongsToMany expands composite primary keys into multi condition join', async () => {
      class TeamMember extends Model {
        static table = 'team_members';
        static primaryKey = ['org_id', 'member_id'];
      }
      class Project extends Model {
        static table = 'projects';
        members() {
          return this.belongsToMany(TeamMember, 'project_members', 'project_id', ['pivot_org_id', 'pivot_member_id'], 'id', ['org_id', 'member_id']);
        }
      }

      const project = new Project({ id: 5 });
      const qb = project.members();
      await qb.get();
      const join = qb.query._joins[0];
      assert.equal(join.type, 'JOIN_CLAUSE');
      assert.equal(join.table, 'project_members');
      assert.deepEqual(join.clauses, [
        { first: 'project_members.pivot_org_id', operator: '=', second: 'team_members.org_id' },
        { first: 'project_members.pivot_member_id', operator: '=', second: 'team_members.member_id' }
      ]);
    });
  });

  describe('eager loading', () => {
    it('with() loads hasMany relation', async () => {
      class Post extends Model { static table = 'posts'; }
      class User extends Model {
        static table = 'users';
        posts() { return this.hasMany(Post, 'user_id'); }
      }

      mockQueryResults.set('users', (wheres) => [
        { id: 1, name: 'Satou' },
        { id: 2, name: 'Tarou' }
      ]);
      mockQueryResults.set('posts', (wheres) => {
        const whereIn = wheres.find(w => w.type === 'whereIn');
        if (whereIn) {
          return [
            { id: 10, title: 'post A', user_id: 1 },
            { id: 11, title: 'post B', user_id: 1 },
            { id: 12, title: 'post C', user_id: 2 }
          ];
        }
        return [];
      });

      const users = await User.with('posts').get();
      assert.equal(users.length, 2);

      const satou = users.find(u => u.name === 'Satou');
      assert.ok(satou.posts);
      assert.equal(satou.posts.length, 2);

      const tarou = users.find(u => u.name === 'Tarou');
      assert.equal(tarou.posts.length, 1);
    });

    it('with() loads belongsTo relation', async () => {
      class User extends Model { static table = 'users'; }
      class Post extends Model {
        static table = 'posts';
        author() { return this.belongsTo(User, 'user_id'); }
      }

      mockQueryResults.set('posts', (wheres) => [
        { id: 10, title: 'post A', user_id: 1 },
        { id: 11, title: 'post B', user_id: 2 }
      ]);
      mockQueryResults.set('users', (wheres) => {
        const whereIn = wheres.find(w => w.type === 'whereIn');
        if (whereIn) {
          return [
            { id: 1, name: 'Satou' },
            { id: 2, name: 'Tarou' }
          ];
        }
        return [];
      });

      const posts = await Post.with('author').get();
      assert.equal(posts.length, 2);

      const postA = posts.find(p => p.title === 'post A');
      assert.ok(postA.author);
      assert.equal(postA.author.name, 'Satou');
    });

    it('with() loads hasOne relation', async () => {
      class Profile extends Model { static table = 'profiles'; }
      class User extends Model {
        static table = 'users';
        profile() { return this.hasOne(Profile, 'user_id'); }
      }

      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
      mockQueryResults.set('profiles', (wheres) => {
        const whereIn = wheres.find(w => w.type === 'whereIn');
        if (whereIn) return [{ id: 100, user_id: 1, bio: 'hello' }];
        return [];
      });

      const users = await User.with('profile').get();
      assert.equal(users[0].profile.bio, 'hello');
    });

    it('with() handles empty relation gracefully', async () => {
      class Post extends Model { static table = 'posts'; }
      class User extends Model {
        static table = 'users';
        posts() { return this.hasMany(Post, 'user_id'); }
      }

      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
      mockQueryResults.set('posts', () => []);

      const users = await User.with('posts').get();
      assert.equal(users[0].posts.length, 0);
      assert.deepEqual(users[0].toJSON().posts, []);
    });

    it('with() loads multiple relations', async () => {
      class Post extends Model { static table = 'posts'; }
      class Profile extends Model { static table = 'profiles'; }
      class User extends Model {
        static table = 'users';
        posts() { return this.hasMany(Post, 'user_id'); }
        profile() { return this.hasOne(Profile, 'user_id'); }
      }

      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
      mockQueryResults.set('posts', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) return [{ id: 10, user_id: 1, title: 'post' }];
        return [];
      });
      mockQueryResults.set('profiles', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) return [{ id: 100, user_id: 1, bio: 'bio' }];
        return [];
      });

      const users = await User.with('posts', 'profile').get();
      assert.equal(users[0].posts.length, 1);
      assert.equal(users[0].profile.bio, 'bio');
    });

    it('with() chunks keys over 500 while preserving relationship constraints', async () => {
      class Post extends Model { static table = 'posts'; }
      class User extends Model {
        static table = 'users';
        activePosts() { return this.hasMany(Post, 'user_id').where('status', 'active'); }
      }

      const dummyUsers = Array.from({ length: 600 }, (_, i) => ({ id: i + 1, name: `User ${i + 1}` }));
      mockQueryResults.set('users', () => dummyUsers);

      const capturedPostWheres = [];
      mockQueryResults.set('posts', (wheres) => {
        capturedPostWheres.push([...wheres]);
        return [];
      });

      await User.with('activePosts').get();

      assert.equal(capturedPostWheres.length, 2);
      for (const wheres of capturedPostWheres) {
        const hasStatus = wheres.some(w => w.column === 'status' && w.value === 'active');
        assert.ok(hasStatus);
        const hasWhereIn = wheres.some(w => w.type === 'whereIn');
        assert.ok(hasWhereIn);
      }
    });
  });

  describe('nested eager loading', () => {
    it('with() loads nested hasMany relations via dot notation', async () => {
      class Comment extends Model { static table = 'comments'; }
      class Post extends Model {
        static table = 'posts';
        comments() { return this.hasMany(Comment, 'post_id'); }
      }
      class User extends Model {
        static table = 'users';
        posts() { return this.hasMany(Post, 'user_id'); }
      }

      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
      mockQueryResults.set('posts', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) {
          return [{ id: 10, user_id: 1, title: 'post A' }];
        }
        return [];
      });
      mockQueryResults.set('comments', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) {
          return [
            { id: 100, post_id: 10, body: 'comment 1' },
            { id: 101, post_id: 10, body: 'comment 2' }
          ];
        }
        return [];
      });

      const users = await User.with('posts.comments').get();
      assert.equal(users.length, 1);

      const posts = users[0].posts;
      assert.equal(posts.length, 1);

      const comments = posts[0].comments;
      assert.equal(comments.length, 2);
      assert.equal(comments[0].body, 'comment 1');
      assert.equal(comments[1].body, 'comment 2');
    });

    it('with() loads nested belongsTo via dot notation', async () => {
      class User extends Model { static table = 'users'; }
      class Post extends Model {
        static table = 'posts';
        author() { return this.belongsTo(User, 'user_id'); }
      }
      class Comment extends Model {
        static table = 'comments';
        post() { return this.belongsTo(Post, 'post_id'); }
      }

      mockQueryResults.set('comments', () => [
        { id: 100, post_id: 10, body: 'nice' }
      ]);
      mockQueryResults.set('posts', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) {
          return [{ id: 10, user_id: 1, title: 'post A' }];
        }
        return [];
      });
      mockQueryResults.set('users', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) {
          return [{ id: 1, name: 'Satou' }];
        }
        return [];
      });

      const comments = await Comment.with('post.author').get();
      assert.equal(comments.length, 1);

      const post = comments[0].post;
      assert.ok(post);
      assert.equal(post.title, 'post A');

      const author = post.author;
      assert.ok(author);
      assert.equal(author.name, 'Satou');
    });

    it('nested loading serializes correctly via toJSON', async () => {
      class Comment extends Model { static table = 'comments'; static hidden = []; }
      class Post extends Model {
        static table = 'posts';
        static hidden = [];
        comments() { return this.hasMany(Comment, 'post_id'); }
      }
      class User extends Model {
        static table = 'users';
        static hidden = [];
        posts() { return this.hasMany(Post, 'user_id'); }
      }

      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
      mockQueryResults.set('posts', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) return [{ id: 10, user_id: 1, title: 'post' }];
        return [];
      });
      mockQueryResults.set('comments', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) return [{ id: 100, post_id: 10, body: 'reply' }];
        return [];
      });

      const users = await User.with('posts.comments').get();
      const json = users[0].toJSON();

      assert.ok(Array.isArray(json.posts));
      assert.equal(json.posts[0].title, 'post');
      assert.ok(Array.isArray(json.posts[0].comments));
      assert.equal(json.posts[0].comments[0].body, 'reply');
    });
  });

  describe('instance load', () => {
    it('load() eagerly loads relations on existing instance', async () => {
      class Post extends Model { static table = 'posts'; }
      class User extends Model {
        static table = 'users';
        posts() { return this.hasMany(Post, 'user_id'); }
      }

      mockQueryResults.set('posts', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) {
          return [{ id: 10, user_id: 1, title: 'loaded post' }];
        }
        return [];
      });

      const user = new User({ id: 1, name: 'Satou' });
      await user.load('posts');
      assert.ok(user.posts);
      assert.equal(user.posts.length, 1);
      assert.equal(user.posts[0].title, 'loaded post');
    });

    it('eager loads relationship when passed object constraint map', async () => {
      class User extends Model {
        static table = 'users';
        posts() { return this.hasMany(Post, 'user_id'); }
      }
      class Post extends Model {
        static table = 'posts';
      }

      mockQueryResults.set('posts', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) {
          return [{ id: 10, user_id: 1, title: 'active post' }];
        }
        return [];
      });

      const user = new User({ id: 1, name: 'Satou' });
      await user.load({ posts: q => q.where('active', 1) });
      assert.ok(user.posts);
      assert.equal(user.posts.length, 1);
      assert.equal(user.posts[0].title, 'active post');
    });
  });

  describe('relation short circuit', () => {
    it('await instance.relation() returns cached belongsTo without hitting db', async () => {
      class User extends Model { static table = 'users'; }
      class Post extends Model {
        static table = 'posts';
        author() { return this.belongsTo(User, 'user_id'); }
      }

      mockQueryResults.set('posts', () => [{ id: 10, title: 'post A', user_id: 1 }]);
      mockQueryResults.set('users', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) return [{ id: 1, name: 'Satou' }];
        return [];
      });

      const posts = await Post.with('author').get();
      const post = posts[0];

      db.calls.length = 0;

      const author = await post.author();
      assert.equal(author.name, 'Satou');
      assert.equal(db.calls.length, 0);
    });

    it('await instance.relation() returns cached hasMany without hitting db', async () => {
      class Post extends Model { static table = 'posts'; }
      class User extends Model {
        static table = 'users';
        posts() { return this.hasMany(Post, 'user_id'); }
      }

      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
      mockQueryResults.set('posts', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) return [{ id: 10, user_id: 1, title: 'post A' }];
        return [];
      });

      const users = await User.with('posts').get();
      const user = users[0];

      db.calls.length = 0;

      const posts = await user.posts();
      assert.equal(posts.length, 1);
      assert.equal(posts[0].title, 'post A');
      assert.equal(db.calls.length, 0);
    });

    it('await instance.relation() returns cached hasOne without hitting db', async () => {
      class Profile extends Model { static table = 'profiles'; }
      class User extends Model {
        static table = 'users';
        profile() { return this.hasOne(Profile, 'user_id'); }
      }

      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
      mockQueryResults.set('profiles', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) return [{ id: 100, user_id: 1, bio: 'hello' }];
        return [];
      });

      const users = await User.with('profile').get();
      const user = users[0];

      db.calls.length = 0;

      const profile = await user.profile();
      assert.equal(profile.bio, 'hello');
      assert.equal(db.calls.length, 0);
    });

    it('constrained builder hits db even when relation is cached', async () => {
      class Post extends Model { static table = 'posts'; }
      class User extends Model {
        static table = 'users';
        posts() { return this.hasMany(Post, 'user_id'); }
      }

      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
      mockQueryResults.set('posts', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) return [{ id: 10, user_id: 1, title: 'post A' }];
        return [{ id: 10, user_id: 1, title: 'post A' }];
      });

      const users = await User.with('posts').get();
      const user = users[0];

      db.calls.length = 0;

      const posts = await user.posts().where('title', 'post A');
      assert.ok(db.calls.length > 0);
    });

    it('unloaded relation still queries db', async () => {
      class User extends Model { static table = 'users'; }
      class Post extends Model {
        static table = 'posts';
        author() { return this.belongsTo(User, 'user_id'); }
      }

      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);

      const post = new Post({ id: 10, title: 'post A', user_id: 1 });

      db.calls.length = 0;

      const author = await post.author();
      assert.equal(author.name, 'Satou');
      assert.ok(db.calls.length > 0);
    });

    it('null cached belongsTo returns null without hitting db', async () => {
      class User extends Model { static table = 'users'; }
      class Post extends Model {
        static table = 'posts';
        author() { return this.belongsTo(User, 'user_id'); }
      }

      mockQueryResults.set('posts', () => [{ id: 10, title: 'orphan', user_id: 99 }]);
      mockQueryResults.set('users', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) return [];
        return [];
      });

      const posts = await Post.with('author').get();
      const post = posts[0];

      db.calls.length = 0;

      const author = await post.author;
      assert.equal(author, null);
      assert.equal(await post.author(), null);
      assert.equal(db.calls.length, 0);
    });

    it('allows assigning directly to relation properties on eager loaded models', async () => {
      class Post extends Model { static table = 'posts'; }
      class User extends Model {
        static table = 'users';
        posts() { return this.hasMany(Post, 'user_id'); }
      }

      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
      mockQueryResults.set('posts', () => [
        { id: 10, title: 'post A', user_id: 1 },
        { id: 11, title: 'post B', user_id: 1 }
      ]);

      const users = await User.with('posts').get();
      const user = users[0];
      assert.equal(user.posts.length, 2);

      const customPosts = [new Post({ id: 99, title: 'custom', user_id: 1 })];
      user.posts = customPosts;

      assert.equal(user.posts.length, 1);
      assert.equal(user.posts[0].title, 'custom');
      assert.deepEqual(user.toJSON().posts, [{ id: 99, title: 'custom', user_id: 1 }]);
    });

    it('allows assigning null or new model to belongsTo/hasOne relation on eager loaded models', async () => {
      class User extends Model { static table = 'users'; }
      class Post extends Model {
        static table = 'posts';
        author() { return this.belongsTo(User, 'user_id'); }
      }

      mockQueryResults.set('posts', () => [{ id: 10, title: 'post A', user_id: 1 }]);
      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);

      const posts = await Post.with('author').get();
      const post = posts[0];
      assert.equal(post.author.name, 'Satou');

      post.author = new User({ id: 2, name: 'Tarou' });
      assert.equal(post.author.name, 'Tarou');
      assert.deepEqual(post.toJSON().author, { id: 2, name: 'Tarou' });

      post.author = null;
      assert.equal(await post.author, null);
      assert.equal(await post.author(), null);
      assert.equal(post.toJSON().author, null);
    });

    it('binds private #state methods cleanly on single relation proxy', async () => {
      class Post extends Model {
        static table = 'posts';
        author() { return this.belongsTo(User, 'user_id'); }
      }
      class User extends Model {
        static table = 'users';
        static guarded = [];
        posts() { return this.hasMany(Post, 'user_id'); }
      }

      mockQueryResults.set('posts', () => [{ id: 10, title: 'post A', user_id: 1 }]);
      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);

      const posts = await Post.with('author').get();
      const post = posts[0];

      assert.equal(post.author.constructor, User);
      assert.deepEqual(post.author.toJSON(), { id: 1, name: 'Satou' });
      assert.equal(JSON.stringify(post.author), JSON.stringify({ id: 1, name: 'Satou' }));

      post.author.name = 'Satou Updated';
      await post.author.save();
      assert.equal(post.author.name, 'Satou Updated');

      await post.author.update({ name: 'Satou V2' });
      assert.equal(post.author.name, 'Satou V2');

      await post.author.load('posts');
      assert.equal(post.author.posts.length, 1);
      assert.equal(post.author.posts[0].title, 'post A');

      await post.author.delete();
      assert.equal(post.author.isDeleted?.() ?? true, true);
    });

    it('await instance.relation() returns cached belongsToMany with withPivot without hitting db', async () => {
      class Artist extends Model { static table = 'artists'; }
      class Track extends Model {
        static table = 'tracks';
        artists() { return this.belongsToMany(Artist, 'track_artists', 'track_id', 'artist_id').withPivot('role'); }
      }

      mockQueryResults.set('tracks', () => [{ id: 1, title: 'song' }]);
      mockQueryResults.set('artists', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) {
          return [{ id: 10, name: 'Satou', _pivot_track_id: 1, _pivot_artist_id: 10, _pivot_role: 'singer' }];
        }
        return [];
      });

      const tracks = await Track.with('artists').get();
      const track = tracks[0];

      db.calls.length = 0;

      const artists = await track.artists();
      assert.equal(artists.length, 1);
      assert.equal(artists[0].name, 'Satou');
      assert.equal(db.calls.length, 0);
    });

    it('await instance.relation() returns null for belongsTo with null foreignKey without hitting db', async () => {
      class Genre extends Model { static table = 'genres'; }
      class Track extends Model {
        static table = 'tracks';
        genre() { return this.belongsTo(Genre, 'genre_id'); }
      }

      const track = new Track({ id: 1, title: 'instrumental', genre_id: null });
      db.calls.length = 0;

      const genre = await track.genre();
      assert.equal(genre, null);
      assert.equal(db.calls.length, 0);
    });

    it('constrained relation on unpersisted model short circuits without hitting db', async () => {
      class Post extends Model { static table = 'posts'; }
      class User extends Model {
        static table = 'users';
        posts() { return this.hasMany(Post, 'user_id'); }
      }

      const unpersisted = new User();
      db.calls.length = 0;

      const results = await unpersisted.posts().where('active', 1);
      assert.deepEqual(results, []);
      assert.equal(db.calls.length, 0);

      const firstResult = await unpersisted.posts().where('active', 1).first();
      assert.equal(firstResult, null);
      assert.equal(db.calls.length, 0);
    });

    it('eager loading with empty foreign key batch initializes null relations and avoids n+1 queries', async () => {
      class Genre extends Model { static table = 'genres'; }
      class Track extends Model {
        static table = 'tracks';
        genre() { return this.belongsTo(Genre, 'genre_id'); }
      }

      mockQueryResults.set('tracks', () => [
        { id: 1, title: 'track 1', genre_id: null },
        { id: 2, title: 'track 2', genre_id: null }
      ]);

      const tracks = await Track.with('genre').get();
      assert.equal(tracks.length, 2);

      db.calls.length = 0;

      const [genre1, genre2] = await Promise.all([
        tracks[0].genre(),
        tracks[1].genre()
      ]);

      assert.equal(genre1, null);
      assert.equal(genre2, null);
      assert.equal(await tracks[0].genre, null);
      assert.equal(await tracks[1].genre, null);
      assert.equal(db.calls.length, 0);
    });

    it('Promise.all on relation methods resolves cached models with zero queries', async () => {
      class Artist extends Model { static table = 'artists'; }
      class Album extends Model { static table = 'albums'; }
      class Genre extends Model { static table = 'genres'; }
      class Track extends Model {
        static table = 'tracks';
        artists() { return this.belongsToMany(Artist, 'track_artists', 'track_id', 'artist_id').withPivot('role'); }
        album() { return this.belongsTo(Album, 'album_id'); }
        genre() { return this.belongsTo(Genre, 'genre_id'); }
      }

      mockQueryResults.set('tracks', () => [{ id: 1, title: 'song', album_id: 20, genre_id: 30 }]);
      mockQueryResults.set('artists', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) {
          return [{ id: 10, name: 'Satou', _pivot_track_id: 1, _pivot_artist_id: 10, _pivot_role: 'lead' }];
        }
        return [];
      });
      mockQueryResults.set('albums', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) {
          return [{ id: 20, title: 'Greatest Hits' }];
        }
        return [];
      });
      mockQueryResults.set('genres', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) {
          return [{ id: 30, name: 'Electronic' }];
        }
        return [];
      });

      const tracks = await Track.with('artists', 'album', 'genre').get();
      const track = tracks[0];

      db.calls.length = 0;

      const [artists, album, genre] = await Promise.all([
        track.artists(),
        track.album(),
        track.genre()
      ]);

      assert.equal(artists.length, 1);
      assert.equal(artists[0].name, 'Satou');
      assert.equal(album.title, 'Greatest Hits');
      assert.equal(genre.name, 'Electronic');
      assert.equal(db.calls.length, 0);
    });

    it('scoped relations pointing to same related model do not collide or overwrite each other', async () => {
      class Artist extends Model { static table = 'artists'; }
      class Track extends Model {
        static table = 'tracks';
        artists() { return this.belongsToMany(Artist, 'track_artists', 'track_id', 'artist_id'); }
        featuredArtists() { return this.belongsToMany(Artist, 'track_artists', 'track_id', 'artist_id').where('role', 'featured'); }
      }

      const track = new Track({ id: 1, title: 'song' });
      assert.equal(getModelQueryState(track.artists()).relationName, 'artists');
      assert.equal(getModelQueryState(track.featuredArtists()).relationName, 'featuredArtists');
    });

    it('custom model methods are not executed during relation discovery', () => {
      let customMethodExecuted = false;
      class Article extends Model {
        static table = 'articles';
        publish() {
          customMethodExecuted = true;
          throw new Error('publish should not be called');
        }
        comments() { return this.hasMany(Article); }
      }

      const article = new Article({ id: 1 });
      article.toJSON();
      assert.equal(customMethodExecuted, false);
      assert.ok(getModelClassState(Article).relationNamesSet.has('comments'));
      assert.ok(!getModelClassState(Article).relationNamesSet.has('publish'));
    });

    it('unloaded relation methods are not included as function properties in toJSON', () => {
      class Artist extends Model { static table = 'artists'; }
      class Track extends Model {
        static table = 'tracks';
        artists() { return this.belongsToMany(Artist); }
      }

      const track = new Track({ id: 1, title: 'song' });
      const json = track.toJSON();
      assert.deepEqual(json, { id: 1, title: 'song' });
      assert.equal(json.artists, undefined);
    });
  });

  describe('paginate', () => {
    it('uses single query with getWithCount for pages with results', async () => {
      class Item extends Model { static table = 'items'; }

      mockQueryResults.set('items', () => [
        { id: 1, name: 'a', _total_count: 25 },
        { id: 2, name: 'b', _total_count: 25 }
      ]);

      db.calls.length = 0;

      const result = await Item.paginate(10);

      assert.equal(result.total, 25);
      assert.equal(result.data.length, 2);
      assert.equal(result.per_page, 10);
      assert.equal(result.current_page, 1);
      assert.equal(result.last_page, 3);
      assert.equal(db.calls.some(c => c.method === 'getWithCount'), true);
    });

    it('falls back to count() when page has no results', async () => {
      class Item extends Model { static table = 'items'; }

      mockQueryResults.set('items', () => []);

      db.calls.length = 0;

      const result = await Item.paginate(10);

      assert.equal(result.data.length, 0);
      assert.ok(db.calls.some(c => c.method === 'count'));
    });

    it('does not mutate query builder in place when paginating', async () => {
      class Item extends Model { static table = 'items'; }

      mockQueryResults.set('items', () => [
        { id: 1, name: 'a', _total_count: 5 }
      ]);

      const qb = Item.where('active', 1);
      await qb.paginate(10);

      assert.equal(qb._limit, undefined);
      assert.equal(qb._offset, undefined);
    });
  });

  describe('query modifier chaining', () => {
    it('chains whereIn and whereNotNull', async () => {
      class Track extends Model { static table = 'tracks'; }
      mockQueryResults.set('tracks', (wheres) => {
        const hasWhereIn = wheres.some(w => w.type === 'whereIn' && w.column === 'id');
        const hasWhereNotNull = wheres.some(w => w.type === 'null' && w.column === 'published_at' && w.operator === 'IS NOT');
        if (hasWhereIn && hasWhereNotNull) {
          return [{ id: 1, title: 'track 1', published_at: '2026-08-30' }];
        }
        return [];
      });

      const tracks = await Track.whereIn('id', [1, 2, 3]).whereNotNull('published_at').get();
      assert.equal(tracks.length, 1);
      assert.equal(tracks[0].title, 'track 1');
    });

    it('initiates queries with whereNull and whereNotNull statically', async () => {
      class Track extends Model { static table = 'tracks'; }
      mockQueryResults.set('tracks', (wheres) => {
        const isNull = wheres.some(w => w.type === 'null' && w.column === 'deleted_at' && w.operator === 'IS');
        if (isNull) return [{ id: 2, title: 'track 2' }];
        return [];
      });

      const tracks = await Track.whereNull('deleted_at').get();
      assert.equal(tracks.length, 1);
      assert.equal(tracks[0].id, 2);
    });

    it('chains orWhereNull and orWhereNotNull', async () => {
      class Track extends Model { static table = 'tracks'; }
      mockQueryResults.set('tracks', (wheres, tq) => {
        const hasOrNull = tq._orWheres.some(w => w.type === 'null' && w.column === 'deleted_at' && w.operator === 'IS');
        if (hasOrNull) return [{ id: 4, title: 'track 4' }];
        return [];
      });

      const tracks = await Track.where('status', 'active').orWhereNull('deleted_at').get();
      assert.equal(tracks.length, 1);
      assert.equal(tracks[0].id, 4);
    });

    it('chains whereIn with whereBetween and whereNotBetween', async () => {
      class Track extends Model { static table = 'tracks'; }
      mockQueryResults.set('tracks', (wheres) => {
        const hasWhereIn = wheres.some(w => w.type === 'whereIn' && w.column === 'status');
        const hasBetween = wheres.some(w => w.type === 'advanced' && w.column === 'duration' && w.operator === 'BETWEEN');
        if (hasWhereIn && hasBetween) {
          return [{ id: 3, title: 'track 3' }];
        }
        return [];
      });

      const tracks = await Track.whereIn('status', ['active', 'pending']).whereBetween('duration', [60, 300]).get();
      assert.equal(tracks.length, 1);
      assert.equal(tracks[0].id, 3);
    });

    it('initiates queries with whereBetween and whereNotBetween statically', async () => {
      class Track extends Model { static table = 'tracks'; }
      mockQueryResults.set('tracks', (wheres) => {
        const hasNotBetween = wheres.some(w => w.type === 'advanced' && w.column === 'age' && w.operator === 'NOT BETWEEN');
        if (hasNotBetween) return [{ id: 4, title: 'track 4' }];
        return [];
      });

      const tracks = await Track.whereNotBetween('age', [10, 20]).get();
      assert.equal(tracks.length, 1);
      assert.equal(tracks[0].id, 4);
    });

    it('chains orWhereBetween, orWhereNotBetween, and orWhereColumn', async () => {
      class Track extends Model { static table = 'tracks'; }
      let capturedOrWheres = [];
      mockQueryResults.set('tracks', (_, tq) => {
        capturedOrWheres = tq._orWheres;
        return [{ id: 6, title: 'track 6' }];
      });

      const tracks = await Track.where('status', 'active')
        .orWhereBetween('duration', [60, 300])
        .orWhereNotBetween('age', [10, 20])
        .orWhereColumn('updated_at', '>', 'created_at')
        .get();

      assert.equal(tracks.length, 1);
      assert.equal(tracks[0].id, 6);
      assert.equal(capturedOrWheres.length, 3);
      assert.equal(capturedOrWheres[0].operator, 'BETWEEN');
      assert.equal(capturedOrWheres[1].operator, 'NOT BETWEEN');
      assert.equal(capturedOrWheres[2].type, 'column');
    });

    it('initiates queries with offset statically', async () => {
      class Track extends Model { static table = 'tracks'; }
      mockQueryResults.set('tracks', () => [{ id: 5, title: 'track 5' }]);

      const tracks = await Track.offset(5).limit(1).get();
      assert.equal(tracks.length, 1);
      assert.equal(tracks[0].id, 5);
    });

    it('supports joins chained with where, select and orderBy on active record model', async () => {
      class Track extends Model { static table = 'tracks'; }
      mockQueryResults.set('tracks', (wheres, tq) => {
        const hasJoin = tq._joins?.some(j => j.type === 'LEFT JOIN' && j.table === 'genres');
        if (hasJoin) return [{ id: 10, title: 'rock anthem', genre_id: 1 }];
        return [];
      });

      const tracks = await Track.where('album_id', 5)
        .leftJoin('genres', 'tracks.genre_id', '=', 'genres.id')
        .select('tracks.*')
        .orderBy('genres.name', 'ASC')
        .get();

      assert.equal(tracks.length, 1);
      assert.equal(tracks[0].title, 'rock anthem');
    });

    it('initiates joins statically on Model', async () => {
      class Track extends Model { static table = 'tracks'; }
      mockQueryResults.set('tracks', (wheres, tq) => {
        const hasJoin = tq._joins?.some(j => j.type === 'INNER JOIN' && j.table === 'artists');
        if (hasJoin) return [{ id: 11, title: 'guitar solo' }];
        return [];
      });

      const tracks = await Track.join('artists', 'tracks.artist_id', 'artists.id').get();
      assert.equal(tracks.length, 1);
      assert.equal(tracks[0].id, 11);
    });

    it('supports sum, avg, min, max on active record model queries', async () => {
      class TrackInteraction extends Model { static table = 'track_interactions'; }
      mockQueryResults.set('track_interactions', (wheres, tq) => {
        const hasJoin = tq._joins?.some(j => j.type === 'INNER JOIN' && j.table === 'tracks');
        if (hasJoin) return [{ val: 540 }];
        return [{ val: 120 }];
      });

      const total = await TrackInteraction
        .join('tracks', 'track_interactions.track_id', '=', 'tracks.id')
        .where('track_interactions.user_id', 1)
        .where('track_interactions.type', 'like')
        .sum('tracks.duration');

      assert.equal(total, 540);

      const staticSum = await TrackInteraction.sum('duration');
      assert.equal(staticSum, 120);
    });

    it('supports where closure callbacks on models', async () => {
      class User extends Model { static table = 'users'; }
      mockQueryResults.set('users', (wheres) => {
        return [{ id: 1, name: 'Satou' }];
      });

      const users = await User.where('active', 1).where(q => {
        q.where('role', 'admin').orWhere('role', 'superadmin');
      }).get();

      assert.equal(users.length, 1);
      assert.equal(users[0].name, 'Satou');
    });

    it('supports when and unless conditional queries on models', async () => {
      class User extends Model { static table = 'users'; }
      mockQueryResults.set('users', (wheres) => [{ id: 2, name: 'tarou' }]);

      let filter = 'admin';
      const users = await User
        .when(filter, (q, val) => q.where('role', val))
        .unless(false, q => q.where('active', 1))
        .get();

      assert.equal(users.length, 1);
      assert.equal(users[0].name, 'tarou');
    });

    it('supports whereExists and selectSub statically and chained on models', async () => {
      class User extends Model { static table = 'users'; }
      mockQueryResults.set('users', (wheres) => [{ id: 3, name: 'ichiro' }]);

      const users = await User
        .whereExists(q => q.from('orders').whereColumn('orders.user_id', 'users.id'))
        .selectSub(q => q.from('orders').selectRaw('COUNT(*)'), 'orders_count')
        .get();

      assert.equal(users.length, 1);
      assert.equal(users[0].name, 'ichiro');
    });

    it('supports increment and decrement chained on Model queries', async () => {
      class User extends Model { static table = 'users'; }
      const { captured, restore } = await setupRealBuilderDb();
      try {
        await User.where('id', 10).increment('total_listens', 5);
        const incCall = captured.find(c => c.sql.includes('UPDATE `users` SET `total_listens` = `total_listens` + ?'));
        assert.ok(incCall);
        assert.deepEqual(incCall.params, [5, 10]);

        await User.where('id', 10).decrement('credits', 2);
        const decCall = captured.find(c => c.sql.includes('UPDATE `users` SET `credits` = `credits` - ?'));
        assert.ok(decCall);
        assert.deepEqual(decCall.params, [2, 10]);
      } finally {
        restore();
      }
    });

    it('supports increment and decrement on Model instances updating in memory and database', async () => {
      class User extends Model { static table = 'users'; }
      const { captured, restore } = await setupRealBuilderDb();
      try {
        const user = hydrate(User,{ id: 15, name: 'tarou', total_listens: 10, credits: 20 });
        await user.increment('total_listens', 3);

        assert.equal(user.total_listens, 13);
        assert.equal(user.toJSON().total_listens, 13);
        const incCall = captured.find(c => c.sql.includes('UPDATE `users` SET `total_listens` = `total_listens` + ?'));
        assert.ok(incCall);
        assert.deepEqual(incCall.params, [3, 15]);

        await user.decrement('credits', 5);
        assert.equal(user.credits, 15);
        assert.equal(user.toJSON().credits, 15);
        const decCall = captured.find(c => c.sql.includes('UPDATE `users` SET `credits` = `credits` - ?'));
        assert.ok(decCall);
        assert.deepEqual(decCall.params, [5, 15]);
      } finally {
        restore();
      }
    });

    it('supports increment with zero amount without defaulting to one', async () => {
      class User extends Model { static table = 'users'; }
      const { captured, restore } = await setupRealBuilderDb();
      try {
        const user = hydrate(User,{ id: 20, name: 'zero_test', score: 10 });
        await user.increment('score', 0);
        assert.equal(user.score, 10);
        const incCall = captured.find(c => c.sql.includes('UPDATE `users` SET `score` = `score` + ?'));
        assert.ok(incCall);
        assert.deepEqual(incCall.params, [0, 20]);
      } finally {
        restore();
      }
    });

    it('restores in memory attributes if increment query fails', async () => {
      class User extends Model { static table = 'users'; }
      const { capturingDb, restore } = await setupRealBuilderDb();
      try {
        const user = hydrate(User,{ id: 25, name: 'rollback_test', score: 10 });
        capturingDb.query = async () => { throw new Error('database connection lost'); };
        await assert.rejects(() => user.increment('score', 5), /database connection lost/);
        assert.equal(user.score, 10);
      } finally {
        restore();
      }
    });
  });

  describe('belongsToMany eager loading and pivot helpers', () => {
    it('with() loads belongsToMany relations and populates model.pivot', async () => {
      class Role extends Model { static table = 'roles'; }
      class User extends Model {
        static table = 'users';
        roles() { return this.belongsToMany(Role); }
      }

      mockQueryResults.set('users', () => [
        { id: 1, name: 'Satou' },
        { id: 2, name: 'Tarou' }
      ]);
      mockQueryResults.set('roles', (wheres) => {
        const whereIn = wheres.find(w => w.type === 'whereIn');
        if (whereIn) {
          return [
            { id: 10, name: 'admin', _pivot_user_id: 1, _pivot_role_id: 10 },
            { id: 11, name: 'editor', _pivot_user_id: 1, _pivot_role_id: 11 },
            { id: 12, name: 'viewer', _pivot_user_id: 2, _pivot_role_id: 12 }
          ];
        }
        return [];
      });

      const users = await User.with('roles').get();
      assert.equal(users.length, 2);

      const satou = users[0];
      assert.equal(satou.roles.length, 2);
      assert.ok(Array.isArray(satou.toJSON().roles));
      assert.equal(satou.roles[0].name, 'admin');
      assert.deepEqual(satou.roles[0].pivot, { user_id: 1, role_id: 10 });
      assert.equal(modelStateAccessor(satou.roles[0]).attributes._pivot_user_id, undefined);

      const rolesArray = satou.roles.map(r => r.name);
      assert.deepEqual(rolesArray, ['admin', 'editor']);

      const iterated = [];
      for (const r of satou.roles) {
        iterated.push(r.name);
      }
      assert.deepEqual(iterated, ['admin', 'editor']);

      const json = satou.toJSON();
      assert.ok(Array.isArray(json.roles));
      assert.equal(json.roles[0].name, 'admin');
      assert.deepEqual(json.roles[0].pivot, { user_id: 1, role_id: 10 });
    });

    it('loads withPivot extra columns onto model.pivot', async () => {
      class Role extends Model { static table = 'roles'; }
      class User extends Model {
        static table = 'users';
        roles() { return this.belongsToMany(Role).withPivot('level', 'expires_at'); }
      }

      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
      mockQueryResults.set('roles', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) {
          return [
            { id: 10, name: 'admin', _pivot_user_id: 1, _pivot_role_id: 10, _pivot_level: 99, _pivot_expires_at: '2026-12-31' }
          ];
        }
        return [];
      });

      const users = await User.with('roles').get();
      const role = users[0].roles[0];
      assert.equal(role.name, 'admin');
      assert.deepEqual(role.pivot, { user_id: 1, role_id: 10, level: 99, expires_at: '2026-12-31' });
      assert.equal(role.toJSON().pivot.level, 99);
    });

    it('sorts belongsToMany relation models by pivot column when column name conflicts with model attribute', async () => {
      class Role extends Model { static table = 'roles'; }
      class User extends Model {
        static table = 'users';
        roles() {
          return this.belongsToMany(Role).withPivot('created_at').orderBy('role_user.created_at', 'ASC');
        }
      }

      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
      mockQueryResults.set('roles', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) {
          return [
            { id: 1, name: 'admin', created_at: 10, _pivot_user_id: 1, _pivot_role_id: 1, _pivot_created_at: 200 },
            { id: 2, name: 'editor', created_at: 50, _pivot_user_id: 1, _pivot_role_id: 2, _pivot_created_at: 100 }
          ];
        }
        return [];
      });

      const users = await User.with('roles').get();
      assert.equal(users[0].roles.length, 2);
      assert.equal(users[0].roles[0].name, 'editor');
      assert.equal(users[0].roles[1].name, 'admin');
    });

    it('supports nested eager loading with belongsToMany', async () => {
      class Permission extends Model { static table = 'permissions'; }
      class Role extends Model {
        static table = 'roles';
        permissions() { return this.hasMany(Permission, 'role_id'); }
      }
      class User extends Model {
        static table = 'users';
        roles() { return this.belongsToMany(Role); }
      }

      mockQueryResults.set('users', () => [{ id: 1, name: 'Satou' }]);
      mockQueryResults.set('roles', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) {
          return [{ id: 10, name: 'admin', _pivot_user_id: 1, _pivot_role_id: 10 }];
        }
        return [];
      });
      mockQueryResults.set('permissions', (wheres) => {
        if (wheres.find(w => w.type === 'whereIn')) {
          return [{ id: 100, role_id: 10, slug: 'manage_users' }];
        }
        return [];
      });

      const users = await User.with('roles.permissions').get();
      assert.equal(users[0].roles[0].permissions.length, 1);
      assert.equal(users[0].roles[0].permissions[0].slug, 'manage_users');
    });

    it('attach inserts records into pivot table with attributes', async () => {
      class Role extends Model { static table = 'roles'; }
      class User extends Model {
        static table = 'users';
        roles() { return this.belongsToMany(Role); }
      }

      db.calls.length = 0;
      const user = hydrate(User,{ id: 5 });

      await user.roles().attach(10, { level: 'admin' });
      const insertCall1 = db.calls.find(c => c.method === 'insert' && c.table === 'role_user' && c.data.role_id === 10);
      assert.ok(insertCall1);
      assert.equal(insertCall1.data.user_id, 5);
      assert.equal(insertCall1.data.level, 'admin');

      db.calls.length = 0;
      await user.roles().attach([11, 12]);
      const insertCalls = db.calls.filter(c => c.method === 'insert' && c.table === 'role_user');
      assert.equal(insertCalls.length, 1);
      assert.equal(insertCalls[0].data.length, 2);
      assert.equal(insertCalls[0].data[0].role_id, 11);
      assert.equal(insertCalls[0].data[1].role_id, 12);

      db.calls.length = 0;
      await user.roles().attach({ 15: { level: 'guest' }, 16: { level: 'member' } });
      const insertMapCalls = db.calls.filter(c => c.method === 'insert' && c.table === 'role_user');
      assert.equal(insertMapCalls.length, 1);
      assert.equal(insertMapCalls[0].data.length, 2);
      assert.equal(insertMapCalls[0].data[0].level, 'guest');
      assert.equal(insertMapCalls[0].data[1].level, 'member');
    });

    it('detach deletes records from pivot table', async () => {
      class Role extends Model { static table = 'roles'; }
      class User extends Model {
        static table = 'users';
        roles() { return this.belongsToMany(Role); }
      }

      db.calls.length = 0;
      const user = hydrate(User,{ id: 5 });

      await user.roles().detach(10);
      const deleteCall1 = db.calls.find(c => c.method === 'delete' && c.table === 'role_user');
      assert.ok(deleteCall1);

      db.calls.length = 0;
      await user.roles().detach([11, 12]);
      const deleteCall2 = db.calls.find(c => c.method === 'delete' && c.table === 'role_user');
      assert.ok(deleteCall2);

      db.calls.length = 0;
      await user.roles().detach();
      const deleteCallAll = db.calls.find(c => c.method === 'delete' && c.table === 'role_user');
      assert.ok(deleteCallAll);
    });

    it('sync synchronizes pivot associations and returns diff summary', async () => {
      class Role extends Model { static table = 'roles'; }
      class User extends Model {
        static table = 'users';
        roles() { return this.belongsToMany(Role); }
      }

      mockQueryResults.set('role_user', () => [
        { user_id: 5, role_id: '1' },
        { user_id: 5, role_id: '2' }
      ]);

      db.calls.length = 0;
      const user = hydrate(User,{ id: 5 });

      const diff = await user.roles().sync({
        1: { level: 'updated_admin' },
        3: { level: 'new_viewer' }
      });

      assert.deepEqual(diff.attached, ['3']);
      assert.deepEqual(diff.detached, ['2']);
      assert.deepEqual(diff.updated, ['1']);

      const txCall = db.calls.find(c => c.method === 'transaction');
      assert.ok(txCall);

      const deleteCall = db.calls.find(c => c.method === 'delete' && c.table === 'role_user');
      assert.ok(deleteCall);

      const insertCall = db.calls.find(c => c.method === 'insert' && c.table === 'role_user');
      assert.ok(insertCall);
      const insertedRow = Array.isArray(insertCall.data) ? insertCall.data[0] : insertCall.data;
      assert.equal(insertedRow.role_id, '3');
      assert.equal(insertedRow.level, 'new_viewer');

      const updateCall = db.calls.find(c => c.method === 'update' && c.table === 'role_user');
      assert.ok(updateCall);
    });

    it('attach and sync accept model instances without leaking internal attributes', async () => {
      class Role extends Model { static table = 'roles'; }
      class User extends Model {
        static table = 'users';
        roles() { return this.belongsToMany(Role); }
      }

      const user = hydrate(User,{ id: 5 });
      const role1 = hydrate(Role,{ id: 20, name: 'manager' });
      const role2 = hydrate(Role,{ id: 21, name: 'support' });

      db.calls.length = 0;
      await user.roles().attach(role1, { level: 'admin' });
      const singleCall = db.calls.find(c => c.method === 'insert' && c.table === 'role_user' && c.data.role_id === 20);
      assert.ok(singleCall);
      assert.equal(singleCall.data.user_id, 5);
      assert.equal(singleCall.data.role_id, 20);
      assert.equal(singleCall.data.level, 'admin');
      assert.strictEqual(singleCall.data._attributes, undefined);
      assert.strictEqual(singleCall.data._persisted, undefined);

      db.calls.length = 0;
      await user.roles().attach([role1, role2]);
      const multiCalls = db.calls.filter(c => c.method === 'insert' && c.table === 'role_user');
      assert.equal(multiCalls.length, 1);
      assert.equal(multiCalls[0].data.length, 2);
      assert.equal(multiCalls[0].data[0].role_id, 20);
      assert.equal(multiCalls[0].data[1].role_id, 21);
      assert.strictEqual(multiCalls[0].data[0]._attributes, undefined);

      mockQueryResults.set('role_user', () => [
        { user_id: 5, role_id: '20' }
      ]);
      db.calls.length = 0;
      const syncDiffSingle = await user.roles().sync(role2);
      assert.deepEqual(syncDiffSingle.attached, ['21']);
      assert.deepEqual(syncDiffSingle.detached, ['20']);

      const syncDiffId = await user.roles().sync(20);
      assert.deepEqual(syncDiffId.attached, []);
      assert.deepEqual(syncDiffId.detached, []);
    });

    it('_hydrate preserves class field initializers', () => {
      class ProductWithDefaults extends Model {
        static table = 'products';
        in_stock = true;
        category = 'general';
      }

      const p = hydrate(ProductWithDefaults,{ id: 1, title: 'Item' });
      assert.equal(p.id, 1);
      assert.equal(p.title, 'Item');
      assert.equal(p.in_stock, true);
      assert.equal(p.category, 'general');
      assert.equal(modelStateAccessor(p).persisted, true);
    });

    it('save throws diagnostic error when updating record loaded without primary key', async () => {
      class Post extends Model { static table = 'posts'; }
      const partial = hydrate(Post,{ title: 'partial' });
      await assert.rejects(async () => {
        await partial.save();
      }, err => {
        return err.isDiagnostic === true && err.message.includes('Post: no value for primary key "id"');
      });
    });

    it('terminal aggregate methods join pivot and scope by foreign key', async () => {
      class Role extends Model { static table = 'roles'; }
      class User extends Model {
        static table = 'users';
        roles() { return this.belongsToMany(Role); }
      }

      mockQueryResults.set('roles', (wheres, tq) => {
        const hasPivotJoin = tq._joins?.some(j => j.table === '`role_user`' || j.table === 'role_user');
        const hasUserWhere = wheres.some(w => w.column === 'role_user.user_id' && w.value === 5);
        if (hasPivotJoin && hasUserWhere) {
          return [
            { id: 1, name: 'admin', val: 2 },
            { id: 2, name: 'editor', val: 2 }
          ];
        }
        return [
          { id: 1, name: 'admin', val: 100 },
          { id: 2, name: 'editor', val: 100 },
          { id: 3, name: 'viewer', val: 100 }
        ];
      });

      const user = hydrate(User,{ id: 5 });
      const count = await user.roles().count();
      assert.equal(count, 2);

      const names = await user.roles().pluck('name');
      assert.deepEqual(names, ['admin', 'editor']);
    });
  });

  describe('prototype accessors', () => {
    it('defines attribute accessors on subclass prototype and not on instance', () => {
      class Member extends Model { }
      const member = new Member({ id: 1, name: 'Satou', email: 'satou@dstrn.xyz' });

      assert.equal(Object.prototype.hasOwnProperty.call(member, 'name'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(member, 'email'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(Member.prototype, 'name'), true);
      assert.equal(Object.prototype.hasOwnProperty.call(Member.prototype, 'email'), true);

      const desc = Object.getOwnPropertyDescriptor(Member.prototype, 'name');
      assert.ok(desc.get);
      assert.ok(desc.set);
      assert.equal(member.name, 'Satou');
      assert.equal(member.email, 'satou@dstrn.xyz');
    });

    it('setter updates _attributes and maintains prototype descriptor', () => {
      class Member extends Model { }
      const member = new Member({ id: 1, name: 'Satou' });

      member.name = 'Tanaka';
      assert.equal(member.name, 'Tanaka');
      assert.equal(modelStateAccessor(member).attributes.name, 'Tanaka');
      assert.equal(Object.prototype.hasOwnProperty.call(member, 'name'), false);
    });

    it('handles computed getters using attribute arithmetic and string operations without crash', () => {
      class Product extends Model {
        get priceFormatted() {
          return '$' + this.price.toFixed(2);
        }
        get initials() {
          return this.name ? this.name.slice(0, 2).toUpperCase() : '';
        }
      }

      const product = new Product({ id: 1, price: 19.99, name: 'keyboard', priceFormatted: 'ignored' });
      assert.equal(product.price, 19.99);
      assert.equal(product.name, 'keyboard');
      assert.equal(product.priceFormatted, '$19.99');
      assert.equal(product.initials, 'KE');
    });

    it('preserves inherited getters in multi level class hierarchies', () => {
      class Person extends Model {
        get displayName() {
          return (this.firstName || '') + ' ' + (this.lastName || '');
        }
      }
      class Employee extends Person { }

      const emp1 = new Employee({ id: 1, firstName: 'Tarou', lastName: 'Yamada', displayName: 'ignored' });
      const emp2 = new Employee({ id: 2, firstName: 'Hanako', lastName: 'Tanaka' });

      assert.equal(emp1.displayName, 'Tarou Yamada');
      assert.equal(emp2.displayName, 'Hanako Tanaka');
      assert.equal(Object.prototype.hasOwnProperty.call(Employee.prototype, 'displayName'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(Person.prototype, 'displayName'), true);
    });

    it('ensures prototype accessors do not leak columns across instances in for in loops', () => {
      class Article extends Model { }
      new Article({ id: 1, title: 'hello', secretBody: 'secret', authorId: 42 });
      const article2 = new Article({ id: 2, title: 'world' });

      const keys = [];
      for (const k in article2) {
        keys.push(k);
      }
      assert.deepEqual(keys, []);
    });

    it('persists dynamic unseen properties assigned directly on instance during save', async () => {
      class Account extends Model { static table = 'accounts'; }
      const account = new Account({ id: 1, name: 'Main' });
      account.unseen_balance = 500;

      await account.save();

      assert.equal(account.unseen_balance, 500);
      assert.equal(modelStateAccessor(account).attributes.unseen_balance, 500);
      assert.equal(Object.prototype.hasOwnProperty.call(account, 'unseen_balance'), false);
    });

    it('eliminates per instance Object.defineProperty calls during bulk hydration', async () => {
      class Item extends Model { static table = 'items'; }
      const rows = [];
      for (let i = 0; i < 100; i++) {
        const row = { id: i + 1 };
        for (let c = 1; c <= 14; c++) {
          row[`col_${c}`] = `val_${i}_${c}`;
        }
        rows.push(row);
      }

      mockQueryResults.set('items', rows);

      const originalDefineProperty = Object.defineProperty;
      let definePropertyCount = 0;
      Object.defineProperty = function (target, prop, descriptor) {
        definePropertyCount++;
        return originalDefineProperty.call(this, target, prop, descriptor);
      };

      try {
        const items = await Item.all();
        assert.equal(items.length, 100);
        assert.equal(items[0].col_1, 'val_0_1');
        assert.equal(items[99].col_14, 'val_99_14');
        // 15 attribute accessors defined once on the prototype plus 1 class state record plus 1 query state install, zero per instance
        assert.ok(definePropertyCount <= 17);
      } finally {
        Object.defineProperty = originalDefineProperty;
      }
    });

    it('dynamically registers unseen columns on prototype', () => {
      class DynamicModel extends Model { }
      const first = new DynamicModel({ id: 1, title: 'hello' });
      const second = new DynamicModel({ id: 2, summary: 'world' });

      assert.equal(first.title, 'hello');
      assert.equal(second.summary, 'world');
      assert.equal(first.summary, undefined);
      assert.equal(Object.prototype.hasOwnProperty.call(DynamicModel.prototype, 'title'), true);
      assert.equal(Object.prototype.hasOwnProperty.call(DynamicModel.prototype, 'summary'), true);
    });

    it('preserves subclass methods and custom getters from column collision', () => {
      class CustomUser extends Model {
        fullName() { return 'custom method'; }
        get role() { return 'custom role'; }
      }

      const user = new CustomUser({ id: 1, fullName: 'ignored', role: 'admin' });
      assert.equal(typeof user.fullName, 'function');
      assert.equal(user.fullName(), 'custom method');
      assert.equal(user.role, 'custom role');
      assert.equal(modelStateAccessor(user).attributes.fullName, 'ignored');
      assert.equal(modelStateAccessor(user).attributes.role, 'admin');
    });

    it('eager loaded relations resolve correctly across multiple queries and keep relation methods callable', async () => {
      class Article extends Model { static table = 'articles'; }
      class Author extends Model {
        static table = 'authors';
        articles() { return this.hasMany(Article, 'author_id'); }
      }

      mockQueryResults.set('authors', [{ id: 1, name: 'Soseki' }]);
      mockQueryResults.set('articles', [{ id: 10, author_id: 1, title: 'Kokoro' }]);

      const firstBatch = await Author.with('articles').get();
      assert.equal(firstBatch.length, 1);
      assert.equal(firstBatch[0].articles.length, 1);
      assert.equal(firstBatch[0].articles[0].title, 'Kokoro');

      const secondBatch = await Author.with('articles').get();
      assert.equal(secondBatch.length, 1);
      assert.equal(secondBatch[0].articles.length, 1);
      assert.equal(secondBatch[0].articles[0].title, 'Kokoro');

      const unconstrainedAuthor = new Author({ id: 2, name: 'Akutagawa' });
      assert.equal(typeof unconstrainedAuthor.articles, 'function');
      const qb = unconstrainedAuthor.articles();
      assert.ok(qb instanceof Model.ModelQueryBuilder);
    });

    it('guards relation query terminal methods on unpersisted models', async () => {
      class Article extends Model { static table = 'articles'; }
      class Author extends Model {
        static table = 'authors';
        articles() { return this.hasMany(Article, 'author_id'); }
      }
      const unpersisted = new Author();
      await assert.rejects(async () => {
        await unpersisted.articles().delete();
      }, /cannot delete relation "articles" on unpersisted Author/);
      await assert.rejects(async () => {
        await unpersisted.articles().update({ title: 'test' });
      }, /cannot update relation "articles" on unpersisted Author/);
      await assert.rejects(async () => {
        await unpersisted.articles().increment('views');
      }, /cannot increment relation "articles" on unpersisted Author/);
      await assert.rejects(async () => {
        await unpersisted.articles().decrement('views');
      }, /cannot decrement relation "articles" on unpersisted Author/);

      assert.equal(await unpersisted.articles().count(), 0);
      assert.equal(await unpersisted.articles().sum('views'), 0);
      assert.equal(await unpersisted.articles().avg('views'), null);
      assert.equal(await unpersisted.articles().exists(), false);
      assert.equal(await unpersisted.articles().doesntExist(), true);
      assert.deepEqual(await unpersisted.articles().pluck('title'), []);
      const paginated = await unpersisted.articles().paginate(10);
      assert.equal(paginated.total, 0);
      assert.deepEqual(paginated.items, []);
    });

    it('guards relation query terminal methods with composite keys', async () => {
      class Child extends Model { static table = 'children'; }
      class Parent extends Model {
        static table = 'parents';
        static primaryKey = ['org_id', 'user_id'];
        children() { return this.hasMany(Child, ['org_id', 'user_id'], ['org_id', 'user_id']); }
      }
      const partialParent = new Parent({ org_id: 10 });
      await assert.rejects(async () => {
        await partialParent.children().delete();
      }, /cannot delete relation "children" on unpersisted Parent/);
      assert.equal(await partialParent.children().count(), 0);
      assert.equal(await partialParent.children().exists(), false);
      const compositePaginated = await partialParent.children().paginate(10);
      assert.equal(compositePaginated.total, 0);
      assert.deepEqual(compositePaginated.items, []);
    });

    it('cleans up own properties when incrementing or decrementing dynamic columns', async () => {
      class Counter extends Model { static table = 'counters'; }
      const counter = hydrate(Counter,{ id: 1 });
      counter.views = 10;

      await counter.increment('views', 5, { status: 'active' });
      assert.equal(counter.views, 15);
      assert.equal(modelStateAccessor(counter).attributes.views, 15);
      assert.equal(counter.status, 'active');
      assert.equal(Object.prototype.hasOwnProperty.call(counter, 'views'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(counter, 'status'), false);

      counter.views = 20;
      await counter.decrement('views', 3);
      assert.equal(counter.views, 17);
      assert.equal(modelStateAccessor(counter).attributes.views, 17);
      assert.equal(Object.prototype.hasOwnProperty.call(counter, 'views'), false);
    });
  });

  describe('mass assignment protection', () => {
    it('filters attributes when fillable is defined', async () => {
      class User extends Model {
        static table = 'users';
        static fillable = ['name'];
      }

      mockQueryResults.set('users', [{ id: 1, name: 'tarou' }]);
      const user = await User.create({ name: 'tarou', role: 'admin' });
      assert.equal(user.name, 'tarou');
      assert.equal(user.role, undefined);
    });

    it('blocks attributes defined in guarded', async () => {
      class User extends Model {
        static table = 'users';
        static guarded = ['role'];
      }

      mockQueryResults.set('users', [{ id: 1, name: 'chiyo' }]);
      const user = await User.create({ name: 'chiyo', role: 'admin' });
      assert.equal(user.name, 'chiyo');
      assert.equal(user.role, undefined);
    });

    it('blocks all mass assignment when guarded includes wildcard', async () => {
      class User extends Model {
        static table = 'users';
        static guarded = ['*'];
      }

      mockQueryResults.set('users', [{ id: 1 }]);
      const user = await User.create({ name: 'daiki', role: 'admin' });
      assert.equal(user.name, undefined);
      assert.equal(user.role, undefined);
    });

    it('blocks all attributes by default when neither fillable nor guarded is declared', async () => {
      class LegacyUser extends Model {
        static table = 'users';
      }

      mockQueryResults.set('users', [{ id: 1, name: 'emi', role: 'guest' }]);
      const user = await LegacyUser.create({ name: 'emi', role: 'guest' });
      assert.equal(user.name, undefined);
      assert.equal(user.role, undefined);
    });

    it('blocks primary key by default when neither fillable nor guarded is declared', async () => {
      class LegacyUserWithId extends Model {
        static table = 'users';
      }
      assert.equal(LegacyUserWithId.isFillable('id'), false);
      assert.deepEqual(LegacyUserWithId.filterAttributes({ id: 99, name: 'emi', role: 'guest' }), {});

      mockQueryResults.set('users', [{ id: 99, name: 'emi', role: 'guest' }]);
      const user = await LegacyUserWithId.create({ id: 99, name: 'emi', role: 'guest' });
      assert.equal(user.name, undefined);
      assert.equal(user.role, undefined);
    });

    it('allows attributes including primary key when guarded is explicitly empty', async () => {
      class UnguardedLegacyUser extends Model {
        static table = 'users';
        static guarded = [];
      }
      assert.equal(UnguardedLegacyUser.isFillable('id'), true);
      assert.deepEqual(UnguardedLegacyUser.filterAttributes({ id: 99, name: 'emi', role: 'guest' }), { id: 99, name: 'emi', role: 'guest' });

      mockQueryResults.set('users', [{ id: 99, name: 'emi', role: 'guest' }]);
      const user = await UnguardedLegacyUser.create({ id: 99, name: 'emi', role: 'guest' });
      assert.equal(user.name, 'emi');
      assert.equal(user.role, 'guest');
      assert.equal(user.id, 99);
    });

    it('blocks composite primary keys by default and allows them when guarded is explicitly empty', () => {
      class PivotItemModel extends Model {
        static table = 'pivot_items';
        static primaryKey = ['post_id', 'tag_id'];
      }
      assert.equal(PivotItemModel.isFillable('post_id'), false);
      assert.equal(PivotItemModel.isFillable('tag_id'), false);
      assert.deepEqual(PivotItemModel.filterAttributes({ post_id: 1, tag_id: 2, order: 3 }), {});

      class UnguardedPivotItemModel extends Model {
        static table = 'pivot_items';
        static primaryKey = ['post_id', 'tag_id'];
        static guarded = [];
      }
      assert.equal(UnguardedPivotItemModel.isFillable('post_id'), true);
      assert.equal(UnguardedPivotItemModel.isFillable('tag_id'), true);
      assert.deepEqual(UnguardedPivotItemModel.filterAttributes({ post_id: 1, tag_id: 2, order: 3 }), { post_id: 1, tag_id: 2, order: 3 });
    });

    it('throws a clear diagnostic when fillable is defined as a method', async () => {
      class MethodFillableUser extends Model {
        static table = 'users';
        static fillable() { return ['name']; }
      }

      assert.throws(
        () => MethodFillableUser.isFillable('name'),
        (err) => err.isDiagnostic && /defines fillable as a method/.test(err.message)
      );
      assert.throws(
        () => MethodFillableUser.filterAttributes({}),
        (err) => err.isDiagnostic && /defines fillable as a method/.test(err.message)
      );
      await assert.rejects(
        () => MethodFillableUser.create({ name: 'emi' }),
        (err) => err.isDiagnostic && /defines fillable as a method/.test(err.message)
      );
    });

    it('forceFill assigns attributes bypassing the default guard', async () => {
      class ForcedUser extends Model {
        static table = 'users';
      }

      mockQueryResults.set('users', [{ id: 7, name: 'emi', role: 'guest' }]);
      const user = await ForcedUser.forceCreate({ name: 'emi', role: 'guest' });
      assert.equal(user.name, 'emi');
      assert.equal(user.role, 'guest');
    });

    it('forceCreate mirrors create missing insertId validation', async () => {
      class ForcedNoIdUser extends Model {
        static table = 'users';
      }

      mockInsertResults.set('users', { insertId: 0, affectedRows: 1 });
      await assert.rejects(
        () => ForcedNoIdUser.forceCreate({ name: 'emi' }),
        (err) => err.isDiagnostic && /returned no insertId/.test(err.message)
      );
    });

    it('keeps persisted state and attributes when a created listener throws after insert', async () => {
      let shouldThrow = true;
      class FragileUser extends Model {
        static table = 'users';
        created() {
          if (shouldThrow) {
            shouldThrow = false;
            throw new Error('created boom');
          }
        }
      }

      const user = new FragileUser({ name: 'kept' });
      await assert.rejects(() => user.save(), /created boom/);
      assert.equal(user.id, 1);
      assert.equal(user.name, 'kept');

      const ok = await user.save();
      assert.equal(ok, true);
      assert.equal(user.id, 1);
    });

    it('rejects non finite increment amounts on the model', async () => {
      class CounterUser extends Model {
        static table = 'users';
        static guarded = [];
      }

      const user = hydrate(CounterUser, { id: 3, score: 10 });
      await assert.rejects(
        () => user.increment('score', NaN),
        (err) => err.isDiagnostic && /finite number/.test(err.message)
      );
      await assert.rejects(
        () => user.increment('score', 'abc'),
        (err) => err.isDiagnostic && /finite number/.test(err.message)
      );
      assert.equal(user.score, 10);
    });

    it('throws on partial numeric strings through the strict write cast', async () => {
      class StrictCastUser extends Model {
        static table = 'users';
        static guarded = [];
        static casts = { score: 'int' };
      }

      const user = hydrate(StrictCastUser, { id: 4, score: 1 });
      modelStateAccessor(user).attributes.score = '12abc';
      await assert.rejects(
        () => user.save(),
        (err) => err.isDiagnostic && /cannot cast/.test(err.message)
      );

      await assert.rejects(
        () => StrictCastUser.where('id', 4).update({ score: '9x' }),
        (err) => err.isDiagnostic && /cannot cast/.test(err.message)
      );
    });

    it('allows attributes when guarded is empty array', () => {
      class UnguardedModel extends Model {
        static table = 'users';
        static guarded = [];
      }
      assert.equal(UnguardedModel.isFillable('id'), true);
      assert.equal(UnguardedModel.isFillable('name'), true);
      assert.deepEqual(UnguardedModel.filterAttributes({ id: 5, name: 'alex' }), { id: 5, name: 'alex' });
    });

    it('blocks primary key when in guarded', () => {
      class GuardedUser extends Model {
        static table = 'users';
        static guarded = ['id'];
      }
      assert.equal(GuardedUser.isFillable('id'), false);
      assert.equal(GuardedUser.isFillable('name'), true);
      assert.deepEqual(GuardedUser.filterAttributes({ id: 10, name: 'alex' }), { name: 'alex' });
    });

    it('allows only fillable attributes when fillable is defined', () => {
      class FillableUser extends Model {
        static table = 'users';
        static fillable = ['name'];
      }
      assert.equal(FillableUser.isFillable('id'), false);
      assert.equal(FillableUser.isFillable('name'), true);
      assert.deepEqual(FillableUser.filterAttributes({ id: 10, name: 'alex' }), { name: 'alex' });
    });
  });

  describe('lifecycle hooks', () => {
    it('dispatches static and instance hooks on create', async () => {
      const events = [];
      class HookUser extends Model {
        static table = 'users';
        creating() { events.push('instance:creating'); }
        created() { events.push('instance:created'); }
        saving() { events.push('instance:saving'); }
        saved() { events.push('instance:saved'); }
      }

      HookUser.creating(() => { events.push('static:creating'); });
      HookUser.created(() => { events.push('static:created'); });
      HookUser.saving(() => { events.push('static:saving'); });
      HookUser.saved(() => { events.push('static:saved'); });

      mockQueryResults.set('users', [{ id: 1, name: 'fumiya' }]);
      await HookUser.create({ name: 'fumiya' });
      assert.ok(events.includes('static:saving'));
      assert.ok(events.includes('instance:saving'));
      assert.ok(events.includes('static:creating'));
      assert.ok(events.includes('instance:creating'));
      assert.ok(events.includes('static:created'));
      assert.ok(events.includes('instance:created'));
      assert.ok(events.includes('static:saved'));
      assert.ok(events.includes('instance:saved'));
    });

    it('cancels create when creating hook returns false', async () => {
      class BlockedUser extends Model {
        static table = 'users';
      }
      BlockedUser.creating(() => false);

      const result = await BlockedUser.create({ name: 'goro' });
      assert.equal(result, null);
    });

    it('restores attributes snapshot when saving hook returns false', async () => {
      class AbortedUser extends Model {
        static table = 'users';
      }
      AbortedUser.saving(() => false);

      const user = hydrate(AbortedUser,{ id: 5, name: 'original' });
      const saved = await user.save({ name: 'modified' });
      assert.equal(saved, false);
      assert.equal(modelStateAccessor(user).attributes.name, 'original');
    });

    it('cancels delete when deleting hook returns false', async () => {
      class SafeUser extends Model {
        static table = 'users';
      }
      SafeUser.deleting(() => false);

      const user = new SafeUser({ id: 10, name: 'haruto' });
      const deleted = await user.delete();
      assert.equal(deleted, false);
    });

    it('inherits lifecycle hooks from base model classes in parent first order', async () => {
      const order = [];
      class BaseModel extends Model {
        static table = 'users';
      }
      class DerivedUser extends BaseModel {
        static table = 'users';
      }

      BaseModel.saving(() => { order.push('base:saving'); });
      DerivedUser.saving(() => { order.push('derived:saving'); });

      mockQueryResults.set('users', [{ id: 1, name: 'kenta' }]);
      await DerivedUser.create({ name: 'kenta' });

      assert.deepEqual(order, ['base:saving', 'derived:saving']);
    });
  });

  describe('composite primary keys and math mutations', () => {
    it('executes increment and decrement using shared primary key where clause', async () => {
      class Counter extends Model {
        static table = 'counters';
        static primaryKey = ['workspace_id', 'counter_id'];
      }
      const { captured, restore } = await setupRealBuilderDb();
      try {
        const instance = hydrate(Counter,{ workspace_id: 1, counter_id: 2, value: 5 });

        await instance.increment('value', 3);
        assert.equal(instance.value, 8);

        await instance.decrement('value', 2);
        assert.equal(instance.value, 6);

        const incCall = captured.find(c => c.sql.includes('UPDATE `counters` SET `value` = `value` + ?'));
        assert.ok(incCall);
        assert.deepEqual(incCall.params, [3, 1, 2]);
        const decCall = captured.find(c => c.sql.includes('UPDATE `counters` SET `value` = `value` - ?'));
        assert.ok(decCall);
        assert.deepEqual(decCall.params, [2, 1, 2]);
      } finally {
        restore();
      }
    });

    it('throws diagnostic error on increment when composite primary key component is missing', async () => {
      class BrokenCounter extends Model {
        static table = 'counters';
        static primaryKey = ['workspace_id', 'counter_id'];
      }
      const instance = hydrate(BrokenCounter,{ workspace_id: 1, value: 5 });
      await assert.rejects(async () => {
        await instance.increment('value', 1);
      }, err => {
        return err.isDiagnostic === true && err.message.includes('composite primary key part "counter_id" is missing');
      });
    });

    it('deletes model with composite primary key matching both columns', async () => {
      class CompositeItem extends Model {
        static table = 'composite_items';
        static primaryKey = ['org_id', 'item_id'];
      }
      const item = hydrate(CompositeItem,{ org_id: 7, item_id: 42 });

      const deleted = await item.delete();
      assert.equal(deleted, true);
      assert.equal(modelStateAccessor(item).persisted, false);
    });

    it('updates and saves persisted model with composite primary key matching all key parts', async () => {
      class CompositeItem extends Model {
        static table = 'composite_items';
        static primaryKey = ['org_id', 'item_id'];
      }
      const item = hydrate(CompositeItem,{ org_id: 7, item_id: 42, title: 'old title' });
      item.title = 'new title';

      const updates = [];
      CompositeItem.db = () => ({
        table: (t) => ({
          update: async (data, where) => {
            updates.push({ table: t, data, where });
            return { affectedRows: 1 };
          }
        })
      });

      const saved = await item.save();
      assert.equal(saved, true);
      assert.equal(updates.length, 1);
      assert.deepEqual(updates[0].where, { org_id: 7, item_id: 42 });
      assert.equal(updates[0].data.title, 'new title');
      assert.equal(updates[0].data.org_id, undefined);
      assert.equal(updates[0].data.item_id, undefined);
    });

    it('creates and inserts a new model with composite primary key', async () => {
      class CompositeItem extends Model {
        static table = 'composite_items';
        static primaryKey = ['org_id', 'item_id'];
        static guarded = [];
      }
      const inserts = [];
      CompositeItem.db = () => ({
        table: (t) => ({
          insert: async (data) => {
            inserts.push({ table: t, data });
            return { insertId: null };
          }
        })
      });

      const item = await CompositeItem.create({ org_id: 8, item_id: 99, title: 'brand new' });
      assert.ok(item);
      assert.equal(modelStateAccessor(item).persisted, true);
      assert.equal(inserts.length, 1);
      assert.deepEqual(inserts[0].data, { org_id: 8, item_id: 99, title: 'brand new' });
    });

    it('creates and inserts a new model with composite primary key and timestamps', async () => {
      class TimestampedCompositeItem extends Model {
        static table = 'ts_composite_items';
        static primaryKey = ['org_id', 'item_id'];
        static timestamps = true;
        static guarded = [];
      }
      const inserts = [];
      TimestampedCompositeItem.db = () => ({
        table: (t) => ({
          insert: async (data) => {
            inserts.push({ table: t, data });
            return { insertId: null };
          }
        })
      });

      const item = await TimestampedCompositeItem.create({ org_id: 8, item_id: 99, title: 'brand new' });
      assert.ok(item);
      assert.equal(modelStateAccessor(item).persisted, true);
      assert.equal(inserts.length, 1);
      assert.equal(inserts[0].data.org_id, 8);
      assert.equal(inserts[0].data.item_id, 99);
      assert.equal(inserts[0].data.title, 'brand new');
      assert.ok(inserts[0].data.created_at);
      assert.ok(inserts[0].data.updated_at);
      assert.ok(item.created_at);
      assert.ok(item.updated_at);
    });

    it('touches composite primary key model and updates updated_at', async () => {
      class TimestampedItem extends Model {
        static table = 'ts_items';
        static primaryKey = ['org_id', 'item_id'];
        static timestamps = true;
      }
      const item = hydrate(TimestampedItem,{ org_id: 1, item_id: 2 });
      const updates = [];
      TimestampedItem.db = () => ({
        table: (t) => ({
          update: async (data, where) => {
            updates.push({ data, where });
            return { affectedRows: 1 };
          }
        })
      });
      const touched = await item.touch();
      assert.equal(touched, true);
      assert.equal(updates.length, 1);
      assert.deepEqual(updates[0].where, { org_id: 1, item_id: 2 });
      assert.ok(updates[0].data.updated_at);
    });

    it('returns an object mapping keys to values from getKey on composite models', () => {
      class CompositeItem extends Model {
        static table = 'items';
        static primaryKey = ['org_id', 'item_id'];
      }
      const item = hydrate(CompositeItem,{ org_id: 12, item_id: 34, title: 'Widget' });
      assert.deepEqual(item.getKey(), { org_id: 12, item_id: 34 });
    });

    it('returns null from getKey when any composite key component is null or missing', () => {
      class CompositeItem extends Model {
        static table = 'items';
        static primaryKey = ['org_id', 'item_id'];
      }
      const emptyItem = new CompositeItem();
      assert.equal(emptyItem.getKey(), null);

      const partialItem = new CompositeItem({ org_id: 12 });
      assert.equal(partialItem.getKey(), null);

      const nullItem = hydrate(CompositeItem,{ org_id: 12, item_id: null });
      assert.equal(nullItem.getKey(), null);
    });

    it('finds record using composite key object, json string, or model instance', async () => {
      class CompositeItem extends Model {
        static table = 'items';
        static primaryKey = ['org_id', 'item_id'];
      }
      mockQueryResults.set('items', (wheres) => {
        const hasOrg = wheres.find(w => w.type === 'basic' && w.data.org_id === 12);
        const hasItem = wheres.find(w => w.type === 'basic' && w.data.item_id === 34);
        if (hasOrg && hasItem) return [{ org_id: 12, item_id: 34, title: 'Found' }];
        return [];
      });

      const foundByObj = await CompositeItem.find({ org_id: 12, item_id: 34 });
      assert.ok(foundByObj);
      assert.equal(foundByObj.title, 'Found');

      const foundByJson = await CompositeItem.find(JSON.stringify({ org_id: 12, item_id: 34 }));
      assert.ok(foundByJson);
      assert.equal(foundByJson.title, 'Found');

      const instance = hydrate(CompositeItem,{ org_id: 12, item_id: 34, title: 'Template' });
      const foundByModel = await CompositeItem.find(instance);
      assert.ok(foundByModel);
      assert.equal(foundByModel.title, 'Found');
    });

    it('eager loads composite key relationships and resolves lazy instances', async () => {
      class Parent extends Model {
        static table = 'parents';
        static primaryKey = ['tenant_id', 'parent_id'];
        children() {
          return this.hasMany(Child, ['tenant_id', 'parent_id'], ['tenant_id', 'parent_id']);
        }
      }
      class Child extends Model {
        static table = 'children';
        static primaryKey = 'id';
      }

      mockQueryResults.set('children', () => [
        { id: 1, tenant_id: 1, parent_id: 10, name: 'Child A' },
        { id: 2, tenant_id: 1, parent_id: 10, name: 'Child B' },
        { id: 3, tenant_id: 2, parent_id: 20, name: 'Child C' }
      ]);

      const p1 = hydrate(Parent,{ tenant_id: 1, parent_id: 10 });
      const p2 = hydrate(Parent,{ tenant_id: 2, parent_id: 20 });
      const unpersisted = new Parent({ tenant_id: 1 });

      const qb = Parent.query().where('active', 1).with('children');
      const loaded = await getModelQueryOps(qb).eagerLoad([p1, p2, unpersisted]);
      assert.equal(loaded[0].children.length, 2);
      assert.equal(loaded[0].children[0].name, 'Child A');
      assert.equal(loaded[1].children.length, 1);
      assert.equal(loaded[1].children[0].name, 'Child C');
      assert.equal(loaded[2].children.length, 0);

      const lazyChildren = await p1.children();
      assert.equal(lazyChildren.length, 2);
      const unpersistedChildren = await unpersisted.children();
      assert.deepEqual(unpersistedChildren, []);
    });

    it('batches large collections during composite eager loading', async () => {
      class Parent extends Model {
        static table = 'parents';
        static primaryKey = ['tenant_id', 'parent_id'];
        children() {
          return this.hasMany(Child, ['tenant_id', 'parent_id'], ['tenant_id', 'parent_id']);
        }
      }
      class Child extends Model {
        static table = 'children';
        static primaryKey = 'id';
      }

      const parents = [];
      for (let i = 1; i <= 600; i++) {
        parents.push(hydrate(Parent,{ tenant_id: 1, parent_id: i }));
      }

      mockQueryResults.set('children', () => [
        { id: 1, tenant_id: 1, parent_id: 1, name: 'Child 1' },
        { id: 600, tenant_id: 1, parent_id: 600, name: 'Child 600' }
      ]);

      const qb = Parent.query().with('children');
      const loaded = await getModelQueryOps(qb).eagerLoad(parents);
      assert.equal(loaded.length, 600);
      assert.equal(loaded[0].children[0].name, 'Child 1');
      assert.equal(loaded[599].children[0].name, 'Child 600');
    });

    it('handles hasMany and hasOne with scalar foreign key on composite primary key models', async () => {
      class Parent extends Model {
        static table = 'parents';
        static primaryKey = ['tenant_id', 'parent_id'];
        children() {
          return this.hasMany(Child, 'parent_id');
        }
        favoriteChild() {
          return this.hasOne(Child, 'parent_id');
        }
      }
      class Child extends Model {
        static table = 'children';
        static primaryKey = 'id';
      }

      mockQueryResults.set('children', (wheres) => {
        const inWhere = wheres.find(w => w.type === 'whereIn' && w.column === 'parent_id');
        if (inWhere) {
          return [
            { id: 1, parent_id: 10, name: 'Child A' },
            { id: 2, parent_id: 10, name: 'Child B' },
            { id: 3, parent_id: 20, name: 'Child C' }
          ].filter(c => inWhere.values.includes(c.parent_id));
        }
        const basicWhere = wheres.find(w => w.column === 'parent_id');
        if (basicWhere) {
          return [
            { id: 1, parent_id: 10, name: 'Child A' },
            { id: 2, parent_id: 10, name: 'Child B' },
            { id: 3, parent_id: 20, name: 'Child C' }
          ].filter(c => c.parent_id === basicWhere.value);
        }
        return [];
      });

      const p1 = hydrate(Parent,{ tenant_id: 1, parent_id: 10 });
      const p2 = hydrate(Parent,{ tenant_id: 2, parent_id: 20 });

      const qb = Parent.query().with('children').with('favoriteChild');
      const loaded = await getModelQueryOps(qb).eagerLoad([p1, p2]);
      assert.equal(loaded[0].children.length, 2);
      assert.equal(loaded[0].favoriteChild.name, 'Child A');
      assert.equal(loaded[1].children.length, 1);
      assert.equal(loaded[1].favoriteChild.name, 'Child C');

      const lazyChildren = await p1.children();
      assert.equal(lazyChildren.length, 2);
      const lazyOne = await p1.favoriteChild();
      assert.equal(lazyOne.name, 'Child A');
    });

    it('handles belongsTo pointing to composite primary key parent model', async () => {
      class Parent extends Model {
        static table = 'parents';
        static primaryKey = ['tenant_id', 'parent_id'];
      }
      class Child extends Model {
        static table = 'children';
        static primaryKey = 'id';
        parent() {
          return this.belongsTo(Parent, 'parent_id');
        }
      }

      mockQueryResults.set('parents', (wheres) => {
        const inWhere = wheres.find(w => w.type === 'whereIn' && w.column === 'parent_id');
        if (inWhere) {
          return [{ tenant_id: 1, parent_id: 10, name: 'Parent 10' }].filter(p => inWhere.values.includes(p.parent_id));
        }
        const basic = wheres.find(w => w.column === 'parent_id');
        if (basic && basic.value === 10) {
          return [{ tenant_id: 1, parent_id: 10, name: 'Parent 10' }];
        }
        return [];
      });

      const c1 = hydrate(Child,{ id: 1, parent_id: 10 });
      const qb = Child.query().with('parent');
      const loaded = await getModelQueryOps(qb).eagerLoad([c1]);
      assert.ok(loaded[0].parent);
      assert.equal(loaded[0].parent.name, 'Parent 10');

      const lazyParent = await c1.parent();
      assert.ok(lazyParent);
      assert.equal(lazyParent.name, 'Parent 10');
    });

    it('attaches, detaches, and syncs composite key model instances on belongsToMany', async () => {
      class UserRole extends Model {
        static table = 'user_roles';
        static primaryKey = ['user_id', 'role_id'];
      }
      class User extends Model {
        static table = 'users';
        roles() {
          return this.belongsToMany(UserRole, 'role_assignments', 'user_id', 'role_id');
        }
      }
      const user = hydrate(User,{ id: 5 });
      const roleInstance = hydrate(UserRole,{ user_id: 99, role_id: 42, name: 'Admin' });

      const inserted = [];
      const deleted = [];
      UserRole.db = () => ({
        table: (t) => ({
          insert: async (row) => { inserted.push({ table: t, row }); return { affectedRows: 1 }; },
          where: function (col, val) {
            const conditions = { [col]: val };
            return {
              where: function (c2, v2) { conditions[c2] = v2; return this; },
              whereIn: function (c2, vals) { conditions[c2] = vals; return this; },
              get: async () => [{ user_id: 5, role_id: 42 }],
              delete: async () => { deleted.push({ table: t, conditions }); return { affectedRows: 1 }; }
            };
          }
        })
      });

      await user.roles().attach(roleInstance, { granted_by: 1 });
      assert.equal(inserted.length, 1);
      assert.equal(inserted[0].row.user_id, 5);
      assert.equal(inserted[0].row.role_id, 42);
      assert.equal(inserted[0].row.granted_by, 1);

      await user.roles().detach(roleInstance);
      assert.equal(deleted.length, 1);
      assert.equal(deleted[0].conditions.role_id, 42);

      await user.roles().sync([roleInstance]);
      assert.ok(inserted.length >= 1);
    });

    it('persists buffer and binary attributes during save', async () => {
      class BinaryItem extends Model { static table = 'binary_items'; }
      const item = new BinaryItem({ id: 1 });
      const payload = Buffer.from('hello binary world');
      item.data = payload;

      await item.save();

      assert.equal(Buffer.isBuffer(item.data), true);
      assert.equal(modelStateAccessor(item).attributes.data, payload);
    });

    it('touch updates updated_at column without full save', async () => {
      let updatedData = null;
      class Post extends Model {
        static table = 'posts';
        static timestamps = true;
      }
      Post.db = () => ({
        table: () => ({
          where: () => ({
            update: async (data) => {
              updatedData = data;
              return { affectedRows: 1 };
            }
          })
        })
      });
      const post = hydrate(Post,{ id: 10, title: 'hello', updated_at: '2020-01-01' });
      const touched = await post.touch();
      assert.equal(touched, true);
      assert.ok(updatedData);
      assert.equal(Object.keys(updatedData).length, 1);
      assert.ok(updatedData.updated_at);
    });

    it('defaults foreign keys in relationships based on model name', () => {
      class Author extends Model { static table = 'authors'; }
      class Book extends Model {
        static table = 'books';
        author() { return this.belongsTo(Author); }
        hasAuthor() { return this.hasOne(Author); }
        authors() { return this.hasMany(Author); }
      }
      const book = new Book({ id: 1, author_id: 2 });
      const bt = book.author();
      assert.equal(getModelQueryState(bt).relation.foreignKey, 'author_id');
      const ho = book.hasAuthor();
      assert.equal(getModelQueryState(ho).relation.foreignKey, 'book_id');
      const hm = book.authors();
      assert.equal(getModelQueryState(hm).relation.foreignKey, 'book_id');
    });

    it('firstOrCreate preserves where constraints applied to query', async () => {
      class Task extends Model { static table = 'tasks'; }
      let createdData = null;
      Task.forceCreate = async (data) => { createdData = data; return hydrate(Task,data); };
      await Task.where({ project_id: 42 }).firstOrCreate({ title: 'Deploy' });
      assert.equal(createdData.project_id, 42);
      assert.equal(createdData.title, 'Deploy');
    });

    it('firstOrCreate strips table prefix from where constraints and search attributes', async () => {
      class UserItem extends Model { static table = 'user_items'; }
      let createdData = null;
      UserItem.forceCreate = async (data) => { createdData = data; return hydrate(UserItem,data); };
      await UserItem.where('user_items.email', 'test@dstrn.xyz').firstOrCreate({ 'user_items.role': 'admin' });
      assert.equal(createdData.email, 'test@dstrn.xyz');
      assert.equal(createdData.role, 'admin');
      assert.equal(createdData['user_items.email'], undefined);
      assert.equal(createdData['user_items.role'], undefined);
    });

    it('first() clones builder and does not mutate original limit', async () => {
      class Item extends Model { static table = 'items'; }
      const qb = Item.query();
      qb.limit(10);
      await qb.first();
      assert.equal(qb.query._limit, 10);
    });
  });
});

describe('Model sqlite relations and lifecycle', { skip: !hasSqlite ? 'sqlite requires node:sqlite' : false }, () => {
  let db;
  let SqliteModel;

  beforeEach(async () => {
    Config.register('app', { key: 'test-app-key-32-bytes-long-for-tests!!' });
    db = new Database({ driver: 'sqlite', name: ':memory:' });
    setActiveApp({ db, models: {}, env: 'testing' });
    SqliteModel = (await import('../core/database/Model.js')).default;
  });

  afterEach(async () => {
    if (db) await db.close();
    clearActiveApp();
  });

  it('applies eager load limit and offset per parent', async () => {
    await db.query('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)');
    await db.query('CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER, title TEXT)');
    class Post extends SqliteModel {
      static table = 'posts';
      static guarded = [];
    }
    class User extends SqliteModel {
      static table = 'users';
      static guarded = [];
      posts() { return this.hasMany(Post, 'user_id'); }
    }
    const u1 = await User.create({ name: 'u1' });
    const u2 = await User.create({ name: 'u2' });
    await Post.create({ user_id: u1.id, title: 'u1p1' });
    await Post.create({ user_id: u1.id, title: 'u1p2' });
    await Post.create({ user_id: u2.id, title: 'u2p1' });
    await Post.create({ user_id: u2.id, title: 'u2p2' });

    const limited = await User.with({ posts: q => q.limit(1) }).get();
    assert.deepEqual(limited.map(u => u.posts.length), [1, 1]);
    assert.deepEqual(limited.map(u => u.posts[0].title), ['u1p1', 'u2p1']);

    const offset = await User.with({ posts: q => q.limit(1).offset(1) }).get();
    assert.deepEqual(offset.map(u => u.posts.length), [1, 1]);
    assert.deepEqual(offset.map(u => u.posts[0].title), ['u1p2', 'u2p2']);
  });

  it('touch reports unmatched rows', async () => {
    await db.query('CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT, body TEXT, created_at TEXT, updated_at TEXT)');
    class Note extends SqliteModel {
      static table = 'notes';
      static guarded = [];
      static timestamps = true;
    }
    const created = await Note.create({ title: 'first', body: '{"a": 1}' });
    const reloaded = await Note.find(created.id);

    const touched = await reloaded.touch();
    assert.equal(touched, true);
    assert.ok(reloaded.updated_at);
    const before = reloaded.updated_at;
    await db.query('DELETE FROM notes WHERE id = ?', [created.id]);
    const missed = await reloaded.touch();
    assert.equal(missed, false);
    assert.equal(reloaded.updated_at, before);
  });

  it('snapshots lifecycle listeners before dispatch', async () => {
    await db.query('CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT, body TEXT, created_at TEXT, updated_at TEXT)');
    class Note extends SqliteModel {
      static table = 'notes';
      static guarded = [];
    }
    let innerCalls = 0;
    Note.saving(() => {
      Note.saving(() => { innerCalls++; });
    });
    const note = await Note.create({ title: 'one' });
    assert.equal(innerCalls, 0);
    note.title = 'two';
    await note.save();
    assert.equal(innerCalls, 1);
  });
});