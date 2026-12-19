/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMockDb } from './_mocks.js';
import Config from '../core/support/Config.js';
import RequestContext from '../core/http/RequestContext.js';
import { getActiveApp, setActiveApp, clearActiveApp, setModelDb, resetPepperCache } from './_internals.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TMP = path.join(__dirname, '.dxTmp');
fs.mkdirSync(TMP, { recursive: true });

const CORE_PATHS = {
  DiagnosticError: 'diagnostics/DiagnosticError',
  Model: 'database/Model',
  QueryBuilder: 'database/QueryBuilder',
  Router: 'http/Router',
  Request: 'http/Request',
  Response: 'http/Response',
  Hash: 'support/Hash',
  ShieldGuard: 'http/ShieldGuard',
  Schema: 'database/Schema',
  Locale: 'support/Locale',
  SqlHelpers: 'database/SqlHelpers',
  Storage: 'storage/Storage',
  StorageDisk: 'storage/StorageDisk',
  ViewEngine: 'views/ViewEngine',
  MiddlewareRunner: 'http/MiddlewareRunner',
  MigrationRunner: 'database/MigrationRunner',
  Helpers: 'support/Helpers',
  Database: 'database/Database',
  ErrorHandler: 'diagnostics/ErrorHandler',
  Scheduler: 'queue/Scheduler',
  Paginator: 'database/Paginator',
  LruMap: 'support/LruMap'
};

function loadFresh(name) {
  const sub = CORE_PATHS[name] || name;
  return import(`../core/${sub}.js?dx=${Math.random()}`);
}

function labels(err) {
  const cls = _DiagnosticClass || DiagnosticError;
  if (!cls) {
    throw new Error('labels() called before DiagnosticError class resolved');
  }
  return cls.render(err, []) || [];
}

function assertLabels(err, expect) {
  const rendered = labels(err);
  const flat = rendered.join('\n');
  const matches = (line, label, needle) => {
    if (needle instanceof RegExp) return line.startsWith(label) && needle.test(line);
    return line.startsWith(label) && line.includes(needle);
  };
  if (expect.for !== undefined) {
    assert.ok(rendered.some(l => matches(l, '    for:', expect.for)), `expected "for: ${expect.for}" in:\n${flat}`);
  }
  if (expect.received !== undefined) {
    assert.ok(rendered.some(l => matches(l, '    received:', expect.received)), `expected "received: ${expect.received}" in:\n${flat}`);
  }
  if (expect.expected !== undefined) {
    assert.ok(rendered.some(l => matches(l, '    expected:', expect.expected)), `expected "expected: ${expect.expected}" in:\n${flat}`);
  }
  if (expect.tip) {
    assert.ok(rendered.some(l => matches(l, '    tip:', expect.tip)), `expected "tip: ${expect.tip}" in:\n${flat}`);
  }
}

async function trigger(fn) {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  throw new Error('expected throw did not happen');
}

let DiagnosticError;
let _DiagnosticClass;
let fsAsync, os;
async function getDiagnosticClass() {
  if (!_DiagnosticClass) {
    _DiagnosticClass = (await loadFresh('DiagnosticError')).default;
    DiagnosticError = _DiagnosticClass;
  }
  return _DiagnosticClass;
}
async function getFs() {
  if (!fsAsync) {
    fsAsync = await import('fs/promises');
    os = (await import('os')).default;
  }
  return { fsAsync, os };
}
let originalApp;

describe('DiagnosticError core', () => {
  before(async () => {
    DiagnosticError = await getDiagnosticClass();
  });

  it('produces diagnostic labels for an explicit throw', () => {
    const err = new DiagnosticError('boom', {
      for: 'token',
      received: undefined,
      expected: 'string',
      tip: 'set the token'
    });
    assertLabels(err, { for: 'token', received: 'undefined', expected: 'string', tip: 'set the token' });
  });

  it('redacts sensitive keys in received values', () => {
    const out = DiagnosticError.formatValue({
      password: 'hunter2',
      remember_token: 'rt',
      safe: 'x'
    });
    assert.match(out, /\[REDACTED\]/);
    assert.match(out, /safe: 'x'/);
    assert.doesNotMatch(out, /hunter2/);
  });

  it('truncates long strings in received values', () => {
    const out = DiagnosticError.formatValue('a'.repeat(500));
    assert.match(out, /…\(500 chars\)/);
    assert.ok(out.length < 220, `expected <220 chars, got ${out.length}`);
  });

  it('caps deeply nested objects at depth 2', () => {
    const deep = { a: { b: { c: { d: { e: 1 } } } } };
    const out = DiagnosticError.formatValue(deep);
    assert.ok(!out.includes('e: 1'), `expected e to be elided by depth, got: ${out}`);
  });

  it('caps arrays at 20 items with summary suffix', () => {
    const arr = Array.from({ length: 50 }, (_, i) => i);
    const out = DiagnosticError.formatValue(arr);
    assert.match(out, /\.\.\. \d+ more items/);
  });

  it('guards throwing getters, deep graphs, and large arrays during value formatting', () => {
    const tricky = { safe: 'ok' };
    Object.defineProperty(tricky, 'broken', {
      enumerable: true,
      get() { throw new Error('getter failed'); }
    });
    const getterOut = DiagnosticError.formatValue(tricky);
    assert.ok(getterOut.includes("safe: 'ok'"));
    assert.ok(getterOut.includes('[Unreadable]'));

    let deep = { leaf: 1 };
    for (let i = 0; i < 5000; i++) deep = { next: deep };
    const deepOut = DiagnosticError.formatValue(deep);
    assert.ok(deepOut.includes('[Object]'));

    let reads = 0;
    const large = new Array(500);
    for (let i = 0; i < 500; i++) {
      Object.defineProperty(large, i, {
        enumerable: true,
        get() { reads++; return i; }
      });
    }
    const arrayOut = DiagnosticError.formatValue(large);
    assert.match(arrayOut, /\.\.\. 480 more items/);
    assert.equal(reads, 20);
  });

  it('redacts sensitive enumerable properties on top level and nested Error instances', () => {
    const plain = new Error('simple failure');
    const plainOut = DiagnosticError.formatValue(plain);
    assert.ok(plainOut.includes('simple failure'));

    const causeErr = new Error('db auth failed');
    causeErr.api_key = 'sk_live_secret';
    const topErr = new TypeError('request failed', { cause: causeErr });
    topErr.password = 'hunter2';
    topErr.code = 'E_AUTH';
    topErr.meta = { token: 'tok_123', ok: true };
    topErr.self = topErr;

    const topOut = DiagnosticError.formatValue(topErr);
    assert.ok(topOut.includes('request failed'));
    assert.ok(topOut.includes("code: 'E_AUTH'"));
    assert.ok(topOut.includes('[REDACTED]'));
    assert.ok(topOut.includes('[Circular]'));
    assert.ok(!topOut.includes('hunter2'));
    assert.ok(!topOut.includes('tok_123'));
    assert.ok(!topOut.includes('sk_live_secret'));

    const nestedOut = DiagnosticError.formatValue({ err: topErr });
    assert.ok(nestedOut.includes('request failed'));
    assert.ok(nestedOut.includes('[REDACTED]'));
    assert.ok(!nestedOut.includes('hunter2'));
    assert.ok(!nestedOut.includes('tok_123'));
    assert.ok(!nestedOut.includes('sk_live_secret'));
  });

  it('null is labeled "received: null" not "received: undefined"', () => {
    const err = new DiagnosticError('x', { received: null });
    assertLabels(err, { received: 'null' });
  });

  it('undefined is labeled "received: undefined"', () => {
    const err = new DiagnosticError('x', { received: undefined });
    assertLabels(err, { received: 'undefined' });
  });

  it('render() returns null for non diagnostic errors', () => {
    const out = DiagnosticError.render(new Error('plain'), []);
    assert.equal(out, null);
  });

  it('render() returns null when no diagnostic metadata was passed', () => {
    const err = new DiagnosticError('just a message');
    assert.equal(DiagnosticError.render(err, []), null);
  });

  it('render() still emits received: undefined when explicitly set', () => {
    const err = new DiagnosticError('x', { received: undefined });
    const out = DiagnosticError.render(err, []);
    assert.deepEqual(out, ['    received: undefined']);
  });
});

