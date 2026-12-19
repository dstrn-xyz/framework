/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Config from '../core/support/Config.js';
import App from '../core/App.js';
import AuthResolver from '../core/session/AuthResolver.js';
import { Auth } from '../core/support/Helpers.js';
import RequestContext from '../core/http/RequestContext.js';
import { hydrateSessionProfile } from '../core/http/RouteRuntime.js';
import Request from '../core/http/Request.js';
import { appBridge, reqBridge } from './_internals.js';

const openApps = [];

function createAuthApp(overrides = {}) {
  const app = new App({ enableWatcher: false, enableQueue: false });
  openApps.push(app);
  for (const [k, v] of Object.entries(overrides)) {
    if (k === 'socketRouter') appBridge.setSocketRouter(app, v);
    else if (k === 'sessionStore') appBridge.setSessionStore(app, v);
    else if (k === 'errorHandler') appBridge.setErrorHandler(app, v);
    else if (k === 'views') appBridge.setViews(app, v);
    else if (k === 'router') appBridge.setRouter(app, v);
    else if (k === 'db') appBridge.setDb(app, v);
    else if (k === 'queue') appBridge.setQueue(app, v);
    else app[k] = v;
  }
  return app;
}

function createAuthReq(overrides = {}) {
  const sessionData = {};
  const defaultSession = {
    get: async (key, fallback) => key ? (sessionData[key] ?? fallback ?? null) : sessionData,
    set: async (key, value) => { if (typeof key === 'object' && key !== null) Object.assign(sessionData, key); else sessionData[key] = value; },
    put: async (key, value) => { if (typeof key === 'object' && key !== null) Object.assign(sessionData, key); else sessionData[key] = value; },
    forget: async (key) => { if (key) delete sessionData[key]; else Object.keys(sessionData).forEach(k => delete sessionData[k]); },
    flash: async (key, value) => { sessionData['_flash'] = { [key]: value }; },
    permanent: async (data) => { Object.assign(sessionData, data); },
    regenerate: async (preserveData = true) => { if (!preserveData) Object.keys(sessionData).forEach(k => delete sessionData[k]); }
  };
  const { session, app, ...rawOpts } = overrides;
  const req = new Request({
    url: rawOpts.url || '/',
    method: rawOpts.method || 'GET',
    headers: rawOpts.headers || {}
  }, app || null);
  reqBridge.ensureCold(req).sessionHelper = session || defaultSession;
  if (rawOpts.cookies) reqBridge.setCookies(req, rawOpts.cookies);
  return req;
}

afterEach(async () => {
  while (openApps.length > 0) {
    const a = openApps.pop();
    try { await a.close(); } catch {}
  }
});

describe('AuthResolver multi guard configuration', () => {
  it('normalizes legacy config with single model string', () => {
    Config.register('auth', { model: 'Customer' });
    const resolver = new AuthResolver({});
    assert.equal(resolver.defaultGuard, 'web');
    assert.deepEqual(resolver.getGuard('web'), { model: 'Customer', sessionKey: 'userId' });
    assert.equal(resolver.getGuard('nonexistent'), null);
  });

  it('normalizes legacy config with plain string', () => {
    Config.register('auth', 'Member');
    const resolver = new AuthResolver({});
    assert.equal(resolver.defaultGuard, 'web');
    assert.deepEqual(resolver.getGuard('web'), { model: 'Member', sessionKey: 'userId' });
  });

  it('normalizes multi guard configuration with custom session keys', () => {
    Config.register('auth', {
      default: 'user',
      guards: {
        user: { model: 'User' },
        admin: { model: 'Admin' },
        partner: { model: 'Partner', sessionKey: 'custom_partner_token' }
      }
    });

    const resolver = new AuthResolver({});
    assert.equal(resolver.defaultGuard, 'user');
    assert.deepEqual(resolver.getGuard('user'), { model: 'User', sessionKey: 'userId' });
    assert.deepEqual(resolver.getGuard('admin'), { model: 'Admin', sessionKey: 'adminId' });
    assert.deepEqual(resolver.getGuard('partner'), { model: 'Partner', sessionKey: 'custom_partner_token' });
  });
});

