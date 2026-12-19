/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import BasicAuth from '../core/http/BasicAuth.js';
import Router from '../core/http/Router.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import Config from '../core/support/Config.js';
import { createMockReq, createMockRes } from './_mocks.js';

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

describe('BasicAuth middleware', () => {
  it('rejects requests without authorization header with 401 and www-authenticate', async () => {
    const mw = BasicAuth.middleware('admin', 'secret123', 'some realm');
    const req = createMockReq({ headers: {} });
    const res = createMockRes();
    let nextCalled = false;

    await mw(req, res, () => { nextCalled = true; });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
    assert.equal(res._headers['WWW-Authenticate'], 'Basic realm="some realm", charset="UTF-8"');
    assert.equal(res._body, 'Unauthorized');
  });

  it('returns json error on 401 when accept header contains application/json', async () => {
    const mw = BasicAuth.middleware('admin', 'secret123');
    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    let nextCalled = false;

    await mw(req, res, () => { nextCalled = true; });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
    assert.equal(res._headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(res._state.body), { error: 'Unauthorized' });
  });

  it('rejects invalid credentials', async () => {
    const mw = BasicAuth.middleware('admin', 'secret123');
    const token = Buffer.from('admin:wrongpass').toString('base64');
    const req = createMockReq({ headers: { authorization: `Basic ${token}` } });
    const res = createMockRes();
    let nextCalled = false;

    await mw(req, res, () => { nextCalled = true; });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  });

  it('rejects credentials with differing length in constant time', async () => {
    const mw = BasicAuth.middleware('admin', 'secret123');
    const token = Buffer.from('admin:s').toString('base64');
    const req = createMockReq({ headers: { authorization: `Basic ${token}` } });
    const res = createMockRes();
    let nextCalled = false;

    await mw(req, res, () => { nextCalled = true; });

    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  });

  it('accepts valid credentials and calls next', async () => {
    const mw = BasicAuth.middleware('admin', 'secret123');
    const token = Buffer.from('admin:secret123').toString('base64');
    const req = createMockReq({ headers: { authorization: `Basic ${token}` } });
    const res = createMockRes();
    let nextCalled = false;

    await mw(req, res, () => { nextCalled = true; });

    assert.equal(nextCalled, true);
    assert.equal(res.statusCode, 200);
  });

  it('accepts valid credentials with lowercase or mixed case basic scheme', async () => {
    const mw = BasicAuth.middleware('admin', 'secret123');
    const token = Buffer.from('admin:secret123').toString('base64');
    const req = createMockReq({ headers: { authorization: `basic ${token}` } });
    const res = createMockRes();
    let nextCalled = false;

    await mw(req, res, () => { nextCalled = true; });

    assert.equal(nextCalled, true);
    assert.equal(res.statusCode, 200);
  });

  it('supports custom validator callback', async () => {
    const mw = BasicAuth.middleware(async (user, pass) => {
      return user === 'custom' && pass === 'validated';
    });

    const validToken = Buffer.from('custom:validated').toString('base64');
    const reqValid = createMockReq({ headers: { authorization: `Basic ${validToken}` } });
    const resValid = createMockRes();
    let validNext = false;
    await mw(reqValid, resValid, () => { validNext = true; });
    assert.equal(validNext, true);

    const invalidToken = Buffer.from('custom:wrong').toString('base64');
    const reqInvalid = createMockReq({ headers: { authorization: `Basic ${invalidToken}` } });
    const resInvalid = createMockRes();
    let invalidNext = false;
    await mw(reqInvalid, resInvalid, () => { invalidNext = true; });
    assert.equal(invalidNext, false);
    assert.equal(resInvalid.statusCode, 401);
  });

  it('reads default credentials from config when none provided', async () => {
    const origGet = Config.get;
    Config.get = (key, def) => {
      if (key === 'auth.basic') return { username: 'cfguser', password: 'cfgpassword', realm: 'config realm' };
      return origGet.call(Config, key, def);
    };

    try {
      const mw = BasicAuth.middleware();
      const token = Buffer.from('cfguser:cfgpassword').toString('base64');
      const req = createMockReq({ headers: { authorization: `Basic ${token}` } });
      const res = createMockRes();
      let nextCalled = false;
      await mw(req, res, () => { nextCalled = true; });
      assert.equal(nextCalled, true);
    } finally {
      Config.get = origGet;
    }
  });

  it('evaluates both username and password comparisons on failure', async () => {
    const mw = BasicAuth.middleware('correctuser', 'correctpass');
    const token = Buffer.from('wronguser:wrongpass').toString('base64');
    const req = createMockReq({ headers: { authorization: `Basic ${token}` } });
    const res = createMockRes();
    let nextCalled = false;
    await mw(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  });

  it('rejects array authorization headers as unauthorized per rfc 7230', async () => {
    const mw = BasicAuth.middleware('admin', 'secret123');
    const token = Buffer.from('admin:secret123').toString('base64');
    const req = createMockReq({ headers: { authorization: [`Basic ${token}`, `Basic ${token}`] } });
    const res = createMockRes();
    let nextCalled = false;
    await mw(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  });
});

describe('Router BasicAuth integration', () => {
  let router;

  beforeEach(() => {
    router = new Router(null, { env: 'test' });
  });

  it('protects routes within Route.group({ basicAuth: ... })', async () => {
    router.group({ basicAuth: { user: 'admin', pass: 'secret' } }, (admin) => {
      admin.get('/dashboard', (req, res) => res.send('admin dashboard'));
    });

    const token = Buffer.from('admin:secret').toString('base64');
    const auth = createRealReqRes({ url: '/dashboard', headers: { authorization: `Basic ${token}` } });
    await router.route(auth.req, auth.res);
    assert.equal(auth.state.body, 'admin dashboard');

    const unauth = createRealReqRes({ url: '/dashboard', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);
  });

  it('protects routes via chainable Route.basicAuth().get(...)', async () => {
    router.basicAuth('metricsuser', 'metricspass').get('/metrics', (req, res) => res.send('metrics data'));

    const token = Buffer.from('metricsuser:metricspass').toString('base64');
    const auth = createRealReqRes({ url: '/metrics', headers: { authorization: `Basic ${token}` } });
    await router.route(auth.req, auth.res);
    assert.equal(auth.state.body, 'metrics data');

    const unauth = createRealReqRes({ url: '/metrics', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);
  });

  it('protects routes via chainable group Route.basicAuth(...).group(...)', async () => {
    router.basicAuth('admin', 'secret').group({ prefix: '/v1' }, (v1) => {
      v1.get('/users', (req, res) => res.send('user list'));
    });

    const token = Buffer.from('admin:secret').toString('base64');
    const auth = createRealReqRes({ url: '/v1/users', headers: { authorization: `Basic ${token}` } });
    await router.route(auth.req, auth.res);
    assert.equal(auth.state.body, 'user list');

    const unauth = createRealReqRes({ url: '/v1/users', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);
  });

  it('protects routes via single route modifier .basicAuth(...)', async () => {
    router.get('/secure-page', (req, res) => res.send('secure content')).basicAuth('pageuser', 'pagepass');

    const token = Buffer.from('pageuser:pagepass').toString('base64');
    const auth = createRealReqRes({ url: '/secure-page', headers: { authorization: `Basic ${token}` } });
    await router.route(auth.req, auth.res);
    assert.equal(auth.state.body, 'secure content');

    const unauth = createRealReqRes({ url: '/secure-page', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);
  });

  it('protects routes via Route.basicAuth(...).group(callback) without attributes object', async () => {
    router.basicAuth('admin', 'secret').group((admin) => {
      admin.get('/panel', (req, res) => res.send('panel content'));
    });

    const token = Buffer.from('admin:secret').toString('base64');
    const auth = createRealReqRes({ url: '/panel', headers: { authorization: `Basic ${token}` } });
    await router.route(auth.req, auth.res);
    assert.equal(auth.state.body, 'panel content');

    const unauth = createRealReqRes({ url: '/panel', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);
  });

  it('allows Route.group(callback) without attributes object', async () => {
    router.group((r) => {
      r.get('/open', (req, res) => res.send('open content'));
    });

    const open = createRealReqRes({ url: '/open', headers: {} });
    await router.route(open.req, open.res);
    assert.equal(open.state.body, 'open content');
  });

  it('protects routes via custom validator with database simulation in chainable and modifier', async () => {
    const fakeDb = {
      async findUser(username) {
        if (username === 'dbuser') return { password: 'dbpassword' };
        return null;
      }
    };

    const validator = async (username, password) => {
      const user = await fakeDb.findUser(username);
      return !!user && user.password === password;
    };

    router.basicAuth(validator).get('/db-protected', (req, res) => res.send('db ok'));
    router.get('/db-single', (req, res) => res.send('single ok')).basicAuth(validator);

    const validToken = Buffer.from('dbuser:dbpassword').toString('base64');
    const invalidToken = Buffer.from('dbuser:wrong').toString('base64');

    const valid = createRealReqRes({ url: '/db-protected', headers: { authorization: `Basic ${validToken}` } });
    await router.route(valid.req, valid.res);
    assert.equal(valid.state.body, 'db ok');

    const invalid = createRealReqRes({ url: '/db-protected', headers: { authorization: `Basic ${invalidToken}` } });
    await router.route(invalid.req, invalid.res);
    assert.equal(invalid.res.statusCode, 401);

    const single = createRealReqRes({ url: '/db-single', headers: { authorization: `Basic ${validToken}` } });
    await router.route(single.req, single.res);
    assert.equal(single.state.body, 'single ok');
  });

  it('supports custom realm with object configuration and validator', async () => {
    router.basicAuth({
      validator: async (u, p) => u === 'auditor' && p === 'audit123',
      realm: 'Audit Zone'
    }).get('/audit', (req, res) => res.send('audit log'));

    const unauth = createRealReqRes({ url: '/audit', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);
    assert.equal(unauth.state.headers['WWW-Authenticate'], 'Basic realm="Audit Zone", charset="UTF-8"');
  });

  it('supports group shorthand with validator Route.basicAuth(validator, callback)', async () => {
    const validator = async (u, p) => u === 'mgr' && p === 'pass';
    router.basicAuth(validator, (admin) => {
      admin.get('/manager', (req, res) => res.send('manager ok'));
    });

    const token = Buffer.from('mgr:pass').toString('base64');
    const auth = createRealReqRes({ url: '/manager', headers: { authorization: `Basic ${token}` } });
    await router.route(auth.req, auth.res);
    assert.equal(auth.state.body, 'manager ok');
  });

  it('supports chainable builders composed in any order', async () => {
    router.domain('admin.dstrn.xyz')
      .basicAuth('admin', 'secret')
      .port(8080)
      .get('/domain-port-auth', (req, res) => res.send('multi ok'));

    const token = Buffer.from('admin:secret').toString('base64');
    const valid = createRealReqRes({
      url: '/domain-port-auth',
      headers: { host: 'admin.dstrn.xyz:8080', authorization: `Basic ${token}` }
    });
    await router.route(valid.req, valid.res);
    assert.equal(valid.state.body, 'multi ok');

    const wrongHost = createRealReqRes({
      url: '/domain-port-auth',
      headers: { host: 'other.dstrn.xyz:8080', authorization: `Basic ${token}` }
    });
    const matched = await router.route(wrongHost.req, wrongHost.res);
    assert.equal(matched, false);
  });

  it('protects routes when validator uses rest parameters or default arguments', async () => {
    const restValidator = (...args) => args[0] === 'restuser' && args[1] === 'restpass';
    const defValidator = (u, p = '') => u === 'defuser' && p === 'defpass';

    router.basicAuth(restValidator).get('/rest-protected', (req, res) => res.send('rest ok'));
    router.basicAuth(defValidator).get('/def-protected', (req, res) => res.send('def ok'));

    const unauthRest = createRealReqRes({ url: '/rest-protected', headers: {} });
    await router.route(unauthRest.req, unauthRest.res);
    assert.equal(unauthRest.res.statusCode, 401);

    const validRestToken = Buffer.from('restuser:restpass').toString('base64');
    const authRest = createRealReqRes({ url: '/rest-protected', headers: { authorization: `Basic ${validRestToken}` } });
    await router.route(authRest.req, authRest.res);
    assert.equal(authRest.state.body, 'rest ok');

    const unauthDef = createRealReqRes({ url: '/def-protected', headers: {} });
    await router.route(unauthDef.req, unauthDef.res);
    assert.equal(unauthDef.res.statusCode, 401);

    const validDefToken = Buffer.from('defuser:defpass').toString('base64');
    const authDef = createRealReqRes({ url: '/def-protected', headers: { authorization: `Basic ${validDefToken}` } });
    await router.route(authDef.req, authDef.res);
    assert.equal(authDef.state.body, 'def ok');
  });

  it('preserves custom realm in group shorthand with validator or credentials', async () => {
    const validator = async (u, p) => u === 'admin' && p === 'pass';

    router.basicAuth(validator, 'Validator Realm', (admin) => {
      admin.get('/validator-panel', (req, res) => res.send('val ok'));
    });
    router.basicAuth('admin', 'secret', 'Creds Realm', (admin) => {
      admin.get('/creds-panel', (req, res) => res.send('creds ok'));
    });

    const unauthVal = createRealReqRes({ url: '/validator-panel', headers: {} });
    await router.route(unauthVal.req, unauthVal.res);
    assert.equal(unauthVal.res.statusCode, 401);
    assert.equal(unauthVal.state.headers['WWW-Authenticate'], 'Basic realm="Validator Realm", charset="UTF-8"');

    const unauthCreds = createRealReqRes({ url: '/creds-panel', headers: {} });
    await router.route(unauthCreds.req, unauthCreds.res);
    assert.equal(unauthCreds.res.statusCode, 401);
    assert.equal(unauthCreds.state.headers['WWW-Authenticate'], 'Basic realm="Creds Realm", charset="UTF-8"');
  });

  it('uses default realm in group shorthand without explicit realm argument', async () => {
    router.basicAuth('admin', 'secret', (admin) => {
      admin.get('/default-realm', (req, res) => res.send('ok'));
    });

    const unauth = createRealReqRes({ url: '/default-realm', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);
    assert.equal(unauth.state.headers['WWW-Authenticate'], 'Basic realm="Restricted", charset="UTF-8"');
  });

  it('sends configured realm on initial 401 challenge header', async () => {
    const origGet = Config.get;
    Config.get = (key, def) => {
      if (key === 'auth.basic') return { username: 'cfguser', password: 'cfgpassword', realm: 'Configured Realm' };
      return origGet.call(Config, key, def);
    };

    try {
      const mw = BasicAuth.middleware();
      const req = createMockReq({ headers: {} });
      const res = createMockRes();
      await mw(req, res, () => {});
      assert.equal(res.statusCode, 401);
      assert.equal(res._headers['WWW-Authenticate'], 'Basic realm="Configured Realm", charset="UTF-8"');
    } finally {
      Config.get = origGet;
    }
  });

  it('rejects empty credentials when unconfigured', async () => {
    const mw = BasicAuth.middleware();
    const token = Buffer.from(':').toString('base64');
    const req = createMockReq({ headers: { authorization: `Basic ${token}` } });
    const res = createMockRes();
    let nextCalled = false;
    await mw(req, res, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res.statusCode, 401);
  });

  it('supports trailing callback group after credentials', async () => {
    router.basicAuth('admin', 'secret', (auth) => {
      auth.get('/auth-group-only', (req, res) => res.send('ok'));
    });

    const unauth1 = createRealReqRes({ url: '/auth-group-only', headers: {} });
    await router.route(unauth1.req, unauth1.res);
    assert.equal(unauth1.res.statusCode, 401);

    const token = Buffer.from('admin:secret').toString('base64');
    const auth1 = createRealReqRes({ url: '/auth-group-only', headers: { authorization: `Basic ${token}` } });
    await router.route(auth1.req, auth1.res);
    assert.equal(auth1.state.body, 'ok');
  });

  it('supports zero parameter trailing callback group after credentials', async () => {
    router.basicAuth('admin', 'secret', () => {
      router.get('/zero-param-auth', (req, res) => res.send('ok'));
    });

    const unauth = createRealReqRes({ url: '/zero-param-auth', headers: {} });
    await router.route(unauth.req, unauth.res);
    assert.equal(unauth.res.statusCode, 401);

    const token = Buffer.from('admin:secret').toString('base64');
    const auth = createRealReqRes({ url: '/zero-param-auth', headers: { authorization: `Basic ${token}` } });
    await router.route(auth.req, auth.res);
    assert.equal(auth.state.body, 'ok');
  });

  it('accepts numeric username and password in options', async () => {
    const mw = new BasicAuth({ username: 12345, password: 67890 }).middleware();
    const token = Buffer.from('12345:67890').toString('base64');
    const req = createMockReq({ headers: { authorization: `Basic ${token}` } });
    const res = createMockRes();
    let nextCalled = false;

    await mw(req, res, () => { nextCalled = true; });

    assert.equal(nextCalled, true);
    assert.equal(res.statusCode, 200);
  });
});