function makeDbMock(overrides = {}) {
  const mock = createMockDb();
  mock._insertResult = { insertId: 1, affectedRows: 1, ...(overrides._insertResult || {}) };
  mock.first = async () => overrides.first ?? null;
  mock._queryResult = overrides._queryResult || [];
  const origTable = mock.table;
  mock.table = function (name) {
    const inner = origTable(name);
    inner._insertResult = mock._insertResult;
    inner._queryResult = mock._queryResult;
    inner.first = mock.first;
    inner.get = async () => mock._queryResult;
    inner.firstWhere = async () => mock._queryResult[0] || null;
    return inner;
  };
  mock.get = async () => mock._queryResult;
  return mock;
}

describe('Model', () => {
  beforeEach(() => {
    setActiveApp({
      env: 'local',
      models: {},
      logger: { error() { }, debug() { }, warn() { }, info() { }, colors: { reset: '', red: '', dim: '', content: '', content_d: '', bright: '', green: '', yellow: '', blue: '', magenta: '', cyan: '', white: '', orange: '', accent: '' }, backgrounds: { reset: '' } }
    });
  });

  it('find(null) names the offending id and includes a tip', async () => {
    const { default: Model } = await loadFresh('Model');
    class User extends Model { static table = 'users'; static db = () => makeDbMock(); }
    const err = await trigger(() => User.find(null));
    assertLabels(err, { for: 'id', expected: /non null/ });
    assert.ok(err.message.includes('User'), `expected class name in message, got: ${err.message}`);
  });

  it('find(undefined) names the id', async () => {
    const { default: Model } = await loadFresh('Model');
    class User extends Model { static table = 'users'; static db = () => makeDbMock(); }
    const err = await trigger(() => User.find(undefined));
    assertLabels(err, { for: 'id', received: 'undefined' });
  });

  it('create() surfaces a helpful error when insertId and pk are both missing', async () => {
    const { default: Model } = await loadFresh('Model');
    const mock = makeDbMock({ _insertResult: { insertId: undefined, affectedRows: 1 } });
    getActiveApp().db = mock;
    class User extends Model { static table = 'users'; static db = () => mock; }
    const err = await trigger(() => User.create({ name: 'satou' }));
    assertLabels(err, { for: 'data', tip: /AUTO_INCREMENT|migration/ });
    assert.match(err.message, /insertId/i);
  });

  it('delete() on instance missing pk names the pk column', async () => {
    const { default: Model } = await loadFresh('Model');
    class User extends Model { static table = 'users'; }
    const u = new User({ name: 'no-id' });
    const err = await trigger(() => u.delete());
    assertLabels(err, { for: 'id', received: 'undefined', expected: /id/ });
  });

  it('hash("missing") names the field and explains why', async () => {
    const { default: Model } = await loadFresh('Model');
    class User extends Model { static table = 'users'; }
    const u = new User({});
    const err = await trigger(() => u.hash('password'));
    assertLabels(err, { for: 'password', received: 'undefined', tip: /password/ });
  });

  it('eager load with undefined relation names the missing relation', async () => {
    const { default: Model } = await loadFresh('Model');
    const mock = makeDbMock({ _queryResult: [{ id: 1, name: 'satou' }] });
    getActiveApp().db = mock;
    class User extends Model {
      static table = 'users';
      static db = () => mock;
    }
    const qb = User.with('nope');
    const err = await trigger(() => qb.get());
    assertLabels(err, { for: 'with', received: 'nope', tip: /hasMany|belongsTo/ });
  });

  after(() => clearActiveApp());
});

