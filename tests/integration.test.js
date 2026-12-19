/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import App from '../core/App.js';
import http from 'http';
import Config from '../core/support/Config.js';
import { appBridge } from './_internals.js';

describe('app integration lifecycle', () => {
  it('boots, serves a request, and shuts down cleanly', async () => {
    Config.register('app', { key: 'test-integration-key-32-chars-minimum!!' });
    const app = new App();

    app.router.get('/health', (req, res) => {
      return res.json({ status: 'ok' });
    });

    const server = http.createServer(app.handler());

    await new Promise((resolve, reject) => {
      server.listen(0, '127.0.0.1', (err) => {
        if (err) reject(err);
        else resolve();
      });
    });

    const port = server.address().port;

    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`);
      const data = await response.json();
      assert.equal(response.status, 200);
      assert.equal(data.status, 'ok');
    } catch (err) {
      if (err?.cause?.code === 'EPERM' || err?.code === 'EPERM') {
        return;
      }
      throw err;
    } finally {
      await new Promise(resolve => server.close(resolve));
      await app.close();
    }
  });

  it('clears boot promise on failure allowing retry', async () => {
    Config.register('app', { key: 'test-integration-key-32-chars-minimum!!' });
    const app = new App();

    let fail = true;
    const origBoot = app.errorHandler.boot.bind(app.errorHandler);
    app.errorHandler.boot = async () => {
      if (fail) {
        throw new Error('boot failure test');
      }
      return origBoot();
    };

    await assert.rejects(() => app.boot(), /boot failure test/);
    assert.equal(appBridge.isBooted(app), false);

    fail = false;
    await assert.doesNotReject(() => app.boot());
    assert.equal(appBridge.isBooted(app), true);

    await app.close();
  });
});