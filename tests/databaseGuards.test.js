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
import makeSchema from '../core/database/Schema.js';
import makeQueryBuilder from '../core/database/QueryBuilder.js';
import MigrationRunner from '../core/database/MigrationRunner.js';
import SeederRunner from '../core/database/SeederRunner.js';
import MySqlDriver from '../core/database/MySqlDriver.js';
import Model from '../core/database/Model.js';
import Terminal from '../console/Terminal.js';
import { setActiveApp, clearActiveApp, getModelClassOps } from './_internals.js';

function failingAlterDb(makeError) {
  return {
    cfg: { name: 'test_db' },
    async query(sql) {
      if (sql.includes('ALTER TABLE')) throw makeError();
      return [];
    }
  };
}

describe('schema alter drop diagnostics', () => {
  it('rethrows the original error for a non drop alter mentioning index', async () => {
    const original = new Error('cannot add index idx_users_name: duplicate');
    const schema = makeSchema(failingAlterDb(() => original));
    await assert.rejects(
      () => schema.table('users', t => { t.string('bio'); }),
      (err) => err === original
    );
  });

  it('rethrows the original error for a drop alter with a generic index message', async () => {
    const original = new Error('near index idx_users_role: syntax error');
    const schema = makeSchema(failingAlterDb(() => original));
    await assert.rejects(
      () => schema.table('users', t => { t.dropColumn('role_id'); }),
      (err) => err === original
    );
  });

  it('wraps a drop alter index dependency failure in a diagnostic', async () => {
    const original = new Error('cannot drop column role_id because index idx_users_role depends on it');
    const schema = makeSchema(failingAlterDb(() => original));
    await assert.rejects(
      () => schema.table('users', t => { t.dropColumn('role_id'); }),
      (err) => {
        assert.equal(err.isDiagnostic, true);
        assert.ok(err.message.includes('index depends'));
        assert.equal(err.cause, original);
        return true;
      }
    );
  });

  it('wraps a drop alter foreign key errno failure in a diagnostic', async () => {
    const schema = makeSchema(failingAlterDb(() => {
      const err = new Error('drop failed');
      err.errno = 1828;
      return err;
    }));
    await assert.rejects(
      () => schema.table('users', t => { t.dropColumn('role_id'); }),
      (err) => err.isDiagnostic === true && err.message.includes('foreign key constraint')
    );
  });
});

describe('query builder argument diagnostics', () => {
  function capturingDb() {
    const captured = [];
    const db = {
      captured,
      cfg: { name: 'test' },
      async ensureTableExists() {},
      async query(sql, params = []) {
        captured.push({ sql, params });
        return [];
      }
    };
    db.table = (name) => makeQueryBuilder(db).table(name);
    return db;
  }

  it('throws for undefined values inside whereIn', () => {
    const db = capturingDb();
    assert.throws(
      () => db.table('users').whereIn('id', [1, undefined]),
      (err) => err.isDiagnostic === true && err.message.includes('received undefined value')
    );
    assert.throws(
      () => db.table('users').whereNotIn('id', [undefined]),
      /received undefined value/
    );
  });

  it('copies the whereIn values array so later mutation does not change the query', async () => {
    const db = capturingDb();
    const values = [1, 2];
    const query = db.table('users').whereIn('id', values);
    values.push(99);
    await query.get();
    assert.deepEqual(db.captured.at(-1).params, [1, 2]);
  });

  it('throws for invalid orderBy directions and accepts asc and desc case-insensitively', async () => {
    const db = capturingDb();
    assert.throws(() => db.table('users').orderBy('name', 'descending'), /invalid direction/);
    assert.throws(() => db.table('users').orderBy('name', 'sideways'), /invalid direction/);
    assert.throws(() => db.table('users').orderBy('name', 1), /invalid direction/);

    await db.table('users').orderBy('name', 'desc').get();
    assert.ok(db.captured.at(-1).sql.toLowerCase().includes('desc'));
    await db.table('users').orderBy('name').get();
    assert.ok(db.captured.at(-1).sql.toLowerCase().includes('asc'));
  });
});

