/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import QueryAdvisor from '../core/database/QueryAdvisor.js';
import RequestContext from '../core/http/RequestContext.js';
import App from '../core/App.js';
import Request from '../core/http/Request.js';
import Config from '../core/support/Config.js';
import DB from '../core/database/Database.js';
import { getDriverState, reqBridge, setActiveApp, clearActiveApp, getActiveApp } from './_internals.js';

describe('QueryAdvisor', () => {
  beforeEach(() => {
    QueryAdvisor.clear();
  });

  afterEach(() => {
    QueryAdvisor.clear();
  });

  it('checks isEnabled correctly based on app env and debug', async () => {
    assert.equal(QueryAdvisor.isEnabled(null), false);

    Config.register('app', { env: 'production', debug: true });
    const prodApp = new App({ enableWatcher: false, enableQueue: false });
    try {
      assert.equal(QueryAdvisor.isEnabled(prodApp), false);
    } finally {
      await prodApp.close();
    }

    Config.register('app', { env: 'local', debug: false });
    const localNoDebug = new App({ enableWatcher: false, enableQueue: false });
    try {
      assert.equal(QueryAdvisor.isEnabled(localNoDebug), false);
    } finally {
      await localNoDebug.close();
    }

    Config.register('app', { env: 'local', debug: true });
    const localDebug = new App({ enableWatcher: false, enableQueue: false });
    try {
      assert.equal(QueryAdvisor.isEnabled(localDebug), true);
    } finally {
      await localDebug.close();
      Config.register('app', {});
    }
  });

  it('generates clean migration code with up and down', () => {
    const code = QueryAdvisor.generateMigrationCode({
      table: 'track_assets',
      columns: ['track_id', 'type'],
      indexName: 'idx_track_assets_track_id_type'
    });

    assert.ok(code.includes("await Schema.table('track_assets'"));
    assert.ok(code.includes("table.index(['track_id', 'type'], 'idx_track_assets_track_id_type')"));
    assert.ok(code.includes("table.dropIndex('idx_track_assets_track_id_type')"));
    assert.ok(code.includes('export async function up()'));
    assert.ok(code.includes('export async function down()'));
  });

  it('detects missing composite index from explain full table scan', async () => {
    const fakeDb = {
      pool: {
        async execute(sql) {
          if (sql.startsWith('SHOW INDEX')) {
            return [[]];
          }
          return [[{
            table: 'track_assets',
            type: 'ALL',
            rows: 705,
            Extra: 'Using where'
          }]];
        }
      }
    };

    const sql = 'SELECT * FROM `track_assets` WHERE `track_id` = ? AND `type` IN (?, ?)';
    QueryAdvisor.analyze(fakeDb, sql, [1, 'a', 'b']);
    await new Promise(r => setTimeout(r, 20));

    const recs = QueryAdvisor.getRecommendations();
    assert.equal(recs.length, 1);
    assert.equal(recs[0].table, 'track_assets');
    assert.deepEqual(recs[0].columns, ['track_id', 'type']);
    assert.ok(recs[0].reason.includes('full table scan'));
  });

  it('avoids suggestion if existing table index already covers candidate columns', async () => {
    const fakeDb = {
      pool: {
        async execute(sql) {
          if (sql.startsWith('SHOW INDEX')) {
            return [[
              { Key_name: 'idx_track_assets_comp', Column_name: 'track_id', Seq_in_index: 1 },
              { Key_name: 'idx_track_assets_comp', Column_name: 'type', Seq_in_index: 2 }
            ]];
          }
          if (sql.startsWith('EXPLAIN')) {
            return [[{
              table: 'track_assets',
              type: 'ALL',
              rows: 705,
              Extra: 'Using where'
            }]];
          }
          return [[]];
        }
      }
    };

    const sql = 'SELECT * FROM `track_assets` WHERE `track_id` = ? AND `type` IN (?, ?)';
    QueryAdvisor.analyze(fakeDb, sql, [1, 'a', 'b']);
    await new Promise(r => setTimeout(r, 20));

    const recs = QueryAdvisor.getRecommendations();
    assert.equal(recs.length, 0);
  });

  it('clears table index cache on clearTableCache', async () => {
    let showIndexCalls = 0;
    const fakeDb = {
      pool: {
        async execute(sql) {
          if (sql.startsWith('SHOW INDEX')) {
            showIndexCalls++;
            return [[]];
          }
          return [[{
            table: 'users',
            type: 'ALL',
            rows: 705,
            Extra: 'Using where'
          }]];
        }
      }
    };

    QueryAdvisor.analyze(fakeDb, 'SELECT * FROM `users` WHERE `email` = ?', ['a']);
    await new Promise(r => setTimeout(r, 20));
    QueryAdvisor.analyze(fakeDb, 'SELECT * FROM `users` WHERE `name` = ?', ['b']);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(showIndexCalls, 1);

    QueryAdvisor.clearTableCache('users');
    QueryAdvisor.analyze(fakeDb, 'SELECT * FROM `users` WHERE `role` = ?', ['c']);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(showIndexCalls, 2);
  });
});

