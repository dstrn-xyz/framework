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

const require = createRequire(import.meta.url);
const hasSqlite = (() => {
  try {
    const s = require('node:sqlite');
    return Boolean(s && s.DatabaseSync);
  } catch {
    return false;
  }
})();
import { resolveTimestampValue } from '../core/database/SqlHelpers.js';
import { setActiveApp, clearActiveApp, getModelState } from './_internals.js';

function hydrateUser(ModelClass, data) {
  const instance = new ModelClass(data);
  getModelState(instance).persisted = true;
  return instance;
}

let mockCalls = [];
let mockInsertResult = { insertId: 1, affectedRows: 1 };
let mockRows = [];

function setupMockDb() {
  mockCalls = [];
  mockRows = [];
  const db = {
    table(tableName) {
      const q = {
        _table: tableName,
        _wheres: [],
        where(col, val) {
          if (typeof col === 'object') {
            q._wheres.push({ type: 'object', data: col });
          } else {
            q._wheres.push({ type: 'field', col, val });
          }
          return q;
        },
        async first(where = {}) {
          mockCalls.push({ method: 'first', table: tableName, where });
          return mockRows[0] || null;
        },
        async get() {
          mockCalls.push({ method: 'get', table: tableName });
          return mockRows;
        },
        async insert(data) {
          mockCalls.push({ method: 'insert', table: tableName, data });
          return mockInsertResult;
        },
        async update(data, where = {}) {
          mockCalls.push({ method: 'update', table: tableName, data, where });
          return { affectedRows: 1 };
        },
        async increment(col, amount = 1, extra = {}) {
          mockCalls.push({ method: 'increment', table: tableName, column: col, amount, extra });
          return { affectedRows: 1 };
        },
        async decrement(col, amount = 1, extra = {}) {
          mockCalls.push({ method: 'decrement', table: tableName, column: col, amount, extra });
          return { affectedRows: 1 };
        },
        async query(sql) {
          if (sql.startsWith('DESCRIBE')) {
            return [{ Field: 'id', Key: 'PRI' }];
          }
          return [];
        }
      };
      return q;
    },
    async query(sql) {
      if (sql.startsWith('DESCRIBE')) {
        return [{ Field: 'id', Key: 'PRI' }];
      }
      return [];
    }
  };

  setActiveApp({
    db,
    env: 'testing',
    models: {}
  });
}

