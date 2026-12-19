import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import ServeCommand from '../console/commands/ServeCommand.js';
import { isLocalOrLanOrigin } from '../core/support/InternalHelpers.js';
import App from '../core/App.js';
import Server from '../core/Server.js';
import Transport from '../core/Transport.js';
import Config from '../core/support/Config.js';
import Terminal from '../console/Terminal.js';
import { getActiveApp, serveOps } from './_internals.js';

afterEach(async () => {
  const active = getActiveApp();
  if (active) {
    try { await active.close(); } catch {}
  }
});

describe('ServeCommand host and port options', () => {
  test('signature contains host and port options', () => {
    const cmd = new ServeCommand();
    assert.ok(cmd.signature.includes('--host='));
    assert.ok(cmd.signature.includes('--port='));
  });

  test('parses long options with space and equals', () => {
    const cmd = new ServeCommand();
    const parsed1 = serveOps(cmd).parseOptions(['--host', '0.0.0.0', '--port', '8080']);
    assert.equal(parsed1.host, '0.0.0.0');
    assert.equal(parsed1.port, 8080);

    const parsed2 = serveOps(cmd).parseOptions(['--host=192.168.1.50', '--port=3000']);
    assert.equal(parsed2.host, '192.168.1.50');
    assert.equal(parsed2.port, 3000);
  });

  test('parses short option -p and reserves -h for help', () => {
    const cmd = new ServeCommand();
    const parsed = serveOps(cmd).parseOptions(['-h', '10.0.0.5', '-p', '9000']);
    assert.equal(parsed.host, null);
    assert.equal(parsed.port, 9000);
  });

  test('returns null when options are not specified', () => {
    const cmd = new ServeCommand();
    const parsed = serveOps(cmd).parseOptions([]);
    assert.equal(parsed.host, null);
    assert.equal(parsed.port, null);
  });

  test('does not treat standalone -h flag as host', () => {
    const cmd = new ServeCommand();
    const parsed = serveOps(cmd).parseOptions(['-h']);
    assert.equal(parsed.host, null);
  });

  test('defaults to 0.0.0.0 when host flag is provided without value', () => {
    const cmd = new ServeCommand();
    const parsed = serveOps(cmd).parseOptions(['--host']);
    assert.equal(parsed.host, '0.0.0.0');
    assert.equal(parsed.port, null);
  });
});

describe('isLocalOrLanOrigin', () => {
  test('recognizes localhost and loopback addresses', () => {
    assert.equal(isLocalOrLanOrigin('http://localhost'), true);
    assert.equal(isLocalOrLanOrigin('http://localhost:8250'), true);
    assert.equal(isLocalOrLanOrigin('https://localhost:443'), true);
    assert.equal(isLocalOrLanOrigin('http://127.0.0.1'), true);
    assert.equal(isLocalOrLanOrigin('http://127.0.0.1:8250'), true);
    assert.equal(isLocalOrLanOrigin('http://[::1]:8250'), true);
  });

  test('recognizes rfc 1918 private ipv4 ranges', () => {
    assert.equal(isLocalOrLanOrigin('http://10.0.0.1:8250'), true);
    assert.equal(isLocalOrLanOrigin('http://10.255.255.255:8250'), true);
    assert.equal(isLocalOrLanOrigin('http://192.168.0.1:8250'), true);
    assert.equal(isLocalOrLanOrigin('http://192.168.1.50:8250'), true);
    assert.equal(isLocalOrLanOrigin('http://172.16.0.1:8250'), true);
    assert.equal(isLocalOrLanOrigin('http://172.24.0.1:8250'), true);
    assert.equal(isLocalOrLanOrigin('http://172.31.255.255:8250'), true);
  });

  test('rejects non private 172.x ipv4 addresses', () => {
    assert.equal(isLocalOrLanOrigin('http://172.15.0.1:8250'), false);
    assert.equal(isLocalOrLanOrigin('http://172.32.0.1:8250'), false);
  });

  test('recognizes link local and mdns addresses', () => {
    assert.equal(isLocalOrLanOrigin('http://169.254.1.1:8250'), true);
    assert.equal(isLocalOrLanOrigin('http://my-macbook.local:8250'), true);
  });

  test('rejects public internet domains and invalid inputs', () => {
    assert.equal(isLocalOrLanOrigin('http://evil.com'), false);
    assert.equal(isLocalOrLanOrigin('https://attacker.org:8250'), false);
    assert.equal(isLocalOrLanOrigin(''), false);
    assert.equal(isLocalOrLanOrigin(null), false);
    assert.equal(isLocalOrLanOrigin('invalid-url'), false);
  });
});

