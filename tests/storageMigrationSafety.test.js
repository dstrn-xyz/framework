/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import fsSync from 'fs';
import path from 'path';
import os from 'os';
import StorageDisk from '../core/storage/StorageDisk.js';
import Storage from '../core/storage/Storage.js';
import Config from '../core/support/Config.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-storage-'));

after(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});

describe('storage disk encryption key', () => {
  it('throws when the encryption key is present but empty', () => {
    assert.throws(
      () => new StorageDisk(tmpDir, ''),
      (err) => {
        assert.equal(err.isDiagnostic, true);
        assert.match(err.message, /present but empty/);
        return true;
      }
    );
  });

  it('keeps encryption off when the key is absent', () => {
    const disk = new StorageDisk(tmpDir);
    assert.equal(disk.encryptionKey, null);
    const explicitNull = new StorageDisk(tmpDir, null);
    assert.equal(explicitNull.encryptionKey, null);
  });

  it('derives a key when a real key is supplied', () => {
    const disk = new StorageDisk(tmpDir, 'real-key');
    assert.ok(Buffer.isBuffer(disk.encryptionKey));
    assert.equal(disk.encryptionKey.length, 32);
  });
});

describe('public symlink migration failures', () => {
  it('leaves the source directory intact and skips the symlink when an entry cannot migrate', () => {
    const sandbox = fsSync.mkdtempSync(path.join(os.tmpdir(), 'dfw-symlink-'));
    try {
      fsSync.mkdirSync(path.join(sandbox, 'public', 'storage'), { recursive: true });
      fsSync.writeFileSync(path.join(sandbox, 'public', 'storage', 'blocked.txt'), 'source-data');
      fsSync.writeFileSync(path.join(sandbox, 'public', 'storage', 'other.txt'), 'other-data');
      fsSync.mkdirSync(path.join(sandbox, 'storage', 'public', 'blocked.txt'), { recursive: true });

      Config.register('storage', { disks: { public: { root: './storage/public' } } });
      Storage.init({ basePath: sandbox, logger: { warn: () => {}, error: () => {} } });
      Storage.clearDisks();
      Storage.ensurePublicSymlink(sandbox);

      const sourceStats = fsSync.lstatSync(path.join(sandbox, 'public', 'storage'));
      assert.equal(sourceStats.isSymbolicLink(), false);
      assert.equal(sourceStats.isDirectory(), true);
      assert.equal(fsSync.readFileSync(path.join(sandbox, 'public', 'storage', 'blocked.txt'), 'utf8'), 'source-data');
      assert.equal(fsSync.readFileSync(path.join(sandbox, 'storage', 'public', 'other.txt'), 'utf8'), 'other-data');
      assert.equal(fsSync.lstatSync(path.join(sandbox, 'storage', 'public', 'blocked.txt')).isDirectory(), true);
    } finally {
      Storage.init({ basePath: null, logger: null });
      Config.register('storage', {});
      Storage.clearDisks();
      try { fsSync.rmSync(sandbox, { recursive: true, force: true }); } catch {}
    }
  });

  it('leaves the source intact and warns when a rename fails', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'requires a non root posix user' }, () => {
    const sandbox = fsSync.mkdtempSync(path.join(os.tmpdir(), 'dfw-symlink-rename-'));
    const destDir = path.join(sandbox, 'storage', 'public');
    const warns = [];
    try {
      fsSync.mkdirSync(path.join(sandbox, 'public', 'storage'), { recursive: true });
      fsSync.writeFileSync(path.join(sandbox, 'public', 'storage', 'a.txt'), 'a-data');
      fsSync.mkdirSync(destDir, { recursive: true });
      fsSync.chmodSync(destDir, 0o500);

      Config.register('storage', { disks: { public: { root: './storage/public' } } });
      Storage.init({ basePath: sandbox, logger: { warn: (m) => warns.push(m), error: () => {} } });
      Storage.clearDisks();
      Storage.ensurePublicSymlink(sandbox);

      assert.equal(fsSync.lstatSync(path.join(sandbox, 'public', 'storage')).isSymbolicLink(), false);
      assert.equal(fsSync.readFileSync(path.join(sandbox, 'public', 'storage', 'a.txt'), 'utf8'), 'a-data');
      assert.equal(fsSync.existsSync(path.join(destDir, 'a.txt')), false);
      assert.equal(warns.length, 1);
      assert.match(warns[0], /incomplete; source directory left intact/);
    } finally {
      try { fsSync.chmodSync(destDir, 0o700); } catch {}
      Storage.init({ basePath: null, logger: null });
      Config.register('storage', {});
      Storage.clearDisks();
      try { fsSync.rmSync(sandbox, { recursive: true, force: true }); } catch {}
    }
  });

  it('creates the symlink and removes the source when every entry migrates', () => {
    const sandbox = fsSync.mkdtempSync(path.join(os.tmpdir(), 'dfw-symlink-ok-'));
    try {
      fsSync.mkdirSync(path.join(sandbox, 'public', 'storage'), { recursive: true });
      fsSync.writeFileSync(path.join(sandbox, 'public', 'storage', 'hello.txt'), 'hello');

      Config.register('storage', { disks: { public: { root: './storage/public' } } });
      Storage.init({ basePath: sandbox, logger: { warn: () => {}, error: () => {} } });
      Storage.clearDisks();
      Storage.ensurePublicSymlink(sandbox);

      const stats = fsSync.lstatSync(path.join(sandbox, 'public', 'storage'));
      assert.equal(stats.isSymbolicLink(), true);
      assert.equal(fsSync.readFileSync(path.join(sandbox, 'storage', 'public', 'hello.txt'), 'utf8'), 'hello');
    } finally {
      Storage.init({ basePath: null, logger: null });
      Config.register('storage', {});
      Storage.clearDisks();
      try { fsSync.rmSync(sandbox, { recursive: true, force: true }); } catch {}
    }
  });
});
