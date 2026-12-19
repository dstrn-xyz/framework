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
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ServeCommand from '../console/commands/ServeCommand.js';
import { serveOps } from './_internals.js';
import App from '../core/App.js';
import Config from '../core/support/Config.js';
import Server from '../core/Server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const urlFor = (rel) => pathToFileURL(path.join(root, rel)).href;

function makeServeProject(t, { routeBody = 'one' } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-serve-spawn-'));
  t.after(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  });
  fs.mkdirSync(path.join(tmp, 'config'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'config', 'app.js'), [
    'export default {',
    "  env: 'local',",
    "  key: 'test-serve-key-32-chars-minimum!',",
    "  host: '127.0.0.1',",
    '  port: 8250,',
    "  url: 'http://127.0.0.1',",
    "  transport: 'http'",
    '};',
    ''
  ].join('\n'));
  fs.mkdirSync(path.join(tmp, 'routes'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'views'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'views', 'home.d'), '<p>home</p>');
  fs.writeFileSync(path.join(tmp, 'routes', 'web.js'), `Route.get('/hello', (req, res) => res.send('${routeBody}'));\n`);
  fs.writeFileSync(path.join(tmp, '.env'), 'APP_KEY=test-serve-key-32-chars-minimum!\n');
  return tmp;
}

function serveEnv() {
  const env = { ...process.env };
  delete env.DSTRN_WORKER;
  delete env.DSTRN_SUPERVISED;
  return env;
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function fetchText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
  return { status: res.status, text: await res.text() };
}

async function waitForHttp(url, predicate, label, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const result = await fetchText(url);
      if (predicate(result)) return result;
      lastError = new Error(`status ${result.status} body ${JSON.stringify(result.text.slice(0, 80))}`);
    } catch (err) {
      lastError = err;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  assert.fail(`timed out waiting for ${label}: ${lastError?.message || lastError}`);
}