describe('seeder seeded tables reset per file', () => {
  let tmpDir;
  let seedsDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-seed-'));
    seedsDir = path.join(tmpDir, 'seeds');
    fs.mkdirSync(seedsDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('rechecks table emptiness for the second file instead of sharing the first file set', async () => {
    fs.writeFileSync(path.join(seedsDir, '001_FirstSeeder.js'), `export async function run({ table }) { await table('users').insert({ name: 'first' }); }`);
    fs.writeFileSync(path.join(seedsDir, '002_SecondSeeder.js'), `export async function run({ table }) { await table('users').insert({ name: 'second' }); }`);

    let countCalls = 0;
    const inserts = [];
    const db = {
      cfg: { name: 'test' },
      async ensureDatabaseExists() {},
      async query() { return []; },
      async transaction(fn) {
        await fn({
          async query(sql, params = []) {
            const lower = sql.toLowerCase();
            if (lower.includes('count(')) {
              countCalls++;
              return [{ cnt: countCalls === 1 ? 0 : 1 }];
            }
            if (lower.includes('insert into')) inserts.push({ sql, params });
            return [];
          }
        });
      }
    };

    const items = [];
    const origItem = Terminal.item;
    Terminal.item = (name, status, opts) => { items.push({ name, status, ...opts }); };
    try {
      await SeederRunner.seed(seedsDir, db);
    } finally {
      Terminal.item = origItem;
    }

    assert.equal(countCalls, 2);
    assert.equal(inserts.length, 1);
    assert.ok(items.some(i => i.name === '002_SecondSeeder.js' && i.status === 'warn'));
  });
});

describe('migration rollback resolution and preflight', () => {
  let tmpDir;
  let migrationsDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-mig-'));
    migrationsDir = path.join(tmpDir, 'migrations');
    fs.mkdirSync(migrationsDir, { recursive: true });
    delete globalThis.__migrationDownRan;
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete globalThis.__migrationDownRan;
  });

  function rollbackDb(rows, tracker) {
    return {
      cfg: { name: 'test' },
      async ensureDatabaseExists() {},
      async query(sql, params = []) {
        if (sql.includes('SELECT') && sql.includes('migrations')) return rows;
        if (sql.includes('DELETE FROM migrations')) tracker.deleted.push(params[0]);
        return [];
      },
      async transaction(fn) {
        await fn({
          async query(sql, params = []) {
            if (sql.includes('DELETE FROM migrations')) tracker.deleted.push(params[0]);
            return [];
          }
        });
      }
    };
  }

  it('resolves down from a default exported object', async () => {
    fs.writeFileSync(
      path.join(migrationsDir, '1_default_object.js'),
      `export default { async up() {}, async down() { globalThis.__migrationDownRan = 'ran'; } };`
    );
    const tracker = { deleted: [] };
    const db = rollbackDb([{ id: 1, name: '1_default_object.js', batch: 1 }], tracker);
    await MigrationRunner.rollback(migrationsDir, db);
    assert.equal(globalThis.__migrationDownRan, 'ran');
    assert.deepEqual(tracker.deleted, ['1_default_object.js']);
  });

  it('does not run any down when a batch file fails to import during preflight', async () => {
    fs.writeFileSync(
      path.join(migrationsDir, '1_broken.js'),
      `export async function up() {} export async function down( {`
    );
    fs.writeFileSync(
      path.join(migrationsDir, '2_good.js'),
      `export async function up() {} export async function down() { globalThis.__migrationDownRan = 'ran'; }`
    );
    const tracker = { deleted: [] };
    const db = rollbackDb([
      { id: 1, name: '1_broken.js', batch: 1 },
      { id: 2, name: '2_good.js', batch: 1 }
    ], tracker);
    await assert.rejects(() => MigrationRunner.rollback(migrationsDir, db));
    assert.equal(globalThis.__migrationDownRan, undefined);
    assert.deepEqual(tracker.deleted, []);
  });

  it('does not treat a default exported function as down', async () => {
    fs.writeFileSync(
      path.join(migrationsDir, '1_default_fn.js'),
      `export default async function up() { globalThis.__migrationDownRan = 'ran'; }`
    );
    const tracker = { deleted: [] };
    const db = rollbackDb([{ id: 1, name: '1_default_fn.js', batch: 1 }], tracker);
    await MigrationRunner.rollback(migrationsDir, db);
    assert.equal(globalThis.__migrationDownRan, undefined);
    assert.deepEqual(tracker.deleted, []);
  });

  it('preserves skip and preserve for a missing migration file', async () => {
    const tracker = { deleted: [] };
    const db = rollbackDb([{ id: 1, name: '1_gone.js', batch: 1 }], tracker);
    await MigrationRunner.rollback(migrationsDir, db);
    assert.deepEqual(tracker.deleted, []);
  });

  it('preserves skip and preserve for a missing down function', async () => {
    fs.writeFileSync(
      path.join(migrationsDir, '1_no_down.js'),
      `export async function up() {}`
    );
    const tracker = { deleted: [] };
    const db = rollbackDb([{ id: 1, name: '1_no_down.js', batch: 1 }], tracker);
    await MigrationRunner.rollback(migrationsDir, db);
    assert.deepEqual(tracker.deleted, []);
  });
});

