/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { ensureAppKey, forceAppKey } from '../console/KeyHelper.js';
import TemplateManager from '../console/TemplateManager.js';

const crcTable = [];
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
const crc32 = (buf) => { let crc = 0xffffffff; for (const b of buf) crc = crcTable[(crc ^ b) & 0xff] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; };

function makeZip(entries) {
  const chunks = []; const central = []; let offset = 0;
  for (const { name, data, mode = 0 } of entries) {
    const nameBuf = Buffer.from(name); const dataBuf = Buffer.from(data); const crc = crc32(dataBuf);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(dataBuf.length, 18); local.writeUInt32LE(dataBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, dataBuf);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(dataBuf.length, 20); cen.writeUInt32LE(dataBuf.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt32LE((mode << 16) >>> 0, 38); cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += 30 + nameBuf.length + dataBuf.length;
  }
  const con = Buffer.alloc(22);
  con.writeUInt32LE(0x06054b50, 0); con.writeUInt16LE(entries.length, 8); con.writeUInt16LE(entries.length, 10);
  let cenSize = 0; for (const c of central) cenSize += c.length;
  con.writeUInt32LE(cenSize, 12); con.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, con]);
}

describe('initKey and TemplateManager tests', () => {
  let tempDir;
  let previousCacheDir;

  beforeEach(() => {
    previousCacheDir = process.env.DFRAMEWORK_CACHE_DIR;
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dframework-test-'));
    process.env.DFRAMEWORK_CACHE_DIR = path.join(tempDir, '.dframework', 'template');
  });

  afterEach(() => {
    if (previousCacheDir === undefined) {
      delete process.env.DFRAMEWORK_CACHE_DIR;
    } else {
      process.env.DFRAMEWORK_CACHE_DIR = previousCacheDir;
    }
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it('creates .env with APP_KEY when .env does not exist', () => {
    const res = ensureAppKey(tempDir);
    assert.strictEqual(res.generated, true);
    assert.ok(res.key && res.key.length === 64);
    const content = fs.readFileSync(path.join(tempDir, '.env'), 'utf8');
    assert.ok(content.includes(`APP_KEY=${res.key}`));
  });

  it('copies .env.example and sets APP_KEY when .env is missing but .env.example exists', () => {
    fs.writeFileSync(path.join(tempDir, '.env.example'), 'APP_NAME=testApp\nAPP_KEY=\nDB_NAME=demo');
    const res = ensureAppKey(tempDir);
    assert.strictEqual(res.generated, true);
    const content = fs.readFileSync(path.join(tempDir, '.env'), 'utf8');
    assert.ok(content.includes('APP_NAME=testApp'));
    assert.ok(content.includes(`APP_KEY=${res.key}`));
  });

  it('updates empty APP_KEY line in existing .env', () => {
    fs.writeFileSync(path.join(tempDir, '.env'), 'APP_KEY=\nPORT=3000');
    const res = ensureAppKey(tempDir);
    assert.strictEqual(res.generated, true);
    const content = fs.readFileSync(path.join(tempDir, '.env'), 'utf8');
    assert.ok(content.includes(`APP_KEY=${res.key}`));
    assert.ok(content.includes('PORT=3000'));
  });

  it('preserves existing non empty APP_KEY in .env', () => {
    fs.writeFileSync(path.join(tempDir, '.env'), 'APP_KEY=preset_secret_12345\nPORT=3000');
    const res = ensureAppKey(tempDir);
    assert.strictEqual(res.generated, false);
    assert.strictEqual(res.key, 'preset_secret_12345');
    const content = fs.readFileSync(path.join(tempDir, '.env'), 'utf8');
    assert.ok(content.includes('APP_KEY=preset_secret_12345'));
  });

  it('forceAppKey overwrites existing key', () => {
    fs.writeFileSync(path.join(tempDir, '.env'), 'APP_KEY=old_key');
    const res = forceAppKey(tempDir);
    assert.strictEqual(res.generated, true);
    assert.notStrictEqual(res.key, 'old_key');
    const content = fs.readFileSync(path.join(tempDir, '.env'), 'utf8');
    assert.ok(content.includes(`APP_KEY=${res.key}`));
  });


  it('scopes template cache directory by release tag', () => {
    const cacheDir = TemplateManager.getCacheDir();
    const tag = TemplateManager.getReleaseTag();
    assert.ok(cacheDir.endsWith(tag));
  });

  it('scaffolds project from cache if template folder exists', async () => {
    const cacheDir = TemplateManager.getCacheDir();
    const cacheExisted = fs.existsSync(cacheDir);
    if (!cacheExisted) {
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(path.join(cacheDir, 'package.json'), '{"name":"mock-base-project"}');
      fs.writeFileSync(path.join(cacheDir, '.dframework-cache-complete'), `${TemplateManager.getReleaseTag()}\n`);
    }

    const targetDir = path.join(tempDir, 'my-new-app');
    await TemplateManager.scaffoldProject(targetDir);

    const targetPkgPath = path.join(targetDir, 'package.json');
    assert.ok(fs.existsSync(targetPkgPath));
    const targetPkg = JSON.parse(fs.readFileSync(targetPkgPath, 'utf8'));
    assert.strictEqual(targetPkg.name, 'my-new-app');
    assert.ok(targetPkg.dependencies.dframework.startsWith('npm:@dstrn/framework@^'));

    if (!cacheExisted) {
      fs.rmSync(cacheDir, { recursive: true, force: true });
    }
  });

  it('copyRecursive filters ignored entries during scaffold', () => {
    const src = path.join(tempDir, 'tpl-src');
    const dst = path.join(tempDir, 'tpl-dst');
    fs.mkdirSync(src, { recursive: true });
    fs.mkdirSync(path.join(src, '.git'), { recursive: true });
    fs.mkdirSync(path.join(src, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(src, '.DS_Store'), 'data');
    fs.writeFileSync(path.join(src, '.env'), 'SECRET=1');
    fs.writeFileSync(path.join(src, 'app.js'), 'export default {}');

    TemplateManager.copyRecursive(src, dst);

    assert.ok(fs.existsSync(path.join(dst, 'app.js')));
    assert.equal(fs.existsSync(path.join(dst, '.git')), false);
    assert.equal(fs.existsSync(path.join(dst, '.DS_Store')), false);
    assert.equal(fs.existsSync(path.join(dst, 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(dst, '.env')), false);
  });

  it('ensureFrameworkDependency updates file: dependencies to npm:@dstrn/framework', () => {
    const appDir = path.join(tempDir, 'sample-app');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({
      name: 'dframework',
      dependencies: {
        dframework: 'file:../dframework'
      }
    }));
    TemplateManager.ensureFrameworkDependency(appDir);
    const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
    assert.strictEqual(pkg.name, 'sample-app');
    assert.ok(pkg.dependencies.dframework.startsWith('npm:@dstrn/framework@^'));
  });

  it('ensureFrameworkDependency updates package name even when dframework dependency exists', () => {
    const appDir = path.join(tempDir, 'my-custom-project');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(path.join(appDir, 'package.json'), JSON.stringify({
      name: 'dframework-base',
      dependencies: {
        dframework: 'npm:@dstrn/framework@^0.21.0'
      }
    }));
    TemplateManager.ensureFrameworkDependency(appDir);
    const pkg = JSON.parse(fs.readFileSync(path.join(appDir, 'package.json'), 'utf8'));
    assert.strictEqual(pkg.name, 'my-custom-project');
  });

  it('extractZipGuarded blocks traversal and sibling prefix entries', async () => {
    const extractDir = path.join(tempDir, 'extract');
    fs.mkdirSync(extractDir, { recursive: true });
    const zip = makeZip([
      { name: 'good.txt', data: 'hello' },
      { name: 'nested/deep.txt', data: 'deep' },
      { name: '../evil.txt', data: 'pwned' },
      { name: 'subdir/../../evil2.txt', data: 'pwned2' },
      { name: '../extract_evil/pwned.txt', data: 'pwned3' }
    ]);
    const { Readable } = await import('stream');
    await TemplateManager.extractZipGuarded(Readable.from(zip), extractDir);
    assert.equal(fs.readFileSync(path.join(extractDir, 'good.txt'), 'utf8'), 'hello');
    assert.equal(fs.readFileSync(path.join(extractDir, 'nested', 'deep.txt'), 'utf8'), 'deep');
    assert.equal(fs.existsSync(path.join(tempDir, 'evil.txt')), false);
    assert.equal(fs.existsSync(path.join(tempDir, 'evil2.txt')), false);
    assert.equal(fs.existsSync(path.join(tempDir, 'extract_evil', 'pwned.txt')), false);
  });

  it('extractZipGuarded skips symlink entries and paths under them', async () => {
    const extractDir = path.join(tempDir, 'extract');
    fs.mkdirSync(extractDir, { recursive: true });
    const zip = makeZip([
      { name: 'good.txt', data: 'hello' },
      { name: 'link', data: '../outside', mode: 0o120777 },
      { name: 'link/evil.txt', data: 'pwned' }
    ]);
    const { Readable } = await import('stream');
    await TemplateManager.extractZipGuarded(Readable.from(zip), extractDir);
    assert.equal(fs.readFileSync(path.join(extractDir, 'good.txt'), 'utf8'), 'hello');
    assert.equal(fs.existsSync(path.join(extractDir, 'link')), false);
    assert.equal(fs.existsSync(path.join(tempDir, 'outside', 'evil.txt')), false);
  });

  it('extractZipGuarded rejects zip64 archives', async () => {
    const extractDir = path.join(tempDir, 'extract');
    fs.mkdirSync(extractDir, { recursive: true });
    const zip = Buffer.from(makeZip([{ name: 'good.txt', data: 'hello' }]));
    zip.writeUInt16LE(0xffff, zip.length - 22 + 10);
    const { Readable } = await import('stream');
    await assert.rejects(
      () => TemplateManager.extractZipGuarded(Readable.from(zip), extractDir),
      /zip64 archives are not supported/
    );
  });

  it('extractZipGuarded rejects archives exceeding the extracted size limit', async () => {
    const extractDir = path.join(tempDir, 'extract');
    fs.mkdirSync(extractDir, { recursive: true });
    const zip = makeZip([{ name: 'big.txt', data: 'hello world hello world' }]);
    const { Readable } = await import('stream');
    const original = TemplateManager.MAX_EXTRACTED_SIZE;
    TemplateManager.MAX_EXTRACTED_SIZE = 5;
    try {
      await assert.rejects(
        () => TemplateManager.extractZipGuarded(Readable.from(zip), extractDir),
        /extracted archive exceeds size limit/
      );
    } finally {
      TemplateManager.MAX_EXTRACTED_SIZE = original;
    }
  });

  it('downloadAndExtractRepo extracts a fetched archive and skips ignored entries', async () => {
    const zip = makeZip([
      { name: 'repo-main/file.txt', data: 'hello world hello' },
      { name: 'repo-main/.git/config', data: 'secret' }
    ]);
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': String(zip.length) }),
      body: null,
      arrayBuffer: async () => zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength)
    });
    try {
      const target = path.join(tempDir, 'downloaded');
      const logs = [];
      await TemplateManager.downloadAndExtractRepo('https://example.com/repo.zip', target, { logger: (msg) => logs.push(msg) });
      assert.deepEqual(logs, ['downloading from https://example.com/repo.zip', 'extracting contents', 'copying contents']);
      assert.equal(fs.readFileSync(path.join(target, 'file.txt'), 'utf8'), 'hello world hello');
      assert.equal(fs.existsSync(path.join(target, '.git')), false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('downloadAndExtractRepo extracts a streamed response body', async () => {
    const zip = makeZip([
      { name: 'repo-main/file.txt', data: 'streamed hello world' }
    ]);
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': String(zip.length) }),
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(zip));
          controller.close();
        }
      })
    });
    try {
      const target = path.join(tempDir, 'streamed');
      await TemplateManager.downloadAndExtractRepo('https://example.com/repo.zip', target);
      assert.equal(fs.readFileSync(path.join(target, 'file.txt'), 'utf8'), 'streamed hello world');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('downloadAndExtractRepo does not log copying when the archive is oversized', async () => {
    const zip = makeZip([
      { name: 'repo-main/file.txt', data: 'hello world hello' }
    ]);
    const origFetch = globalThis.fetch;
    const originalMax = TemplateManager.MAX_ARCHIVE_SIZE;
    TemplateManager.MAX_ARCHIVE_SIZE = 10;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': '0' }),
      body: null,
      arrayBuffer: async () => zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength)
    });
    try {
      const logs = [];
      await assert.rejects(
        () => TemplateManager.downloadAndExtractRepo('https://example.com/repo.zip', path.join(tempDir, 'oversized-body'), { logger: (msg) => logs.push(msg) }),
        /repository archive exceeds size limit/
      );
      assert.deepEqual(logs, ['downloading from https://example.com/repo.zip', 'extracting contents']);
    } finally {
      TemplateManager.MAX_ARCHIVE_SIZE = originalMax;
      globalThis.fetch = origFetch;
    }
  });

  it('tryZipDownload extracts a fetched archive into the target dir', async () => {
    const zip = makeZip([
      { name: 'repo-main/file.txt', data: 'hello world hello' }
    ]);
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      headers: new Headers({ 'content-length': String(zip.length) }),
      body: null,
      arrayBuffer: async () => zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength)
    });
    try {
      const target = path.join(tempDir, 'zip-target');
      fs.mkdirSync(target, { recursive: true });
      assert.equal(await TemplateManager.tryZipDownload('https://example.com/repo', 'v1.0.0', target), true);
      assert.equal(fs.readFileSync(path.join(target, 'file.txt'), 'utf8'), 'hello world hello');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('downloadAndExtractRepo rejects archives exceeding size limit', async () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: true,
      headers: new Headers({ 'content-length': String(150 * 1024 * 1024) }),
      body: null
    });
    try {
      const target = path.join(tempDir, 'oversized');
      await assert.rejects(
        () => TemplateManager.downloadAndExtractRepo('https://example.com/repo.zip', target),
        /repository archive exceeds size limit/
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});