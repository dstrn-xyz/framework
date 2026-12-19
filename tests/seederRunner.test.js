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
import { pathToFileURL } from 'node:url';
import SeederRunner from '../core/database/SeederRunner.js';
import Terminal from '../console/Terminal.js';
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
    async ensureDatabaseExists() { },
    async transaction(fn) {
      const fakeConn = { async query(sql, p) { calls.push({ sql, params: p }); } };
      await fn(fakeConn);
    }
  };
  return db;
}

describe('SeederRunner', () => {
  let tmpDir;
  let seedsDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-'));
    seedsDir = path.join(tmpDir, 'seeds');
    fs.mkdirSync(seedsDir, { recursive: true });
    delete globalThis.__seed_ran_at;
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    delete globalThis.__seed_ran_at;
  });

  it('natural sorts seeders so 2_foo runs before 10_bar', async () => {
    fs.writeFileSync(
      path.join(seedsDir, '10_bar.js'),
      `export async function run() { globalThis.__seed_order = (globalThis.__seed_order || []).concat('10_bar'); }`
    );
    fs.writeFileSync(
      path.join(seedsDir, '2_foo.js'),
      `export async function run() { globalThis.__seed_order = (globalThis.__seed_order || []).concat('2_foo'); }`
    );

    const db = createFakeDb();
    delete globalThis.__seed_order;
    await SeederRunner.seed(seedsDir, db);
    assert.deepEqual(globalThis.__seed_order, ['2_foo', '10_bar']);
    delete globalThis.__seed_order;
  });

  it('runs .mjs seeders sorted together with .js seeders', async () => {
    fs.writeFileSync(
      path.join(seedsDir, '2_mod.mjs'),
      `export async function run() { globalThis.__seed_order = (globalThis.__seed_order || []).concat('2_mod'); }`
    );
    fs.writeFileSync(
      path.join(seedsDir, '10_next.js'),
      `export async function run() { globalThis.__seed_order = (globalThis.__seed_order || []).concat('10_next'); }`
    );

    const db = createFakeDb();
    delete globalThis.__seed_order;
    await SeederRunner.seed(seedsDir, db);
    assert.deepEqual(globalThis.__seed_order, ['2_mod', '10_next']);
    delete globalThis.__seed_order;
  });

  it('imports seeders via pathToFileURL (supports paths with spaces)', async () => {
    const spaced = path.join(seedsDir, '1 with space.js');
    fs.writeFileSync(spaced, `export async function run() { globalThis.__seed_ran = 'space'; }`);
    const db = createFakeDb();
    await SeederRunner.seed(seedsDir, db);
    assert.equal(globalThis.__seed_ran, 'space');
  });

  it('uses hrtime.bigint to measure elapsed time (no throw)', async () => {
    fs.writeFileSync(path.join(seedsDir, '1_ok.js'), 'export async function run() { globalThis.__seed_hrtime_ran = true; }');
    const db = createFakeDb();
    delete globalThis.__seed_hrtime_ran;
    await SeederRunner.seed(seedsDir, db);
    assert.equal(globalThis.__seed_hrtime_ran, true);
    delete globalThis.__seed_hrtime_ran;
  });

  it('skips seeder that does not export run() instead of throwing', async () => {
    fs.writeFileSync(path.join(seedsDir, '1_bad.js'), 'export const foo = 1;');
    const db = createFakeDb();
    await SeederRunner.seed(seedsDir, db);
    assert.equal(db.calls.length, 0);
  });

  it('runs seeder that inserts array of objects using table() helper', async () => {
    fs.writeFileSync(
      path.join(seedsDir, '000_AppSettingsSeeder.js'),
      `export async function run() {
        await table('app_settings').insert([
          { key: 'theme', value: 'dark' }
        ]);
      }`
    );
    const db = createFakeDb();
    await SeederRunner.seed(seedsDir, db);
    assert.ok(db.calls.some(c => c.sql.includes('INSERT INTO `app_settings`')));
  });

  it('runs seeder that inserts a single object using table() helper', async () => {
    fs.writeFileSync(
      path.join(seedsDir, '001_SingleSeeder.js'),
      `export async function run({ table }) {
        await table('users').insert({ name: 'satou', email: 'satou@dstrn.xyz' });
      }`
    );
    const db = createFakeDb();
    await SeederRunner.seed(seedsDir, db);
    assert.ok(db.calls.some(c => c.sql.includes('INSERT INTO `users`')));
  });

  it('reloads modified seeder file without stale esm module cache', async () => {
    const seederFile = path.join(seedsDir, '010_ReloadSeeder.js');
    fs.writeFileSync(
      seederFile,
      `export async function run() { globalThis.__reloadSeederVal = 'v1'; }`
    );
    await SeederRunner.seed(seedsDir, createFakeDb());
    assert.equal(globalThis.__reloadSeederVal, 'v1');

    await new Promise(r => setTimeout(r, 15));
    fs.writeFileSync(
      seederFile,
      `export async function run() { globalThis.__reloadSeederVal = 'v2'; }`
    );
    await SeederRunner.seed(seedsDir, createFakeDb());
    assert.equal(globalThis.__reloadSeederVal, 'v2');
    delete globalThis.__reloadSeederVal;
  });

  it('throws descriptive error on failure', async () => {
    fs.writeFileSync(
      path.join(seedsDir, '002_FailingSeeder.js'),
      `export async function run() {
        throw new Error('database constraint violation');
      }`
    );
    const db = createFakeDb();
    await assert.rejects(
      async () => SeederRunner.seed(seedsDir, db),
      (err) => {
        assert.ok(err.message.includes('seeder 002_FailingSeeder.js failed: database constraint violation'));
        return true;
      }
    );
  });

  it('rethrows connection errors encountered during table count checks', async () => {
    fs.writeFileSync(
      path.join(seedsDir, '003_ConnFailSeeder.js'),
      `export async function run({ table }) {
        await table('users').insert({ name: 'satou' });
      }`
    );
    const db = {
      calls: [],
      cfg: { name: 'test' },
      async ensureDatabaseExists() { },
      async transaction(fn) {
        const fakeConn = {
          async query(sql) {
            if (sql.includes('COUNT(')) {
              const connErr = new Error('connection lost');
              connErr.code = 'ECONNREFUSED';
              throw connErr;
            }
            return [];
          }
        };
        await fn(fakeConn);
      }
    };
    await assert.rejects(
      async () => SeederRunner.seed(seedsDir, db),
      (err) => {
        return err.message.includes('connection lost');
      }
    );
  });

  it('runs only targeted seeder by exact filename or prefixless name', async () => {
    fs.writeFileSync(
      path.join(seedsDir, '001_FirstSeeder.js'),
      `export async function run() { globalThis.__seed_order = (globalThis.__seed_order || []).concat('first'); }`
    );
    fs.writeFileSync(
      path.join(seedsDir, '002_SecondSeeder.js'),
      `export async function run() { globalThis.__seed_order = (globalThis.__seed_order || []).concat('second'); }`
    );

    const db = createFakeDb();
    delete globalThis.__seed_order;

    await SeederRunner.seed(seedsDir, db, 'SecondSeeder');
    assert.deepEqual(globalThis.__seed_order, ['second']);

    delete globalThis.__seed_order;
    await SeederRunner.seed(seedsDir, db, '001_FirstSeeder.js');
    assert.deepEqual(globalThis.__seed_order, ['first']);
    delete globalThis.__seed_order;
  });

  it('throws error when targeted seeder is not found', async () => {
    fs.writeFileSync(
      path.join(seedsDir, '001_FirstSeeder.js'),
      `export async function run() {}`
    );
    const db = createFakeDb();
    await assert.rejects(
      async () => SeederRunner.seed(seedsDir, db, 'NonExistentSeeder'),
      (err) => {
        assert.ok(err.message.includes('seeder "NonExistentSeeder" not found'));
        return true;
      }
    );
  });

  it('SeedCommand signature includes --force', async () => {
    const { default: SeedCommand } = await import('../console/commands/Database/SeedCommand.js');
    const cmd = new SeedCommand();
    assert.equal(cmd.signature.includes('--force'), true);
  });

  it('synchronizes global app db with txDb during seed', async () => {
    const seedFile = path.join(seedsDir, 'TestSeeder.js');

    fs.writeFileSync(seedFile, `
      import { getActiveApp } from '${internalsUrl}';
      export async function run({ db }) {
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
      async ensureDatabaseExists() { },
      async ensureTableExists() { },
      async query(sql, params) { return []; }
    };

    const prevApp = getActiveApp();
    const originalApp = { db: poolDb };
    setActiveApp(originalApp);

    try {
      await SeederRunner.seed(seedsDir, poolDb);
      assert.equal(getActiveApp().db, poolDb);
    } finally {
      if (prevApp) setActiveApp(prevApp);
      else clearActiveApp();
    }
  });

  it('rolls back transaction when seeder is skipped due to non empty table', async () => {
    fs.writeFileSync(
      path.join(seedsDir, '001_SkipRollbackSeeder.js'),
      `export async function run({ table }) {
        await table('users').insert({ name: 'satou' });
      }`
    );
    let rolledBack = false;
    let committed = false;
    const db = {
      calls: [],
      cfg: { name: 'test' },
      async ensureDatabaseExists() { },
      async transaction(fn) {
        const fakeConn = {
          async query(sql) {
            if (sql.includes('COUNT(')) {
              return [{ cnt: 1 }];
            }
            return [];
          }
        };
        try {
          await fn(fakeConn);
          committed = true;
        } catch (e) {
          rolledBack = true;
          throw e;
        }
      }
    };

    await SeederRunner.seed(seedsDir, db);
    assert.equal(rolledBack, true);
    assert.equal(committed, false);
  });

  it('skips seeders already executed via call helper in parent seeder', async () => {
    fs.writeFileSync(
      path.join(seedsDir, '001_DatabaseSeeder.js'),
      `export async function run({ call }) {
        globalThis.__sub_seed_calls = (globalThis.__sub_seed_calls || 0) + 1;
        await call('ChildSeeder');
      }`
    );
    fs.writeFileSync(
      path.join(seedsDir, '002_ChildSeeder.js'),
      `export async function run() {
        globalThis.__child_seed_calls = (globalThis.__child_seed_calls || 0) + 1;
      }`
    );

    const db = createFakeDb();
    delete globalThis.__sub_seed_calls;
    delete globalThis.__child_seed_calls;

    let completionMessage = '';
    const origCompletion = Terminal.completion;
    Terminal.completion = (msg) => { completionMessage = msg; };

    try {
      await SeederRunner.seed(seedsDir, db);
    } finally {
      Terminal.completion = origCompletion;
    }

    assert.equal(globalThis.__sub_seed_calls, 1);
    assert.equal(globalThis.__child_seed_calls, 1);
    assert.ok(completionMessage.includes('seeded 2 seeders'));

    delete globalThis.__sub_seed_calls;
    delete globalThis.__child_seed_calls;
  });

  it('marks subseeder with error item when subseeder throws', async () => {
    fs.writeFileSync(
      path.join(seedsDir, '001_MainSeeder.js'),
      `export async function run({ call }) {
        await call('FailingChildSeeder');
      }`
    );
    fs.writeFileSync(
      path.join(seedsDir, '002_FailingChildSeeder.js'),
      `export async function run() {
        throw new Error('child failed');
      }`
    );

    const items = [];
    const origItem = Terminal.item;
    Terminal.item = (name, status) => { items.push({ name, status }); };

    const db = createFakeDb();
    try {
      await assert.rejects(
        async () => SeederRunner.seed(seedsDir, db),
        /child failed/
      );
    } finally {
      Terminal.item = origItem;
    }

    assert.ok(items.some(i => i.name === '002_FailingChildSeeder.js' && i.status === 'error'));
  });

  it('skips seeder when model insert targets non empty table', async () => {
    const { default: Model } = await import('../core/database/Model.js');
    class Article extends Model {
      static table = 'articles';
    }

    fs.writeFileSync(
      path.join(seedsDir, '001_ArticleSeeder.js'),
      `export async function run() {
        await Article.create({ title: 'first' });
      }`
    );

    const calls = [];
    const db = {
      cfg: { name: 'test' },
      table(name) {
        return {
          async count() { return 1; },
          async insert(data) { calls.push(data); return { insertId: 1 }; }
        };
      },
      async query(sql, params) { return []; },
      async ensureDatabaseExists() {},
      async transaction(fn) {
        await fn({
          async query(sql) {
            if (sql.includes('COUNT(')) return [{ cnt: 1 }];
            return [];
          }
        });
      }
    };

    globalThis.Article = Article;

    const items = [];
    const origItem = Terminal.item;
    Terminal.item = (name, status, opts) => { items.push({ name, status, ...opts }); };

    try {
      await SeederRunner.seed(seedsDir, db);
    } finally {
      Terminal.item = origItem;
      delete globalThis.Article;
    }

    assert.equal(calls.length, 0);
    assert.ok(items.some(i => i.status === 'warn' && i.tag?.includes('articles table not empty')));
  });
});

describe('makeTxDb', () => {
  it('exposes query, queryCache, cfg, and table factory', async () => {
    const { makeTxDb } = await import('../core/support/InternalHelpers.js');
    const baseDb = { cfg: { name: 'test' }, queryCache: new Map() };
    const connQueryCalls = [];
    const conn = { async query(sql, params) { connQueryCalls.push({ sql, params }); return [[]]; } };
    const tx = makeTxDb(baseDb, conn);
    assert.equal(tx.cfg.name, 'test');
    assert.ok(tx.queryCache instanceof Map);
    assert.equal(typeof tx.table, 'function');
    await tx.query('SELECT 1', []);
    assert.equal(connQueryCalls.length, 1);
    assert.equal(connQueryCalls[0].sql, 'SELECT 1');
  });

  it('table() returns a bound TableQuery whose queries run on the connection', async () => {
    const { makeTxDb } = await import('../core/support/InternalHelpers.js');
    const baseDb = { cfg: { name: 'test' }, queryCache: new Map() };
    const connQueryCalls = [];
    const conn = { async query(sql, params) { connQueryCalls.push({ sql, params }); return []; } };
    const tx = makeTxDb(baseDb, conn);
    const builder = tx.table('users');
    assert.equal(typeof builder.get, 'function');
    await builder.get();
    assert.ok(connQueryCalls.some(c => c.sql.includes('users')), `${JSON.stringify(connQueryCalls)}`);
  });

  it('supports ensureTableExists and insert on txDb', async () => {
    const { makeTxDb } = await import('../core/support/InternalHelpers.js');
    const verified = new Set();
    const baseDb = {
      cfg: { name: 'test' },
      async ensureTableExists(tbl) { verified.add(tbl); }
    };
    const connQueryCalls = [];
    const conn = { async query(sql, params) { connQueryCalls.push({ sql, params }); return [{ insertId: 1 }, undefined]; } };
    const tx = makeTxDb(baseDb, conn);
    await tx.ensureTableExists('app_settings');
    assert.ok(verified.has('app_settings'));
    await tx.insert('app_settings', { key: 'test' });
    assert.equal(connQueryCalls.length, 1);
    assert.ok(connQueryCalls[0].sql.includes('INSERT INTO `app_settings`'));
  });
});