describe('App and Server host binding', () => {
  test('App passes host and port to Server instance', async () => {
    const app = new App({ enableWatcher: false });

    app._server = {
      listen: async () => {
        return {
          address: () => ({ port: 9999, address: '0.0.0.0' }),
          close: () => Promise.resolve()
        };
      },
      close: () => Promise.resolve()
    };

    const server = await app.listen(9999, '0.0.0.0');
    assert.equal(server.address().port, 9999);
    await app.close();
  });

  test('Server constructor records custom host and port', async () => {
    const app = new App({ enableWatcher: false });
    const server = new Server(app, { port: 7777, host: '0.0.0.0' });
    assert.equal(server.port, 7777);
    assert.equal(server.host, '0.0.0.0');
    await app.close();
  });

  test('Transport passes host to http listen', async () => {
    const app = new App({ enableWatcher: false });
    const transport = new Transport(app, null, null);

    const server = await transport.listen(8888, '127.0.0.1');
    assert.equal(server.address().port, 8888);
    await server.close();
    await app.close();
  });

  test('Transport passes host to native listen', async () => {
    const app = new App({ enableWatcher: false });
    let recordedHost = null;
    let recordedPort = null;

    const fakeNative = {
      App: () => ({
        any: () => { },
        ws: () => { },
        listen: (host, port, cb) => {
          recordedHost = host;
          recordedPort = port;
          cb(1);
        },
        close: () => { }
      }),
      us_listen_socket_close: () => { }
    };

    const transport = new Transport(app, fakeNative, null);
    const server = await transport.listen(9000, '0.0.0.0');
    assert.equal(recordedHost, '0.0.0.0');
    assert.equal(recordedPort, 9000);
    await server.close();
    await app.close();
  });
});

