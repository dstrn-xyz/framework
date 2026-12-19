/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import https from 'node:https';
import { execSync } from 'node:child_process';
import Config from '../core/support/Config.js';
import TlsResolver from '../core/http/TlsResolver.js';
import App from '../core/App.js';
import CertCommand from '../console/commands/System/CertCommand.js';
import CertRenewCommand from '../console/commands/System/CertRenewCommand.js';
import { certOps } from './_internals.js';

const writeFakeLego = (binPath, argvFile) => {
  fs.writeFileSync(binPath, `#!/bin/sh\nprintf '%s\n' "$@" > "${argvFile}"\n`);
  fs.chmodSync(binPath, 0o755);
  return async () => binPath;
};

describe('tls and sni Support', () => {
  let tmpDir;
  let prevCwd;

  beforeEach(() => {
    prevCwd = process.cwd();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dstrn-tls-test-'));
    process.chdir(tmpDir);
    Config.register('tls', {});
  });

  afterEach(() => {
    process.chdir(prevCwd);
    if (tmpDir && fs.existsSync(tmpDir)) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
      } catch { }
    }
  });

  it('resolves explicit tls certificates from Config', () => {
    const certPath = path.join(tmpDir, 'custom.crt');
    const keyPath = path.join(tmpDir, 'custom.key');
    fs.writeFileSync(certPath, 'CERT_DATA');
    fs.writeFileSync(keyPath, 'KEY_DATA');

    Config.register('app', {
      url: 'https://api.dstrn.xyz'
    });
    Config.register('tls', {
      cert: certPath,
      key: keyPath,
      redirect: false
    });

    const resolved = TlsResolver.resolve();
    assert.ok(resolved, 'TlsResolver should resolve');
    assert.strictEqual(resolved.primary.domain, 'api.dstrn.xyz');
    assert.strictEqual(resolved.primary.cert, certPath);
    assert.strictEqual(resolved.primary.key, keyPath);
    assert.strictEqual(resolved.redirect, false);
  });

  it('returns null and logs error when explicit ca certificate file does not exist', () => {
    const certPath = path.join(tmpDir, 'custom.crt');
    const keyPath = path.join(tmpDir, 'custom.key');
    fs.writeFileSync(certPath, 'CERT_DATA');
    fs.writeFileSync(keyPath, 'KEY_DATA');

    let warned = null;
    let loggedError = null;
    const mockLogger = {
      warn: (msg) => { warned = msg; },
      error: (msg) => { loggedError = msg; }
    };

    Config.register('app', {
      url: 'https://api.dstrn.xyz'
    });
    Config.register('tls', {
      cert: certPath,
      key: keyPath,
      ca: path.join(tmpDir, 'nonexistent_ca.crt')
    });

    const resolved = TlsResolver.resolve(mockLogger);
    assert.strictEqual(resolved, null);
    assert.ok(loggedError && loggedError.includes('ca file not found'));
    assert.strictEqual(warned, null);
  });

  it('logs error and returns null when partial explicit tls configuration is provided', () => {
    let loggedError = null;
    const mockLogger = {
      error: (msg) => { loggedError = msg; },
      warn: () => { },
      info: () => { }
    };

    Config.register('tls', {
      cert: path.join(tmpDir, 'server.crt')
    });
    const res1 = TlsResolver.resolve(mockLogger);
    assert.strictEqual(res1, null);
    assert.ok(loggedError && loggedError.includes('tls.key is missing'));

    loggedError = null;
    Config.register('tls', {
      key: path.join(tmpDir, 'server.key')
    });
    const res2 = TlsResolver.resolve(mockLogger);
    assert.strictEqual(res2, null);
    assert.ok(loggedError && loggedError.includes('tls.cert is missing'));
  });

  it('ignores internal accounts and certificates directories in storage/certs/', () => {
    const accountsDir = path.join(tmpDir, 'storage', 'certs', 'accounts');
    const certsSubDir = path.join(tmpDir, 'storage', 'certs', 'certificates');
    const validDomainDir = path.join(tmpDir, 'storage', 'certs', 'api.dstrn.xyz');
    fs.mkdirSync(accountsDir, { recursive: true });
    fs.mkdirSync(certsSubDir, { recursive: true });
    fs.mkdirSync(validDomainDir, { recursive: true });
    fs.writeFileSync(path.join(validDomainDir, 'cert.pem'), 'CERT');
    fs.writeFileSync(path.join(validDomainDir, 'key.pem'), 'KEY');

    Config.register('app', {
      url: 'https://api.dstrn.xyz',
      env: 'production'
    });

    const resolved = TlsResolver.resolve();
    assert.ok(resolved);
    assert.strictEqual(resolved.primary.domain, 'api.dstrn.xyz');
    assert.strictEqual(resolved.additional.length, 0);
  });

  it('syncs certificates from lego output directory to domain folder flat copies', () => {
    const certCommand = new CertCommand();
    const certsDir = path.join(tmpDir, 'storage', 'certs');
    const legoCertsDir = path.join(certsDir, 'certificates');
    fs.mkdirSync(legoCertsDir, { recursive: true });

    fs.writeFileSync(path.join(legoCertsDir, 'dstrn.xyz.crt'), 'CERT_CONTENT');
    fs.writeFileSync(path.join(legoCertsDir, 'dstrn.xyz.key'), 'KEY_CONTENT');
    fs.writeFileSync(path.join(legoCertsDir, 'dstrn.xyz.issuer.crt'), 'ISSUER_CONTENT');

    certOps(certCommand).syncLegoCerts(certsDir, ['dstrn.xyz', 'api.dstrn.xyz']);

    const primaryDir = path.join(certsDir, 'dstrn.xyz');
    const secondaryDir = path.join(certsDir, 'api.dstrn.xyz');

    assert.ok(fs.existsSync(path.join(primaryDir, 'cert.pem')));
    assert.ok(fs.existsSync(path.join(primaryDir, 'key.pem')));
    assert.ok(fs.existsSync(path.join(primaryDir, 'ca.pem')));
    assert.equal(fs.readFileSync(path.join(primaryDir, 'cert.pem'), 'utf8'), 'CERT_CONTENT');
    assert.equal(fs.readFileSync(path.join(primaryDir, 'key.pem'), 'utf8'), 'KEY_CONTENT');
    assert.equal(fs.readFileSync(path.join(primaryDir, 'ca.pem'), 'utf8'), 'ISSUER_CONTENT');

    assert.ok(fs.existsSync(path.join(secondaryDir, 'cert.pem')));
    assert.ok(fs.existsSync(path.join(secondaryDir, 'key.pem')));
    assert.equal(fs.readFileSync(path.join(secondaryDir, 'cert.pem'), 'utf8'), 'CERT_CONTENT');
  });

  it('syncs and resolves wildcard certificates with sanitized directory names', () => {
    const certCommand = new CertCommand();
    const certsDir = path.join(tmpDir, 'storage', 'certs');
    const legoCertsDir = path.join(certsDir, 'certificates');
    fs.mkdirSync(legoCertsDir, { recursive: true });

    fs.writeFileSync(path.join(legoCertsDir, '_.dstrn.xyz.crt'), 'WILD_CERT');
    fs.writeFileSync(path.join(legoCertsDir, '_.dstrn.xyz.key'), 'WILD_KEY');

    certOps(certCommand).syncLegoCerts(certsDir, ['*.dstrn.xyz']);

    const wildDir = path.join(certsDir, '_.dstrn.xyz');
    assert.ok(fs.existsSync(path.join(wildDir, 'cert.pem')));
    assert.ok(fs.existsSync(path.join(wildDir, 'key.pem')));

    Config.register('app', {
      url: 'https://dstrn.xyz',
      env: 'production'
    });

    const resolved = TlsResolver.resolve();
    assert.ok(resolved);
    assert.equal(resolved.primary.domain, '*.dstrn.xyz');
  });

  it('rejects invalid domain names and path traversal attempts in cert commands', () => {
    const certCommand = new CertCommand();
    assert.throws(
      () => certOps(certCommand).validateDomains('../../etc/passwd'),
      /invalid domain/
    );
    assert.throws(
      () => certOps(certCommand).validateDomains('..'),
      /invalid domain/
    );
    assert.throws(
      () => certOps(certCommand).validateDomains('.'),
      /invalid domain/
    );
    assert.throws(
      () => certOps(certCommand).validateDomains(['valid.dstrn.xyz', 'bad/domain']),
      /invalid domain/
    );
    assert.throws(
      () => certOps(certCommand).validateDomains('invalid..domain.com'),
      /invalid domain/
    );
    assert.throws(
      () => certOps(certCommand).validateDomains('true'),
      /invalid domain/
    );
    assert.throws(
      () => certOps(certCommand).validateDomains(true),
      /--domain requires a domain name/
    );
    assert.deepEqual(
      certOps(certCommand).validateDomains(['dstrn.xyz', '*.dstrn.xyz']),
      ['dstrn.xyz', '*.dstrn.xyz']
    );
  });

  it('resolves tls certificates by convention from storage/certs/', () => {
    const certsDir = path.join(tmpDir, 'storage', 'certs', 'api.dstrn.xyz');
    fs.mkdirSync(certsDir, { recursive: true });
    fs.writeFileSync(path.join(certsDir, 'cert.pem'), 'CERT');
    fs.writeFileSync(path.join(certsDir, 'key.pem'), 'KEY');

    Config.register('app', {
      url: 'https://api.dstrn.xyz',
      env: 'production'
    });

    const resolved = TlsResolver.resolve();
    assert.ok(resolved, 'TlsResolver should resolve convention');
    assert.strictEqual(resolved.primary.domain, 'api.dstrn.xyz');
    assert.ok(resolved.primary.cert.endsWith('cert.pem'));
    assert.ok(resolved.primary.key.endsWith('key.pem'));
    assert.strictEqual(resolved.additional.length, 0);
  });

  it('prefers fullchain.pem over cert.pem when both exist', () => {
    const certsDir = path.join(tmpDir, 'storage', 'certs', 'secure.dstrn.xyz');
    fs.mkdirSync(certsDir, { recursive: true });
    fs.writeFileSync(path.join(certsDir, 'cert.pem'), 'LEAF');
    fs.writeFileSync(path.join(certsDir, 'fullchain.pem'), 'FULLCHAIN');
    fs.writeFileSync(path.join(certsDir, 'key.pem'), 'KEY');

    Config.register('app', {
      url: 'https://secure.dstrn.xyz',
      env: 'production'
    });

    const resolved = TlsResolver.resolve();
    assert.ok(resolved);
    assert.ok(resolved.primary.cert.endsWith('fullchain.pem'));
  });

  it('resolves multiple domains for sni from storage/certs/', () => {
    const primaryDir = path.join(tmpDir, 'storage', 'certs', 'api.dstrn.xyz');
    const adminDir = path.join(tmpDir, 'storage', 'certs', 'admin.dstrn.xyz');
    fs.mkdirSync(primaryDir, { recursive: true });
    fs.mkdirSync(adminDir, { recursive: true });

    fs.writeFileSync(path.join(primaryDir, 'cert.pem'), 'CERT1');
    fs.writeFileSync(path.join(primaryDir, 'key.pem'), 'KEY1');
    fs.writeFileSync(path.join(adminDir, 'cert.pem'), 'CERT2');
    fs.writeFileSync(path.join(adminDir, 'key.pem'), 'KEY2');

    Config.register('app', {
      url: 'https://api.dstrn.xyz',
      env: 'production'
    });

    const resolved = TlsResolver.resolve();
    assert.ok(resolved);
    assert.strictEqual(resolved.primary.domain, 'api.dstrn.xyz');
    assert.strictEqual(resolved.additional.length, 1);
    assert.strictEqual(resolved.additional[0].domain, 'admin.dstrn.xyz');
  });

  it('matches wildcard domain certificate as primary when subdomain requested', () => {
    const wildcardDir = path.join(tmpDir, 'storage', 'certs', '_.dstrn.xyz');
    const otherDir = path.join(tmpDir, 'storage', 'certs', 'other.com');
    fs.mkdirSync(wildcardDir, { recursive: true });
    fs.mkdirSync(otherDir, { recursive: true });

    fs.writeFileSync(path.join(wildcardDir, 'cert.pem'), 'CERT_WILD');
    fs.writeFileSync(path.join(wildcardDir, 'key.pem'), 'KEY_WILD');
    fs.writeFileSync(path.join(otherDir, 'cert.pem'), 'CERT_OTHER');
    fs.writeFileSync(path.join(otherDir, 'key.pem'), 'KEY_OTHER');

    Config.register('app', {
      url: 'https://sub.dstrn.xyz',
      env: 'production'
    });

    const resolved = TlsResolver.resolve();
    assert.ok(resolved);
    assert.strictEqual(resolved.primary.domain, '*.dstrn.xyz');
    assert.strictEqual(resolved.additional.length, 1);
    assert.strictEqual(resolved.additional[0].domain, 'other.com');
  });

  it('prioritizes exact domain certificate over wildcard certificate', () => {
    const wildcardDir = path.join(tmpDir, 'storage', 'certs', '_.dstrn.xyz');
    const exactDir = path.join(tmpDir, 'storage', 'certs', 'sub.dstrn.xyz');
    fs.mkdirSync(wildcardDir, { recursive: true });
    fs.mkdirSync(exactDir, { recursive: true });

    fs.writeFileSync(path.join(wildcardDir, 'cert.pem'), 'CERT_WILD');
    fs.writeFileSync(path.join(wildcardDir, 'key.pem'), 'KEY_WILD');
    fs.writeFileSync(path.join(exactDir, 'cert.pem'), 'CERT_EXACT');
    fs.writeFileSync(path.join(exactDir, 'key.pem'), 'KEY_EXACT');

    Config.register('app', {
      url: 'https://sub.dstrn.xyz',
      env: 'production'
    });

    const resolved = TlsResolver.resolve();
    assert.ok(resolved);
    assert.strictEqual(resolved.primary.domain, 'sub.dstrn.xyz');
    assert.strictEqual(resolved.additional.length, 1);
    assert.strictEqual(resolved.additional[0].domain, '*.dstrn.xyz');
  });

  it('does not match wildcard certificate to multi level subdomains or apex domain', () => {
    const wildcardRootDir = path.join(tmpDir, 'storage', 'certs', '_.dstrn.xyz');
    const wildcardDeepDir = path.join(tmpDir, 'storage', 'certs', '_.deep.dstrn.xyz');
    const exactApexDir = path.join(tmpDir, 'storage', 'certs', '000.other.com');
    fs.mkdirSync(wildcardRootDir, { recursive: true });
    fs.mkdirSync(wildcardDeepDir, { recursive: true });
    fs.mkdirSync(exactApexDir, { recursive: true });

    fs.writeFileSync(path.join(wildcardRootDir, 'cert.pem'), 'CERT_WILD');
    fs.writeFileSync(path.join(wildcardRootDir, 'key.pem'), 'KEY_WILD');
    fs.writeFileSync(path.join(wildcardDeepDir, 'cert.pem'), 'CERT_DEEP');
    fs.writeFileSync(path.join(wildcardDeepDir, 'key.pem'), 'KEY_DEEP');
    fs.writeFileSync(path.join(exactApexDir, 'cert.pem'), 'CERT_A');
    fs.writeFileSync(path.join(exactApexDir, 'key.pem'), 'KEY_A');

    Config.register('app', {
      url: 'https://sub.deep.dstrn.xyz',
      env: 'production'
    });
    const deepResolved = TlsResolver.resolve();
    assert.ok(deepResolved);
    assert.strictEqual(deepResolved.primary.domain, '*.deep.dstrn.xyz');

    Config.register('app', {
      url: 'https://dstrn.xyz',
      env: 'production'
    });
    const apexResolved = TlsResolver.resolve();
    assert.ok(apexResolved);
    assert.strictEqual(apexResolved.primary.domain, '000.other.com');
  });

  it('does not warn about missing certs in local/non prod environments', () => {
    const warnings = [];
    const mockLogger = {
      warn: (msg) => warnings.push(msg),
      error: () => { },
      debug: () => { }
    };

    Config.register('app', {
      url: 'https://local.dev',
      env: 'local'
    });

    const resolved = TlsResolver.resolve(mockLogger);
    assert.strictEqual(resolved, null);
    assert.strictEqual(warnings.length, 0, 'should not warn when env is local');
  });

  it('serves native https requests using selfsigned certificate', async () => {
    const certsDir = path.join(tmpDir, 'storage', 'certs', 'localhost');
    fs.mkdirSync(certsDir, { recursive: true });
    execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout "${path.join(certsDir, 'key.pem')}" -out "${path.join(certsDir, 'cert.pem')}" -days 1 -subj "/CN=localhost"`, { stdio: 'ignore' });

    Config.register('app', {
      env: 'production',
      url: 'https://localhost',
      shield: false,
      debug: false,
      port: 9876
    });

    let app;
    try {
      app = new App({ publicPath: null, sessionDriver: 'memory' });

      app.router.add('GET', '/secure-ping', (req, res) => {
        res.json({ secure: true, message: 'pong' });
      }).csrf(false);

      const server = await app.listen(9876);

      const response = await new Promise((resolve, reject) => {
        const req = https.request({
          hostname: '127.0.0.1',
          port: 9876,
          path: '/secure-ping',
          method: 'GET',
          agent: false,
          rejectUnauthorized: false
        }, (res) => {
          let body = '';
          res.on('data', chunk => body += chunk);
          res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(body) }));
        });
        req.on('error', reject);
        req.end();
      });

      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.data.secure, true);
      assert.strictEqual(response.data.message, 'pong');
    } finally {
      if (app) await app.close();
    }
  });

  it('serves pure node https requests when transport is http', async () => {
    const certsDir = path.join(tmpDir, 'storage', 'certs', 'localhost');
    fs.mkdirSync(certsDir, { recursive: true });
    execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout "${path.join(certsDir, 'key.pem')}" -out "${path.join(certsDir, 'cert.pem')}" -days 1 -subj "/CN=localhost"`, { stdio: 'ignore' });

    Config.register('app', {
      env: 'production',
      url: 'https://localhost',
      shield: false,
      debug: false,
      port: 9877,
      transport: 'http'
    });

    let app;
    try {
      app = new App({ publicPath: null, sessionDriver: 'memory' });

      app.router.add('GET', '/node-secure-ping', (req, res) => {
        res.json({ secure: true, mode: 'node-https' });
      }).csrf(false);

      const server = await app.listen(9877);

      const response = await new Promise((resolve, reject) => {
        const req = https.request({
          hostname: '127.0.0.1',
          port: 9877,
          path: '/node-secure-ping',
          method: 'GET',
          agent: false,
          rejectUnauthorized: false
        }, (res) => {
          let body = '';
          res.on('data', chunk => body += chunk);
          res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(body) }));
        });
        req.on('error', reject);
        req.end();
      });

      assert.strictEqual(response.status, 200);
      assert.strictEqual(response.data.secure, true);
      assert.strictEqual(response.data.mode, 'node-https');
    } finally {
      if (app) await app.close();
    }
  });

  it('throws DiagnosticError when TLS options are present but native module lacks SSLApp', async () => {
    const { default: Transport } = await import('../core/Transport.js');
    const fakeNativeWithoutSsl = {
      App: () => ({ any: () => { }, listen: () => { } })
    };
    const mockApp = new App({ basePath: os.tmpdir(), enableWatcher: false, enableQueue: false });
    const transport = new Transport(mockApp, fakeNativeWithoutSsl, {
      primary: { cert: 'cert.pem', key: 'key.pem' }
    });
    try {
      await assert.rejects(async () => {
        await transport.listen(9878);
      }, (err) => {
        assert.strictEqual(err.name, 'DiagnosticError');
        assert.ok(err.message.includes('native ssl app constructor not found'));
        return true;
      });
    } finally {
      await mockApp.close();
    }
  });

  it('throws DiagnosticError when native SSL initialization fails', async () => {
    const { default: Transport } = await import('../core/Transport.js');
    const fakeNativeWithFailingSsl = {
      SSLApp: () => { throw new Error('invalid cert format'); },
      App: () => ({ any: () => { }, listen: () => { } })
    };
    const mockApp = new App({ basePath: os.tmpdir(), enableWatcher: false, enableQueue: false });
    const transport = new Transport(mockApp, fakeNativeWithFailingSsl, {
      primary: { cert: 'cert.pem', key: 'key.pem' }
    });
    try {
      await assert.rejects(async () => {
        await transport.listen(9879);
      }, (err) => {
        assert.strictEqual(err.name, 'DiagnosticError');
        assert.ok(err.message.includes('native ssl initialization failed'));
        return true;
      });
    } finally {
      await mockApp.close();
    }
  });

  it('obtains certificate with lego v5 run invocation', { skip: process.platform === 'win32' && 'shell scripts unsupported on windows' }, async () => {
    const argvFile = path.join(tmpDir, 'lego-argv.txt');
    const ensureLego = writeFakeLego(path.join(tmpDir, 'lego'), argvFile);
    const certCommand = new CertCommand({ ensureLego });

    const result = await certOps(certCommand).obtain({ domain: 'example.com', email: 'a@b.com', staging: true, dir: tmpDir });

    assert.strictEqual(result, 0);
    const argv = fs.readFileSync(argvFile, 'utf8').trim().split('\n');
    assert.strictEqual(argv[0], 'run');
    assert.deepEqual(argv, [
      'run',
      '--email=a@b.com',
      '--accept-tos',
      '--domains=example.com',
      '--http',
      '--http.address',
      ':80',
      '--path',
      path.join(tmpDir, 'storage', 'certs'),
      '--server=https://acme-staging-v02.api.letsencrypt.org/directory'
    ]);
    assert.ok(!argv.includes('--renew-days'));
    assert.ok(!argv.includes('--http.port'));
    assert.ok(!argv.includes('renew'));
    assert.notStrictEqual(argv[argv.length - 1], 'run');
    assert.notStrictEqual(argv[argv.length - 1], 'renew');
  });

  it('renews certificate with lego v5 run invocation', { skip: process.platform === 'win32' && 'shell scripts unsupported on windows' }, async () => {
    const argvFile = path.join(tmpDir, 'lego-argv.txt');
    const ensureLego = writeFakeLego(path.join(tmpDir, 'lego'), argvFile);
    const certRenewCommand = new CertRenewCommand({ ensureLego });

    const result = await certRenewCommand.handle(['--domain=example.com', '--email=a@b.com', `--dir=${tmpDir}`]);

    assert.strictEqual(result, 0);
    const argv = fs.readFileSync(argvFile, 'utf8').trim().split('\n');
    assert.strictEqual(argv[0], 'run');
    assert.deepEqual(argv, [
      'run',
      '--email=a@b.com',
      '--accept-tos',
      '--domains=example.com',
      '--http',
      '--http.address',
      ':80',
      '--path',
      path.join(tmpDir, 'storage', 'certs'),
      '--renew-days',
      '30'
    ]);
    assert.ok(!argv.includes('renew'));
    assert.ok(!argv.includes('--http.port'));
  });
});