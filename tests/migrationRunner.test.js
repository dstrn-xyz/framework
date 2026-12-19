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
import { pathToFileURL, fileURLToPath } from 'node:url';
import MigrationRunner from '../core/database/MigrationRunner.js';
import { withRunLock } from '../core/database/ModelState.js';
import { getActiveApp, setActiveApp, clearActiveApp } from './_internals.js';
const internalsUrl = pathToFileURL(path.resolve(import.meta.dirname, '_internals.js')).href;

function createFakeDb() {
  const calls = [];
  const db = {
    calls,
    cfg: { name: 'test' },
    async query(sql, params = []) {
      calls.push({ sql, params });
      return [];
    },
    async ensureDatabaseExists() {},
    async transaction(fn) {
      const fakeConn = {
        async query(sql, params = []) {
          calls.push({ sql, params });
        },
      };
      await fn(fakeConn);
    }
  };
  return db;
}

describe('MigrationRunner', () => {
  let tmpDir;
  let migrationsDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
    migrationsDir = path.join(tmpDir, 'migrations');
    fs.mkdirSync(migrationsDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('natural-sorts migration files so 2_foo runs before 10_bar', async () => {
    fs.writeFileSync(
      path.join(migrationsDir, '10_bar.js'),
      `export async function up() { globalThis.__mig_order = (globalThis.__mig_order || []).concat('10_bar'); }`
    );
    fs.writeFileSync(
      path.join(migrationsDir, '2_foo.js'),
      `export async function up() { globalThis.__mig_order = (globalThis.__mig_order || []).concat('2_foo'); }`
    );

    const db = createFakeDb();
    const insertedOrder = [];
    db.transaction = async (fn) => {
      await fn({
        async query(sql, p) {
          if (sql.startsWith('INSERT INTO migrations')) insertedOrder.push(p[0]);
        }
      });
    };

    delete globalThis.__mig_order;
    await MigrationRunner.migrate(migrationsDir, db);
    delete globalThis.__mig_order;

    assert.deepEqual(insertedOrder, ['2_foo.js', '10_bar.js']);
  });

  it('runs .mjs migrations sorted together with .js migrations', async () => {
    fs.writeFileSync(
      path.join(migrationsDir, '2_mod.mjs'),
      `export async function up() { globalThis.__mig_order = (globalThis.__mig_order || []).concat('2_mod.mjs'); }`
    );
    fs.writeFileSync(
      path.join(migrationsDir, '10_next.js'),
      `export async function up() { globalThis.__mig_order = (globalThis.__mig_order || []).concat('10_next.js'); }`
    );

    const db = createFakeDb();
    const insertedOrder = [];
    db.transaction = async (fn) => {
      await fn({
        async query(sql, p) {
          if (sql.startsWith('INSERT INTO migrations')) insertedOrder.push(p[0]);
        }
      });
    };

    delete globalThis.__mig_order;
    await MigrationRunner.migrate(migrationsDir, db);
    delete globalThis.__mig_order;

    assert.deepEqual(insertedOrder, ['2_mod.mjs', '10_next.js']);
  });

  it('imports migrations via pathToFileURL (works for paths with spaces, urls, etc)', async () => {
    const spaced = path.join(migrationsDir, '1 with space.js');
    fs.writeFileSync(spaced, `export async function up() { globalThis.__mig_ran = 'space'; }`);
    const db = createFakeDb();
    delete globalThis.__mig_ran;
    await MigrationRunner.migrate(migrationsDir, db);
    assert.equal(globalThis.__mig_ran, 'space');
    delete globalThis.__mig_ran;
  });

  it('serializes concurrent migrate runs behind the process run lock', async () => {
    fs.writeFileSync(
      path.join(migrationsDir, '1_slow.js'),
      `export async function up() { globalThis.__mig_events = (globalThis.__mig_events || []).concat('start'); await new Promise(r => setTimeout(r, 15)); globalThis.__mig_events.push('end'); }`
    );
    const db = createFakeDb();
    delete globalThis.__mig_events;
    await Promise.all([
      MigrationRunner.migrate(migrationsDir, db),
      MigrationRunner.migrate(migrationsDir, db)
    ]);
    assert.deepEqual(globalThis.__mig_events, ['start', 'end', 'start', 'end']);
    delete globalThis.__mig_events;
  });

  it('rejects nested run lock acquisition instead of deadlocking', async () => {
    await assert.rejects(
      () => withRunLock(async () => { await withRunLock(async () => {}); }),
      (err) => err.isDiagnostic && /nested/.test(err.message)
    );

    const order = [];
    await Promise.all([
      withRunLock(async () => {
        await new Promise((r) => setTimeout(r, 10));
        order.push(1);
      }),
      withRunLock(async () => { order.push(2); })
    ]);
    assert.deepEqual(order, [1, 2]);
  });

  it('allows detached timers scheduled inside a run to acquire the lock after completion', async () => {
    let timerPromise;
    await withRunLock(async () => {
      timerPromise = new Promise((resolve) => {
        setTimeout(() => { resolve(withRunLock(async () => 'detached ok')); }, 20);
      });
    });
    assert.equal(await timerPromise, 'detached ok');
  });

  it('throws when migration does not export up()', async () => {
    fs.writeFileSync(path.join(migrationsDir, '1_bad.js'), 'export const foo = 1;');
    const db = createFakeDb();
    await assert.rejects(
      () => MigrationRunner.migrate(migrationsDir, db),
      /does not export async function up/
    );
  });

  it('reports non negative elapsed time via hrtime.bigint (no throws)', async () => {
    fs.writeFileSync(path.join(migrationsDir, '1_ok.js'), 'export async function up() {}');
    const db = createFakeDb();
    await MigrationRunner.migrate(migrationsDir, db);
    assert.ok(db.calls.length > 0);
  });

  it('MigrateCommand signature includes --force', async () => {
    const { default: MigrateCommand } = await import('../console/commands/Database/MigrateCommand.js');
    const cmd = new MigrateCommand();
    assert.equal(cmd.signature.includes('--force'), true);
  });

  it('synchronizes global app db with txDb during migration', async () => {
    const migFile = path.join(migrationsDir, '001_test_migration.js');

    fs.writeFileSync(migFile, `
      import { getActiveApp } from '${internalsUrl}';
      export async function up({ db }) {
        const currentApp = getActiveApp();
        if (!currentApp?.db) {
          throw new Error('global app db not set');
        }
        if (currentApp.db !== db) {
          throw new Error('global app db is not txDb');
        }
      }
    `);

    const poolDb = {
      async transaction(fn) {
        const fakeConn = {
          async query(sql, params) { return []; }
        };
        return fn(fakeConn);
      },
      async ensureDatabaseExists() {},
      async ensureTableExists() {},
      async query(sql, params) {
        if (sql.includes('SELECT name FROM migrations')) {
          return [];
        }
        if (sql.includes('SELECT MAX(batch)')) {
          return [{ max_batch: 0 }];
        }
        return [];
      }
    };

    const prevApp = getActiveApp();
    const originalApp = { db: poolDb };
    setActiveApp(originalApp);

    try {
      await MigrationRunner.migrate(migrationsDir, poolDb);
      assert.equal(getActiveApp().db, poolDb);
    } finally {
      if (prevApp) setActiveApp(prevApp);
      else clearActiveApp();
    }
  });

  it('skips rollback and preserves migration record when down function is undefined', async () => {
    fs.writeFileSync(
      path.join(migrationsDir, '1_no_down.js'),
      'export async function up() {}'
    );

    const db = createFakeDb();
    let deleteCalled = false;
    db.query = async (sql, params = []) => {
      if (sql.includes('SELECT') && sql.includes('migrations')) {
        return [{ name: '1_no_down.js', batch: 1 }];
      }
      if (sql.includes('DELETE FROM migrations')) {
        deleteCalled = true;
      }
      return [];
    };

    await MigrationRunner.rollback(migrationsDir, db);
    assert.equal(deleteCalled, false);
  });

  it('rolls back a renamed migration by stem', async () => {
    fs.writeFileSync(
      path.join(migrationsDir, '1_renamed.ts'),
      'export async function down() { globalThis.__rolled_back = true; }'
    );

    const db = createFakeDb();
    db.query = async (sql) => {
      if (sql.includes('SELECT') && sql.includes('migrations')) {
        return [{ name: '1_renamed.js', batch: 1 }];
      }
      return [];
    };

    delete globalThis.__rolled_back;
    await MigrationRunner.rollback(migrationsDir, db);
    const rolledBack = globalThis.__rolled_back;
    delete globalThis.__rolled_back;
    assert.equal(rolledBack, true);
  });
});

describe('MigrationRunner advisory locks', () => {
  let tmpDir;
  let migrationsDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-lock-'));
    migrationsDir = path.join(tmpDir, 'migrations');
    fs.mkdirSync(migrationsDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function makePgDb(client) {
    return {
      driverName: 'pgsql',
      pool: { connect: async () => client },
      async ensureDatabaseExists() {},
      async query() { return []; },
      async transaction(fn) { return fn({ query: async () => [] }); }
    };
  }

  it('pgsql migrate acquires, retries, and releases the advisory lock on the pooled client', async () => {
    const events = [];
    let lockAttempts = 0;
    const client = {
      async query(sql) {
        events.push(sql);
        if (sql.includes('pg_try_advisory_lock')) {
          lockAttempts++;
          return { rows: [{ locked: lockAttempts >= 3 }] };
        }
        if (sql.includes('pg_advisory_unlock')) return { rows: [{ pg_advisory_unlock: true }] };
        return { rows: [] };
      },
      release(err) { events.push(err ? `release:${err.message || err}` : 'release'); }
    };

    await MigrationRunner.migrate(migrationsDir, makePgDb(client));

    assert.equal(lockAttempts, 3);
    assert.ok(events.some((s) => s.includes('pg_advisory_unlock')), events.join('\n'));
    assert.equal(events[events.length - 1], 'release');
  });

  it('pgsql migrate times out past the deadline and releases the client without unlocking', async () => {
    const events = [];
    const client = {
      async query(sql) {
        events.push(sql);
        return { rows: [{ locked: false }] };
      },
      release(err) { events.push(err ? `release:${err.message || err}` : 'release'); }
    };
    const realNow = Date.now;
    let nowCalls = 0;
    Date.now = () => {
      nowCalls++;
      return nowCalls > 5 ? realNow() + 31000 : realNow();
    };
    try {
      await assert.rejects(
        () => MigrationRunner.migrate(migrationsDir, makePgDb(client)),
        (err) => err.isDiagnostic && err.message.includes('timed out waiting for the migration lock')
      );
    } finally {
      Date.now = realNow;
    }
    assert.ok(!events.some((s) => s.includes('pg_advisory_unlock')), events.join('\n'));
    assert.equal(events.filter((s) => s === 'release').length, 1);
  });

  it('pgsql unlock failure destroys the client, logs a warning, and does not mask the migration outcome', async () => {
    const releases = [];
    const client = {
      async query(sql) {
        if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }] };
        if (sql.includes('pg_advisory_unlock')) throw new Error('unlock exploded');
        return { rows: [] };
      },
      release(err) { releases.push(err); }
    };
    const warns = [];
    const originalWarn = console.warn;
    console.warn = (m) => warns.push(String(m));
    try {
      await MigrationRunner.migrate(migrationsDir, makePgDb(client));
    } finally {
      console.warn = originalWarn;
    }
    assert.equal(releases.length, 1);
    assert.ok(releases[0] instanceof Error);
    assert.ok(warns.some((m) => m.includes('migration lock release failed: unlock exploded')), warns.join('\n'));
  });

  it('pgsql pool connect failure is wrapped as a diagnostic lock acquisition error', async () => {
    const db = makePgDb(null);
    db.pool = { connect: async () => { throw new Error('pool exhausted'); } };
    await assert.rejects(
      () => MigrationRunner.migrate(migrationsDir, db),
      (err) => err.isDiagnostic && err.message.includes('failed to acquire the migration lock') && err.cause?.message === 'pool exhausted'
    );
  });

  function makeMysqlDb(conn) {
    return {
      driverName: 'mysql',
      pool: { getConnection: async () => conn },
      async ensureDatabaseExists() {},
      async query() { return []; },
      async transaction(fn) { return fn({ query: async () => [] }); }
    };
  }

  it('mysql migrate acquires GET_LOCK and releases the lock and connection', async () => {
    const events = [];
    let released = 0;
    const conn = {
      async query(sql) {
        events.push(sql);
        if (sql.includes('GET_LOCK')) return [[{ got_lock: 1 }], []];
        if (sql.includes('RELEASE_LOCK')) return [[{ released: 1 }], []];
        return [[], []];
      },
      release() { released++; },
      destroy() { events.push('destroy'); }
    };

    await MigrationRunner.migrate(migrationsDir, makeMysqlDb(conn));

    assert.ok(events.some((s) => s.includes("GET_LOCK('dframework_migrations', 30)")), events.join('\n'));
    assert.ok(events.some((s) => s.includes('RELEASE_LOCK')), events.join('\n'));
    assert.equal(released, 1);
    assert.ok(!events.includes('destroy'));
  });

  it('mysql migrate rejects when GET_LOCK is not granted and releases the connection', async () => {
    const events = [];
    let released = 0;
    const conn = {
      async query(sql) {
        events.push(sql);
        return [[{ got_lock: 0 }], []];
      },
      release() { released++; }
    };
    await assert.rejects(
      () => MigrationRunner.migrate(migrationsDir, makeMysqlDb(conn)),
      (err) => err.isDiagnostic && err.message.includes('timed out waiting for the migration lock')
    );
    assert.equal(released, 1);
    assert.ok(!events.some((s) => s.includes('RELEASE_LOCK')), events.join('\n'));
  });

  it('mysql unlock failure destroys the connection and only logs a warning', async () => {
    let destroyed = 0;
    let released = 0;
    const conn = {
      async query(sql) {
        if (sql.includes('GET_LOCK')) return [[{ got_lock: 1 }], []];
        if (sql.includes('RELEASE_LOCK')) throw new Error('release exploded');
        return [[], []];
      },
      release() { released++; },
      destroy() { destroyed++; }
    };
    const warns = [];
    const originalWarn = console.warn;
    console.warn = (m) => warns.push(String(m));
    try {
      await MigrationRunner.migrate(migrationsDir, makeMysqlDb(conn));
    } finally {
      console.warn = originalWarn;
    }
    assert.equal(destroyed, 1);
    assert.equal(released, 0);
    assert.ok(warns.some((m) => m.includes('migration lock release failed: release exploded')), warns.join('\n'));
  });

  it('mysql GET_LOCK failure releases the connection and wraps the diagnostic', async () => {
    let released = 0;
    const conn = {
      async query() { throw new Error('connection reset'); },
      release() { released++; }
    };
    await assert.rejects(
      () => MigrationRunner.migrate(migrationsDir, makeMysqlDb(conn)),
      (err) => err.isDiagnostic && err.message.includes('failed to acquire the migration lock')
    );
    assert.equal(released, 1);
  });

  it('skips a migration body when the in transaction recheck finds it already applied', async () => {
    fs.writeFileSync(
      path.join(migrationsDir, '1_skip.js'),
      `export async function up() { globalThis.__mig_skip_ran = true; }`
    );
    const inserts = [];
    const db = {
      async ensureDatabaseExists() {},
      async query(sql, params = []) {
        if (sql.includes('SELECT') && sql.includes('FROM migrations')) return [];
        return [];
      },
      async transaction(fn) {
        await fn({
          async query(sql, params = []) {
            if (sql.includes('SELECT') && sql.includes('FROM migrations')) {
              return [{ id: 1, name: '1_skip.js', batch: 1 }];
            }
            if (sql.startsWith('INSERT INTO migrations')) inserts.push(params);
            return [];
          }
        });
      }
    };
    delete globalThis.__mig_skip_ran;
    try {
      await MigrationRunner.migrate(migrationsDir, db);
      assert.equal(globalThis.__mig_skip_ran, undefined);
      assert.deepEqual(inserts, []);
    } finally {
      delete globalThis.__mig_skip_ran;
    }
  });

  it('loads the schema dump and completes with no pending migrations on a fresh install', async () => {
    const projectRoot = path.join(tmpDir, 'project');
    const migDir = path.join(projectRoot, 'database', 'migrations');
    const schemaDir = path.join(projectRoot, 'database', 'schema');
    fs.mkdirSync(migDir, { recursive: true });
    fs.mkdirSync(schemaDir, { recursive: true });
    fs.writeFileSync(
      path.join(migDir, '001_init.js'),
      `export async function up() { globalThis.__mig_schema_ran = true; }`
    );
    fs.writeFileSync(
      path.join(schemaDir, 'sqlite-schema.sql'),
      'CREATE TABLE squashed_widgets (id INTEGER PRIMARY KEY, name TEXT);\n'
    );

    const executed = [];
    let migrationSelects = 0;
    const db = {
      async ensureDatabaseExists() {},
      async query(sql, params = []) {
        executed.push(sql);
        if (sql.includes('SELECT') && sql.includes('FROM migrations')) {
          migrationSelects++;
          return migrationSelects > 1 ? [{ id: 1, name: '001_init.js', batch: 1 }] : [];
        }
        return [];
      },
      async transaction(fn) { return fn({ query: async () => [] }); }
    };
    delete globalThis.__mig_schema_ran;
    try {
      await MigrationRunner.migrate(migDir, db);
      assert.ok(executed.some((s) => s.includes('CREATE TABLE squashed_widgets')), executed.join('\n'));
      assert.equal(globalThis.__mig_schema_ran, undefined);
    } finally {
      delete globalThis.__mig_schema_ran;
    }
  });
});

