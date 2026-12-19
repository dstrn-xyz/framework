/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import makeQueryBuilder from '../core/database/QueryBuilder.js';
import Database from '../core/database/Database.js';
import Model from '../core/database/Model.js';
import RequestContext from '../core/http/RequestContext.js';
import { cloneRows } from '../core/support/InternalHelpersUtil.js';
import { setActiveApp, clearActiveApp, getModelClassOps } from './_internals.js';

const require = createRequire(import.meta.url);
const hasSqlite = (() => {
  try {
    const s = require('node:sqlite');
    return Boolean(s && s.DatabaseSync);
  } catch {
    return false;
  }
})();

function capturingDb({ affectedRows = 1, selectRows = null } = {}) {
  const captured = [];
  const db = {
    captured,
    cfg: { name: 'test' },
    async ensureTableExists() {},
    async query(sql, params = []) {
      captured.push({ sql, params });
      if (/^\s*SELECT/i.test(sql)) return selectRows ? selectRows(sql) : [];
      return { affectedRows, insertId: 1 };
    },
    async insert(table, data) {
      const cols = Object.keys(data);
      captured.push({
        sql: `INSERT INTO \`${table}\` (${cols.map(c => `\`${c}\``).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
        params: Object.values(data),
        data
      });
      return { affectedRows, insertId: 1 };
    },
    table(name) {
      return makeQueryBuilder(db).table(name);
    }
  };
  return db;
}

function hydrate(ModelClass, data) {
  const instance = new ModelClass(data);
  const state = getModelClassOps(ModelClass)?.instanceRecord(instance);
  state.persisted = true;
  state.explicit?.clear();
  return instance;
}

afterEach(() => {
  clearActiveApp();
});

describe('zero affected row outcomes', () => {
  it('throws on save when no row matched and restores attributes without firing updated', async () => {
    class Ghost extends Model { static table = 'ghosts'; }
    const events = [];
    Ghost.updated(() => { events.push('updated'); });
    const db = capturingDb({ affectedRows: 0 });
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const user = hydrate(Ghost, { id: 9, name: 'original' });
    await assert.rejects(
      () => user.save({ name: 'changed' }),
      (err) => err.isDiagnostic === true && err.message.includes('no row matched')
    );
    assert.equal(user.name, 'original');
    assert.deepEqual(events, []);
  });

  it('propagates recheck errors instead of masking them as a missing row', async () => {
    class StubStrict extends Model { static table = 'stub_stricts'; }
    const db = {
      cfg: { name: 'test' },
      table() {
        return {
          update: async () => ({ affectedRows: 0 }),
          where() {
            return { first: async () => { throw new Error('SELECT permission denied'); } };
          }
        };
      }
    };
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const user = hydrate(StubStrict, { id: 1, name: 'original' });
    await assert.rejects(
      () => user.save({ name: 'changed' }),
      (err) => /permission denied/.test(err.message) && !err.message.includes('no row matched')
    );
  });

  it('treats an empty array recheck result as a missing row', async () => {
    class StubEmpty extends Model { static table = 'stub_empties'; }
    const db = {
      cfg: { name: 'test' },
      table() {
        return {
          update: async () => ({ affectedRows: 0 }),
          where() {
            return { first: async () => [] };
          }
        };
      }
    };
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const user = hydrate(StubEmpty, { id: 1, name: 'original' });
    await assert.rejects(() => user.save({ name: 'changed' }), /no row matched/);
  });

  it('succeeds on save when zero affected rows still match an existing row', async () => {
    class Present extends Model { static table = 'presents'; }
    const db = capturingDb({
      affectedRows: 0,
      selectRows: () => [{ id: 9, name: 'original' }]
    });
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const user = hydrate(Present, { id: 9, name: 'original' });
    assert.equal(await user.save(), true);
  });

  it('treats zero-row delete as already deleted success without firing deleted', async () => {
    class Phantom extends Model { static table = 'phantoms'; }
    const events = [];
    Phantom.deleting(() => { events.push('deleting'); });
    Phantom.deleted(() => { events.push('deleted'); });
    const db = capturingDb({ affectedRows: 0 });
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const user = hydrate(Phantom, { id: 4, name: 'gone' });
    const result = await user.delete();
    assert.equal(result, true);
    assert.equal(getModelClassOps(Phantom).instanceRecord(user).persisted, false);
    assert.deepEqual(events, ['deleting']);
  });

  it('fires deleted when delete affects a row', async () => {
    class Present extends Model { static table = 'presents'; }
    const events = [];
    Present.deleted(() => { events.push('deleted'); });
    const db = capturingDb({ affectedRows: 1 });
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const user = hydrate(Present, { id: 4, name: 'here' });
    assert.equal(await user.delete(), true);
    assert.deepEqual(events, ['deleted']);
  });

  it('reverts the pre-mutated attribute and throws when increment matches no row', async () => {
    class Counter extends Model { static table = 'counters'; }
    const db = capturingDb({ affectedRows: 0 });
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const counter = hydrate(Counter, { id: 2, score: 10 });
    await assert.rejects(
      () => counter.increment('score', 5),
      (err) => err.isDiagnostic === true && err.message.includes('no row matched')
    );
    assert.equal(counter.score, 10);
  });
});