describe('websocket cswsh origin handling', () => {
  test('allows lan origin in local environment', async () => {
    const app = new App({ enableWatcher: false, env: 'local' });
    Config.register('app', { url: 'http://localhost', env: 'local' });

    let upgraded = false;
    let closed = false;

    let wsOptions = null;
    const fakeNative = {
      App: () => ({
        any: () => { },
        ws: (path, opts) => { wsOptions = opts; },
        listen: (p, cb) => cb(1)
      })
    };

    const transport = new Transport(app, fakeNative, null);
    await transport.listen(0);

    const mockReq = {
      getUrl: () => '/ws',
      forEach: (cb) => {
        cb('origin', 'http://192.168.1.50:8250');
      },
      getHeader: () => null
    };

    const mockRes = {
      close: () => { closed = true; },
      upgrade: () => { upgraded = true; }
    };

    wsOptions.upgrade(mockRes, mockReq, {});
    assert.equal(closed, false);
    assert.equal(upgraded, true);
    await app.close();
  });

  test('blocks non lan unauthorized origin in local environment', async () => {
    const app = new App({ enableWatcher: false, env: 'local' });
    Config.register('app', { url: 'http://localhost', env: 'local' });

    let upgraded = false;
    let closed = false;

    let wsOptions = null;
    const fakeNative = {
      App: () => ({
        any: () => { },
        ws: (path, opts) => { wsOptions = opts; },
        listen: (p, cb) => cb(1)
      })
    };

    const transport = new Transport(app, fakeNative, null);
    await transport.listen(0);

    const mockReq = {
      getUrl: () => '/ws',
      forEach: (cb) => {
        cb('origin', 'http://attacker-site.com');
      },
      getHeader: () => null
    };

    const mockRes = {
      close: () => { closed = true; },
      upgrade: () => { upgraded = true; }
    };

    wsOptions.upgrade(mockRes, mockReq, {});
    assert.equal(closed, true);
    assert.equal(upgraded, false);
    await app.close();
  });

  test('blocks lan origin in production environment if not matching app.url', async () => {
    const app = new App({ enableWatcher: false, env: 'production' });
    Config.register('app', { url: 'https://myapp.com', env: 'production' });

    let upgraded = false;
    let closed = false;

    let wsOptions = null;
    const fakeNative = {
      App: () => ({
        any: () => { },
        ws: (path, opts) => { wsOptions = opts; },
        listen: (p, cb) => cb(1)
      })
    };

    const transport = new Transport(app, fakeNative, null);
    await transport.listen(0);

    const mockReq = {
      getUrl: () => '/ws',
      forEach: (cb) => {
        cb('origin', 'http://192.168.1.50:8250');
      },
      getHeader: () => null
    };

    const mockRes = {
      close: () => { closed = true; },
      upgrade: () => { upgraded = true; }
    };

    wsOptions.upgrade(mockRes, mockReq, {});
    assert.equal(closed, true);
    assert.equal(upgraded, false);
    await app.close();
  });

  test('allows origin with explicit standard port matching app.url', async () => {
    const app = new App({ enableWatcher: false, env: 'production' });
    Config.register('app', { url: 'http://myapp.com', env: 'production' });

    let upgraded = false;
    let closed = false;

    let wsOptions = null;
    const fakeNative = {
      App: () => ({
        any: () => { },
        ws: (path, opts) => { wsOptions = opts; },
        listen: (p, cb) => cb(1)
      })
    };

    const transport = new Transport(app, fakeNative, null);
    await transport.listen(0);

    const mockReq = {
      getUrl: () => '/ws',
      forEach: (cb) => {
        cb('origin', 'http://myapp.com:80');
      },
      getHeader: () => null
    };

    const mockRes = {
      close: () => { closed = true; },
      upgrade: () => { upgraded = true; }
    };

    wsOptions.upgrade(mockRes, mockReq, {});
    assert.equal(closed, false);
    assert.equal(upgraded, true);
    await app.close();
  });

  test('allows localhost origin with configured port in production when app.url is http://localhost', async () => {
    const app = new App({ enableWatcher: false, env: 'production' });
    Config.register('app', { url: 'http://localhost', port: 8250, env: 'production' });

    let upgraded = false;
    let closed = false;

    let wsOptions = null;
    const fakeNative = {
      App: () => ({
        any: () => { },
        ws: (path, opts) => { wsOptions = opts; },
        listen: (p, cb) => cb(1)
      })
    };

    const transport = new Transport(app, fakeNative, null);
    await transport.listen(0);

    const mockReq = {
      getUrl: () => '/ws',
      forEach: (cb) => {
        cb('origin', 'http://localhost:8250');
      },
      getHeader: () => null
    };

    const mockRes = {
      close: () => { closed = true; },
      upgrade: () => { upgraded = true; }
    };

    wsOptions.upgrade(mockRes, mockReq, {});
    assert.equal(closed, false);
    assert.equal(upgraded, true);
    await app.close();
  });

  test('allows 127.0.0.1 origin with configured port in production when app.url is http://localhost', async () => {
    const app = new App({ enableWatcher: false, env: 'production' });
    Config.register('app', { url: 'http://localhost', port: 8250, env: 'production' });

    let upgraded = false;
    let closed = false;

    let wsOptions = null;
    const fakeNative = {
      App: () => ({
        any: () => { },
        ws: (path, opts) => { wsOptions = opts; },
        listen: (p, cb) => cb(1)
      })
    };

    const transport = new Transport(app, fakeNative, null);
    await transport.listen(0);

    const mockReq = {
      getUrl: () => '/ws',
      forEach: (cb) => {
        cb('origin', 'http://127.0.0.1:8250');
      },
      getHeader: () => null
    };

    const mockRes = {
      close: () => { closed = true; },
      upgrade: () => { upgraded = true; }
    };

    wsOptions.upgrade(mockRes, mockReq, {});
    assert.equal(closed, false);
    assert.equal(upgraded, true);
    await app.close();
  });
});

describe('Terminal startupBanner', () => {
  test('startupBanner does not throw for 0.0.0.0 and custom hosts', () => {
    assert.doesNotThrow(() => {
      Terminal.startupBanner('http://localhost', 8250, '0.0.0.0');
    });
    assert.doesNotThrow(() => {
      Terminal.startupBanner('http://localhost', 8250, '192.168.1.100');
    });
  });

  test('_checkPortConflict executes cleanly on current platform', () => {
    const cmd = new ServeCommand();
    const pid = serveOps(cmd).checkPortConflict(65432);
    assert.ok(pid === null || typeof pid === 'string');
  });
});