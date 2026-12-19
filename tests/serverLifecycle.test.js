/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import App from '../core/App.js';
import Server from '../core/Server.js';
import Config from '../core/support/Config.js';

import Transport from '../core/Transport.js';
import TlsResolver from '../core/http/TlsResolver.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('Server lifecycle, port resolution, and transport binding', () => {
  let app;
  let server;

  beforeEach(() => {
    Config.register('app', {
      env: 'local',
      debug: true,
      port: 0,
      transport: 'http'
    });
    Config.register('tls', {});
    app = new App({
      enableWatcher: false,
      enableQueue: false
    });
  });

  afterEach(async () => {
    if (server) {
      try {
        await server.close();
      } catch {}
      server = null;
    }
    if (app) {
      try {
        await app.close();
      } catch {}
      app = null;
    }
  });

  it('instantiates server with explicit host and port options', () => {
    server = new Server(app, { port: 9000, host: '127.0.0.1' });
    assert.equal(server.port, 9000);
    assert.equal(server.host, '127.0.0.1');
  });

  it('falls back to Config app.port when no explicit port is provided', () => {
    Config.register('app', { port: 8500 });
    server = new Server(app);
    assert.equal(server.port, 8500);
  });

  it('starts and stops http fallback server with random available port', async () => {
    await app.boot();
    server = new Server(app, { port: 0, host: '127.0.0.1' });

    const listeningServer = await server.listen();
    assert.ok(listeningServer);

    const addr = listeningServer.address();
    assert.ok(addr);
    assert.ok(addr.port > 0);

    await assert.doesNotReject(() => server.close());
  });

  it('resolves default port 443 when tls is enabled and app url is https', async () => {
    const originalResolve = TlsResolver.resolve;
    const originalListen = Transport.prototype.listen;
    let listenedPort = null;
    Transport.prototype.listen = async function(port) {
      listenedPort = port;
      return { address: () => ({ port }) };
    };
    TlsResolver.resolve = () => ({ primary: { domain: 'dstrn.xyz' }, additional: [], redirect: false });
    try {
      Config.register('app', {
        url: 'https://dstrn.xyz',
        transport: 'http'
      });

      server = new Server(app);
      await server.listen();
      assert.equal(server.port, 443);
      assert.equal(listenedPort, 443);
    } finally {
      TlsResolver.resolve = originalResolve;
      Transport.prototype.listen = originalListen;
    }
  });

  it('resolves port 443 when default port 8250 is configured and tls is active', async () => {
    const originalResolve = TlsResolver.resolve;
    const originalListen = Transport.prototype.listen;
    let listenedPort = null;
    Transport.prototype.listen = async function(port) {
      listenedPort = port;
      return { address: () => ({ port }) };
    };
    TlsResolver.resolve = () => ({ primary: { domain: 'dstrn.xyz' }, additional: [], redirect: false });
    try {
      Config.register('app', {
        port: 8250,
        url: 'https://dstrn.xyz',
        transport: 'http'
      });

      server = new Server(app);
      await server.listen();
      assert.equal(server.port, 443);
      assert.equal(listenedPort, 443);
    } finally {
      TlsResolver.resolve = originalResolve;
      Transport.prototype.listen = originalListen;
    }
  });

  it('preserves custom port when configured in app.port with tls active', async () => {
    const originalResolve = TlsResolver.resolve;
    const originalListen = Transport.prototype.listen;
    let listenedPort = null;
    Transport.prototype.listen = async function(port) {
      listenedPort = port;
      return { address: () => ({ port }) };
    };
    TlsResolver.resolve = () => ({ primary: { domain: 'dstrn.xyz' }, additional: [], redirect: false });
    try {
      Config.register('app', {
        port: 8443,
        url: 'https://dstrn.xyz',
        transport: 'http'
      });

      server = new Server(app);
      await server.listen();
      assert.equal(server.port, 8443);
      assert.equal(listenedPort, 8443);
    } finally {
      TlsResolver.resolve = originalResolve;
      Transport.prototype.listen = originalListen;
    }
  });

  it('uses explicit port from APP_URL when tls is active and no app.port is configured', async () => {
    const originalResolve = TlsResolver.resolve;
    const originalListen = Transport.prototype.listen;
    let listenedPort = null;
    Transport.prototype.listen = async function(port) {
      listenedPort = port;
      return { address: () => ({ port }) };
    };
    TlsResolver.resolve = () => ({ primary: { domain: 'localhost' }, additional: [], redirect: false });
    try {
      Config.register('app', {
        url: 'https://localhost:8443',
        transport: 'http'
      });

      server = new Server(app);
      await server.listen();
      assert.equal(server.port, 8443);
      assert.equal(listenedPort, 8443);
    } finally {
      TlsResolver.resolve = originalResolve;
      Transport.prototype.listen = originalListen;
    }
  });

  it('memoizes concurrent listen calls into a single transport listen', async () => {
    const originalListen = Transport.prototype.listen;
    let calls = 0;
    const handle = { address: () => ({ port: 0 }), close: async () => { } };
    Transport.prototype.listen = async function () {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 30));
      return handle;
    };
    try {
      server = new Server(app, { port: 0, host: '127.0.0.1' });
      const [first, second] = await Promise.all([server.listen(), server.listen()]);
      assert.equal(first, handle);
      assert.equal(second, handle);
      assert.equal(calls, 1);
    } finally {
      Transport.prototype.listen = originalListen;
    }
  });

  it('close during in-flight listen closes the resulting server instead of leaking it', async () => {
    const originalListen = Transport.prototype.listen;
    let calls = 0;
    let closeCalls = 0;
    Transport.prototype.listen = async function () {
      calls++;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { address: () => ({ port: 0 }), close: async () => { closeCalls++; } };
    };
    try {
      server = new Server(app, { port: 0, host: '127.0.0.1' });
      const listenPromise = server.listen();
      const closePromise = server.close();
      await closePromise;
      await listenPromise;
      assert.equal(closeCalls, 1);
      const again = await server.listen();
      assert.ok(again);
      assert.equal(calls, 2);
    } finally {
      Transport.prototype.listen = originalListen;
    }
  });

  it('rejects listen when the port is already in use', async () => {
    await app.boot();
    server = new Server(app, { port: 0, host: '127.0.0.1' });
    const listening = await server.listen();
    const port = listening.address().port;
    assert.ok(port > 0);
    const competing = new Server(app, { port, host: '127.0.0.1' });
    await assert.rejects(() => competing.listen(), /failed to listen/);
    await competing.close();
  });

  it('throws on explicit tls cert without key instead of plaintext fallback', async () => {
    Config.register('app', { env: 'local', port: 0, transport: 'http' });
    Config.register('tls', { cert: 'only-cert.pem' });
    server = new Server(app, { port: 0, host: '127.0.0.1' });
    await assert.rejects(() => server.listen(), /explicit tls/);
  });

  it('throws when explicit tls cert and key files are missing', async () => {
    Config.register('app', {
      env: 'local',
      port: 0,
      transport: 'http'
    });
    Config.register('tls', { cert: 'missing-cert.pem', key: 'missing-key.pem' });
    server = new Server(app, { port: 0, host: '127.0.0.1' });
    await assert.rejects(() => server.listen(), /explicit tls/);
  });

  it('strict native transport throws when the addon file is missing', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-strict-native-'));
    try {
      for (const dir of ['core', 'console']) {
        fs.cpSync(path.join(__dirname, '..', dir), path.join(tmp, dir), { recursive: true });
      }
      fs.mkdirSync(path.join(tmp, 'dfws'));
      fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type: 'module' }));
      const script = [
        "import App from './core/App.js';",
        "import Server from './core/Server.js';",
        "import Config from './core/support/Config.js';",
        "Config.register('app', { env: 'local', port: 0, transport: 'native' });",
        "const app = new App({ enableWatcher: false, enableQueue: false });",
        "const server = new Server(app, { port: 0, host: '127.0.0.1' });",
        'try {',
        '  await server.listen();',
        "  console.log('LISTENED');",
        '} catch (err) {',
        "  console.log('REJECTED: ' + err.message);",
        '} finally {',
        '  try { await server.close(); } catch {}',
        '  try { await app.close(); } catch {}',
        '}'
      ].join('\n');
      fs.writeFileSync(path.join(tmp, 'scenario.mjs'), script);
      const res = spawnSync(process.execPath, [path.join(tmp, 'scenario.mjs')], { encoding: 'utf8', timeout: 60000, cwd: tmp });
      const output = `${res.stdout || ''}${res.stderr || ''}`;
      assert.equal(res.status, 0, output);
      assert.ok(output.includes('REJECTED: native transport required'), output);
      assert.ok(!output.includes('LISTENED'), output);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fetch script throws on missing package json before touching a corrupt addon', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-fetch-test-'));
    try {
      fs.mkdirSync(path.join(tmp, 'dfws'));
      fs.copyFileSync(path.join(__dirname, '../dfws/fetch.mjs'), path.join(tmp, 'dfws', 'fetch.mjs'));
      const targetName = `dfws_${process.platform}_${process.arch}_${process.versions.modules}.node`;
      const target = path.join(tmp, 'dfws', targetName);
      fs.writeFileSync(target, Buffer.alloc(100));
      const res = spawnSync(process.execPath, [path.join(tmp, 'dfws', 'fetch.mjs')], { encoding: 'utf8', timeout: 60000 });
      const output = `${res.stdout || ''}${res.stderr || ''}`;
      assert.equal(res.status, 1, output);
      assert.ok(output.includes('package.json'), output);
      assert.equal(fs.existsSync(target), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fetch script exits 0 with an oversize addon present or warns after removing garbage', { timeout: 120000 }, () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-fetch-test-'));
    try {
      fs.mkdirSync(path.join(tmp, 'dfws'));
      fs.copyFileSync(path.join(__dirname, '../dfws/fetch.mjs'), path.join(tmp, 'dfws', 'fetch.mjs'));
      const targetName = `dfws_${process.platform}_${process.arch}_${process.versions.modules}.node`;
      const target = path.join(tmp, 'dfws', targetName);
      const repoBinary = path.join(__dirname, '..', 'dfws', targetName);
      if (fs.existsSync(repoBinary)) {
        fs.copyFileSync(repoBinary, target);
        fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'fake', version: '0.0.0' }));
        const present = spawnSync(process.execPath, [path.join(tmp, 'dfws', 'fetch.mjs')], { encoding: 'utf8', timeout: 60000 });
        assert.equal(present.status, 0, present.stderr || present.stdout);
        assert.ok((present.stdout || '').includes('addon present'));
        assert.equal(fs.existsSync(target), true);
        return;
      }
      fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ name: 'fake', version: '0.0.0' }));
      fs.writeFileSync(target, Buffer.alloc(10001));
      const res = spawnSync(process.execPath, [path.join(tmp, 'dfws', 'fetch.mjs')], { encoding: 'utf8', timeout: 120000 });
      assert.equal(res.status, 0, res.stderr || res.stdout);
      assert.ok(((res.stdout || '') + (res.stderr || '')).includes('WARNING: native transport addon could not be installed'));
      assert.equal(fs.existsSync(target), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
