/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import DB from '../core/database/Database.js';
import PostgreSqlDriver from '../core/database/PostgreSqlDriver.js';
import PostgreSqlGrammar from '../core/database/PostgreSqlGrammar.js';
import SqliteGrammar from '../core/database/SqliteGrammar.js';
import { makeTxDb } from '../core/support/InternalHelpers.js';
import makeSchema from '../core/database/Schema.js';
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';
import Request from '../core/http/Request.js';
import { getDriverState, getActiveApp, setActiveApp, clearActiveApp } from './_internals.js';

describe('postgresql driver and diagnostic mapping', () => {
  let executedQueries;
  let mockClient;
  let driver;
  let db;

  beforeEach(() => {
    executedQueries = [];
    mockClient = {
      query: async (sql, params = []) => {
        executedQueries.push({ sql, params });
        if (/SELECT kcu\.column_name/i.test(sql)) {
          return { rows: [{ column_name: 'id' }], rowCount: 1 };
        }
        if (/INSERT INTO/i.test(sql) && /RETURNING/i.test(sql)) {
          return { rows: [{ id: 42 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => { }
    };

    const mockPool = {
      query: (sql, params, opt) => mockClient.query(sql, params, opt),
      connect: async () => mockClient,
      end: async () => { }
    };

    db = new DB({ driver: 'pgsql', name: 'test_db' });
    driver = db.driver;
    getDriverState(driver).pool = mockPool;
    getDriverState(driver).verifiedTables.add('users');
  });

  it('constructs a real pg pool with mapped config without connecting', async () => {
    const realDriver = new PostgreSqlDriver({
      host: 'db.internal',
      port: '5544',
      user: 'svc',
      pass: 'secret',
      name: 'appdb',
      connectionLimit: 7,
      idleTimeout: 1234,
      ssl: { rejectUnauthorized: false }
    }, new PostgreSqlGrammar());
    const pool = realDriver.pool;
    try {
      assert.strictEqual(realDriver.pool, pool);
      assert.equal(pool.options.host, 'db.internal');
      assert.equal(pool.options.port, 5544);
      assert.equal(pool.options.user, 'svc');
      assert.equal(pool.options.password, 'secret');
      assert.equal(pool.options.database, 'appdb');
      assert.equal(pool.options.max, 7);
      assert.equal(pool.options.idleTimeoutMillis, 1234);
      assert.deepEqual(pool.options.ssl, { rejectUnauthorized: false });
    } finally {
      await pool.end();
    }
  });

  it('pg pool falls back to documented defaults', async () => {
    const realDriver = new PostgreSqlDriver({}, new PostgreSqlGrammar());
    const pool = realDriver.pool;
    try {
      assert.equal(pool.options.host, 'localhost');
      assert.equal(pool.options.port, 5432);
      assert.equal(pool.options.user, 'postgres');
      assert.equal(pool.options.database, 'postgres');
      assert.equal(pool.options.max, 10);
      assert.equal(pool.options.idleTimeoutMillis, 60000);
      assert.equal(pool.options.ssl, false);
    } finally {
      await pool.end();
    }
  });

  it('ensureDatabaseExists and databaseExists attempt the maintenance connection and wrap refusal', async () => {
    const net = await import('node:net');
    const probe = net.createServer();
    await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const closedPort = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));

    const realDriver = new PostgreSqlDriver({
      host: '127.0.0.1',
      port: closedPort,
      user: 'svc',
      pass: 'secret',
      name: 'appdb'
    }, new PostgreSqlGrammar());

    const refused = (err) => err.isDiagnostic && /ECONNREFUSED|connection/i.test(`${err.message} ${err.cause?.message || ''}`);
    await assert.rejects(() => realDriver.ensureDatabaseExists(), refused);
    await assert.rejects(() => realDriver.databaseExists(), refused);
  });

  it('converts question mark placeholders to postgres positional parameters in query', async () => {
    await db.query('SELECT * FROM "users" WHERE "email" = ? AND "status" = ?', ['testdstrn.xyz', 'active']);

    assert.equal(executedQueries.length, 1);
    assert.equal(executedQueries[0].sql, 'SELECT * FROM "users" WHERE "email" = $1 AND "status" = $2');
    assert.deepEqual(executedQueries[0].params, ['testdstrn.xyz', 'active']);
  });

  it('compiles insert with returning clause and resolves insertId', async () => {
    const res = await db.insert('users', { name: 'satou', email: 'satoudstrn.xyz' });

    assert.equal(executedQueries.length, 2);
    const insertQuery = executedQueries.find(q => q.sql.startsWith('INSERT INTO'));
    assert.ok(insertQuery);
    assert.ok(insertQuery.sql.includes('RETURNING "id"'));
    assert.ok(insertQuery.sql.includes('$1') && insertQuery.sql.includes('$2'));
    assert.equal(res.insertId, 42);
    assert.ok(Array.isArray(res));
    assert.equal(res.length, 1);
    assert.deepEqual(res[0], { id: 42 });
    assert.equal(res.affectedRows, 1);

    executedQueries.length = 0;
    await db.insert('users', { name: 'tarou', email: 'taroudstrn.xyz' });
    assert.equal(executedQueries.length, 1);
  });

  it('omits returning clause when table has no primary key', async () => {
    const pkMockClient = {
      query: async (sql, params = []) => {
        executedQueries.push({ sql, params });
        if (/SELECT kcu\.column_name/i.test(sql)) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 1 };
      },
      release: () => { }
    };
    const testDb = new DB({ driver: 'pgsql', name: 'test_db' });
    getDriverState(testDb.driver).pool = { query: pkMockClient.query, connect: async () => pkMockClient, end: async () => { } };

    executedQueries.length = 0;
    await testDb.insert('role_user', { role_id: 1, user_id: 2 });
    const insertQuery = executedQueries.find(q => q.sql.startsWith('INSERT INTO'));
    assert.ok(insertQuery);
    assert.ok(!insertQuery.sql.includes('RETURNING'));
  });

  it('captures string uuid primary key in insertId', async () => {
    const uuidMockClient = {
      query: async (sql, params = []) => {
        executedQueries.push({ sql, params });
        if (/SELECT kcu\.column_name/i.test(sql)) {
          return { rows: [{ column_name: 'uuid' }], rowCount: 1 };
        }
        if (/INSERT INTO/i.test(sql)) {
          return { rows: [{ uuid: 'uuid-1234-abcd' }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => { }
    };
    const testDb = new DB({ driver: 'pgsql', name: 'test_db' });
    getDriverState(testDb.driver).pool = { query: uuidMockClient.query, connect: async () => uuidMockClient, end: async () => { } };

    const res = await testDb.insert('accounts', { name: 'corp' });
    assert.equal(res.insertId, 'uuid-1234-abcd');
  });

  it('converts placeholders properly inside transactions and makeTxDb', async () => {
    await db.transaction(async () => {
      await db.query('UPDATE "users" SET "name" = ? WHERE "id" = ?', ['tarou', 10]);
    });

    const updateQuery = executedQueries.find(q => q.sql.startsWith('UPDATE'));
    assert.ok(updateQuery);
    assert.equal(updateQuery.sql, 'UPDATE "users" SET "name" = $1 WHERE "id" = $2');
    assert.deepEqual(updateQuery.params, ['tarou', 10]);

    const txSqlSequence = executedQueries.map(q => q.sql);
    assert.ok(txSqlSequence.includes('BEGIN'));
    assert.ok(txSqlSequence.includes('COMMIT'));
  });

  it('delegates driverName and grammar in makeTxDb for schema builders', () => {
    const txDb = makeTxDb(db, mockClient);
    assert.equal(txDb.driverName, 'pgsql');
    assert.ok(txDb.grammar instanceof PostgreSqlGrammar);

    const schema = makeSchema(txDb);
    assert.ok(schema);
  });

  it('maps postgresql 23505 unique constraint violation with callsite', () => {
    const pgError = new Error('duplicate key value violates unique constraint "users_email_unique"');
    pgError.code = '23505';

    const callerLine = (new Error()).stack;
    const diag = driver.wrapError(pgError, 'INSERT INTO "users" ("email") VALUES ($1)', ['dupdstrn.xyz'], {
      table: 'users',
      callerStack: callerLine
    });

    assert.ok(diag.isDiagnostic);
    assert.equal(diag.code, '23505');
    assert.equal(diag.for, 'users.users_email_unique');
    assert.ok(diag.tip.includes('violates unique constraint'));
    assert.ok(diag.at, 'must capture caller line');

    const rendered = DiagnosticError.render(diag);
    assert.ok(rendered.some(l => l.includes('at: ')));
    assert.ok(rendered.some(l => l.includes('tip: ')));
  });

  it('maps postgresql 42703 undefined column error', () => {
    const pgError = new Error('column "non_existent" of relation "users" does not exist');
    pgError.code = '42703';

    const diag = driver.wrapError(pgError, 'SELECT "non_existent" FROM "users"', [], { table: 'users' });
    assert.ok(diag.isDiagnostic);
    assert.equal(diag.code, '42703');
    assert.equal(diag.for, 'users.non_existent');
    assert.ok(diag.tip.includes('does not have column "non_existent"'));
  });

  it('maps postgresql 42P01 undefined table error', () => {
    const pgError = new Error('relation "missing_table" does not exist');
    pgError.code = '42P01';

    const diag = driver.wrapError(pgError, 'SELECT * FROM "missing_table"', []);
    assert.ok(diag.isDiagnostic);
    assert.equal(diag.code, '42P01');
    assert.equal(diag.for, 'missing_table');
    assert.ok(diag.tip.includes('run migrations'));
  });

  it('maps postgresql 23503 foreign key violation error', () => {
    const pgError = new Error('insert or update on table "posts" violates foreign key constraint "posts_user_id_fkey"');
    pgError.code = '23503';

    const diag = driver.wrapError(pgError, 'INSERT INTO "posts" ("user_id") VALUES ($1)', [999], { table: 'posts' });
    assert.ok(diag.isDiagnostic);
    assert.equal(diag.code, '23503');
    assert.equal(diag.for, 'posts.foreign_key');
    assert.ok(diag.tip.includes('foreign key constraint failed'));
  });

  it('converts placeholders even when string literals end with escaped backslashes', () => {
    const grammar = new PostgreSqlGrammar();
    const sql = "SELECT * FROM `users` WHERE path = 'C:\\\\' AND id = ?";
    const converted = grammar.convertPlaceholders(sql);
    assert.equal(converted, 'SELECT * FROM "users" WHERE path = \'C:\\\\\' AND id = $1');
  });

  it('does not set insertId on select queries', async () => {
    mockClient.query = async (sql) => {
      executedQueries.push({ sql });
      return { rows: [{ id: 101, email: 'userdstrn.xyz' }], rowCount: 1 };
    };

    const rows = await db.query('SELECT id, email FROM "users" WHERE "id" = ?', [101]);
    assert.equal(rows.length, 1);
    assert.equal(rows.insertId, undefined);
  });

  it('defaults insertId to 0 on update and delete queries in postgresql', async () => {
    mockClient.query = async (sql) => {
      executedQueries.push({ sql });
      return { rows: [], rowCount: 1 };
    };

    const updateRes = await db.query('UPDATE "users" SET "name" = ? WHERE "id" = ?', ['satou', 1]);
    assert.equal(Array.isArray(updateRes), false);
    assert.equal(updateRes.insertId, 0);
    assert.equal(updateRes.affectedRows, 1);

    const deleteRes = await db.query('DELETE FROM "users" WHERE "id" = ?', [1]);
    assert.equal(Array.isArray(deleteRes), false);
    assert.equal(deleteRes.insertId, 0);
    assert.equal(deleteRes.affectedRows, 1);
  });

  it('creates active record instance with string uuid primary key', async () => {
    const { default: Model } = await import('../core/database/Model.js');
    class Account extends Model {
      static table = 'accounts';
      static primaryKey = 'id';
      static guarded = [];
    }
    const prevApp = getActiveApp();
    setActiveApp({ db });
    mockClient.query = async (sql, params = []) => {
      executedQueries.push({ sql, params });
      if (/INSERT INTO/i.test(sql)) {
        return { rows: [{ id: 'a1b2c3d4-e5f6-7890' }], rowCount: 1 };
      }
      if (/COUNT\(\*\)/i.test(sql) && /information_schema\.tables/i.test(sql)) {
        return { rows: [{ cnt: '1' }], rowCount: 1 };
      }
      if (/SELECT/i.test(sql)) {
        return { rows: [{ id: 'a1b2c3d4-e5f6-7890', name: 'org' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    };

    try {
      const created = await Account.create({ name: 'org' });
      assert.ok(created instanceof Account);
      assert.equal(created.id, 'a1b2c3d4-e5f6-7890');
      assert.equal(created.name, 'org');
    } finally {
      if (prevApp) setActiveApp(prevApp);
      else clearActiveApp();
    }
  });

  it('preserves comments, jsonb operators, and escaped question marks in convertPlaceholders', () => {
    const grammar = new PostgreSqlGrammar();
    const sql1 = 'SELECT * FROM "users" -- does this work?\nWHERE id = ?';
    assert.equal(grammar.convertPlaceholders(sql1), 'SELECT * FROM "users" -- does this work?\nWHERE id = $1');

    const sql2 = '/* filter ? */ SELECT * FROM "users" WHERE id = ?';
    assert.equal(grammar.convertPlaceholders(sql2), '/* filter ? */ SELECT * FROM "users" WHERE id = $1');

    const sql3 = 'SELECT * FROM "items" WHERE tags ?| ? AND meta ??';
    assert.equal(grammar.convertPlaceholders(sql3), 'SELECT * FROM "items" WHERE tags ?| $1 AND meta ?');

    const sql4 = 'SELECT * FROM "items" WHERE tags \\? ?';
    assert.equal(grammar.convertPlaceholders(sql4), 'SELECT * FROM "items" WHERE tags ? $1');
  });

  it('clears primary key cache on disconnect and dropAllTables', async () => {
    const pkCache = getDriverState(driver).pkCache;
    pkCache.set('users', 'id');
    assert.equal(pkCache.has('users'), true);

    await driver.dropAllTables();
    assert.equal(pkCache.has('users'), false);

    pkCache.set('users', 'id');
    await driver.disconnect();
    assert.equal(pkCache.has('users'), false);
  });

  it('compiles batch insert and empty insert with default values', async () => {
    const customPkClient = {
      query: async (sql, params = []) => {
        executedQueries.push({ sql, params });
        if (/SELECT kcu\.column_name/i.test(sql)) {
          return { rows: [{ column_name: 'user_id' }], rowCount: 1 };
        }
        if (/INSERT INTO/i.test(sql)) {
          return { rows: [{ user_id: 101 }, { user_id: 102 }], rowCount: 2 };
        }
        return { rows: [], rowCount: 0 };
      },
      release: () => { }
    };
    const testDb = new DB({ driver: 'pgsql', name: 'test_db' });
    const testDriver = testDb.driver;
    getDriverState(testDriver).pool = { query: customPkClient.query, connect: async () => customPkClient, end: async () => { } };
    getDriverState(testDriver).verifiedTables.add('members');

    executedQueries.length = 0;
    const res = await testDb.table('members').insert([
      { name: 'm1', role: 'lead' },
      { name: 'm2', role: 'dev' }
    ]);

    assert.equal(res.insertId, 101);
    const insertQ = executedQueries.find(q => q.sql.includes('INSERT INTO "members"'));
    assert.ok(insertQ);
    assert.ok(insertQ.sql.includes('RETURNING "user_id"'));

    executedQueries.length = 0;
    await testDb.table('members').insert([{}]);
    const emptyQ = executedQueries.find(q => q.sql.includes('INSERT INTO "members"'));
    assert.ok(emptyQ);
    assert.ok(emptyQ.sql.includes('DEFAULT VALUES'));
  });

  it('uncasts boolean attributes as native booleans for postgresql', async () => {
    const { default: Model } = await import('../core/database/Model.js');
    class UserAccount extends Model {
      static tableName() { return 'user_accounts'; }
      static guarded = [];
      static casts = { is_verified: 'boolean' };
    }
    const prevApp = getActiveApp();
    setActiveApp({ db });
    getDriverState(driver).verifiedTables.add('user_accounts');
    executedQueries.length = 0;
    try {
      await UserAccount.create({ is_verified: 'true' });
      await UserAccount.create({ is_verified: 'false' });
      const inserts = executedQueries.filter(q => q.sql.startsWith('INSERT INTO'));
      assert.strictEqual(inserts[0].params[0], true);
      assert.strictEqual(inserts[1].params[0], false);
    } finally {
      if (prevApp) setActiveApp(prevApp);
      else clearActiveApp();
    }
  });

  it('compiles subquery for update and delete with limit or joins', async () => {
    executedQueries.length = 0;
    mockClient.query = async (sql, params = []) => {
      executedQueries.push({ sql, params });
      if (/SELECT kcu\.column_name/i.test(sql)) {
        return { rows: [{ column_name: 'id' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    };

    await db.table('users')
      .join('profiles', 'users.id', '=', 'profiles.user_id')
      .where('profiles.active', 1)
      .limit(5)
      .update({ status: 'active' });

    const updateQuery = executedQueries.find(q => q.sql.startsWith('UPDATE'));
    assert.ok(updateQuery);
    assert.ok(updateQuery.sql.includes('WHERE "id" IN (SELECT "users"."id" FROM "users"'));
    assert.ok(updateQuery.sql.includes('LIMIT 5'));

    executedQueries.length = 0;
    await db.table('users').where('status', 'inactive').limit(10).delete();
    const deleteQuery = executedQueries.find(q => q.sql.startsWith('DELETE'));
    assert.ok(deleteQuery);
    assert.ok(deleteQuery.sql.includes('WHERE "id" IN (SELECT "users"."id" FROM "users"'));
    assert.ok(deleteQuery.sql.includes('LIMIT 10'));
  });

  it('compiles select and join queries using double quotes via grammar', async () => {
    executedQueries.length = 0;
    mockClient.query = async (sql, params = []) => {
      executedQueries.push({ sql, params });
      return { rows: [], rowCount: 0 };
    };

    await db.table('users')
      .select('users.id', 'users.email')
      .join('posts', 'users.id', '=', 'posts.user_id')
      .where('users.status', 'active')
      .groupBy('users.id', 'users.email')
      .having('users.id', '>', 5)
      .orderBy('users.id', 'desc')
      .get();

    const selectQuery = executedQueries.find(q => q.sql.startsWith('SELECT'));
    assert.ok(selectQuery);
    assert.ok(selectQuery.sql.includes('SELECT "users"."id", "users"."email" FROM "users"'));
    assert.ok(selectQuery.sql.includes('INNER JOIN "posts" ON "users"."id" = "posts"."user_id"'));
    assert.ok(selectQuery.sql.includes('WHERE "users"."status" = $1'));
    assert.ok(selectQuery.sql.includes('GROUP BY "users"."id", "users"."email"'));
    assert.ok(selectQuery.sql.includes('HAVING "users"."id" > $2'));
    assert.ok(selectQuery.sql.includes('ORDER BY "users"."id" DESC'));
  });

  it('introspects table indexes using pg_index catalog and parses column definitions', async () => {
    mockClient.query = async (sql, params = []) => {
      executedQueries.push({ sql, params });
      return {
        rows: [
          {
            indexname: 'users_pkey',
            is_unique: true,
            is_primary: true,
            indexdef: 'CREATE UNIQUE INDEX users_pkey ON public.users USING btree (id)'
          },
          {
            indexname: 'users_email_idx',
            is_unique: true,
            is_primary: false,
            indexdef: 'CREATE UNIQUE INDEX users_email_idx ON public.users USING btree (email) WHERE (active = true)'
          }
        ],
        rowCount: 2
      };
    };

    const indexes = await driver.getTableIndexes('users');
    assert.equal(indexes.length, 2);
    assert.deepEqual(indexes[0], {
      name: 'users_pkey',
      unique: true,
      primary: true,
      columns: ['id']
    });
    assert.deepEqual(indexes[1], {
      name: 'users_email_idx',
      unique: true,
      primary: false,
      columns: ['email']
    });
  });

  it('batches double quoted select queries across postgresql tables', async () => {
    const batchQueries = [];
    const batchMockClient = {
      query: async (sql, params = []) => {
        batchQueries.push({ sql, params });
        return {
          rows: [
            { id: 1, name: 'satou' },
            { id: 2, name: 'tarou' }
          ],
          rowCount: 2
        };
      },
      release: () => { }
    };
    const batchDb = new DB({ driver: 'pgsql', name: 'test_db', batching: { enabled: true } });
    getDriverState(batchDb.driver).pool = { query: batchMockClient.query, connect: async () => batchMockClient, end: async () => { } };
    getDriverState(batchDb.driver).verifiedTables.add('users');

    const req = new Request({ method: 'GET', url: '/', headers: {} }, null);
    const RequestContext = (await import('../core/http/RequestContext.js')).default;

    await RequestContext.run(req, async () => {
      const p1 = batchDb.query('SELECT * FROM "users" WHERE "id" = ?', [1]);
      const p2 = batchDb.query('SELECT * FROM "users" WHERE "id" = ?', [2]);
      const [res1, res2] = await Promise.all([p1, p2]);
      assert.ok(res1);
      assert.ok(res2);
    });

    const inQuery = batchQueries.find(q => q.sql.includes('IN ($1, $2)') || q.sql.includes('IN (?'));
    assert.ok(inQuery);
    assert.ok(inQuery.sql.includes('"users"'));
  });

  it('discovers tables and views via information schema', async () => {
    mockClient.query = async (sql) => {
      executedQueries.push({ sql });
      if (sql.includes('information_schema.tables')) {
        return {
          rows: [
            { tablename: 'users' },
            { tablename: 'user_profiles_view' }
          ],
          rowCount: 2
        };
      }
      return { rows: [], rowCount: 0 };
    };

    const tables = await driver.getTableNames();
    assert.deepEqual(tables, ['users', 'user_profiles_view']);
  });

  it('formats DiagnosticError when pg package is required', () => {
    const err = new DiagnosticError('postgresql driver requires pg package', {
      for: 'database.driver',
      expected: 'pg package installed',
      tip: 'run "npm install pg"'
    });
    assert.ok(err.isDiagnostic);
    assert.equal(err.message, 'postgresql driver requires pg package');
  });

  it('modifies column type without enforcing not null unless explicitly specified', async () => {
    const schema = makeSchema(db);
    await schema.table('users', t => {
      t.string('email', 150).modify();
    });
    const modifyQuery = executedQueries.find(q => q.sql.includes('ALTER TABLE "users"'));
    assert.ok(modifyQuery);
    assert.ok(modifyQuery.sql.includes('ALTER COLUMN "email" TYPE VARCHAR(150)'));
    assert.ok(!modifyQuery.sql.includes('SET NOT NULL'));
    assert.ok(!modifyQuery.sql.includes('DROP NOT NULL'));
  });

  it('emits SET NOT NULL and DROP NOT NULL when explicitly specified on postgres column modify', async () => {
    const schema = makeSchema(db);
    await schema.table('users', t => {
      t.string('title', 100).notNullable().modify();
      t.string('bio', 200).nullable().modify();
    });
    const modifyQuery = executedQueries.find(q => q.sql.includes('ALTER TABLE "users"'));
    assert.ok(modifyQuery);
    assert.ok(modifyQuery.sql.includes('ALTER COLUMN "title" SET NOT NULL'));
    assert.ok(modifyQuery.sql.includes('ALTER COLUMN "bio" DROP NOT NULL'));
  });

  it('converts placeholders correctly when query contains standard strings with backslashes', () => {
    const grammar = new PostgreSqlGrammar();
    const sql = "SELECT * FROM users WHERE path = 'C:\\\\' AND age = ?";
    const converted = grammar.convertPlaceholders(sql);
    assert.equal(converted, "SELECT * FROM users WHERE path = 'C:\\\\' AND age = $1");
  });

  it('converts placeholders correctly when query contains E strings with escaped quotes', () => {
    const grammar = new PostgreSqlGrammar();
    const sql = "SELECT * FROM users WHERE name = E'O\\'Brian' AND age = ?";
    const converted = grammar.convertPlaceholders(sql);
    assert.equal(converted, "SELECT * FROM users WHERE name = E'O\\'Brian' AND age = $1");
  });

  it('destroys connection by passing rollback error to release on failed rollback', async () => {
    let releasedArg = null;
    mockClient.release = (err) => {
      releasedArg = err;
    };
    mockClient.query = async (sql) => {
      if (sql === 'BEGIN') return {};
      if (sql === 'ROLLBACK') throw new Error('connection dropped');
      return {};
    };

    const { AsyncLocalStorage } = await import('async_hooks');
    const txStorage = new AsyncLocalStorage();

    await assert.rejects(
      () => driver.transaction(async () => {
        throw new Error('application error');
      }, txStorage),
      /application error/
    );

    assert.ok(releasedArg instanceof Error);
    assert.equal(releasedArg.message, 'connection dropped');
  });

  it('extracts table name from raw insert query with returning when options.table is omitted', async () => {
    const rows = await driver.query('INSERT INTO users (name) VALUES (?) RETURNING id', ['test']);
    assert.equal(rows.insertId, 42);
  });

  it('finalizes insert rows returned without a returning clause', async () => {
    getDriverState(driver).pkCache.set('users', 'id');
    mockClient.query = async (sql) => {
      executedQueries.push({ sql });
      if (/INSERT INTO/i.test(sql)) {
        return { rows: [{ id: 77, name: 'satou' }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    };

    const res = await driver.query('INSERT INTO users (name) VALUES (?)', ['satou']);
    assert.equal(res.length, 1);
    assert.equal(res.insertId, 77);
    assert.equal(res.affectedRows, 1);
    assert.equal(res.changedRows, 1);
  });

  it('compiles returning clause with multiple columns in array properly quoted', () => {
    const grammar = new PostgreSqlGrammar();
    const sql = grammar.compileInsert('users', ['name', 'email'], ['id', 'email', 'created_at']);
    assert.ok(sql.includes('RETURNING "id", "email", "created_at"'));

    const batchSql = grammar.compileInsertBatch('users', ['name', 'email'], 2, ['id', 'email']);
    assert.ok(batchSql.includes('RETURNING "id", "email"'));

    const emptySql = grammar.compileInsert('users', ['name'], []);
    assert.equal(emptySql.includes('RETURNING'), false);

    const emptyBatchSql = grammar.compileInsertBatch('users', ['name'], 2, []);
    assert.equal(emptyBatchSql.includes('RETURNING'), false);
  });

  it('emits enum check and numeric decimal on postgres grammar', () => {
    const grammar = new PostgreSqlGrammar();
    const enumSql = grammar.compileColumn({ name: 'status', type: "ENUM('active','inactive')", nullable: false });
    assert.ok(enumSql.includes('VARCHAR(255)'));
    assert.ok(enumSql.includes(`CHECK ("status" IN ('active', 'inactive'))`));
    const decimalSql = grammar.compileColumn({ name: 'price', type: 'DECIMAL', length: '10,2', nullable: false });
    assert.ok(decimalSql.includes('NUMERIC(10,2)'));
  });

  it('emits enum check on sqlite grammar', () => {
    const grammar = new SqliteGrammar();
    const sql = grammar.compileColumn({ name: 'status', type: "ENUM('active','inactive')", nullable: false });
    assert.ok(sql.includes('TEXT'));
    assert.ok(sql.includes(`CHECK (\`status\` IN ('active', 'inactive'))`));
  });
});