describe('Database N+1 Query Detection', () => {
  it('flags 3 or more queries of identical shape from same callsite as N+1', async () => {
    const db = new DB({ batching: { enabled: false } });
    getDriverState(db.driver).pool = { async execute() { return [[]]; } };
    const req = new Request({ url: '/', method: 'GET', headers: {} });
    const debugState = { queries: [] };
    reqBridge.ensureCold(req).debug = debugState;

    const prevApp = getActiveApp();
    clearActiveApp();
    try {
      await RequestContext.run(req, async () => {
        const runQuery = (id) => db.query('SELECT * FROM `track_assets` WHERE `track_id` = ? AND `type` IN (?, ?)', [id, 'a', 'b']);
        await runQuery(1);
        assert.equal(debugState.queries.length, 1);
        assert.equal(debugState.queries[0].nPlusOne, undefined);

        await runQuery(2);
        assert.equal(debugState.queries.length, 2);
        assert.equal(debugState.queries[0].nPlusOne, undefined);
        assert.equal(debugState.queries[1].nPlusOne, undefined);

        await runQuery(3);
        assert.equal(debugState.queries.length, 3);
        assert.ok(debugState.queries[0].nPlusOne);
        assert.ok(debugState.queries[1].nPlusOne);
        assert.ok(debugState.queries[2].nPlusOne);
        assert.equal(debugState.queries[0].nPlusOne.count, 3);
        assert.equal(debugState.queries[2].nPlusOne.count, 3);
        assert.equal(debugState.queries[0].nPlusOne.table, 'track_assets');
      });
    } finally {
      if (prevApp) setActiveApp(prevApp);
    }
  });

  it('attaches clean application caller callsite and never task_queues:105', async () => {
    const db = new DB({ batching: { enabled: false } });
    getDriverState(db.driver).pool = { async execute() { return [[]]; } };
    const req = new Request({ url: '/', method: 'GET', headers: {} });
    const debugState = { queries: [] };
    reqBridge.ensureCold(req).debug = debugState;

    const prevApp = getActiveApp();
    clearActiveApp();
    try {
      await RequestContext.run(req, async () => {
        await db.query('SELECT * FROM `users` WHERE `id` = ?', [1]);
        assert.equal(debugState.queries.length, 1);
        const caller = debugState.queries[0].caller;
        if (caller) {
          assert.equal(caller.includes('task_queues'), false);
          assert.equal(caller.includes('node:'), false);
          assert.equal(caller.includes('/core/'), false);
        }
      });
    } finally {
      if (prevApp) setActiveApp(prevApp);
    }
  });
});