describe('composite pivotkey expansion', () => {
  function relationClasses() {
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
    return { TeamMember, Project };
  }

  it('attach expands array related pivot keys into per-column pairs', async () => {
    const { TeamMember, Project } = relationClasses();
    const db = capturingDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const project = new Project({ id: 5 });
    const member = new TeamMember({ org_id: 7, member_id: 42 });
    await project.members().attach(member);

    const insert = db.captured.find(c => c.sql.includes('INSERT INTO'));
    assert.ok(insert.sql.includes('(`project_id`, `pivot_org_id`, `pivot_member_id`)'), insert.sql);
    assert.deepEqual(insert.params, [5, 7, 42]);
  });

  it('attach accepts array-form composite targets without numeric extra columns', async () => {
    const { Project } = relationClasses();
    const db = capturingDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const project = new Project({ id: 5 });
    await project.members().attach([[7, 42]]);

    const insert = db.captured.find(c => c.sql.includes('INSERT INTO'));
    assert.ok(insert.sql.includes('(`project_id`, `pivot_org_id`, `pivot_member_id`)'), insert.sql);
    assert.deepEqual(insert.params, [5, 7, 42]);
  });

  it('sync attach expands array related pivot keys into per-column pairs', async () => {
    const { TeamMember, Project } = relationClasses();
    const db = capturingDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const project = new Project({ id: 5 });
    const member = new TeamMember({ org_id: 8, member_id: 9 });
    await project.members().sync([member]);

    const insert = db.captured.find(c => c.sql.includes('INSERT INTO'));
    assert.ok(insert.sql.includes('(`project_id`, `pivot_org_id`, `pivot_member_id`)'), insert.sql);
    assert.deepEqual(insert.params, [5, 8, 9]);
  });

  it('detach by id throws a clear diagnostic for composite related pivot keys', async () => {
    const { TeamMember, Project } = relationClasses();
    const db = capturingDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const project = new Project({ id: 5 });
    await assert.rejects(
      () => project.members().detach(new TeamMember({ org_id: 7, member_id: 42 })),
      (err) => err.isDiagnostic === true && err.message.includes('composite pivot')
    );
    assert.ok(!db.captured.some(c => c.sql.includes('DELETE')));
  });

  it('attach throws before any sql for mismatched composite related key shapes', async () => {
    class Member extends Model {
      static table = 'team_members';
      static primaryKey = ['org_id', 'member_id'];
    }
    class BadProject extends Model {
      static table = 'projects';
      members() {
        return this.belongsToMany(Member, 'project_members', 'project_id', 'pivot_member_id', 'id', ['org_id', 'member_id']);
      }
    }
    const db = capturingDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const project = new BadProject({ id: 5 });
    await assert.rejects(
      () => project.members().attach(new Member({ org_id: 7, member_id: 42 })),
      (err) => err.isDiagnostic === true && err.message.includes('mismatched composite')
    );
    assert.ok(!db.captured.some(c => c.sql.includes('INSERT INTO')));
  });

  it('detach with an empty array still requires a persisted owner', async () => {
    const { Project } = relationClasses();
    const db = capturingDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const project = new Project({});
    await assert.rejects(() => project.members().detach([]), /without a primary key/);
  });

  it('detach with an empty array is a no-op even for composite pivots', async () => {
    const { Project } = relationClasses();
    const db = capturingDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const project = new Project({ id: 5 });
    assert.equal(await project.members().detach([]), 0);
    assert.ok(!db.captured.some(c => c.sql.includes('DELETE')));
  });

  it('sync throws before any sql for mismatched composite related key shapes', async () => {
    class Member extends Model {
      static table = 'team_members';
      static primaryKey = ['org_id', 'member_id'];
    }
    class BadProject extends Model {
      static table = 'projects';
      members() {
        return this.belongsToMany(Member, 'project_members', 'project_id', 'pivot_member_id', 'id', ['org_id', 'member_id']);
      }
    }
    const db = capturingDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const project = new BadProject({ id: 5 });
    await assert.rejects(
      () => project.members().sync([new Member({ org_id: 7, member_id: 42 })], false),
      (err) => err.isDiagnostic === true && err.message.includes('mismatched composite')
    );
    assert.equal(db.captured.length, 0);
  });

  it('sync recognizes pivot-column-keyed plain objects already present', async () => {
    const { Project } = relationClasses();
    const db = capturingDb({
      selectRows(sql) {
        if (sql.includes('project_members')) return [{ project_id: 5, pivot_org_id: 7, pivot_member_id: 42 }];
        return [];
      }
    });
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const project = new Project({ id: 5 });
    await project.members().sync([{ pivot_org_id: 7, pivot_member_id: 42 }], false);
    assert.ok(!db.captured.some(c => c.sql.includes('INSERT INTO')), JSON.stringify(db.captured));
  });

  it('sync keeps composite targets that share a first key component', async () => {
    const { TeamMember, Project } = relationClasses();
    const db = capturingDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const project = new Project({ id: 5 });
    await project.members().sync([
      new TeamMember({ org_id: 7, member_id: 42 }),
      new TeamMember({ org_id: 7, member_id: 43 })
    ]);

    const insert = db.captured.find(c => c.sql.includes('INSERT INTO'));
    assert.deepEqual(insert.params, [5, 7, 42, 5, 7, 43]);
  });
});

