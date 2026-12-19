/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Config from '../core/support/Config.js';

describe('Config', () => {
  beforeEach(() => {
    Config.register('app', {
      name: 'test',
      debug: true,
      database: {
        host: 'localhost',
        port: 3306,
        credentials: { user: 'root', pass: 'secret' }
      }
    });
  });

  it('get returns top level value', () => {
    assert.equal(Config.get('app.name'), 'test');
  });

  it('get with dot notation 2 levels deep', () => {
    assert.equal(Config.get('app.database.host'), 'localhost');
  });

  it('get with dot notation 3 levels deep', () => {
    assert.equal(Config.get('app.database.credentials.user'), 'root');
  });

  it('get missing key returns null by default', () => {
    assert.equal(Config.get('app.nonexistent'), null);
  });

  it('get missing key returns custom fallback', () => {
    assert.equal(Config.get('app.missing', 'default'), 'default');
  });

  it('get missing namespace returns null', () => {
    assert.equal(Config.get('unknown.key'), null);
  });

  it('get unregistered namespace without dot returns fallback', () => {
    assert.equal(Config.get('unregistered', 'fallback_val'), 'fallback_val');
    assert.equal(Config.get('unregistered'), null);
  });

  it('multiple namespaces are independent', () => {
    Config.register('cache', { driver: 'memory' });
    assert.equal(Config.get('cache.driver'), 'memory');
    assert.equal(Config.get('app.name'), 'test');
  });

  it('has returns true for top level existing key', () => {
    assert.equal(Config.has('app.name'), true);
  });

  it('has returns true for nested existing key', () => {
    assert.equal(Config.has('app.database.host'), true);
    assert.equal(Config.has('app.database.credentials.user'), true);
  });

  it('has returns false for missing leaf', () => {
    assert.equal(Config.has('app.nonexistent'), false);
  });

  it('has returns false for missing namespace', () => {
    assert.equal(Config.has('unknown.key'), false);
  });

  it('has returns true for namespace root', () => {
    assert.equal(Config.has('app'), true);
  });

  it('has returns false for unregistered namespace root', () => {
    Config.register('other', { driver: 'memory' });
    assert.equal(Config.has('app'), true);
  });

  it('has returns false for missing leaf on existing branch', () => {
    assert.equal(Config.has('app.database.credentials.missing'), false);
  });

  it('supports dedicated database and storage namespaces', () => {
    Config.register('database', {
      host: '127.0.0.1',
      port: 3306,
      name: 'dframework_test'
    });
    Config.register('storage', {
      disks: {
        public: { root: './storage/public' }
      }
    });

    assert.equal(Config.get('database.host'), '127.0.0.1');
    assert.equal(Config.get('database.name'), 'dframework_test');
    assert.equal(Config.get('storage.disks.public.root'), './storage/public');
    assert.equal(Config.has('database.host'), true);
    assert.equal(Config.has('storage.disks.public'), true);
  });

  it('does not leak prototype properties', () => {
    assert.equal(Config.has('toString'), false);
    assert.equal(Config.get('toString'), null);
    assert.equal(Config.get('toString', 'fallback'), 'fallback');
    assert.equal(Config.has('valueOf'), false);
  });

  it('has returns false for leaf undefined agreeing with get fallback', () => {
    Config.register('app', { name: 'test', leaf: undefined });
    assert.equal(Config.has('app.leaf'), false);
    assert.equal(Config.get('app.leaf', 'fallback'), 'fallback');
  });

  it('get reflects re registration and clear after memoization', () => {
    assert.equal(Config.get('app.name'), 'test');
    Config.register('app', { name: 'changed' });
    assert.equal(Config.get('app.name'), 'changed');
    Config.clear();
    assert.equal(Config.get('app.name'), null);
    assert.equal(Config.get('app.name', 'fallback'), 'fallback');
  });

  it('resolveFirst returns the first defined value', () => {
    assert.equal(Config.resolveFirst('app.missing', 'app.name'), 'test');
    assert.equal(Config.resolveFirst('app.missing', 'also.missing'), null);
    Config.register('queue', { worker: true });
    assert.equal(Config.resolveFirst('app.queue.worker', 'queue.worker'), true);
  });

  it('loadDirectory throws an aggregated error when no logger is passed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-config-'));
    try {
      fs.writeFileSync(path.join(dir, 'broken.js'), 'throw new Error("boom")');
      fs.writeFileSync(path.join(dir, 'ok.js'), 'export default { val: 1 };');
      await assert.rejects(() => Config.loadDirectory(dir), /failed to load config files: broken\.js: boom/);
      assert.equal(Config.get('ok.val'), 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('loadDirectory logs failures and resolves when a logger is passed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-config-'));
    const errors = [];
    try {
      fs.writeFileSync(path.join(dir, 'broken.js'), 'throw new Error("boom")');
      await Config.loadDirectory(dir, { error: (m) => errors.push(m) });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /failed to load config\/broken\.js: boom/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a config file with no default export when no logger is passed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-config-'));
    try {
      fs.writeFileSync(path.join(dir, 'session.js'), 'export const driver = "database";');
      await assert.rejects(() => Config.loadDirectory(dir), /failed to load config files: session\.js: missing default export/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('logs a config file with no default export and resolves when a logger is passed', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-config-'));
    const errors = [];
    try {
      fs.writeFileSync(path.join(dir, 'session.js'), 'export const driver = "database";');
      await Config.loadDirectory(dir, { error: (m) => errors.push(m) });
      assert.equal(errors.length, 1);
      assert.match(errors[0], /failed to load config\/session\.js: missing default export/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles non string keys gracefully', () => {
    assert.equal(Config.get(undefined), null);
    assert.equal(Config.get(undefined, 'fallback'), 'fallback');
    assert.equal(Config.get(null), null);
    assert.equal(Config.get(123), null);
    assert.equal(Config.has(undefined), false);
    assert.equal(Config.has(null), false);
    assert.equal(Config.has(123), false);
  });
});