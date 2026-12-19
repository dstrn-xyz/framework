/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import SessionStore from '../core/session/SessionStore.js';
import Config from '../core/support/Config.js';
import Request from '../core/http/Request.js';
import { reqBridge, getSessionOps } from './_internals.js';

describe('SessionStore (memory driver)', () => {
  let store;

  beforeEach(() => {
    Config.register('app', { key: 'test-session-key-32-chars-minimum!' });
    store = new SessionStore({ sessionDriver: 'memory', db: null });
  });

  it('create returns a session id string', async () => {
    const id = await store.create();
    assert.equal(typeof id, 'string');
    assert.ok(id.length > 0);
  });

  it('create stores initial data', async () => {
    const id = await store.create({ name: 'Satou' });
    const data = await store.find(id);
    assert.equal(data.name, 'Satou');
  });

  it('find returns stored data', async () => {
    const id = await store.create({ count: 42 });
    const data = await store.find(id);
    assert.equal(data.count, 42);
  });

  it('set updates session data', async () => {
    const id = await store.create({ a: 1 });
    await store.set(id, { a: 2, b: 3 });
    const data = await store.find(id);
    assert.equal(data.a, 2);
    assert.equal(data.b, 3);
  });

  it('find returns null for expired session', async () => {
    const id = await store.create({ temp: true });
    store.sessions.get(id).expires = Date.now() - 1000;
    const data = await store.find(id);
    assert.equal(data, null);
  });

  it('destroy removes session', async () => {
    const id = await store.create({ data: 'value' });
    await store.destroy(id);
    const data = await store.find(id);
    assert.equal(data, null);
  });

  it('find returns null for unknown id', async () => {
    const data = await store.find('nonexistent-id');
    assert.equal(data, null);
  });

  it('find returns null for null id', async () => {
    const data = await store.find(null);
    assert.equal(data, null);
  });

  it('destroy with null id returns true', async () => {
    const result = await store.destroy(null);
    assert.equal(result, true);
  });

  it('two sessions are independent', async () => {
    const id1 = await store.create({ user: 'Satou' });
    const id2 = await store.create({ user: 'Tarou' });
    const d1 = await store.find(id1);
    const d2 = await store.find(id2);
    assert.equal(d1.user, 'Satou');
    assert.equal(d2.user, 'Tarou');
  });

  it('regenerate preserves data by default and issues new sid', async () => {
    const memory = store.driver;
    const app = {
      sessionDriver: 'memory',
      sessionStore: store
    };
    const cookiesSet = [];
    const mockRes = {
      cookie: (name, val, opts) => {
        cookiesSet.push({ name, val, opts });
      }
    };
    const Request = (await import('../core/http/Request.js')).default;
    const req = new Request({
      headers: { cookie: 'sid=old-sess-id' },
      socket: { remoteAddress: '127.0.0.1' }
    }, app);
    req.res = mockRes;

    await memory.save('old-sess-id', { cart: ['apple', 'banana'], authUser: 1 }, Date.now() + 3600000);

    const oldData = await req.session.get();
    assert.deepEqual(oldData, { cart: ['apple', 'banana'], authUser: 1 });

    await req.session.regenerate(true);

    const newSid = req.session.id();
    assert.notEqual(newSid, 'old-sess-id');
    assert.equal(cookiesSet.length > 0, true);
    assert.equal(cookiesSet[cookiesSet.length - 1].val, newSid);

    const oldLookup = await memory.find('old-sess-id');
    assert.equal(oldLookup, null);

    const newLookup = await memory.find(newSid);
    assert.deepEqual(newLookup, { cart: ['apple', 'banana'], authUser: 1 });
  });

  it('regenerate with false wipes data and generates fresh session', async () => {
    const memory = store.driver;
    const app = {
      sessionDriver: 'memory',
      sessionStore: store
    };
    const Request = (await import('../core/http/Request.js')).default;
    const req = new Request({
      headers: { cookie: 'sid=victim-sid' },
      socket: { remoteAddress: '127.0.0.1' }
    }, app);
    req.res = { cookie: () => { } };

    await memory.save('victim-sid', { secret: 'sensitive' }, Date.now() + 3600000);
    await req.session.regenerate(false);

    const newSid = req.session.id();
    assert.notEqual(newSid, 'victim-sid');
    const oldLookup = await memory.find('victim-sid');
    assert.equal(oldLookup, null);
    const newLookup = await memory.find(newSid);
    assert.deepEqual(newLookup, {});
  });

  it('prevents session fixation by refusing to adopt unknown client supplied session id', async () => {
    const memory = store.driver;
    const cookiesSet = [];
    const mockRes = {
      cookie: (name, val, opts) => {
        cookiesSet.push({ name, val, opts });
      }
    };
    const app = {
      sessionDriver: 'memory',
      sessionStore: store
    };
    const Request = (await import('../core/http/Request.js')).default;
    const req = new Request({
      headers: { cookie: 'sid=attacker-preselected-sid' },
      socket: { remoteAddress: '127.0.0.1' }
    }, app);
    req.res = mockRes;

    await req.session.set('authenticated', true);
    await req.session.flushDirty();

    const currentSid = req.session.id();
    assert.notEqual(currentSid, 'attacker-preselected-sid');
    assert.equal(cookiesSet.length > 0, true);
    assert.equal(cookiesSet[cookiesSet.length - 1].val, currentSid);

    const attackerLookup = await memory.find('attacker-preselected-sid');
    assert.equal(attackerLookup, null);

    const newLookup = await memory.find(currentSid);
    assert.equal(newLookup.authenticated, true);
  });

  it('Session facade delegates get, set, id, regenerate, has, all, flush, forget', async () => {
    const app = {
      sessionDriver: 'memory',
      sessionStore: store
    };
    const Request = (await import('../core/http/Request.js')).default;
    const RequestContext = (await import('../core/http/RequestContext.js')).default;
    const { Session } = await import('../core/support/Helpers.js');

    const req = new Request({
      headers: { cookie: 'sid=facade-sid' },
      socket: { remoteAddress: '127.0.0.1' }
    }, app);
    req.res = { cookie: () => { } };
    await store.set('facade-sid', {});

    await RequestContext.run(req, async () => {
      await Session.set('name', 'satou');
      assert.equal(await Session.get('name'), 'satou');
      assert.equal(await Session.has('name'), true);
      assert.equal(await Session.has('nonexistent'), false);

      const allData = await Session.all();
      assert.deepEqual({ ...allData }, { name: 'satou' });

      assert.equal(Session.id(), 'facade-sid');

      const regeneratedId = await Session.regenerate(true);
      assert.equal(typeof regeneratedId, 'string');
      assert.notEqual(regeneratedId, 'facade-sid');
      assert.equal(Session.id(), regeneratedId);
      assert.equal(await Session.get('name'), 'satou');

      await Session.forget('name');
      assert.equal(await Session.get('name'), undefined);

      await Session.set('temp', '123');
      await Session.flush();
      assert.deepEqual({ ...(await Session.all()) }, {});
    });
  });

  it('generates a fresh session identifier when client presents an unseeded cookie id', async () => {
    const app = {
      sessionDriver: 'memory',
      sessionStore: store
    };
    const Request = (await import('../core/http/Request.js')).default;
    const RequestContext = (await import('../core/http/RequestContext.js')).default;
    const { Session } = await import('../core/support/Helpers.js');

    const setCookies = [];
    const req = new Request({
      headers: { cookie: 'sid=attacker-preset-sid' },
      socket: { remoteAddress: '127.0.0.1' }
    }, app);
    req.res = { cookie: (name, val) => setCookies.push({ name, val }) };

    await RequestContext.run(req, async () => {
      await Session.put('account', 'victim');
      const currentId = Session.id();
      assert.notEqual(currentId, 'attacker-preset-sid');
      assert.equal(await Session.get('account'), 'victim');
      assert.ok(setCookies.some(c => c.val === currentId));
    });
  });

  it('resets pending ttl on request when session is destroyed', async () => {
    const app = {
      sessionDriver: 'memory',
      sessionStore: store
    };
    const Request = (await import('../core/http/Request.js')).default;
    const req = new Request({
      headers: { cookie: 'sid=ttl-sess-id' },
      socket: { remoteAddress: '127.0.0.1' }
    }, app);
    req.res = { cookie: () => {} };
    reqBridge.ensureCold(req).pendingTtl = 3600;

    await req.session.flush();
    assert.equal(reqBridge.getCold(req).pendingTtl, null);
  });

  it('flash preserves existing session data retrieved from store', async () => {
    const app = {
      sessionDriver: 'memory',
      sessionStore: store
    };
    const Request = (await import('../core/http/Request.js')).default;
    const RequestContext = (await import('../core/http/RequestContext.js')).default;
    const { Session } = await import('../core/support/Helpers.js');

    await store.set('existing-sid', { user_id: 42, role: 'member' });
    const req = new Request({
      headers: { cookie: 'sid=existing-sid' },
      socket: { remoteAddress: '127.0.0.1' }
    }, app);
    req.res = { cookie: () => {} };

    await RequestContext.run(req, async () => {
      await Session.flash('status', 'success');
      assert.equal(await Session.get('user_id'), 42);
      assert.equal(await Session.get('role'), 'member');
      const stored = await store.find('existing-sid');
      assert.equal(stored.user_id, 42);
      assert.equal(stored.role, 'member');
      assert.equal(stored._flash.status, 'success');
    });
  });

  it('resolves lifetime in minutes from session.lifetime config', async () => {
    Config.register('session', { lifetime: 45, driver: 'memory', cookie: 'custom_sid' });
    const s = new SessionStore({ sessionDriver: 'memory', db: null });
    assert.equal(s.ttl, 45 * 60 * 1000);
  });

  it('resolves default 120 minutes fallback when session.lifetime is not configured', async () => {
    Config.register('session', { driver: 'memory', cookie: 'custom_sid' });
    const s = new SessionStore({ sessionDriver: 'memory', db: null });
    assert.equal(s.ttl, 120 * 60 * 1000);
  });

  it('resolves session driver and cookie from session config in App', async () => {
    Config.register('session', { driver: 'memory', cookie: 'my_session_cookie' });
    const App = (await import('../core/App.js')).default;
    const appInstance = new App();
    assert.equal(appInstance.sessionDriver, 'memory');
    assert.equal(appInstance.sessionCookieName, 'my_session_cookie');
    await appInstance.close();
  });

  it('respects session cookie options from configuration', async () => {
    Config.register('session', {
      driver: 'memory',
      same_site: 'Strict',
      secure: true,
      domain: 'dstrn.xyz',
      path: '/app'
    });
    const SessionClass = (await import('../core/session/Session.js')).default;
    const req = new Request({}, { env: 'local' });
    reqBridge.ensureCold(req).sessionData = {};
    const session = new SessionClass(req);
    const opts = getSessionOps(session).buildCookieOptions();
    assert.equal(opts.sameSite, 'Strict');
    assert.equal(opts.secure, true);
    assert.equal(opts.domain, 'dstrn.xyz');
    assert.equal(opts.path, '/app');
  });

  it('treats empty secure config as unset and defaults secure outside local', async () => {
    Config.register('session', { driver: 'memory', secure: '' });
    const SessionClass = (await import('../core/session/Session.js')).default;
    const req = new Request({}, { env: 'production' });
    reqBridge.ensureCold(req).sessionData = {};
    const session = new SessionClass(req);
    assert.equal(getSessionOps(session).buildCookieOptions().secure, true);
  });

  it('treats empty secure config as unset and defaults insecure in local', async () => {
    Config.register('session', { driver: 'memory', secure: '' });
    const SessionClass = (await import('../core/session/Session.js')).default;
    const req = new Request({}, { env: 'local' });
    reqBridge.ensureCold(req).sessionData = {};
    const session = new SessionClass(req);
    assert.equal(getSessionOps(session).buildCookieOptions().secure, false);
  });

  it('parses string boolean secure and http_only config values', async () => {
    Config.register('session', { driver: 'memory', secure: 'false', http_only: 'false' });
    const SessionClass = (await import('../core/session/Session.js')).default;
    const req = new Request({}, { env: 'production' });
    reqBridge.ensureCold(req).sessionData = {};
    const session = new SessionClass(req);
    const opts = getSessionOps(session).buildCookieOptions();
    assert.equal(opts.secure, false);
    assert.equal(opts.httpOnly, false);
  });

  it('clears session cookie using configured path and domain on forget', async () => {
    Config.register('session', {
      driver: 'memory',
      domain: 'dstrn.xyz',
      path: '/app'
    });
    const SessionClass = (await import('../core/session/Session.js')).default;
    let cookieSent = null;
    const req = new Request({
      headers: { cookie: 'sid=sess123' }
    }, { env: 'local' });
    req.res = {
      cookie: (name, val, opts) => { cookieSent = { name, val, opts }; }
    };
    reqBridge.ensureCold(req).sessionData = { user: 'satou' };
    const session = new SessionClass(req);
    await session.forget();
    assert.ok(cookieSent);
    assert.equal(cookieSent.opts.domain, 'dstrn.xyz');
    assert.equal(cookieSent.opts.path, '/app');
    assert.equal(cookieSent.opts.expires.getTime(), 0);
  });

  it('get without a cookie header skips cookie parsing and store lookup', async () => {
    const SessionClass = (await import('../core/session/Session.js')).default;
    let findCalls = 0;
    const req = new Request({
      method: 'GET',
      url: '/',
      headers: {}
    }, {
      sessionDriver: 'memory',
      sessionCookieName: 'sid',
      sessionStore: {
        find: async () => {
          findCalls++;
          return { user: 'satou' };
        }
      }
    });
    const session = new SessionClass(req);
    assert.equal(await session.get('user', 'anonymous'), 'anonymous');
    assert.deepEqual(await session.get(), {});
    assert.equal(findCalls, 0);
    assert.equal(reqBridge.getCold(req).cookies, undefined);
    assert.deepEqual(reqBridge.getCold(req).sessionData, {});
  });

  it('caches session id on request when forgetting key with cookie fallback', async () => {
    const SessionClass = (await import('../core/session/Session.js')).default;
    let findCalls = 0;
    const req = new Request({
      headers: { cookie: 'sid=cookie-sid-456' }
    }, {
      sessionStore: {
        find: async (sid) => {
          findCalls++;
          return { user: 'satou', theme: 'dark' };
        }
      }
    });
    const session = new SessionClass(req);
    await session.forget('theme');
    assert.equal(reqBridge.getCold(req).sid, 'cookie-sid-456');
    assert.equal(reqBridge.getCold(req).sessionData.theme, undefined);
    assert.equal(reqBridge.getCold(req).sessionData.user, 'satou');
    assert.equal(findCalls, 1);
  });

  it('forget clears session data and dirty state on session destruction', async () => {
    const SessionClass = (await import('../core/session/Session.js')).default;
    const cookiesSet = [];
    const req = new Request({
      headers: { cookie: 'sid=sess-auth-clear' }
    }, { env: 'local', sessionStore: store });
    req.user = { id: 1, name: 'satou' };
    req.res = { cookie: (name, val, opts) => cookiesSet.push({ name, val, opts }) };
    reqBridge.ensureCold(req).sessionDirty = true;
    reqBridge.ensureCold(req).sessionData = { userId: 1 };
    const session = new SessionClass(req);
    await session.forget();
    assert.equal(reqBridge.getCold(req).sessionData, null);
    assert.equal(reqBridge.getCold(req).sessionDirty, false);
    assert.equal(cookiesSet.length, 1);
    assert.equal(cookiesSet[0].val, '');
  });

  it('session.permanent cookie expiration is not overwritten by subsequent put', async () => {
    const SessionClass = (await import('../core/session/Session.js')).default;
    const cookiesSet = [];
    const req = new Request({}, { env: 'local', sessionStore: store });
    req.res = {
      cookie: (name, val, opts) => { cookiesSet.push({ name, val, opts }); }
    };
    const session = new SessionClass(req);
    await session.permanent('user_id', 42);
    const permExpiry = cookiesSet[cookiesSet.length - 1].opts.expires;
    assert.ok(permExpiry.getTime() > Date.now() + 9 * 365 * 24 * 60 * 60 * 1000);

    await session.put('theme', 'dark');
    const subsequentExpiry = cookiesSet[cookiesSet.length - 1].opts.expires;
    assert.ok(subsequentExpiry.getTime() > Date.now() + 9 * 365 * 24 * 60 * 60 * 1000);
  });

  it('session.regenerate preserves permanent session expiration', async () => {
    const SessionClass = (await import('../core/session/Session.js')).default;
    const cookiesSet = [];
    const initialSid = 'perm-initial-sid';
    const futureExp = Date.now() + 10 * 365 * 24 * 60 * 60 * 1000;
    await store.set(initialSid, { user_id: 42, _exp: futureExp }, 10 * 365 * 24 * 60 * 60 * 1000);

    const req = new Request({
      headers: { cookie: `sid=${initialSid}` }
    }, { env: 'local', sessionStore: store });
    req.res = {
      cookie: (name, val, opts) => { cookiesSet.push({ name, val, opts }); }
    };
    reqBridge.ensureCold(req).sid = initialSid;
    const session = new SessionClass(req);
    const newSid = await session.regenerate(true);
    assert.notEqual(newSid, initialSid);
    const cookieOpts = cookiesSet[cookiesSet.length - 1].opts;
    assert.ok(cookieOpts.expires.getTime() > Date.now() + 9 * 365 * 24 * 60 * 60 * 1000);
  });

  it('session.regenerate does not delete old session if saving new session fails', async () => {
    const SessionClass = (await import('../core/session/Session.js')).default;
    let oldDestroyed = false;
    const failingStore = {
      find: async () => ({ token: 'secret' }),
      set: async () => { throw new Error('store write error'); },
      destroy: async () => { oldDestroyed = true; }
    };
    const req = new Request({
      headers: { cookie: 'sid=safe-old-sid' }
    }, { env: 'local', sessionStore: failingStore });
    req.res = { cookie: () => {} };
    reqBridge.ensureCold(req).sid = 'safe-old-sid';
    const session = new SessionClass(req);
    await assert.rejects(async () => {
      await session.regenerate(true);
    }, /store write error/);
    assert.equal(oldDestroyed, false);
  });

  it('concurrent put calls on unhydrated session preserve all keys', async () => {
    const SessionClass = (await import('../core/session/Session.js')).default;
    const initialSid = 'concurrent-sid';
    await store.set(initialSid, {});
    const req = new Request({
      headers: { cookie: `sid=${initialSid}` }
    }, { env: 'local', sessionStore: store });
    req.res = { cookie: () => {} };
    reqBridge.ensureCold(req).sid = initialSid;
    const session = new SessionClass(req);
    await Promise.all([
      session.put('first_key', 1),
      session.put('second_key', 2)
    ]);
    assert.equal(await session.get('first_key'), 1);
    assert.equal(await session.get('second_key'), 2);
  });

  it('session.get and all return shallow copies that do not mutate internal state', async () => {
    const SessionClass = (await import('../core/session/Session.js')).default;
    const req = new Request({
      headers: { cookie: 'sid=copy-sid' }
    }, { env: 'local', sessionStore: store });
    req.res = { cookie: () => {} };
    reqBridge.ensureCold(req).sessionData = { role: 'user' };
    const session = new SessionClass(req);
    const all = await session.all();
    all.role = 'admin';
    assert.equal(await session.get('role'), 'user');
  });
});