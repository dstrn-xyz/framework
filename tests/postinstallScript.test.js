/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, execSync } from 'node:child_process';
import https from 'node:https';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import Database from '../core/database/Database.js';
import DatabaseAssertions from '../core/testing/DatabaseAssertions.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const hasSqlite = (() => {
  try {
    const s = require('node:sqlite');
    return Boolean(s && s.DatabaseSync);
  } catch {
    return false;
  }
})();

function makePostinstallCopy({ fetchExitCode = 0, templateThrows = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-postinstall-'));
  fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'dfws'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'console'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '../scripts/postinstall.mjs'), path.join(tmp, 'scripts', 'postinstall.mjs'));
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type: 'module' }));
  fs.writeFileSync(path.join(tmp, 'dfws', 'fetch.mjs'), [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    'const dir = path.dirname(fileURLToPath(import.meta.url));',
    "fs.writeFileSync(path.join(dir, 'fetch-ran.marker'), 'ran');",
    `process.exit(${fetchExitCode});`
  ].join('\n'));
  fs.writeFileSync(path.join(tmp, 'console', 'TemplateManager.js'), [
    "import fs from 'node:fs';",
    "import path from 'node:path';",
    "import { fileURLToPath } from 'node:url';",
    'export default class TemplateManager {',
    '  static async fetchAndCacheTemplate() {',
    templateThrows
      ? "    throw new Error('template boom');"
      : [
          '    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), \'..\');',
          "    fs.writeFileSync(path.join(root, 'template-ran.marker'), 'ran');"
        ].join('\n')
    ,
    '  }',
    '}'
  ].join('\n'));
  return tmp;
}