describe('QueryBuilder', () => {
  beforeEach(() => {
    setActiveApp({
      env: 'local', models: {},
      db: makeDbMock(),
      logger: { error() { }, debug() { }, warn() { }, info() { }, colors: { reset: '', red: '', dim: '', content: '', content_d: '', bright: '', green: '', yellow: '', blue: '', magenta: '', cyan: '', white: '', orange: '', accent: '' }, backgrounds: { reset: '' } }
    });
  });

  it('whereIn non array names the column and received type', async () => {
    const { default: makeQueryBuilder } = await loadFresh('QueryBuilder');
    const qb = makeQueryBuilder(getActiveApp().db).table('users');
    const err = await trigger(() => qb.whereIn('id', 'not-array').get());
    assertLabels(err, { for: 'values', received: 'not-array', expected: 'array', tip: /whereIn/ });
    assert.match(err.message, /id/);
  });

  it('whereBetween non array', async () => {
    const { default: makeQueryBuilder } = await loadFresh('QueryBuilder');
    const qb = makeQueryBuilder(getActiveApp().db).table('users');
    const err = await trigger(() => qb.whereBetween('age', 'oops').get());
    assertLabels(err, { for: 'values', received: 'oops', expected: /\[min, max\]/, tip: /\[18, 65\]|null/ });
  });

  it('delete without where names the table and explains the guard', async () => {
    const { default: makeQueryBuilder } = await loadFresh('QueryBuilder');
    const qb = makeQueryBuilder(getActiveApp().db).table('users');
    const err = await trigger(() => qb.delete());
    assertLabels(err, { for: 'where', received: '{}', expected: /non empty|chain/, tip: /chain \.where|delete\(\{ id/ });
    assert.match(err.message, /users/);
  });

  after(() => clearActiveApp());
});

describe('Router', () => {
  beforeEach(() => {
    setActiveApp({ env: 'local', models: {}, logger: { error() { }, debug() { }, warn() { }, info() { }, colors: { reset: '', red: '', dim: '', content: '', content_d: '', bright: '', green: '', yellow: '', blue: '', magenta: '', cyan: '', white: '', orange: '', accent: '' }, backgrounds: { reset: '' } } });
  });

  it('unsupported http method names the received verb', async () => {
    const { default: Router } = await loadFresh('Router');
    const r = new Router(null, { env: 'local' });
    const err = await trigger(() => r.add('TRACE', '/x', () => { }));
    assertLabels(err, { for: 'method', received: 'TRACE', expected: /GET.*POST.*PUT.*DELETE/ });
  });

  it('route url with missing route suggests a near match', async () => {
    const { default: Router } = await loadFresh('Router');
    const r = new Router(null, { env: 'local' });
    r.get('/users', 'UsersController@index').name('users.index');
    r.get('/users/:id', 'UsersController@show').name('users.show');
    const err = await trigger(() => r.url('users.shwo'));
    assertLabels(err, { for: 'name', received: 'users.shwo', tip: /users\.show/ });
  });

  it('route url with missing params lists them', async () => {
    const { default: Router } = await loadFresh('Router');
    const r = new Router(null, { env: 'local' });
    r.get('/users/:id', 'UsersController@show').name('users.show');
    const err = await trigger(() => r.url('users.show'));
    assertLabels(err, { for: 'params', received: '{}', expected: /id/, tip: /users\.show/ });
  });

  after(() => clearActiveApp());
});

describe('Response', () => {
  let Response;
  let Request;

  before(async () => {
    DiagnosticError = await getDiagnosticClass();
    Response = (await loadFresh('Response')).default;
    Request = (await loadFresh('Request')).default;
  });

  function makeRes() {
    const fake = {
      statusCode: 200,
      setHeader() { return this; },
      writeHead() { return this; },
      end() { return this; },
      set() { return this; },
      status() { return this; },
      send() { return this; },
    };
    const req = new Request({ method: 'GET', url: '/', headers: {} }, null);
    return new Response(fake, null, req);
  }

  it('cookie() with bad name reports the received token', async () => {
    Config.register('app', { url: 'https://dstrn.xyz' });
    const r = makeRes();
    const err = await trigger(() => r.cookie('bad name', 'v'));
    assertLabels(err, { for: 'name', received: 'bad name', tip: /cookie names/ });
  });

  it('cookie() with crlf domain reports it', async () => {
    const r = makeRes();
    const err = await trigger(() => r.cookie('k', 'v', { domain: 'ex\r\n.com' }));
    assertLabels(err, { for: 'domain', received: 'ex\r\n.com', tip: /hostname/ });
  });

  it('cookie() with semicolon in path reports it', async () => {
    const r = makeRes();
    const err = await trigger(() => r.cookie('k', 'v', { path: '/; Secure' }));
    assertLabels(err, { for: 'path', received: '/; Secure', tip: /path/ });
  });

  it('redirect() block protocol relative url', async () => {
    Config.register('app', { url: 'https://dstrn.xyz' });
    const r = makeRes();
    const err = await trigger(() => r.redirect('//evil.com/x'));
    assertLabels(err, { for: 'url', received: '//evil.com/x', tip: /protocol relative/ });
  });

  it('redirect() block backslash and crlf protocol relative url', async () => {
    Config.register('app', { url: 'https://dstrn.xyz' });
    const r = makeRes();
    const errBackslash = await trigger(() => r.redirect('/\\evil.com'));
    assertLabels(errBackslash, { for: 'url', received: '/\\evil.com', tip: /protocol relative/ });
    const errCrlf = await trigger(() => r.redirect('/\\\r/evil.com'));
    assertLabels(errCrlf, { for: 'url', received: '/\\\r/evil.com', tip: /protocol relative/ });
  });

  it('redirect() block cross origin', async () => {
    Config.register('app', { url: 'https://dstrn.xyz' });
    const r = makeRes();
    const err = await trigger(() => r.redirect('https://other.io/x'));
    assertLabels(err, { for: 'url', received: 'https://other.io/x', tip: /APP_URL/ });
  });

  it('redirect() parse failure', async () => {
    Config.register('app', { url: 'https://dstrn.xyz' });
    const r = makeRes();
    const err = await trigger(() => r.redirect('https://[invalid'));
    assertLabels(err, { for: 'url', received: 'https://[invalid', tip: /new URL/ });
  });
});

describe('Hash', () => {
  before(async () => {
    DiagnosticError = await getDiagnosticClass();
  });

  it('make() rejects passwords over 72 chars', async () => {
    const { default: Hash } = await loadFresh('Hash');
    const err = await trigger(() => Hash.make('a'.repeat(100)));
    assertLabels(err, { for: 'value', expected: /72/, tip: /bcrypt truncates/ });
  });

  it('make() rejects non string', async () => {
    const { default: Hash } = await loadFresh('Hash');
    const err = await trigger(() => Hash.make(42));
    assertLabels(err, { for: 'value', received: 'number', expected: /string/ });
  });

  it('fast() throws without APP_KEY', async () => {
    Config.register('app', {});
    const mod = (await loadFresh('Hash')).default;
    resetPepperCache();
    const err = await trigger(() => mod.fast('x'));
    assertLabels(err, { for: 'app.key', expected: /non empty/, tip: /key:generate/ });
  });
});

describe('ShieldGuard', () => {
  before(async () => {
    DiagnosticError = await getDiagnosticClass();
  });

  it('schema _key() throws without APP_KEY', async () => {
    Config.register('app', {});
    const { default: ShieldGuard } = await loadFresh('ShieldGuard');
    const err = await trigger(() => ShieldGuard.generateChallenge());
    assertLabels(err, { for: 'app.key', expected: /non empty/, tip: /key:generate/ });
  });
});

describe('Schema', () => {
  before(async () => {
    DiagnosticError = await getDiagnosticClass();
  });

  async function makeSchema() {
    const mod = await loadFresh('Schema');
    const db = { query() { throw new Error('db.query should not be called'); }, cfg: {} };
    return mod.default(db);
  }

  it('foreign key without references() throws on create()', async () => {
    const schema = await makeSchema();
    const err = await trigger(() => schema.create('users', tb => {
      tb.integer('user_id');
      tb.foreign('user_id');
    }));
    assertLabels(err, { for: 'foreign', tip: /chain \.references/ });
    assert.match(err.message, /user_id/);
  });

  it('modifier before any column via primary() throws', async () => {
    const schema = await makeSchema();
    const err = await trigger(() => schema.create('users', tb => {
      tb.primary();
    }));
    assertLabels(err, { for: 'modifier', tip: /add a column first/ });
  });

  it('duplicate primary() throws', async () => {
    const schema = await makeSchema();
    const err = await trigger(() => schema.create('users', tb => {
      tb.integer('id').primary();
      tb.integer('b').primary();
    }));
    assertLabels(err, { for: 'primary', tip: /duplicate primary/ });
  });
});

describe('Locale', () => {
  before(async () => {
    DiagnosticError = await getDiagnosticClass();
  });

  it('invalid locale format', async () => {
    const LocaleMod = (await loadFresh('Locale')).default;
    const fakeReq = {
      res: { cookie() { }, app: { env: 'local' } },
      app: { env: 'local' }
    };
    const err = await trigger(() => RequestContext.run(fakeReq, () =>
      LocaleMod.LocaleManager.setLocale('en_US@special', false)
    ));
    assertLabels(err, { for: 'locale', received: 'en_US@special', expected: /\[a-zA-Z\]/ });
  });

  it('invalid locale format when requestOnly is true', async () => {
    const LocaleMod = (await loadFresh('Locale')).default;
    const fakeReq = {
      app: { env: 'local' }
    };
    const err = await trigger(() => RequestContext.run(fakeReq, () =>
      LocaleMod.LocaleManager.setLocale('../traversal', true)
    ));
    assertLabels(err, { for: 'locale', received: '../traversal', expected: /\[a-zA-Z\]/ });
  });

  it('rejects non string locale types', async () => {
    const LocaleMod = (await loadFresh('Locale')).default;
    const fakeReq = {
      app: { env: 'local' }
    };
    const err = await trigger(() => RequestContext.run(fakeReq, () =>
      LocaleMod.LocaleManager.setLocale(null, true)
    ));
    assertLabels(err, { for: 'locale', received: null, expected: /\[a-zA-Z\]/ });
  });
});

describe('SqlHelpers', () => {
  before(async () => {
    DiagnosticError = await getDiagnosticClass();
  });

  it('raw() rejects non allowlisted expression', async () => {
    const SqlHelpers = await loadFresh('SqlHelpers');
    const err = await trigger(() => SqlHelpers.raw('DROP TABLE users'));
    assertLabels(err, { for: 'expr', received: 'DROP TABLE users' });
  });

  it('sanitizeColumn rejects three part dotted ident', async () => {
    const SqlHelpers = await loadFresh('SqlHelpers');
    const err = await trigger(() => SqlHelpers.sanitizeColumn('a.b.c'));
    assertLabels(err, { for: 'col', received: 'a.b.c', tip: /deeply qualified/ });
  });
});

describe('Storage', () => {
  before(async () => {
    DiagnosticError = await getDiagnosticClass();
  });

  it('normalizeFile() rejects unknown file shapes', async () => {
    const { default: StorageDisk } = await loadFresh('StorageDisk');
    const disk = new StorageDisk(TMP);
    const err = await trigger(() => disk.normalizeFile(42));
    assertLabels(err, { for: 'file', received: 'number', tip: /normalizeFile/ });
  });

  it('path() detects null bytes', async () => {
    const { default: StorageDisk } = await loadFresh('StorageDisk');
    const disk = new StorageDisk(TMP);
    const err = await trigger(() => disk.path('a\0b'));
    assertLabels(err, { for: 'relativePath', expected: /\\0/, tip: /sanitize/ });
  });

  it('path() detects path traversal', async () => {
    const { default: StorageDisk } = await loadFresh('StorageDisk');
    const disk = new StorageDisk(path.join(TMP, 'root'));
    const err = await trigger(() => disk.path('../../etc/passwd'));
    assertLabels(err, { for: 'relativePath', tip: /escapes the disk/ });
  });
});

describe('ViewEngine', () => {
  let viewsDir;
  let ViewEngine;
  let fsAsync, os;

  before(async () => {
    DiagnosticError = await getDiagnosticClass();
    ViewEngine = (await loadFresh('ViewEngine')).default;
    fsAsync = await import('fs/promises');
    os = (await import('os')).default;
    viewsDir = await fsAsync.mkdtemp(path.join(os.tmpdir(), 'dx-views-'));
  });

  after(async () => {
    await fsAsync.rm(viewsDir, { recursive: true, force: true });
  });

  async function writeView(name, content) {
    const filePath = path.join(viewsDir, name.replace(/\./g, path.sep) + '.d');
    await fsAsync.mkdir(path.dirname(filePath), { recursive: true });
    await fsAsync.writeFile(filePath, content, 'utf8');
  }

  it('view name with dot dots is sanitized into views root (does not escape, does not throw)', async () => {
    await writeView('secret', 'safe-secret');
    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    const out = await engine.render('..secret');
    assert.ok(out.includes('safe-secret'));
  });

  it('view not found surfaces file path and tip', async () => {
    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    const err = await trigger(() => engine.render('nope.nada'));
    assertLabels(err, { for: 'viewName', received: 'nope.nada', tip: /looked for/ });
  });

  it('circular @extends is detected', async () => {
    await writeView('a', '@extends(\'b\')\n@section(\'c\')x@endsection');
    await writeView('b', '@extends(\'a\')\n@section(\'c\')y@endsection');
    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    const err = await trigger(() => engine.render('a'));
    assertLabels(err, { for: 'extends', received: /a -> b -> a/, tip: /break the cycle/ });
  });

  it('@include of @extends is not supported', async () => {
    await writeView('parent', '@extends(\'layout\')\n@section(\'m\')body@endsection');
    await writeView('usesParent', '@include(\'parent\')');
    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    const err = await trigger(() => engine.render('usesParent'));
    assertLabels(err, { for: 'inc', received: 'parent', tip: /move the @extends/ });
  });

  it('_validateLoopIter rejects __arr_ prefix', async () => {
    await writeView('loop_arr', '@foreach(__arr_foo of items)\n@endforeach');
    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    const err = await trigger(() => engine.render('loop_arr', { items: [] }));
    assertLabels(err, { for: 'iter', received: '__arr_foo' });
  });

  it('_validateLoopIter rejects reserved name escapeHtml', async () => {
    await writeView('loop_esc_html', '@foreach(escapeHtml of items)\n@endforeach');
    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    const err = await trigger(() => engine.render('loop_esc_html', { items: [] }));
    assertLabels(err, { for: 'iter', received: 'escapeHtml', tip: /different loop variable/ });
  });

  it('_validateLoopIter rejects reserved name escapeJs', async () => {
    await writeView('loop_esc_js', '@foreach(escapeJs of items)\n@endforeach');
    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    const err = await trigger(() => engine.render('loop_esc_js', { items: [] }));
    assertLabels(err, { for: 'iter', received: 'escapeJs', tip: /different loop variable/ });
  });

  it('_validateLoopIter rejects __ prefix', async () => {
    await writeView('loop_hidden', '@foreach(__hidden of items)\n@endforeach');
    const engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'local' });
    const err = await trigger(() => engine.render('loop_hidden', { items: [] }));
    assertLabels(err, { for: 'iter', received: '__hidden', tip: /reserved for compiler/ });
  });
});

