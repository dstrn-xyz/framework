/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  scanJs,
  lexJs,
  extractFreeIdentifiers,
  parseModuleImports,
  parseModuleDependencies,
  extractLocalDeclarations,
  findMatchingBrace
} from '../core/support/Scanner.js';

describe('Scanner shared utilities', () => {
  let tmpDir;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-scanner-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('scanJs strips comments, strings, and regex literals while tracking template interpolations', () => {
    const src = `
      // await fake()
      const msg = "async t('x')";
      const re = /foo\\/bar/gi;
      const tpl = \`hello \${await loadUser()} world\`;
    `;
    const strippedComments = scanJs(src, false);
    assert.equal(strippedComments.includes('fake()'), false);
    assert.equal(strippedComments.includes("async t('x')"), true);

    const strippedAll = scanJs(src, true);
    assert.equal(strippedAll.includes('await loadUser()'), true);
    assert.equal(strippedAll.includes('foo'), false);
    assert.equal(strippedAll.includes("async t('x')"), false);
    assert.equal(strippedAll.includes('/x/'), true);
  });

  it('extractFreeIdentifiers handles destructuring, regex literals, template strings, and spread syntax', () => {
    assert.deepEqual(extractFreeIdentifiers('const { a, b } = item;'), ['item']);
    assert.deepEqual(extractFreeIdentifiers('const { user: { name } } = payload;'), ['payload']);
    assert.deepEqual(extractFreeIdentifiers('const r = /userName\\/test/g; return title;'), ['title']);
    assert.deepEqual(extractFreeIdentifiers('[...items]'), ['items']);
    assert.deepEqual(extractFreeIdentifiers('`hi ${greeting}`'), ['greeting']);
  });

  it('parseModuleImports resolves relative default, namespace, and named aliased imports', async () => {
    await fs.writeFile(path.join(tmpDir, 'svc.js'), 'export default function() {} export const run = () => 1;', 'utf8');
    const entry = path.join(tmpDir, 'route.js');
    const bindings = parseModuleImports(
      `import defFn, { run as runTask } from './svc.js'; import * as ns from './svc'; import ext from 'pkg';`,
      entry
    );

    assert.equal(bindings.get('defFn').external, false);
    assert.equal(bindings.get('defFn').exportName, 'default');
    assert.equal(bindings.get('runTask').exportName, 'run');
    assert.equal(bindings.get('ns').exportName, '*');
    assert.equal(bindings.get('ext').external, true);
  });

  it('extractLocalDeclarations and findMatchingBrace handle nested blocks cleanly', () => {
    const decls = extractLocalDeclarations('const { a: aliasA } = obj; let [b] = arr; function helper() {}');
    assert.deepEqual([...decls].sort(), ['aliasA', 'b', 'helper'].sort());
    assert.equal(findMatchingBrace('{ a: { b: 1 } }', 0), 14);
    assert.equal(lexJs('const x = /a\\/b/;').tokens.includes('REGEX'), true);
  });

  it('findMatchingBrace skips braces and parens inside strings, templates, and regex literals', () => {
    const fnCode = 'function demo() { const s = "}"; const t = `a ${"}"} ${ { nested: 1 } }`; const r = /\\}/; return s + t; }';
    const openBrace = fnCode.indexOf('{');
    assert.equal(findMatchingBrace(fnCode, openBrace), fnCode.length - 1);

    const callCode = '(a = "x)", b = `(${y})`) => a + b';
    assert.equal(findMatchingBrace(callCode, 0, '(', ')'), callCode.indexOf('=>') - 2);
  });

  it('parseModuleImports handles side effect imports, dynamic imports, and fake import strings', async () => {
    await fs.writeFile(path.join(tmpDir, 'setup.js'), 'export const init = true;', 'utf8');
    await fs.writeFile(path.join(tmpDir, 'worker.js'), 'export default function() {} export function task() {}', 'utf8');
    const entry = path.join(tmpDir, 'app.js');

    const withSemi = parseModuleImports(
      `import './setup.js';\nimport { task } from './worker.js';\nconst fake = "import { nope } from './setup.js'";`,
      entry
    );
    assert.equal(withSemi.has('task'), true);
    assert.equal(withSemi.get('task').exportName, 'task');
    assert.equal(withSemi.has('nope'), false);

    const noSemi = parseModuleImports(
      `import './setup.js'\nimport defWorker from './worker.js'\nconst lazy = import('./setup.js');`,
      entry
    );
    assert.equal(noSemi.has('defWorker'), true);
    assert.equal(noSemi.get('defWorker').exportName, 'default');

    const deps = parseModuleDependencies(
      `import './setup.js';\nimport { task } from './worker.js';\nimport 'node:fs';`,
      entry
    );
    assert.deepEqual(deps.sort(), [path.join(tmpDir, 'setup.js'), path.join(tmpDir, 'worker.js')].sort());
  });

  it('extractFreeIdentifiers tracks class, generator declarations, and runtime globals', () => {
    const free = extractFreeIdentifiers(
      'class Box extends BaseModel {}\nfunction* makeIds() { yield 1; }\nconst ok = typeof globalThis !== "undefined" && typeof fetch === "function"; return new Box();'
    );
    assert.deepEqual(free.sort(), ['BaseModel']);
    assert.deepEqual(extractFreeIdentifiers('return [Event, File, Headers, Request, Response];').sort(), ['Event', 'File', 'Headers', 'Request', 'Response']);
  });
});

