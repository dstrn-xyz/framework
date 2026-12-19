/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, it, before, after } from 'node:test';
import { fileURLToPath } from 'node:url';
import App from '../core/App.js';
import Config from '../core/support/Config.js';
import Transport from '../core/Transport.js';
import { getTransportState } from './_internals.js';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

function getNativeTransport() {
  const platform = process.platform;
  const arch = process.arch;
  const modules = process.versions.modules;
  const dfwPath = path.join(__dirname, '..', 'dfws', `dfws_${platform}_${arch}_${modules}.node`);
  try {
    return require(dfwPath);
  } catch {
    return null;
  }
}

const freePort = () => new Promise((resolve, reject) => {
  const srv = net.createServer();
  srv.unref();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => {
    const port = srv.address().port;
    srv.close(() => resolve(port));
  });
});

describe('Transport native ssl integration', () => {
  const nativeModule = getNativeTransport();
  if (!nativeModule || !nativeModule.SSLApp) {
    const targetName = `dfws_${process.platform}_${process.arch}_${process.versions.modules}.node`;
    if (process.env.CI) {
      it('native ssl addon present for this abi', () => {
        assert.fail(`native addon ${targetName} missing or without SSLApp; CI requires an abi-matching binary for native ssl coverage`);
      });
    } else {
      console.warn(`[native] WARNING: ${targetName} missing or without SSLApp; skipping native ssl suite locally (set CI=1 to fail)`);
      it.skip('native ssl addon not present on this platform', () => { });
    }
    return;
  }

  let tmpDir;
  let keyPath;
  let certPath;

  before(() => {
    Config.register('app', {
      env: 'production',
      debug: false,
      shield: false,
      sessionDriver: 'memory',
      maxBodySize: 1,
      maxUploadSize: 50
    });

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-native-ssl-'));
    keyPath = path.join(tmpDir, 'server.key');
    certPath = path.join(tmpDir, 'server.crt');

    execSync(`openssl req -x509 -newkey rsa:2048 -nodes -keyout "${keyPath}" -out "${certPath}" -days 1 -subj "/CN=127.0.0.1"`, {
      stdio: 'ignore'
    });
  });

  after(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch { }
  });

  it('certifies https uses native .node SSLApp and not node https server', async () => {
    const port = await freePort();
    const app = new App();

    app.router.get('/native-ssl-test', (req, res) => {
      res.send('confirmed-native-ssl');
    });

    const tlsOptions = {
      primary: {
        domain: '127.0.0.1',
        key: keyPath,
        cert: certPath,
        ca: null
      },
      additional: [],
      redirect: false
    };

    const transport = new Transport(app, nativeModule, tlsOptions);
    const serverHandle = await transport.listen(port, '127.0.0.1');

    try {
      const transportState = getTransportState(transport);
      assert.ok(transportState.nativeToken, 'nativeToken must be set by native addon');
      assert.equal(typeof transportState.nativeToken, 'object', 'nativeToken is a C++ external pointer');
      assert.ok(transportState.nativeApp, 'nativeApp must be instantiated');
      assert.equal(typeof transportState.nativeApp.close, 'function', 'nativeApp has native close');

      const agent = new https.Agent({ rejectUnauthorized: false });
      const result = await new Promise((resolve, reject) => {
        const req = https.get(`https://127.0.0.1:${port}/native-ssl-test`, { agent }, (res) => {
          let data = '';
          res.on('data', (chunk) => {
            data += chunk;
          });
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode,
              headers: res.headers,
              body: data
            });
          });
        });
        req.on('error', reject);
      });

      assert.equal(result.statusCode, 200);
      assert.equal(result.body, 'confirmed-native-ssl');

      const dateHeader = result.headers.date;
      assert.ok(dateHeader, 'response must include Date header');
      const rfcPattern = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;
      assert.match(dateHeader, rfcPattern);
    } finally {
      await serverHandle.close();
      await app.close();
    }
  });

  it('falls back to node https server when native transport is absent', async () => {
    const port = await freePort();
    const app = new App();

    app.router.get('/fallback-test', (req, res) => {
      res.send('node-https-fallback');
    });

    const tlsOptions = {
      primary: {
        domain: '127.0.0.1',
        key: keyPath,
        cert: certPath,
        ca: null
      },
      additional: [],
      redirect: false
    };

    const transport = new Transport(app, null, tlsOptions);
    const serverHandle = await transport.listen(port, '127.0.0.1');

    try {
      const transportState = getTransportState(transport);
      assert.equal(transportState.nativeToken ?? null, null, 'native token is absent in fallback mode');
      assert.equal(transportState.nativeApp ?? null, null, 'native app is absent in fallback mode');

      const agent = new https.Agent({ rejectUnauthorized: false });
      const result = await new Promise((resolve, reject) => {
        const req = https.get(`https://127.0.0.1:${port}/fallback-test`, { agent }, (res) => {
          let data = '';
          res.on('data', (chunk) => {
            data += chunk;
          });
          res.on('end', () => {
            resolve({
              statusCode: res.statusCode,
              body: data
            });
          });
        });
        req.on('error', reject);
      });

      assert.equal(result.statusCode, 200);
      assert.equal(result.body, 'node-https-fallback');
    } finally {
      await serverHandle.close();
      await app.close();
    }
  });
});