describe('eager load constraint grouping key guard', () => {
  function relationClasses() {
    class Post extends Model { static table = 'posts'; }
    class User extends Model {
      static table = 'users';
      posts() { return this.hasMany(Post, 'user_id'); }
    }
    return { Post, User };
  }

  function selectDb() {
    return capturingDb({
      selectRows(sql) {
        if (sql.includes('FROM `users`')) return [{ id: 1, name: 'tarou' }];
        if (sql.includes('FROM `posts`')) return [{ id: 10, title: 'hello', user_id: 1 }];
        return [];
      }
    });
  }

  it('throws when a with() constraint select drops the grouping foreign key', async () => {
    const { User } = relationClasses();
    const db = selectDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    await assert.rejects(
      () => User.with('posts', q => q.select('id', 'title')).get(),
      (err) => err.isDiagnostic === true && err.message.includes('grouping column')
    );
  });

  it('throws when a with() constraint only selects raw expressions without the grouping key', async () => {
    const { User } = relationClasses();
    const db = selectDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    await assert.rejects(
      () => User.with('posts', q => q.selectRaw('title')).get(),
      (err) => err.isDiagnostic === true && err.message.includes('grouping column')
    );
  });

  it('allows a with() constraint selecting raw star', async () => {
    const { User } = relationClasses();
    const db = selectDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const users = await User.with('posts', q => q.selectRaw('*')).get();
    assert.equal(users[0].posts.length, 1);
  });

  it('allows a with() constraint selecting raw wildcard before other columns', async () => {
    const { User } = relationClasses();
    const db = selectDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const users = await User.with('posts', q => q.selectRaw('posts.*, title')).get();
    assert.equal(users[0].posts.length, 1);
  });

  it('allows a with() constraint selecting a quoted qualified raw wildcard', async () => {
    const { User } = relationClasses();
    const db = selectDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const users = await User.with('posts', q => q.selectRaw('`posts`.*')).get();
    assert.equal(users[0].posts.length, 1);
  });

  it('allows a with() constraint selecting raw bare star beside other columns', async () => {
    const { User } = relationClasses();
    const db = selectDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const users = await User.with('posts', q => q.selectRaw('*, title')).get();
    assert.equal(users[0].posts.length, 1);
  });

  it('allows a with() constraint selecting raw distinct star', async () => {
    const { User } = relationClasses();
    const db = selectDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const users = await User.with('posts', q => q.selectRaw('DISTINCT posts.*')).get();
    assert.equal(users[0].posts.length, 1);
  });

  it('allows a with() constraint select that keeps the grouping foreign key', async () => {
    const { User } = relationClasses();
    const db = selectDb();
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });

    const users = await User.with('posts', q => q.select('id', 'title', 'user_id')).get();
    assert.equal(users.length, 1);
    assert.equal(users[0].posts.length, 1);
    assert.equal(users[0].posts[0].title, 'hello');
  });
});

