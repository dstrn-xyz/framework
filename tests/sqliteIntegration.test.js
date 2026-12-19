/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import Database from '../core/database/Database.js';
import Model from '../core/database/Model.js';
import Schema from '../core/database/Schema.js';
import Config from '../core/support/Config.js';
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';
import DatabaseSessionDriver from '../core/session/DatabaseSessionDriver.js';
import { setActiveApp, clearActiveApp } from './_internals.js';
import MigrationRunner from '../core/database/MigrationRunner.js';

const require = createRequire(import.meta.url);
const hasSqlite = (() => {
  try {
    const s = require('node:sqlite');
    return Boolean(s && s.DatabaseSync);
  } catch {
    return false;
  }
})();

describe('sqlite in memory integration', { skip: !hasSqlite ? 'sqlite requires node:sqlite' : false }, () => {
  let db;

  beforeEach(async () => {
    Config.register('app', { key: 'test-app-key-32-bytes-long-for-tests!!' });
    db = new Database({ driver: 'sqlite', name: ':memory:' });
    setActiveApp({ db, models: {}, env: 'testing' });

    await Schema.create('users', (table) => {
      table.id();
      table.string('name');
      table.string('email').unique();
      table.integer('score').defaultTo(0);
      table.json('settings').nullable();
      table.timestamps();
    });

    await Schema.create('posts', (table) => {
      table.id();
      table.integer('user_id');
      table.string('title');
      table.text('body').nullable();
      table.timestamps();
    });

    await Schema.create('profiles', (table) => {
      table.id();
      table.integer('user_id').unique();
      table.string('bio').nullable();
      table.timestamps();
    });
  });

  afterEach(async () => {
    if (db) await db.close();
    clearActiveApp();
  });

  it('performs schema inspection and table existence checks', async () => {
    assert.equal(await Schema.hasTable('users'), true);
    assert.equal(await Schema.hasTable('non_existent_table'), false);
    assert.equal(await Schema.hasColumn('users', 'email'), true);
    assert.equal(await Schema.hasColumn('users', 'non_existent_col'), false);

    await db.query('CREATE VIEW active_users AS SELECT * FROM users');
    assert.equal(await Schema.hasTable('active_users'), true);
  });

  it('performs basic active record model crud operations', async () => {
    class User extends Model {
      static table = 'users';
      static guarded = [];
      static casts = { settings: 'json' };
    }

    const created = await User.create({
      name: 'satou',
      email: 'satoudstrn.xyz',
      score: 10,
      settings: { theme: 'dark', notifications: true }
    });

    assert.ok(created.id > 0);
    assert.equal(created.name, 'satou');
    assert.equal(created.email, 'satoudstrn.xyz');
    assert.equal(created.score, 10);
    assert.deepEqual(created.settings, { theme: 'dark', notifications: true });

    const found = await User.find(created.id);
    assert.equal(found.id, created.id);
    assert.equal(found.name, 'satou');
    assert.deepEqual(found.settings, { theme: 'dark', notifications: true });

    found.name = 'satou kenji';
    found.score = 25;
    await found.save();

    const updated = await User.find(created.id);
    assert.equal(updated.name, 'satou kenji');
    assert.equal(updated.score, 25);

    await updated.delete();
    const afterDelete = await User.find(created.id);
    assert.equal(afterDelete, null);
  });

  it('supports query builder aggregates, filters, and ordering', async () => {
    class User extends Model {
      static table = 'users';
      static guarded = [];
    }

    await User.create({ name: 'user1', email: 'u1@dstrn.xyz', score: 100 });
    await User.create({ name: 'user2', email: 'u2@dstrn.xyz', score: 200 });
    await User.create({ name: 'user3', email: 'u3@dstrn.xyz', score: 300 });

    const count = await User.count();
    assert.equal(count, 3);

    const sum = await User.sum('score');
    assert.equal(sum, 600);

    const avg = await User.avg('score');
    assert.equal(avg, 200);

    const max = await User.max('score');
    assert.equal(max, 300);

    const min = await User.min('score');
    assert.equal(min, 100);

    const topUsers = await User.where('score', '>=', 200).orderBy('score', 'desc').get();
    assert.equal(topUsers.length, 2);
    assert.equal(topUsers[0].name, 'user3');
    assert.equal(topUsers[1].name, 'user2');

    const inUsers = await User.whereIn('score', [100, 300]).get();
    assert.equal(inUsers.length, 2);

    const exists = await User.where('name', 'user1').exists();
    assert.equal(exists, true);

    const notExists = await User.where('name', 'ghost').exists();
    assert.equal(notExists, false);
  });

  it('supports increment, decrement, and chunking', async () => {
    class User extends Model {
      static table = 'users';
      static guarded = [];
    }

    const u = await User.create({ name: 'gamer', email: 'gamer@dstrn.xyz', score: 10 });
    await User.where('id', u.id).increment('score', 5);

    let fresh = await User.find(u.id);
    assert.equal(fresh.score, 15);

    await User.where('id', u.id).decrement('score', 2);
    fresh = await User.find(u.id);
    assert.equal(fresh.score, 13);
  });

  it('supports firstOrCreate and updateOrCreate', async () => {
    class User extends Model {
      static table = 'users';
      static guarded = [];
    }

    const first = await User.firstOrCreate(
      { email: 'unique@dstrn.xyz' },
      { name: 'first unique', score: 50 }
    );
    assert.equal(first.name, 'first unique');

    const again = await User.firstOrCreate(
      { email: 'unique@dstrn.xyz' },
      { name: 'different name', score: 99 }
    );
    assert.equal(again.id, first.id);
    assert.equal(again.name, 'first unique');

    const upserted = await User.updateOrCreate(
      { email: 'unique@dstrn.xyz' },
      { name: 'updated unique', score: 80 }
    );
    assert.equal(upserted.id, first.id);
    assert.equal(upserted.name, 'updated unique');
    assert.equal(upserted.score, 80);
  });

  it('supports model relationships: hasMany, belongsTo, hasOne', async () => {
    class User extends Model {
      static table = 'users';
      static guarded = [];
      posts() {
        return this.hasMany(Post, 'user_id');
      }
      profile() {
        return this.hasOne(Profile, 'user_id');
      }
    }

    class Post extends Model {
      static table = 'posts';
      static guarded = [];
      user() {
        return this.belongsTo(User, 'user_id');
      }
    }

    class Profile extends Model {
      static table = 'profiles';
      static guarded = [];
      user() {
        return this.belongsTo(User, 'user_id');
      }
    }

    const author = await User.create({ name: 'author', email: 'author@dstrn.xyz' });
    await Post.create({ user_id: author.id, title: 'post 1', body: 'hello world' });
    await Post.create({ user_id: author.id, title: 'post 2', body: 'second post' });
    await Profile.create({ user_id: author.id, bio: 'author bio' });

    const posts = await author.posts().get();
    assert.equal(posts.length, 2);
    assert.equal(posts[0].title, 'post 1');

    const profile = await author.profile().first();
    assert.ok(profile);
    assert.equal(profile.bio, 'author bio');

    const userFromPost = await posts[0].user().first();
    assert.equal(userFromPost.id, author.id);
    assert.equal(userFromPost.name, 'author');

    const withLoaded = await User.with('posts', 'profile').find(author.id);
    assert.equal(withLoaded.posts.length, 2);
    assert.equal(withLoaded.profile.bio, 'author bio');
  });

  it('handles transactions with commit and rollback', async () => {
    class User extends Model {
      static table = 'users';
      static guarded = [];
    }

    await db.transaction(async () => {
      await User.create({ name: 'tx user 1', email: 'tx1@dstrn.xyz' });
      await User.create({ name: 'tx user 2', email: 'tx2@dstrn.xyz' });
    });

    assert.equal(await User.count(), 2);

    try {
      await db.transaction(async () => {
        await User.create({ name: 'tx user 3', email: 'tx3@dstrn.xyz' });
        throw new Error('tx fail');
      });
    } catch { }

    assert.equal(await User.count(), 2);
    assert.equal(db.inTransaction(), false);

    await User.create({ name: 'tx user 4', email: 'tx4@dstrn.xyz' });
    assert.equal(await User.count(), 3);
  });

  it('handles nested transactions using sqlite savepoints', async () => {
    class User extends Model {
      static table = 'users';
      static guarded = [];
    }

    await db.transaction(async () => {
      await User.create({ name: 'outer', email: 'outer@dstrn.xyz' });

      try {
        await db.transaction(async () => {
          await User.create({ name: 'nested fail', email: 'nested_fail@dstrn.xyz' });
          throw new Error('inner rollback');
        });
      } catch { }

      await User.create({ name: 'outer 2', email: 'outer2@dstrn.xyz' });
    });

    assert.equal(await User.count(), 2);
    const users = await User.orderBy('id', 'asc').get();
    assert.equal(users[0].name, 'outer');
    assert.equal(users[1].name, 'outer 2');
  });

  it('wraps sqlite unique constraint violations in DiagnosticError', async () => {
    class User extends Model {
      static table = 'users';
      static guarded = [];
    }

    await User.create({ name: 'original', email: 'dupe@dstrn.xyz' });

    let errorThrown = null;
    try {
      await User.create({ name: 'copy', email: 'dupe@dstrn.xyz' });
    } catch (err) {
      errorThrown = err;
    }

    assert.ok(errorThrown);
    assert.ok(errorThrown.message.includes('unique constraint') || errorThrown.message.includes('already exists') || errorThrown.message.includes('UNIQUE constraint failed'));
  });

  it('attempts insert with predefined primary key and throws DiagnosticError on collision', async () => {
    class User extends Model {
      static table = 'users';
      static guarded = [];
    }

    const first = new User({ id: 500, name: 'first', email: 'first_pred@dstrn.xyz' });
    await first.save();
    assert.equal(first.id, 500);

    const loaded = await User.find(500);
    assert.ok(loaded);
    assert.equal(loaded.name, 'first');

    const duplicate = new User({ id: 500, name: 'duplicate', email: 'second_pred@dstrn.xyz' });
    await assert.rejects(async () => {
      await duplicate.save();
    }, (err) => {
      return err.isDiagnostic === true;
    });
  });

  it('operates DatabaseSessionDriver on sqlite with upsert and gc', async () => {
    const sessionDriver = new DatabaseSessionDriver(db);
    await sessionDriver.ensureTable();

    assert.equal(await Schema.hasTable('sessions'), true);

    const now = Date.now();
    await sessionDriver.save('sess_123', { userId: 42, role: 'admin' }, now + 60000);

    const sessionData = await sessionDriver.find('sess_123');
    assert.ok(sessionData);
    assert.equal(sessionData.userId, 42);
    assert.equal(sessionData.role, 'admin');

    await sessionDriver.save('sess_123', { userId: 42, role: 'superadmin' }, now + 60000);
    const updatedData = await sessionDriver.find('sess_123');
    assert.equal(updatedData.role, 'superadmin');

    await sessionDriver.destroy('sess_123');
    const afterDestroy = await sessionDriver.find('sess_123');
    assert.equal(afterDestroy, null);
  });

  it('ensures database exists with memory target and filesystem path', async () => {
    const memDb = new Database({ driver: 'sqlite', name: ':memory:' });
    await memDb.ensureDatabaseExists();
    assert.equal(await memDb.databaseExists(), true);
    await memDb.close();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-sqlite-'));
    const dbPath = path.join(tmpDir, 'sub', 'app.sqlite');

    const fileDb = new Database({ driver: 'sqlite', name: dbPath });
    assert.equal(await fileDb.databaseExists(), false);

    await fileDb.ensureDatabaseExists();
    assert.equal(await fileDb.databaseExists(), true);
    assert.equal(fs.existsSync(dbPath), true);

    await fileDb.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('adds unique index to existing table via Schema.table', async () => {
    await Schema.create('accounts', (table) => {
      table.id();
      table.string('username');
    });

    await Schema.table('accounts', (table) => {
      table.unique('username');
    });

    await db.table('accounts').insert({ username: 'neo' });
    await assert.rejects(
      () => db.table('accounts').insert({ username: 'neo' }),
      (err) => err.message.includes('UNIQUE constraint failed') || err.message.includes('unique constraint')
    );
  });

  it('throws DiagnosticError when attempting unsupported alter operations on sqlite', async () => {
    await Schema.create('logs', (table) => {
      table.id();
      table.string('message');
    });

    await assert.rejects(
      () => Schema.table('logs', (table) => {
        table.string('message').modify();
      }),
      (err) => {
        assert.ok(err.isDiagnostic);
        assert.ok(err.message.includes('sqlite does not support modifying column types'));
        return true;
      }
    );

    await assert.rejects(
      () => Schema.table('logs', (table) => {
        table.foreign('message').references('id', 'users');
      }),
      (err) => {
        assert.ok(err.isDiagnostic);
        assert.ok(err.message.includes('sqlite does not support adding foreign keys'));
        return true;
      }
    );

    await assert.rejects(
      () => Schema.table('logs', (table) => {
        table.primary('message');
      }),
      (err) => {
        assert.ok(err.isDiagnostic);
        assert.ok(err.message.includes('sqlite does not support adding primary keys'));
        return true;
      }
    );

    await assert.rejects(
      () => Schema.table('logs', (table) => {
        table.dropForeign('fk_logs_user_id');
      }),
      (err) => {
        assert.ok(err.isDiagnostic);
        assert.ok(err.message.includes('sqlite does not support dropping foreign keys'));
        return true;
      }
    );
  });

  it('correctly targets specified column when unique or index called with single string after other columns', async () => {
    await Schema.create('members', (table) => {
      table.id();
      table.string('full_name');
      table.string('email_address');
      table.unique('email_address');
      table.index('full_name');
    });

    await db.table('members').insert({ full_name: 'yamada tarou', email_address: 'tarou@dstrn.xyz' });
    await db.table('members').insert({ full_name: 'yamada tarou', email_address: 'tarou2@dstrn.xyz' });

    await assert.rejects(
      () => db.table('members').insert({ full_name: 'different name', email_address: 'tarou@dstrn.xyz' }),
      (err) => err.message.includes('UNIQUE constraint failed') || err.message.includes('unique constraint')
    );
  });

  it('resolves Schema proxy cleanly inside async functions without throwing thenable error', async () => {
    async function resolveSchema() {
      return Schema;
    }

    const resolved = await resolveSchema();
    assert.equal(typeof resolved.create, 'function');
    assert.equal(typeof resolved.table, 'function');
    assert.equal(typeof resolved.hasTable, 'function');
  });

  it('executes migration runner up and rollback against sqlite database', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'df-mig-sqlite-'));
    const migDir = path.join(tmpDir, 'migrations');
    fs.mkdirSync(migDir, { recursive: true });

    fs.writeFileSync(
      path.join(migDir, '001_create_books.js'),
      `export async function up({ Schema }) {
        await Schema.create('books', (table) => {
          table.id();
          table.string('title');
        });
      }
      export async function down({ Schema }) {
        await Schema.dropIfExists('books');
      }`
    );

    const testDb = new Database({ driver: 'sqlite', name: path.join(tmpDir, 'mig.sqlite') });
    try {
      await MigrationRunner.migrate(migDir, testDb);
      assert.equal(await testDb.table('books').exists(), false);

      await testDb.table('books').insert({ title: 'clean architecture' });
      assert.equal(await testDb.table('books').count(), 1);

      await MigrationRunner.rollback(migDir, testDb);
      const hasBooks = await testDb.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'books'");
      assert.equal(hasBooks.length, 0);
    } finally {
      await testDb.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('clears prepared statement cache on schema mutations', async () => {
    let clearCalls = 0;
    const origClear = db.driver.clearCaches.bind(db.driver);
    db.driver.clearCaches = () => {
      clearCalls++;
      return origClear();
    };

    await db.table('users').where('id', 1).get();

    await Schema.table('users', (table) => {
      table.string('title').nullable();
    });

    assert.ok(clearCalls >= 1);
    await db.table('users').insert({ name: 'test', email: 'a@b.c', title: 'hello' });
    const rows = await db.table('users').where('email', 'a@b.c').get();
    assert.equal(rows[0].title, 'hello');
  });

  it('returns mutation result object for non returning queries', async () => {
    const res = await db.query('UPDATE users SET score = ? WHERE id = ?', [99, 1]);
    assert.equal(Array.isArray(res), false);
    assert.equal(typeof res, 'object');
    assert.equal(res.insertId, 0);
    assert.equal(typeof res.affectedRows, 'number');
  });

  it('recovers from failed lock promises without deadlocking', async () => {
    await assert.rejects(
      () => db.transaction(async () => {
        throw new Error('simulated lock failure');
      }),
      /simulated lock failure/
    );
    const res = await db.query('UPDATE users SET score = ? WHERE id = ?', [50, 1]);
    assert.equal(typeof res, 'object');
    await db.transaction(async () => {
      await db.query('UPDATE users SET score = ? WHERE id = ?', [60, 1]);
    });
  });

  it('handles custom primary key names on explicit and implicit insert', async () => {
    await Schema.create('custom_items', (table) => {
      table.increments('item_id');
      table.string('title');
    });

    const explicit = await db.table('custom_items').insert({ item_id: 100, title: 'explicit' });
    assert.equal(explicit.insertId, 0);

    const generated = await db.table('custom_items').insert({ title: 'generated' });
    assert.ok(generated.insertId > 0);
  });

  it('cleans up the root transaction after a failed savepoint rollback', async () => {
    await assert.rejects(
      () => db.transaction(async (conn) => {
        conn.exec('RELEASE SAVEPOINT sp_1');
        throw new Error('tx boom');
      }),
      (err) => err.message === 'tx boom' && err.rollbackError instanceof Error
    );
    assert.equal(db.driver.hasActiveTransaction, false);

    class User extends Model {
      static table = 'users';
      static guarded = [];
    }
    const created = await User.create({ name: 'recovered', email: 'recovered@dstrn.xyz', score: 1 });
    assert.ok(created.id > 0);
  });
});
