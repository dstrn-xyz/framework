/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import App from '../core/App.js';
import Config from '../core/support/Config.js';
import Transport from '../core/Transport.js';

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

describe('Transport native pipelining queue', () => {
  const nativeModule = getNativeTransport();
  if (!nativeModule) {
    const targetName = `dfws_${process.platform}_${process.arch}_${process.versions.modules}.node`;
    if (process.env.CI) {
      it('native addon present for this abi', () => {
        assert.fail(`native addon ${targetName} missing; CI requires an abi-matching binary for pipelining coverage`);
      });
    } else {
      console.warn(`[native] WARNING: ${targetName} missing; skipping pipelining suite locally (set CI=1 to fail)`);
      it.skip('native addon not present on this platform', () => { });
    }
    return;
  }

  let app;
  let serverHandle;
  let testPort = 0;

  before(async () => {
    Config.register('app', {
      env: 'production',
      debug: false,
      shield: false,
      sessionDriver: 'memory',
      maxBodySize: 1,
      maxUploadSize: 50
    });

    app = new App();
    app.router.get('/pipeline/:id', (req, res) => {
      res.send(`res-${req.params.id}`);
    });

    app.router.get('/pipeline-slow/:id', async (req, res) => {
      await new Promise(r => setTimeout(r, 50));
      res.send(`slow-${req.params.id}`);
    });

    const transport = new Transport(app, nativeModule);
    serverHandle = await transport.listen(0, '127.0.0.1');
    testPort = serverHandle.address().port;
    assert.ok(testPort > 0);
  });

  after(async () => {
    if (serverHandle) {
      await serverHandle.close();
    }
    if (app) {
      await app.close();
    }
  });

  it('drains pipelined requests in strict fifo order across ring buffer', async () => {
    const burstCount = 16;
    let requestPayload = '';
    for (let i = 0; i < burstCount; i++) {
      requestPayload += `GET /pipeline/${i} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n`;
    }

    const responses = await new Promise((resolve, reject) => {
      const client = net.createConnection({ port: testPort, host: '127.0.0.1' }, () => {
        client.write(requestPayload);
      });

      let rawData = '';
      client.on('data', (chunk) => {
        rawData += chunk.toString('utf8');
        const matches = rawData.match(/res-\d+/g) || [];
        if (matches.length === burstCount) {
          client.end();
          resolve(matches);
        }
      });

      client.on('error', reject);
      client.setTimeout(3000, () => {
        client.destroy();
        reject(new Error('timeout waiting for pipelined responses'));
      });
    });

    assert.equal(responses.length, burstCount);
    for (let i = 0; i < burstCount; i++) {
      assert.equal(responses[i], `res-${i}`);
    }
  });

  it('drains async pipelined requests in strict fifo order through ring buffer', async () => {
    const burstCount = 8;
    let requestPayload = '';
    for (let i = 0; i < burstCount; i++) {
      requestPayload += `GET /pipeline-slow/${i} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n`;
    }

    const responses = await new Promise((resolve, reject) => {
      const client = net.createConnection({ port: testPort, host: '127.0.0.1' }, () => {
        client.write(requestPayload);
      });

      let rawData = '';
      client.on('data', (chunk) => {
        rawData += chunk.toString('utf8');
        const matches = rawData.match(/slow-\d+/g) || [];
        if (matches.length === burstCount) {
          client.end();
          resolve(matches);
        }
      });

      client.on('error', reject);
      client.setTimeout(4000, () => {
        client.destroy();
        reject(new Error('timeout waiting for async pipelined responses'));
      });
    });

    assert.equal(responses.length, burstCount);
    for (let i = 0; i < burstCount; i++) {
      assert.equal(responses[i], `slow-${i}`);
    }
  });

  it('handles multiple sequential bursts on the same persistent socket', async () => {
    const bursts = 3;
    const countPerBurst = 8;

    await new Promise((resolve, reject) => {
      const client = net.createConnection({ port: testPort, host: '127.0.0.1' }, async () => {
        try {
          for (let b = 0; b < bursts; b++) {
            let payload = '';
            for (let i = 0; i < countPerBurst; i++) {
              const id = b * countPerBurst + i;
              payload += `GET /pipeline/${id} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n`;
            }

            const received = await new Promise((resBurst, rejBurst) => {
              let buf = '';
              const onData = (chunk) => {
                buf += chunk.toString('utf8');
                const matches = buf.match(/res-\d+/g) || [];
                if (matches.length === countPerBurst) {
                  client.off('data', onData);
                  resBurst(matches);
                }
              };
              client.on('data', onData);
              client.write(payload);
            });

            for (let i = 0; i < countPerBurst; i++) {
              const expectedId = b * countPerBurst + i;
              assert.equal(received[i], `res-${expectedId}`);
            }
          }
          client.end();
          resolve();
        } catch (err) {
          client.destroy();
          reject(err);
        }
      });

      client.on('error', reject);
      client.setTimeout(4000, () => {
        client.destroy();
        reject(new Error('timeout on sequential bursts'));
      });
    });
  });

  it('closes connection when async pipeline burst exceeds maximum capacity', async () => {
    const overflowCount = 34;
    let payload = '';
    for (let i = 0; i < overflowCount; i++) {
      payload += `GET /pipeline-slow/${i} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n`;
    }

    const closed = await new Promise((resolve, reject) => {
      const client = net.createConnection({ port: testPort, host: '127.0.0.1' }, () => {
        client.write(payload);
      });

      client.on('close', () => resolve(true));
      client.on('end', () => resolve(true));
      client.on('error', () => resolve(true));
      client.setTimeout(2000, () => {
        client.destroy();
        reject(new Error('socket should have been closed on queue overflow'));
      });
    });

    assert.equal(closed, true);
  });
});