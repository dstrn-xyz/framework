/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import makeQueryBuilder from '../core/database/QueryBuilder.js';
import { hash } from '../core/database/QueryBuilder.js';
import Config from '../core/support/Config.js';
import MySqlGrammar from '../core/database/MySqlGrammar.js';
import SqliteGrammar from '../core/database/SqliteGrammar.js';
import Database from '../core/database/Database.js';
import QueryBatcher from '../core/database/QueryBatcher.js';
import { setActiveApp, clearActiveApp } from './_internals.js';

const require = createRequire(import.meta.url);
const hasSqlite = (() => {
  try {
    const s = require('node:sqlite');
    return Boolean(s && s.DatabaseSync);
  } catch {
    return false;
  }
})();

function createCapturingDb() {
  const captured = [];
  const db = {
    captured,
    _queryResult: [],
    _insertResult: { insertId: 1, affectedRows: 1 },

    async query(sql, params = []) {
      captured.push({ method: 'query', sql, params });
      return db._queryResult;
    },

    async insert(table, data) {
      captured.push({ method: 'insert', table, data });
      return db._insertResult;
    },

    async ensureTableExists(tbl) {
      captured.push({ method: 'ensureTableExists', table: tbl });
    }
  };

  return db;
}

describe('QueryBuilder', () => {
  let db, qb;

  beforeEach(() => {
    Config.register('app', { key: 'test-key' });
    db = createCapturingDb();
    qb = makeQueryBuilder(db);
  });

  describe('SELECT', () => {
    it('generates basic SELECT *', async () => {
      await qb.table('users').get();
      const last = db.captured.at(-1);
      assert.equal(last.sql, 'SELECT * FROM `users`');
    });

    it('parses base table name for ensureTableExists when using alias', async () => {
      await qb.table('users as u').get();
      const check = db.captured.find(c => c.method === 'ensureTableExists');
      assert.ok(check);
      assert.equal(check.table, 'users');
      const last = db.captured.at(-1);
      assert.equal(last.sql, 'SELECT * FROM `users` AS `u`');
    });

    it('parses base table name without as keyword', async () => {
      await qb.table('users u').get();
      const check = db.captured.find(c => c.method === 'ensureTableExists');
      assert.ok(check);
      assert.equal(check.table, 'users');
      const last = db.captured.at(-1);
      assert.equal(last.sql, 'SELECT * FROM `users` AS `u`');
    });

    it('generates aggregate query with table alias', async () => {
      await qb.table('users as u').count();
      const last = db.captured.at(-1);
      assert.equal(last.sql, 'SELECT COUNT(*) as cnt FROM `users` AS `u`');
    });

    it('expands star to table alias in getWithCount', async () => {
      await qb.table('users as u').getWithCount();
      const last = db.captured.at(-1);
      assert.equal(last.sql, 'SELECT `u`.*, COUNT(*) OVER() AS _total_count FROM `users` AS `u`');
    });

    it('generates SELECT with specific columns', async () => {
      await qb.table('users').select('name', 'email').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('`name`'));
      assert.ok(last.sql.includes('`email`'));
    });

    it('generates SELECT DISTINCT', async () => {
      await qb.table('users').select('role').distinct().get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('SELECT DISTINCT'));
      assert.ok(last.sql.includes('`role`'));
    });

    it('generates SELECT DISTINCT with column parameter', async () => {
      await qb.table('users').distinct('role').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('SELECT DISTINCT'));
      assert.ok(last.sql.includes('`role`'));
    });

    it('generates SELECT DISTINCT with multiple column parameters', async () => {
      await qb.table('users').distinct('role', 'status').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('SELECT DISTINCT'));
      assert.ok(last.sql.includes('`role`'));
      assert.ok(last.sql.includes('`status`'));
    });

    it('selectRaw generates raw expression', async () => {
      await qb.table('plays').selectRaw('track_id, COUNT(*) as play_count').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('SELECT track_id, COUNT(*) as play_count FROM `plays`'));
    });

    it('selectRaw with bindings', async () => {
      await qb.table('orders').selectRaw('SUM(CASE WHEN status = ? THEN amount ELSE 0 END) as paid', ['paid']).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('SUM(CASE WHEN status = ? THEN amount ELSE 0 END) as paid'));
      assert.equal(last.params[0], 'paid');
    });

    it('selectRaw clears default wildcard', async () => {
      await qb.table('users').selectRaw('COUNT(*) as cnt').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('SELECT COUNT(*) as cnt FROM'));
      assert.ok(!last.sql.includes('*,'));
    });

    it('selectRaw combined with select', async () => {
      await qb.table('users').select('name', 'email').selectRaw('COUNT(*) as cnt').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('`name`'));
      assert.ok(last.sql.includes('`email`'));
      assert.ok(last.sql.includes('COUNT(*) as cnt'));
    });

    it('multiple selectRaw calls accumulate', async () => {
      await qb.table('orders').selectRaw('SUM(amount) as total').selectRaw('COUNT(*) as count').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('SUM(amount) as total'));
      assert.ok(last.sql.includes('COUNT(*) as count'));
    });

    it('selectRaw with multiple bindings', async () => {
      await qb.table('orders')
        .selectRaw('SUM(CASE WHEN status = ? THEN amount ELSE 0 END) as paid', ['paid'])
        .selectRaw('SUM(CASE WHEN status = ? THEN amount ELSE 0 END) as pending', ['pending'])
        .get();
      const last = db.captured.at(-1);
      assert.deepEqual(last.params, ['paid', 'pending']);
    });
  });

  describe('WHERE', () => {
    it('object form generates AND conditions', async () => {
      await qb.table('users').where({ active: 1, role: 'admin' }).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('WHERE'));
      assert.ok(last.sql.includes('`active` = ?'));
      assert.ok(last.sql.includes('`role` = ?'));
      assert.deepEqual(last.params, [1, 'admin']);
    });

    it('operator form', async () => {
      await qb.table('users').where('age', '>', 21).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('`age` > ?'));
      assert.deepEqual(last.params, [21]);
    });

    it('two arg shorthand defaults to =', async () => {
      await qb.table('users').where('name', 'Tarou').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('`name` = ?'));
      assert.deepEqual(last.params, ['Tarou']);
    });

    it('null generates IS NULL', async () => {
      await qb.table('users').where('deleted_at', null).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('IS NULL'));
    });

    it('negated null generates IS NOT NULL', async () => {
      await qb.table('users').where('deleted_at', '!=', null).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('IS NOT NULL'));
    });

    it('whereNull wrapper', async () => {
      await qb.table('users').whereNull('deleted_at').get();
      assert.ok(db.captured.at(-1).sql.includes('IS NULL'));
    });

    it('whereNotNull wrapper', async () => {
      await qb.table('users').whereNotNull('deleted_at').get();
      assert.ok(db.captured.at(-1).sql.includes('IS NOT NULL'));
    });

    it('object form with null generates IS NULL', async () => {
      await qb.table('users').where({ deleted_at: null }).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('`deleted_at` IS NULL'));
      assert.equal(last.params.length, 0);
    });

    it('object form with table qualified column and null generates valid IS NULL', async () => {
      await qb.table('users').where({ 'users.deleted_at': null }).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('`users`.`deleted_at` IS NULL'));
      assert.equal(last.params.length, 0);
    });

    it('object form whereNot with table qualified column and null generates valid IS NULL', async () => {
      await qb.table('users').whereNot({ 'users.deleted_at': null }).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('NOT (`users`.`deleted_at` IS NULL)'));
      assert.equal(last.params.length, 0);
    });

    it('rejects undefined where values with DiagnosticError', () => {
      assert.throws(() => qb.table('users').where('status', undefined), /received undefined value/);
      assert.throws(() => qb.table('users').where({ status: undefined }), /received undefined value/);
      assert.throws(() => qb.table('users').whereNot({ status: undefined }), /received undefined value/);
      assert.throws(() => {
        qb.table('users').join('contacts', j => {
          j.where('status', '=', undefined);
        }).get();
      }, /received undefined value/);
    });

    it('whereBetween parses as BETWEEN ? AND ?', async () => {
      await qb.table('users').whereBetween('age', [18, 65]).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('BETWEEN ? AND ?'));
      assert.deepEqual(last.params, [18, 65]);
    });

    it('whereBetween rejects undefined bounds', () => {
      assert.throws(() => qb.table('users').whereBetween('age', [undefined, 65]));
      assert.throws(() => qb.table('users').whereBetween('age', [18, undefined]));
    });

    it('whereBetween allows null bounds (SQL NULL)', async () => {
      await qb.table('users').whereBetween('age', [null, 65]).get();
      const last = db.captured.at(-1);
      assert.deepEqual(last.params, [null, 65]);
    });

    it('whereNotBetween parses as NOT BETWEEN ? AND ?', async () => {
      await qb.table('users').whereNotBetween('age', [18, 65]).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('NOT BETWEEN ? AND ?'));
      assert.deepEqual(last.params, [18, 65]);
    });

    it('whereNotBetween rejects undefined bounds', () => {
      assert.throws(() => qb.table('users').whereNotBetween('age', [undefined, 65]));
      assert.throws(() => qb.table('users').whereNotBetween('age', [18, undefined]));
    });
  });

  describe('orWhere', () => {
    it('appends with OR', async () => {
      await qb.table('users').where('role', 'admin').orWhere('role', 'editor').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('OR'));
    });

    it('orWhereNull appends OR column IS NULL', async () => {
      await qb.table('users').where('role', 'admin').orWhereNull('deleted_at').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('WHERE `users`.`role` = ? OR (`users`.`deleted_at` IS NULL)') || last.sql.includes('`deleted_at` IS NULL'));
      assert.deepEqual(last.params, ['admin']);
    });

    it('orWhereNotNull appends OR column IS NOT NULL', async () => {
      await qb.table('users').where('role', 'admin').orWhereNotNull('activated_at').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('`activated_at` IS NOT NULL'));
      assert.deepEqual(last.params, ['admin']);
    });

    it('orWhereNull inside nested where closure', async () => {
      await qb.table('tracks').where(f => {
        f.where('tracks.resolution', 'like', '%24bit%')
          .orWhere('tracks.format', 'like', '%FLAC%')
          .orWhereNull('tracks.resolution');
      }).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('`tracks`.`resolution` LIKE ?'));
      assert.ok(last.sql.includes('`tracks`.`format` LIKE ?'));
      assert.ok(last.sql.includes('`tracks`.`resolution` IS NULL'));
      assert.deepEqual(last.params, ['%24bit%', '%FLAC%']);
    });
  });

  describe('whereIn and whereNotIn', () => {
    it('whereIn generates IN clause', async () => {
      await qb.table('users').whereIn('id', [1, 2, 3]).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('IN (?, ?, ?)'));
      assert.deepEqual(last.params, [1, 2, 3]);
    });

    it('whereIn with empty array generates 0 = 1', async () => {
      await qb.table('users').whereIn('id', []).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('0 = 1'));
    });

    it('whereNotIn generates NOT IN clause', async () => {
      await qb.table('users').whereNotIn('id', [1, 2]).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('NOT IN'));
    });

    it('whereIn throws for non array', () => {
      assert.throws(() => qb.table('users').whereIn('id', 'not-array'));
    });

    it('whereIn throws when values contain undefined', () => {
      assert.throws(
        () => qb.table('users').whereIn('id', [undefined, 1, null]),
        (err) => err.isDiagnostic && err.for === 'TableQuery.whereIn' && err.message.includes('received undefined value')
      );
    });

    it('whereIn throws when only undefined was provided', () => {
      assert.throws(
        () => qb.table('users').whereIn('id', [undefined]),
        (err) => err.isDiagnostic && err.for === 'TableQuery.whereIn'
      );
    });

    it('whereNotIn throws when values contain undefined', () => {
      assert.throws(
        () => qb.table('users').whereNotIn('id', [undefined]),
        (err) => err.isDiagnostic && err.for === 'TableQuery.whereNotIn' && err.message.includes('received undefined value')
      );
    });
  });

  describe('whereNot and orWhereNot object form', () => {
    it('whereNot object wraps with NOT ()', async () => {
      await qb.table('users').whereNot({ a: 1, b: 2 }).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('NOT (`a` = ? AND `b` = ?)'), last.sql);
      assert.deepEqual(last.params, [1, 2]);
    });

    it('orWhereNot object wraps with NOT ()', async () => {
      await qb.table('users').where('role', 'admin').orWhereNot({ a: 1, b: 2 }).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('OR NOT (`a` = ? AND `b` = ?)'), last.sql);
    });

    it('single-key object whereNot wraps with NOT ()', async () => {
      await qb.table('users').whereNot({ active: 0 }).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('NOT (`active` = ?)'), last.sql);
    });

    it('whereNot string form stays as column != value', async () => {
      await qb.table('users').whereNot('active', 0).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('`active` != ?'), last.sql);
    });
  });

  describe('orWhereIn and orWhereNotIn', () => {
    it('orWhereIn generates IN clause joined by OR', async () => {
      await qb.table('users').where('role', 'admin').orWhereIn('id', [1, 2]).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('OR'));
      assert.ok(last.sql.includes('IN (?, ?)'), last.sql);
    });

    it('orWhereIn with empty array generates OR 0 = 1', async () => {
      await qb.table('users').where('role', 'admin').orWhereIn('id', []).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('OR'));
      assert.ok(last.sql.includes('0 = 1'), last.sql);
    });

    it('orWhereNotIn with empty array generates OR 1 = 1', async () => {
      await qb.table('users').where('role', 'admin').orWhereNotIn('id', []).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('OR'));
      assert.ok(last.sql.includes('1 = 1'), last.sql);
    });
  });

  describe('whereColumn', () => {
    it('generates column to column comparison', async () => {
      await qb.table('users').whereColumn('used', '<', 'max_uses').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('`used` < `max_uses`'));
    });

    it('two arg defaults to =', async () => {
      await qb.table('users').whereColumn('a', 'b').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('`a` = `b`'));
    });

    it('throws DiagnosticError when comparison column is omitted', () => {
      assert.throws(() => qb.table('users').whereColumn('a'), (err) => err.isDiagnostic && err.for === 'otherColumn');
    });
  });

  describe('ordering, grouping, limit, offset', () => {
    it('orderBy adds ORDER BY clause', async () => {
      await qb.table('users').orderBy('name', 'DESC').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('ORDER BY `name` DESC'));
    });

    it('multiple orderBy clauses', async () => {
      await qb.table('users').orderBy('name').orderBy('age', 'DESC').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('ORDER BY `name` ASC, `age` DESC'));
    });

    it('groupBy adds GROUP BY clause', async () => {
      await qb.table('users').groupBy('role').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('GROUP BY `role`'));
    });

    it('limit and offset', async () => {
      await qb.table('users').limit(10).offset(5).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('LIMIT 10'));
      assert.ok(last.sql.includes('OFFSET 5'));
    });

    it('offset without limit emits driver specific offset clause', async () => {
      db.grammar = new SqliteGrammar();
      await qb.table('users').offset(5).get();
      assert.ok(db.captured.at(-1).sql.includes('LIMIT -1 OFFSET 5'));

      db.grammar = new MySqlGrammar();
      await qb.table('users').offset(5).get();
      assert.ok(db.captured.at(-1).sql.includes('LIMIT 18446744073709551615 OFFSET 5'));

      delete db.grammar;
      await qb.table('users').offset(5).get();
      assert.ok(db.captured.at(-1).sql.includes('OFFSET 5'));
      assert.ok(!db.captured.at(-1).sql.includes('LIMIT'));
    });

    it('validates limit and offset and throws DiagnosticError on invalid values', () => {
      assert.throws(() => qb.table('users').limit(NaN), (err) => err.isDiagnostic && err.for === 'limit');
      assert.throws(() => qb.table('users').limit(-1), (err) => err.isDiagnostic && err.for === 'limit');
      assert.throws(() => qb.table('users').limit('invalid'), (err) => err.isDiagnostic && err.for === 'limit');
      assert.throws(() => qb.table('users').offset(NaN), (err) => err.isDiagnostic && err.for === 'offset');
      assert.throws(() => qb.table('users').offset(-1), (err) => err.isDiagnostic && err.for === 'offset');
      assert.throws(() => qb.table('users').offset('invalid'), (err) => err.isDiagnostic && err.for === 'offset');
      assert.doesNotThrow(() => qb.table('users').limit(null).offset(null));
      assert.doesNotThrow(() => qb.table('users').limit(undefined).offset(undefined));
    });
  });

  describe('INSERT', () => {
    it('single row insert', async () => {
      await qb.table('users').insert({ name: 'Satou', email: 'satou@dstrn.xyz' });
      const call = db.captured.find(c => c.method === 'insert');
      assert.ok(call);
      assert.equal(call.data.name, 'Satou');
    });

    it('single insert throws on undefined values naming the column', async () => {
      await assert.rejects(
        () => qb.table('users').insert({ name: 'A', nickname: undefined }),
        (err) => {
          assert.ok(err.message.includes('insert into "users"'));
          assert.ok(err.message.includes('"nickname"'));
          return true;
        }
      );
    });

    it('batch insert throws on undefined values naming the column', async () => {
      await assert.rejects(
        () => qb.table('users').insert([{ name: 'A' }, { name: 'B', nickname: undefined }]),
        /undefined value for column "nickname"/
      );
    });

    it('update throws on undefined values naming the column', async () => {
      await assert.rejects(
        () => qb.table('users').update({ nickname: undefined }),
        /undefined value for column "nickname"/
      );
    });

    it('increment throws on undefined extra values naming the column', async () => {
      await assert.rejects(
        () => qb.table('users').increment('age', 1, { nickname: undefined }),
        /undefined value for column "nickname"/
      );
    });

    it('batch insert without hashing', async () => {
      await qb.table('users').insert([
        { name: 'A', age: 1 },
        { name: 'B', age: 2 }
      ]);
      const call = db.captured.find(c => c.method === 'query' && c.sql.includes('INSERT'));
      assert.ok(call);
      assert.ok(call.sql.includes('VALUES'));
    });

    it('batch insert groups heterogeneous objects by column signature omitting missing keys', async () => {
      db.captured.length = 0;
      await qb.table('users').insert([
        { name: 'A', age: 20 },
        { name: 'B', email: 'b@dstrn.xyz' },
        { name: 'C', age: 30, email: 'c@dstrn.xyz', active: 1 }
      ]);
      const calls = db.captured.filter(c => c.method === 'query' && c.sql.includes('INSERT'));
      assert.equal(calls.length, 3);
      assert.ok(calls[0].sql.includes('`name`, `age`'), calls[0].sql);
      assert.deepEqual(calls[0].params, ['A', 20]);
      assert.ok(calls[1].sql.includes('`name`, `email`'), calls[1].sql);
      assert.deepEqual(calls[1].params, ['B', 'b@dstrn.xyz']);
      assert.ok(calls[2].sql.includes('`name`, `age`, `email`, `active`'), calls[2].sql);
      assert.deepEqual(calls[2].params, ['C', 30, 'c@dstrn.xyz', 1]);
      assert.ok(!calls.some(c => c.params.includes(null)));
    });

    it('reorders returning rows to input order across heterogeneous groups', async () => {
      let nextId = 1;
      const fakeDb = {
        grammar: {
          compileInsertBatch(table, columns, rowCount) {
            return `INSERT INTO ${table} COLS:${columns.join(',')} VALUES ${rowCount}`;
          },
          compileInsert(table) {
            return `INSERT INTO ${table} COLS: DEFAULT`;
          }
        },
        async getPrimaryKeys() { return 'id'; },
        async ensureTableExists() { },
        async query(sql, params) {
          const columns = sql.match(/COLS:([^\s]+)/)[1].split(',').filter(Boolean);
          const rows = [];
          for (let i = 0; i < params.length; i += columns.length) {
            const row = { id: nextId++ };
            columns.forEach((col, j) => { row[col] = params[i + j]; });
            rows.push(row);
          }
          rows.insertId = rows[0]?.id || 0;
          return rows;
        }
      };
      const qb = makeQueryBuilder(fakeDb);
      const result = await qb.table('items').insert([{ a: 1 }, { a: 2, b: 'x' }, { a: 3 }]);
      assert.deepEqual(result.map(r => r.a), [1, 2, 3]);
      assert.equal(result[1].b, 'x');
      assert.equal(result.affectedRows, 3);
    });

    it('hash wrapper marks value for bcrypt', async () => {
      await qb.table('users').insert({ password: hash('secret') });
      const call = db.captured.find(c => c.method === 'insert' && c.table === 'users');
      assert.ok(call);
      assert.notEqual(call.data.password, 'secret');
      assert.ok(String(call.data.password).startsWith('$2'));
    });

    it('skips rehashing for existing bcrypt hashes', async () => {
      const existingHash = '$2b$12$e8k8h9vQ5tZ7wY3x1u0oPeJnD4gH7kL9mN2pQ4rS6tU8vW0xY2zA.';
      await qb.table('users').insert({ password: hash(existingHash) });
      const call = db.captured.find(c => c.method === 'insert' && c.table === 'users');
      assert.equal(call.data.password, existingHash);
    });
  });

  describe('UPDATE', () => {
    it('update with builder where', async () => {
      await qb.table('users').where({ id: 1 }).update({ name: 'Tarou' });
      const call = db.captured.find(c => c.method === 'query' && c.sql.includes('UPDATE'));
      assert.ok(call);
      assert.ok(call.sql.includes('SET `name` = ?'));
      assert.ok(call.sql.includes('WHERE'));
    });

    it('update with table alias', async () => {
      await qb.table('users as u').where({ 'u.id': 1 }).update({ name: 'Tarou' });
      const call = db.captured[db.captured.length - 1];
      assert.ok(call.sql.startsWith('UPDATE `users` AS `u` SET'));
    });

    it('update with orderBy and limit', async () => {
      await qb.table('users').where({ status: 'pending' }).orderBy('created_at', 'ASC').limit(5).update({ status: 'processing' });
      const call = db.captured[db.captured.length - 1];
      assert.ok(call.sql.includes('ORDER BY `created_at` ASC LIMIT 5'));
    });

    it('update with orderBy without limit throws instead of silently dropping orderBy', async () => {
      await assert.rejects(
        () => qb.table('users').where({ status: 'pending' }).orderBy('created_at', 'ASC').update({ status: 'processing' }),
        (err) => err.isDiagnostic && /order by without limit/.test(err.message)
      );
      assert.ok(!db.captured.some(c => c.sql?.includes('UPDATE')));
    });

    it('update with external where containing null generates IS NULL', async () => {
      await qb.table('users').update({ status: 'archived' }, { deleted_at: null });
      const call = db.captured[db.captured.length - 1];
      assert.ok(call.sql.includes('WHERE `deleted_at` IS NULL'));
      assert.deepEqual(call.params, ['archived']);
    });
  });

  describe('DELETE', () => {
    it('delete with where clause', async () => {
      await qb.table('users').where({ id: 1 }).delete();
      const call = db.captured.find(c => c.method === 'query' && c.sql.includes('DELETE'));
      assert.ok(call);
      assert.ok(call.sql.includes('WHERE'));
      assert.equal(call.sql, 'DELETE FROM `users` WHERE `id` = ?');
    });

    it('delete with orderBy and limit', async () => {
      await qb.table('logs').where({ level: 'debug' }).orderBy('timestamp', 'ASC').limit(10).delete();
      const call = db.captured[db.captured.length - 1];
      assert.ok(call.sql.includes('ORDER BY `timestamp` ASC LIMIT 10'));
    });

    it('delete with orderBy without limit throws instead of silently dropping orderBy', async () => {
      await assert.rejects(
        () => qb.table('logs').where({ level: 'debug' }).orderBy('timestamp', 'ASC').delete(),
        (err) => err.isDiagnostic && /order by without limit/.test(err.message)
      );
      assert.ok(!db.captured.some(c => c.sql?.includes('DELETE')));
    });

    it('delete with table alias', async () => {
      await qb.table('users as u').where({ 'u.id': 1 }).delete();
      const call = db.captured[db.captured.length - 1];
      assert.equal(call.sql, 'DELETE `u` FROM `users` AS `u` WHERE `u`.`id` = ?');
    });

    it('delete with external where containing null generates IS NULL', async () => {
      await qb.table('users').delete({ deleted_at: null });
      const call = db.captured[db.captured.length - 1];
      assert.equal(call.sql, 'DELETE FROM `users` WHERE `deleted_at` IS NULL');
      assert.deepEqual(call.params, []);
    });

    it('delete without where throws', async () => {
      await assert.rejects(() => qb.table('users').delete());
    });
  });

  describe('first', () => {
    it('returns first row or null', async () => {
      db._queryResult = [{ id: 1, name: 'Satou' }];
      const row = await qb.table('users').first();
      assert.deepEqual(row, { id: 1, name: 'Satou' });
    });

    it('returns null when no rows', async () => {
      db._queryResult = [];
      const row = await qb.table('users').first();
      assert.equal(row, null);
    });
  });

  describe('count', () => {
    it('generates COUNT query', async () => {
      db._queryResult = [{ cnt: 5 }];
      const count = await qb.table('users').count();
      assert.equal(count, 5);
      const call = db.captured.at(-1);
      assert.ok(call.sql.includes('COUNT(*)'));
    });

    it('returns 0 when no results', async () => {
      db._queryResult = [];
      const count = await qb.table('users').count();
      assert.equal(count, 0);
    });

    it('generates distinct count query', async () => {
      db._queryResult = [{ cnt: 3 }];
      const count = await qb.table('track_artists').distinct().count('artist_id');
      assert.equal(count, 3);
      const call = db.captured.at(-1);
      assert.equal(call.sql, 'SELECT COUNT(DISTINCT `artist_id`) as cnt FROM `track_artists`');
    });
  });

  describe('exists and doesntExist', () => {
    it('generates SELECT 1 with LIMIT 1 query', async () => {
      db._queryResult = [{ exist_check: 1 }];
      const exists = await qb.table('users').where('status', 'active').exists();
      assert.equal(exists, true);
      const call = db.captured.at(-1);
      assert.equal(call.sql, 'SELECT 1 as exist_check FROM `users` WHERE `status` = ? LIMIT 1');
      assert.deepEqual(call.params, ['active']);
    });

    it('returns false when no matching rows', async () => {
      db._queryResult = [];
      const exists = await qb.table('users').where('status', 'inactive').exists();
      assert.equal(exists, false);
    });

    it('clears order by when checking existence', async () => {
      db._queryResult = [{ exist_check: 1 }];
      await qb.table('users').orderBy('created_at', 'DESC').exists();
      const call = db.captured.at(-1);
      assert.ok(!call.sql.includes('ORDER BY'));
      assert.ok(call.sql.includes('LIMIT 1'));
    });

    it('works with groupBy and returns boolean', async () => {
      db._queryResult = [{ exist_check: 1 }];
      const exists = await qb.table('users').groupBy('role').exists();
      assert.equal(exists, true);
      const call = db.captured.at(-1);
      assert.ok(call.sql.includes('GROUP BY `role`'));
      assert.ok(call.sql.includes('LIMIT 1'));
    });

    it('doesntExist returns inverse of exists', async () => {
      db._queryResult = [];
      const notFound = await qb.table('users').where('id', 999).doesntExist();
      assert.equal(notFound, true);

      db._queryResult = [{ exist_check: 1 }];
      const found = await qb.table('users').where('id', 1).doesntExist();
      assert.equal(found, false);
    });
  });

  describe('pluck', () => {
    it('generates pluck query', async () => {
      db._queryResult = [{ value: 'a@b.c' }, { value: 'd@e.f' }];
      const result = await qb.table('users').pluck('email');
      assert.deepEqual(result, ['a@b.c', 'd@e.f']);
      const call = db.captured.at(-1);
      assert.ok(call.sql.includes('`email` AS value'));
      assert.equal(call.sql, 'SELECT `email` AS value FROM `users`');
    });

    it('generates distinct pluck query', async () => {
      db._queryResult = [{ value: 7 }, { value: 23 }];
      const result = await qb.table('track_artists')
        .whereIn('track_id', [10, 20])
        .distinct('artist_id')
        .pluck('artist_id');
      assert.deepEqual(result, [7, 23]);
      const call = db.captured.at(-1);
      assert.equal(call.sql, 'SELECT DISTINCT `artist_id` AS value FROM `track_artists` WHERE `track_id` IN (?, ?)');
      assert.deepEqual(call.params, [10, 20]);
    });

    it('restores select state if execution fails', async () => {
      const q = qb.table('users').select('id', 'name');
      const badDb = {
        async query() {
          throw new Error('database failure');
        }
      };
      q.db = badDb;
      await assert.rejects(() => q.pluck('email'), /database failure/);
      assert.equal(q.toSql(), 'SELECT `id`, `name` FROM `users`');
    });
  });

  describe('latest', () => {
    it('with count returns array of that length', async () => {
      db._queryResult = [{ id: 3 }, { id: 2 }, { id: 1 }];
      const rows = await qb.table('posts').latest(3);
      assert.deepEqual(rows, [{ id: 3 }, { id: 2 }, { id: 1 }]);
      const call = db.captured.at(-1);
      assert.ok(call.sql.includes('ORDER BY `created_at` DESC'), 'must order by created_at desc by default');
      assert.ok(call.sql.includes('LIMIT 3'), 'must apply limit=count');
    });

    it('with custom column orders by that column', async () => {
      db._queryResult = [{ id: 1 }];
      await qb.table('posts').latest(5, 'published_at');
      const call = db.captured.at(-1);
      assert.ok(call.sql.includes('ORDER BY `published_at` DESC'), 'must order by the custom column desc');
      assert.ok(call.sql.includes('LIMIT 5'));
    });

    it('with no count returns a single row (or null)', async () => {
      db._queryResult = [{ id: 7, title: 'newest' }];
      const row = await qb.table('posts').latest();
      assert.deepEqual(row, { id: 7, title: 'newest' });
      const call = db.captured.at(-1);
      assert.ok(call.sql.includes('ORDER BY `created_at` DESC'));
      assert.ok(/\bLIMIT 1\b/.test(call.sql), 'must apply limit=1 when no count given');
    });

    it('returns null when no rows and no count', async () => {
      db._queryResult = [];
      const row = await qb.table('posts').latest();
      assert.equal(row, null);
    });

    it('returns empty array when count given and no rows', async () => {
      db._queryResult = [];
      const rows = await qb.table('posts').latest(10);
      assert.deepEqual(rows, []);
    });

    it('rejects non positive count by not applying limit', async () => {
      db._queryResult = [];
      await qb.table('posts').latest(0);
      const call = db.captured.at(-1);
      assert.ok(!/\bLIMIT\b/.test(call.sql), 'zero count must not add LIMIT');
    });

    it('does not override a previously set limit', async () => {
      db._queryResult = [];
      await qb.table('posts').limit(20).latest(5);
      const call = db.captured.at(-1);
      assert.ok(call.sql.includes('LIMIT 5'), 'latest(count) must win over prior limit()');
    });

    it('does not mutate the original query builder instance', async () => {
      db._queryResult = [{ id: 10 }];
      const query = qb.table('posts').where('status', 'published');
      await query.latest();
      assert.equal(query.toSql(), 'SELECT * FROM `posts` WHERE `status` = ?');
      await query.latest(5);
      assert.equal(query.toSql(), 'SELECT * FROM `posts` WHERE `status` = ?');
    });
  });

  describe('joins', () => {
    it('inner join with 3 arguments defaults operator to =', async () => {
      await qb.table('tracks').join('genres', 'tracks.genre_id', 'genres.id').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('INNER JOIN `genres` ON `tracks`.`genre_id` = `genres`.`id`'));
    });

    it('inner join with 4 arguments', async () => {
      await qb.table('tracks').join('genres', 'tracks.genre_id', '=', 'genres.id').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('INNER JOIN `genres` ON `tracks`.`genre_id` = `genres`.`id`'));
    });

    it('leftJoin with multiple chained joins and select qualification', async () => {
      await qb.table('tracks')
        .leftJoin('track_artists', 'tracks.id', '=', 'track_artists.track_id')
        .leftJoin('artists', 'track_artists.artist_id', '=', 'artists.id')
        .select('tracks.*')
        .orderBy('artists.name', 'ASC')
        .get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('SELECT `tracks`.* FROM `tracks` LEFT JOIN `track_artists` ON `tracks`.`id` = `track_artists`.`track_id` LEFT JOIN `artists` ON `track_artists`.`artist_id` = `artists`.`id` ORDER BY `artists`.`name` ASC'));
    });

    it('rightJoin', async () => {
      await qb.table('orders').rightJoin('users', 'orders.user_id', '=', 'users.id').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('RIGHT JOIN `users` ON `orders`.`user_id` = `users`.`id`'));
    });

    it('crossJoin', async () => {
      await qb.table('sizes').crossJoin('colors').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('CROSS JOIN `colors`'));
    });

    it('joinRaw with bindings', async () => {
      await qb.table('users')
        .joinRaw('LEFT JOIN contacts ON contacts.user_id = users.id AND contacts.status = ?', ['active'])
        .where('users.role', 'admin')
        .get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('LEFT JOIN contacts ON contacts.user_id = users.id AND contacts.status = ?'));
      assert.deepEqual(last.params, ['active', 'admin']);
    });

    it('escapes table aliases in join clause', async () => {
      await qb.table('tracks').leftJoin('artists as a', 'tracks.artist_id', '=', 'a.id').get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('LEFT JOIN `artists` AS `a` ON `tracks`.`artist_id` = `a`.`id`'));
    });

    it('count() includes join clauses', async () => {
      db._queryResult = [{ cnt: 12 }];
      const total = await qb.table('tracks')
        .leftJoin('genres', 'tracks.genre_id', '=', 'genres.id')
        .where('genres.name', 'rock')
        .count();
      assert.equal(total, 12);
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('SELECT COUNT(*) as cnt FROM `tracks` LEFT JOIN `genres` ON `tracks`.`genre_id` = `genres`.`id` WHERE `genres`.`name` = ?'));
      assert.deepEqual(last.params, ['rock']);
    });
  });

  describe('aggregates', () => {
    it('sum calculates column sum and handles joins and qualified columns', async () => {
      db._queryResult = [{ val: 420 }];
      const total = await qb.table('track_interactions')
        .join('tracks', 'track_interactions.track_id', '=', 'tracks.id')
        .where('track_interactions.user_id', 1)
        .where('track_interactions.type', 'like')
        .sum('tracks.duration');
      assert.equal(total, 420);
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('SELECT SUM(`tracks`.`duration`) as val FROM `track_interactions` INNER JOIN `tracks` ON `track_interactions`.`track_id` = `tracks`.`id` WHERE `track_interactions`.`user_id` = ? AND `track_interactions`.`type` = ?'));
      assert.deepEqual(last.params, [1, 'like']);
    });

    it('sum returns 0 when result is null', async () => {
      db._queryResult = [{ val: null }];
      const total = await qb.table('tracks').where('id', 999).sum('duration');
      assert.equal(total, 0);
    });

    it('avg calculates column average and returns null when empty', async () => {
      db._queryResult = [{ val: 185.5 }];
      const average = await qb.table('tracks').avg('duration');
      assert.equal(average, 185.5);

      db._queryResult = [{ val: null }];
      const emptyAvg = await qb.table('tracks').where('id', 999).avg('duration');
      assert.equal(emptyAvg, null);
    });

    it('min and max return extreme values', async () => {
      db._queryResult = [{ val: 60 }];
      const min = await qb.table('tracks').min('duration');
      assert.equal(min, 60);

      db._queryResult = [{ val: 360 }];
      const max = await qb.table('tracks').max('duration');
      assert.equal(max, 360);
    });
  });

  describe('closure callbacks and logical grouping', () => {
    it('where closure generates nested grouped conditions', async () => {
      await qb.table('users')
        .where('active', 1)
        .where(q => {
          q.where('role', 'admin').orWhere('role', 'superadmin');
        })
        .get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('WHERE `active` = ? AND (`role` = ? OR `role` = ?)'), last.sql);
      assert.deepEqual(last.params, [1, 'admin', 'superadmin']);
    });

    it('orWhere with closure', async () => {
      await qb.table('users')
        .where('tenant_id', 5)
        .orWhere(q => {
          q.where('role', 'global_admin').where('verified', 1);
        })
        .get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('WHERE `tenant_id` = ? OR (`role` = ? AND `verified` = ?)'));
      assert.deepEqual(last.params, [5, 'global_admin', 1]);
    });

    it('whereNot with closure wraps in NOT ()', async () => {
      await qb.table('users')
        .where('active', 1)
        .whereNot(q => {
          q.where('role', 'banned').orWhere('status', 'suspended');
        })
        .get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('WHERE `active` = ? AND NOT (`role` = ? OR `status` = ?)'), last.sql);
      assert.deepEqual(last.params, [1, 'banned', 'suspended']);
    });

    it('preserves call order for interleaved where and orWhere', async () => {
      await qb.table('users')
        .where('a', 1)
        .orWhere('b', 2)
        .where('c', 3)
        .get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('WHERE `a` = ? OR `b` = ? AND `c` = ?'), last.sql);
      assert.deepEqual(last.params, [1, 2, 3]);
    });

    it('whereIn with subquery closure generates IN (SELECT ...)', async () => {
      await qb.table('users')
        .whereIn('id', q => {
          q.from('orders').select('user_id').where('status', 'paid');
        })
        .get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('WHERE `id` IN (SELECT `user_id` FROM `orders` WHERE `status` = ?)'));
      assert.deepEqual(last.params, ['paid']);
    });

    it('whereNotIn with subquery closure', async () => {
      await qb.table('users')
        .whereNotIn('id', q => {
          q.from('banned_users').select('user_id');
        })
        .get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('WHERE `id` NOT IN (SELECT `user_id` FROM `banned_users`)'));
      assert.deepEqual(last.params, []);
    });

    it('whereExists and whereNotExists generate EXISTS / NOT EXISTS clauses', async () => {
      await qb.table('users')
        .whereExists(q => {
          q.from('orders').whereColumn('orders.user_id', 'users.id').where('orders.total', '>', 100);
        })
        .whereNotExists(q => {
          q.from('refunds').whereColumn('refunds.user_id', 'users.id');
        })
        .get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('WHERE EXISTS (SELECT `orders`.* FROM `orders` WHERE `orders`.`user_id` = `users`.`id` AND `orders`.`total` > ?) AND NOT EXISTS (SELECT `refunds`.* FROM `refunds` WHERE `refunds`.`user_id` = `users`.`id`)'));
      assert.deepEqual(last.params, [100]);
    });

    it('join with closure callback supporting complex ON and WHERE clauses', async () => {
      await qb.table('users')
        .join('contacts', j => {
          j.on('users.id', '=', 'contacts.user_id')
            .where('contacts.primary', '=', 1)
            .whereNull('contacts.deleted_at')
            .orWhereNull('contacts.archived_at')
            .orWhereNotNull('contacts.verified_at');
        })
        .get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('INNER JOIN `contacts` ON `users`.`id` = `contacts`.`user_id` AND `contacts`.`primary` = ? AND `contacts`.`deleted_at` IS NULL OR `contacts`.`archived_at` IS NULL OR `contacts`.`verified_at` IS NOT NULL'));
      assert.deepEqual(last.params, [1]);
    });

    it('when and unless execute conditionally', async () => {
      let filterRole = 'admin';
      let sortDir = null;

      await qb.table('users')
        .when(filterRole, (q, val) => q.where('role', val))
        .when(sortDir, (q, val) => q.orderBy('id', val), q => q.orderBy('created_at', 'DESC'))
        .unless(sortDir, q => q.limit(10))
        .get();

      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('WHERE `role` = ? ORDER BY `created_at` DESC LIMIT 10'));
      assert.deepEqual(last.params, ['admin']);
    });

    it('selectSub compiles scalar subquery', async () => {
      await qb.table('users')
        .select('id', 'name')
        .selectSub(q => {
          q.from('orders').selectRaw('COUNT(*)').whereColumn('orders.user_id', 'users.id');
        }, 'orders_count')
        .get();

      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('SELECT `id`, `name`, (SELECT COUNT(*) FROM `orders` WHERE `orders`.`user_id` = `users`.`id`) AS `orders_count` FROM `users`'));
    });

    it('selectSub throws DiagnosticError with actionable tip on invalid argument', () => {
      assert.throws(
        () => qb.table('users').selectSub(null, 'sub'),
        (err) => err.tip && err.tip.includes("selectRaw('COUNT(*)')")
      );
    });

    it('increment compiles UPDATE SET column = column + ? with where clause and extra columns', async () => {
      await qb.table('users')
        .where('id', 42)
        .increment('total_listens', 3, { updated_at: '2026-09-14' });

      const last = db.captured.at(-1);
      assert.equal(last.sql, 'UPDATE `users` SET `total_listens` = `total_listens` + ?, `updated_at` = ? WHERE `id` = ?');
      assert.deepEqual(last.params, [3, '2026-09-14', 42]);
    });

    it('decrement compiles UPDATE SET column = column - ? with default amount', async () => {
      await qb.table('users')
        .where('id', 7)
        .decrement('credits');

      const last = db.captured.at(-1);
      assert.equal(last.sql, 'UPDATE `users` SET `credits` = `credits` - ? WHERE `id` = ?');
      assert.deepEqual(last.params, [1, 7]);
    });

    it('increment with orderBy and limit', async () => {
      await qb.table('users').where('status', 'active').orderBy('id', 'ASC').limit(3).increment('score', 10);
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('ORDER BY `id` ASC LIMIT 3'));
    });

    it('decrement with orderBy and limit', async () => {
      await qb.table('users').where('status', 'active').orderBy('id', 'ASC').limit(3).decrement('score', 5);
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('ORDER BY `id` ASC LIMIT 3'));
    });

    it('whereRaw and orWhereRaw compile raw expressions with bindings', async () => {
      await qb.table('users')
        .where('status', 'active')
        .whereRaw('YEAR(created_at) = ?', [2026])
        .orWhereRaw('score > ?', [100])
        .get();

      const last = db.captured.at(-1);
      assert.equal(last.sql, 'SELECT * FROM `users` WHERE `status` = ? AND YEAR(created_at) = ? OR score > ?');
      assert.deepEqual(last.params, ['active', 2026, 100]);
    });

    it('havingRaw and orHavingRaw compile raw expressions with bindings', async () => {
      await qb.table('orders')
        .groupBy('user_id')
        .havingRaw('COUNT(*) > ?', [5])
        .orHavingRaw('SUM(total) >= ?', [1000])
        .get();

      const last = db.captured.at(-1);
      assert.equal(last.sql, 'SELECT * FROM `orders` GROUP BY `user_id` HAVING COUNT(*) > ? OR SUM(total) >= ?');
      assert.deepEqual(last.params, [5, 1000]);
    });

    it('having and orHaving validate operators against allowed set', async () => {
      assert.throws(
        () => qb.table('orders').groupBy('user_id').having('total', '>', 50).orHaving('count', 'INVALID_OP', 10),
        (err) => err.isDiagnostic && /unknown operator/.test(err.message)
      );

      await qb.table('orders')
        .groupBy('user_id')
        .having('total', '>', 50)
        .orHaving('count', '>=', 10)
        .get();

      const last = db.captured.at(-1);
      assert.equal(last.sql, 'SELECT * FROM `orders` GROUP BY `user_id` HAVING `total` > ? OR `count` >= ?');
      assert.deepEqual(last.params, [50, 10]);
    });

    it('compiles having null comparisons to IS NULL and IS NOT NULL without binds', async () => {
      await qb.table('orders').groupBy('user_id').having('total', null).get();
      let last = db.captured.at(-1);
      assert.equal(last.sql, 'SELECT * FROM `orders` GROUP BY `user_id` HAVING `total` IS NULL');
      assert.deepEqual(last.params, []);

      await qb.table('orders').groupBy('user_id').having('total', '!=', null).get();
      last = db.captured.at(-1);
      assert.equal(last.sql, 'SELECT * FROM `orders` GROUP BY `user_id` HAVING `total` IS NOT NULL');
      assert.deepEqual(last.params, []);
    });

    it('orderByRaw compiles raw sort expressions with bindings', async () => {
      await qb.table('items')
        .orderByRaw('FIELD(status, ?, ?) DESC', ['urgent', 'normal'])
        .get();

      const last = db.captured.at(-1);
      assert.equal(last.sql, 'SELECT * FROM `items` ORDER BY FIELD(status, ?, ?) DESC');
      assert.deepEqual(last.params, ['urgent', 'normal']);
    });

    it('clone produces an isolated copy of query state', async () => {
      const base = qb.table('users').where('active', 1);
      const copy = base.clone().where('role', 'admin');

      await base.get();
      const baseCaptured = db.captured.at(-1);
      assert.equal(baseCaptured.sql, 'SELECT * FROM `users` WHERE `active` = ?');
      assert.deepEqual(baseCaptured.params, [1]);

      await copy.get();
      const copyCaptured = db.captured.at(-1);
      assert.equal(copyCaptured.sql, 'SELECT * FROM `users` WHERE `active` = ? AND `role` = ?');
      assert.deepEqual(copyCaptured.params, [1, 'admin']);
    });

    it('sanitizes structural clauses against sql injection', async () => {
      await qb.table('users')
        .groupBy('role; DROP TABLE users;')
        .orderBy('name; SELECT * FROM passwords', 'DESC')
        .limit('10; DROP TABLE users;')
        .offset('5; DROP TABLE users;')
        .get();

      const last = db.captured.at(-1);
      assert.ok(!last.sql.includes(';'));
      assert.ok(!last.sql.includes('DROP TABLE'));
      assert.equal(last.sql, 'SELECT * FROM `users` GROUP BY `roleDROPTABLEusers` ORDER BY `nameSELECT` AS `FROM` AS `passwords` DESC LIMIT 10 OFFSET 5');
    });

    it('orderBy throws on an invalid direction instead of coercing it', () => {
      assert.throws(
        () => qb.table('users').orderBy('name', 'DESC; DROP TABLE users;'),
        (err) => err.isDiagnostic && err.for === 'TableQuery.orderBy' && err.message.includes('invalid direction')
      );
      assert.throws(
        () => qb.table('users').orderBy('name', 'sideways'),
        (err) => err.isDiagnostic && err.for === 'TableQuery.orderBy'
      );
    });

    it('returns zero affected rows on empty update data without executing query', async () => {
      const res = await qb.table('users').where('id', 1).update({});
      assert.equal(res.affectedRows, 0);
      assert.ok(!db.captured.some(c => c.sql?.includes('UPDATE')));
    });

    it('does not define shadowed table method on TableQuery prototype', () => {
      const q = qb.table('users');
      assert.equal(typeof Object.getPrototypeOf(q).table, 'undefined');
      assert.equal(q.table, 'users');
    });

    it('paginates table queries and returns Paginator instance', async () => {
      db._queryResult = [
        { id: 1, text: 'log1', _total_count: 50 },
        { id: 2, text: 'log2', _total_count: 50 }
      ];
      const paginator = await qb.table('logs').paginate(2);
      assert.equal(paginator.total, 50);
      assert.equal(paginator.perPage, 2);
      assert.equal(paginator.currentPage, 1);
      assert.equal(paginator.data.length, 2);
      assert.equal(paginator.data[0].id, 1);
      assert.equal(paginator.data[0]._total_count, undefined);
    });

    it('does not mutate query builder limit and offset during pagination', async () => {
      db._queryResult = [
        { id: 1, text: 'log1', _total_count: 50 }
      ];
      const query = qb.table('logs').where('status', 'active');
      await query.paginate(5);
      assert.equal(query.toSql(), 'SELECT * FROM `logs` WHERE `status` = ?');
    });

    it('throws on unknown where operators instead of falling back to equals', () => {
      assert.throws(
        () => qb.table('users').where('score', '===', 5),
        (err) => err.isDiagnostic && /unknown operator/.test(err.message)
      );
      assert.throws(
        () => qb.table('users').join('posts', 'users.id', '!==', 'posts.user_id'),
        (err) => err.isDiagnostic && /unknown operator/.test(err.message)
      );
    });

    it('rejects null values for non equality operators and compiles equality null to IS NULL', async () => {
      assert.throws(
        () => qb.table('users').where('score', '>', null),
        (err) => err.isDiagnostic && /cannot be used with null/.test(err.message)
      );

      await qb.table('users').where('score', null).get();
      const last = db.captured.at(-1);
      assert.ok(last.sql.includes('`score` IS NULL'));

      db.captured.length = 0;
      await qb.table('users').where('score', '!=', null).get();
      assert.ok(db.captured.at(-1).sql.includes('`score` IS NOT NULL'));
    });

    it('validates increment and decrement amounts like limit', async () => {
      await assert.rejects(
        () => qb.table('users').where('id', 1).increment('score', NaN),
        (err) => err.isDiagnostic && /finite number/.test(err.message)
      );
      await assert.rejects(
        () => qb.table('users').where('id', 1).decrement('score', 'abc'),
        (err) => err.isDiagnostic && /finite number/.test(err.message)
      );
      await assert.rejects(
        () => qb.table('users').where('id', 1).increment('score', null),
        (err) => err.isDiagnostic && /finite number/.test(err.message)
      );

      await qb.table('users').where('id', 1).increment('score', '5');
      const updated = db.captured.at(-1);
      assert.deepEqual(updated.params, [5, 1]);
    });

    it('rejects offset and bare order by on mutations', async () => {
      await assert.rejects(
        () => qb.table('users').where('id', 1).offset(2).update({ name: 'x' }),
        (err) => err.isDiagnostic && /offset/.test(err.message)
      );
      await assert.rejects(
        () => qb.table('users').where('id', 1).orderBy('id').delete(),
        (err) => err.isDiagnostic && /order by without limit/.test(err.message)
      );
    });

    it('inserts one default values row per empty object in a batch', async () => {
      db._queryResult = { affectedRows: 1, insertId: 9 };
      const res = await qb.table('users').insert([{}, {}]);
      const inserts = db.captured.filter(c => c.method === 'query');
      assert.equal(inserts.length, 2);
      assert.equal(res.affectedRows, 2);
    });

    it('chunks batch inserts by param budget', async () => {
      db._queryResult = { affectedRows: 500, insertId: 1 };
      const rows = Array.from({ length: 501 }, (_, i) => ({ name: `user${i}` }));
      await qb.table('users').insert(rows);
      const inserts = db.captured.filter(c => c.method === 'query');
      assert.equal(inserts.length, 2);
      assert.equal(inserts[0].params.length, 500);
      assert.equal(inserts[1].params.length, 1);
    });

    it('wraps multi chunk batch inserts in one transaction', async () => {
      let txStarted = 0;
      let queryCalls = 0;
      db.transaction = async (fn) => {
        txStarted++;
        return fn();
      };
      db.query = async () => {
        queryCalls++;
        if (queryCalls === 2) throw new Error('chunk2 boom');
        return { affectedRows: 500, changedRows: 500, insertId: 1 };
      };

      const rows = Array.from({ length: 501 }, (_, i) => ({ name: `user${i}` }));
      await assert.rejects(() => qb.table('users').insert(rows), /chunk2 boom/);
      assert.equal(txStarted, 1);
    });
  });

  describe('query batcher redistribution and cloning', () => {
    it('falls back to individual queries when db equality differs from string equality', async () => {
      const batcher = new QueryBatcher();
      const calls = [];
      const fakeDb = {
        async query(sql, params) {
          calls.push({ sql, params });
          if (sql.includes(' IN ')) return [{ code: 'abc' }];
          if (params[0] === 'ABC') return [{ code: 'abc' }];
          return [];
        }
      };
      const p1 = batcher.tryDefer('SELECT * FROM `items` WHERE `code` = ?', ['ABC'], fakeDb);
      const p2 = batcher.tryDefer('SELECT * FROM `items` WHERE `code` = ?', ['other'], fakeDb);
      const [rows1, rows2] = await Promise.all([p1, p2]);
      assert.deepEqual(rows1, [{ code: 'abc' }]);
      assert.deepEqual(rows2, []);
      assert.ok(calls.length > 1);
    });

    it('falls back for integer padding mismatches', async () => {
      const batcher = new QueryBatcher();
      const fakeDb = {
        async query(sql, params) {
          if (sql.includes(' IN ')) return [{ id: 1 }];
          if (params[0] === '001') return [{ id: 1 }];
          return [];
        }
      };
      const p1 = batcher.tryDefer('SELECT * FROM `items` WHERE `id` = ?', ['001'], fakeDb);
      const p2 = batcher.tryDefer('SELECT * FROM `items` WHERE `id` = ?', ['x'], fakeDb);
      const [rows1, rows2] = await Promise.all([p1, p2]);
      assert.deepEqual(rows1, [{ id: 1 }]);
      assert.deepEqual(rows2, []);
    });

    it('falls back when digit string and exponent number callers collide numerically', async () => {
      const batcher = new QueryBatcher();
      const fakeDb = {
        async query(sql, params) {
          if (sql.includes(' IN ')) return [{ id: 1e21 }];
          return [{ id: 1e21 }];
        }
      };
      const p1 = batcher.tryDefer('SELECT * FROM `items` WHERE `id` = ?', ['1000000000000000000000'], fakeDb);
      const p2 = batcher.tryDefer('SELECT * FROM `items` WHERE `id` = ?', [1e21], fakeDb);
      const [rows1, rows2] = await Promise.all([p1, p2]);
      assert.equal(rows1.length, 1);
      assert.equal(rows1[0].id, 1e21);
      assert.equal(rows2.length, 1);
      assert.equal(rows2[0].id, 1e21);
    });

    it('clones rows per caller so duplicate callers do not share row objects', async () => {
      const batcher = new QueryBatcher();
      const fakeDb = {
        async query(sql, params) {
          return params.map(id => ({ id, name: `user${id}` }));
        }
      };
      const [r1, r2, r3] = await Promise.all([
        batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb),
        batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [1], fakeDb),
        batcher.tryDefer('SELECT * FROM `users` WHERE `id` = ?', [2], fakeDb)
      ]);
      assert.notEqual(r1[0], r2[0]);
      r1[0].name = 'mutated';
      assert.equal(r2[0].name, 'user1');
      assert.equal(r3[0].name, 'user2');
    });
  });
});

