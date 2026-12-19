/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import os from 'os';
import CacheBuster, { statCache as cacheStat } from '../core/views/CacheBuster.js';
import LruMap from '../core/support/LruMap.js';

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-cachebust-'));
  fs.mkdirSync(path.join(dir, 'storage', 'framework', 'hot'), { recursive: true });
  return dir;
}

function withWorkdir(fn) {
  return async () => {
    const dir = makeTempDir();
    const origCwd = process.cwd();
    process.chdir(dir);
    try {
      return await fn(dir);
    } finally {
      process.chdir(origCwd);
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { }
    }
  };
}

describe('CacheBuster.importWithMtimes', () => {
  it('returns the original module when importing a bare file with no relative imports', withWorkdir(async (dir) => {
    const file = path.join(dir, 'plain.js');
    fs.writeFileSync(file, 'export const value = 42;\n');
    const mod = await CacheBuster.importWithMtimes(file);
    assert.equal(mod.value, 42);
  }));

  it('rewrites relative imports with ?t=<mtime> cachebusts', withWorkdir(async (dir) => {
    const depPath = path.join(dir, 'dep.js');
    fs.writeFileSync(depPath, 'export const label = "v1";\n');

    const mainPath = path.join(dir, 'main.js');
    fs.writeFileSync(mainPath, 'import { label } from "./dep.js";\nexport const result = label;\n');

    cacheStat.clear();
    const mod1 = await CacheBuster.importWithMtimes(mainPath);
    assert.equal(mod1.result, 'v1');

    const hotFiles = fs.readdirSync(path.join(dir, 'storage', 'framework', 'hot'));
    assert.equal(hotFiles.length, 1, 'should create exactly one hot file');

    const heatFileContent = fs.readFileSync(
      path.join(dir, 'storage', 'framework', 'hot', hotFiles[0]),
      'utf8'
    );
    assert.match(heatFileContent, /dep\.js\?t=\d+/, 'rewritten import should include mtime cachebust');
  }));

  it('reuses the same temp file (and module instance) when nothing changed', withWorkdir(async (dir) => {
    const depPath = path.join(dir, 'dep.js');
    fs.writeFileSync(depPath, 'export const label = "v1";\n');

    const mainPath = path.join(dir, 'main.js');
    fs.writeFileSync(mainPath, 'import { label } from "./dep.js";\nexport const result = label;\n');

    cacheStat.clear();
    const mod1 = await CacheBuster.importWithMtimes(mainPath);

    const hotCount = fs.readdirSync(path.join(dir, 'storage', 'framework', 'hot')).length;
    assert.equal(hotCount, 1);

    const mod2 = await CacheBuster.importWithMtimes(mainPath);
    assert.equal(mod2, mod1, 'module instance should be identical when nothing changed');

    const hotCountAfter = fs.readdirSync(path.join(dir, 'storage', 'framework', 'hot')).length;
    assert.equal(hotCountAfter, 1, 'no new temp file should be created');
  }));

  it('produces a fresh module when a dependency mtime bumps (models hot reload)', withWorkdir(async (dir) => {
    const depPath = path.join(dir, 'dep.js');
    fs.writeFileSync(depPath, 'export const label = "v1";\n');
    const now1 = 1_000_000;
    const future = now1 + 60_000;
    const statStub = (() => {
      let mtime = now1;
      return {
        get mtimeMs() { return mtime; },
        advance() { mtime = future; },
        forceFresh() { mtime = future; }
      };
    })();

    const mainPath = path.join(dir, 'main.js');
    fs.writeFileSync(mainPath, 'import { label } from "./dep.js";\nexport const result = label;\n');

    cacheStat.clear();
    cacheStat.set(depPath, { mtime: now1, ts: Date.now() });
    const mod1 = await CacheBuster.importWithMtimes(mainPath);
    assert.equal(mod1.result, 'v1');

    fs.writeFileSync(depPath, 'export const label = "v2";\n');
    const realMtime = fs.statSync(depPath).mtimeMs;

    cacheStat.delete(depPath);

    const mod2 = await CacheBuster.importWithMtimes(mainPath);
    assert.equal(mod2.result, 'v2', 'new mtime -> new hash -> fresh dep mtime -> new module instance');
    assert.notEqual(mod2, mod1, 'module instance must change when dep changes');
  }));

  it('falls back to a bare import when the file does not exist', withWorkdir(async (dir) => {
    const missing = path.join(dir, 'nope.js');
    await assert.rejects(() => CacheBuster.importWithMtimes(missing), /Cannot find module|ERR_MODULE_NOT_FOUND/);
  }));

  it('invalidatePath removes a cached stat entry', withWorkdir(async (dir) => {
    const depPath = path.join(dir, 'dep.js');
    fs.writeFileSync(depPath, 'export const label = "v1";\n');

    cacheStat.set(depPath, { mtime: 1, ts: Date.now() });
    CacheBuster.invalidatePath(depPath);
    assert.equal(cacheStat.has(depPath), false);
  }));

  it('cleans hot map entries on stale file cleanup', withWorkdir(async (dir) => {
    const cb = CacheBuster;
    const hotDir = path.join(process.cwd(), 'storage', 'framework', 'hot');

    const staleFile = path.join(hotDir, 'testcontroller.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef.hot.js');
    fs.writeFileSync(staleFile, 'export default {}');
    cb.hotMap.set(staleFile, '/path/to/testcontroller.js');
    cb.hotMap.set(`file://${staleFile}`, 'file:///path/to/testcontroller.js');

    const dummySrc = path.join(process.cwd(), 'testcontroller.js');
    fs.writeFileSync(dummySrc, 'export default 123');

    await cb.importWithMtimes(dummySrc);

    assert.equal(cb.hotMap.has(staleFile), false);
    assert.equal(cb.hotMap.has(`file://${staleFile}`), false);
  }));

  it('deduplicates concurrent importWithMtimes calls and produces consistent module exports', withWorkdir(async (dir) => {
    const modFile = path.join(dir, 'concurrent.js');
    fs.writeFileSync(modFile, 'export const val = 42;\n');

    const [m1, m2] = await Promise.all([
      CacheBuster.importWithMtimes(modFile),
      CacheBuster.importWithMtimes(modFile)
    ]);

    assert.equal(m1.val, 42);
    assert.equal(m2.val, 42);
  }));

  it('does not delete hot files of different directories sharing the same basename', withWorkdir(async (dir) => {
    const modelsDir = path.join(dir, 'app', 'models');
    const controllersDir = path.join(dir, 'app', 'controllers');
    fs.mkdirSync(modelsDir, { recursive: true });
    fs.mkdirSync(controllersDir, { recursive: true });

    const depPath = path.join(dir, 'dep.js');
    fs.writeFileSync(depPath, 'export const label = "v1";\n');

    const modelPath = path.join(modelsDir, 'User.js');
    const controllerPath = path.join(controllersDir, 'User.js');

    fs.writeFileSync(modelPath, 'import { label } from "../../dep.js";\nexport const role = "model_" + label;\n');
    fs.writeFileSync(controllerPath, 'import { label } from "../../dep.js";\nexport const role = "controller_" + label;\n');

    cacheStat.clear();
    await CacheBuster.importWithMtimes(modelPath);
    await CacheBuster.importWithMtimes(controllerPath);

    const hotDir = path.join(dir, 'storage', 'framework', 'hot');
    const filesBefore = fs.readdirSync(hotDir);
    assert.equal(filesBefore.length, 2);

    const controllerHotBefore = filesBefore.find(f => f.startsWith('app__controllers__User'));
    assert.ok(controllerHotBefore, 'controller hot file should exist');

    fs.writeFileSync(modelPath, 'import { label } from "../../dep.js";\nexport const role = "model_updated";\n');
    cacheStat.clear();
    await CacheBuster.importWithMtimes(modelPath);

    const filesAfter = fs.readdirSync(hotDir);
    assert.ok(filesAfter.includes(controllerHotBefore), 'controller hot file must not be deleted when busting model cache');
  }));

  it('resolves hot paths for kebab case, dotted names, and root files without hotMap', withWorkdir(async (dir) => {
    fs.writeFileSync(path.join(dir, 'dep.js'), 'export const v = 1;\n');
    const hash = 'a'.repeat(64);
    const resolvedKebab = CacheBuster.resolve(`storage/framework/hot/app__controllers__user-auth.${hash}.hot.js:10:5`, dir);
    assert.equal(resolvedKebab, 'app/controllers/user-auth.js:10:5');

    const resolvedDotted = CacheBuster.resolve(`storage/framework/hot/app__controllers__user.controller.${hash}.hot.js:20:1`, dir);
    assert.equal(resolvedDotted, 'app/controllers/user.controller.js:20:1');

    const resolvedRoot = CacheBuster.resolve(`storage/framework/hot/dep.${hash}.hot.js:1:1`, dir);
    assert.equal(resolvedRoot, 'dep.js:1:1');

    assert.equal(
      CacheBuster.resolve(`storage/framework/hot/UserController.${hash}.hot.js:12:3`, dir),
      'controllers/UserController.js:12:3'
    );
    assert.equal(
      CacheBuster.resolve(`storage/framework/hot/AuthMiddleware.${hash}.hot.js:4:1`, dir),
      'middlewares/AuthMiddleware.js:4:1'
    );
    assert.equal(
      CacheBuster.resolve(`storage/framework/hot/SendMailJob.${hash}.hot.js:9:2`, dir),
      'jobs/SendMailJob.js:9:2'
    );
    assert.equal(
      CacheBuster.resolve(`storage/framework/hot/User.${hash}.hot.js:7:1`, dir),
      'models/User.js:7:1'
    );
  }));

  it('resolves hot paths when filename contains literal double underscores', withWorkdir(async (dir) => {
    fs.writeFileSync(path.join(dir, 'db__client.js'), 'export const db = 1;\n');
    const hash = 'b'.repeat(64);
    const resolved = CacheBuster.resolve(`storage/framework/hot/db__client.${hash}.hot.js:5:2`, dir);
    assert.equal(resolved, 'db__client.js:5:2');
  }));

  it('resolves hot paths when query parameters are present in stack location', withWorkdir(async (dir) => {
    fs.writeFileSync(path.join(dir, 'dep.js'), 'export const v = 1;\n');
    const hash = 'c'.repeat(64);
    const resolved = CacheBuster.resolve(`storage/framework/hot/dep.${hash}.hot.js?t=12345.1:1:1`, dir);
    assert.equal(resolved, 'dep.js:1:1');
  }));

  it('reevaluates module when reload option is true even if content is unchanged', withWorkdir(async (dir) => {
    const modPath = path.join(dir, 'counter.js');
    fs.writeFileSync(modPath, 'globalThis.__counterTestVal = (globalThis.__counterTestVal || 0) + 1;\nexport const count = globalThis.__counterTestVal;\n');
    await CacheBuster.importWithMtimes(modPath, { reload: true });
    assert.equal(globalThis.__counterTestVal, 1);
    await CacheBuster.importWithMtimes(modPath, { reload: true });
    assert.equal(globalThis.__counterTestVal, 2);
    delete globalThis.__counterTestVal;
  }));

  it('rewrites relative dynamic imports with whitespace inside parentheses', withWorkdir(async (dir) => {
    fs.writeFileSync(path.join(dir, 'dep.js'), 'export const val = "ok";\n');
    const mainPath = path.join(dir, 'main.js');
    fs.writeFileSync(mainPath, 'export async function load() { return await import(  "./dep.js"  ); }\n');
    const mod = await CacheBuster.importWithMtimes(mainPath);
    const loaded = await mod.load();
    assert.equal(loaded.val, 'ok');
  }));

  it('computeHash reload option bypasses the stat cache for changed dependencies', withWorkdir(async (dir) => {
    const depPath = path.join(dir, 'dep.js');
    fs.writeFileSync(depPath, 'export const label = "v1";\n');
    const mainPath = path.join(dir, 'main.js');
    fs.writeFileSync(mainPath, 'import { label } from "./dep.js";\nexport const result = label;\n');

    cacheStat.clear();
    const firstHash = await CacheBuster.computeHash(mainPath);
    assert.ok(firstHash);

    fs.writeFileSync(depPath, 'export const label = "v2";\n');
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(depPath, future, future);

    const cachedHash = await CacheBuster.computeHash(mainPath);
    assert.equal(cachedHash, firstHash);

    const reloadHash = await CacheBuster.computeHash(mainPath, { reload: true });
    assert.ok(reloadHash);
    assert.notEqual(reloadHash, firstHash);
  }));

  it('caches use the canonical LruMap and stay bounded', () => {
    assert.ok(CacheBuster.hotMap instanceof LruMap);
    try {
      for (let i = 0; i < 1100; i++) CacheBuster.hotMap.set(`hot-${i}`, `orig-${i}`);
      assert.ok(CacheBuster.hotMap.size <= 1000);
      assert.ok(!CacheBuster.hotMap.has('hot-0'));
      assert.ok(CacheBuster.hotMap.has('hot-1099'));
      for (let i = 0; i < 1100; i++) cacheStat.set(`stat-${i}`, { mtime: i, ts: i });
      assert.ok(cacheStat.size <= 1000);
      assert.ok(!cacheStat.has('stat-0'));
      assert.ok(cacheStat.has('stat-1099'));
    } finally {
      CacheBuster.hotMap.clear();
      cacheStat.clear();
    }
  });

  it('statCache exposes keys values and entries through the proxy', () => {
    const keys = ['map-surface-a', 'map-surface-b', 'map-surface-c'];
    try {
      keys.forEach((k, i) => cacheStat.set(k, { mtime: i, ts: i }));
      const iterated = [...cacheStat].filter(([k]) => keys.includes(k)).map(([k]) => k);
      assert.deepEqual([...cacheStat.keys()].filter(k => keys.includes(k)), iterated);
      assert.deepEqual(
        [...cacheStat.entries()].filter(([k]) => keys.includes(k)).map(([k]) => k),
        iterated
      );
      const allKeys = [...cacheStat.keys()];
      const allValues = [...cacheStat.values()];
      assert.equal(allKeys.length, allValues.length);
      const mine = allKeys.map((k, i) => [k, allValues[i]]).filter(([k]) => keys.includes(k));
      assert.deepEqual(mine.map(([k]) => k), iterated);
      assert.deepEqual(mine.map(([, v]) => v), [{ mtime: 2, ts: 2 }, { mtime: 1, ts: 1 }, { mtime: 0, ts: 0 }]);
      assert.equal(cacheStat.keys().next().done, false);
      cacheStat.delete('map-surface-b');
      assert.deepEqual([...cacheStat.keys()].filter(k => keys.includes(k)), iterated.filter(k => k !== 'map-surface-b'));
      cacheStat.set('map-surface-b', { mtime: 1, ts: 1 });
      assert.deepEqual([...cacheStat.keys()].filter(k => keys.includes(k)), ['map-surface-b', ...iterated.filter(k => k !== 'map-surface-b')]);
    } finally {
      keys.forEach(k => cacheStat.delete(k));
    }
  });
});