describe('Model Attribute Casting', () => {
  beforeEach(() => {
    setupMockDb();
  });

  afterEach(() => {
    clearActiveApp();
  });

  class TestUser extends Model {
    static table = 'users';
    static guarded = [];
    static casts = {
      metadata: 'json',
      tags: 'array',
      options: 'object',
      is_active: 'boolean',
      login_count: 'int',
      score: 'float',
      joined_at: 'datetime',
      display_name: 'string'
    };
  }

  it('hydrates json and array casts from stringified json', () => {
    const user = new TestUser({
      id: 1,
      metadata: '{"theme":"dark","notifications":true}',
      tags: '["admin","editor"]',
      options: '{"nested":{"level":2}}'
    });

    assert.deepEqual(user.metadata, { theme: 'dark', notifications: true });
    assert.deepEqual(user.tags, ['admin', 'editor']);
    assert.deepEqual(user.options, { nested: { level: 2 } });
  });

  it('preserves existing objects without error during hydration', () => {
    const user = new TestUser({
      id: 1,
      metadata: { theme: 'light' },
      tags: ['reader']
    });

    assert.deepEqual(user.metadata, { theme: 'light' });
    assert.deepEqual(user.tags, ['reader']);
  });

  it('retains malformed json as raw string during hydration without throwing', () => {
    const user = new TestUser({
      id: 1,
      metadata: '{invalid_json'
    });

    assert.equal(user.metadata, '{invalid_json');
  });

  it('handles null and empty json cast values', () => {
    const user = new TestUser({
      id: 1,
      metadata: null,
      tags: ''
    });

    assert.equal(user.metadata, null);
    assert.equal(user.tags, null);
  });

  it('serializes json casts during save without mutating in memory object reference', async () => {
    const user = hydrateUser(TestUser, {
      id: 1,
      metadata: '{"theme":"dark"}'
    });

    user.metadata.theme = 'light';
    user.metadata.lang = 'en';

    await user.save();

    assert.deepEqual(user.metadata, { theme: 'light', lang: 'en' });

    const updateCall = mockCalls.find(c => c.method === 'update');
    assert.ok(updateCall);
    assert.equal(updateCall.data.metadata, '{"theme":"light","lang":"en"}');
  });

  it('does not re stringify strings that are already strings during save', async () => {
    const user = hydrateUser(TestUser, {
      id: 1,
      metadata: '{"theme":"solarized"}'
    });

    await user.save();

    const updateCall = mockCalls.find(c => c.method === 'update');
    assert.ok(updateCall);
    assert.equal(updateCall.data.metadata, '{"theme":"solarized"}');
  });

  it('serializes primitive json cast values as json text during save', async () => {
    const cases = [['auto', '"auto"'], [true, 'true'], [1.5, '1.5']];
    for (const [raw, encoded] of cases) {
      mockCalls = [];
      const user = hydrateUser(TestUser, { id: 1, metadata: raw });
      await user.save();
      const updateCall = mockCalls.find(c => c.method === 'update');
      assert.ok(updateCall);
      assert.equal(updateCall.data.metadata, encoded);
    }
  });

  it('serializes json casts during Model create', async () => {
    mockRows = [{ id: 10, metadata: '{"role":"admin"}' }];

    const created = await TestUser.create({
      metadata: { role: 'admin' },
      tags: ['alpha', 'beta']
    });

    const insertCall = mockCalls.find(c => c.method === 'insert');
    assert.ok(insertCall);
    assert.equal(insertCall.data.metadata, '{"role":"admin"}');
    assert.equal(insertCall.data.tags, '["alpha","beta"]');
  });

  it('casts boolean types accurately', () => {
    const u1 = new TestUser({ is_active: 1 });
    const u2 = new TestUser({ is_active: '1' });
    const u3 = new TestUser({ is_active: 'true' });
    const u4 = new TestUser({ is_active: true });
    const u5 = new TestUser({ is_active: 0 });
    const u6 = new TestUser({ is_active: '0' });
    const u7 = new TestUser({ is_active: 'false' });
    const u8 = new TestUser({ is_active: false });

    assert.equal(u1.is_active, true);
    assert.equal(u2.is_active, true);
    assert.equal(u3.is_active, true);
    assert.equal(u4.is_active, true);
    assert.equal(u5.is_active, false);
    assert.equal(u6.is_active, false);
    assert.equal(u7.is_active, false);
    assert.equal(u8.is_active, false);
  });

  it('casts boolean text vocabulary through the shared env parser', () => {
    assert.equal(new TestUser({ is_active: 'yes' }).is_active, true);
    assert.equal(new TestUser({ is_active: 'ON' }).is_active, true);
    assert.equal(new TestUser({ is_active: 'no' }).is_active, false);
    assert.equal(new TestUser({ is_active: 'off' }).is_active, false);
    assert.equal(new TestUser({ is_active: ' true ' }).is_active, true);
    assert.equal(new TestUser({ is_active: 'banana' }).is_active, true);
    assert.equal(new TestUser({ is_active: '' }).is_active, false);
  });

  it('casts integer and float types accurately', () => {
    const user = new TestUser({
      login_count: '42',
      score: '98.6'
    });

    assert.equal(user.login_count, 42);
    assert.equal(user.score, 98.6);
  });

  it('casts datetime types to Date instances', () => {
    const user = new TestUser({
      joined_at: '2026-09-20T10:00:00.000Z'
    });

    assert.ok(user.joined_at instanceof Date);
    assert.equal(user.joined_at.toISOString(), '2026-09-20T10:00:00.000Z');
  });

  it('inherits static casts from parent model classes', () => {
    class AdminUser extends TestUser {
      static casts = {
        permissions: 'array',
        level: 'int'
      };
    }

    const admin = new AdminUser({
      id: 5,
      metadata: '{"role":"superadmin"}',
      permissions: '["read","write"]',
      level: '3'
    });

    assert.deepEqual(admin.metadata, { role: 'superadmin' });
    assert.deepEqual(admin.permissions, ['read', 'write']);
    assert.equal(admin.level, 3);
  });

  it('preserves casted attributes in toJSON serialization', () => {
    const user = hydrateUser(TestUser, {
      id: 1,
      password: 'hashed_password',
      metadata: '{"theme":"dark"}',
      tags: '["dev"]',
      is_active: 1
    });

    const json = user.toJSON();
    assert.equal(json.id, 1);
    assert.equal(json.password, undefined);
    assert.deepEqual(json.metadata, { theme: 'dark' });
    assert.deepEqual(json.tags, ['dev']);
    assert.equal(json.is_active, true);
  });

  it('casts attributes assigned via property setters', () => {
    const user = hydrateUser(TestUser, { id: 1 });
    user.is_active = 0;
    user.score = '55.4';
    user.login_count = '10';
    user.metadata = '{"role":"editor"}';

    assert.equal(user.is_active, false);
    assert.equal(user.score, 55.4);
    assert.equal(user.login_count, 10);
    assert.deepEqual(user.metadata, { role: 'editor' });
  });

  it('uncasts ISO datetime strings during Model create', async () => {
    mockRows = [{ id: 12, joined_at: '2026-09-20 10:00:00' }];

    await TestUser.create({
      joined_at: '2026-09-20T10:00:00.000Z'
    });

    const insertCall = mockCalls.find(c => c.method === 'insert');
    assert.ok(insertCall);
    assert.match(insertCall.data.joined_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  });

  it('uncasts date type as YYYY-MM-DD', async () => {
    class EventModel extends Model {
      static table = 'events';
      static guarded = [];
      static casts = { event_date: 'date' };
    }

    await EventModel.create({
      event_date: '2026-09-20T15:30:00.000Z'
    });

    const insertCall = mockCalls.find(c => c.table === 'events' && c.method === 'insert');
    assert.ok(insertCall);
    assert.match(insertCall.data.event_date, /^\d{4}-\d{2}-\d{2}$/);
  });

  it('uncasts empty string to null for date and datetime casts', async () => {
    class EventModel extends Model {
      static table = 'events';
      static guarded = [];
      static casts = { event_date: 'date', updated_at: 'datetime' };
    }

    await EventModel.create({
      event_date: '',
      updated_at: ''
    });

    const insertCall = mockCalls.find(c => c.table === 'events' && c.method === 'insert');
    assert.ok(insertCall);
    assert.equal(insertCall.data.event_date, null);
    assert.equal(insertCall.data.updated_at, null);
  });

  it('casts dynamic own properties assigned on fresh models when saved', async () => {
    const user = new TestUser();
    user.is_active = 1;
    user.score = '88.5';
    await user.save();

    assert.equal(user.is_active, true);
    assert.equal(user.score, 88.5);

    const insertCall = mockCalls.find(c => c.method === 'insert');
    assert.ok(insertCall);
    assert.equal(insertCall.data.is_active, 1);
    assert.equal(insertCall.data.score, 88.5);
  });

  it('casts and uncasts extra attributes in increment and decrement', async () => {
    const user = hydrateUser(TestUser, { id: 1, login_count: 5 });

    await user.increment('login_count', 1, {
      is_active: 'true',
      metadata: { last_login: 'recent' }
    });

    assert.equal(user.login_count, 6);
    assert.equal(user.is_active, true);
    assert.deepEqual(user.metadata, { last_login: 'recent' });

    const incrementCall = mockCalls.find(c => c.method === 'increment');
    assert.ok(incrementCall);
    assert.equal(incrementCall.extra.is_active, 1);
    assert.equal(incrementCall.extra.metadata, '{"last_login":"recent"}');
  });

  it('resolves timestamp value adhering to updated_at cast rules', async () => {
    class TimestampedUser extends Model {
      static table = 'timestamped_users';
      static timestamps = true;
      static casts = { updated_at: 'date' };
    }

    const resolved = resolveTimestampValue(TimestampedUser, new Date('2026-06-15T12:00:00Z'));
    assert.equal(resolved, '2026-06-15');
  });

  it('uncasts attributes in query builder update, increment, and decrement', async () => {
    await TestUser.where('id', 1).update({ metadata: { theme: 'system' } });
    const updateCall = mockCalls.find(c => c.method === 'update');
    assert.ok(updateCall);
    assert.equal(updateCall.data.metadata, '{"theme":"system"}');

    await TestUser.where('id', 1).increment('login_count', 2, { metadata: { sync: true } });
    const incrementCall = mockCalls.find(c => c.method === 'increment');
    assert.ok(incrementCall);
    assert.equal(incrementCall.extra.metadata, '{"sync":true}');

    await TestUser.where('id', 1).decrement('login_count', 1, { metadata: { sync: false } });
    const decrementCall = mockCalls.find(c => c.method === 'decrement');
    assert.ok(decrementCall);
    assert.equal(decrementCall.extra.metadata, '{"sync":false}');
  });

  it('serializes uncasted objects on save while json looking strings round trip byte identical', async () => {
    const user = new TestUser({ id: 5, payload: { details: 'uncasted' }, display_name: '{"raw":"string"}' });
    assert.equal(user.display_name, '{"raw":"string"}');
    await user.save();
    const insertCall = mockCalls.find(c => c.method === 'insert');
    assert.ok(insertCall);
    assert.equal(insertCall.data.payload, '{"details":"uncasted"}');

    mockRows = [{ id: 6, payload: '{"details": "hydrated"}' }];
    const fetched = await TestUser.find(6);
    assert.equal(fetched.payload, '{"details": "hydrated"}');

    await TestUser.create({ payload: { details: 'created' } });
    const createCall = mockCalls.find(c => c.method === 'insert' && c.data.payload === '{"details":"created"}');
    assert.ok(createCall);

    await TestUser.where('id', 5).update({ payload: { uncast_update: true } });
    const updateCall = mockCalls.find(c => c.method === 'update' && c.data.payload === '{"uncast_update":true}');
    assert.ok(updateCall);

    getModelState(user).persisted = true;
    await user.increment('login_count', 1, { payload: { increment_extra: true } });
    const mathCall = mockCalls.find(c => c.method === 'increment' && c.extra.payload === '{"increment_extra":true}');
    assert.ok(mathCall);
  });
});

describe('Model plain string round trip', { skip: !hasSqlite ? 'sqlite requires node:sqlite' : false }, () => {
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

  it('round trips json looking plain strings byte identical', async () => {
    await db.query('CREATE TABLE notes (id INTEGER PRIMARY KEY, title TEXT, body TEXT, created_at TEXT, updated_at TEXT)');
    class Note extends Model {
      static table = 'notes';
      static guarded = [];
      static timestamps = true;
    }
    const created = await Note.create({ title: 'first', body: '{"a": 1}' });
    const found = await Note.find(created.id);
    assert.equal(found.body, '{"a": 1}');
    found.title = 'second';
    await found.save();
    const reloaded = await Note.find(created.id);
    assert.equal(reloaded.body, '{"a": 1}');
  });
});