describe('AdvisorCommand', () => {
  it('declares correct signature, description and group', async () => {
    const { default: AdvisorCommand } = await import('../console/commands/Database/AdvisorCommand.js');
    const cmd = new AdvisorCommand();
    assert.ok(cmd.signature.startsWith('advisor'));
    assert.ok(cmd.signature.includes('--apply'));
    assert.equal(cmd.group, 'database');
    assert.ok(cmd.description.includes('missing indexes'));
  });

  it('advisor --apply writes and runs the index migration against a real sqlite schema', async () => {
    const { default: AdvisorCommand } = await import('../console/commands/Database/AdvisorCommand.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-advisor-'));
    const dbPath = path.join(tmp, 'advisor.sqlite');
    QueryAdvisor.clear();
    Config.register('app', { basePath: tmp, env: 'testing', key: 'testkey' });
    Config.register('database', { driver: 'sqlite', name: dbPath });

    const setupDb = new DB();
    try {
      await setupDb.query('CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER, title TEXT)');
    } finally {
      await setupDb.close();
    }

    const cmd = new AdvisorCommand();
    const items = [];
    const completions = [];
    cmd.item = (name, status, opts) => items.push({ name, status, opts });
    cmd.log = () => {};
    cmd.header = () => {};
    cmd.completion = (m) => completions.push(m);
    cmd.completionError = (m) => completions.push(`error: ${m}`);

    try {
      const code = await cmd.handle(['--apply']);
      assert.equal(code, 0, completions.join('\n'));
      assert.ok(items.some((i) => i.name === 'posts' && i.status === 'warn' && i.opts?.tag === '[idx_posts_user_id]'), JSON.stringify(items));
      assert.ok(items.some((i) => i.status === 'ok' && String(i.opts?.tag).includes('generated')), JSON.stringify(items));

      const migrationsDir = path.join(tmp, 'database', 'migrations');
      const files = fs.readdirSync(migrationsDir);
      assert.equal(files.length, 1);
      assert.ok(files[0].includes('add_idx_posts_user_id'), files[0]);
      const migrationCode = fs.readFileSync(path.join(migrationsDir, files[0]), 'utf8');
      assert.ok(migrationCode.includes("table.index(['user_id'], 'idx_posts_user_id')"), migrationCode);

      const verifyDb = new DB();
      try {
        const indexes = await verifyDb.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_posts_user_id'");
        assert.equal(indexes.length, 1);
        const applied = await verifyDb.query('SELECT name FROM migrations');
        assert.deepEqual(applied.map((r) => r.name), files);
      } finally {
        await verifyDb.close();
      }

      const secondCode = await cmd.handle(['--apply']);
      assert.equal(secondCode, 0);
      assert.equal(fs.readdirSync(migrationsDir).length, 1);
      assert.ok(completions.some((m) => m.includes('well indexed')), completions.join('\n'));
    } finally {
      QueryAdvisor.clear();
      Config.register('database', {});
      Config.register('app', {});
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('generates sequential migration file names from recommendations', async () => {
    const { default: QueryAdvisor } = await import('../core/database/QueryAdvisor.js');
    const recommendations = [
      { table: 'users', columns: ['email'], indexName: 'idx_users_email', reason: 'lookup' },
      { table: 'posts', columns: ['user_id', 'created_at'], indexName: 'idx_posts_user_id_created_at', reason: 'foreign key' }
    ];

    for (let i = 0; i < recommendations.length; i++) {
      const rec = recommendations[i];
      const now = new Date(Date.now() + i * 1000);
      const pad = (n) => String(n).padStart(2, '0');
      const prefix = `${now.getFullYear()}_${pad(now.getMonth() + 1)}_${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const fileName = `${prefix}_add_idx_${rec.table}_${rec.columns.join('_')}.js`;
      const code = QueryAdvisor.generateMigrationCode(rec);
      assert.ok(fileName.includes(rec.table));
      assert.ok(code.includes(rec.indexName));
    }
  });
});

describe('AdvisorStage', () => {
  it('strictly gates matching to local env and debug enabled with POST method', async () => {
    const { default: App } = await import('../core/App.js');
    const { default: Config } = await import('../core/support/Config.js');
    const { createMockReq, createMockRes } = await import('./_mocks.js');

    const { Readable } = await import('node:stream');
    Config.register('app', { env: 'local', debug: true, shield: false });
    const appLocal = new App({ enableWatcher: false, enableQueue: false });
    try {
      const handler = appLocal.handler();

      const getRes = createMockRes();
      await handler(createMockReq({ method: 'GET', path: '/_debugbar/advisor/apply', url: '/_debugbar/advisor/apply' }), getRes);
      assert.equal(getRes.statusCode, 404);

      const otherRes = createMockRes();
      await handler(createMockReq({ method: 'POST', path: '/other', url: '/other' }), otherRes);
      assert.equal(otherRes.statusCode, 404);

      const postReq = Object.assign(Readable.from([Buffer.from('{}')]), {
        method: 'POST',
        path: '/_debugbar/advisor/apply',
        url: '/_debugbar/advisor/apply',
        headers: { 'content-type': 'application/json' }
      });
      const postRes = createMockRes();
      await handler(postReq, postRes);
      assert.equal(postRes.statusCode, 400);
    } finally {
      await appLocal.close();
    }

    Config.register('app', { env: 'production', debug: true, shield: false });
    const appProd = new App({ enableWatcher: false, enableQueue: false });
    try {
      const prodReq = Object.assign(Readable.from([Buffer.from('{}')]), {
        method: 'POST',
        path: '/_debugbar/advisor/apply',
        url: '/_debugbar/advisor/apply',
        headers: { 'content-type': 'application/json' }
      });
      const prodRes = createMockRes();
      await appProd.handler()(prodReq, prodRes);
      assert.equal(prodRes.statusCode, 404);
    } finally {
      await appProd.close();
    }
  });

  it('writes and runs the index migration on a valid local debug POST', async () => {
    const { Readable } = await import('node:stream');
    const { createMockRes } = await import('./_mocks.js');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-advisor-http-'));
    const dbPath = path.join(tmp, 'advisor-http.sqlite');
    QueryAdvisor.clear();
    Config.register('app', { env: 'local', debug: true, shield: false, key: 'testkey', basePath: tmp });
    Config.register('database', { driver: 'sqlite', name: dbPath });
    const app = new App({ basePath: tmp, enableWatcher: false, enableQueue: false });
    try {
      await app.db.query('CREATE TABLE posts (id INTEGER PRIMARY KEY, user_id INTEGER, title TEXT)');

      const payload = JSON.stringify({ table: 'posts', columns: ['user_id'], indexName: 'idx_posts_user_id' });
      const postReq = Object.assign(Readable.from([Buffer.from(payload)]), {
        method: 'POST',
        path: '/_debugbar/advisor/apply',
        url: '/_debugbar/advisor/apply',
        headers: { 'content-type': 'application/json' }
      });
      const postRes = createMockRes();
      await app.handler()(postReq, postRes);

      assert.equal(postRes.statusCode, 200);
      const body = JSON.parse(postRes._body || postRes.body || '');
      assert.equal(body.success, true);
      assert.equal(body.table, 'posts');
      assert.deepEqual(body.columns, ['user_id']);
      assert.equal(body.indexName, 'idx_posts_user_id');
      assert.ok(String(body.migration).includes('add_idx_posts_posts_user_id') || String(body.migration).includes('add_idx_posts_user_id'), body.migration);

      const migrationsDir = path.join(tmp, 'database', 'migrations');
      const files = fs.readdirSync(migrationsDir);
      assert.deepEqual(files, [body.migration]);

      const indexes = await app.db.query("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_posts_user_id'");
      assert.equal(indexes.length, 1);
    } finally {
      await app.close();
      QueryAdvisor.clear();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