describe('cloneRows deep clone', () => {
  it('isolates nested objects and dates from the cached rows', () => {
    const when = new Date('2026-01-02T03:04:05.000Z');
    const rows = [{ id: 1, meta: { tags: ['a'] }, when }];
    const cloned = cloneRows(rows);

    cloned[0].meta.tags.push('b');
    cloned[0].meta.extra = true;
    cloned[0].when.setTime(0);

    assert.deepEqual(rows[0].meta, { tags: ['a'] });
    assert.equal(rows[0].when.getTime(), when.getTime());
    assert.ok(cloned[0].when instanceof Date);
    assert.notEqual(cloned[0].when, when);
    assert.notEqual(cloned[0].meta, rows[0].meta);
  });
});

describe('star cache eviction on writes', { skip: !hasSqlite ? 'sqlite requires node:sqlite' : false }, () => {
  it('evicts globally cached union selects after a write to any table', async () => {
    const db = new Database({ driver: 'sqlite', name: ':memory:' });
    try {
      await db.query('CREATE TABLE scores_a (id INTEGER PRIMARY KEY, score INTEGER)');
      await db.query('CREATE TABLE scores_b (id INTEGER PRIMARY KEY, score INTEGER)');
      await db.query('INSERT INTO scores_a (score) VALUES (1)');
      const unionSql = 'SELECT score FROM scores_a UNION ALL SELECT score FROM scores_b';
      const before = await db.query(unionSql, [], { cache: true, ttl: 60000 });
      assert.equal(before.length, 1);

      await db.query('INSERT INTO scores_b (score) VALUES (2)');
      const after = await db.query(unionSql, [], { cache: true, ttl: 60000 });
      assert.equal(after.length, 2);
    } finally {
      await db.close().catch(() => {});
    }
  });

  it('evicts request memoized union selects after a write in the same request', async () => {
    const db = new Database({ driver: 'sqlite', name: ':memory:' });
    try {
      await db.query('CREATE TABLE memo_a (id INTEGER PRIMARY KEY, score INTEGER)');
      await db.query('CREATE TABLE memo_b (id INTEGER PRIMARY KEY, score INTEGER)');
      await db.query('INSERT INTO memo_a (score) VALUES (1)');
      const unionSql = 'SELECT score FROM memo_a UNION ALL SELECT score FROM memo_b';

      await RequestContext.run({}, async () => {
        const before = await db.query(unionSql, [], { cache: true, ttl: 60000 });
        assert.equal(before.length, 1);
        await db.query('INSERT INTO memo_b (score) VALUES (2)');
        const after = await db.query(unionSql, [], { cache: true, ttl: 60000 });
        assert.equal(after.length, 2);
      });
    } finally {
      await db.close().catch(() => {});
    }
  });
});
