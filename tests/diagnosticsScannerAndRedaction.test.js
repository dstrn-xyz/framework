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
import RequestTracker from '../core/diagnostics/RequestTracker.js';
import ErrorHandler from '../core/diagnostics/ErrorHandler.js';
import { cleanStack } from '../core/diagnostics/StackCleaner.js';
import Request from '../core/http/Request.js';
import { parseModuleImports, parseModuleDependencies } from '../core/support/Scanner.js';
import { url } from '../core/support/Helpers.js';

describe('request tracker header redaction', () => {
  it('redacts sensitive headers through the sensitive key redactor and keeps benign headers', () => {
    const res = {
      statusCode: 201,
      headers: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; }
    };
    const req = new Request({
      method: 'POST',
      url: '/test?token=querysecret&q=1',
      path: '/test',
      headers: {
        'user-agent': 'test-agent',
        accept: 'application/json',
        authorization: 'Bearer secrettoken',
        cookie: 'session=abc123',
        'set-cookie': 'id=xyz',
        'proxy-authorization': 'Basic abc',
        'x-api-key': 'keysecret',
        'x-auth-token': 'tokensecret',
        'x-secret': 'shh',
        'x-request-id': 'req-123'
      },
      socket: { remoteAddress: '127.0.0.1' }
    }, null);
    req.body = { name: 'alice', password: 'bodysecret' };
    req.res = res;

    const snapshot = RequestTracker.capture(req, res);
    assert.equal(snapshot.headers['user-agent'], 'test-agent');
    assert.equal(snapshot.headers.accept, 'application/json');
    assert.equal(snapshot.headers['x-request-id'], 'req-123');
    assert.equal(snapshot.headers.authorization, '[REDACTED]');
    assert.equal(snapshot.headers.cookie, '[REDACTED]');
    assert.equal(snapshot.headers['set-cookie'], '[REDACTED]');
    assert.equal(snapshot.headers['proxy-authorization'], '[REDACTED]');
    assert.equal(snapshot.headers['x-api-key'], '[REDACTED]');
    assert.equal(snapshot.headers['x-auth-token'], '[REDACTED]');
    assert.equal(snapshot.headers['x-secret'], '[REDACTED]');
    assert.equal(snapshot.query.token, '[REDACTED]');
    assert.equal(snapshot.query.q, '1');
    assert.equal(snapshot.body.password, '[REDACTED]');
    assert.equal(snapshot.body.name, 'alice');
  });
});

describe('dependency scanner export from', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-scanner-')));
    fs.writeFileSync(path.join(tmpDir, 'a.js'), 'export const a = 1;', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'b.js'), 'export const b = 2;', 'utf8');
    fs.writeFileSync(path.join(tmpDir, 'c.js'), 'export const c = 3;', 'utf8');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('includes named, star, and namespace re-export dependencies', () => {
    const entry = path.join(tmpDir, 'entry.js');
    const deps = parseModuleDependencies(
      `export { a } from './a.js';\nexport * from './b.js';\nexport * as ns from './c.js';`,
      entry
    );
    assert.deepEqual(deps.sort(), [
      path.join(tmpDir, 'a.js'),
      path.join(tmpDir, 'b.js'),
      path.join(tmpDir, 'c.js')
    ].sort());
  });

  it('dedupes re-exports against imports and ignores local exports', () => {
    const entry = path.join(tmpDir, 'entry.js');
    const local = 1;
    const deps = parseModuleDependencies(
      `import { a } from './a.js';\nexport { a } from './a.js';\nexport { local };\nexport const mine = ${local};\nexport default function entry() { return local; }`,
      entry
    );
    assert.deepEqual(deps, [path.join(tmpDir, 'a.js')]);
  });

  it('does not treat export words in strings or plain declarations as re-exports', () => {
    const entry = path.join(tmpDir, 'entry.js');
    const deps = parseModuleDependencies(
      `const fake = "export { a } from './a.js'";\nconst holder = { export: 1 };\nexport const from = './a.js';`,
      entry
    );
    assert.deepEqual(deps, []);
  });

  it('does not bind re-exported names as local imports', () => {
    const entry = path.join(tmpDir, 'entry.js');
    const bindings = parseModuleImports(
      `export { a as renamed } from './a.js';\nimport { b } from './b.js';`,
      entry
    );
    assert.equal(bindings.has('renamed'), false);
    assert.equal(bindings.has('a'), false);
    assert.equal(bindings.get('b').exportName, 'b');
  });

  it('includes type re-exports and string namespace re-exports', () => {
    const entry = path.join(tmpDir, 'entry.js');
    const deps = parseModuleDependencies(
      `export type { a } from './a.js';\nexport type * from './b.js';\nexport type * as tns from './c.js';`,
      entry
    );
    assert.deepEqual(deps.sort(), [
      path.join(tmpDir, 'a.js'),
      path.join(tmpDir, 'b.js'),
      path.join(tmpDir, 'c.js')
    ].sort());

    const nsDeps = parseModuleDependencies(`export * as "thens" from './c.js';`, entry);
    assert.deepEqual(nsDeps, [path.join(tmpDir, 'c.js')]);
  });

  it('excludes external and unresolvable re-export specifiers from dependencies', () => {
    const entry = path.join(tmpDir, 'entry.js');
    const deps = parseModuleDependencies(
      `export { x } from 'some-package';\nexport * from './gone.js';`,
      entry
    );
    assert.deepEqual(deps, []);
  });

  it('handles multiline export clauses and missing targets without throwing', () => {
    const entry = path.join(tmpDir, 'entry.js');
    const deps = parseModuleDependencies(
      `export {\n  a,\n  } from './a.js';\nexport { gone } from './gone.js';`,
      entry
    );
    assert.deepEqual(deps, [path.join(tmpDir, 'a.js')]);
  });
});

