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
import Database from '../core/database/Database.js';
import MigrationRunner from '../core/database/MigrationRunner.js';
import SchemaDumper from '../core/database/SchemaDumper.js';
import MigrateSquashCommand from '../console/commands/Database/MigrateSquashCommand.js';
import MigrationStatusCommand from '../console/commands/Database/MigrationStatusCommand.js';
import Terminal from '../console/Terminal.js';
import Config from '../core/support/Config.js';

describe('Migration squashing', () => {
  let tmpDir;
  let originalCwd;
  let dbPath;
  let migrationsDir;

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-squash-')));
    originalCwd = process.cwd();
    process.chdir(tmpDir);
    dbPath = path.join(tmpDir, 'test.sqlite');
    migrationsDir = path.join(tmpDir, 'database', 'migrations');
    fs.mkdirSync(migrationsDir, { recursive: true });
    Config.clear();
    Config.register('database', { driver: 'sqlite', name: dbPath });
    Config.register('app', { env: 'local', basePath: tmpDir });
  });

  afterEach(() => {
    Config.clear();
    process.chdir(originalCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('dumps sqlite schema, prunes squashed files, and boots fresh database from schema dump', async () => {
    fs.writeFileSync(path.join(migrationsDir, '001_create_users.js'), `
      export async function up({ Schema }) {
        await Schema.create('users', (table) => {
          table.increments('id');
          table.string('email').unique().notNullable();
        });
      }
    `);
    fs.writeFileSync(path.join(migrationsDir, '002_create_posts.js'), `
      export async function up({ Schema }) {
        await Schema.create('posts', (table) => {
          table.increments('id');
          table.integer('user_id').notNullable();
          table.string('title').notNullable();
        });
      }
    `);

    const db = new Database({ driver: 'sqlite', name: dbPath });
    const origLog = console.log;
    console.log = () => {};
    try {
      await MigrationRunner.migrate(migrationsDir, db);
    } finally {
      console.log = origLog;
      await db.close();
    }

    const cmd = new MigrateSquashCommand();
    console.log = () => {};
    let code;
    try {
      code = await cmd.handle(['--prune', '--force']);
    } finally {
      console.log = origLog;
    }
    assert.equal(code, 0);

    const schemaPath = SchemaDumper.defaultSchemaPath(tmpDir, 'sqlite');
    assert.ok(fs.existsSync(schemaPath));
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    assert.ok(schemaSql.includes('CREATE TABLE'));
    assert.ok(schemaSql.includes('CREATE TABLE IF NOT EXISTS migrations'));
    assert.ok(schemaSql.includes('users'));
    assert.ok(schemaSql.includes('posts'));
    assert.ok(schemaSql.includes("INSERT INTO migrations (name, batch) VALUES ('001_create_users.js', 1);"));
    assert.equal(fs.readdirSync(migrationsDir).filter(f => f.endsWith('.js')).length, 0);

    fs.writeFileSync(path.join(migrationsDir, '003_create_tags.js'), `
      export async function up({ Schema }) {
        await Schema.create('tags', (table) => {
          table.increments('id');
          table.string('name').notNullable();
        });
      }
    `);

    const freshDbPath = path.join(tmpDir, 'fresh.sqlite');
    Config.register('database', { driver: 'sqlite', name: freshDbPath });
    const freshDb = new Database({ driver: 'sqlite', name: freshDbPath });

    const migrationEvents = [];
    const origHeader = Terminal.header;
    const origItem = Terminal.item;
    const origCompletion = Terminal.completion;
    Terminal.header = (title) => migrationEvents.push({ type: 'header', title });
    Terminal.item = (name, status, opts) => migrationEvents.push({ type: 'item', name, status, opts });
    Terminal.completion = (msg) => migrationEvents.push({ type: 'completion', msg });

    console.log = () => {};
    try {
      await MigrationRunner.migrate(migrationsDir, freshDb);
      const tables = await freshDb.getTableNames();
      assert.ok(tables.includes('users'));
      assert.ok(tables.includes('posts'));
      assert.ok(tables.includes('tags'));
      const { set } = await MigrationRunner.listApplied(freshDb);
      assert.ok(set.has('001_create_users.js'));
      assert.ok(set.has('002_create_posts.js'));
      assert.ok(set.has('003_create_tags.js'));

      assert.equal(migrationEvents[0].type, 'header');
      assert.equal(migrationEvents[0].title, 'running migrations');
      assert.equal(migrationEvents[1].type, 'item');
      assert.equal(migrationEvents[1].opts?.tag, '[schema]');
    } finally {
      Terminal.header = origHeader;
      Terminal.item = origItem;
      Terminal.completion = origCompletion;
      console.log = origLog;
      await freshDb.close();
    }
  });

  it('splits sql statements while preserving quoted semicolons, comments, and trigger blocks', () => {
    const sql = `
      -- comment with ; semicolon
      BEGIN TRANSACTION;
      CREATE TABLE foo (id INTEGER PRIMARY KEY, note TEXT DEFAULT 'a;b');
      CREATE TRIGGER update_foo AFTER INSERT ON foo BEGIN UPDATE foo SET note = CASE WHEN id = 1 THEN 'one' ELSE 'other' END; UPDATE foo SET note = 'done'; END;
      /* multi line ; comment */
      INSERT INTO migrations (name, batch) VALUES ('001_foo.js', 1);
      COMMIT;
    `;
    const stmts = SchemaDumper.splitStatements(sql);
    assert.equal(stmts.length, 5);
    assert.equal(stmts[0], 'BEGIN TRANSACTION');
    assert.ok(stmts[1].includes("'a;b'"));
    assert.ok(stmts[2].includes("CASE WHEN id = 1 THEN 'one' ELSE 'other' END;"));
    assert.ok(stmts[2].includes("UPDATE foo SET note = 'done';"));
    assert.ok(stmts[3].includes('001_foo.js'));
    assert.equal(stmts[4], 'COMMIT');
  });

  it('loads schema files wrapped in explicit transaction statements safely', async () => {
    const tmpEmpty = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-tx-schema-'));
    const schemaFile = path.join(tmpEmpty, 'dump.sql');
    fs.writeFileSync(schemaFile, `
      BEGIN TRANSACTION;
      CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
      INSERT INTO items (id, name) VALUES (1, 'alpha');
      COMMIT;
    `);

    const db = new Database({ driver: 'sqlite', name: ':memory:' });
    try {
      const loadedCount = await SchemaDumper.load(db, schemaFile);
      assert.equal(loadedCount, 2);
      const rows = await db.query('SELECT * FROM items');
      assert.equal(rows.length, 1);
      assert.equal(rows[0].name, 'alpha');
    } finally {
      await db.close();
      fs.rmSync(tmpEmpty, { recursive: true, force: true });
    }
  });

  it('emits mysql views after tables to preserve dependency order', async () => {
    const mockDb = {
      driverName: 'mysql',
      query: async (sql) => {
        if (sql === 'SHOW FULL TABLES') {
          return [
            { 'Tables_in_db': 'active_users', 'Table_type': 'VIEW' },
            { 'Tables_in_db': 'users', 'Table_type': 'BASE TABLE' }
          ];
        }
        if (sql.includes('active_users')) {
          return [{ 'Create View': 'CREATE ALGORITHM=UNDEFINED VIEW `active_users` AS select `id` from `users`' }];
        }
        if (sql.includes('users')) {
          return [{ 'Create Table': 'CREATE TABLE `users` (`id` int NOT NULL)' }];
        }
        return [];
      }
    };

    const schema = await SchemaDumper.dump(mockDb, []);
    const tableIndex = schema.indexOf('CREATE TABLE `users`');
    const viewIndex = schema.indexOf('CREATE ALGORITHM=UNDEFINED VIEW `active_users`');
    assert.ok(tableIndex !== -1, 'expected users table statement');
    assert.ok(viewIndex !== -1, 'expected active_users view statement');
    assert.ok(tableIndex < viewIndex, 'table statement must precede view statement');
  });

  it('emits postgres identity and generated columns in schema dumps', async () => {
    const mockDb = {
      driverName: 'pgsql',
      query: async (sql) => {
        if (sql.includes('information_schema.columns')) {
          return [
            { column_name: 'id', data_type: 'integer', udt_name: 'int4', character_maximum_length: null, numeric_precision: null, numeric_scale: null, is_nullable: 'NO', column_default: null, is_identity: 'YES', identity_generation: 'ALWAYS', is_generated: 'NEVER', generation_expression: null },
            { column_name: 'full_name', data_type: 'text', udt_name: 'text', character_maximum_length: null, numeric_precision: null, numeric_scale: null, is_nullable: 'YES', column_default: null, is_identity: 'NO', identity_generation: null, is_generated: 'YES', generation_expression: 'first_name || last_name' },
            { column_name: 'email', data_type: 'character varying', udt_name: 'varchar', character_maximum_length: 255, numeric_precision: null, numeric_scale: null, is_nullable: 'NO', column_default: null, is_identity: 'NO', identity_generation: null, is_generated: 'NEVER', generation_expression: null }
          ];
        }
        if (sql.includes('FROM pg_tables')) {
          return [{ tablename: 'users' }];
        }
        return [];
      }
    };

    const schema = await SchemaDumper.dump(mockDb, []);
    assert.ok(schema.includes('"id" integer GENERATED ALWAYS AS IDENTITY NOT NULL'), schema);
    assert.ok(schema.includes('GENERATED ALWAYS AS (first_name || last_name) STORED'), schema);
    assert.ok(schema.includes('"email" varchar(255) NOT NULL'), schema);
  });

  it('dumps a realistic postgres schema and loads it back statement for statement', async () => {
    const columnsByTable = {
      users: [
        { column_name: 'id', data_type: 'integer', udt_name: 'int4', character_maximum_length: null, numeric_precision: null, numeric_scale: null, is_nullable: 'NO', column_default: null, is_identity: 'YES', identity_generation: 'ALWAYS', is_generated: 'NEVER', generation_expression: null },
        { column_name: 'email', data_type: 'character varying', udt_name: 'varchar', character_maximum_length: 255, numeric_precision: null, numeric_scale: null, is_nullable: 'NO', column_default: null, is_identity: 'NO', identity_generation: null, is_generated: 'NEVER', generation_expression: null },
        { column_name: 'mood', data_type: 'USER-DEFINED', udt_name: 'mood', character_maximum_length: null, numeric_precision: null, numeric_scale: null, is_nullable: 'YES', column_default: null, is_identity: 'NO', identity_generation: null, is_generated: 'NEVER', generation_expression: null },
        { column_name: 'balance', data_type: 'numeric', udt_name: 'numeric', character_maximum_length: null, numeric_precision: 10, numeric_scale: 2, is_nullable: 'NO', column_default: "'0'::numeric", is_identity: 'NO', identity_generation: null, is_generated: 'NEVER', generation_expression: null },
        { column_name: 'score', data_type: 'numeric', udt_name: 'numeric', character_maximum_length: null, numeric_precision: 5, numeric_scale: 0, is_nullable: 'YES', column_default: null, is_identity: 'NO', identity_generation: null, is_generated: 'NEVER', generation_expression: null },
        { column_name: 'full_name', data_type: 'text', udt_name: 'text', character_maximum_length: null, numeric_precision: null, numeric_scale: null, is_nullable: 'YES', column_default: null, is_identity: 'NO', identity_generation: null, is_generated: 'YES', generation_expression: "first_name || ' ' || last_name" }
      ],
      orders: [
        { column_name: 'id', data_type: 'integer', udt_name: 'int4', character_maximum_length: null, numeric_precision: null, numeric_scale: null, is_nullable: 'NO', column_default: "nextval('orders_id_seq'::regclass)", is_identity: 'NO', identity_generation: null, is_generated: 'NEVER', generation_expression: null },
        { column_name: 'user_id', data_type: 'integer', udt_name: 'int4', character_maximum_length: null, numeric_precision: null, numeric_scale: null, is_nullable: 'NO', column_default: null, is_identity: 'NO', identity_generation: null, is_generated: 'NEVER', generation_expression: null },
        { column_name: 'total', data_type: 'numeric', udt_name: 'numeric', character_maximum_length: null, numeric_precision: 12, numeric_scale: 2, is_nullable: 'NO', column_default: null, is_identity: 'NO', identity_generation: null, is_generated: 'NEVER', generation_expression: null }
      ]
    };
    const constraintsByTable = {
      users: [
        { conname: 'users_pkey', contype: 'p', condef: 'PRIMARY KEY (id)' },
        { conname: 'users_email_key', contype: 'u', condef: 'UNIQUE (email)' },
        { conname: 'users_mood_check', contype: 'c', condef: "CHECK ((mood)::text = ANY (ARRAY['happy'::character varying, 'sad'::character varying]))" }
      ],
      orders: [
        { conname: 'orders_user_id_fk', contype: 'f', condef: 'FOREIGN KEY (user_id) REFERENCES users(id)' }
      ]
    };
    const indexesByTable = {
      users: [{ indexname: 'users_email_idx', indexdef: 'CREATE INDEX users_email_idx ON public.users USING btree (email)' }],
      orders: []
    };

    const mockDb = {
      driverName: 'pgsql',
      query: async (sql, params = []) => {
        if (sql.includes("relkind = 'S'")) {
          return [{ seqname: 'orders_id_seq' }, { seqname: 'users_id_seq' }];
        }
        if (sql.includes('FROM pg_tables')) {
          return [{ tablename: 'orders' }, { tablename: 'users' }];
        }
        if (sql.includes('information_schema.columns')) {
          return columnsByTable[params[0]] || [];
        }
        if (sql.includes('pg_get_constraintdef')) {
          return constraintsByTable[params[0]] || [];
        }
        if (sql.includes('pg_get_indexdef')) {
          return indexesByTable[params[0]] || [];
        }
        if (sql.includes('FROM pg_views')) {
          return [{ viewname: 'active_users', definition: 'SELECT id FROM users WHERE active;' }];
        }
        return [];
      }
    };

    const schema = await SchemaDumper.dump(mockDb, [
      { name: '001_create_users.js', batch: 1 },
      { name: '002_create_orders.js', batch: 1 }
    ]);

    assert.ok(schema.includes('CREATE SEQUENCE IF NOT EXISTS "orders_id_seq";'), schema);
    assert.ok(schema.includes('CREATE SEQUENCE IF NOT EXISTS "users_id_seq";'), schema);
    assert.ok(schema.includes('"id" integer GENERATED ALWAYS AS IDENTITY NOT NULL'), schema);
    assert.ok(schema.includes('"email" varchar(255) NOT NULL'), schema);
    assert.ok(schema.includes('"mood" mood'), schema);
    assert.ok(schema.includes(`"balance" numeric(10, 2) DEFAULT '0'::numeric NOT NULL`), schema);
    assert.ok(schema.includes('"score" numeric(5)'), schema);
    assert.ok(schema.includes("GENERATED ALWAYS AS (first_name || ' ' || last_name) STORED"), schema);
    assert.ok(schema.includes('CONSTRAINT "users_pkey" PRIMARY KEY (id)'), schema);
    assert.ok(schema.includes('CONSTRAINT "users_email_key" UNIQUE (email)'), schema);
    assert.ok(schema.includes('CONSTRAINT "users_mood_check" CHECK'), schema);
    assert.ok(schema.includes(`"id" integer DEFAULT nextval('orders_id_seq'::regclass) NOT NULL`), schema);
    assert.ok(schema.includes('"total" numeric(12, 2) NOT NULL'), schema);
    assert.ok(schema.includes('ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_fk" FOREIGN KEY (user_id) REFERENCES users(id);'), schema);
    assert.ok(schema.includes('CREATE INDEX users_email_idx ON public.users USING btree (email);'), schema);
    assert.ok(schema.includes('CREATE OR REPLACE VIEW "active_users" AS SELECT id FROM users WHERE active;'), schema);
    assert.ok(schema.includes('CREATE TABLE IF NOT EXISTS "migrations" ("id" serial PRIMARY KEY'), schema);
    assert.ok(schema.includes("INSERT INTO migrations (name, batch) VALUES ('001_create_users.js', 1);"), schema);
    assert.ok(schema.includes("INSERT INTO migrations (name, batch) VALUES ('002_create_orders.js', 1);"), schema);

    const schemaFile = path.join(tmpDir, 'pgsql-roundtrip.sql');
    fs.writeFileSync(schemaFile, schema, 'utf8');

    const executed = [];
    const loadDb = {
      query: async (sql) => { executed.push(sql); return []; },
      transaction: async (fn) => fn()
    };
    const count = await SchemaDumper.load(loadDb, schemaFile);
    const expectedStatements = SchemaDumper.splitStatements(schema);
    assert.equal(count, expectedStatements.length);
    assert.equal(executed.length, expectedStatements.length);
    assert.ok(executed.some((s) => s.includes('CREATE SEQUENCE IF NOT EXISTS "users_id_seq"')));
    assert.ok(executed.some((s) => s.includes('CREATE TABLE "users"')));
    assert.ok(executed.some((s) => s.includes('CREATE TABLE "orders"')));
    assert.ok(executed.some((s) => s.includes('ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_fk"')));
    assert.ok(executed.some((s) => s.includes('CREATE OR REPLACE VIEW "active_users"')));
    assert.ok(executed.some((s) => s.includes('INSERT INTO migrations')));

    const bareDb = { query: async (sql) => { executed.push(sql); return []; } };
    const bareCount = await SchemaDumper.load(bareDb, schemaFile);
    assert.equal(bareCount, expectedStatements.length);
  });

  it('emits all create tables before deferred foreign keys then indexes and views', async () => {
    const column = (name) => ({
      column_name: name,
      data_type: 'integer',
      udt_name: 'int4',
      character_maximum_length: null,
      numeric_precision: null,
      numeric_scale: null,
      is_nullable: 'NO',
      column_default: null,
      is_identity: 'NO',
      identity_generation: null,
      is_generated: 'NO',
      generation_expression: null
    });
    const db = {
      driverName: 'pgsql',
      async query(sql, params = []) {
        if (sql.includes("relkind = 'S'")) return [];
        if (sql.includes('FROM pg_tables')) return [{ tablename: 'orders' }, { tablename: 'users' }];
        if (sql.includes('information_schema.columns')) {
          return params[0] === 'orders' ? [column('id'), column('user_id')] : [column('id')];
        }
        if (sql.includes('pg_index')) {
          return params[0] === 'users'
            ? [{ indexname: 'idx_users_id', indexdef: 'CREATE INDEX idx_users_id ON users (id)' }]
            : [];
        }
        if (sql.includes('pg_constraint')) {
          return params[0] === 'orders'
            ? [{ conname: 'orders_user_id_fk', contype: 'f', condef: 'FOREIGN KEY (user_id) REFERENCES users(id)' }]
            : [];
        }
        if (sql.includes('pg_views')) return [{ viewname: 'user_view', definition: 'SELECT id FROM users' }];
        if (sql.includes('FROM migrations')) return [];
        throw new Error(`unexpected query ${sql}`);
      }
    };
    const dump = await SchemaDumper.dump(db, []);
    const ordersCreate = dump.indexOf('CREATE TABLE "orders"');
    const usersCreate = dump.indexOf('CREATE TABLE "users"');
    const fk = dump.indexOf('ALTER TABLE "orders" ADD CONSTRAINT');
    const idx = dump.indexOf('CREATE INDEX idx_users_id');
    const view = dump.indexOf('CREATE OR REPLACE VIEW "user_view"');
    assert.ok(ordersCreate >= 0 && usersCreate >= 0 && fk >= 0 && idx >= 0 && view >= 0);
    assert.ok(usersCreate < fk);
    assert.ok(ordersCreate < fk);
    assert.ok(fk < idx);
    assert.ok(idx < view);
  });

  it('emits the mysql migrations table ddl in dumps with recorded rows', async () => {
    const mockDb = {
      driverName: 'mysql',
      query: async (sql) => {
        if (sql === 'SHOW FULL TABLES') return [{ Tables_in_db: 'users', Table_type: 'BASE TABLE' }];
        if (sql.includes('SHOW CREATE TABLE')) return [{ 'Create Table': 'CREATE TABLE `users` (`id` int NOT NULL)' }];
        return [];
      }
    };
    const schema = await SchemaDumper.dump(mockDb, [{ name: '001_users.js', batch: 2 }]);
    assert.ok(schema.includes('CREATE TABLE IF NOT EXISTS `migrations` (`id` int NOT NULL AUTO_INCREMENT PRIMARY KEY'), schema);
    assert.ok(schema.includes("INSERT INTO migrations (name, batch) VALUES ('001_users.js', 2);"), schema);
  });

  it('rejects schema dumps for unsupported drivers', async () => {
    await assert.rejects(
      () => SchemaDumper.dump({ driverName: 'oracle', query: async () => [] }, []),
      (err) => err.isDiagnostic && err.message.includes('unsupported database driver "oracle"')
    );
  });

  it('propagates non missing table errors when reading migration rows for a dump', async () => {
    const baseQuery = async (sql) => {
      if (sql.includes('FROM migrations')) {
        throw new Error('connection reset by peer');
      }
      return [];
    };
    await assert.rejects(
      () => SchemaDumper.dump({ driverName: 'pgsql', query: baseQuery }),
      /connection reset by peer/
    );

    const missingQuery = async (sql) => {
      if (sql.includes('FROM migrations')) {
        const err = new Error('relation "migrations" does not exist');
        err.code = '42P01';
        throw err;
      }
      return [];
    };
    const schema = await SchemaDumper.dump({ driverName: 'pgsql', query: missingQuery });
    assert.ok(schema.includes('dframework pgsql schema snapshot'));
  });

  it('fails loudly when custom schema path does not exist', async () => {
    const tmpEmpty = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-missing-schema-'));
    const emptyDb = new Database({ driver: 'sqlite', name: path.join(tmpEmpty, 'test.sqlite') });
    try {
      await assert.rejects(
        async () => MigrationRunner.migrate(path.join(tmpEmpty, 'migrations'), emptyDb, {
          schemaPath: path.join(tmpEmpty, 'nonexistent.sql')
        }),
        (err) => err.isDiagnostic && err.message.includes('not found')
      );
    } finally {
      await emptyDb.close();
      fs.rmSync(tmpEmpty, { recursive: true, force: true });
    }
  });

  it('dumps to configured database.schema_path when schema-path option is omitted', async () => {
    fs.writeFileSync(path.join(migrationsDir, '001_create_roles.js'), `
      export async function up({ Schema }) {
        await Schema.create('roles', (table) => {
          table.increments('id');
          table.string('title').notNullable();
        });
      }
    `);

    const customSchemaFile = path.join(tmpDir, 'database', 'schema', 'custom-dump.sql');
    Config.register('database', { driver: 'sqlite', name: dbPath, schema_path: 'database/schema/custom-dump.sql' });

    const db = new Database({ driver: 'sqlite', name: dbPath });
    const origLog = console.log;
    console.log = () => {};
    try {
      await MigrationRunner.migrate(migrationsDir, db);
    } finally {
      console.log = origLog;
      await db.close();
    }

    const cmd = new MigrateSquashCommand();
    console.log = () => {};
    let code;
    try {
      code = await cmd.handle(['--force']);
    } finally {
      console.log = origLog;
    }
    assert.equal(code, 0);
    assert.ok(fs.existsSync(customSchemaFile));
    const content = fs.readFileSync(customSchemaFile, 'utf8');
    assert.ok(content.includes('roles') && content.includes('CREATE TABLE'));
  });

  it('displays squashed migrations in MigrationStatusCommand when files are pruned', async () => {
    const db = new Database({ driver: 'sqlite', name: dbPath });
    await MigrationRunner.ensureMigrationsTable(db);
    await db.query("INSERT INTO migrations (name, batch) VALUES ('001_initial.js', 1)");
    await db.close();

    const cmd = new MigrationStatusCommand();
    const origLog = console.log;
    const logs = [];
    console.log = (...a) => logs.push(a.join(' '));
    let code;
    try {
      code = await cmd.handle();
    } finally {
      console.log = origLog;
    }

    assert.equal(code, 0);
    const joined = logs.join('\n');
    assert.ok(joined.includes('001_initial.js'));
    assert.ok(joined.includes('[squashed]'));
    assert.ok(joined.includes('1 applied'));
  });

  it('respects configured app.basePath in MigrationStatusCommand', async () => {
    const customBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-base-status-'));
    const customMigrations = path.join(customBase, 'database', 'migrations');
    fs.mkdirSync(customMigrations, { recursive: true });
    fs.writeFileSync(path.join(customMigrations, '001_custom.js'), 'export async function up() {}');

    Config.register('app', { basePath: customBase, env: 'local' });
    const cmd = new MigrationStatusCommand();
    const origLog = console.log;
    const logs = [];
    console.log = (...a) => logs.push(a.join(' '));
    let code;
    try {
      code = await cmd.handle();
    } finally {
      console.log = origLog;
      fs.rmSync(customBase, { recursive: true, force: true });
    }

    assert.equal(code, 0);
    const joined = logs.join('\n');
    assert.ok(joined.includes('001_custom.js'));
    assert.ok(joined.includes('1 pending'));
  });

  it('handles escaped quotes inside double quotes without premature termination in splitStatements', () => {
    const sql = 'CREATE TABLE t (id INT, txt VARCHAR(255) DEFAULT "hello \\" world; continued"); INSERT INTO t VALUES (1, "done");';
    const stmts = SchemaDumper.splitStatements(sql);
    assert.equal(stmts.length, 2);
    assert.ok(stmts[0].includes('hello \\" world; continued'));
    assert.ok(stmts[1].includes('INSERT INTO t'));
  });

  it('resolves schema path consistently across explicit cli, config, and defaults', () => {
    const root = '/path/to/project';
    const explicit = SchemaDumper.resolveSchemaPath(root, 'sqlite', 'custom/my-schema.sql');
    assert.equal(explicit, path.resolve(root, 'custom/my-schema.sql'));

    const defSqlite = SchemaDumper.resolveSchemaPath(root, 'sqlite');
    assert.equal(defSqlite, path.join(root, 'database', 'schema', 'sqlite-schema.sql'));

    const defPg = SchemaDumper.resolveSchemaPath(root, 'pgsql');
    assert.equal(defPg, path.join(root, 'database', 'schema', 'pgsql-schema.sql'));
  });
});
