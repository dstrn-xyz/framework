/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import TemplateManager from '../console/TemplateManager.js';

const TEMPLATE_MARKER = '.dframework-cache-complete';

describe('TemplateManager cache completeness and atomic swap', () => {
  let cacheRoot;
  let originalCacheDir;
  let originalGitClone;
  let originalZipDownload;

  beforeEach(() => {
    originalCacheDir = process.env.DFRAMEWORK_CACHE_DIR;
    cacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-template-test-'));
    process.env.DFRAMEWORK_CACHE_DIR = cacheRoot;
    originalGitClone = TemplateManager.tryGitClone;
    originalZipDownload = TemplateManager.tryZipDownload;
  });

  afterEach(() => {
    TemplateManager.tryGitClone = originalGitClone;
    TemplateManager.tryZipDownload = originalZipDownload;
    if (originalCacheDir === undefined) {
      delete process.env.DFRAMEWORK_CACHE_DIR;
    } else {
      process.env.DFRAMEWORK_CACHE_DIR = originalCacheDir;
    }
    fs.rmSync(cacheRoot, { recursive: true, force: true });
  });

  it('rejects a cache directory holding only stray files', () => {
    const cacheDir = TemplateManager.getCacheDir();
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'stray.txt'), 'junk');
    assert.equal(TemplateManager.hasCachedTemplate(), false);
  });

  it('rejects a cache directory with package.json but no completeness marker', () => {
    const cacheDir = TemplateManager.getCacheDir();
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'package.json'), '{"name":"base"}');
    assert.equal(TemplateManager.hasCachedTemplate(), false);
  });

  it('accepts a cache directory with marker and package.json', () => {
    const cacheDir = TemplateManager.getCacheDir();
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'package.json'), '{"name":"base"}');
    fs.writeFileSync(path.join(cacheDir, TEMPLATE_MARKER), 'v0.0.0\n');
    assert.equal(TemplateManager.hasCachedTemplate(), true);
  });

  it('swaps staging into place and preserves the old cache on download failure', async () => {
    const cacheDir = TemplateManager.getCacheDir();
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'package.json'), '{"name":"old"}');
    fs.writeFileSync(path.join(cacheDir, TEMPLATE_MARKER), 'old\n');
    fs.writeFileSync(path.join(cacheDir, 'old-only.txt'), 'old');

    TemplateManager.tryGitClone = async (_repoUrl, _branch, targetDir) => {
      fs.writeFileSync(path.join(targetDir, 'package.json'), '{"name":"new"}');
      fs.writeFileSync(path.join(targetDir, 'new-file.txt'), 'new');
      return true;
    };
    const fetched = await TemplateManager.fetchAndCacheTemplate({ force: true });
    assert.equal(fetched, cacheDir);
    assert.equal(fs.existsSync(path.join(cacheDir, 'new-file.txt')), true);
    assert.equal(fs.existsSync(path.join(cacheDir, 'old-only.txt')), false);
    assert.equal(TemplateManager.hasCachedTemplate(), true);

    TemplateManager.tryGitClone = async () => {
      TemplateManager.lastGitError = 'git repo not found detail';
      return false;
    };
    TemplateManager.tryZipDownload = async () => {
      TemplateManager.lastZipError = 'http 404 zip detail';
      return false;
    };
    await assert.rejects(
      () => TemplateManager.fetchAndCacheTemplate({ force: true }),
      (err) => err.message.includes('git repo not found detail') && err.message.includes('zip: http 404 zip detail')
    );
    assert.equal(fs.existsSync(path.join(cacheDir, 'new-file.txt')), true);
    assert.equal(TemplateManager.hasCachedTemplate(), true);
    const leftovers = fs.readdirSync(cacheRoot).filter((name) => name.includes('.staging-') || name.includes('.old-'));
    assert.deepEqual(leftovers, []);
  });

  it('empties partial staging contents before the zip fallback', async () => {
    let zipSawEmptyStaging = false;
    TemplateManager.tryGitClone = async (_repoUrl, _branch, targetDir) => {
      TemplateManager.lastGitError = 'git partial clone detail';
      fs.writeFileSync(path.join(targetDir, 'partial.txt'), 'partial');
      fs.mkdirSync(path.join(targetDir, '.git'), { recursive: true });
      fs.writeFileSync(path.join(targetDir, '.git', 'config'), 'partial');
      fs.mkdirSync(path.join(targetDir, 'subdir'), { recursive: true });
      fs.writeFileSync(path.join(targetDir, 'subdir', 'inner.txt'), 'partial');
      return false;
    };
    TemplateManager.tryZipDownload = async (_repoUrl, _branch, targetDir) => {
      zipSawEmptyStaging = fs.readdirSync(targetDir).length === 0;
      fs.writeFileSync(path.join(targetDir, 'package.json'), '{"name":"zipbase"}');
      fs.writeFileSync(path.join(targetDir, 'from-zip.txt'), 'zip');
      return true;
    };

    const cacheDir = await TemplateManager.fetchAndCacheTemplate({ force: true });
    assert.equal(zipSawEmptyStaging, true);
    assert.equal(fs.existsSync(path.join(cacheDir, 'from-zip.txt')), true);
    assert.equal(fs.existsSync(path.join(cacheDir, 'partial.txt')), false);
    assert.equal(TemplateManager.hasCachedTemplate(), true);
  });

  it('rename swap moves staging into place when no destination exists', () => {
    const staging = path.join(cacheRoot, 'staging-a');
    const dest = path.join(cacheRoot, 'dest-a');
    fs.mkdirSync(staging, { recursive: true });
    fs.writeFileSync(path.join(staging, 'file.txt'), 'new');
    assert.equal(TemplateManager.replaceDirectoryByRename(staging, dest), null);
    assert.equal(fs.readFileSync(path.join(dest, 'file.txt'), 'utf8'), 'new');
    assert.equal(fs.existsSync(staging), false);
  });

  it('rename swap replaces an existing destination and removes the backup', () => {
    const staging = path.join(cacheRoot, 'staging-b');
    const dest = path.join(cacheRoot, 'dest-b');
    fs.mkdirSync(staging, { recursive: true });
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(staging, 'file.txt'), 'new');
    fs.writeFileSync(path.join(dest, 'old.txt'), 'old');
    const backup = TemplateManager.replaceDirectoryByRename(staging, dest);
    assert.equal(fs.readFileSync(path.join(dest, 'file.txt'), 'utf8'), 'new');
    assert.equal(fs.existsSync(path.join(dest, 'old.txt')), false);
    assert.equal(fs.existsSync(backup), false);
    assert.deepEqual(fs.readdirSync(cacheRoot).filter((name) => name.includes('.old-')), []);
  });

  it('rename swap restores the previous destination when the staging rename fails', () => {
    const staging = path.join(cacheRoot, 'missing-staging');
    const dest = path.join(cacheRoot, 'dest-c');
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, 'file.txt'), 'old');
    assert.throws(() => TemplateManager.replaceDirectoryByRename(staging, dest), /ENOENT/);
    assert.equal(fs.readFileSync(path.join(dest, 'file.txt'), 'utf8'), 'old');
    assert.deepEqual(fs.readdirSync(cacheRoot).filter((name) => name.includes('.old-')), []);
  });

  it('rename swap reports a failed restore and keeps the backup', () => {
    const staging = path.join(cacheRoot, 'missing-staging-d');
    const dest = path.join(cacheRoot, 'dest-d');
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, 'file.txt'), 'old');
    let reportedBackup = null;
    let restoreFailedBackup = null;
    assert.throws(
      () => TemplateManager.replaceDirectoryByRename(staging, dest, {
        onBackupMoved: (backup) => {
          reportedBackup = backup;
          fs.mkdirSync(dest, { recursive: true });
          fs.writeFileSync(path.join(dest, 'blocker.txt'), 'blocker');
        },
        onRestoreFailed: (backup) => {
          restoreFailedBackup = backup;
        }
      }),
      /ENOENT/
    );
    assert.ok(reportedBackup);
    assert.equal(restoreFailedBackup, reportedBackup);
    assert.equal(fs.readFileSync(path.join(reportedBackup, 'file.txt'), 'utf8'), 'old');
  });

  it('surfaces ensureFrameworkDependency parse failures instead of swallowing them', () => {
    const targetDir = path.join(cacheRoot, 'broken-app');
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, 'package.json'), '{broken json');
    assert.throws(
      () => TemplateManager.ensureFrameworkDependency(targetDir),
      /failed to update framework dependency/
    );
  });
});

const hasGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

function crc32(buffer) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = Array.from({ length: 256 }, (_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    });
  }
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildStoredZip(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x21, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localChunks.push(local, name, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0x21, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralChunks.push(central, name);

    offset += local.length + name.length + data.length;
  }
  const centralSize = centralChunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localChunks, ...centralChunks, end]);
}

describe('TemplateManager real acquisition paths', { skip: !hasGit && 'git not available' }, () => {
  let tmpRoot;
  let server;
  let serverPort;
  let mode;

  beforeEach(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-template-real-'));
    mode = 'heads-ok';
    const zipBody = buildStoredZip([
      { name: 'base-project-main/package.json', data: '{"name":"zipbase"}' },
      { name: 'base-project-main/hello.txt', data: 'from zip' }
    ]);
    server = http.createServer((req, res) => {
      const isHeads = req.url.includes('/refs/heads/');
      if (mode === 'not-found') {
        res.writeHead(404).end('nope');
        return;
      }
      if (mode === 'oversize') {
        res.writeHead(200, { 'content-length': TemplateManager.MAX_ARCHIVE_SIZE + 1, 'content-type': 'application/zip' }).end('x');
        return;
      }
      if (mode === 'too-small') {
        res.writeHead(200, { 'content-length': 1, 'content-type': 'application/zip' }).end('x');
        return;
      }
      if (isHeads && mode === 'tags-fallback') {
        res.writeHead(404).end('no branch archive');
        return;
      }
      res.writeHead(200, { 'content-length': zipBody.length, 'content-type': 'application/zip' }).end(zipBody);
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    serverPort = server.address().port;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  function makeGitRepo() {
    const repoDir = path.join(tmpRoot, 'sample-repo');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.writeFileSync(path.join(repoDir, 'package.json'), '{"name":"sample-base"}');
    fs.writeFileSync(path.join(repoDir, 'hello.txt'), 'from git');
    const git = (args) => execFileSync('git', args, { cwd: repoDir, stdio: 'ignore' });
    git(['init', '-b', 'testbranch']);
    git(['add', '.']);
    git(['-c', 'user.email=test@example.com', '-c', 'user.name=Template Test', 'commit', '-m', 'sample']);
    return repoDir;
  }

  it('tryGitClone clones a local file:// repo on the requested branch', async () => {
    const repoDir = makeGitRepo();
    const targetDir = path.join(tmpRoot, 'cloned');
    TemplateManager.lastGitError = null;

    const ok = await TemplateManager.tryGitClone(`file://${repoDir}`, 'testbranch', targetDir);

    assert.equal(ok, true, TemplateManager.lastGitError || '');
    assert.equal(fs.readFileSync(path.join(targetDir, 'hello.txt'), 'utf8'), 'from git');
    assert.equal(JSON.parse(fs.readFileSync(path.join(targetDir, 'package.json'), 'utf8')).name, 'sample-base');
    assert.ok(fs.existsSync(path.join(targetDir, '.git')));
  });

  it('tryGitClone reports failure and records stderr for a missing repo', async () => {
    const targetDir = path.join(tmpRoot, 'missing-clone');
    TemplateManager.lastGitError = null;

    const ok = await TemplateManager.tryGitClone(`file://${path.join(tmpRoot, 'does-not-exist')}`, 'testbranch', targetDir);

    assert.equal(ok, false);
    assert.equal(typeof TemplateManager.lastGitError, 'string');
    assert.ok(TemplateManager.lastGitError.length > 0);
  });

  it('tryZipDownload extracts a github style archive from the heads url', async () => {
    const targetDir = path.join(tmpRoot, 'zip-target');
    fs.mkdirSync(targetDir, { recursive: true });
    TemplateManager.lastZipError = null;

    const ok = await TemplateManager.tryZipDownload(`http://127.0.0.1:${serverPort}`, 'main', targetDir);

    assert.equal(ok, true, TemplateManager.lastZipError || '');
    assert.equal(fs.readFileSync(path.join(targetDir, 'hello.txt'), 'utf8'), 'from zip');
    assert.equal(JSON.parse(fs.readFileSync(path.join(targetDir, 'package.json'), 'utf8')).name, 'zipbase');
  });

  it('tryZipDownload falls back to the tags url when the heads url 404s', async () => {
    mode = 'tags-fallback';
    const targetDir = path.join(tmpRoot, 'zip-tags-target');
    fs.mkdirSync(targetDir, { recursive: true });

    const ok = await TemplateManager.tryZipDownload(`http://127.0.0.1:${serverPort}`, 'main', targetDir);

    assert.equal(ok, true, TemplateManager.lastZipError || '');
    assert.equal(fs.readFileSync(path.join(targetDir, 'hello.txt'), 'utf8'), 'from zip');
  });

  it('tryZipDownload fails with the http status when both urls 404', async () => {
    mode = 'not-found';
    const targetDir = path.join(tmpRoot, 'zip-404-target');
    fs.mkdirSync(targetDir, { recursive: true });
    TemplateManager.lastZipError = null;

    const ok = await TemplateManager.tryZipDownload(`http://127.0.0.1:${serverPort}`, 'main', targetDir);

    assert.equal(ok, false);
    assert.ok(String(TemplateManager.lastZipError).includes('http 404'), TemplateManager.lastZipError);
    assert.deepEqual(fs.readdirSync(targetDir), []);
  });

  it('tryZipDownload rejects archives over the declared size limit', async () => {
    mode = 'oversize';
    const targetDir = path.join(tmpRoot, 'zip-oversize-target');
    fs.mkdirSync(targetDir, { recursive: true });
    TemplateManager.lastZipError = null;

    const ok = await TemplateManager.tryZipDownload(`http://127.0.0.1:${serverPort}`, 'main', targetDir);

    assert.equal(ok, false);
    assert.ok(String(TemplateManager.lastZipError).includes('archive exceeds size limit'), TemplateManager.lastZipError);
  });

  it('tryZipDownload rejects implausibly small archives', async () => {
    mode = 'too-small';
    const targetDir = path.join(tmpRoot, 'zip-small-target');
    fs.mkdirSync(targetDir, { recursive: true });
    TemplateManager.lastZipError = null;

    const ok = await TemplateManager.tryZipDownload(`http://127.0.0.1:${serverPort}`, 'main', targetDir);

    assert.equal(ok, false);
    assert.ok(String(TemplateManager.lastZipError).includes('archive too small'), TemplateManager.lastZipError);
  });
});