describe('stack cleaner view attribution', () => {
  const stack = 'Error: boom\n    at Object.<anonymous> (view:///page.d:5:10)';

  it('uses the named view line map when present', () => {
    const app = {
      views: {
        compiledCache: new Map([
          ['page', { lineMap: { 5: { line: 42, file: 'page', expr: '{{ x }}' } } }]
        ])
      }
    };
    const frames = cleanStack(stack, null, { app });
    const frame = frames.find(f => f.category === 'view');
    assert.ok(frame);
    assert.equal(frame.lineNum, '42');
    assert.equal(frame.fnName, '{{ x }}');
    assert.ok(frame.filePath.endsWith('page.d'));
  });

  it('does not fall back to another view sharing the same line number', () => {
    const app = {
      views: {
        compiledCache: new Map([
          ['other', { lineMap: { 5: { line: 99, file: 'other', expr: 'wrong expr' } } }]
        ])
      }
    };
    const frames = cleanStack(stack, null, { app });
    const frame = frames.find(f => f.category === 'view');
    assert.ok(frame);
    assert.equal(frame.lineNum, '5');
    assert.notEqual(frame.fnName, 'wrong expr');
    assert.ok(frame.filePath.endsWith('page.d'));
    assert.equal(frame.filePath.includes('other'), false);
  });
});

describe('url helper placeholder replacement', () => {
  it('replaces every occurrence of a repeated placeholder', () => {
    assert.equal(url('users/:id/posts/:id', { id: 7 }), '/users/7/posts/7');
  });

  it('does not let a short key clobber a longer prefixed key', () => {
    assert.equal(url('users/:id/:id2', { id: 1, id2: 2 }), '/users/1/2');
    assert.equal(url('users/:id2/:id', { id2: 2, id: 1 }), '/users/2/1');
    assert.equal(url('users/:id2/:id', { id: 1, id2: 2 }), '/users/2/1');
  });

  it('respects segment boundaries', () => {
    assert.equal(url('users/:identity', { id: 1 }), '/users/:identity');
    assert.equal(url('files/:name.json', { name: 'report' }), '/files/report.json');
  });

  it('encodes values and leaves unknown placeholders untouched', () => {
    assert.equal(url('search/:q', { q: 'hello world' }), '/search/hello%20world');
    assert.equal(url('users/:id/comments/:commentId', { id: 3 }), '/users/3/comments/:commentId');
    assert.equal(url('users/:id'), '/users/:id');
    assert.equal(url('/'), '/');
  });
});

describe('error handler logger colors', () => {
  it('formats without throwing when the logger has no colors', () => {
    const calls = [];
    const app = { env: 'production', logger: { error: (msg) => calls.push(msg) } };
    const handler = new ErrorHandler(app);
    assert.doesNotThrow(() => handler.formatAndLog(new Error('boom'), '', { frames: [], diagnosticLines: [], text: null }));
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('boom'));
    assert.equal(calls[0].includes('undefined'), false);
  });

  it('formats frames without throwing when frame colors are missing', () => {
    const calls = [];
    const app = {
      env: 'production',
      logger: { colors: { red: 'R', reset: 'X' }, error: (msg) => calls.push(msg) }
    };
    const handler = new ErrorHandler(app);
    const frames = [{ category: 'controller', fnName: 'show', filePath: 'c.js', lineNum: '3' }];
    assert.doesNotThrow(() => handler.formatAndLog(new Error('boom'), '', { frames, diagnosticLines: [], text: null }));
    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('RboomX'));
    assert.equal(calls[0].includes('undefined'), false);
  });

  it('does not throw when the app has no logger at all', () => {
    const handler = new ErrorHandler({ env: 'production' });
    assert.doesNotThrow(() => handler.formatAndLog(new Error('boom'), '', { frames: [], diagnosticLines: [], text: null }));
  });
});
