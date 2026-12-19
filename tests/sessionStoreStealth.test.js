/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import SessionStore from '../core/session/SessionStore.js';
import App from '../core/App.js';
import Config from '../core/support/Config.js';
import { appBridge, reqBridge } from './_internals.js';

describe('SessionStore (stealth driver)', () => {
  let store;

  beforeEach(() => {
    Config.register('app', { key: 'test-stealth-store-key-32-chars!' });
    store = new SessionStore({ sessionDriver: 'stealth', db: null, logger: null, env: 'production' });
  });

  it('create returns an encrypted blob usable by find', async () => {
    const blob = await store.create({ user: 'Satou' });
    assert.equal(typeof blob, 'string');
    assert.ok(blob.includes(':'), 'blob should be iv:authTag:ciphertext');
    const data = await store.find(blob);
    assert.equal(data.user, 'Satou');
  });

  it('create blobs are unique per call', async () => {
    const a = await store.create({ n: 1 });
    const b = await store.create({ n: 2 });
    assert.notEqual(a, b);
  });

  it('find rejects the raw random id that create would have returned before the fix', async () => {
    await store.create({ user: 'Satou' });
    const fakeRandomId = '0123456789abcdef0123456789abcdef';
    const data = await store.find(fakeRandomId);
    assert.equal(data, null);
  });

  it('preserves lifetime expiration across subsequent non explicit updates', async () => {
    const lifetimeTtl = 10 * 365 * 24 * 60 * 60 * 1000;
    const initialBlob = await store.set(null, { user_id: 42 }, lifetimeTtl);
    assert.equal(typeof initialBlob, 'string');

    const decrypted1 = await store.find(initialBlob);
    assert.equal(decrypted1.user_id, 42);
    assert.ok(decrypted1._exp > Date.now() + 9 * 365 * 24 * 60 * 60 * 1000);
    const originalExp = decrypted1._exp;
    const originalSid = decrypted1._sid;
    assert.ok(originalSid, 'must assign stable _sid');

    decrypted1.theme = 'dark';
    const updatedBlob = await store.set(initialBlob, decrypted1, null);
    const decrypted2 = await store.find(updatedBlob);
    assert.equal(decrypted2.user_id, 42);
    assert.equal(decrypted2.theme, 'dark');
    assert.equal(decrypted2._exp, originalExp, 'must preserve original lifetime expiry');
    assert.equal(decrypted2._sid, originalSid, 'must preserve stable _sid');
  });

  it('maintains lifetime cookie options through Request session helper cycle', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    let cookieCalls = [];
    const mockRes = {
      cookie: (name, val, opts) => {
        cookieCalls.push({ name, val, opts });
      }
    };
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const req1 = new Request({ method: 'POST', url: '/login', headers: {} }, mockApp);
    req1.res = mockRes;

    await req1.session.permanent({ user_id: 101, role: 'admin' });
    assert.ok(cookieCalls.length > 0);
    const lastCall1 = cookieCalls.at(-1);
    assert.equal(lastCall1.name, 'dstrnid');
    assert.ok(lastCall1.opts.expires instanceof Date);
    assert.ok(lastCall1.opts.expires.getTime() > Date.now() + 9 * 365 * 24 * 60 * 60 * 1000);

    const savedBlob = lastCall1.val;
    cookieCalls = [];

    const req2 = new Request({
      method: 'GET',
      url: '/home',
      headers: { cookie: `dstrnid=${savedBlob}` }
    }, mockApp);
    req2.res = mockRes;

    const sessionData = await req2.session.get();
    assert.equal(sessionData.user_id, 101);
    assert.equal(sessionData.role, 'admin');

    await req2.session.set('_previous', '/home');
    assert.ok(cookieCalls.length > 0);
    const lastCall2 = cookieCalls.at(-1);
    assert.ok(lastCall2.opts.expires instanceof Date, 'must preserve expires date on subsequent writes');
    assert.ok(lastCall2.opts.expires.getTime() > Date.now() + 9 * 365 * 24 * 60 * 60 * 1000);

    const dataAfterNav = await store.find(lastCall2.val);
    assert.equal(dataAfterNav.user_id, 101);
    assert.equal(dataAfterNav._previous, '/home');
    assert.ok(dataAfterNav._exp > Date.now() + 9 * 365 * 24 * 60 * 60 * 1000);
  });

  it('rotates session id on regenerate for standard sessions and preserves for permanent sessions', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    let cookieCalls = [];
    const mockRes = {
      cookie: (name, val, opts) => {
        cookieCalls.push({ name, val, opts });
      }
    };
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const reqStandard = new Request({ method: 'POST', url: '/login', headers: {} }, mockApp);
    reqStandard.res = mockRes;
    await reqStandard.session.put('user_id', 200);
    const initialBlob = cookieCalls.at(-1).val;
    const initialData = await store.find(initialBlob);
    const initialSid = initialData._sid;
    assert.ok(initialSid);

    cookieCalls = [];
    const reqRegen = new Request({
      method: 'POST',
      url: '/refresh',
      headers: { cookie: `dstrnid=${initialBlob}` }
    }, mockApp);
    reqRegen.res = mockRes;
    await reqRegen.session.regenerate(true);
    const newBlob = cookieCalls.at(-1).val;
    const newData = await store.find(newBlob);
    assert.equal(newData.user_id, 200);
    assert.notEqual(newData._sid, initialSid, 'must rotate _sid for standard sessions');

    cookieCalls = [];
    const reqPerm = new Request({ method: 'POST', url: '/perm-login', headers: {} }, mockApp);
    reqPerm.res = mockRes;
    await reqPerm.session.permanent({ user_id: 300 });
    const permBlob = cookieCalls.at(-1).val;
    const permData = await store.find(permBlob);
    const permSid = permData._sid;
    assert.ok(permSid);

    cookieCalls = [];
    const reqPermRegen = new Request({
      method: 'POST',
      url: '/perm-refresh',
      headers: { cookie: `dstrnid=${permBlob}` }
    }, mockApp);
    reqPermRegen.res = mockRes;
    await reqPermRegen.session.regenerate(true);
    const permNewBlob = cookieCalls.at(-1).val;
    const permNewData = await store.find(permNewBlob);
    assert.equal(permNewData.user_id, 300);
    assert.notEqual(permNewData._sid, permSid, 'must rotate _sid for permanent sessions');
  });

  it('flash stores flash messages and updates cookie', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    let cookieCalls = [];
    const mockRes = {
      cookie: (name, val, opts) => {
        cookieCalls.push({ name, val, opts });
      }
    };
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const req = new Request({ method: 'POST', url: '/submit', headers: {} }, mockApp);
    req.res = mockRes;

    await req.session.flash('status', 'success');
    assert.ok(cookieCalls.length > 0);

    const blob = cookieCalls.at(-1).val;
    const data = await store.find(blob);
    assert.deepEqual(data._flash, { status: 'success' });
  });

  it('forget removes specific key and updates cookie blob', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    let cookieCalls = [];
    const mockRes = {
      cookie: (name, val, opts) => {
        cookieCalls.push({ name, val, opts });
      }
    };
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const req1 = new Request({ method: 'POST', url: '/init', headers: {} }, mockApp);
    req1.res = mockRes;
    await req1.session.put({ a: 'keep', b: 'remove' });

    const blob1 = cookieCalls.at(-1).val;
    cookieCalls = [];

    const req2 = new Request({ method: 'POST', url: '/forget', headers: { cookie: `dstrnid=${blob1}` } }, mockApp);
    req2.res = mockRes;

    await req2.session.forget('b');
    assert.ok(cookieCalls.length > 0);

    const blob2 = cookieCalls.at(-1).val;
    const data = await store.find(blob2);
    assert.equal(data.a, 'keep');
    assert.equal(data.b, undefined);
  });

  it('forget without arguments wipes session and resets sid', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const req = new Request({ method: 'POST', url: '/init', headers: {} }, mockApp);
    req.res = { cookie: () => {} };
    await req.session.put({ user: 'satou' });

    const result = await req.session.forget();
    assert.equal(result, true);
    assert.equal(await req.session.get('user'), undefined);
    assert.deepEqual(await req.session.all(), {});
  });

  it('has, get with fallback, and all work correctly', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const req = new Request({ method: 'GET', url: '/', headers: {} }, mockApp);
    req.res = { cookie: () => {} };

    assert.equal(await req.session.has('count'), false);
    assert.equal(await req.session.get('count', 0), 0);

    await req.session.put('count', 10);
    assert.equal(await req.session.has('count'), true);
    assert.equal(await req.session.get('count'), 10);

    const all = await req.session.all();
    assert.equal(all.count, 10);
  });

  it('put ignores prototype pollution keys', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const req = new Request({ method: 'POST', url: '/', headers: {} }, mockApp);
    req.res = { cookie: () => {} };

    await req.session.put({
      __proto__: { polluted: true },
      constructor: { hacked: true },
      prototype: { evil: true },
      safe: 'value'
    });

    const data = await req.session.get();
    assert.equal(data.safe, 'value');
    assert.equal(Object.prototype.polluted, undefined);
  });

  it('put ignores internal framework keys _sid and _exp', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const req = new Request({ method: 'POST', url: '/', headers: {} }, mockApp);
    req.res = { cookie: () => {} };

    await req.session.put({
      _sid: 'tampered_sid',
      _exp: 999999,
      role: 'admin'
    });

    const data = await req.session.get();
    assert.equal(data.role, 'admin');
    assert.notEqual(data._sid, 'tampered_sid');

    await req.session.put('_sid', 'direct_tamper');
    assert.notEqual(await req.session.get('_sid'), 'direct_tamper');
  });

  it('sets secure cookie flag based on environment', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    let localOpts = null;
    let prodOpts = null;

    const localApp = { sessionDriver: 'stealth', sessionCookieName: 'sid', sessionStore: store, env: 'local' };
    const prodApp = { sessionDriver: 'stealth', sessionCookieName: 'sid', sessionStore: store, env: 'production' };

    const reqLocal = new Request({ method: 'POST', url: '/', headers: {} }, localApp);
    reqLocal.res = { cookie: (n, v, opts) => { localOpts = opts; } };
    await reqLocal.session.put('k', 'v');
    assert.equal(localOpts.secure, false);

    const reqProd = new Request({ method: 'POST', url: '/', headers: {} }, prodApp);
    reqProd.res = { cookie: (n, v, opts) => { prodOpts = opts; } };
    await reqProd.session.put('k', 'v');
    assert.equal(prodOpts.secure, true);
  });

  it('handles invalid or corrupted cookie gracefully by returning empty session', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const req = new Request({
      method: 'GET',
      url: '/test',
      headers: { cookie: 'dstrnid=corrupted:invalid:payload' }
    }, mockApp);
    req.res = { cookie: () => {} };

    const data = await req.session.get();
    assert.deepEqual(data, {});
    assert.equal(await req.session.get('user'), undefined);
  });

  it('Session facade in RequestContext works with stealth session driver', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    const { default: RequestContext } = await import('../core/http/RequestContext.js');
    const { Session } = await import('../core/support/Helpers.js');

    let cookies = [];
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const req = new Request({ method: 'POST', url: '/facade', headers: {} }, mockApp);
    req.res = { cookie: (n, v, opts) => { cookies.push({ n, v, opts }); } };

    await RequestContext.run(req, async () => {
      await Session.put('account', { id: 7 });
      assert.equal(await Session.has('account'), true);
      const acc = await Session.get('account');
      assert.equal(acc.id, 7);

      await Session.flash('alert', 'done');
      assert.ok(cookies.length > 0);

      const latestBlob = cookies.at(-1).v;
      const decrypted = await store.find(latestBlob);
      assert.equal(decrypted.account.id, 7);
      assert.equal(decrypted._flash.alert, 'done');
    });
  });

  it('multi request session lifecycle in stealth mode', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    let cookies = [];
    const mockRes = {
      cookie: (name, val, opts) => {
        cookies.push({ name, val, opts });
      }
    };
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const req1 = new Request({ method: 'POST', url: '/login', headers: {} }, mockApp);
    req1.res = mockRes;
    await req1.session.put('user', 'aoi');
    await req1.session.put('role', 'member');
    const cookie1 = cookies.at(-1).val;

    cookies = [];
    const req2 = new Request({ method: 'GET', url: '/dashboard', headers: { cookie: `dstrnid=${cookie1}` } }, mockApp);
    req2.res = mockRes;
    assert.equal(await req2.session.get('user'), 'aoi');
    assert.equal(await req2.session.get('role'), 'member');
    await req2.session.put('theme', 'dark');
    const cookie2 = cookies.at(-1).val;

    cookies = [];
    const req3 = new Request({ method: 'POST', url: '/update', headers: { cookie: `dstrnid=${cookie2}` } }, mockApp);
    req3.res = mockRes;
    await req3.session.forget('theme');
    const cookie3 = cookies.at(-1).val;

    const finalData = await store.find(cookie3);
    assert.equal(finalData.user, 'aoi');
    assert.equal(finalData.role, 'member');
    assert.equal(finalData.theme, undefined);
  });

  it('permanent supports key value arguments and preserves expiration across writes', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    let cookies = [];
    const mockRes = {
      cookie: (name, val, opts) => {
        cookies.push({ name, val, opts });
      }
    };
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const req1 = new Request({ method: 'POST', url: '/perm-kv', headers: {} }, mockApp);
    req1.res = mockRes;
    await req1.session.permanent('user_id', 999);
    assert.ok(cookies.length > 0);
    const lastCall1 = cookies.at(-1);
    assert.ok(lastCall1.opts.expires.getTime() > Date.now() + 9 * 365 * 24 * 60 * 60 * 1000);

    const savedBlob = lastCall1.val;
    const data1 = await store.find(savedBlob);
    assert.equal(data1.user_id, 999);
    assert.ok(data1._exp > Date.now() + 9 * 365 * 24 * 60 * 60 * 1000);

    cookies = [];
    const req2 = new Request({ method: 'GET', url: '/subsequent', headers: { cookie: `dstrnid=${savedBlob}` } }, mockApp);
    req2.res = mockRes;
    await req2.session.set('device_name', 'laptop');
    const lastCall2 = cookies.at(-1);
    assert.ok(lastCall2.opts.expires.getTime() > Date.now() + 9 * 365 * 24 * 60 * 60 * 1000);

    const data2 = await store.find(lastCall2.val);
    assert.equal(data2.user_id, 999);
    assert.equal(data2.device_name, 'laptop');
    assert.ok(data2._exp > Date.now() + 9 * 365 * 24 * 60 * 60 * 1000);
  });

  it('forget without arguments expires cookie in browser in stealth mode', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    let cookies = [];
    const mockRes = {
      cookie: (name, val, opts) => {
        cookies.push({ name, val, opts });
      }
    };
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const req = new Request({ method: 'POST', url: '/logout', headers: { cookie: 'dstrnid=any' } }, mockApp);
    req.res = mockRes;
    await req.session.forget();
    assert.ok(cookies.length > 0);
    const lastCall = cookies.at(-1);
    assert.equal(lastCall.name, 'dstrnid');
    assert.equal(lastCall.val, '');
    assert.equal(lastCall.opts.expires.getTime(), 0);
  });

  it('flushDirty persists dirty session and sets stealth cookie', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    let cookies = [];
    const mockRes = {
      cookie: (name, val, opts) => {
        cookies.push({ name, val, opts });
      }
    };
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const req = new Request({ method: 'POST', url: '/flush-test', headers: {} }, mockApp);
    req.res = mockRes;
    reqBridge.ensureCold(req).sessionData = { dirtyKey: 'dirtyVal' };
    reqBridge.ensureCold(req).sessionDirty = true;
    await req.session.flushDirty();

    assert.ok(cookies.length > 0);
    const lastCall = cookies.at(-1);
    const data = await store.find(lastCall.val);
    assert.equal(data.dirtyKey, 'dirtyVal');
  });

  it('Auth.login with permanent flag survives server restart simulation and shield challenges', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    const { default: RequestContext } = await import('../core/http/RequestContext.js');
    const { Auth, Session } = await import('../core/support/Helpers.js');
    const { default: ShieldGuard } = await import('../core/http/ShieldGuard.js');

    let cookies = [];
    const mockRes = {
      cookie: (name, val, opts) => {
        cookies.push({ name, val, opts });
      }
    };
    let mockApp = new App({ enableWatcher: false, enableQueue: false, env: 'production', sessionDriver: 'stealth', sessionCookieName: 'dstrnid' });
    appBridge.setSessionStore(mockApp, store);
    mockApp.resolveAuthUser = async (id) => ({ id, username: 'testuser' });
    const resolver = appBridge.getAuthResolver(mockApp);
    resolver.defaultGuard = 'web';
    resolver.guards = { web: { model: 'User', sessionKey: 'userId' } };
    resolver.resolveUserForGuard = async (guardName, id) => mockApp.resolveAuthUser(id);

    let loginCookie = null;
    try {
      const loginReq = new Request({ method: 'POST', url: '/login', headers: {} }, mockApp);
      loginReq.res = mockRes;

      await RequestContext.run(loginReq, async () => {
        await Auth.login({ id: 42, username: 'testuser' }, { currentDevice: { id: 1, name: 'phone' } }, true);
      });

      assert.ok(cookies.length > 0);
      loginCookie = cookies.at(-1);
      assert.equal(loginCookie.name, 'dstrnid');
      assert.ok(loginCookie.opts.expires.getTime() > Date.now() + 9 * 365 * 24 * 60 * 60 * 1000);
    } finally {
      await mockApp.close();
      mockApp = null;
    }

    const restartedStore = new SessionStore({ sessionDriver: 'stealth', db: null, logger: null, env: 'production' });
    const restartedApp = new App({ enableWatcher: false, enableQueue: false, env: 'production', sessionDriver: 'stealth', sessionCookieName: 'dstrnid' });
    appBridge.setSessionStore(restartedApp, restartedStore);
    restartedApp.resolveAuthUser = async (id) => ({ id, username: 'testuser' });
    const restartedResolver = appBridge.getAuthResolver(restartedApp);
    restartedResolver.defaultGuard = 'web';
    restartedResolver.guards = { web: { model: 'User', sessionKey: 'userId' } };
    restartedResolver.resolveUserForGuard = async (guardName, id) => restartedApp.resolveAuthUser(id);

    cookies = [];
    const resumeReq = new Request({
      method: 'GET',
      url: '/home',
      headers: { cookie: `dstrnid=${loginCookie.val}` }
    }, restartedApp);
    resumeReq.res = mockRes;

    try {
      await RequestContext.run(resumeReq, async () => {
        const { hydrateSessionProfile } = await import('../core/http/RouteRuntime.js');
        await hydrateSessionProfile(resumeReq, restartedApp, { needsSession: true }, true);

        assert.equal(Auth.check(), true);
        assert.equal(Auth.id(), 42);
        assert.equal(Auth.user().username, 'testuser');

        const device = await Session.get('currentDevice');
        assert.equal(device.id, 1);
        assert.equal(device.name, 'phone');

        const challenge = ShieldGuard.generateChallenge(resumeReq);
        assert.ok(challenge.c);
      });
    } finally {
      await restartedApp.close();
    }

    const finalData = await restartedStore.find(loginCookie.val);
    assert.equal(finalData.userId, 42);
    assert.equal(finalData.currentDevice.id, 1);
    assert.ok(finalData._exp > Date.now() + 9 * 365 * 24 * 60 * 60 * 1000);
  });

  it('unseeded or invalid cookie in stealth mode does not break session initialization or writes', async () => {
    const { default: Request } = await import('../core/http/Request.js');
    let cookieCalls = [];
    const mockRes = {
      cookie: (name, val, opts) => {
        cookieCalls.push({ name, val, opts });
      }
    };
    const mockApp = {
      sessionDriver: 'stealth',
      sessionCookieName: 'dstrnid',
      sessionStore: store,
      env: 'production'
    };

    const req = new Request({
      method: 'POST',
      url: '/test',
      headers: { cookie: 'dstrnid=unseeded-forged-cookie' }
    }, mockApp);
    req.res = mockRes;

    assert.equal(await req.session.get('foo'), undefined);
    assert.deepEqual(await req.session.all(), {});

    await req.session.put('foo', 'bar');
    assert.ok(cookieCalls.length > 0);
    const newCookie = cookieCalls.at(-1).val;
    assert.notEqual(newCookie, 'unseeded-forged-cookie');
    assert.ok(newCookie.includes(':'));

    const parsed = await store.find(newCookie);
    assert.equal(parsed.foo, 'bar');
    assert.notEqual(parsed._sid, 'unseeded-forged-cookie');
    assert.equal(typeof parsed._sid, 'string');
    assert.equal(parsed._sid.length, 32);
  });

  it('slides expiration forward on active stealth session saves', async () => {
    const initialCookie = await store.set('test-sid', { user: 'satou' }, 60000);
    const initialData = await store.find(initialCookie);
    const initialExp = initialData._exp;
    assert.ok(initialExp <= Date.now() + 60000);

    await new Promise(r => setTimeout(r, 20));
    const updatedCookie = await store.set('test-sid', initialData);
    const updatedData = await store.find(updatedCookie);
    assert.ok(updatedData._exp > initialExp);
  });
});