describe('QueryBuilder sqlite batch inserts and having', { skip: !hasSqlite ? 'sqlite requires node:sqlite' : false }, () => {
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

  it('expands having IN and BETWEEN and rejects having on mutations', async () => {
    await db.query('CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER, total INTEGER)');
    await db.query('INSERT INTO orders (user_id, total) VALUES (1, 10), (1, 20), (2, 5)');
    const inRows = await db.table('orders').select('user_id').groupBy('user_id').having('user_id', 'IN', [1]).get();
    assert.equal(inRows.length, 1);
    assert.equal(inRows[0].user_id, 1);
    const betweenRows = await db.table('orders').select('user_id').groupBy('user_id').having('user_id', 'BETWEEN', [2, 3]).get();
    assert.equal(betweenRows.length, 1);
    assert.equal(betweenRows[0].user_id, 2);
    await assert.rejects(
      db.table('orders').where('user_id', 1).having('user_id', '>', 0).update({ total: 0 }),
      /having\(\) cannot be used on update/
    );
    await assert.rejects(
      db.table('orders').where('user_id', 1).having('user_id', '>', 0).delete(),
      /having\(\) cannot be used on delete/
    );
    const untouched = await db.table('orders').selectRaw('COUNT(*) as cnt').get();
    assert.equal(untouched[0].cnt, 3);
  });

  it('batch insert omits missing keys instead of null filling past defaults', async () => {
    await db.query("CREATE TABLE widgets (id INTEGER PRIMARY KEY, a INTEGER, b TEXT DEFAULT 'dflt')");
    await db.table('widgets').insert([{ a: 1, b: 'x' }, { a: 2 }]);
    const rows = await db.table('widgets').orderBy('a').get();
    assert.equal(rows[0].b, 'x');
    assert.equal(rows[1].b, 'dflt');
  });

  it('reports the first input row insert id for heterogeneous batch inserts', async () => {
    await db.query('CREATE TABLE reorder_items (id INTEGER PRIMARY KEY AUTOINCREMENT, a INTEGER, b TEXT)');
    const result = await db.table('reorder_items').insert([{ a: 1 }, { a: 2, b: 'x' }, { a: 3 }]);
    assert.equal(result.affectedRows, 3);
    const firstInputRow = await db.table('reorder_items').where('a', 1).first();
    assert.equal(result.insertId, firstInputRow.id);
    const all = await db.table('reorder_items').orderBy('id').get();
    assert.deepEqual(all.map(r => r.a), [1, 3, 2]);
  });
});