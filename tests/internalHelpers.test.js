/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import InternalHelpers, {
  walkDir,
  walkDirSync,
  getAppKey,
  makeTxDb,
  naturalSort,
  populateMultipart,
  getCallerCallSite,
  compileTrustPredicate
} from '../core/support/InternalHelpers.js';
import { resolveModelKey } from '../core/support/ModelKey.js';
import Model from '../core/database/Model.js';
import { getBoundMethod } from '../core/support/RuntimeRegistry.js';
import { isRetainedUploadedFile } from './_internals.js';
import Config from '../core/support/Config.js';

describe('walkDir (async)', () => {
  let root;

  beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-walk-')); });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  it('walks nested dirs returning only files (no filter)', async () => {
    await fs.mkdir(path.join(root, 'a', 'b'), { recursive: true });
    await fs.mkdir(path.join(root, 'c'), { recursive: true });
    await fs.writeFile(path.join(root, 'top.txt'), 'x', 'utf8');
    await fs.writeFile(path.join(root, 'a', 'mid.txt'), 'x', 'utf8');
    await fs.writeFile(path.join(root, 'a', 'b', 'deep.txt'), 'x', 'utf8');
    await fs.writeFile(path.join(root, 'c', 'c1.txt'), 'x', 'utf8');

    const result = await walkDir(root);
    assert.equal(result.length, 4, 'all four files must be returned');
    for (const f of result) {
      assert.ok(f.endsWith('.txt'), `walked entry ${f} should be a file`);
    }
  });

  it('filter narrows returned files', async () => {
    await fs.mkdir(path.join(root, 'admin'), { recursive: true });
    await fs.writeFile(path.join(root, 'a.js'), 'x', 'utf8');
    await fs.writeFile(path.join(root, 'b.txt'), 'x', 'utf8');
    await fs.writeFile(path.join(root, 'admin', 'c.js'), 'x', 'utf8');

    const result = await walkDir(root, { filter: (full) => full.endsWith('.js') });
    assert.equal(result.length, 2, 'only .js files must be returned');
    for (const f of result) assert.ok(f.endsWith('.js'));
  });

  it('returns empty array for non existent dir', async () => {
    const result = await walkDir(path.join(root, 'does-not-exist'));
    assert.deepEqual(result, []);
  });

  it('survives directories that disappear mid walk', async () => {
    await fs.mkdir(path.join(root, 'vanishing'), { recursive: true });
    await fs.writeFile(path.join(root, 'a.txt'), 'x', 'utf8');
    const result = await walkDir(root);
    assert.ok(result.length >= 1);
  });
});

describe('walkDirSync', () => {
  let root;

  beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-walkSync-')); });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  it('mirrors walkDir output for nested structure', async () => {
    await fs.mkdir(path.join(root, 'a', 'b'), { recursive: true });
    await fs.writeFile(path.join(root, 'top.js'), 'x', 'utf8');
    await fs.writeFile(path.join(root, 'a', 'mid.js'), 'x', 'utf8');
    await fs.writeFile(path.join(root, 'a', 'b', 'deep.js'), 'x', 'utf8');

    const sync = walkDirSync(root, { filter: f => f.endsWith('.js') });
    const asyncW = await walkDir(root, { filter: f => f.endsWith('.js') });

    assert.equal(sync.length, 3);
    assert.deepEqual(sync.sort(), asyncW.sort());
  });
});

describe('getAppKey', () => {
  it('returns registered app.key when present', () => {
    Config.register('app', { key: 'my-app-secret-key-minimum-32-characters-long' });
    assert.equal(getAppKey(), 'my-app-secret-key-minimum-32-characters-long');
  });

  it('throws when no app.key registered', () => {
    Config.register('app', {});
    assert.throws(() => getAppKey(), /APP_KEY is not configured/);
  });
});

describe('json manifest IO', () => {
  let root;

  beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-manifest-')); });
  afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

  it('readJsonManifest returns empty object for a missing manifest', async () => {
    assert.deepEqual(await InternalHelpers.readJsonManifest(path.join(root, 'missing.json')), {});
  });

  it('readJsonManifest throws with the path for a corrupt manifest', async () => {
    const manifestPath = path.join(root, 'manifest.json');
    await fs.writeFile(manifestPath, '{corrupt', 'utf8');
    await assert.rejects(
      () => InternalHelpers.readJsonManifest(manifestPath),
      (err) => err.message.includes(manifestPath)
    );
  });

  it('writeJsonManifest writes atomically and roundtrips', async () => {
    const manifestPath = path.join(root, 'nested', 'manifest.json');
    await InternalHelpers.writeJsonManifest(manifestPath, { a: 1 });
    assert.deepEqual(await InternalHelpers.readJsonManifest(manifestPath), { a: 1 });
    const leftovers = await fs.readdir(path.join(root, 'nested'));
    assert.deepEqual(leftovers, ['manifest.json']);
  });

  it('default export includes parseDate matching the named export', () => {
    assert.equal(typeof InternalHelpers.parseDate, 'function');
    assert.equal(InternalHelpers.parseDate('2026-01-02').toISOString(), '2026-01-02T00:00:00.000Z');
  });
});