describe('instance increment timestamp probing', () => {
  afterEach(() => {
    clearActiveApp();
  });

  function probingDb(columns) {
    const captured = [];
    const db = {
      captured,
      cfg: { name: 'test' },
      async ensureTableExists() {},
      async getTableColumns() { return columns; },
      async query(sql, params = []) {
        captured.push({ sql, params });
        return { affectedRows: 1 };
      }
    };
    db.table = (name) => makeQueryBuilder(db).table(name);
    return db;
  }

  function hydrate(ModelClass, data) {
    const instance = new ModelClass(data);
    const state = getModelClassOps(ModelClass)?.instanceRecord(instance);
    state.persisted = true;
    state.explicit?.clear();
    return instance;
  }

  it('injects updated_at when the probing resolver finds the column', async () => {
    class ProbedCounter extends Model { static table = 'probed_counters'; }
    const db = probingDb(new Set(['id', 'score', 'updated_at']));
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });
    const instance = hydrate(ProbedCounter, { id: 3, score: 10 });
    await instance.increment('score', 2);
    assert.equal(instance.score, 12);
    const call = db.captured.find(c => c.sql.includes('UPDATE'));
    assert.ok(call.sql.includes('`updated_at` = ?'));
    assert.ok(instance.updated_at);
  });

  it('skips updated_at when the probing resolver cannot find the column', async () => {
    class UnprobedCounter extends Model { static table = 'unprobed_counters'; }
    const db = probingDb(new Set(['id', 'score']));
    setActiveApp({ db, env: 'production', models: {}, socketRouter: null });
    const instance = hydrate(UnprobedCounter, { id: 4, score: 10 });
    await instance.increment('score', 2);
    const call = db.captured.find(c => c.sql.includes('UPDATE'));
    assert.ok(!call.sql.includes('updated_at'));
  });
});

describe('mysql describe sharing', () => {
  it('issues one DESCRIBE for primary key and column probes of the same table', async () => {
    const driver = new MySqlDriver({}, {});
    let describeCalls = 0;
    const conn = {
      async query(sql) {
        if (sql.startsWith('DESCRIBE')) {
          describeCalls++;
          return [[{ Field: 'id', Key: 'PRI' }, { Field: 'name', Key: '' }]];
        }
        return [[]];
      }
    };

    const pk = await driver.getPrimaryKeys('users', conn);
    assert.equal(pk, 'id');
    const cols = await driver.getTableColumns('users', conn);
    assert.ok(cols.has('name'));
    assert.equal(describeCalls, 1);

    driver.clearCaches();
    await driver.getTableColumns('users', conn);
    assert.equal(describeCalls, 2);
  });

  it('shares one DESCRIBE across concurrent probes in reversed order', async () => {
    const driver = new MySqlDriver({}, {});
    let describeCalls = 0;
    const conn = {
      async query(sql) {
        if (sql.startsWith('DESCRIBE')) {
          describeCalls++;
          return [[{ Field: 'id', Key: 'PRI' }, { Field: 'label', Key: '' }]];
        }
        return [[]];
      }
    };

    const [cols, pk] = await Promise.all([
      driver.getTableColumns('labels', conn),
      driver.getPrimaryKeys('labels', conn)
    ]);
    assert.ok(cols.has('label'));
    assert.equal(pk, 'id');
    assert.equal(describeCalls, 1);
  });

  it('does not cache a synchronously throwing DESCRIBE executor', async () => {
    const driver = new MySqlDriver({}, {});
    let describeCalls = 0;
    let shouldThrow = true;
    const conn = {
      query(sql) {
        if (sql.startsWith('DESCRIBE')) {
          describeCalls++;
          if (shouldThrow) throw new Error('executor exploded');
          return Promise.resolve([[{ Field: 'id', Key: 'PRI' }]]);
        }
        return Promise.resolve([[]]);
      }
    };

    await assert.rejects(() => driver.getPrimaryKeys('gadgets', conn), /executor exploded/);
    shouldThrow = false;
    const pk = await driver.getPrimaryKeys('gadgets', conn);
    assert.equal(pk, 'id');
    assert.equal(describeCalls, 2);
  });
});
