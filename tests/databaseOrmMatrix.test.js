/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Config from '../core/support/Config.js';
import DB from '../core/database/Database.js';
import Model from '../core/database/Model.js';
import makeSchema, { Schema } from '../core/database/Schema.js';
import DatabaseSessionDriver from '../core/session/DatabaseSessionDriver.js';
import MySqlGrammar from '../core/database/MySqlGrammar.js';
import SqliteGrammar from '../core/database/SqliteGrammar.js';
import PostgreSqlGrammar from '../core/database/PostgreSqlGrammar.js';
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';
import { getActiveApp, setActiveApp, clearActiveApp, getModelState } from './_internals.js';

const require = createRequire(import.meta.url);
const hasSqlite = (() => {
  try {
    const s = require('node:sqlite');
    return Boolean(s && s.DatabaseSync);
  } catch {
    return false;
  }
})();

describe('database and orm multi engine matrix', () => {
  describe('query compilation and join clauses across engines', () => {
    const grammars = [
      { name: 'mysql', grammar: new MySqlGrammar() },
      { name: 'sqlite', grammar: new SqliteGrammar() },
      { name: 'pgsql', grammar: new PostgreSqlGrammar() }
    ];

    for (const { name, grammar } of grammars) {
      it(`compiles inner joins, left joins and cross joins (${name})`, () => {
        const db = new DB({ driver: name, name: 'test_db' });
        const q = db.table('users')
          .select('users.id', 'users.name', 'posts.title', 'profiles.avatar')
          .join('posts', 'users.id', '=', 'posts.user_id')
          .leftJoin('profiles', 'users.id', '=', 'profiles.user_id')
          .crossJoin('roles')
          .where('users.status', '=', 'active')
          .where('posts.published', '=', 1)
          .orderBy('posts.created_at', 'desc')
          .limit(10)
          .offset(20);

        const sql = q.toSql();
        assert.ok(sql.includes('FROM'), 'must include from clause');
        assert.ok(sql.includes('JOIN'), 'must include join clause');
        assert.ok(sql.includes('LEFT JOIN'), 'must include left join clause');
        assert.ok(sql.includes('CROSS JOIN'), 'must include cross join clause');
        assert.ok(sql.includes('WHERE'), 'must include where clause');
        assert.ok(sql.includes('ORDER BY'), 'must include order by clause');
        assert.ok(sql.includes('LIMIT 10 OFFSET 20'), 'must include pagination');

        if (name === 'pgsql') {
          assert.ok(sql.includes('"users"'), 'pgsql must use double quotes');
          assert.ok(sql.includes('$1') && sql.includes('$2'), 'pgsql must use positional placeholders');
          assert.ok(!sql.includes('?'), 'pgsql must convert question mark placeholders');
        } else {
          assert.ok(sql.includes('`users`'), `${name} must use backticks`);
          assert.ok(sql.includes('?'), `${name} must use question mark placeholders`);
          assert.ok(!sql.includes('$1'), `${name} must not contain postgres placeholders`);
        }
      });

      it(`compiles aliased table joins (${name})`, () => {
        const db = new DB({ driver: name, name: 'test_db' });
        const q = db.table('users as u')
          .select('u.id', 'p.title')
          .join('posts as p', 'u.id', '=', 'p.user_id')
          .where('p.views', '>', 100);

        const sql = q.toSql();
        assert.ok(sql.includes('WHERE'), 'must include where');
      });

      it(`compiles group by, having and aggregates (${name})`, () => {
        const db = new DB({ driver: name, name: 'test_db' });
        const q = db.table('orders')
          .select('user_id')
          .groupBy('user_id')
          .having('user_id', '>', 5);

        const sql = q.toSql();
        assert.ok(sql.includes('GROUP BY'), 'must include group by');
        assert.ok(sql.includes('HAVING'), 'must include having');
      });
    }
  });

  describe('sqlite live execution of schema and orm operations', { skip: !hasSqlite ? 'sqlite requires node:sqlite' : false }, () => {
    let db;
    let schema;

    beforeEach(async () => {
      Config.register('app', { key: 'test-app-key-min-32-characters-long!!' });
      db = new DB({ driver: 'sqlite', name: ':memory:' });
      schema = makeSchema(db);

      await schema.create('users', (table) => {
        table.id();
        table.string('name');
        table.string('email').unique();
        table.string('role').defaultTo('user');
        table.boolean('is_active').defaultTo(true);
        table.timestamps();
      });

      await schema.create('posts', (table) => {
        table.id();
        table.integer('user_id').notNullable();
        table.string('title');
        table.text('content').nullable();
        table.integer('views').defaultTo(0);
        table.timestamps();
        table.foreign('user_id').references('id', 'users').onDelete('CASCADE');
      });

      await schema.create('comments', (table) => {
        table.id();
        table.integer('post_id').notNullable();
        table.string('body');
        table.timestamps();
      });
    });

    it('creates tables, inspects structure and alters columns', async () => {
      assert.equal(await schema.hasTable('users'), true);
      assert.equal(await schema.hasTable('posts'), true);
      assert.equal(await schema.hasTable('non_existent'), false);
      assert.equal(await db.hasTable('users'), true);
      assert.equal(await db.hasTable('non_existent'), false);

      assert.equal(await schema.hasColumn('users', 'email'), true);
      assert.equal(await schema.hasColumn('users', 'non_existent'), false);

      const userIndexes = await db.getTableIndexes('users');
      assert.ok(Array.isArray(userIndexes));
      assert.ok(userIndexes.some(idx => idx.primary || idx.unique || idx.columns.includes('id')));

      await schema.table('users', (table) => {
        table.string('bio').nullable();
      });

      assert.equal(await schema.hasColumn('users', 'bio'), true);
    });

    it('executes inserts, complex joins and subqueries', async () => {
      const u1 = await db.table('users').insert({ name: 'satou', email: 'satoudstrn.xyz', role: 'admin' });
      const u2 = await db.table('users').insert({ name: 'tarou', email: 'taroudstrn.xyz', role: 'user' });

      await db.table('posts').insert({ user_id: u1.insertId, title: 'hello world', views: 50 });
      await db.table('posts').insert({ user_id: u1.insertId, title: 'second post', views: 150 });
      await db.table('posts').insert({ user_id: u2.insertId, title: 'bobs post', views: 10 });

      const joinedRows = await db.table('users')
        .select('users.name', 'posts.title', 'posts.views')
        .join('posts', 'users.id', '=', 'posts.user_id')
        .where('posts.views', '>', 20)
        .orderBy('posts.views', 'desc')
        .get();

      assert.equal(joinedRows.length, 2);
      assert.equal(joinedRows[0].name, 'satou');
      assert.equal(joinedRows[0].views, 150);
      assert.equal(joinedRows[1].views, 50);

      const leftJoined = await db.table('users')
        .select('users.name', 'posts.title')
        .leftJoin('posts', 'users.id', '=', 'posts.user_id')
        .orderBy('users.id', 'asc')
        .get();

      assert.equal(leftJoined.length, 3);
    });

    it('evaluates exists and doesntExist helpers', async () => {
      assert.equal(await db.table('users').exists(), false);
      assert.equal(await db.table('users').doesntExist(), true);

      await db.table('users').insert({ name: 'carol', email: 'caroldstrn.xyz' });

      assert.equal(await db.table('users').exists(), true);
      assert.equal(await db.table('users').doesntExist(), false);
      assert.equal(await db.table('users').where('email', 'caroldstrn.xyz').exists(), true);
      assert.equal(await db.table('users').where('email', 'missingdstrn.xyz').exists(), false);
    });

    it('handles aggregates count, sum, avg, min, max', async () => {
      const u = await db.table('users').insert({ name: 'author', email: 'authordstrn.xyz' });
      await db.table('posts').insert({ user_id: u.insertId, title: 'a', views: 10 });
      await db.table('posts').insert({ user_id: u.insertId, title: 'b', views: 20 });
      await db.table('posts').insert({ user_id: u.insertId, title: 'c', views: 30 });

      assert.equal(await db.table('posts').count(), 3);
      assert.equal(Number(await db.table('posts').sum('views')), 60);
      assert.equal(Number(await db.table('posts').avg('views')), 20);
      assert.equal(Number(await db.table('posts').min('views')), 10);
      assert.equal(Number(await db.table('posts').max('views')), 30);
    });

    it('executes model crud, fillable guards and relations', async () => {
      class User extends Model {
        static tableName() { return 'users'; }
        static fillable = ['name', 'email', 'role'];

        posts() {
          return this.hasMany(Post, 'user_id');
        }
      }

      class Post extends Model {
        static tableName() { return 'posts'; }
        static fillable = ['user_id', 'title', 'content', 'views'];

        user() {
          return this.belongsTo(User, 'user_id');
        }
      }

      const prevApp = getActiveApp();
      setActiveApp({ db });

      try {
        const user = await User.create({ name: 'daiki', email: 'daiki@dstrn.xyz', role: 'admin' });
        assert.ok(user.id);
        assert.equal(user.name, 'daiki');

        await Post.create({ user_id: user.id, title: 'first post by daiki', views: 100 });
        await Post.create({ user_id: user.id, title: 'second post by daiki', views: 200 });

        const loadedUser = await User.query().with('posts').firstWhere('id', user.id);
        assert.ok(loadedUser);
        assert.equal(loadedUser.posts.length, 2);
        assert.equal(loadedUser.posts[0].title, 'first post by daiki');

        const post = await Post.query().with('user').firstWhere('id', loadedUser.posts[0].id);
        assert.ok(post);
        assert.equal(post.user.name, 'daiki');

        await user.update({ name: 'daisuke' });
        const refreshed = await User.find(user.id);
        assert.equal(refreshed.name, 'daisuke');

        await user.delete();
        assert.equal(await User.find(user.id), null);
      } finally {
        if (prevApp) setActiveApp(prevApp);
        else clearActiveApp();
      }
    });

    it('manages database session lifecycle across table operations', async () => {
      const sessionDriver = new DatabaseSessionDriver(db);
      await sessionDriver.save('sess_123', { user_id: 42, role: 'editor' }, Date.now() + 3600000);

      const parsed = await sessionDriver.find('sess_123');
      assert.ok(parsed);
      assert.equal(parsed.user_id, 42);

      await sessionDriver.destroy('sess_123');
      assert.equal(await sessionDriver.find('sess_123'), null);
    });

    it('executes transactions with nested savepoints and rollbacks', async () => {
      await db.transaction(async () => {
        await db.table('users').insert({ name: 'tx_user_1', email: 'tx1dstrn.xyz' });

        try {
          await db.transaction(async () => {
            await db.table('users').insert({ name: 'tx_user_2', email: 'tx2dstrn.xyz' });
            throw new Error('fail inner');
          });
        } catch { }

        await db.table('users').insert({ name: 'tx_user_3', email: 'tx3dstrn.xyz' });
      });

      assert.equal(await db.table('users').where('email', 'tx1dstrn.xyz').exists(), true);
      assert.equal(await db.table('users').where('email', 'tx2dstrn.xyz').exists(), false);
      assert.equal(await db.table('users').where('email', 'tx3dstrn.xyz').exists(), true);
    });
    it('executes attribute casting for boolean, integer, float, json, and datetime', async () => {
      await schema.create('settings', (table) => {
        table.id();
        table.string('name');
        table.boolean('is_enabled');
        table.integer('retry_count');
        table.float('threshold');
        table.json('metadata');
      });

      class Setting extends Model {
        static tableName() { return 'settings'; }
        static guarded = [];
        static casts = {
          is_enabled: 'boolean',
          retry_count: 'integer',
          threshold: 'float',
          metadata: 'json'
        };
      }

      const prevApp = getActiveApp();
      setActiveApp({ db });

      try {
        const item = await Setting.create({
          name: 'general',
          is_enabled: 1,
          retry_count: '5',
          threshold: '12.5',
          metadata: { theme: 'dark', tags: ['fast', 'clean'] }
        });

        assert.strictEqual(item.is_enabled, true);
        assert.strictEqual(item.retry_count, 5);
        assert.strictEqual(item.threshold, 12.5);
        assert.deepEqual(item.metadata, { theme: 'dark', tags: ['fast', 'clean'] });

        const reloaded = await Setting.find(item.id);
        assert.strictEqual(reloaded.is_enabled, true);
        assert.strictEqual(reloaded.retry_count, 5);
        assert.strictEqual(reloaded.threshold, 12.5);
        assert.deepEqual(reloaded.metadata, { theme: 'dark', tags: ['fast', 'clean'] });
      } finally {
        if (prevApp) setActiveApp(prevApp);
        else clearActiveApp();
      }
    });

    it('executes self joins and multi table chained joins', async () => {
      await schema.create('employees', (table) => {
        table.id();
        table.string('name');
        table.integer('manager_id').nullable();
      });

      const boss = await db.table('employees').insert({ name: 'satou', manager_id: null });
      await db.table('employees').insert({ name: 'tarou', manager_id: boss.insertId });
      await db.table('employees').insert({ name: 'ichiro', manager_id: boss.insertId });

      const reportRows = await db.table('employees as emp')
        .select('emp.name as employee_name', 'mgr.name as manager_name')
        .join('employees as mgr', 'emp.manager_id', '=', 'mgr.id')
        .orderBy('emp.name', 'asc')
        .get();

      assert.equal(reportRows.length, 2);
      assert.equal(reportRows[0].employee_name, 'ichiro');
      assert.equal(reportRows[0].manager_name, 'satou');
      assert.equal(reportRows[1].employee_name, 'tarou');
      assert.equal(reportRows[1].manager_name, 'satou');
    });

    it('blocks sql injection vectors in table names and column names', async () => {
      await assert.rejects(
        () => schema.create('users; DROP TABLE students; --', (table) => {
          table.id();
        }),
        /invalid table name/
      );

      await assert.rejects(
        () => db.table('; -- /* */').get(),
        /invalid table name/
      );

      await assert.rejects(
        () => schema.create('safe_table', (table) => {
          table.string('col; DROP TABLE students; --');
        }),
        /invalid column name/
      );
    });

    it('executes complex pivot relations with custom attributes and eager loading', async () => {
      await schema.create('roles', (table) => {
        table.id();
        table.string('name').unique();
        table.string('label').nullable();
      });

      await schema.create('role_user', (table) => {
        table.id();
        table.integer('user_id').notNullable();
        table.integer('role_id').notNullable();
        table.string('assigned_by').nullable();
        table.string('expires_at').nullable();
        table.timestamps();
      });

      class Role extends Model {
        static tableName() { return 'roles'; }
        static fillable = ['name', 'label'];

        users() {
          return this.belongsToMany(PivotUser, 'role_user', 'role_id', 'user_id').withPivot('assigned_by', 'expires_at');
        }
      }

      class PivotUser extends Model {
        static tableName() { return 'users'; }
        static fillable = ['name', 'email', 'role'];

        roles() {
          return this.belongsToMany(Role, 'role_user', 'user_id', 'role_id').withPivot('assigned_by', 'expires_at');
        }
      }

      const prevApp = getActiveApp();
      setActiveApp({ db });

      try {
        const admin = await Role.create({ name: 'admin', label: 'Administrator' });
        const editor = await Role.create({ name: 'editor', label: 'Editor' });
        const viewer = await Role.create({ name: 'viewer', label: 'Viewer' });

        const user = await PivotUser.create({ name: 'fumiya', email: 'fumiya@dstrn.xyz' });

        await user.roles().attach(admin.id, { assigned_by: 'system', expires_at: '2026-12-31' });
        await user.roles().attach(editor.id, { assigned_by: 'lead', expires_at: '2027-01-01' });

        const loadedUser = await PivotUser.query().with('roles').firstWhere('id', user.id);
        assert.ok(loadedUser);
        assert.equal(loadedUser.roles.length, 2);

        const loadedAdmin = loadedUser.roles.find(r => r.name === 'admin');
        const loadedEditor = loadedUser.roles.find(r => r.name === 'editor');
        assert.ok(loadedAdmin);
        assert.ok(loadedEditor);
        assert.equal(loadedAdmin.pivot.assigned_by, 'system');
        assert.equal(loadedAdmin.pivot.expires_at, '2026-12-31');
        assert.equal(loadedEditor.pivot.assigned_by, 'lead');
        assert.equal(loadedEditor.pivot.expires_at, '2027-01-01');

        const loadedRole = await Role.query().with('users').firstWhere('id', admin.id);
        assert.ok(loadedRole);
        assert.equal(loadedRole.users.length, 1);
        assert.equal(loadedRole.users[0].name, 'fumiya');
        assert.equal(loadedRole.users[0].pivot.assigned_by, 'system');

        const filteredUser = await PivotUser.query()
          .with({ roles: (q) => q.where('roles.name', '=', 'admin') })
          .firstWhere('id', user.id);
        assert.equal(filteredUser.roles.length, 1);
        assert.equal(filteredUser.roles[0].name, 'admin');

        await user.roles().sync({
          [viewer.id]: { assigned_by: 'ops', expires_at: '2028-01-01' }
        });

        const syncedUser = await PivotUser.query().with('roles').firstWhere('id', user.id);
        assert.equal(syncedUser.roles.length, 1);
        assert.equal(syncedUser.roles[0].name, 'viewer');
        assert.equal(syncedUser.roles[0].pivot.assigned_by, 'ops');

        await user.roles().detach(viewer.id);
        const detachedUser = await PivotUser.query().with('roles').firstWhere('id', user.id);
        assert.equal(detachedUser.roles.length, 0);
      } finally {
        if (prevApp) setActiveApp(prevApp);
        else clearActiveApp();
      }
    });

    it('executes updates and deletes with limit and joins via subquery', async () => {
      const u1 = await db.table('users').insert({ name: 'user_a', email: 'a@dstrn.xyz' });
      const u2 = await db.table('users').insert({ name: 'user_b', email: 'b@dstrn.xyz' });
      await db.table('posts').insert({ user_id: u1.insertId, title: 'post 1' });
      await db.table('posts').insert({ user_id: u2.insertId, title: 'post 2' });

      await db.table('users')
        .join('posts', 'users.id', '=', 'posts.user_id')
        .where('posts.title', 'post 1')
        .update({ role: 'contributor' });

      const updatedA = await db.table('users').firstWhere('email', 'a@dstrn.xyz');
      const unchangedB = await db.table('users').firstWhere('email', 'b@dstrn.xyz');
      assert.equal(updatedA.role, 'contributor');
      assert.equal(unchangedB.role, 'user');

      await db.table('users').where('role', 'user').limit(1).delete();
      assert.equal(await db.table('users').count(), 1);
    });

    it('updates updated_at timestamp when saving existing model instance', async () => {
      class User extends Model {
        static tableName() { return 'users'; }
        static fillable = ['name', 'email'];
      }

      const prevApp = getActiveApp();
      setActiveApp({ db });

      try {
        const user = await User.create({ name: 'takumi', email: 'takumi@dstrn.xyz' });
        const initialUpdatedAt = user.updated_at;
        assert.ok(initialUpdatedAt);

        await new Promise(r => setTimeout(r, 10));
        user.name = 'tomoya';
        await user.save();

        const reloaded = await User.find(user.id);
        assert.equal(reloaded.name, 'tomoya');
        assert.ok(new Date(reloaded.updated_at).getTime() >= new Date(initialUpdatedAt).getTime());
      } finally {
        if (prevApp) setActiveApp(prevApp);
        else clearActiveApp();
      }
    });

    it('updates updated_at timestamp via touch on model instance', async () => {
      class User extends Model {
        static tableName() { return 'users'; }
        static fillable = ['name', 'email'];
      }

      const prevApp = getActiveApp();
      setActiveApp({ db });

      try {
        const user = await User.create({ name: 'touch_user', email: 'touch@dstrn.xyz' });
        const initialUpdatedAt = user.updated_at;

        await new Promise(r => setTimeout(r, 10));
        await user.touch();

        const reloaded = await User.find(user.id);
        assert.ok(new Date(reloaded.updated_at).getTime() >= new Date(initialUpdatedAt).getTime());
      } finally {
        if (prevApp) setActiveApp(prevApp);
        else clearActiveApp();
      }
    });

    it('preserves updated_at during raw table query update and modifies on model query', async () => {
      class TimestampedUser extends Model {
        static tableName() { return 'users'; }
        static timestamps = true;
        static guarded = [];
      }

      class UntimestampedUser extends Model {
        static tableName() { return 'users'; }
        static timestamps = false;
      }

      const prevApp = getActiveApp();
      setActiveApp({ db });

      try {
        const user = await TimestampedUser.create({ name: 'ts_user', email: 'ts@dstrn.xyz' });
        const fixedDate = new Date('2025-01-01T00:00:00Z');

        await db.table('users').where({ id: user.id }).update({ updated_at: fixedDate });
        await db.table('users').where({ id: user.id }).update({ name: 'raw_table_updated' });

        const fromTable = await db.table('users').firstWhere('id', user.id);
        assert.equal(fromTable.name, 'raw_table_updated');
        assert.equal(new Date(fromTable.updated_at).getTime(), fixedDate.getTime());

        await TimestampedUser.where('id', user.id).update({ name: 'model_updated' });
        const fromModel = await TimestampedUser.find(user.id);
        assert.equal(fromModel.name, 'model_updated');
        assert.ok(new Date(fromModel.updated_at).getTime() > fixedDate.getTime());

        const customDate = new Date('2024-06-01T00:00:00Z');
        await db.table('users').where({ id: user.id }).update({ updated_at: customDate });
        await UntimestampedUser.where('id', user.id).update({ name: 'untimestamped_updated' });

        const fromUntimestamped = await UntimestampedUser.find(user.id);
        assert.equal(fromUntimestamped.name, 'untimestamped_updated');
        assert.equal(new Date(fromUntimestamped.updated_at).getTime(), customDate.getTime());
      } finally {
        if (prevApp) setActiveApp(prevApp);
        else clearActiveApp();
      }
    });

    it('injects updated_at on query first updates when timestamps were auto detected from the schema', async () => {
      class QueryFirstUser extends Model {
        static tableName() { return 'users'; }
      }

      const prevApp = getActiveApp();
      setActiveApp({ db });

      try {
        const fixedDate = new Date('2025-01-01T00:00:00Z');
        const inserted = await db.table('users').insert({ name: 'query_first', email: 'queryfirst@dstrn.xyz', updated_at: fixedDate });

        await QueryFirstUser.where('id', inserted.insertId).update({ name: 'query_first_changed' });
        const reloaded = await db.table('users').firstWhere('id', inserted.insertId);
        assert.equal(reloaded.name, 'query_first_changed');
        assert.ok(new Date(reloaded.updated_at).getTime() > fixedDate.getTime());
      } finally {
        if (prevApp) setActiveApp(prevApp);
        else clearActiveApp();
      }
    });

    it('allows direct database mutation via query update without mass assignment restriction', async () => {
      class GuardedUser extends Model {
        static tableName() { return 'users'; }
        static fillable = ['name'];
        static guarded = ['role'];
      }

      const prevApp = getActiveApp();
      setActiveApp({ db });

      try {
        const user = await db.table('users').insert({ name: 'guarded_init', email: 'guarded@dstrn.xyz', role: 'user' });
        await GuardedUser.where('id', user.insertId).update({ name: 'guarded_changed', role: 'admin' });

        const reloaded = await db.table('users').firstWhere('id', user.insertId);
        assert.equal(reloaded.name, 'guarded_changed');
        assert.equal(reloaded.role, 'admin');
      } finally {
        if (prevApp) setActiveApp(prevApp);
        else clearActiveApp();
      }
    });

    it('updates records for models with all attributes guarded and no timestamps', async () => {
      class StrictlyGuardedUser extends Model {
        static tableName() { return 'users'; }
        static timestamps = false;
        static guarded = ['*'];
      }

      const prevApp = getActiveApp();
      setActiveApp({ db });

      try {
        const user = await db.table('users').insert({ name: 'strictly_init', email: 'strictly@dstrn.xyz', role: 'user' });
        await StrictlyGuardedUser.where('id', user.insertId).update({ name: 'strictly_changed', role: 'editor' });

        const reloaded = await db.table('users').firstWhere('id', user.insertId);
        assert.equal(reloaded.name, 'strictly_changed');
        assert.equal(reloaded.role, 'editor');
      } finally {
        if (prevApp) setActiveApp(prevApp);
        else clearActiveApp();
      }
    });
  });

  describe('mysql and postgres grammar ddl and constraints', () => {
    it('generates expected alter table drop foreign key and add index per engine', () => {
      const mysqlGrammar = new MySqlGrammar();
      const pgGrammar = new PostgreSqlGrammar();

      assert.equal(mysqlGrammar.wrapIdentifier('user_id'), '`user_id`');
      assert.equal(pgGrammar.wrapIdentifier('user_id'), '"user_id"');

      const pgInsert = pgGrammar.compileInsert('users', ['name', 'email'], 'id');
      assert.ok(pgInsert.includes('RETURNING "id"'));

      const mysqlCreation = mysqlGrammar.compileTableCreation('users', '`id` INT', '', '');
      assert.ok(mysqlCreation.includes('ENGINE=InnoDB'));

      const pgCreation = pgGrammar.compileTableCreation('users', '"id" SERIAL PRIMARY KEY', '', '');
      assert.ok(!pgCreation.includes('ENGINE=InnoDB'));
    });

    it('compiles toSql on Model and ModelQueryBuilder across engines', () => {
      class User extends Model {
        static table = 'users';
      }

      const prevApp = getActiveApp();
      const testDb = new DB({ driver: 'sqlite', name: ':memory:' });
      setActiveApp({ db: testDb });

      try {
        const sql1 = User.where('status', 'active').toSql();
        assert.ok(sql1.includes('SELECT * FROM `users` WHERE `status` = ?'));

        const sql2 = User.query().where('id', 5).toSql();
        assert.ok(sql2.includes('SELECT * FROM `users` WHERE `id` = ?'));

        const sql3 = testDb.table('users').where('id', 1).toSql();
        assert.ok(sql3.includes('SELECT * FROM `users` WHERE `id` = ?'));
      } finally {
        if (prevApp) setActiveApp(prevApp);
        else clearActiveApp();
      }
    });

    it('extracts table names from double quoted sql in DiagnosticError', () => {
      const err = new Error('column "missing_col" does not exist');
      err.code = '42703';
      const diag = DiagnosticError.fromDatabaseError(err, { sql: 'SELECT "missing_col" FROM "users"' });
      assert.equal(diag.for, 'users.missing_col');
    });

    it('chains unique index name onto column definition without treating as column', async () => {
      const Schema = makeSchema({
        driverName: 'mysql',
        grammar: new MySqlGrammar(),
        query: async () => []
      });
      let built;
      await Schema.create('accounts', (table) => {
        table.string('email').unique('accounts_email_unique');
        built = table;
      });
      assert.equal(built.indexes.length, 1);
      assert.deepEqual(built.indexes[0].cols, ['email']);
      assert.equal(built.indexes[0].name, 'accounts_email_unique');
    });

    it('creates postgresql unique constraint with explicit name when provided', async () => {
      let executedSql = '';
      const Schema = makeSchema({
        driverName: 'pgsql',
        grammar: new PostgreSqlGrammar(),
        query: async (sql) => { executedSql = sql; return []; }
      });
      await Schema.create('members', (table) => {
        table.increments('id');
        table.string('email').unique('uniq_member_email');
      });
      assert.ok(executedSql.includes('CONSTRAINT "uniq_member_email" UNIQUE ("email")'));
    });

    it('uses base table name when inserting on aliased query builder', async () => {
      const calls = [];
      const fakeDb = {
        driverName: 'mysql',
        grammar: new MySqlGrammar(),
        async insert(tbl, data) { calls.push({ tbl, data }); return { insertId: 1 }; },
        async query(sql, params) { calls.push({ sql, params }); return { insertId: 1 }; }
      };
      const qb = fakeDb.grammar;
      const { default: makeQueryBuilder } = await import('../core/database/QueryBuilder.js');
      const builder = makeQueryBuilder(fakeDb).table('members as m');
      await builder.insert({ name: 'test' });
      assert.equal(calls[0].tbl, 'members');

      calls.length = 0;
      await builder.insert([{ name: 'batch1' }, { name: 'batch2' }]);
      assert.ok(calls[0].sql.startsWith('INSERT INTO `members`'));
    });

    it('touch returns boolean true on model instance with timestamps', async () => {
      class Article extends Model {
        static timestamps = true;
      }
      Article.db = () => ({
        driverName: 'mysql',
        grammar: new MySqlGrammar(),
        table: () => ({
          update: async () => ({ affectedRows: 1 })
        })
      });
      const article = new Article({ id: 1, title: 'post' });
      getModelState(article).persisted = true;
      const touched = await article.touch();
      assert.equal(touched, true);
    });

    it('touches model with inferred updated_at attribute without explicit static timestamps', async () => {
      class Note extends Model {
        static table = 'notes';
      }
      Note.db = () => ({
        driverName: 'mysql',
        grammar: new MySqlGrammar(),
        table: () => ({
          update: async () => ({ affectedRows: 1 })
        })
      });
      const note = new Note({ id: 1, title: 'note', updated_at: '2026-01-01' });
      getModelState(note).persisted = true;
      const touched = await note.touch();
      assert.equal(touched, true);
    });

    it('does not report stale insertId on update or delete in sqlite', async () => {
      if (!hasSqlite) return;
      const db = new DB({ driver: 'sqlite', name: ':memory:' });
      await db.query('CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT)');
      const inserted = await db.query('INSERT INTO items (name) VALUES (?)', ['first']);
      assert.equal(inserted.insertId, 1);

      const updated = await db.query('UPDATE items SET name = ? WHERE id = ?', ['updated', 1]);
      assert.equal(updated.insertId, 0);
      assert.equal(updated.affectedRows, 1);

      const deleted = await db.query('DELETE FROM items WHERE id = ?', [1]);
      assert.equal(deleted.insertId, 0);
      assert.equal(deleted.affectedRows, 1);
      await db.close();
    });

    it('supports primary key value 0 across model mutation methods', async () => {
      const operations = [];
      class ZeroModel extends Model {
        static table = 'zero_items';
        static primaryKey = 'id';
      }
      ZeroModel.db = () => ({
        driverName: 'mysql',
        grammar: new MySqlGrammar(),
        table: () => ({
          first: async (where) => { operations.push({ op: 'first', where }); return { id: 0, count: 5 }; },
          update: async (data, where) => { operations.push({ op: 'update', data, where }); return { affectedRows: 1 }; },
          increment: async (col, amount) => { operations.push({ op: 'increment', col, amount }); return { affectedRows: 1 }; },
          decrement: async (col, amount) => { operations.push({ op: 'decrement', col, amount }); return { affectedRows: 1 }; },
          delete: async (where) => { operations.push({ op: 'delete', where }); return { affectedRows: 1 }; },
          where: function (where) {
            return {
              increment: async (col, amount) => { operations.push({ op: 'increment', col, amount, where }); return { affectedRows: 1 }; },
              decrement: async (col, amount) => { operations.push({ op: 'decrement', col, amount, where }); return { affectedRows: 1 }; }
            };
          }
        })
      });

      const item = new ZeroModel({ id: 0, count: 5 });
      getModelState(item).persisted = true;
      assert.equal(item.id, 0);

      await item.save({ count: 6 });
      const updateOp = operations.find(o => o.op === 'update');
      assert.ok(updateOp);
      assert.deepEqual(updateOp.where, { id: 0 });

      await item.increment('count', 2);
      const incOp = operations.find(o => o.op === 'increment');
      assert.ok(incOp);
      assert.deepEqual(incOp.where, { id: 0 });

      await item.decrement('count', 1);
      const decOp = operations.find(o => o.op === 'decrement');
      assert.ok(decOp);
      assert.deepEqual(decOp.where, { id: 0 });

      await item.delete();
      const delOp = operations.find(o => o.op === 'delete');
      assert.ok(delOp);
      assert.deepEqual(delOp.where, { id: 0 });
    });

    it('resolves composite primary key values from internal attributes', async () => {
      const operations = [];
      class CompositeModel extends Model {
        static table = 'user_roles';
        static primaryKey = ['user_id', 'role_id'];
      }
      CompositeModel.db = () => ({
        driverName: 'mysql',
        grammar: new MySqlGrammar(),
        table: () => ({
          first: async (where) => { operations.push({ op: 'first', where }); return { user_id: 10, role_id: 20 }; },
          update: async (data, where) => { operations.push({ op: 'update', data, where }); return { affectedRows: 1 }; },
          delete: async (where) => { operations.push({ op: 'delete', where }); return { affectedRows: 1 }; },
          where: function (where) {
            return {
              increment: async (col, amount) => { operations.push({ op: 'increment', col, amount, where }); return { affectedRows: 1 }; },
              decrement: async (col, amount) => { operations.push({ op: 'decrement', col, amount, where }); return { affectedRows: 1 }; }
            };
          }
        })
      });

      const item = new CompositeModel({ user_id: 10, role_id: 20, points: 5 });
      getModelState(item).persisted = true;
      await item.save({ points: 8 });
      const updateOp = operations.find(o => o.op === 'update');
      assert.ok(updateOp);
      assert.deepEqual(updateOp.where, { user_id: 10, role_id: 20 });

      await item.increment('points', 3);
      const incOp = operations.find(o => o.op === 'increment');
      assert.ok(incOp);
      assert.deepEqual(incOp.where, { user_id: 10, role_id: 20 });

      await item.delete();
      const delOp = operations.find(o => o.op === 'delete');
      assert.ok(delOp);
      assert.deepEqual(delOp.where, { user_id: 10, role_id: 20 });
    });
  });
});