describe('MiddlewareRunner', () => {
  before(async () => {
    DiagnosticError = await getDiagnosticClass();
  });

  it('class reference that does not resolve throws helpful error', async () => {
    const { default: MiddlewareRunner } = await loadFresh('MiddlewareRunner');
    const err = await trigger(() => MiddlewareRunner.resolveHandler('Nope@run', { env: 'local' }));
    assertLabels(err, { for: 'fn', received: 'Nope', tip: /looked in/ });
  });

  it('method not found on class lists available methods', async () => {
    const { fsAsync: fa, os: o } = await getFs();
    const tmpDir = await fa.mkdtemp(path.join(o.tmpdir(), 'dx-mw-'));
    const mwPath = path.join(tmpDir, 'middlewares');
    await fa.mkdir(mwPath, { recursive: true });
    await fa.writeFile(path.join(mwPath, 'Sample.js'), `export default class Sample { async login() {} async logout() {} }`);
    const old = process.cwd();
    process.chdir(tmpDir);
    try {
      const { default: MiddlewareRunner } = await loadFresh('MiddlewareRunner');
      const err = await trigger(() => MiddlewareRunner.resolveHandler('Sample@doesNotExist', { env: 'local' }));
      assertLabels(err, { for: 'fn', received: 'doesNotExist', expected: /login.*logout/ });
    } finally {
      process.chdir(old);
      await fa.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('MigrationRunner', () => {
  before(async () => {
    DiagnosticError = await getDiagnosticClass();
    setActiveApp({
      env: 'local',
      registerCleanup() { },
      models: {},
      db: null,
      logger: { error() { }, debug() { }, warn() { }, info() { }, cli() { }, colors: { reset: '', red: '', dim: '', content: '', content_d: '', bright: '', green: '', yellow: '', blue: '', magenta: '', cyan: '', white: '', orange: '', accent: '' }, backgrounds: { reset: '' } }
    });
  });

  it('migration missing up() function throws with found exports', async () => {
    const os = (await import('os')).default;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dx-mig-'));
    const migrationsDir = path.join(tmpDir, 'migrations');
    fs.mkdirSync(migrationsDir, { recursive: true });
    fs.writeFileSync(path.join(migrationsDir, '1_init.js'), `export async function down() {}`);
    try {
      const { default: MigrationRunner } = await loadFresh('MigrationRunner');
      const db = {
        cfg: { name: 'test' },
        async ensureDatabaseExists() { },
        async query() { return []; },
        async transaction(fn) { await fn({ async query() { } }); }
      };
      const err = await trigger(() => MigrationRunner.migrate(migrationsDir, db));
      assertLabels(err, { for: 'migration', received: /down.*function/ });
    } finally {
      clearActiveApp();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('Helpers facades', () => {
  before(async () => {
    DiagnosticError = await getDiagnosticClass();
  });

  it('DB facade throws outside app context', async () => {
    const { DB } = await import('../core/facades/DB.js');
    clearActiveApp();
    const err = await trigger(() => { return DB.table('x'); });
    assertLabels(err, { for: 'context' });
  });

  it('Job facade throws outside app context', async () => {
    const { Job } = await import('../core/facades/Job.js');
    clearActiveApp();
    const err = await trigger(() => { return Job.dispatch('x'); });
    assertLabels(err, { for: 'context' });
  });

  it('Route facade throws without router attached', async () => {
    const { Route } = await import('../core/facades/Route.js');
    const err = await trigger(() => { return Route.get('/x', () => { }); });
    assertLabels(err, { for: 'context' });
  });

  it('Socket facade throws without socketRouter attached', async () => {
    const { Socket } = await import('../core/facades/Socket.js');
    const err = await trigger(() => { return Socket.on('msg', () => { }); });
    assertLabels(err, { for: 'context' });
  });

  it('route() throws without router attached', async () => {
    const { route } = await import('../core/support/Helpers.js');
    const err = await trigger(() => route('home'));
    assertLabels(err, { for: 'context' });
  });

  it('_res() throws outside request context', async () => {
    const { render } = await import('../core/support/Helpers.js');
    const err = await trigger(() => render('v'));
    assertLabels(err, { for: 'context', tip: /route handler/ });
  });

  it('validate() throws for unknown rule', async () => {
    const { validate } = await import('../core/support/Validator.js');
    const err = await trigger(() => validate({}, { name: 'totally_made_up_rule' }));
    assertLabels(err, { for: 'ruleName', received: 'totally_made_up_rule', expected: /required|email|string/, tip: /add.*entry/ });
  });
});

describe('Database', () => {
  before(async () => {
    DiagnosticError = await getDiagnosticClass();
  });

  it('ensureDatabaseExists throws when database name missing', async () => {
    Config.register('database', {});
    const { default: DB } = await loadFresh('Database');
    const inst = new DB();
    const err = await trigger(() => inst.ensureDatabaseExists());
    assertLabels(err, { for: 'database.name', tip: /DB_NAME/ });
  });
});

describe('production gating', () => {
  before(async () => {
    DiagnosticError = await getDiagnosticClass();
  });

  it('formatAndLog strips diagnostic labels when app.env is production', async () => {
    const { default: ErrorHandler } = await loadFresh('ErrorHandler');
    Config.register('app', { env: 'production' });
    const captured = [];
    const fakeApp = {
      env: 'production',
      models: {},
      logger: {
        error(msg) { captured.push(msg); },
        debug() { }, warn() { }, info() { },
        colors: { reset: '', red: '', dim: '', content: '', content_d: '', bright: '', green: '', yellow: '', blue: '', magenta: '', cyan: '', white: '', orange: '', accent: '' },
        backgrounds: { reset: '' }
      }
    };
    const eh = new ErrorHandler(fakeApp);
    const err = new DiagnosticError('boom', { for: 'x', received: 'secret', expected: 'string', tip: 'do x' });
    eh.formatAndLog(err);
    assert.ok(captured.length === 1, `expected single log line, got ${captured.length}`);
    const out = captured[0];
    assert.ok(!out.includes('for:'), `expected no "for:" in prod log, got:\n${out}`);
    assert.ok(!out.includes('received:'), `expected no "received:" in prod log, got:\n${out}`);
    assert.ok(!out.includes('expected:'), `expected no "expected:" in prod log, got:\n${out}`);
    assert.ok(!out.includes('tip:'), `expected no "tip:" in prod log, got:\n${out}`);
  });

  it('formatAndLog includes diagnostic labels when app.env is local', async () => {
    const { default: ErrorHandler } = await loadFresh('ErrorHandler');
    Config.register('app', { env: 'local' });
    const captured = [];
    const fakeApp = {
      env: 'local',
      models: {},
      logger: {
        error(msg) { captured.push(msg); },
        debug() { }, warn() { }, info() { },
        colors: { reset: '', red: '', dim: '', content: '', content_d: '', bright: '', green: '', yellow: '', blue: '', magenta: '', cyan: '', white: '', orange: '', accent: '' },
        backgrounds: { reset: '' }
      }
    };
    const eh = new ErrorHandler(fakeApp);
    const err = new DiagnosticError('boom', { for: 'x', received: 'secret', expected: 'string', tip: 'do x' });
    eh.formatAndLog(err);
    assert.ok(captured.length === 1, `expected single log line, got ${captured.length}`);
    const out = captured[0];
    assert.ok(out.includes('for:'), `expected "for:" in local log, got:\n${out}`);
    assert.ok(out.includes('received:'), `expected "received:" in local log, got:\n${out}`);
    assert.ok(out.includes('expected:'), `expected "expected:" in local log, got:\n${out}`);
    assert.ok(out.includes('tip:'), `expected "tip:" in local log, got:\n${out}`);
  });
});

describe('database error mapping via fromDatabaseError', () => {
  before(async () => {
    DiagnosticError = await getDiagnosticClass();
  });

  it('ER_BAD_FIELD_ERROR unknown column creates diagnostic error with table and value', () => {
    const raw = {
      code: 'ER_BAD_FIELD_ERROR',
      errno: 1054,
      sqlMessage: "Unknown column 'id' in 'where clause'",
      sql: 'SELECT * FROM users WHERE id = ?'
    };
    const diag = DiagnosticError.fromDatabaseError(raw, { sql: raw.sql, params: [123] });
    assert.ok(diag.isDiagnostic);
    assert.equal(diag.code, 'ER_BAD_FIELD_ERROR');
    assert.equal(diag.for, 'users.id');
    assert.equal(diag.received, 123);
    assertLabels(diag, {
      for: 'users.id',
      received: '123',
      expected: 'column that exists in table "users"',
      tip: 'table "users" does not have column "id"'
    });
  });

  it('ER_NO_SUCH_TABLE table does not exist creates diagnostic error', () => {
    const raw = {
      code: 'ER_NO_SUCH_TABLE',
      errno: 1146,
      sqlMessage: "Table 'dframework.users' doesn't exist",
      sql: 'SELECT * FROM users'
    };
    const diag = DiagnosticError.fromDatabaseError(raw, { sql: raw.sql });
    assert.ok(diag.isDiagnostic);
    assert.equal(diag.for, 'users');
    assert.equal(diag.received, raw.sql);
    assertLabels(diag, {
      for: 'users',
      received: 'SELECT * FROM users',
      expected: 'table that exists in database',
      tip: 'run migrations'
    });
  });

  it('ER_DUP_ENTRY duplicate entry creates diagnostic error', () => {
    const raw = {
      code: 'ER_DUP_ENTRY',
      errno: 1062,
      sqlMessage: "Duplicate entry 'test@dstrn.xyz' for key 'users_email_unique'",
      sql: 'INSERT INTO users (email) VALUES (?)'
    };
    const diag = DiagnosticError.fromDatabaseError(raw, { sql: raw.sql });
    assert.ok(diag.isDiagnostic);
    assert.equal(diag.for, 'users.users_email_unique');
    assert.equal(diag.received, 'test@dstrn.xyz');
    assertLabels(diag, {
      for: 'users.users_email_unique',
      received: 'test@dstrn.xyz',
      expected: 'unique value for table "users" column users_email_unique',
      tip: 'duplicate value "test@dstrn.xyz" violates unique constraint'
    });
  });

  it('ER_NO_REFERENCED_ROW foreign key creates diagnostic error', () => {
    const raw = {
      code: 'ER_NO_REFERENCED_ROW_2',
      errno: 1452,
      sqlMessage: 'Cannot add or update a child row: a foreign key constraint fails (`df`.`posts`, CONSTRAINT `posts_user_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users` (`id`))'
    };
    const diag = DiagnosticError.fromDatabaseError(raw);
    assert.ok(diag.isDiagnostic);
    assert.equal(diag.for, 'foreign_key');
    assertLabels(diag, {
      for: 'foreign_key',
      expected: 'referenced parent row to exist',
      tip: 'foreign key constraint failed'
    });
  });

  it('ER_ROW_IS_REFERENCED foreign key delete violation creates diagnostic error', () => {
    const raw = {
      code: 'ER_ROW_IS_REFERENCED_2',
      errno: 1451,
      sqlMessage: 'Cannot delete or update a parent row: a foreign key constraint fails'
    };
    const diag = DiagnosticError.fromDatabaseError(raw);
    assert.ok(diag.isDiagnostic);
    assert.equal(diag.for, 'foreign_key');
    assertLabels(diag, {
      for: 'foreign_key',
      expected: 'no child records referencing this row before deleting',
      tip: 'cannot delete or update parent row'
    });
  });

  it('ER_BAD_NULL_ERROR cannot be null creates diagnostic error', () => {
    const raw = {
      code: 'ER_BAD_NULL_ERROR',
      errno: 1048,
      sqlMessage: "Column 'name' cannot be null"
    };
    const diag = DiagnosticError.fromDatabaseError(raw);
    assert.ok(diag.isDiagnostic);
    assert.equal(diag.for, 'name');
    assert.equal(diag.received, null);
    assertLabels(diag, {
      for: 'name',
      received: 'null',
      expected: 'non null value for column "name"',
      tip: 'cannot be null'
    });
  });

  it('ER_NO_DEFAULT_FOR_FIELD missing default value creates diagnostic error', () => {
    const raw = {
      code: 'ER_NO_DEFAULT_FOR_FIELD',
      errno: 1364,
      sqlMessage: "Field 'status' doesn't have a default value"
    };
    const diag = DiagnosticError.fromDatabaseError(raw);
    assert.ok(diag.isDiagnostic);
    assert.equal(diag.for, 'status');
    assertLabels(diag, {
      for: 'status',
      expected: 'value for required column "status"',
      tip: 'has no default value'
    });
  });

  it('ER_DATA_TOO_LONG data too long creates diagnostic error', () => {
    const raw = {
      code: 'ER_DATA_TOO_LONG',
      errno: 1406,
      sqlMessage: "Data too long for column 'title' at row 1"
    };
    const diag = DiagnosticError.fromDatabaseError(raw);
    assert.ok(diag.isDiagnostic);
    assert.equal(diag.for, 'title');
    assertLabels(diag, {
      for: 'title',
      tip: 'data exceeds maximum column length'
    });
  });

  it('ER_PARSE_ERROR syntax error creates diagnostic error', () => {
    const raw = {
      code: 'ER_PARSE_ERROR',
      errno: 1064,
      sqlMessage: 'You have an error in your SQL syntax near ...',
      sql: 'SELEC * FROM users'
    };
    const diag = DiagnosticError.fromDatabaseError(raw, { sql: raw.sql });
    assert.ok(diag.isDiagnostic);
    assert.equal(diag.for, 'users query');
    assertLabels(diag, {
      for: 'users query',
      expected: 'valid SQL query syntax',
      tip: 'check SQL query syntax'
    });
  });

  it('ECONNREFUSED connection failure creates diagnostic error', () => {
    const raw = {
      code: 'ECONNREFUSED',
      message: 'connect ECONNREFUSED 127.0.0.1:3306',
      address: '127.0.0.1'
    };
    const diag = DiagnosticError.fromDatabaseError(raw, { connection: '127.0.0.1:root' });
    assert.ok(diag.isDiagnostic);
    assert.equal(diag.for, 'database_connection');
    assertLabels(diag, {
      for: 'database_connection',
      expected: 'valid database credentials',
      tip: 'verify DB_HOST, DB_USER, DB_PASS, and DB_NAME in .env'
    });
  });
});

describe('core subsystem diagnostic errors', () => {
  before(async () => {
    DiagnosticError = await getDiagnosticClass();
  });

  it('Scheduler throws diagnostic error when command file is not found', async () => {
    const { default: Scheduler } = await loadFresh('Scheduler');
    const s = new Scheduler(null, { commandsPath: path.join(TMP, 'empty_commands') });
    s.command('MissingCommand').every(1000);
    const err = await trigger(() => s.run('MissingCommand'));
    assert.ok(err.isDiagnostic);
    assertLabels(err, {
      for: 'task',
      received: 'MissingCommand',
      expected: 'command file "MissingCommand.js"',
      tip: 'create console/commands/MissingCommand.js'
    });
  });

  it('Paginator throws diagnostic error when target selector is invalid', async () => {
    const { default: Paginator } = await loadFresh('Paginator');
    const p = new Paginator([1, 2, 3], 10, 1, 3);
    const err = await trigger(() => p.render({ target: 'invalid<selector>' }));
    assert.ok(err.isDiagnostic);
    assertLabels(err, {
      for: 'target',
      received: 'invalid<selector>',
      expected: 'valid css selector',
      tip: 'pass a valid element id or class selector'
    });
  });

  it('LruMap throws diagnostic error when maxSize is invalid', async () => {
    const { default: LruMap } = await loadFresh('LruMap');
    const err = await trigger(() => new LruMap(0));
    assert.ok(err.isDiagnostic);
    assertLabels(err, {
      for: 'maxSize',
      received: '0',
      expected: 'positive integer greater than 0',
      tip: 'pass a positive integer'
    });
  });


  it('Model.create propagates database diagnostic error with rich labels', async () => {
    const { default: Model } = await loadFresh('Model');
    class User extends Model {
      static tableName() { return 'users'; }
      static getPrimaryKeyName() { return 'id'; }
    }
    const mockDb = createMockDb();
    mockDb.table = () => ({
      insert: async () => {
        const raw = {
          code: 'ER_BAD_FIELD_ERROR',
          errno: 1054,
          sqlMessage: "Unknown column 'id' in 'where clause'",
          sql: 'INSERT INTO users (name) VALUES (?)'
        };
        throw DiagnosticError.fromDatabaseError(raw, { sql: raw.sql });
      }
    });
    setModelDb(User, mockDb);

    const err = await trigger(() => User.create({ name: 'Satou' }));
    assert.ok(err.isDiagnostic);
    assert.equal(err.for, 'users.id');
    assertLabels(err, {
      for: 'users.id',
      expected: 'column that exists in table "users"',
      tip: 'table "users" does not have column "id"'
    });
  });

  it('Model.find propagates database diagnostic error with primary key and value', async () => {
    const { default: Model } = await loadFresh('Model');
    class User extends Model {
      static tableName() { return 'users'; }
      static getPrimaryKeyName() { return 'id'; }
    }
    const mockDb = createMockDb();
    mockDb.table = () => ({
      get: async () => {
        const raw = {
          code: 'ER_BAD_FIELD_ERROR',
          errno: 1054,
          sqlMessage: "Unknown column 'id' in 'where clause'",
          sql: 'SELECT * FROM users WHERE id = ? LIMIT 1'
        };
        throw DiagnosticError.fromDatabaseError(raw, { sql: raw.sql, params: [123] });
      },
      first: async () => {
        const raw = {
          code: 'ER_BAD_FIELD_ERROR',
          errno: 1054,
          sqlMessage: "Unknown column 'id' in 'where clause'",
          sql: 'SELECT * FROM users WHERE id = ? LIMIT 1'
        };
        throw DiagnosticError.fromDatabaseError(raw, { sql: raw.sql, params: [123] });
      }
    });
    setModelDb(User, mockDb);

    const err = await trigger(() => User.find(123));
    assert.ok(err.isDiagnostic);
    assert.equal(err.for, 'users.id');
    assert.equal(err.received, 123);
    assert.ok(err.at);
    assert.match(err.at, /tests\/dxErrorTriggers\.test\.js/);
    assertLabels(err, {
      for: 'users.id',
      received: '123',
      expected: 'column that exists in table "users"',
      tip: 'table "users" does not have column "id"'
    });
  });

  it('DiagnosticError.findCallSite resolves storage/framework/hot paths to source controllers', async () => {
    const fakeStack = `Error: Unknown column 'id' in 'where clause'
    at Database.query (/Users/secret/project/core/Database.js:328:22)
    at QueryBuilder.first (/Users/secret/project/core/QueryBuilder.js:870:25)
    at PlaylistController.addTrack (storage/framework/hot/PlaylistController.cac70d8226150119f697aa837e569b54bac5b2ddddd970b160fb055021e92d4e.hot.js:78:5)
    at RequestPipeline.handle (/Users/secret/project/core/RequestPipeline.js:45:10)`;
    const site = DiagnosticError.findCallSite(fakeStack);
    assert.equal(site, 'controllers/PlaylistController.js:78:5 (PlaylistController.addTrack)');
  });

  it('Model.create handles tables without id column or auto-increment insertId', async () => {
    const { default: Model } = await loadFresh('Model');
    class PlaylistTrack extends Model {
      static tableName() { return 'playlist_tracks'; }
      static guarded = [];
      static getPrimaryKeyName() { return null; }
    }
    const mockDb = createMockDb();
    mockDb.table = () => ({
      insert: async (data) => {
        return { insertId: 0, affectedRows: 1 };
      }
    });
    setModelDb(PlaylistTrack, mockDb);

    const created = await PlaylistTrack.create({ playlist_id: 1, track_id: 2, position: 0 });
    assert.ok(created instanceof PlaylistTrack);
    assert.equal(created.playlist_id, 1);
    assert.equal(created.track_id, 2);
    assert.equal(created.position, 0);
  });

  it('Model.create handles models declaring primaryKey as null', async () => {
    const { default: Model } = await loadFresh('Model');
    class TrackArtist extends Model {
      static tableName() { return 'track_artists'; }
      static guarded = [];
      static primaryKey = null;
    }
    const mockDb = createMockDb();
    mockDb.table = () => ({
      insert: async (data) => {
        return { insertId: 0, affectedRows: 1 };
      }
    });
    setModelDb(TrackArtist, mockDb);

    const created = await TrackArtist.create({ track_id: 721, artist_id: 389, role: 'primary' });
    assert.ok(created instanceof TrackArtist);
    assert.equal(created.track_id, 721);
    assert.equal(created.artist_id, 389);
    assert.equal(created.role, 'primary');
  });

  it('Model.create handles models with composite primary key', async () => {
    const { default: Model } = await loadFresh('Model');
    class TrackArtist extends Model {
      static tableName() { return 'track_artists'; }
      static guarded = [];
      static primaryKey = ['track_id', 'artist_id'];
    }
    const mockDb = createMockDb();
    mockDb.table = () => ({
      insert: async (data) => {
        return { insertId: 0, affectedRows: 1 };
      },
      first: async () => null
    });
    setModelDb(TrackArtist, mockDb);

    const created = await TrackArtist.create({ track_id: 721, artist_id: 389, role: 'primary' });
    assert.ok(created instanceof TrackArtist);
    assert.equal(created.track_id, 721);
    assert.equal(created.artist_id, 389);
    assert.equal(created.role, 'primary');
  });

  it('Model.create handles tables where database introspects no primary key', async () => {
    const { default: Model } = await loadFresh('Model');
    class TrackArtist extends Model {
      static tableName() { return 'track_artists'; }
      static guarded = [];
    }
    const mockDb = createMockDb();
    mockDb.getPrimaryKeys = async () => null;
    mockDb.table = () => ({
      insert: async (data) => {
        return { insertId: 0, affectedRows: 1 };
      }
    });
    setModelDb(TrackArtist, mockDb);

    const created = await TrackArtist.create({ track_id: 721, artist_id: 389, role: 'primary' });
    assert.ok(created instanceof TrackArtist);
    assert.equal(created.track_id, 721);
    assert.equal(created.artist_id, 389);
    assert.equal(created.role, 'primary');
  });

  it('Model.create handles tables where columns do not include id', async () => {
    const { default: Model } = await loadFresh('Model');
    class TrackArtist extends Model {
      static tableName() { return 'track_artists'; }
      static guarded = [];
    }
    const mockDb = createMockDb();
    mockDb.getTableColumns = async () => new Set(['track_id', 'artist_id', 'role']);
    mockDb.table = () => ({
      insert: async (data) => {
        return { insertId: 0, affectedRows: 1 };
      }
    });
    setModelDb(TrackArtist, mockDb);

    const created = await TrackArtist.create({ track_id: 721, artist_id: 389, role: 'primary' });
    assert.ok(created instanceof TrackArtist);
    assert.equal(created.track_id, 721);
    assert.equal(created.artist_id, 389);
    assert.equal(created.role, 'primary');
  });
});