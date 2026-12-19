/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import Router from '../core/http/Router.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import Config from '../core/support/Config.js';

function createRealReqRes({ url = '/', method = 'GET', headers = {} } = {}) {
  const state = {
    statusCode: 200,
    headers: new Proxy({}, {
      get: (t, p) => typeof p === 'string' ? t[p.toLowerCase()] : t[p]
    }),
    body: null
  };
  const req = new Request({ url, method, headers }, null);
  const rawRes = {
    statusCode: 200,
    setHeader: (k, v) => { state.headers[String(k).toLowerCase()] = v; },
    writeHead: (code, hdrs = {}) => {
      state.statusCode = code;
      for (const [k, v] of Object.entries(hdrs)) state.headers[String(k).toLowerCase()] = v;
    },
    end: (b = '') => {
      state.statusCode = res.statusCode;
      state.body = Buffer.isBuffer(b) ? b.toString('utf8') : b;
    }
  };
  const res = new Response(rawRes, null, req);
  return { req, res, state };
}

function tokenFor(user, pass) {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
}

describe('basicAuth explicit overloads', () => {
  let router;

  beforeEach(() => {
    router = new Router(null, { env: 'test' });
  });

  it('treats a single function as a validator even when its parameter is named creds', async () => {
    const validator = async (creds) => creds === 'onlyuser';
    router.basicAuth(validator).get('/creds-protected', (req, res) => res.send('creds ok'));

    const valid = createRealReqRes({ url: '/creds-protected', headers: { authorization: tokenFor('onlyuser', 'anything') } });
    await router.route(valid.req, valid.res);
    assert.equal(valid.state.body, 'creds ok');

    const invalid = createRealReqRes({ url: '/creds-protected', headers: { authorization: tokenFor('other', 'anything') } });
    await router.route(invalid.req, invalid.res);
    assert.equal(invalid.res.statusCode, 401);

    const unauth = createRealReqRes({ url: '/creds-protected', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);
  });

  it('treats a zero parameter single function as a validator', async () => {
    const validator = async () => true;
    router.basicAuth(validator).get('/zero-protected', (req, res) => res.send('zero ok'));

    const valid = createRealReqRes({ url: '/zero-protected', headers: { authorization: tokenFor('any', 'any') } });
    await router.route(valid.req, valid.res);
    assert.equal(valid.state.body, 'zero ok');

    const unauth = createRealReqRes({ url: '/zero-protected', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);
  });

  it('does not execute a single function as a group callback at registration', async () => {
    let executed = false;
    router.basicAuth(() => {
      executed = true;
      router.get('/never-registered', (req, res) => res.send('never'));
    });

    assert.equal(executed, false);

    const probe = createRealReqRes({ url: '/never-registered', headers: {} });
    const matched = await router.route(probe.req, probe.res);
    assert.equal(matched, false);
  });

  it('supports a validator with a realm string and no group callback', async () => {
    const validator = async (user, pass) => user === 'realmuser' && pass === 'realmpass';
    router.basicAuth(validator, 'My Realm').get('/realm-protected', (req, res) => res.send('realm ok'));

    const unauth = createRealReqRes({ url: '/realm-protected', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);
    assert.equal(unauth.state.headers['WWW-Authenticate'], 'Basic realm="My Realm", charset="UTF-8"');

    const valid = createRealReqRes({ url: '/realm-protected', headers: { authorization: tokenFor('realmuser', 'realmpass') } });
    await router.route(valid.req, valid.res);
    assert.equal(valid.state.body, 'realm ok');
  });

  it('supports the group form with credentials and a trailing callback', async () => {
    router.basicAuth('admin', 'secret', (admin) => {
      admin.get('/group-creds', (req, res) => res.send('group creds ok'));
    });

    const valid = createRealReqRes({ url: '/group-creds', headers: { authorization: tokenFor('admin', 'secret') } });
    await router.route(valid.req, valid.res);
    assert.equal(valid.state.body, 'group creds ok');

    const unauth = createRealReqRes({ url: '/group-creds', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);
  });

  it('supports the group form with a validator and a trailing callback', async () => {
    const validator = async (user, pass) => user === 'mgr' && pass === 'pass';
    router.basicAuth(validator, (admin) => {
      admin.get('/group-validator', (req, res) => res.send('group validator ok'));
    });

    const valid = createRealReqRes({ url: '/group-validator', headers: { authorization: tokenFor('mgr', 'pass') } });
    await router.route(valid.req, valid.res);
    assert.equal(valid.state.body, 'group validator ok');

    const invalid = createRealReqRes({ url: '/group-validator', headers: { authorization: tokenFor('mgr', 'wrong') } });
    await router.route(invalid.req, invalid.res);
    assert.equal(invalid.res.statusCode, 401);
  });

  it('supports the group form with a validator realm and a trailing callback', async () => {
    const validator = async (user, pass) => user === 'admin' && pass === 'pass';
    router.basicAuth(validator, 'Validator Realm', (admin) => {
      admin.get('/group-validator-realm', (req, res) => res.send('group validator realm ok'));
    });

    const unauth = createRealReqRes({ url: '/group-validator-realm', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);
    assert.equal(unauth.state.headers['WWW-Authenticate'], 'Basic realm="Validator Realm", charset="UTF-8"');

    const valid = createRealReqRes({ url: '/group-validator-realm', headers: { authorization: tokenFor('admin', 'pass') } });
    await router.route(valid.req, valid.res);
    assert.equal(valid.state.body, 'group validator realm ok');
  });

  it('supports the group form with credentials realm and a trailing callback', async () => {
    router.basicAuth('admin', 'secret', 'Creds Realm', (admin) => {
      admin.get('/group-creds-realm', (req, res) => res.send('group creds realm ok'));
    });

    const unauth = createRealReqRes({ url: '/group-creds-realm', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);
    assert.equal(unauth.state.headers['WWW-Authenticate'], 'Basic realm="Creds Realm", charset="UTF-8"');

    const valid = createRealReqRes({ url: '/group-creds-realm', headers: { authorization: tokenFor('admin', 'secret') } });
    await router.route(valid.req, valid.res);
    assert.equal(valid.state.body, 'group creds realm ok');
  });

  it('falls back to the configured password for the username plus callback group form', async () => {
    const origGet = Config.get;
    Config.get = (key, def) => {
      if (key === 'auth.basic') return { password: 'cfgpass' };
      return origGet.call(Config, key, def);
    };

    try {
      router.basicAuth('onlyuser', (admin) => {
        admin.get('/user-only-group', (req, res) => res.send('user only ok'));
      });

      const configured = createRealReqRes({ url: '/user-only-group', headers: { authorization: tokenFor('onlyuser', 'cfgpass') } });
      await router.route(configured.req, configured.res);
      assert.equal(configured.state.body, 'user only ok');

      const literalNull = createRealReqRes({ url: '/user-only-group', headers: { authorization: tokenFor('onlyuser', 'null') } });
      await router.route(literalNull.req, literalNull.res);
      assert.equal(literalNull.res.statusCode, 401);
    } finally {
      Config.get = origGet;
    }
  });

  it('falls back to the configured password for an options object with a null pass', async () => {
    const origGet = Config.get;
    Config.get = (key, def) => {
      if (key === 'auth.basic') return { password: 'cfgpass' };
      return origGet.call(Config, key, def);
    };

    try {
      router.basicAuth({ user: 'objuser', pass: null }, (admin) => {
        admin.get('/obj-group', (req, res) => res.send('obj ok'));
      });

      const configured = createRealReqRes({ url: '/obj-group', headers: { authorization: tokenFor('objuser', 'cfgpass') } });
      await router.route(configured.req, configured.res);
      assert.equal(configured.state.body, 'obj ok');

      const literalNull = createRealReqRes({ url: '/obj-group', headers: { authorization: tokenFor('objuser', 'null') } });
      await router.route(literalNull.req, literalNull.res);
      assert.equal(literalNull.res.statusCode, 401);
    } finally {
      Config.get = origGet;
    }
  });

  it('falls back to the configured password for long-key and non group null password forms', async () => {
    const origGet = Config.get;
    Config.get = (key, def) => {
      if (key === 'auth.basic') return { password: 'cfgpass' };
      return origGet.call(Config, key, def);
    };

    try {
      router.basicAuth({ user: 'guser', password: null }, (admin) => {
        admin.get('/group-long-key', (req, res) => res.send('group long ok'));
      });
      router.basicAuth({ user: 'nuser', password: null }).get('/chain-long-key', (req, res) => res.send('chain long ok'));
      router.basicAuth({ user: 'suser', pass: null }).get('/chain-short-key', (req, res) => res.send('chain short ok'));
      router.get('/route-long-key', (req, res) => res.send('route long ok')).basicAuth({ user: 'ruser', pass: null });

      const cases = [
        ['/group-long-key', 'guser', 'group long ok'],
        ['/chain-long-key', 'nuser', 'chain long ok'],
        ['/chain-short-key', 'suser', 'chain short ok'],
        ['/route-long-key', 'ruser', 'route long ok']
      ];

      for (const [url, user, body] of cases) {
        const configured = createRealReqRes({ url, headers: { authorization: tokenFor(user, 'cfgpass') } });
        await router.route(configured.req, configured.res);
        assert.equal(configured.state.body, body, `${url} must accept the configured password`);

        const literalNull = createRealReqRes({ url, headers: { authorization: tokenFor(user, 'null') } });
        await router.route(literalNull.req, literalNull.res);
        assert.equal(literalNull.res.statusCode, 401, `${url} must reject the literal string null`);
      }
    } finally {
      Config.get = origGet;
    }
  });

  it('supports the explicit default-auth group form with a leading true', async () => {
    let executed = false;
    router.basicAuth(true, (admin) => {
      executed = true;
      admin.get('/group-default', (req, res) => res.send('group default ok'));
    });

    assert.equal(executed, true);

    const unauth = createRealReqRes({ url: '/group-default', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);
  });
});
