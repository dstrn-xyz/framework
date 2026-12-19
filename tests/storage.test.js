/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import os from 'os';
import Storage from '../core/storage/Storage.js';
import StorageDisk from '../core/storage/StorageDisk.js';

describe('Storage', () => {
  let disk, tmpDir;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-storage-'));
    disk = new StorageDisk(tmpDir);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('put and get string content', async () => {
    await disk.put('notes.txt', 'hello from dframework');
    const content = await disk.get('notes.txt', 'utf8');
    assert.equal(content, 'hello from dframework');
  });

  it('put and get buffer content', async () => {
    const buf = Buffer.from([1, 2, 3, 4]);
    await disk.put('data.bin', buf);
    const result = await disk.get('data.bin');
    assert.ok(Buffer.isBuffer(result));
    assert.deepEqual([...result], [1, 2, 3, 4]);
  });

  it('creates nested directories automatically', async () => {
    await disk.put('deep/nested/file.txt', 'content');
    const exists = await disk.exists('deep/nested/file.txt');
    assert.equal(exists, true);
  });

  it('exists returns true after put', async () => {
    await disk.put('test.txt', 'data');
    assert.equal(await disk.exists('test.txt'), true);
  });

  it('exists returns false for missing file', async () => {
    assert.equal(await disk.exists('no-such-file.txt'), false);
  });

  it('exists throttles operations with acquireSlot and releaseSlot', async () => {
    let slotAcquired = false;
    let slotReleased = false;
    const origAcquire = disk.acquireSlot.bind(disk);
    const origRelease = disk.releaseSlot.bind(disk);
    disk.acquireSlot = async () => {
      slotAcquired = true;
      return origAcquire();
    };
    disk.releaseSlot = () => {
      slotReleased = true;
      return origRelease();
    };

    const result = await disk.exists('any-file.txt');
    assert.equal(result, false);
    assert.equal(slotAcquired, true);
    assert.equal(slotReleased, true);
  });

  it('delete returns true on success', async () => {
    await disk.put('temp.txt', 'data');
    assert.equal(await disk.delete('temp.txt'), true);
    assert.equal(await disk.exists('temp.txt'), false);
  });

  it('delete returns false for missing file', async () => {
    assert.equal(await disk.delete('nonexistent.txt'), false);
  });

  it('move relocates file', async () => {
    await disk.put('old.txt', 'content');
    await disk.move('old.txt', 'new.txt');
    assert.equal(await disk.exists('old.txt'), false);
    assert.equal(await disk.exists('new.txt'), true);
    const content = await disk.get('new.txt', 'utf8');
    assert.equal(content, 'content');
  });

  it('copy duplicates file', async () => {
    await disk.put('source.txt', 'data');
    await disk.copy('source.txt', 'backup.txt');
    assert.equal(await disk.exists('source.txt'), true);
    assert.equal(await disk.exists('backup.txt'), true);
  });

  it('path returns correct absolute path', async () => {
    const p = disk.path('subdir/file.txt');
    assert.ok(path.isAbsolute(p));
    assert.ok(p.endsWith(path.join('subdir', 'file.txt')));
  });

  it('path traversal throws', () => {
    assert.throws(() => disk.path('../../../etc/passwd'), /traversal/i);
  });

  it('path is lexical and does not consult the filesystem for symlinks', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-storage-outside-'));
    try {
      await fs.symlink(outsideDir, path.join(disk.root, 'linked'), 'dir');
      assert.equal(disk.path('linked/evil.txt'), path.join(disk.root, 'linked', 'evil.txt'));
      await assert.rejects(() => disk.resolveSafePath('linked/evil.txt'), /traversal/i);
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('resolves leading slash paths within disk root', () => {
    const resolved = disk.path('/avatars/user.png');
    assert.equal(resolved, path.join(disk.root, 'avatars', 'user.png'));
  });

  it('put returns relative path', async () => {
    const result = await disk.put('result.txt', 'ok');
    assert.equal(result, 'result.txt');
  });

  it('respects maxPathDepth limit', () => {
    const deep = 'a/b/c/d/e/f/g/h/i/j/k'.split('/').join('/');
    assert.throws(() => disk.path(deep), /depth/i);
  });

  it('rejects reads escaping the disk root through a symlink', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-storage-outside-'));
    try {
      await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'outside');
      await fs.symlink(outsideDir, path.join(disk.root, 'linked'), 'dir');
      await assert.rejects(() => disk.get('linked/secret.txt', 'utf8'), /traversal/i);
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('rejects writes escaping the disk root through a symlink', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-storage-outside-'));
    try {
      await fs.symlink(outsideDir, path.join(disk.root, 'linked'), 'dir');
      await assert.rejects(() => disk.put('linked/evil.txt', 'evil'), /traversal/i);
      assert.equal(await fs.stat(path.join(outsideDir, 'evil.txt')).catch(() => null), null);
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('allows symlinks that resolve inside the disk root', async () => {
    await disk.put('real/file.txt', 'inside');
    await fs.symlink(path.join(disk.root, 'real'), path.join(disk.root, 'alias'), 'dir');
    assert.equal(await disk.get('alias/file.txt', 'utf8'), 'inside');
  });

  it('rejects writes through a dangling symlink to outside', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-storage-outside-'));
    try {
      const danglingTarget = path.join(outsideDir, 'notyet');
      await fs.symlink(danglingTarget, path.join(disk.root, 'linked'), 'dir');
      await assert.rejects(() => disk.put('linked/evil.txt', 'evil'), /traversal/i);
      assert.equal(await fs.stat(path.join(danglingTarget, 'evil.txt')).catch(() => null), null);
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('rejects writes through a dangling file symlink to outside', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-storage-outside-'));
    try {
      const danglingFile = path.join(outsideDir, 'target.txt');
      await fs.symlink(danglingFile, path.join(disk.root, 'link.txt'));
      await assert.rejects(() => disk.put('link.txt', 'evil'), /traversal/i);
      assert.equal(await fs.stat(danglingFile).catch(() => null), null);
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('rejects writes through a chained dangling symlink escaping the root', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-storage-outside-'));
    try {
      const danglingTarget = path.join(outsideDir, 'target.txt');
      await fs.symlink(danglingTarget, path.join(disk.root, 'inner'));
      await fs.symlink('inner', path.join(disk.root, 'link.txt'));
      await assert.rejects(() => disk.put('link.txt', 'evil'), /traversal/i);
      assert.equal(await fs.stat(danglingTarget).catch(() => null), null);
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('rejects dangling symlinks whose target stays inside the root', async () => {
    await fs.symlink(path.join(disk.root, 'future.txt'), path.join(disk.root, 'link.txt'));
    await assert.rejects(() => disk.put('link.txt', 'evil'), /traversal/i);
    assert.equal(await fs.stat(path.join(disk.root, 'future.txt')).catch(() => null), null);
  });

  it('rejects writes through a dangling intermediate symlink in a new nested path', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-storage-outside-'));
    try {
      await fs.symlink(path.join(outsideDir, 'inner'), path.join(disk.root, 'alias'));
      await fs.symlink('alias', path.join(disk.root, 'chain'));
      await assert.rejects(() => disk.put('chain/deep/evil.txt', 'evil'), /traversal/i);
      assert.equal(await fs.stat(path.join(outsideDir, 'inner')).catch(() => null), null);
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('rejects writes through a chained symlink escaping the root', async () => {
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-storage-outside-'));
    try {
      await fs.mkdir(path.join(disk.root, 'real'), { recursive: true });
      await fs.symlink(outsideDir, path.join(disk.root, 'real', 'inner'), 'dir');
      await fs.symlink(path.join(disk.root, 'real'), path.join(disk.root, 'alias'), 'dir');
      await assert.rejects(() => disk.put('alias/inner/evil.txt', 'evil'), /traversal/i);
      assert.equal(await fs.stat(path.join(outsideDir, 'evil.txt')).catch(() => null), null);
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });
});

describe('Storage encrypted disk', () => {
  let disk, tmpDir;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dfw-storage-enc-'));
    disk = new StorageDisk(tmpDir, 'my-encryption-key');
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('encrypts and decrypts transparently', async () => {
    await disk.put('secret.txt', 'sensitive data');
    const content = await disk.get('secret.txt', 'utf8');
    assert.equal(content, 'sensitive data');
  });

  it('stored content differs from plaintext', async () => {
    await disk.put('secret.txt', 'plaintext');
    const raw = await fs.readFile(path.join(tmpDir, 'secret.txt'));
    assert.notEqual(raw.toString('utf8'), 'plaintext');
  });

  it('encrypted file has iv and auth tag prefix', async () => {
    await disk.put('secret.txt', 'data');
    const raw = await fs.readFile(path.join(tmpDir, 'secret.txt'));
    assert.ok(raw.length > 28);
  });

  it('wrong key throws on decrypt', async () => {
    await disk.put('secret.txt', 'locked');
    const wrongDisk = new StorageDisk(tmpDir, 'wrong-key');
    await assert.rejects(() => wrongDisk.get('secret.txt', 'utf8'));
  });

  it('encrypts multiparty uploads via streaming without memory exhaustion', async () => {
    const sourceFile = path.join(tmpDir, 'source.txt');
    const content = 'hello encrypted world from streaming upload';
    await fs.writeFile(sourceFile, content);

    const fileObj = {
      path: sourceFile,
      size: Buffer.byteLength(content)
    };

    const savedPath = await disk.put('uploads/test.txt', fileObj);
    assert.equal(savedPath, 'uploads/test.txt');

    const retrieved = await disk.get('uploads/test.txt', 'utf8');
    assert.equal(retrieved, content);
  });

  it('serves queued slot waiters in FIFO order across large queues', async () => {
    disk.maxConcurrent = 1;
    await disk.acquireSlot();
    assert.equal(disk.activeOps, 1);

    const order = [];
    const pending = [];
    for (let i = 0; i < 300; i++) {
      pending.push(disk.acquireSlot().then(() => order.push(i)));
    }

    await Promise.resolve();
    assert.equal(order.length, 0);

    for (let i = 0; i < 260; i++) {
      disk.releaseSlot();
    }
    await Promise.resolve();
    assert.equal(order.length, 260);
    assert.equal(disk.activeOps, 1);

    for (let i = 0; i < 40; i++) {
      disk.releaseSlot();
    }
    await Promise.all(pending);
    assert.equal(order.length, 300);
    assert.equal(order[0], 0);
    assert.equal(order[299], 299);
    assert.equal(disk.activeOps, 1);

    disk.releaseSlot();
    assert.equal(disk.activeOps, 0);
  });

  it('rejects path traversal attempting to escape disk root', async () => {
    await assert.rejects(
      () => disk.put('../escape.txt', 'danger'),
      (err) => {
        assert.ok(err.isDiagnostic);
        assert.ok(err.message.includes('path traversal detected'));
        return true;
      }
    );
  });

  it('rejects paths containing null bytes', async () => {
    await assert.rejects(
      () => disk.put('file\0.txt', 'danger'),
      (err) => {
        assert.ok(err.isDiagnostic);
        assert.ok(err.message.includes('path contains null bytes'));
        return true;
      }
    );
  });

  it('rejects paths exceeding maximum directory depth', async () => {
    const deepPath = Array(15).fill('dir').join('/') + '/file.txt';
    await assert.rejects(
      () => disk.put(deepPath, 'deep content'),
      (err) => {
        assert.ok(err.isDiagnostic);
        assert.ok(err.message.includes('path depth exceeds limit'));
        return true;
      }
    );
  });

  it('supports copy, move, and path resolution operations', async () => {
    await disk.put('original.txt', 'hello world');

    const content = await disk.get('original.txt', 'utf8');
    assert.equal(content, 'hello world');

    await disk.copy('original.txt', 'copied.txt');
    assert.equal(await disk.exists('copied.txt'), true);

    await disk.move('copied.txt', 'moved.txt');
    assert.equal(await disk.exists('copied.txt'), false);
    assert.equal(await disk.exists('moved.txt'), true);

    const resolved = disk.path('moved.txt');
    assert.ok(resolved.endsWith('moved.txt'));
  });

  it('throws diagnostic error on path traversal in copy and move', async () => {
    await disk.put('valid.txt', 'content');

    await assert.rejects(
      () => disk.copy('valid.txt', '../escaped.txt'),
      (err) => err.isDiagnostic && err.message.includes('path traversal detected')
    );

    await assert.rejects(
      () => disk.move('valid.txt', '../escaped.txt'),
      (err) => err.isDiagnostic && err.message.includes('path traversal detected')
    );
  });

  it('put handles file object with path property', async () => {
    const tempFile = path.join(tmpDir, 'source.dat');
    await fs.writeFile(tempFile, 'file object content');
    await disk.put('uploaded.dat', { path: tempFile });
    const content = await disk.get('uploaded.dat', 'utf8');
    assert.equal(content, 'file object content');
  });

  it('put handles file list array with path property', async () => {
    const tempFile = path.join(tmpDir, 'source2.dat');
    await fs.writeFile(tempFile, 'file list content');
    await disk.put('uploaded2.dat', [{ path: tempFile }]);
    const content = await disk.get('uploaded2.dat', 'utf8');
    assert.equal(content, 'file list content');
  });

  it('replaces existing regular directory with public storage symlink', () => {
    const cwd = process.cwd();
    const sandboxDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'dfw-symlink-'));
    try {
      process.chdir(sandboxDir);
      fsSync.mkdirSync(path.resolve('./public/storage'), { recursive: true });
      fsSync.writeFileSync(path.resolve('./public/storage/test.txt'), 'stale');

      Storage.clearDisks();
      Storage.ensurePublicSymlink();

      const stats = fsSync.lstatSync(path.resolve('./public/storage'));
      assert.equal(stats.isSymbolicLink(), true);
    } finally {
      process.chdir(cwd);
      try { fsSync.rmSync(sandboxDir, { recursive: true, force: true }); } catch {}
    }
  });

  it('ensurePublicSymlink honors custom storage.disks.public.root config', async () => {
    const { default: Config } = await import('../core/support/Config.js');
    const sandboxDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'dfw-custom-symlink-'));
    try {
      Config.register('storage', {
        disks: {
          public: { root: './uploads/media' }
        }
      });

      Storage.clearDisks();
      Storage.ensurePublicSymlink(sandboxDir);

      const symlinkPath = path.join(sandboxDir, 'public', 'storage');
      const target = fsSync.readlinkSync(symlinkPath);
      const resolvedTarget = path.isAbsolute(target) ? target : path.resolve(path.dirname(symlinkPath), target);
      assert.equal(resolvedTarget, path.resolve(sandboxDir, 'uploads', 'media'));
    } finally {
      Config.register('storage', {});
      Storage.clearDisks();
      try { fsSync.rmSync(sandboxDir, { recursive: true, force: true }); } catch {}
    }
  });

  it('ensurePublicSymlink preserves files when public disk root equals or overlaps public/storage', async () => {
    const { default: Config } = await import('../core/support/Config.js');
    Storage.init({ basePath: null, logger: { warn: () => { }, error: () => { } } });

    const sameDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'dfw-same-symlink-'));
    const childDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'dfw-child-symlink-'));
    const parentDir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'dfw-parent-symlink-'));
    try {
      const sameTarget = path.join(sameDir, 'public', 'storage');
      fsSync.mkdirSync(sameTarget, { recursive: true });
      fsSync.writeFileSync(path.join(sameTarget, 'keep.txt'), 'kept');
      Config.register('storage', { disks: { public: { root: './public/storage' } } });
      Storage.clearDisks();
      Storage.ensurePublicSymlink(sameDir);
      assert.equal(fsSync.lstatSync(sameTarget).isSymbolicLink(), false);
      assert.equal(fsSync.readFileSync(path.join(sameTarget, 'keep.txt'), 'utf8'), 'kept');

      const childTarget = path.join(childDir, 'public', 'storage', 'uploads');
      fsSync.mkdirSync(childTarget, { recursive: true });
      fsSync.writeFileSync(path.join(childTarget, 'nested.txt'), 'nested');
      Config.register('storage', { disks: { public: { root: './public/storage/uploads' } } });
      Storage.clearDisks();
      Storage.ensurePublicSymlink(childDir);
      assert.equal(fsSync.lstatSync(path.join(childDir, 'public', 'storage')).isSymbolicLink(), false);
      assert.equal(fsSync.readFileSync(path.join(childTarget, 'nested.txt'), 'utf8'), 'nested');

      const parentTarget = path.join(parentDir, 'public');
      fsSync.mkdirSync(parentTarget, { recursive: true });
      Config.register('storage', { disks: { public: { root: './public' } } });
      Storage.clearDisks();
      Storage.ensurePublicSymlink(parentDir);
      assert.equal(fsSync.existsSync(path.join(parentDir, 'public', 'storage')), false);
    } finally {
      Storage.init({ basePath: null, logger: null });
      Config.register('storage', {});
      Storage.clearDisks();
      try { fsSync.rmSync(sameDir, { recursive: true, force: true }); } catch {}
      try { fsSync.rmSync(childDir, { recursive: true, force: true }); } catch {}
      try { fsSync.rmSync(parentDir, { recursive: true, force: true }); } catch {}
    }
  });

  it('proxies convenience methods directly on Storage instance to default disk', async () => {
    const { default: Config } = await import('../core/support/Config.js');
    Config.register('storage', {
      default: 'testDisk',
      disks: {
        testDisk: { root: tmpDir }
      }
    });

    await Storage.put('direct.txt', 'direct content');
    assert.equal(await Storage.exists('direct.txt'), true);
    const text = await Storage.get('direct.txt', 'utf8');
    assert.equal(text, 'direct content');
    assert.equal(typeof Storage.path('direct.txt'), 'string');
    assert.equal(await Storage.delete('direct.txt'), true);
    assert.equal(await Storage.exists('direct.txt'), false);
  });

  it('throws diagnostic error when disk configuration is missing root path', async () => {
    const { default: Config } = await import('../core/support/Config.js');
    Config.register('storage', {
      disks: {
        invalidDisk: { driver: 'local' }
      }
    });

    assert.throws(
      () => Storage.disk('invalidDisk'),
      (err) => {
        assert.equal(err.isDiagnostic, true);
        assert.ok(err.message.includes('missing a root path'));
        return true;
      }
    );
  });

  it('resolves relative disk roots against basePath configured via init', async () => {
    const { default: Config } = await import('../core/support/Config.js');
    Config.register('storage', {
      disks: {
        customRelative: { root: './storage/sub' }
      }
    });

    const mockApp = { basePath: tmpDir, logger: null };
    Storage.init(mockApp);
    const resolvedDisk = Storage.disk('customRelative');
    assert.equal(resolvedDisk.root, path.resolve(tmpDir, './storage/sub'));
  });
});