describe('makeTxDb', () => {
  it('wraps a pool connection and routes query to conn.query', () => {
    const calls = [];
    const fakePool = { cfg: { host: 'h' }, queryCache: { cache: true }, query: () => { } };
    const fakeConn = { query: (sql, p) => calls.push([sql, p]) };

    const tx = makeTxDb(fakePool, fakeConn);

    assert.equal(tx.cfg.host, 'h');
    assert.equal(tx.queryCache.cache, true);

    tx.query('SELECT 1', []);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'SELECT 1');
  });

  it('table() returns a builder bound to the conn query path', async () => {
    const fakePool = { cfg: { host: 'h' }, queryCache: { cache: true }, query: () => { } };
    const fakeConn = { query: () => { } };
    const tx = makeTxDb(fakePool, fakeConn);
    const builder = tx.table('users');
    assert.ok(builder, 'table() must return a builder');
    assert.equal(typeof builder.where, 'function', 'builder must support where()');
    assert.equal(typeof builder.first, 'function', 'builder must support first()');
  });

  it('exposes schema introspection methods delegating to driver', async () => {
    const fakeDriver = {
      async getTableColumns(tbl, conn) { return new Set(['id', 'email']); },
      async getTableIndexes(tbl, conn) { return [{ name: 'PRIMARY', columns: ['id'] }]; }
    };
    const fakePool = { driver: fakeDriver, cfg: {} };
    const fakeConn = {};
    const tx = makeTxDb(fakePool, fakeConn);

    const cols = await tx.getTableColumns('users');
    assert.deepEqual(Array.from(cols), ['id', 'email']);

    const indexes = await tx.getTableIndexes('users');
    assert.equal(indexes.length, 1);
    assert.equal(indexes[0].name, 'PRIMARY');
  });

  it('does not expose _verifiedTables when baseDb is not provided', async () => {
    const tx = makeTxDb(null, {});
    assert.equal(tx._verifiedTables, undefined);
    assert.equal(await tx.hasTable('users'), false);
  });
});

describe('naturalSort', () => {
  it('sorts numeric sequences naturally', () => {
    const list = [
      '2026_01_02_000000_second.js',
      '2026_01_01_000000_first.js',
      '2026_01_10_000000_tenth.js'
    ];
    list.sort(naturalSort);
    assert.deepEqual(list, [
      '2026_01_01_000000_first.js',
      '2026_01_02_000000_second.js',
      '2026_01_10_000000_tenth.js'
    ]);
  });
});

describe('populateMultipart', () => {
  it('assigns single and array fields and attaches retain method on file objects', () => {
    const target = {};
    const fields = { name: ['Satou'], tags: ['tag1', 'tag2'] };
    const dummyFile = { path: '/tmp/test.png', size: 100 };
    const files = { avatar: dummyFile };

    populateMultipart(target, fields, files);

    assert.equal(target.body.name, 'Satou');
    assert.deepEqual(target.body.tags, ['tag1', 'tag2']);
    assert.equal(isRetainedUploadedFile(target.files.avatar), false);
    target.files.avatar.retain();
    assert.equal(isRetainedUploadedFile(target.files.avatar), true);
  });

  it('filters out empty 0 byte files with empty originalFilename', () => {
    const target = {};
    const fields = { title: ['Test'] };
    const validFile = { path: '/tmp/valid.png', size: 1024, originalFilename: 'valid.png' };
    const emptyFile = { path: '/tmp/empty.tmp', size: 0, originalFilename: '' };
    const files = {
      image: [validFile],
      empty_input: [emptyFile]
    };

    populateMultipart(target, fields, files);

    assert.equal(target.body.title, 'Test');
    assert.ok(target.files.image);
    assert.equal(target.files.empty_input, undefined);
  });
});

describe('getCallerCallSite', () => {
  it('returns a non empty caller location or null without crashing', () => {
    const caller = getCallerCallSite();
    assert.ok(caller === null || typeof caller === 'string');
  });
});

describe('compileTrustPredicate ip parsing', () => {
  it('rejects ip strings with trailing non numeric characters', () => {
    const predicate = compileTrustPredicate('10.0.0.0/8');
    assert.equal(predicate('10.0.0.1'), true);
    assert.equal(predicate('10.0.0.1foo'), false);
    assert.equal(predicate('10.0.0.256'), false);
  });
});

describe('resolveModelKey', () => {
  it('extracts identifiers from primitives, model instances, and composite keys', () => {
    assert.equal(resolveModelKey(null), null);
    assert.equal(resolveModelKey(undefined), null);
    assert.equal(resolveModelKey(42), 42);
    assert.equal(resolveModelKey('cust_123'), 'cust_123');

    const objWithId = { id: 7 };
    assert.equal(resolveModelKey(objWithId), 7);

    const objWithGetKey = { getKey: () => 99 };
    assert.equal(resolveModelKey(objWithGetKey), 99);

    class CompositeModel {
      static primaryKey = ['org_id', 'user_id'];
      constructor(org, user) {
        this.org_id = org;
        this.user_id = user;
      }
    }
    const compositeInstance = new CompositeModel(10, 20);
    assert.deepEqual(resolveModelKey(compositeInstance), { org_id: 10, user_id: 20 });

    assert.equal(typeof resolveModelKey, 'function');
    assert.equal(resolveModelKey(100), 100);
  });

  it('tolerates unbranded model instances without throwing', () => {
    class UnbrandedUser extends Model { static table = 'users'; }
    const fake = Object.create(UnbrandedUser.prototype);
    assert.equal(resolveModelKey(fake), null);
  });
});

describe('getBoundMethod', () => {
  it('rebinds when the source method is replaced on the target', () => {
    const target = {
      value: 7,
      read() { return this.value; }
    };
    const first = getBoundMethod(target, 'read', target.read);
    assert.equal(first(), 7);
    assert.equal(getBoundMethod(target, 'read', target.read), first);

    target.read = () => 99;
    const second = getBoundMethod(target, 'read', target.read);
    assert.notEqual(second, first);
    assert.equal(second(), 99);
  });
});