describe('Auth facade multi guard operations', () => {
  beforeEach(() => {
    Config.register('auth', {
      default: 'web',
      guards: {
        web: { model: 'User', sessionKey: 'userId' },
        admin: { model: 'Admin', sessionKey: 'adminId' }
      }
    });
  });

  it('throws diagnostic error on unconfigured guard', () => {
    const fakeApp = createAuthApp();
    const fakeReq = createAuthReq({ app: fakeApp });

    RequestContext.run(fakeReq, () => {
      assert.throws(() => {
        Auth.guard('unknown_guard');
      }, (err) => {
        return err.name === 'DiagnosticError' && err.message.includes('unknown_guard');
      });
    });
  });

  it('provides default guard operations via top level Auth methods', async () => {
    const fakeApp = createAuthApp();
    const fakeReq = createAuthReq({ app: fakeApp });
    const testUser = { id: 42, name: 'Taro' };

    await RequestContext.run(fakeReq, async () => {
      assert.equal(Auth.check(), false);
      assert.equal(Auth.user(), null);
      assert.equal(Auth.id(), null);

      await Auth.login(testUser);

      assert.equal(Auth.check(), true);
      assert.deepEqual(Auth.user(), testUser);
      assert.equal(Auth.id(), 42);
      assert.equal(await fakeReq.session.get('userId'), 42);

      await Auth.logout();

      assert.equal(Auth.check(), false);
      assert.equal(Auth.user(), null);
      assert.equal(Auth.id(), null);
      assert.equal(await fakeReq.session.get('userId'), null);
    });
  });

  it('handles concurrent independent logins across multiple guards in same session', async () => {
    const fakeApp = createAuthApp();
    const fakeReq = createAuthReq({ app: fakeApp });
    const regularUser = { id: 10, name: 'Satou' };
    const adminUser = { id: 99, name: 'Root Admin' };

    await RequestContext.run(fakeReq, async () => {
      await Auth.login(regularUser);
      await Auth.guard('admin').login(adminUser);

      assert.equal(Auth.check(), true);
      assert.equal(Auth.id(), 10);
      assert.deepEqual(Auth.user(), regularUser);

      assert.equal(Auth.guard('admin').check(), true);
      assert.equal(Auth.guard('admin').id(), 99);
      assert.deepEqual(Auth.guard('admin').user(), adminUser);

      assert.equal(await fakeReq.session.get('userId'), 10);
      assert.equal(await fakeReq.session.get('adminId'), 99);

      await Auth.guard('admin').logout();

      assert.equal(Auth.guard('admin').check(), false);
      assert.equal(Auth.guard('admin').user(), null);
      assert.equal(await fakeReq.session.get('adminId'), null);

      assert.equal(Auth.check(), true);
      assert.equal(Auth.id(), 10);
      assert.deepEqual(Auth.user(), regularUser);
      assert.equal(await fakeReq.session.get('userId'), 10);
    });
  });

  it('supports uuid primary keys and getKey helper in Auth facade and guards', async () => {
    const fakeApp = createAuthApp();
    const resolver = appBridge.getAuthResolver(fakeApp);
    const fakeReq = createAuthReq({ app: fakeApp });
    const uuid = 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e';
    const uuidUser = {
      uuid,
      name: 'Uuid User',
      constructor: { primaryKey: 'uuid' },
      getKey() { return this.uuid; }
    };

    await RequestContext.run(fakeReq, async () => {
      await Auth.login(uuidUser);
      assert.equal(Auth.check(), true);
      assert.equal(Auth.id(), uuid);
      assert.deepEqual(Auth.user(), uuidUser);
      assert.equal(await fakeReq.session.get('userId'), uuid);

      const resolved = await resolver.resolveUserForGuard('web', uuid, fakeReq);
      assert.equal(resolved, uuidUser);
    });
  });

  it('resolves user with id of 0 and caches resolved model on request', async () => {
    let findCalls = 0;
    class MockUser {
      static async find(id) {
        findCalls++;
        return { id, name: 'Root' };
      }
    }
    const fakeApp = createAuthApp();
    const resolver = appBridge.getAuthResolver(fakeApp);
    resolver.models.User = MockUser;
    const fakeReq = createAuthReq({ app: fakeApp });

    const user = await resolver.resolveUserForGuard('web', 0, fakeReq);
    assert.ok(user);
    assert.equal(user.id, 0);
    assert.equal(findCalls, 1);
    assert.equal(fakeReq.user, user);
    assert.equal(reqBridge.getCold(fakeReq).auth.web, user);

    const cached = await resolver.resolveUserForGuard('web', 0, fakeReq);
    assert.equal(cached, user);
    assert.equal(findCalls, 1);
  });

  it('flushes all guards and session data with Auth.flush()', async () => {
    const fakeApp = createAuthApp();
    const fakeReq = createAuthReq({ app: fakeApp });
    const regularUser = { id: 10, name: 'Satou' };
    const adminUser = { id: 99, name: 'Admin' };

    await RequestContext.run(fakeReq, async () => {
      await Auth.login(regularUser);
      await Auth.guard('admin').login(adminUser);

      assert.equal(Auth.check(), true);
      assert.equal(Auth.guard('admin').check(), true);

      await Auth.flush();

      assert.equal(Auth.check(), false);
      assert.equal(Auth.user(), null);
      assert.equal(Auth.guard('admin').check(), false);
      assert.equal(Auth.guard('admin').user(), null);
      assert.equal(await fakeReq.session.get('userId'), null);
      assert.equal(await fakeReq.session.get('adminId'), null);
    });
  });

  it('resolves auth models from app.basePath rather than process.cwd()', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-auth-base-'));
    try {
      fs.mkdirSync(path.join(tmpBase, 'models'), { recursive: true });
      fs.writeFileSync(
        path.join(tmpBase, 'models', 'User.js'),
        'export default class User { static async find(id) { return { id, source: "custom-base" }; } }\n'
      );
      const resolver = new AuthResolver({ basePath: tmpBase, env: 'production' });
      const user = await resolver.resolveUserForGuard('web', 7, createAuthReq());
      assert.deepEqual(user, { id: 7, source: 'custom-base' });
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});

describe('RouteRuntime session hydration with multi guard', () => {
  it('pre resolves multiple active guards from sessionData', async () => {
    const fakeApp = createAuthApp({
      resolveAuthUser: async (id, req, guardName) => {
        if (guardName === 'web') return { id, type: 'user', name: 'User#' + id };
        if (guardName === 'admin') return { id, type: 'admin', name: 'Admin#' + id };
        return null;
      }
    });
    const resolver = appBridge.getAuthResolver(fakeApp);
    resolver.defaultGuard = 'web';
    resolver.guards = {
      web: { model: 'User', sessionKey: 'userId' },
      admin: { model: 'Admin', sessionKey: 'adminId' }
    };
    resolver.resolveUserForGuard = async (guardName, id, req) => fakeApp.resolveAuthUser(id, req, guardName);

    const sessionStore = {
      userId: 5,
      adminId: 1
    };

    const req = createAuthReq({
      app: fakeApp,
      headers: { cookie: 'sid=test-session-id' },
      cookies: { sid: 'test-session-id' },
      session: {
        get: async (k) => k ? sessionStore[k] : sessionStore,
        forget: async () => { }
      }
    });

    await hydrateSessionProfile(req, fakeApp, { needsSession: true }, true);

    assert.equal(req.user?.id, 5);
    assert.equal(req.user?.type, 'user');
    assert.equal(reqBridge.getCold(req)?.auth?.admin?.id, 1);
    assert.equal(reqBridge.getCold(req)?.auth?.admin?.type, 'admin');

    RequestContext.run(req, () => {
      assert.equal(Auth.check(), true);
      assert.equal(Auth.id(), 5);
      assert.equal(Auth.guard('admin').check(), true);
      assert.equal(Auth.guard('admin').id(), 1);
    });
  });
});

describe('Configurable session cookie name', () => {
  it('reads and writes custom session cookie in Request helper', async () => {
    const fakeStoreData = { 'client-token-123': {} };
    const fakeApp = {
      env: 'local',
      sessionDriver: 'memory',
      sessionCookieName: 'custom_sess_id',
      sessionStore: {
        find: async (sid) => fakeStoreData[sid],
        set: async (sid, data) => { fakeStoreData[sid] = data; return true; },
        destroy: async (sid) => { delete fakeStoreData[sid]; return true; }
      }
    };

    const setCookies = [];
    const mockRes = {
      cookie: (name, value, options) => {
        setCookies.push({ name, value, options });
      }
    };

    const mockHttpReq = {
      headers: { cookie: 'custom_sess_id=client-token-123' },
      method: 'GET',
      url: '/dashboard'
    };

    const req = new Request(mockHttpReq, fakeApp);
    req.res = mockRes;

    assert.equal(req.session.id(), 'client-token-123');

    await req.session.put('greeting', 'hello world');

    assert.equal(setCookies.length, 0); // already had client-token-123

    await req.session.forget();

    const clearCookie = setCookies.find(c => c.name === 'custom_sess_id');
    assert.ok(clearCookie, 'custom_sess_id cookie was cleared on session forget');
  });

  it('Auth.logout isolates guards and passes guardName to socketRouter.revokeUser', async () => {
    const revoked = [];
    const fakeApp = createAuthApp({
      socketRouter: {
        revokeUser: (uid, gName) => { revoked.push({ uid, gName }); }
      }
    });
    const fakeReq = createAuthReq({ app: fakeApp });
    const regularUser = { id: 10, name: 'Satou' };

    await RequestContext.run(fakeReq, async () => {
      await Auth.login(regularUser);

      await Auth.guard('admin').logout();
      assert.equal(revoked.length, 0);

      await Auth.logout();
      assert.equal(revoked.length, 1);
      assert.deepEqual(revoked[0], { uid: 10, gName: 'web' });
    });
  });

  it('Auth.logout revokes active socket when user instance was not hydrated', async () => {
    const revoked = [];
    const fakeApp = createAuthApp({
      socketRouter: {
        revokeUser: (uid, gName) => { revoked.push({ uid, gName }); }
      }
    });
    const fakeReq = createAuthReq({ app: fakeApp });
    await fakeReq.session.set('userId', 77);

    await RequestContext.run(fakeReq, async () => {
      await Auth.logout();
      assert.equal(revoked.length, 1);
      assert.deepEqual(revoked[0], { uid: 77, gName: 'web' });
    });
  });

  it('Auth.flush revokes active socket when user instance was not hydrated', async () => {
    const revoked = [];
    const fakeApp = createAuthApp({
      socketRouter: {
        revokeUser: (uid, gName) => { revoked.push({ uid, gName }); }
      }
    });
    const fakeReq = createAuthReq({
      app: fakeApp,
      session: {
        get: async () => ({ userId: 88 }),
        forget: async () => { }
      }
    });

    await RequestContext.run(fakeReq, async () => {
      await Auth.flush();
      assert.equal(revoked.length, 1);
      assert.deepEqual(revoked[0], { uid: 88, gName: undefined });
    });
  });

  it('Auth.flush revokes active sockets when user and multi guard are hydrated', async () => {
    const revoked = [];
    const fakeApp = createAuthApp({
      socketRouter: {
        revokeUser: (uid, gName) => { revoked.push({ uid, gName }); }
      }
    });
    const fakeReq = createAuthReq({ app: fakeApp });
    fakeReq.user = { id: 10, getKey() { return 10; } };
    reqBridge.ensureCold(fakeReq).auth = {
      web: fakeReq.user,
      admin: { id: 99, getKey() { return 99; } }
    };

    await RequestContext.run(fakeReq, async () => {
      await Auth.flush();
      assert.equal(revoked.length, 3);
      assert.deepEqual(revoked[0], { uid: 10, gName: undefined });
      assert.deepEqual(revoked[1], { uid: 10, gName: 'web' });
      assert.deepEqual(revoked[2], { uid: 99, gName: 'admin' });
      assert.equal(fakeReq.user, null);
      assert.deepEqual(reqBridge.getCold(fakeReq).auth, {});
    });
  });

  it('supports composite primary key models in guards and auth resolver caching', async () => {
    const resolver = new AuthResolver({ env: 'production' });
    resolver.guards = {
      tenantUser: { model: 'TenantUser', sessionKey: 'tenantUserId' }
    };
    const user = {
      org_id: 1,
      user_id: 42,
      name: 'alex',
      getKey() { return { org_id: 1, user_id: 42 }; }
    };
    const fakeReq = createAuthReq();
    reqBridge.ensureCold(fakeReq).auth = { tenantUser: user };

    const resolved = await resolver.resolveUserForGuard('tenantUser', { user_id: 42, org_id: 1 }, fakeReq);
    assert.equal(resolved, user);

    const resolvedFromJson = await resolver.resolveUserForGuard('tenantUser', JSON.stringify({ user_id: 42, org_id: 1 }), fakeReq);
    assert.equal(resolvedFromJson, user);
  });

  it('handles login, id, check, and logout for composite primary key user', async () => {
    Config.register('auth', {
      default: 'web',
      guards: {
        web: { model: 'User', sessionKey: 'userId' },
        admin: { model: 'Admin', sessionKey: 'adminId' }
      }
    });
    const revoked = [];
    const fakeApp = createAuthApp({
      socketRouter: {
        revokeUser: (uid, gName) => { revoked.push({ uid, gName }); }
      }
    });
    const sessionStore = {};
    const fakeSession = {
      get: async () => ({ ...sessionStore }),
      set: async (data) => { Object.assign(sessionStore, data); },
      forget: async (key) => { delete sessionStore[key]; },
      regenerate: async () => {}
    };
    const fakeReq = createAuthReq({ app: fakeApp, session: fakeSession });

    const adminUser = {
      tenant_id: 10,
      admin_id: 99,
      getKey() { return { tenant_id: 10, admin_id: 99 }; }
    };

    await RequestContext.run(fakeReq, async () => {
      await Auth.guard('admin').login(adminUser);
      assert.equal(Auth.guard('admin').check(), true);
      assert.deepEqual(Auth.guard('admin').id(), { tenant_id: 10, admin_id: 99 });
      assert.deepEqual(sessionStore.adminId, { tenant_id: 10, admin_id: 99 });

      await Auth.guard('admin').logout();
      assert.equal(Auth.guard('admin').check(), false);
      assert.equal(sessionStore.adminId, undefined);
      assert.equal(revoked.length, 1);
      assert.deepEqual(revoked[0].uid, { tenant_id: 10, admin_id: 99 });
      assert.equal(revoked[0].gName, 'admin');
    });
  });

  it('strict cache comparison does not collide empty string, false, or 0', async () => {
    const resolver = new AuthResolver({ env: 'production' });
    const user = { id: 0, getKey() { return 0; } };
    const fakeReq = createAuthReq();
    fakeReq.user = user;
    reqBridge.ensureCold(fakeReq).auth = { web: user };
    const emptyResolved = await resolver.resolveUserForGuard('web', '', fakeReq);
    assert.equal(emptyResolved, null);

    const matchResolved = await resolver.resolveUserForGuard('web', 0, fakeReq);
    assert.equal(matchResolved, user);
  });

  it('updates req.user when resolving new user after session change', async () => {
    const resolver = new AuthResolver({ env: 'production' });
    const user1 = { id: 1, getKey() { return 1; } };
    const user2 = { id: 2, getKey() { return 2; } };
    resolver.models.User = {
      find: async (id) => id === 2 ? user2 : null
    };
    const req = createAuthReq();
    req.user = user1;
    reqBridge.ensureCold(req).auth = { web: user1 };
    const resolved = await resolver.resolveUserForGuard('web', 2, req);
    assert.equal(resolved, user2);
    assert.equal(req.user, user2);
  });

  it('guard instance dynamically resolves active request without stale closure', () => {
    const fakeApp = createAuthApp();
    const adminGuard = Auth.guard('admin');

    const req1 = createAuthReq({ app: fakeApp });
    const req2 = createAuthReq({ app: fakeApp });
    reqBridge.ensureCold(req1).auth = { admin: { id: 101 } };
    reqBridge.ensureCold(req2).auth = { admin: { id: 202 } };

    assert.equal(adminGuard.user(), null);
    assert.equal(adminGuard.check(), false);

    RequestContext.run(req1, () => {
      assert.equal(adminGuard.check(), true);
      assert.equal(adminGuard.id(), 101);
      assert.deepEqual(adminGuard.user(), { id: 101 });
    });

    RequestContext.run(req2, () => {
      assert.equal(adminGuard.check(), true);
      assert.equal(adminGuard.id(), 202);
      assert.deepEqual(adminGuard.user(), { id: 202 });
    });

    assert.equal(adminGuard.user(), null);
  });

  it('default guard instance does not collide with explicit guard when default guard is custom', async () => {
    const { clearAuthCache } = await import('../core/support/RuntimeRegistry.js');
    clearAuthCache();

    const gDefault = Auth.guard();

    Config.register('auth', {
      default: 'admin',
      guards: {
        web: { model: 'User', sessionKey: 'userId' },
        admin: { model: 'Admin', sessionKey: 'adminId' }
      }
    });
    const fakeApp = createAuthApp();

    const gWeb = Auth.guard('web');
    const req = createAuthReq({ app: fakeApp });
    reqBridge.ensureCold(req).auth = { web: { id: 1 }, admin: { id: 2 } };

    await RequestContext.run(req, async () => {
      assert.deepEqual(gWeb.user(), { id: 1 });
      assert.deepEqual(gDefault.user(), { id: 2 });
    });

    clearAuthCache();
  });
});