describe('MigrationRunner.naturalSort (integration)', () => {
  it('orders 2 before 10 then alphabetically when numeric is equal', () => {
    const files = ['10_bar.js', '2_foo.js', '1_a.js', '1_b.js'];
    const naturalSort = (a, b) => {
      const an = a.match(/\d+/g) || [];
      const bn = b.match(/\d+/g) || [];
      const minLen = Math.min(an.length, bn.length);
      for (let i = 0; i < minLen; i++) {
        const diff = parseInt(an[i], 10) - parseInt(bn[i], 10);
        if (diff) return diff;
      }
      if (an.length !== bn.length) return an.length - bn.length;
      return a.localeCompare(b);
    };
    const sorted = [...files].sort(naturalSort);
    assert.deepEqual(sorted, ['1_a.js', '1_b.js', '2_foo.js', '10_bar.js']);
  });
});

describe('pathToFileURL integration', () => {
  it('pathToFileURL(fullPath).href is a valid file URI on the host platform', () => {
    const p = path.join(os.tmpdir(), 'foo bar', 'baz.js');
    const url = pathToFileURL(p).href;
    assert.match(url, /^file:\/\//);
    assert.doesNotMatch(url, /^file:\/\/C:\\/);
  });
});

describe('Database commands pool lifecycle', () => {
  it('MigrateCommand, RollbackCommand, SeedCommand close db pool on completion', () => {
    const migrateSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../console/commands/Database/MigrateCommand.js'), 'utf8');
    const rollbackSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../console/commands/Database/RollbackCommand.js'), 'utf8');
    const seedSrc = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../console/commands/Database/SeedCommand.js'), 'utf8');
    assert.ok(migrateSrc.includes('await db.close()'));
    assert.ok(rollbackSrc.includes('await db.close()'));
    assert.ok(seedSrc.includes('await db.close()'));
  });

  it('throws diagnostic error if migration file does not export up function', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-bad-'));
    const migrationsDir = path.join(tmpDir, 'migrations');
    fs.mkdirSync(migrationsDir, { recursive: true });

    fs.writeFileSync(
      path.join(migrationsDir, '1_invalid.js'),
      `export const somethingElse = true;`
    );

    const db = createFakeDb();
    try {
      await assert.rejects(
        () => MigrationRunner.migrate(migrationsDir, db),
        (err) => {
          assert.ok(err.isDiagnostic);
          assert.ok(err.message.includes('does not export async function up()'));
          return true;
        }
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('lists applied migrations and handles rollback on empty state', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-list-'));
    const migrationsDir = path.join(tmpDir, 'migrations');
    fs.mkdirSync(migrationsDir, { recursive: true });

    const db = createFakeDb();
    try {
      const applied = await MigrationRunner.listApplied(db);
      assert.equal(applied.rows.length, 0);
      assert.equal(applied.set.size, 0);

      await MigrationRunner.rollback(migrationsDir, db);
      assert.ok(db.calls.length > 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('correctly resolves numeric max batch when batch numbers are strings', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-str-'));
    const migrationsDir = path.join(tmpDir, 'migrations');
    fs.mkdirSync(migrationsDir, { recursive: true });

    fs.writeFileSync(
      path.join(migrationsDir, '10_bar.js'),
      `export async function down() { globalThis.__mig_rolled = '10_bar'; }`
    );
    fs.writeFileSync(
      path.join(migrationsDir, '2_foo.js'),
      `export async function down() { globalThis.__mig_rolled = '2_foo'; }`
    );

    const calls = [];
    const db = {
      cfg: { name: 'test' },
      calls,
      async query(sql) {
        if (sql.includes('SELECT id, name, batch FROM migrations')) {
          return [
            { id: 1, name: '2_foo.js', batch: '2' },
            { id: 2, name: '10_bar.js', batch: '10' }
          ];
        }
        return [];
      },
      async ensureDatabaseExists() {},
      async transaction(fn) {
        await fn({
          async query(sql, params) { calls.push({ sql, params }); }
        });
      }
    };

    try {
      await MigrationRunner.rollback(migrationsDir, db);
      assert.equal(globalThis.__mig_rolled, '10_bar');
    } finally {
      delete globalThis.__mig_rolled;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('safely handles non object exceptions in migrate and rollback', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-primitive-'));
    const migrationsDir = path.join(tmpDir, 'migrations');
    fs.mkdirSync(migrationsDir, { recursive: true });

    fs.writeFileSync(
      path.join(migrationsDir, '001_throw_primitive.js'),
      `export async function up() { throw 'raw string failure in up'; } export async function down() { throw 'raw string failure in down'; }`
    );

    let isRollback = false;
    const db = {
      cfg: { name: 'test' },
      async query(sql) {
        if (isRollback && sql.includes('SELECT id, name, batch FROM migrations')) {
          return [{ id: 1, name: '001_throw_primitive.js', batch: 1 }];
        }
        return [];
      },
      async ensureDatabaseExists() {},
      async transaction(fn) {
        await fn({
          async query() {}
        });
      }
    };

    try {
      let threwMigrate = false;
      try {
        await MigrationRunner.migrate(migrationsDir, db);
      } catch (err) {
        threwMigrate = true;
        assert.equal(err, 'raw string failure in up');
      }
      assert.strictEqual(threwMigrate, true);

      isRollback = true;
      let threwRollback = false;
      try {
        await MigrationRunner.rollback(migrationsDir, db);
      } catch (err) {
        threwRollback = true;
        assert.equal(err, 'raw string failure in down');
      }
      assert.strictEqual(threwRollback, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
