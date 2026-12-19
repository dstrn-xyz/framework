/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createGrammar, createDriver } from '../core/database/index.js';
import MySqlGrammar from '../core/database/MySqlGrammar.js';
import { getDriverState } from './_internals.js';
import PostgreSqlGrammar from '../core/database/PostgreSqlGrammar.js';
import SqliteGrammar from '../core/database/SqliteGrammar.js';
import MySqlDriver from '../core/database/MySqlDriver.js';
import PostgreSqlDriver from '../core/database/PostgreSqlDriver.js';
import SqliteDriver from '../core/database/SqliteDriver.js';
import DiagnosticError from '../core/diagnostics/DiagnosticError.js';
import Database from '../core/database/Database.js';

describe('database drivers and grammars', () => {
  it('creates correct grammar instances via factory', () => {
    assert.ok(createGrammar('mysql') instanceof MySqlGrammar);
    assert.ok(createGrammar('pgsql') instanceof PostgreSqlGrammar);
    assert.ok(createGrammar('sqlite') instanceof SqliteGrammar);

    assert.throws(() => createGrammar('postgres'), {
      name: 'DiagnosticError',
      message: /unsupported database driver/
    });
    assert.throws(() => createGrammar('postgresql'), {
      name: 'DiagnosticError',
      message: /unsupported database driver/
    });
    assert.throws(() => createGrammar('sqlite3'), {
      name: 'DiagnosticError',
      message: /unsupported database driver/
    });
    assert.throws(() => createGrammar('oracle'), {
      name: 'DiagnosticError',
      message: /unsupported database driver/
    });
  });

  it('creates correct driver instances via factory', () => {
    const myGrammar = new MySqlGrammar();
    const pgGrammar = new PostgreSqlGrammar();
    const sqGrammar = new SqliteGrammar();

    assert.ok(createDriver('mysql', {}, myGrammar) instanceof MySqlDriver);
    assert.ok(createDriver('pgsql', {}, pgGrammar) instanceof PostgreSqlDriver);
    assert.ok(createDriver('sqlite', { name: ':memory:' }, sqGrammar) instanceof SqliteDriver);

    assert.equal(myGrammar.supportsTransactionalSchema, false);
    assert.equal(pgGrammar.supportsTransactionalSchema, true);
    assert.equal(sqGrammar.supportsTransactionalSchema, true);

    assert.throws(() => createDriver('postgres', {}, pgGrammar), {
      name: 'DiagnosticError',
      message: /unsupported database driver/
    });
    assert.throws(() => createDriver('sqlite3', { name: ':memory:' }, sqGrammar), {
      name: 'DiagnosticError',
      message: /unsupported database driver/
    });
    assert.throws(() => createDriver('mongo', {}, myGrammar), {
      name: 'DiagnosticError',
      message: /unsupported database driver/
    });
  });

  describe('mysql grammar compilation', () => {
    const grammar = new MySqlGrammar();

    it('wraps identifiers with backticks', () => {
      assert.equal(grammar.wrapIdentifier('users'), '`users`');
      assert.equal(grammar.wrapTable('users'), '`users`');
      assert.equal(grammar.wrapColumn('users.email'), '`users`.`email`');
      assert.equal(grammar.wrapColumn('count as total'), '`count` AS `total`');
    });

    it('compiles insert with placeholder unchanged', () => {
      const sql = grammar.compileInsert('users', ['name', 'email']);
      assert.equal(sql, 'INSERT INTO `users` (`name`, `email`) VALUES (?, ?)');
    });

    it('compiles batch insert', () => {
      const sql = grammar.compileInsertBatch('users', ['name', 'email'], 2);
      assert.equal(sql, 'INSERT INTO `users` (`name`, `email`) VALUES (?, ?), (?, ?)');
    });

    it('compiles upsert statement using universal values syntax', () => {
      const sql = grammar.compileUpsert('sessions', ['id', 'data'], ['data'], ['id']);
      assert.equal(sql, 'INSERT INTO `sessions` (`id`, `data`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `data` = VALUES(`data`)');
    });

    it('compiles table creation with innodb utf8mb4 engine', () => {
      const sql = grammar.compileTableCreation('users', '`id` INT NOT NULL AUTO_INCREMENT', 'PRIMARY KEY (`id`)', '');
      assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS `users`'));
      assert.ok(sql.includes('ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'));
    });

    it('compiles column types', () => {
      assert.equal(
        grammar.compileColumn({ type: 'INT', name: 'id', autoIncrement: true }),
        '`id` INT NOT NULL AUTO_INCREMENT'
      );
      assert.equal(
        grammar.compileColumn({ type: 'VARCHAR', name: 'email', length: 255, nullable: false }),
        '`email` VARCHAR(255) NOT NULL'
      );
    });

    it('formats values using mysql escaping rules', () => {
      assert.equal(grammar.formatValue("it's\\test"), "'it''s\\\\test'");
    });
  });

  describe('postgresql grammar compilation', () => {
    const grammar = new PostgreSqlGrammar();

    it('wraps identifiers with double quotes', () => {
      assert.equal(grammar.wrapIdentifier('users'), '"users"');
      assert.equal(grammar.wrapTable('users'), '"users"');
      assert.equal(grammar.wrapColumn('users.email'), '"users"."email"');
      assert.equal(grammar.wrapColumn('count as total'), '"count" AS "total"');
    });

    it('converts ? placeholders to positional $1, $2', () => {
      const converted = grammar.convertPlaceholders('SELECT * FROM users WHERE name = ? AND age > ?');
      assert.equal(converted, 'SELECT * FROM users WHERE name = $1 AND age > $2');
    });

    it('compiles insert and appends RETURNING id', () => {
      const sql = grammar.compileInsert('users', ['name', 'email']);
      assert.equal(sql, 'INSERT INTO "users" ("name", "email") VALUES (?, ?) RETURNING "id"');
    });

    it('compiles column types to postgres standards: SERIAL, BIGSERIAL, JSONB, TIMESTAMP', () => {
      assert.equal(
        grammar.compileColumn({ type: 'INT', name: 'id', autoIncrement: true }),
        '"id" SERIAL PRIMARY KEY'
      );
      assert.equal(
        grammar.compileColumn({ type: 'BIGINT', name: 'id', autoIncrement: true }),
        '"id" BIGSERIAL PRIMARY KEY'
      );
      assert.equal(
        grammar.compileColumn({ type: 'JSON', name: 'meta', nullable: true }),
        '"meta" JSONB NULL'
      );
      assert.equal(
        grammar.compileColumn({ type: 'DATETIME', name: 'created_at', nullable: false }),
        '"created_at" TIMESTAMP NOT NULL'
      );
      assert.equal(
        grammar.compileColumn({ type: 'TINYINT', name: 'is_active', nullable: false }),
        '"is_active" BOOLEAN NOT NULL'
      );
    });

    it('compiles composite primary keys with autoIncrement without dropping constraint', () => {
      assert.equal(
        grammar.compileColumn({ type: 'INT', name: 'id', autoIncrement: true, isCompositePrimary: true }),
        '"id" SERIAL NOT NULL'
      );
      const idxSql = grammar.compileTableIndexes([
        { type: 'primary', cols: ['id', 'tenant_id'] }
      ], [{ name: 'id', autoIncrement: true }, { name: 'tenant_id' }]);
      assert.equal(idxSql, 'PRIMARY KEY ("id", "tenant_id")');
    });

    it('formats values using standard ansi escaping rules', () => {
      assert.equal(grammar.formatValue("it's\\test"), "'it''s\\test'");
      assert.equal(grammar.formatValue(true), 'TRUE');
    });
  });

  describe('sqlite grammar compilation', () => {
    const grammar = new SqliteGrammar();

    it('wraps identifiers with backticks or quotes', () => {
      assert.equal(grammar.wrapIdentifier('users'), '`users`');
      assert.equal(grammar.wrapTable('users'), '`users`');
      assert.equal(grammar.wrapColumn('users.email'), '`users`.`email`');
    });

    it('compiles empty column insert to DEFAULT VALUES', () => {
      const sql = grammar.compileInsert('users', []);
      assert.equal(sql, 'INSERT INTO `users` DEFAULT VALUES');
    });

    it('compiles column types with INTEGER PRIMARY KEY AUTOINCREMENT', () => {
      assert.equal(
        grammar.compileColumn({ type: 'INT', name: 'id', autoIncrement: true }),
        '`id` INTEGER PRIMARY KEY AUTOINCREMENT'
      );
      assert.equal(
        grammar.compileColumn({ type: 'VARCHAR', name: 'name', nullable: false }),
        '`name` VARCHAR NOT NULL'
      );
      assert.equal(
        grammar.compileColumn({ type: 'JSON', name: 'payload', nullable: true }),
        '`payload` TEXT NULL'
      );
    });

    it('formats values using standard ansi escaping rules', () => {
      assert.equal(grammar.formatValue("it's\\test"), "'it''s\\test'");
      assert.equal(grammar.formatValue(true), '1');
    });
  });

  describe('diagnostic error mapping across all engines', () => {
    it('maps mysql error codes to actionable diagnostics', () => {
      const mysqlDup = new Error("Duplicate entry 'satou@dstrn.xyz' for key 'users.users_email_unique'");
      mysqlDup.errno = 1062;
      mysqlDup.code = 'ER_DUP_ENTRY';

      const diag = DiagnosticError.fromDatabaseError(mysqlDup, { table: 'users' });
      assert.ok(diag.isDiagnostic);
      assert.equal(diag.for, 'users.users_email_unique');
      assert.ok(diag.tip.includes('violates unique constraint'));
    });

    it('maps postgresql sqlstate codes to actionable diagnostics', () => {
      const pgDup = new Error('duplicate key value violates unique constraint "users_email_unique"');
      pgDup.code = '23505';
      pgDup.constraint = 'users_email_unique';
      pgDup.detail = 'Key (email)=(satou@dstrn.xyz) already exists.';

      const diag = DiagnosticError.fromDatabaseError(pgDup, { table: 'users' });
      assert.ok(diag.isDiagnostic);
      assert.ok(diag.for.includes('unique'));
      assert.ok(diag.tip.includes('unique constraint'));

      const pgMissingCol = new Error('column "bio" does not exist');
      pgMissingCol.code = '42703';
      const colDiag = DiagnosticError.fromDatabaseError(pgMissingCol, { table: 'users' });
      assert.ok(colDiag.for.includes('bio'));
      assert.ok(colDiag.tip.includes('does not have column "bio"'));

      const pgMissingTable = new Error('relation "orders" does not exist');
      pgMissingTable.code = '42P01';
      const tableDiag = DiagnosticError.fromDatabaseError(pgMissingTable);
      assert.ok(tableDiag.for.includes('orders') || tableDiag.tip.includes('orders'));
    });

    it('maps sqlite error codes to actionable diagnostics', () => {
      const sqDup = new Error('UNIQUE constraint failed: users.email');
      sqDup.code = 'SQLITE_CONSTRAINT_UNIQUE';

      const diag = DiagnosticError.fromDatabaseError(sqDup, { table: 'users' });
      assert.ok(diag.isDiagnostic);
      assert.ok(diag.for.includes('email') || diag.tip.includes('unique constraint'));

      const sqMissing = new Error('no such table: orders');
      sqMissing.code = 'SQLITE_ERROR';

      const tableDiag = DiagnosticError.fromDatabaseError(sqMissing);
      assert.ok(tableDiag.tip.includes('dstrn migrate'));
    });

    it('defines introspection methods hasTable and getTableIndexes on driver base', async () => {
      const DriverClass = (await import('../core/database/Driver.js')).default;
      const driver = new DriverClass({}, new MySqlGrammar());
      assert.equal(typeof driver.hasTable, 'function');
      assert.equal(typeof driver.getTableIndexes, 'function');
      assert.equal(await driver.hasTable('users'), false);
      assert.deepEqual(await driver.getTableIndexes('users'), []);
    });

    it('introspects table indexes in sqlite driver and preserves rowid primary key', async () => {
      const driver = new SqliteDriver({ name: ':memory:' }, new SqliteGrammar());
      driver.query = async (sql) => {
        if (sql.includes('PRAGMA index_list')) {
          return [
            { name: 'users_email_idx', unique: 1, origin: 'c' }
          ];
        }
        if (sql.includes('PRAGMA index_info')) {
          return [{ name: 'email' }];
        }
        if (sql.includes('PRAGMA table_info')) {
          return [
            { name: 'id', pk: 1 },
            { name: 'email', pk: 0 }
          ];
        }
        return [];
      };

      const indexes = await driver.getTableIndexes('users');
      assert.equal(indexes.length, 2);
      const pkIndex = indexes.find(i => i.primary);
      assert.ok(pkIndex);
      assert.deepEqual(pkIndex.columns, ['id']);
      const emailIndex = indexes.find(i => i.name === 'users_email_idx');
      assert.ok(emailIndex);
      assert.equal(emailIndex.unique, true);
      assert.equal(emailIndex.primary, false);
    });

    it('preserves Uint8Array binary parameters in sqlite without json serialization', async () => {
      const driver = new SqliteDriver({ name: ':memory:' }, new SqliteGrammar());
      await driver.query('CREATE TABLE blobs (data BLOB)');

      const binaryData = new Uint8Array([1, 2, 3, 4]);
      await driver.query('INSERT INTO blobs (data) VALUES (?)', [binaryData]);
      const rows = await driver.query('SELECT data FROM blobs');
      assert.equal(rows.length, 1);
      assert.deepEqual(Array.from(rows[0].data), [1, 2, 3, 4]);
    });

    it('standardizes mysql mutation and query return shapes', async () => {
      const driver = new MySqlDriver({}, new MySqlGrammar());
      getDriverState(driver).pool = {
        async execute(sql) {
          if (sql.startsWith('INSERT')) {
            return [{ affectedRows: 1, changedRows: 0, insertId: 42, warningStatus: 0 }];
          }
          if (sql.startsWith('UPDATE')) {
            return [{ affectedRows: 2, changedRows: 2, insertId: 0 }];
          }
          if (sql.startsWith('DELETE')) {
            return [{ affectedRows: 1, changedRows: 0, insertId: 0 }];
          }
          return [[{ id: 1, name: 'satou' }]];
        }
      };

      const insertRes = await driver.query('INSERT INTO users (name) VALUES (?)', ['satou']);
      assert.deepEqual(insertRes, { affectedRows: 1, changedRows: 0, insertId: 42 });

      const updateRes = await driver.query('UPDATE users SET name = ? WHERE id = ?', ['tarou', 1]);
      assert.deepEqual(updateRes, { affectedRows: 2, changedRows: 2, insertId: 0 });

      const deleteRes = await driver.query('DELETE FROM users WHERE id = ?', [1]);
      assert.deepEqual(deleteRes, { affectedRows: 1, changedRows: 0, insertId: 0 });

      const selectRes = await driver.query('SELECT * FROM users');
      assert.deepEqual(selectRes, [{ id: 1, name: 'satou' }]);
    });

    it('routes EXPLAIN metadata queries to text protocol query method', async () => {
      const driver = new MySqlDriver({}, new MySqlGrammar());
      let queryUsed = false;
      let executeUsed = false;
      getDriverState(driver).pool = {
        async query(sql) {
          queryUsed = true;
          return [[{ id: 1, select_type: 'SIMPLE', table: 'users' }]];
        },
        async execute(sql) {
          executeUsed = true;
          return [[{ id: 1, select_type: 'SIMPLE', table: 'users' }]];
        }
      };

      const res = await driver.query('EXPLAIN SELECT * FROM users');
      assert.equal(queryUsed, true);
      assert.equal(executeUsed, false);
      assert.equal(res.length, 1);
    });

    it('deduplicates concurrent getTableColumns calls using shared promise', async () => {
      const driver = new SqliteDriver({ name: ':memory:' }, new SqliteGrammar());
      const state = getDriverState(driver);
      let introspectCalls = 0;
      state.fetchTableColumns = async () => {
        introspectCalls++;
        await new Promise(resolve => setTimeout(resolve, 5));
        return new Set(['id', 'name']);
      };

      const [cols1, cols2] = await Promise.all([
        driver.getTableColumns('users'),
        driver.getTableColumns('users')
      ]);

      assert.equal(introspectCalls, 1);
      assert.deepEqual(cols1, cols2);
      assert.deepEqual(cols1, new Set(['id', 'name']));

      driver.clearCaches();
      assert.equal(state.columnPromises.size, 0);
    });

    it('shares one sqlite table info probe between primary key and column lookups', async () => {
      const driver = new SqliteDriver({ name: ':memory:' }, new SqliteGrammar());
      let pragmaCalls = 0;
      driver.query = async (sql) => {
        if (sql.includes('PRAGMA table_info')) {
          pragmaCalls++;
          return [
            { name: 'id', pk: 1 },
            { name: 'email', pk: 0 }
          ];
        }
        return [];
      };

      const [pk, cols] = await Promise.all([
        driver.getPrimaryKeys('users'),
        driver.getTableColumns('users')
      ]);
      assert.equal(pk, 'id');
      assert.deepEqual(cols, new Set(['id', 'email']));
      assert.equal(pragmaCalls, 1);

      await driver.getPrimaryKeys('users');
      assert.equal(pragmaCalls, 1);

      driver.clearCaches();
      await driver.getPrimaryKeys('users');
      assert.equal(pragmaCalls, 2);
    });

    it('does not repopulate caches from a stale describe probe after clear', async () => {
      const driver = new MySqlDriver({}, new MySqlGrammar());
      const resolvers = [];
      getDriverState(driver).pool = {
        query(sql) {
          if (sql.includes('DESCRIBE')) {
            return new Promise((resolve) => { resolvers.push(resolve); });
          }
          return Promise.resolve([[]]);
        }
      };

      const staleProbe = driver.getTableColumns('users');
      driver.clearCaches();
      const freshProbe = driver.getTableColumns('users');
      assert.equal(resolvers.length, 2);

      resolvers[1]([[{ Field: 'id', Key: 'PRI' }, { Field: 'freshcol', Key: '' }]]);
      assert.deepEqual(await freshProbe, new Set(['id', 'freshcol']));

      resolvers[0]([[{ Field: 'uuid', Key: 'PRI' }, { Field: 'stalecol', Key: '' }]]);
      await staleProbe;

      assert.deepEqual(await driver.getTableColumns('users'), new Set(['id', 'freshcol']));
      assert.equal(await driver.getPrimaryKeys('users'), 'id');
    });

    it('returns null instead of throwing when the mysql primary key probe hits a missing table', async () => {
      const driver = new MySqlDriver({}, new MySqlGrammar());
      let describeCalls = 0;
      getDriverState(driver).pool = {
        async query(sql) {
          if (sql.includes('DESCRIBE')) {
            describeCalls++;
            const err = new Error("Table 'test_db.missing' doesn't exist");
            err.code = 'ER_NO_SUCH_TABLE';
            throw err;
          }
          return [[]];
        }
      };

      assert.equal(await driver.getPrimaryKeys('missing'), null);
      assert.equal(await driver.getPrimaryKeys('missing'), null);
      assert.equal(describeCalls, 2);
      assert.deepEqual(await driver.getTableColumns('missing'), new Set());
    });

    it('finalizes returning rows with the same shape in mysql and sqlite', async () => {
      const mysqlDriver = new MySqlDriver({}, new MySqlGrammar());
      getDriverState(mysqlDriver).pool = {
        async execute(sql) {
          if (/INSERT/i.test(sql)) return [[{ id: 9, name: 'satou' }]];
          return [[{ id: 1 }]];
        },
        async query(sql) {
          if (/DESCRIBE/i.test(sql)) return [[{ Field: 'id', Key: 'PRI' }]];
          return [[{ id: 1 }]];
        }
      };
      getDriverState(mysqlDriver).pkCache.set('users', 'id');
      const mysqlRes = await mysqlDriver.query('INSERT INTO users (name) VALUES (?) RETURNING id', ['satou']);
      assert.equal(mysqlRes.length, 1);
      assert.equal(mysqlRes.insertId, 9);
      assert.equal(mysqlRes.affectedRows, 1);
      assert.equal(mysqlRes.changedRows, 1);

      const sqliteDriver = new SqliteDriver({ name: ':memory:' }, new SqliteGrammar());
      await sqliteDriver.query('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)');
      const sqliteRes = await sqliteDriver.query('INSERT INTO users (name) VALUES (?) RETURNING id', ['satou']);
      assert.equal(sqliteRes.length, 1);
      assert.equal(sqliteRes.insertId, 1);
      assert.equal(sqliteRes.affectedRows, 1);
      assert.equal(sqliteRes.changedRows, 1);
      await sqliteDriver.disconnect();
    });

    it('verifies a single table through hasTable', async () => {
      const driver = new PostgreSqlDriver({}, new PostgreSqlGrammar());
      getDriverState(driver).pool = {
        async query() {
          return { rows: [{ tablename: 'other' }], rowCount: 1 };
        }
      };
      let hasTableCalls = 0;
      driver.hasTable = async (table) => {
        hasTableCalls++;
        assert.equal(table, 'users');
        return true;
      };

      await driver.ensureTableExists('users');
      assert.equal(hasTableCalls, 1);
      assert.equal(getDriverState(driver).verifiedTables.has('users'), true);

      const missingDriver = new PostgreSqlDriver({}, new PostgreSqlGrammar());
      getDriverState(missingDriver).pool = {
        async query() {
          return { rows: [], rowCount: 0 };
        }
      };
      missingDriver.hasTable = async () => false;
      await assert.rejects(
        () => missingDriver.ensureTableExists('ghosts'),
        (err) => err.isDiagnostic && /table 'ghosts' does not exist/.test(err.message)
      );
    });

    it('ends the pool and clears caches on disconnect from the driver base', async () => {
      for (const driver of [new MySqlDriver({}, new MySqlGrammar()), new PostgreSqlDriver({}, new PostgreSqlGrammar())]) {
        const state = getDriverState(driver);
        let ended = false;
        state.pool = { end: async () => { ended = true; } };
        state.pkCache.set('users', 'id');

        await driver.disconnect();
        assert.equal(ended, true);
        assert.equal(state.pool, null);
        assert.equal(state.pkCache.has('users'), false);
      }
    });

    it('always stringifies json cast values through the shared uncast data op', async () => {
      const { default: Model } = await import('../core/database/Model.js');
      const { uncastData } = await import('../core/database/SqlHelpers.js');
      class MetaUser extends Model {
        static table = 'users';
        static guarded = [];
        static casts = { meta: 'json' };
      }

      assert.equal(uncastData(MetaUser, { meta: 'raw' }).meta, '"raw"');
      assert.equal(uncastData(MetaUser, { meta: { theme: 'dark' } }).meta, '{"theme":"dark"}');
      assert.equal(uncastData(MetaUser, { extra: { a: 1 } }).extra, '{"a":1}');
      const stamp = new Date('2026-01-02T03:04:05.000Z');
      assert.equal(uncastData(MetaUser, { stamp }).stamp, stamp);
      assert.equal(uncastData(MetaUser, null), null);
    });
  });

  describe('driver config and error throws', () => {
    it('constructs a real mysql pool with mapped config without connecting', async () => {
      const driver = new MySqlDriver({
        host: 'db.internal',
        port: '3307',
        user: 'svc',
        pass: 'secret',
        name: 'appdb',
        connectionLimit: 9
      }, new MySqlGrammar());
      const pool = driver.pool;
      try {
        assert.strictEqual(driver.pool, pool);
        const inner = pool.pool.config;
        assert.equal(inner.connectionConfig.host, 'db.internal');
        assert.equal(inner.connectionConfig.port, 3307);
        assert.equal(inner.connectionConfig.user, 'svc');
        assert.equal(inner.connectionConfig.password, 'secret');
        assert.equal(inner.connectionConfig.database, 'appdb');
        assert.equal(inner.connectionLimit, 9);
      } finally {
        await pool.end();
      }
    });

    it('mysql pool falls back to documented defaults', async () => {
      const driver = new MySqlDriver({}, new MySqlGrammar());
      const pool = driver.pool;
      try {
        const inner = pool.pool.config;
        assert.equal(inner.connectionConfig.host, 'localhost');
        assert.equal(inner.connectionConfig.port, 3306);
        assert.equal(inner.connectionConfig.user, 'root');
        assert.equal(inner.connectionLimit, 10);
        assert.equal(inner.waitForConnections, true);
        assert.equal(inner.queueLimit, 0);
      } finally {
        await pool.end();
      }
    });

    it('mysql ensureDatabaseExists and databaseExists attempt a connection and wrap refusal', async () => {
      const net = await import('node:net');
      const probe = net.createServer();
      await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
      const closedPort = probe.address().port;
      await new Promise((resolve) => probe.close(resolve));

      const driver = new MySqlDriver({
        host: '127.0.0.1',
        port: closedPort,
        user: 'svc',
        pass: 'secret',
        name: 'appdb'
      }, new MySqlGrammar());

      const refused = (err) => err.isDiagnostic && /ECONNREFUSED|connect/i.test(`${err.message} ${err.cause?.message || ''}`);
      await assert.rejects(() => driver.ensureDatabaseExists(), refused);
      await assert.rejects(() => driver.databaseExists(), refused);
    });

    it('wraps throwing mysql pool errors into DiagnosticError through Database', async () => {
      const db = new Database({ driver: 'mysql', name: 'test_db' });
      getDriverState(db.driver).pool = {
        async execute() {
          throw new Error('connect boom');
        },
        async query() {
          throw new Error('connect boom');
        }
      };

      await assert.rejects(
        () => db.query('SELECT * FROM users'),
        (err) => err.isDiagnostic && /connect boom/.test(err.message)
      );
      await db.close().catch(() => {});
    });

    it('wraps throwing postgresql pool errors into DiagnosticError through Database', async () => {
      const db = new Database({ driver: 'pgsql', name: 'test_db' });
      getDriverState(db.driver).pool = {
        async query() {
          throw new Error('pg connect boom');
        }
      };

      await assert.rejects(
        () => db.query('SELECT * FROM users'),
        (err) => err.isDiagnostic && /pg connect boom/.test(err.message)
      );
      await db.close().catch(() => {});
    });

    it('throws when the mysql database name is unspecified', async () => {
      const driver = new MySqlDriver({}, new MySqlGrammar());
      await assert.rejects(
        () => driver.ensureDatabaseExists(),
        (err) => err.isDiagnostic && /database name not specified/.test(err.message)
      );

      const db = new Database({ driver: 'pgsql' });
      await assert.rejects(
        () => db.ensureDatabaseExists(),
        (err) => err.isDiagnostic && /database name not specified/.test(err.message)
      );
      await db.close().catch(() => {});
    });

    it('preserves non Error throws instead of masking them during rollback cleanup', async () => {
      const pgDriver = new PostgreSqlDriver({}, new PostgreSqlGrammar());
      const rollbackErr = new Error('rollback failed');
      let releaseArg = null;
      getDriverState(pgDriver).pool = {
        async connect() {
          return {
            async query(sql) {
              if (sql === 'ROLLBACK') throw rollbackErr;
              return { rows: [], rowCount: 0 };
            },
            release(arg) { releaseArg = arg; }
          };
        }
      };

      const { AsyncLocalStorage } = await import('node:async_hooks');
      const storage = new AsyncLocalStorage();
      await assert.rejects(
        () => pgDriver.transaction(async () => { throw 'boom-string'; }, storage),
        (err) => err === 'boom-string'
      );
      assert.equal(releaseArg, rollbackErr);
      assert.equal(pgDriver.attachRollbackError('boom-string', rollbackErr), 'boom-string');
      const objectErr = new Error('object boom');
      pgDriver.attachRollbackError(objectErr, rollbackErr);
      assert.equal(objectErr.rollbackError, rollbackErr);
    });

    it('destroys mysql connections whose rollback fails instead of releasing them', async () => {
      const driver = new MySqlDriver({}, new MySqlGrammar());
      let released = false;
      let destroyed = false;
      const conn = {
        async beginTransaction() {},
        async commit() {},
        async rollback() { throw new Error('rollback boom'); },
        release() { released = true; },
        destroy() { destroyed = true; }
      };
      getDriverState(driver).pool = {
        async getConnection() { return conn; }
      };

      const { AsyncLocalStorage } = await import('node:async_hooks');
      const storage = new AsyncLocalStorage();
      await assert.rejects(
        () => driver.transaction(async () => { throw new Error('tx boom'); }, storage),
        (err) => err.message === 'tx boom' && err.rollbackError?.message === 'rollback boom'
      );
      assert.equal(destroyed, true);
      assert.equal(released, false);
    });
  });
});