describe('postinstall script against a tmp copy', () => {
  it('runs the native fetch step and caches the template on the happy path', () => {
    const tmp = makePostinstallCopy();
    try {
      const res = spawnSync(process.execPath, [path.join(tmp, 'scripts', 'postinstall.mjs')], { encoding: 'utf8', timeout: 30000, cwd: tmp });
      const output = `${res.stdout || ''}${res.stderr || ''}`;
      assert.equal(res.status, 0, output);
      assert.ok(output.includes('[template] base project template cached successfully'), output);
      assert.equal(fs.existsSync(path.join(tmp, 'dfws', 'fetch-ran.marker')), true);
      assert.equal(fs.existsSync(path.join(tmp, 'template-ran.marker')), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('logs the native fallback and still caches the template when fetch fails', () => {
    const tmp = makePostinstallCopy({ fetchExitCode: 3 });
    try {
      const res = spawnSync(process.execPath, [path.join(tmp, 'scripts', 'postinstall.mjs')], { encoding: 'utf8', timeout: 30000, cwd: tmp });
      const output = `${res.stdout || ''}${res.stderr || ''}`;
      assert.equal(res.status, 0, output);
      assert.ok(output.includes('[native] native binary fetch skipped or failed, falling back to http transport'), output);
      assert.equal(fs.existsSync(path.join(tmp, 'template-ran.marker')), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('logs the template failure and still exits zero when template caching throws', () => {
    const tmp = makePostinstallCopy({ templateThrows: true });
    try {
      const res = spawnSync(process.execPath, [path.join(tmp, 'scripts', 'postinstall.mjs')], { encoding: 'utf8', timeout: 30000, cwd: tmp });
      const output = `${res.stdout || ''}${res.stderr || ''}`;
      assert.equal(res.status, 0, output);
      assert.ok(output.includes('[template] template fetch skipped or failed: template boom'), output);
      assert.equal(fs.existsSync(path.join(tmp, 'dfws', 'fetch-ran.marker')), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

const hasOpenSsl = (() => {
  try {
    execSync('openssl version', { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('real dfws fetch.mjs against a local https server', { skip: !hasOpenSsl && 'openssl not available' }, () => {
  const assetName = `dfws_${process.platform}_${process.arch}_${process.versions.modules}.node`;
  const binaryCandidates = [
    path.resolve(__dirname, '..', '..', '..', '..', 'dframework-binaries', 'dist', assetName),
    path.resolve(__dirname, '..', '..', '..', '..', 'dframework', 'dfws', assetName)
  ];
  const binaryPath = binaryCandidates.find((candidate) => fs.existsSync(candidate));

  async function runFetchWithLocalServer(mode) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-fetch-real-'));
    const certDir = path.join(tmp, 'certs');
    fs.mkdirSync(certDir, { recursive: true });
    execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout "${path.join(certDir, 'key.pem')}" -out "${path.join(certDir, 'cert.pem')}" -days 1 -subj "/CN=127.0.0.1"`, { stdio: 'ignore' });

    let server;
    const sockets = new Set();
    const binaryBytes = binaryPath ? fs.readFileSync(binaryPath) : null;
    const binaryHash = binaryBytes ? crypto.createHash('sha256').update(binaryBytes).digest('hex') : null;
    const heldSockets = [];
    server = https.createServer({
      key: fs.readFileSync(path.join(certDir, 'key.pem')),
      cert: fs.readFileSync(path.join(certDir, 'cert.pem'))
    }, (req, res) => {
      if (req.url === '/SHA256SUMS.txt') {
        const hash = mode === 'hash-mismatch' ? '0'.repeat(64) : binaryHash;
        if (!hash) {
          res.writeHead(404).end('no manifest');
          return;
        }
        res.writeHead(200, { 'content-type': 'text/plain' }).end(`${hash}  ${assetName}\n`);
        return;
      }
      if (mode === 'redirect' && req.url === `/${assetName}`) {
        res.writeHead(302, { location: `/final/${assetName}` }).end();
        return;
      }
      if (mode === 'redirect-loop' && req.url === `/${assetName}`) {
        res.writeHead(302, { location: `/${assetName}` }).end();
        return;
      }
      if (mode === 'oversize') {
        res.writeHead(200, { 'content-length': 100 * 1024 * 1024 + 1 }).end('x');
        return;
      }
      if (mode === 'not-found') {
        res.writeHead(404).end('nope');
        return;
      }
      if (mode === 'timeout') {
        res.writeHead(200, { 'content-length': 1000000 });
        res.write('partial');
        heldSockets.push(res.socket);
        return;
      }
      if (binaryBytes && (req.url === `/${assetName}` || (mode === 'redirect' && req.url === `/final/${assetName}`) || req.url.endsWith(`/${assetName}`))) {
        res.writeHead(200, { 'content-length': binaryBytes.length, 'content-type': 'application/octet-stream' }).end(binaryBytes);
        return;
      }
      res.writeHead(404).end('unexpected path ' + req.url);
    });
    server.on('secureConnection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;

    const dfwsDir = path.join(tmp, 'dfws');
    fs.mkdirSync(dfwsDir, { recursive: true });
    const source = fs.readFileSync(path.join(__dirname, '..', 'dfws', 'fetch.mjs'), 'utf8');
    const binaryUrl = '`https://github.com/${repository}/releases/download/${releaseTag}/${assetName}`';
    const manifestUrl = '`https://github.com/${repository}/releases/download/${releaseTag}/SHA256SUMS.txt`';
    const rewritten = source
      .replace(binaryUrl, `\`https://127.0.0.1:${port}/\${assetName}\``)
      .replace(manifestUrl, `\`https://127.0.0.1:${port}/SHA256SUMS.txt\``);
    assert.notEqual(rewritten, source, 'fetch.mjs download urls must be rewritable to the local server');
    assert.ok(rewritten.includes(`https://127.0.0.1:${port}/SHA256SUMS.txt`), 'manifest url must point at the local server');
    assert.ok(rewritten.includes(`https://127.0.0.1:${port}/\${assetName}`), 'binary url must point at the local server');
    const fetchCopy = path.join(dfwsDir, 'fetch.mjs');
    fs.writeFileSync(fetchCopy, rewritten);
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ version: '0.21.0' }));

    const res = await new Promise((resolve) => {
      const child = spawn(process.execPath, [fetchCopy], {
        cwd: tmp,
        env: { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: '0' }
      });
      let stdout = '';
      let stderr = '';
      const killTimer = setTimeout(() => child.kill('SIGKILL'), 90000);
      child.stdout.on('data', (chunk) => { stdout += chunk; });
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('error', (err) => {
        clearTimeout(killTimer);
        resolve({ status: -1, stdout, stderr: stderr + String(err) });
      });
      child.on('close', (status) => {
        clearTimeout(killTimer);
        resolve({ status, stdout, stderr });
      });
    });
    const output = `${res.stdout || ''}${res.stderr || ''}`;
    const targetFile = path.join(dfwsDir, assetName);

    for (const socket of heldSockets) socket.destroy();
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
    return { tmp, res, output, targetFile, binaryBytes };
  }

  it('installs the downloaded addon after manifest hash verification', async (t) => {
    if (!binaryPath) return t.skip(`no prebuilt ${assetName} binary available`);
    const { tmp, res, output, targetFile, binaryBytes } = await runFetchWithLocalServer('success');
    try {
      assert.equal(res.status, 0, output);
      assert.ok(output.includes('[native] installed'), output);
      assert.equal(fs.statSync(targetFile).size, binaryBytes.length);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('follows redirects when downloading the addon', async (t) => {
    if (!binaryPath) return t.skip(`no prebuilt ${assetName} binary available`);
    const { tmp, res, output, targetFile, binaryBytes } = await runFetchWithLocalServer('redirect');
    try {
      assert.equal(res.status, 0, output);
      assert.ok(output.includes('[native] installed'), output);
      assert.equal(fs.statSync(targetFile).size, binaryBytes.length);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('discards the download and reports the mismatch when the manifest hash differs', async (t) => {
    if (!binaryPath) return t.skip(`no prebuilt ${assetName} binary available`);
    const { tmp, res, output, targetFile } = await runFetchWithLocalServer('hash-mismatch');
    try {
      assert.equal(res.status, 0, output);
      assert.ok(output.includes('[native] fetch failed') && output.includes('sha256 mismatch'), output);
      assert.equal(fs.existsSync(targetFile), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fails on oversize declared content and leaves no target file', async () => {
    const { tmp, res, output, targetFile } = await runFetchWithLocalServer('oversize');
    try {
      assert.equal(res.status, 0, output);
      assert.ok(output.includes('[native] fetch failed') && output.includes('download exceeds maximum size'), output);
      assert.equal(fs.existsSync(targetFile), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fails on a 404 asset and leaves no target file', async () => {
    const { tmp, res, output, targetFile } = await runFetchWithLocalServer('not-found');
    try {
      assert.equal(res.status, 0, output);
      assert.ok(output.includes('[native] fetch failed') && output.includes('http status 404'), output);
      assert.equal(fs.existsSync(targetFile), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fails after too many redirects', async () => {
    const { tmp, res, output, targetFile } = await runFetchWithLocalServer('redirect-loop');
    try {
      assert.equal(res.status, 0, output);
      assert.ok(output.includes('[native] fetch failed') && output.includes('too many redirects'), output);
      assert.equal(fs.existsSync(targetFile), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fails when the download stalls past the inactivity deadline', async () => {
    const started = Date.now();
    const { tmp, res, output, targetFile } = await runFetchWithLocalServer('timeout');
    try {
      assert.equal(res.status, 0, output);
      assert.ok(output.includes('[native] fetch failed') && output.includes('download socket inactive'), output);
      assert.equal(fs.existsSync(targetFile), false);
      assert.ok(Date.now() - started >= 14000, 'inactivity timeout must actually elapse');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('real dfws fetch.mjs platform gate', () => {
  it('rejects win32 arm64 fast with a clear message', () => {
    const fetchPath = path.join(__dirname, '..', 'dfws', 'fetch.mjs');
    const source = fs.readFileSync(fetchPath, 'utf8');
    assert.ok(source.includes("(platform !== 'win32' || arch === 'x64')"), 'fetch gate must require win32 x64');

    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-native-'));
    try {
      const dfwsDir = path.join(root, 'dfws');
      fs.mkdirSync(dfwsDir, { recursive: true });
      fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '1.2.3' }));
      const prelude = "Object.defineProperty(process, 'platform', { value: 'win32' });\n"
        + "Object.defineProperty(process, 'arch', { value: 'arm64' });\n";
      const copy = path.join(dfwsDir, 'fetch.mjs');
      fs.writeFileSync(copy, prelude + source);

      const r = spawnSync(process.execPath, [copy], { encoding: 'utf8', timeout: 15000 });
      assert.strictEqual(r.status, 0, r.stderr);
      assert.ok(r.stdout.includes('win32-arm64'), r.stdout);
      assert.ok(r.stdout.includes('not supported'), r.stdout);
      assert.ok(r.stdout.includes('win32 x64 only'), r.stdout);
      assert.ok(!r.stdout.includes('fetching'), 'unsupported platform must fail before any download');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('database assertions count paths', { skip: !hasSqlite ? 'sqlite requires node:sqlite' : false }, () => {
  it('assertDatabaseCount, has and missing work against real sqlite', async () => {
    const db = new Database({ driver: 'sqlite', name: ':memory:' });
    try {
      await db.query('CREATE TABLE widgets (id INTEGER PRIMARY KEY, name TEXT)');
      await db.query('INSERT INTO widgets (name) VALUES (?)', ['a']);
      await db.query('INSERT INTO widgets (name) VALUES (?)', ['b']);

      const assertions = new DatabaseAssertions(db);
      await assertions.assertDatabaseCount('widgets', 2);
      await assertions.assertDatabaseHas('widgets', { name: 'a' });
      await assertions.assertDatabaseMissing('widgets', { name: 'missing' });
      await assert.rejects(
        () => assertions.assertDatabaseCount('widgets', 3),
        /expected table "widgets" to have 3 records, but found 2/
      );
    } finally {
      await db.close();
    }
  });

  it('assertDatabaseCount reads the count row through the query path stub', async () => {
    const seenSql = [];
    const stubDb = {
      query: async (sql) => {
        seenSql.push(sql);
        return [{ count: 7 }];
      }
    };
    const assertions = new DatabaseAssertions({ db: stubDb });
    await assertions.assertDatabaseCount('things', 7);
    assert.ok(seenSql[0].includes('COUNT(*)'), seenSql[0]);
    await assert.rejects(
      () => assertions.assertDatabaseCount('things', 1),
      /expected table "things" to have 1 records, but found 7/
    );

    const upperStub = { query: async () => [{ 'COUNT(*)': 4 }] };
    await new DatabaseAssertions({ db: upperStub }).assertDatabaseCount('things', 4);
  });

  it('assertDatabaseCount throws when the count row has no count column', async () => {
    const malformed = { query: async () => [{}] };
    await assert.rejects(
      () => new DatabaseAssertions({ db: malformed }).assertDatabaseCount('things', 0),
      /row without a count column/
    );
    const empty = { query: async () => [] };
    await assert.rejects(
      () => new DatabaseAssertions({ db: empty }).assertDatabaseCount('things', 0),
      /returned no count row/
    );
    const nonArray = { query: async () => ({ count: 5 }) };
    await assert.rejects(
      () => new DatabaseAssertions({ db: nonArray }).assertDatabaseCount('things', 0),
      /returned no count row/
    );
    const arrayCount = { query: async () => [{ count: [5] }] };
    await assert.rejects(
      () => new DatabaseAssertions({ db: arrayCount }).assertDatabaseCount('things', 5),
      /row without a count column/
    );
  });
});