describe('serve command and port lifecycle', () => {
  it('instantiates serve command and exposes signature', () => {
    const cmd = new ServeCommand();
    assert.ok(cmd.signature.startsWith('serve'));
    assert.ok(cmd.signature.includes('--host='));
    assert.ok(cmd.signature.includes('--port='));
    assert.equal(typeof serveOps(cmd).checkPortConflict, 'function');
  });

  it('closes server socket before running subsequent cleanup hooks', async () => {
    Config.register('app', { key: 'test-serve-key-32-chars-minimum!' });
    const origListen = Server.prototype.listen;
    const origClose = Server.prototype.close;
    const order = [];
    Server.prototype.listen = async function () {
      return { close() {} };
    };
    Server.prototype.close = async function () {
      order.push('server');
      return origClose.call(this);
    };
    const app = new App({ enableWatcher: false, enableQueue: false });
    try {
      await app.listen(0, '127.0.0.1');

      app.registerCleanup(async () => {
        order.push('cleanup');
      });

      await app.close();

      assert.deepEqual(order, ['server', 'cleanup']);
    } finally {
      Server.prototype.listen = origListen;
      Server.prototype.close = origClose;
      await app.close().catch(() => {});
    }
  });

  it('checkPortConflict detects the occupying listener pid', async () => {
    const blocker = net.createServer();
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    try {
      const port = blocker.address().port;
      const cmd = new ServeCommand();
      const conflict = serveOps(cmd).checkPortConflict(port);
      assert.ok(conflict, 'expected a conflict pid for the occupied port');
      assert.equal(Number(conflict), process.pid);
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  it('spawned serve reports the port conflict and exits 1', async (t) => {
    const tmp = makeServeProject(t);
    const blocker = net.createServer();
    await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const port = blocker.address().port;
    try {
      const cliPath = path.resolve('bin/cli.js');
      const res = spawnSync(process.execPath, [cliPath, 'serve', `--port=${port}`], {
        cwd: tmp,
        encoding: 'utf8',
        timeout: 90000,
        env: serveEnv()
      });
      const output = `${res.stdout || ''}${res.stderr || ''}`;
      assert.equal(res.status, 1, output);
      assert.ok(output.includes(`port ${port} is already in use by process`), output);
    } finally {
      await new Promise((resolve) => blocker.close(resolve));
    }
  });

  it('spawned serve reloads edited routes and respawns through the watchdog on config edits', async (t) => {
    const tmp = makeServeProject(t);
    const port = await freePort();
    const baseUrl = `http://127.0.0.1:${port}`;
    const cliPath = path.resolve('bin/cli.js');
    const child = spawn(process.execPath, [cliPath, 'serve', `--port=${port}`], {
      cwd: tmp,
      env: serveEnv(),
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));

    try {
      const first = await waitForHttp(`${baseUrl}/hello`, (r) => r.status === 200 && r.text === 'one', 'initial serve response');
      assert.equal(first.text, 'one');

      fs.writeFileSync(path.join(tmp, 'routes', 'web.js'), `Route.get('/hello', (req, res) => res.send('two'));\n`);
      const reloaded = await waitForHttp(`${baseUrl}/hello`, (r) => r.status === 200 && r.text === 'two', 'route edit reload');
      assert.equal(reloaded.text, 'two');
      assert.equal(child.exitCode, null, 'watchdog must still be running after a route reload');

      const configPath = path.join(tmp, 'config', 'app.js');
      fs.appendFileSync(configPath, '// config edit\n');
      const respawnDeadline = Date.now() + 90000;
      while (Date.now() < respawnDeadline) {
        const banners = (output.match(/LOCAL/g) || []).length;
        if (output.includes('config changed, restarting server') && banners >= 2) break;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      assert.ok(output.includes('config changed, restarting server'), output.slice(-3000));
      assert.ok((output.match(/LOCAL/g) || []).length >= 2, 'watchdog child must boot again after exit 51');
      const respawned = await waitForHttp(
        `${baseUrl}/hello`,
        (r) => r.status === 200 && r.text === 'two',
        'watchdog respawn after config edit',
        90000
      );
      assert.equal(respawned.text, 'two');
      assert.equal(child.exitCode, null, 'watchdog must survive the supervised child restart');
    } finally {
      child.kill('SIGTERM');
      const graceful = await Promise.race([
        exited.then(() => true),
        new Promise((resolve) => setTimeout(() => resolve(false), 8000))
      ]);
      if (!graceful) {
        child.kill('SIGKILL');
        await exited.catch(() => {});
      }
    }
  });
});

function observeSpawnEnv(mode) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-serve-env-'));
  try {
    const fakeNode = path.join(dir, 'fake-node');
    fs.writeFileSync(fakeNode, [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "fs.writeFileSync(process.env.FAKE_NODE_OUT, JSON.stringify({ supervised: process.env.DSTRN_SUPERVISED || null, worker: process.env.DSTRN_WORKER || null }));",
      ''
    ].join('\n'));
    fs.chmodSync(fakeNode, 0o755);
    const outPath = path.join(dir, 'env.json');
    let source;
    if (mode === 'serve') {
      source = [
        `import ServeCommand from ${JSON.stringify(urlFor('console/commands/ServeCommand.js'))};`,
        `import Config from ${JSON.stringify(urlFor('core/support/Config.js'))};`,
        "Config.register('app', { env: 'local', key: 'test-app-key-minimum-32-chars!!' });",
        'process.execPath = process.env.FAKE_NODE_PATH;',
        'await new ServeCommand().handle([]);',
        ''
      ].join('\n');
    } else {
      source = [
        `import SimulateCommand from ${JSON.stringify(urlFor('console/commands/Native/SimulateCommand.js'))};`,
        'process.execPath = process.env.FAKE_NODE_PATH;',
        'let failure = null;',
        "try { await new SimulateCommand().ensureDevServer('http://127.0.0.1:0', { PATH: process.env.PATH || '', FAKE_NODE_OUT: process.env.FAKE_NODE_OUT, DSTRN_PROJECT_PATH: process.env.PROBE_DIR, DSTRN_SUPERVISED: '1' }); }",
        'catch (err) { failure = err; }',
        'process.exit(failure ? 0 : 2);',
        ''
      ].join('\n');
    }
    const probePath = path.join(dir, 'probe.mjs');
    fs.writeFileSync(probePath, source);
    const env = { ...process.env, FAKE_NODE_PATH: fakeNode, FAKE_NODE_OUT: outPath, PROBE_DIR: dir };
    delete env.DSTRN_WORKER;
    delete env.DSTRN_SUPERVISED;
    const result = spawnSync(process.execPath, [probePath], { cwd: dir, env, encoding: 'utf8', timeout: 30000 });
    const detail = result.stderr || result.stdout || (result.error ? result.error.message : '');
    assert.equal(result.status, 0, `spawn probe ${mode} failed with ${detail}`);
    assert.ok(fs.existsSync(outPath), `spawn probe ${mode} recorded no env`);
    return JSON.parse(fs.readFileSync(outPath, 'utf8'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('watchdog spawn environment', () => {
  it('marks serve watchdog children as supervised', () => {
    const seen = observeSpawnEnv('serve');
    assert.equal(seen.worker, '1');
    assert.equal(seen.supervised, '1');
  });

  it('does not mark simulate dev server children as supervised', () => {
    const seen = observeSpawnEnv('simulate');
    assert.equal(seen.worker, '1');
    assert.equal(seen.supervised, '0');
  });
});
