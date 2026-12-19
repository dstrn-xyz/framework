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
import ViewEngine from '../core/views/ViewEngine.js';
import Config from '../core/support/Config.js';
import LruMap from '../core/support/LruMap.js';
import { cleanupTranslationWatchers } from '../core/support/Helpers.js';

describe('ViewEngine compiledCache LRU eviction', () => {
  let viewsDir, engine;

  beforeEach(async () => {
    Config.register('app', { env: 'local', shield: false, maxCompiledCacheSize: 2 });
    viewsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-views-lru-'));
    engine = new ViewEngine(null, { viewsPath: viewsDir, env: 'test' });
  });

  afterEach(async () => {
    await fs.rm(viewsDir, { recursive: true, force: true });
    await cleanupTranslationWatchers();
  });

  async function writeView(name, content) {
    const filePath = path.join(viewsDir, name.replace(/\./g, path.sep) + '.d');
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, content, 'utf8');
  }

  it('constructed with an LruMap sized to the configured cap', () => {
    assert.ok(engine.compiledCache instanceof LruMap);
    assert.equal(engine.compiledCache.maxSize, 2);
  });

  it('evicts least recently used compiled view past the cap', async () => {
    await writeView('a', '<p>{{ name }}</p>');
    await writeView('b', '<p>{{ name }}</p>');
    await writeView('c', '<p>{{ name }}</p>');

    await engine.render('a', { name: 'a' });
    await engine.render('b', { name: 'b' });
    assert.equal(engine.compiledCache.size, 2);
    assert.ok(engine.compiledCache.has('a'));
    assert.ok(engine.compiledCache.has('b'));

    await engine.render('c', { name: 'c' });
    assert.equal(engine.compiledCache.size, 2, 'cap must remain 2');
    assert.ok(engine.compiledCache.has('b'), 'b must survive (it was MRU before c took the head)');
    assert.ok(engine.compiledCache.has('c'), 'c must be cached (just rendered)');
    assert.equal(engine.compiledCache.has('a'), false, 'a must be evicted as the LRU entry');

    const html = await engine.render('a', { name: 'a-reborn' });
    assert.ok(html.includes('a-reborn'));
  });

  it('rendering a cached view touches it back to MRU', async () => {
    await writeView('a', '<p>{{ name }}</p>');
    await writeView('b', '<p>{{ name }}</p>');
    await writeView('d', '<p>{{ name }}</p>');

    await engine.render('a', { name: 'a' });
    await engine.render('b', { name: 'b' });

    await engine.render('a', { name: 'a' });
    await engine.render('d', { name: 'd' });

    assert.ok(engine.compiledCache.has('a'), 'a was touched and must survive over b');
    assert.equal(engine.compiledCache.has('b'), false, 'b is now the LRU entry and must be evicted');
    assert.ok(engine.compiledCache.has('d'));
  });
});