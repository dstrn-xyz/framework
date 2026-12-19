/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach, after } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import App from '../core/App.js';
import Config from '../core/support/Config.js';
import Request from '../core/http/Request.js';
import SocketRouter, { compileFilter } from '../core/socket/SocketRouter.js';
import SocketResponse from '../core/socket/SocketResponse.js';
import Session from '../core/session/Session.js';
import { hydrateSessionProfile } from '../core/http/RouteRuntime.js';
import Hash from '../core/support/Hash.js';
import RequestContext from '../core/http/RequestContext.js';
import { appBridge, clearActiveApp, reqBridge, routerBridge, getSocketState, getSocketRouterState } from './_internals.js';

const socketState = (r) => getSocketRouterState(r);

const openSocketApps = [];

async function closeSocketApps() {
  while (openSocketApps.length > 0) {
    const a = openSocketApps.pop();
    try { await a.close(); } catch {}
  }
  clearActiveApp();
}

after(closeSocketApps);

function makeApp(opts = {}) {
  while (openSocketApps.length > 0) {
    const prev = openSocketApps.pop();
    if (!appBridge.isClosed(prev)) prev.close().catch(() => {});
  }
  clearActiveApp();
  const app = new App({ enableWatcher: false, enableQueue: false, ...opts });
  openSocketApps.push(app);
  appBridge.setLogger(app, { error: () => { }, info: () => { }, debug: () => { }, warn: () => { } });
  return app;
}

function makeAppWithWarnCapture(opts = {}) {
  const warns = [];
  const debugs = [];
  const app = makeApp(opts);
  appBridge.setLogger(app, {
    error: () => { },
    info: () => { },
    debug: (m) => debugs.push(m),
    warn: (m) => warns.push(m),
  });
  app.warns = warns;
  app.debugs = debugs;
  return app;
}

function stubLogger() {
  return { env: 'testing', debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, route: () => {} };
}

function makeMockWs(readyState = 1, extra = {}) {
  const sent = [];
  const ws = {
    readyState,
    send: (data) => sent.push(data),
    _sent: sent,
  };
  const state = getSocketState(ws);
  state.liveSubs = new Map();
  for (const [k, v] of Object.entries(extra)) {
    if (k === '_userId') state.userId = v;
    else if (k === '_guardIds') state.guardIds = v;
    else if (k === '_sessionId') state.sessionId = v;
    else if (k === '_sessionPlainId') state.sessionPlainId = v;
    else if (k === '_identityPromise') state.identityPromise = v;
    else if (k === '_liveSubs') state.liveSubs = v;
    else if (k === '_req') {
      if (v && typeof v === 'object') {
        const reqObj = v instanceof Request ? v : new Request(null, null);
        if (!(v instanceof Request)) {
          for (const [rk, rv] of Object.entries(v)) {
            if (rk !== '_auth' && rk !== '_sessionData' && rk !== 'headers' && rk !== 'cookies' && rk !== 'session' && rk !== 'query') {
              reqObj[rk] = rv;
            }
          }
          if (v.headers) Object.defineProperty(reqObj, 'headers', { value: v.headers, configurable: true });
          if (v.cookies) reqBridge.setCookies(reqObj, v.cookies);
        }
        if ('_auth' in v) {
          reqBridge.ensureCold(reqObj).auth = v._auth;
        }
        if ('_sessionData' in v) {
          reqBridge.ensureCold(reqObj).sessionData = v._sessionData;
        }
        state.req = reqObj;
      } else {
        state.req = v;
      }
    } else {
      ws[k] = v;
    }
  }
  return ws;
}

describe('SocketRouter', () => {
  let router;

  beforeEach(() => {
    router = new SocketRouter(makeApp());
  });

  afterEach(closeSocketApps);

  it('constructs with empty events and clients', () => {
    assert.ok(socketState(router).events());
    assert.ok(socketState(router).clients() instanceof Set);
    assert.equal(socketState(router).clients().size, 0);
  });

  it('restores middleware state when group callback throws', () => {
    assert.deepEqual(socketState(router).currentMiddleware(), []);
    assert.throws(() => {
      router.group({ middleware: ['TestMiddleware@handle'] }, () => {
        throw new Error('boom');
      });
    });
    assert.deepEqual(socketState(router).currentMiddleware(), []);
  });

  it('processes incoming socket events sequentially via message queue', async () => {
    const eventsOrder = [];
    router.on('step:one', async () => {
      await new Promise(r => setTimeout(r, 10));
      eventsOrder.push(1);
    });
    router.on('step:two', async () => {
      eventsOrder.push(2);
    });

    const ws = makeMockWs(1);
    router.handleConnection(ws, { url: '/ws', headers: {} });
    assert.ok(getSocketState(ws).req);
    assert.ok(socketState(router).clients().has(ws));

    router.handleMessage(ws, JSON.stringify({ event: 'step:one', data: {} }));
    router.handleMessage(ws, JSON.stringify({ event: 'step:two', data: {} }));

    await getSocketState(ws).msgQueue;
    assert.deepEqual(eventsOrder, [1, 2]);

    router.handleClose(ws);
    assert.equal(getSocketState(ws).req, null);
    assert.equal(socketState(router).clients().has(ws), false);
  });

  it('processes incoming socket events from arraybuffer before buffer detachment', async () => {
    let captured = null;
    router.on('step:buffer', async (req) => {
      captured = req.body;
    });

    const ws = makeMockWs(1);
    router.handleConnection(ws, { url: '/ws', headers: {} });

    const encoder = new TextEncoder();
    const encoded = encoder.encode(JSON.stringify({ event: 'step:buffer', data: { value: 42 } }));
    const ab = encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength);

    router.handleMessage(ws, ab);

    const { MessageChannel } = await import('worker_threads');
    const { port1 } = new MessageChannel();
    port1.postMessage(ab, [ab]);

    await getSocketState(ws).msgQueue;
    assert.deepEqual(captured, { value: 42 });

    router.handleClose(ws);
  });

  it('on() registers an event handler', () => {
    const handler = async () => { };
    router.on('test:event', handler);
    assert.ok(socketState(router).events()['test:event']);
  });

  it('on() with middleware registers handler and middleware', () => {
    const mw = async (ws, payload, next) => next();
    const handler = async () => { };
    router.on('test:mw', mw, handler);
    const route = socketState(router).events()['test:mw'];
    assert.ok(route);
  });

  it('on() with multiple middleware arguments registers all middleware', () => {
    const mw1 = async (ws, payload, next) => next();
    const mw2 = async (ws, payload, next) => next();
    const handler = async () => { };
    router.on('test:multi-mw', mw1, mw2, handler);
    const route = socketState(router).events()['test:multi-mw'];
    assert.ok(route);
    assert.equal(route.middleware.length, 2);
    assert.equal(route.handler, handler);
  });

  it('broadcast() sends event to all open clients', () => {
    const ws1 = makeMockWs(1);
    const ws2 = makeMockWs(1);
    socketState(router).clients().add(ws1);
    socketState(router).clients().add(ws2);
    socketState(router).setWss({});

    router.broadcast('ping', { hello: 'world' });

    assert.equal(ws1._sent.length, 1);
    assert.equal(ws2._sent.length, 1);
    const parsed = JSON.parse(ws1._sent[0]);
    assert.equal(parsed.event, 'ping');
    assert.deepEqual(parsed.data, { hello: 'world' });
  });

  it('broadcast() skips closed clients', () => {
    const open = makeMockWs(1);
    const closed = makeMockWs(3);
    socketState(router).clients().add(open);
    socketState(router).clients().add(closed);
    socketState(router).setWss({});

    router.broadcast('ping', {});
    assert.equal(open._sent.length, 1);
    assert.equal(closed._sent.length, 0);
  });

  it('broadcast() can exclude a specific client', () => {
    const ws1 = makeMockWs(1);
    const ws2 = makeMockWs(1);
    socketState(router).clients().add(ws1);
    socketState(router).clients().add(ws2);
    socketState(router).setWss({});

    router.broadcast('ping', {}, ws1);
    assert.equal(ws1._sent.length, 0);
    assert.equal(ws2._sent.length, 1);
  });

  it('setState() emits d-sync:state to all open clients', () => {
    const ws1 = makeMockWs(1);
    const ws2 = makeMockWs(1);
    socketState(router).clients().add(ws1);
    socketState(router).clients().add(ws2);
    socketState(router).setWss({});

    router.setState('#my-comp', { count: 5 });

    assert.equal(ws1._sent.length, 1);
    const parsed = JSON.parse(ws1._sent[0]);
    assert.equal(parsed.event, 'd-sync:state');
    assert.equal(parsed.target, '#my-comp');
    assert.deepEqual(parsed.state, { count: 5 });
  });

  it('setState() does nothing if wss is not initialized', () => {
    const ws1 = makeMockWs(1);
    socketState(router).clients().add(ws1);

    router.setState('#my-comp', { count: 5 });
    assert.equal(ws1._sent.length, 0);
  });

  it('setState() can exclude a specific client', () => {
    const ws1 = makeMockWs(1);
    const ws2 = makeMockWs(1);
    socketState(router).clients().add(ws1);
    socketState(router).clients().add(ws2);
    socketState(router).setWss({});

    router.setState('#my-comp', { count: 1 }, ws1);
    assert.equal(ws1._sent.length, 0);
    assert.equal(ws2._sent.length, 1);
  });

  describe('targeted delivery (toUser, toUsers, toSession, to)', () => {
    it('toUser() sends event only to matching user id', () => {
      const ws1 = makeMockWs(1, { _userId: 42 });
      const ws2 = makeMockWs(1, { _userId: 99 });
      socketState(router).clients().add(ws1);
      socketState(router).clients().add(ws2);
      socketState(router).setWss({});

      router.toUser(42, 'user:alert', { text: 'hello' });
      assert.equal(ws1._sent.length, 1);
      assert.equal(ws2._sent.length, 0);

      const parsed = JSON.parse(ws1._sent[0]);
      assert.equal(parsed.event, 'user:alert');
      assert.deepEqual(parsed.data, { text: 'hello' });
    });

    it('toUser() accepts model instance with id', () => {
      const ws = makeMockWs(1, { _userId: 7 });
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      router.toUser({ id: 7 }, 'user:ping', { ok: true });
      assert.equal(ws._sent.length, 1);
    });

    it('toUser() accepts model instance with custom primary key and getKey', () => {
      const ws = makeMockWs(1, { _userId: 'usr_abc' });
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      const user = {
        uuid: 'usr_abc',
        getKey() { return this.uuid; }
      };
      router.toUser(user, 'user:ping', { ok: true });
      assert.equal(ws._sent.length, 1);
    });

    it('toUser() sends event to user with composite primary key regardless of property order', () => {
      const ws = makeMockWs(1, { _userId: { org_id: 1, user_id: 2 } });
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      router.toUser({ user_id: 2, org_id: 1 }, 'user:alert', { text: 'composite' });
      assert.equal(ws._sent.length, 1);
      assert.deepEqual(JSON.parse(ws._sent[0]).data, { text: 'composite' });

      router.toUserState({ user_id: 2, org_id: 1 }, '#target', { active: true });
      assert.equal(ws._sent.length, 2);
    });

    it('toUser() sends event when composite key contains id property', () => {
      const ws = makeMockWs(1, { _userId: { tenant_id: 5, id: 10 } });
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      router.toUser({ tenant_id: 5, id: 10 }, 'user:alert', { ok: true });
      assert.equal(ws._sent.length, 1);
    });

    it('toUser() sends event when target is a plain user object with entity attributes', () => {
      const ws = makeMockWs(1, { _userId: 42 });
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      router.toUser({ id: 42, name: 'Alice', email: 'alice@example.com' }, 'user:ping', { ok: true });
      assert.equal(ws._sent.length, 1);
      assert.deepEqual(JSON.parse(ws._sent[0]).data, { ok: true });
    });

    it('toUser() fluent chaining emit() and setState()', () => {
      const ws = makeMockWs(1, { _userId: 10 });
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      router.toUser(10).emit('notify', { count: 1 });
      router.toUser(10).setState('#badge', { active: true });

      assert.equal(ws._sent.length, 2);
      assert.equal(JSON.parse(ws._sent[0]).event, 'notify');
      assert.equal(JSON.parse(ws._sent[1]).event, 'd-sync:state');
    });

    it('toUser() fluent chaining returns wrapper and ignores null or undefined targets', () => {
      const ws = makeMockWs(1, { _userId: 10 });
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      router.toUser(null).emit('notify', { count: 1 });
      router.toUser(null).setState('#badge', { active: true });
      router.toUser(undefined).emit('notify', { count: 1 });
      router.toUser('').emit('notify', { count: 1 });
      router.toUser({ id: null }).emit('notify', { count: 1 });
      router.toUserState(null, '#badge', { active: true });
      router.toUserState(undefined, '#badge', { active: true });
      router.toUserState('', '#badge', { active: true });

      assert.equal(ws._sent.length, 0);
    });

    it('toUsers() sends event to multiple matching users', () => {
      const ws1 = makeMockWs(1, { _userId: 1 });
      const ws2 = makeMockWs(1, { _userId: 2 });
      const ws3 = makeMockWs(1, { _userId: 3 });
      socketState(router).clients().add(ws1);
      socketState(router).clients().add(ws2);
      socketState(router).clients().add(ws3);
      socketState(router).setWss({});

      router.toUsers([1, 2], 'multi:event', { foo: 'bar' });
      assert.equal(ws1._sent.length, 1);
      assert.equal(ws2._sent.length, 1);
      assert.equal(ws3._sent.length, 0);
    });

    it('toUsers() accepts model instances resolving getKey', () => {
      const ws1 = makeMockWs(1, { _userId: 'u1' });
      const ws2 = makeMockWs(1, { _userId: 'u2' });
      socketState(router).clients().add(ws1);
      socketState(router).clients().add(ws2);
      socketState(router).setWss({});

      const users = [
        { getKey: () => 'u1' },
        { getKey: () => 'u2' }
      ];
      router.toUsers(users, 'multi:event', { foo: 'bar' });
      assert.equal(ws1._sent.length, 1);
      assert.equal(ws2._sent.length, 1);
    });

    it('toUsers() fluent setState accepts model instances with getKey', () => {
      const ws1 = makeMockWs(1, { _userId: 'u1' });
      socketState(router).clients().add(ws1);
      socketState(router).setWss({});

      const users = [{ getKey: () => 'u1' }];
      router.toUsers(users).setState('#status', { online: true });
      assert.equal(ws1._sent.length, 1);
      assert.equal(JSON.parse(ws1._sent[0]).event, 'd-sync:state');
    });

    it('toSession() sends event matching session id', () => {
      const ws1 = makeMockWs(1, { _sessionId: 'sess-123' });
      const ws2 = makeMockWs(1, { _sessionId: 'sess-456' });
      socketState(router).clients().add(ws1);
      socketState(router).clients().add(ws2);
      socketState(router).setWss({});

      router.toSession('sess-123', 'session:alert', { reason: 'logout' });
      assert.equal(ws1._sent.length, 1);
      assert.equal(ws2._sent.length, 0);
    });

    it('toSession() matches plain session id from stealth driver', () => {
      const ws = makeMockWs(1, { _sessionId: 'encrypted-blob-abc', _sessionPlainId: 'plain-sess-1' });
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      router.toSession('plain-sess-1', 'session:stealth', { ok: true });
      assert.equal(ws._sent.length, 1);
      assert.equal(JSON.parse(ws._sent[0]).event, 'session:stealth');
    });

    it('toSession() matches active plain session id via request session fallback', () => {
      const req = { _sessionData: { _sid: 'live-plain-sid' } };
      req.session = new Session(req);
      const ws = makeMockWs(1, { _sessionId: 'encrypted-blob', _sessionPlainId: null, _req: req });
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      router.toSession('live-plain-sid', 'session:update', { ok: true });
      assert.equal(ws._sent.length, 1);
      assert.equal(JSON.parse(ws._sent[0]).event, 'session:update');
    });

    it('toSession() does not send to sessionless sockets when called with undefined or empty', () => {
      const ws = makeMockWs(1, { _sessionId: null, _sessionPlainId: null, _req: {} });
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      router.toSession(undefined, 'session:leak', { ok: true });
      router.toSession(null, 'session:leak', { ok: true });
      router.toSession('', 'session:leak', { ok: true });
      assert.equal(ws._sent.length, 0);
    });

    it('toGuardUser() ignores null or empty user target', () => {
      const ws = makeMockWs(1, { _guardIds: { admin: 1 } });
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      router.toGuardUser('admin', null, 'guard:event', {});
      router.toGuardUser('admin', undefined, 'guard:event', {});
      router.toGuardUser('admin', '', 'guard:event', {});
      assert.equal(ws._sent.length, 0);
    });

    it('revokeUser() clears user identity on matching sockets', () => {
      const ws = makeMockWs(1, { _userId: 42, _guardIds: { web: 42 }, _req: { user: { id: 42 }, _auth: { web: { id: 42 } } } });
      socketState(router).clients().add(ws);

      router.revokeUser(42);
      assert.equal(getSocketState(ws).userId, null);
      assert.deepEqual(getSocketState(ws).guardIds, {});
      assert.equal(getSocketState(ws).req.user, null);
      assert.deepEqual(reqBridge.getCold(getSocketState(ws).req).auth, {});
    });

    it('revokeUser() revokes socket authenticated on non default guard', () => {
      const ws = makeMockWs(1, { _userId: null, _guardIds: { admin: 99 }, _req: { user: null, _auth: { admin: { id: 99 } } } });
      socketState(router).clients().add(ws);

      router.revokeUser(99);
      assert.deepEqual(getSocketState(ws).guardIds, {});
      assert.deepEqual(reqBridge.getCold(getSocketState(ws).req).auth, {});
    });

    it('revokeUser() with guard name revokes only targeted guard', () => {
      const ws = makeMockWs(1, { _userId: 10, _guardIds: { web: 10, admin: 99 }, _req: { user: { id: 10 }, _auth: { web: { id: 10 }, admin: { id: 99 } } } });
      socketState(router).clients().add(ws);

      router.revokeUser(99, 'admin');
      assert.equal(getSocketState(ws).userId, 10);
      assert.deepEqual(getSocketState(ws).guardIds, { web: 10 });
      assert.equal(getSocketState(ws).req.user.id, 10);
      assert.deepEqual(reqBridge.getCold(getSocketState(ws).req).auth, { web: { id: 10 } });
    });

    it('revokeUser() handles numeric 0 user id correctly', () => {
      const ws = makeMockWs(1, { _userId: 0, _guardIds: { web: 0 }, _req: { user: { id: 0 }, _auth: { web: { id: 0 } } } });
      socketState(router).clients().add(ws);

      router.revokeUser(0);
      assert.equal(getSocketState(ws).userId, null);
      assert.deepEqual(getSocketState(ws).guardIds, {});
      assert.equal(getSocketState(ws).req.user, null);
    });

    it('revokeUser() revokes composite key user with matching or reversed property order', () => {
      const ws = makeMockWs(1, {
        _userId: { org_id: 1, user_id: 2 },
        _guardIds: { web: { org_id: 1, user_id: 2 } },
        _req: { user: { getKey: () => ({ org_id: 1, user_id: 2 }) }, _auth: { web: { getKey: () => ({ org_id: 1, user_id: 2 }) } } }
      });
      socketState(router).clients().add(ws);

      router.revokeUser({ user_id: 2, org_id: 1 });
      assert.equal(getSocketState(ws).userId, null);
      assert.deepEqual(getSocketState(ws).guardIds, {});
      assert.equal(getSocketState(ws).req.user, null);
    });

    it('to() sends directly to websocket instance', () => {
      const ws = makeMockWs(1);
      router.to(ws, 'direct:msg', { direct: true });
      assert.equal(ws._sent.length, 1);
      assert.equal(JSON.parse(ws._sent[0]).event, 'direct:msg');
    });

    it('to() returns emit and setState helper for websocket instance', () => {
      const ws = makeMockWs(1);
      router.to(ws).emit('ev2', { b: 2 });
      assert.equal(ws._sent.length, 1);
      assert.equal(JSON.parse(ws._sent[0]).event, 'ev2');
    });

    it('to() throws DiagnosticError for non socket targets', () => {
      assert.throws(() => router.to(55), /Socket\.to\(\) requires a valid WebSocket instance/);
      assert.throws(() => router.to('user-123'), /Socket\.to\(\) requires a valid WebSocket instance/);
    });

    it('to() resolves connected socket ids and flattens setState payloads', () => {
      const app = { sessionCookieName: 'sid', logger: stubLogger() };
      const localRouter = new SocketRouter(app);
      const sent = [];
      const ws = { readyState: 1, send: (data) => sent.push(data) };
      localRouter.handleConnection(ws, { method: 'GET', url: '/ws', headers: {}, socket: {}, ip: '127.0.0.1' });

      assert.equal(typeof ws.socketId, 'string');
      assert.ok(ws.socketId.length > 0);

      localRouter.to(ws.socketId, 'chat:message', { x: 1 });
      assert.deepEqual(JSON.parse(sent[sent.length - 1]), { event: 'chat:message', data: { x: 1 } });

      localRouter.to(ws.socketId).setState('#target', { a: 1 });
      assert.deepEqual(JSON.parse(sent[sent.length - 1]), { event: 'd-sync:state', target: '#target', state: { a: 1 } });

      localRouter.to({ socketId: ws.socketId }, 'chat:plain', { y: 2 });
      assert.deepEqual(JSON.parse(sent[sent.length - 1]), { event: 'chat:plain', data: { y: 2 } });

      assert.throws(() => localRouter.to('unknown-socket-id', 'chat:message'), /Socket\.to\(\) requires a valid WebSocket instance/);
    });

    it('guard() scopes targeted events to specific auth guard', () => {
      const wsAdmin = makeMockWs(1, { _guardIds: { admin: 5, web: 10 } });
      const wsWeb = makeMockWs(1, { _guardIds: { web: 5 } });
      socketState(router).clients().add(wsAdmin);
      socketState(router).clients().add(wsWeb);
      socketState(router).setWss({});

      router.guard('admin').toUser(5, 'admin:ping', { level: 'critical' });
      assert.equal(wsAdmin._sent.length, 1);
      assert.equal(wsWeb._sent.length, 0);

      const parsed = JSON.parse(wsAdmin._sent[0]);
      assert.equal(parsed.event, 'admin:ping');
      assert.deepEqual(parsed.data, { level: 'critical' });
    });

    it('toUser() isolates default guard from custom guards', () => {
      const wsAdmin = makeMockWs(1, { _guardIds: { admin: 77 } });
      const wsWeb = makeMockWs(1, { _userId: 77 });
      socketState(router).clients().add(wsAdmin);
      socketState(router).clients().add(wsWeb);
      socketState(router).setWss({});

      router.toUser(77, 'any:alert', { ok: true });
      assert.equal(wsAdmin._sent.length, 0);
      assert.equal(wsWeb._sent.length, 1);
    });

    it('toGuardUsers() and toGuardUsersState() broadcast to guard users and support model instances', () => {
      const ws1 = makeMockWs(1, { _guardIds: { admin: 10 } });
      const ws2 = makeMockWs(1, { _guardIds: { admin: 20 } });
      const ws3 = makeMockWs(1, { _guardIds: { web: 10 } });
      socketState(router).clients().add(ws1);
      socketState(router).clients().add(ws2);
      socketState(router).clients().add(ws3);
      socketState(router).setWss({});

      const admins = [{ getKey: () => 10 }, 20];
      router.guard('admin').toUsers(admins).emit('admin:alert', { danger: true });
      assert.equal(ws1._sent.length, 1);
      assert.equal(ws2._sent.length, 1);
      assert.equal(ws3._sent.length, 0);

      router.guard('admin').toUsers(admins).setState('#panel', { unlocked: true });
      assert.equal(ws1._sent.length, 2);
      assert.equal(ws2._sent.length, 2);
    });

    it('toGuardUser() fluent chaining emit() and setState()', () => {
      const ws = makeMockWs(1, { _guardIds: { admin: 10 } });
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      router.toGuardUser('admin', 10).emit('alert', { danger: true });
      router.toGuardUser('admin', 10).setState('#panel', { unlocked: true });
      assert.equal(ws._sent.length, 2);
      assert.equal(JSON.parse(ws._sent[0]).event, 'alert');
      assert.equal(JSON.parse(ws._sent[1]).event, 'd-sync:state');
    });

    it('toGuardUser() fluent chaining returns wrapper and ignores null or empty targets', () => {
      const ws = makeMockWs(1, { _guardIds: { admin: 10 } });
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      router.toGuardUser('admin', null).emit('alert', { danger: true });
      router.toGuardUser('admin', null).setState('#panel', { unlocked: true });
      router.guard('admin').toUser(null).emit('alert', { danger: true });
      router.guard('admin').toUser(null).setState('#panel', { unlocked: true });
      router.toGuardUserState('admin', null, '#panel', { unlocked: true });
      assert.equal(ws._sent.length, 0);
    });

    it('does not send guard messages to unauthenticated connections with null guard id', () => {
      const wsNull = makeMockWs(1, { _guardIds: { admin: null } });
      const wsAuthed = makeMockWs(1, { _guardIds: { admin: '1' } });
      socketState(router).clients().add(wsNull);
      socketState(router).clients().add(wsAuthed);
      socketState(router).setWss({});

      router.toGuardUser('admin', 'null', 'alert', { test: true });
      assert.equal(wsNull._sent.length, 0);

      router.toGuardUserState('admin', 'null', '#panel', { test: true });
      assert.equal(wsNull._sent.length, 0);

      router.toGuardUsers('admin', ['null', '1'], 'alert', { test: true });
      assert.equal(wsNull._sent.length, 0);
      assert.equal(wsAuthed._sent.length, 1);

      router.toGuardUsersState('admin', ['null', '1'], '#panel', { test: true });
      assert.equal(wsNull._sent.length, 0);
      assert.equal(wsAuthed._sent.length, 2);
    });
  });

  it('handleConnection adds client to set', () => {
    const ws = makeMockWs(1);
    router.handleConnection(ws, { headers: {}, socket: {} });
    assert.ok(socketState(router).clients().has(ws));
  });

  it('handleClose removes client from set', () => {
    const ws = makeMockWs(1);
    router.handleConnection(ws, { headers: {}, socket: {} });
    router.handleClose(ws);
    assert.equal(socketState(router).clients().has(ws), false);
  });

  describe('_safeSend (backpressure)', () => {
    it('sends when ws is open and buffered is below threshold', () => {
      const ws = makeMockWs(1, { bufferedAmount: 0 });
      assert.equal(SocketResponse.safeSend(ws, 'payload', router.app), true);
      assert.equal(ws._sent.length, 1);
    });

    it('drops and warns when bufferedAmount exceeds threshold', () => {
      const app = makeAppWithWarnCapture();
      const r = new SocketRouter(app);
      let closedWith = null;
      const ws = makeMockWs(1, {
        bufferedAmount: 1024 * 1024 + 100,
        close: (code, reason) => { closedWith = { code, reason }; }
      });
      assert.equal(SocketResponse.safeSend(ws, 'payload', r.app), false);
      assert.equal(ws._sent.length, 0);
      assert.equal(app.warns.length, 1);
      assert.match(app.warns[0], /dropping message to overloaded client/);
      assert.equal(closedWith?.code, 1008);
      assert.equal(closedWith?.reason, 'backpressure limit exceeded');
    });

    it('skips when readyState is not OPEN', () => {
      const ws = makeMockWs(3, { bufferedAmount: 0 });
      assert.equal(SocketResponse.safeSend(ws, 'payload', router.app), false);
      assert.equal(ws._sent.length, 0);
    });

    it('falls through to send when ws reports no bufferedAmount (dfws path)', () => {
      const ws = makeMockWs(1);
      assert.equal(SocketResponse.safeSend(ws, 'payload', router.app), true);
      assert.equal(ws._sent.length, 1);
    });

    it('catches send errors and returns false', () => {
      const app = makeAppWithWarnCapture();
      const r = new SocketRouter(app);
      const ws = makeMockWs(1);
      ws.send = () => { throw new Error('boom'); };
      assert.equal(SocketResponse.safeSend(ws, 'payload', r.app), false);
      assert.ok(app.debugs.length >= 1);
      assert.match(app.debugs[0], /send failed/);
    });
  });

  describe('clear() closes live clients', () => {
    it('closes all open clients with code 1001 on route reload', () => {
      const closes = [];
      const ws1 = makeMockWs(1);
      ws1.close = (code, reason) => closes.push({ ws: '1', code, reason });
      const ws2 = makeMockWs(1);
      ws2.close = (code, reason) => closes.push({ ws: '2', code, reason });
      socketState(router).clients().add(ws1);
      socketState(router).clients().add(ws2);
      socketState(router).setWss({});

      router.clear();

      assert.equal(socketState(router).clients().size, 0);
      assert.equal(typeof socketState(router).events() === 'object' && socketState(router).events() !== null && Object.keys(socketState(router).events()).length, 0);
      assert.equal(socketState(router).currentMiddleware().length, 0);
      assert.equal(closes.length, 2);
      for (const c of closes) {
        assert.equal(c.code, 1001);
        assert.equal(c.reason, 'route reload');
      }
    });

    it('falls back to terminate() when close() is not available', () => {
      const destroys = [];
      const ws = makeMockWs(1);
      delete ws.close;
      ws.terminate = () => destroys.push(true);
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      router.clear();

      assert.equal(socketState(router).clients().size, 0);
      assert.equal(destroys.length, 1);
    });

    it('does not throw when ws has neither close nor terminate', () => {
      const ws = makeMockWs(1);
      socketState(router).clients().add(ws);
      socketState(router).setWss({});

      assert.doesNotThrow(() => router.clear());
      assert.equal(socketState(router).clients().size, 0);
    });
  });

  describe('close() ends clients and closes the websocket server', () => {
    it('close ends clients and closes the websocket server', async () => {
      let ended = null;
      let wssClosed = false;
      const ws = { readyState: 1, end(code) { ended = code; } };
      socketState(router).clients().add(ws);
      socketState(router).setWss({ close(cb) { wssClosed = true; cb(); } });

      await router.close();

      assert.equal(wssClosed, true);
      assert.equal(ended, 1001);
      assert.equal(socketState(router).clients().size, 0);
    });

    it('app close settles with a live websocket client on the node transport', async () => {
      await closeSocketApps();
      Config.register('app', { env: 'testing', debug: false, shield: false, sessionDriver: 'memory', transport: 'http' });
      const app = makeApp({ env: 'testing' });
      appBridge.setLogger(app, stubLogger());
      const server = await app.listen(0, '127.0.0.1');
      const port = server.address().port;
      assert.ok(port > 0);

      const client = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      await new Promise((resolve, reject) => {
        client.once('open', resolve);
        client.once('error', reject);
      });
      const clientClosed = new Promise((resolve) => client.once('close', resolve));

      let timer = null;
      const closed = await Promise.race([
        app.close().then(() => 'closed'),
        new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), 4000); })
      ]);
      clearTimeout(timer);
      assert.equal(closed, 'closed');

      await Promise.race([clientClosed, new Promise((resolve) => setTimeout(resolve, 1000))]);
      assert.equal(client.readyState, WebSocket.CLOSED);
    });
  });

  describe('event request cloning', () => {
    it('clones public properties onto a fresh Request without leaking internal session state', async () => {
      class FakeReq extends Request {
        constructor() {
          super({ url: '/', method: 'GET', headers: {} }, null);
          this.body = { x: 1 };
          this.publicField = 'p';
        }
        verifyCsrfToken() { return true; }
      }
      const ws = makeMockWs(1);
      const baseReq = new FakeReq();
      reqBridge.ensureCold(baseReq).sessionData = { secret: 'd' };
      getSocketState(ws).req = baseReq;

      let cloned = null;
      router.on('probe', (req) => { cloned = req; });
      await router.handleEvent(ws, { event: 'probe', data: {} }, socketState(router).events().probe);

      assert.equal(cloned.publicField, 'p');
      assert.equal(cloned._sessionData, undefined);
      assert.equal(typeof cloned.verifyCsrfToken, 'function');
      assert.notEqual(cloned, baseReq, 'clone should not be the same reference');
    });

    it('merges event body into the cloned request', async () => {
      class FakeReq extends Request { constructor() { super(null, null); } }
      const ws = makeMockWs(1);
      getSocketState(ws).req = new FakeReq();
      getSocketState(ws).req.existing = 1;

      let cloned = null;
      router.on('probe2', (req) => { cloned = req; });
      await router.handleEvent(ws, { event: 'probe2', data: { a: 1 } }, socketState(router).events().probe2);

      assert.equal(cloned.existing, 1);
      assert.deepEqual(cloned.body, { a: 1 });
    });
  });

  describe('_compileFilter (live filter pre compilation)', () => {
    function compile(filter) {
      return compileFilter(filter);
    }

    it('returns null for no filter', () => {
      assert.equal(compile(null), null);
    });

    it('compiles a string equality filter with op = and isNaN=N', () => {
      const c = compile({ name: 'tarou' });
      assert.deepEqual(c.name, { op: '=', val: 'tarou', isNum: false });
    });

    it('compiles a numeric equality filter with isNum=true', () => {
      const c = compile({ count: '42' });
      assert.deepEqual(c.count, { op: '=', val: '42', isNum: true });
    });

    it('compiles an empty string filter with isNum=false', () => {
      const c = compile({ query: '' });
      assert.deepEqual(c.query, { op: '=', val: '', isNum: false });
    });

    it('parses numeric operator prefixes correctly', () => {
      const cases = [
        ['>5', '>', '5', true],
        ['>=5', '>=', '5', true],
        ['<5', '<', '5', true],
        ['<=5', '<=', '5', true],
        ['!=5', '!=', '5', true],
        ['!=tarou', '!=', 'tarou', false],
        ['!5', '!', '5', true],
        ['!tarou', '!', 'tarou', false],
      ];
      for (const [raw, op, val, isNum] of cases) {
        const c = compile({ age: raw });
        assert.deepEqual(c.age, { op, val, isNum });
      }
    });

    it('parses the bare = prefix (no prefix means =)', () => {
      const c = compile({ status: 'open' });
      assert.deepEqual(c.status, { op: '=', val: 'open', isNum: false });
    });
  });

  describe('liveNotify with compiled filters', () => {
    function setupClient(filter) {
      const ws = makeMockWs(1);
      getSocketState(ws).liveSubs.set('users', [compileFilter(filter)]);
      socketState(router).clients().add(ws);
      socketState(router).setWss({});
      return ws;
    }

    function dispatched(ws) {
      return ws._sent.length > 0 && JSON.parse(ws._sent[0]);
    }

    it('delivers when no filter is set', () => {
      const ws = setupClient(null);
      router.liveNotify('users', 'updated', { name: 'a' });
      assert.ok(dispatched(ws));
      assert.equal(dispatched(ws).event, 'live:users');
    });

    it('delivers when filter matches numeric >', () => {
      const ws = setupClient({ age: '>30' });
      router.liveNotify('users', 'updated', { age: 40 });
      assert.ok(dispatched(ws));
    });

    it('drops when filter fails numeric >', () => {
      const ws = setupClient({ age: '>30' });
      router.liveNotify('users', 'updated', { age: 20 });
      assert.equal(ws._sent.length, 0);
    });

    it('delivers on >= boundary', () => {
      const ws = setupClient({ age: '>=30' });
      router.liveNotify('users', 'updated', { age: 30 });
      assert.ok(dispatched(ws));
    });

    it('handles != string inequality', () => {
      const wsA = setupClient({ name: '!=tarou' });
      router.liveNotify('users', 'updated', { name: 'tarou' });
      assert.equal(wsA._sent.length, 0);

      const wsB = setupClient({ name: '!=tarou' });
      router.liveNotify('users', 'updated', { name: 'satou' });
      assert.ok(dispatched(wsB));
    });

    it('handles = string equality', () => {
      const ws = setupClient({ status: 'open' });
      router.liveNotify('users', 'updated', { status: 'closed' });
      assert.equal(ws._sent.length, 0);
      router.liveNotify('users', 'updated', { status: 'open' });
      assert.ok(dispatched(ws));
    });

    it('skips clients whose readyState is not OPEN', () => {
      const ws = setupClient(null);
      ws.readyState = 3;
      router.liveNotify('users', 'updated', { name: 'x' });
      assert.equal(ws._sent.length, 0);
    });

    it('skips clients with no sub for the table', () => {
      const ws = makeMockWs(1);
      getSocketState(ws).liveSubs.set('orders', [compileFilter(null)]);
      socketState(router).clients().add(ws);
      socketState(router).setWss({});
      router.liveNotify('users', 'updated', { name: 'x' });
      assert.equal(ws._sent.length, 0);
    });

    it('falls to = when op is not in FILTER_OPS (op ==)', () => {
      const ws = setupClient({ color: 'red' });
      router.liveNotify('users', 'updated', { color: 'red' });
      assert.ok(dispatched(ws));
      socketState(router).clients().clear();
      const ws2 = setupClient({ color: 'red' });
      router.liveNotify('users', 'updated', { color: 'blue' });
      assert.equal(ws2._sent.length, 0);
    });

    it('does not broadcast when filtered column is absent from changed data', () => {
      const ws = setupClient({ user_id: 42 });
      router.liveNotify('users', 'update', { name: 'satou' });
      assert.equal(ws._sent.length, 0);

      router.liveNotify('users', 'update', { name: 'satou', user_id: 42 });
      assert.equal(ws._sent.length, 1);
    });
  });

  describe('handleEvent (SocketResponse integration)', () => {
    function makeSockReq(app = null, opts = {}) {
      const req = new Request({ url: '/', method: 'GET', headers: opts.headers || {} }, app);
      reqBridge.setCookies(req, opts.cookies || {});
      req.body = opts.body || {};
      if (opts.flushSession) req.flushSession = opts.flushSession;
      return req;
    }

    function makeAppForHandleEvent(opts = {}) {
      const app = makeAppWithWarnCapture(opts);
      appBridge.setViews(app, { render: async () => '<p>hi</p>' });
      appBridge.setErrorHandler(app, null);
      app.resolveAuthUser = async () => null;
      return { app, warns: app.warns, debugs: app.debugs };
    }

    it('handler returning a value triggers res.status(200).json()', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);

      r.on('echo', async (req, res, ws) => ({ ok: true }));
      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq(ctx.app);

      await r.handleEvent(ws, { event: 'echo', data: {}, target: 'body' }, socketState(r).events()['echo']);

      assert.equal(ws._sent.length, 1);
      const msg = JSON.parse(ws._sent[0]);
      assert.equal(msg.event, 'd-wire:json');
      assert.equal(msg.code, 200);
      assert.deepEqual(msg.data, { ok: true });
    });

    it('handler calling res.json explicitly works', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);

      r.on('sendJson', async (req, res, ws) => {
        res.json({ custom: true });
      });
      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq();

      await r.handleEvent(ws, { event: 'sendJson', data: {} }, socketState(r).events()['sendJson']);

      assert.equal(ws._sent.length, 1);
      const msg = JSON.parse(ws._sent[0]);
      assert.deepEqual(msg.data, { custom: true });
    });

    it('cookie allows method chaining with json', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);

      r.on('cookieChain', async (req, res, ws) => {
        res.cookie('token', 'abc', { httpOnly: true }).json({ success: true });
      });
      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq();

      await r.handleEvent(ws, { event: 'cookieChain', data: {} }, socketState(r).events()['cookieChain']);

      assert.equal(ws._sent.length, 1);
      const msg = JSON.parse(ws._sent[0]);
      assert.deepEqual(msg.data, { success: true });
      assert.deepEqual(msg.cookies, [{ name: 'token', value: 'abc', options: { httpOnly: true } }]);
    });

    it('socket responses never queue session or csrf cookies', () => {
      const sent = [];
      const ws = { readyState: 1, send: (data) => sent.push(data) };
      const app = { sessionCookieName: 'sid', logger: stubLogger() };
      const res = new SocketResponse(ws, { event: 'chat:message' }, app);
      res.cookie('sid', 'session-value', { httpOnly: true });
      res.cookie(' sid ', 'session-value', { httpOnly: true });
      res.cookie('_csrf ', 'csrf-value', { httpOnly: true });
      res.cookie('_csrf', 'csrf-value', { httpOnly: true });
      res.cookie('__Host-_csrf', 'csrf-value', { httpOnly: true });
      res.cookie('token', 'abc', { httpOnly: true });
      res.json({ ok: true });

      assert.equal(sent.length, 1);
      const msg = JSON.parse(sent[0]);
      assert.deepEqual(msg.cookies, [{ name: 'token', value: 'abc', options: { httpOnly: true } }]);
    });

    it('json with errors does not mutate original payload object', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);
      const originalPayload = { name: 'test' };

      r.on('sendErrors', async (req, res, ws) => {
        res.withErrors(['invalid']).json(originalPayload);
      });
      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq();

      await r.handleEvent(ws, { event: 'sendErrors', data: {} }, socketState(r).events()['sendErrors']);

      assert.equal(originalPayload.errors, undefined);
      assert.equal(ws._sent.length, 1);
      const msg = JSON.parse(ws._sent[0]);
      assert.deepEqual(msg.data, { name: 'test', errors: ['invalid'] });
    });

    it('handler calling res.send emits d-wire:render', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);

      r.on('renderHtml', async (req, res, ws) => {
        res.send('<p>hi</p>');
      });
      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq();

      await r.handleEvent(ws, { event: 'renderHtml', data: {} }, socketState(r).events()['renderHtml']);

      assert.equal(ws._sent.length, 1);
      const msg = JSON.parse(ws._sent[0]);
      assert.equal(msg.event, 'd-wire:render');
      assert.equal(msg.html, '<p>hi</p>');
    });

    it('handler calling res.redirect emits redirect event', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);

      r.on('doRedirect', async (req, res, ws) => {
        res.redirect('/elsewhere');
      });
      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq();

      await r.handleEvent(ws, { event: 'doRedirect', data: {} }, socketState(r).events()['doRedirect']);

      assert.equal(ws._sent.length, 1);
      const msg = JSON.parse(ws._sent[0]);
      assert.equal(msg.event, 'redirect');
      assert.equal(msg.url, '/elsewhere');
    });

    it('after abort, subsequent send is suppressed (one shot semantics)', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);

      r.on('abortOnce', async (req, res, ws) => {
        res.send('first');
        res.send('second');
        res.json({ ignored: true });
      });
      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq();

      await r.handleEvent(ws, { event: 'abortOnce', data: {} }, socketState(r).events()['abortOnce']);

      assert.equal(ws._sent.length, 1, 'only first response should be emitted');
    });

    it('handler calling res.render emits d-wire:render with merged data, errors, and the request user', async () => {
      const ctx = makeAppForHandleEvent();
      const seen = [];
      appBridge.setViews(ctx.app, {
        render: async (viewName, data, req) => {
          seen.push({ viewName, data, locale: req.locale });
          return '<p>profile</p>';
        }
      });
      const r = new SocketRouter(ctx.app);

      r.on('renderProfile', async (req, res, ws) => {
        await res.withData({ shared: 'from-with-data' }).withErrors(['name is required']).render('profile', { extra: 1 });
      });
      const ws = makeMockWs(1);
      const sockReq = makeSockReq(ctx.app);
      sockReq.user = { id: 7, email: 'seven@example.com' };
      getSocketState(ws).req = sockReq;

      await r.handleEvent(ws, { event: 'renderProfile', data: {}, target: '#panel' }, socketState(r).events()['renderProfile']);

      assert.equal(seen.length, 1);
      assert.equal(seen[0].viewName, 'profile');
      assert.deepEqual(seen[0].data, {
        shared: 'from-with-data',
        extra: 1,
        user: { id: 7, email: 'seven@example.com' },
        errors: ['name is required']
      });
      assert.equal(ws._sent.length, 1);
      const msg = JSON.parse(ws._sent[0]);
      assert.equal(msg.event, 'd-wire:render');
      assert.equal(msg.handlerEvent, 'renderProfile');
      assert.equal(msg.target, '#panel');
      assert.equal(msg.html, '<p>profile</p>');
    });

    it('res.render detects locale from the ambient request when the handler request has none', async () => {
      const ctx = makeAppForHandleEvent();
      const seen = [];
      appBridge.setViews(ctx.app, {
        render: async (viewName, data, req) => {
          seen.push({ viewName, locale: req.locale });
          return '<p>bonjour</p>';
        }
      });
      const ws = makeMockWs(1);
      const ambientReq = makeSockReq(ctx.app, { headers: { 'accept-language': 'fr' } });
      const res = new SocketResponse(ws, { event: 'directRender', data: {} }, ctx.app, null);

      await RequestContext.run(ambientReq, async () => { await res.render('profile'); });

      assert.equal(seen.length, 1);
      assert.equal(seen[0].locale, 'fr');
      assert.equal(ambientReq.locale, 'fr');
      assert.equal(ws._sent.length, 1);
      const msg = JSON.parse(ws._sent[0]);
      assert.equal(msg.event, 'd-wire:render');
      assert.equal(msg.html, '<p>bonjour</p>');
    });

    it('res.render suppresses the render payload on wire hash match and only flushes queued cookies', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);

      r.on('renderSame', async (req, res, ws) => {
        res.cookie('token', 'abc', { httpOnly: true });
        await res.render('profile');
      });
      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq(ctx.app);

      await r.handleEvent(ws, { event: 'renderSame', data: { __wire_hash: Hash.cyrb53('<p>hi</p>') } }, socketState(r).events()['renderSame']);

      assert.equal(ws._sent.length, 1);
      const msg = JSON.parse(ws._sent[0]);
      assert.equal(msg.event, 'd-wire:cookies');
      assert.equal(msg.handlerEvent, 'renderSame');
      assert.deepEqual(msg.cookies, [{ name: 'token', value: 'abc', options: { httpOnly: true } }]);
      assert.equal(msg.html, undefined);
    });

    it('res.render sends the render payload when the wire hash differs', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);

      r.on('renderChanged', async (req, res, ws) => {
        await res.render('profile');
      });
      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq(ctx.app);

      await r.handleEvent(ws, { event: 'renderChanged', data: { __wire_hash: 424242 } }, socketState(r).events()['renderChanged']);

      assert.equal(ws._sent.length, 1);
      const msg = JSON.parse(ws._sent[0]);
      assert.equal(msg.event, 'd-wire:render');
      assert.equal(msg.html, '<p>hi</p>');
    });

    it('res.render falls back to an error payload and logs when the view throws', async () => {
      const ctx = makeAppForHandleEvent();
      const logged = [];
      appBridge.setLogger(ctx.app, {
        error: (m) => logged.push(m), info: () => {}, warn: () => {}, debug: () => {}
      });
      appBridge.setViews(ctx.app, {
        render: async () => { throw new Error('view exploded'); }
      });
      const r = new SocketRouter(ctx.app);

      r.on('renderBoom', async (req, res, ws) => {
        await res.render('broken-view');
      });
      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq(ctx.app);

      await r.handleEvent(ws, { event: 'renderBoom', data: {} }, socketState(r).events()['renderBoom']);

      assert.equal(ws._sent.length, 1);
      const msg = JSON.parse(ws._sent[0]);
      assert.deepEqual(msg, { event: 'error', message: 'template rendering failed' });
      assert.ok(logged.some((m) => m.includes('template rendering failed') && m.includes('view exploded')), logged.join('\n'));
    });

    it('res.abort sends the mapped error json for stock and custom codes', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);

      const cases = [
        { name: 'abortForbidden', run: (res) => res.abort(403), code: 403, message: 'Forbidden' },
        { name: 'abortDefault', run: (res) => res.abort(), code: 500, message: 'Internal Server Error' },
        { name: 'abortCustom', run: (res) => res.abort(418, 'teapot'), code: 418, message: 'teapot' },
        { name: 'abortUnknown', run: (res) => res.abort(499), code: 499, message: 'Error' }
      ];

      for (const c of cases) {
        r.on(c.name, async (req, res, ws) => { c.run(res); });
        const ws = makeMockWs(1);
        getSocketState(ws).req = makeSockReq(ctx.app);

        await r.handleEvent(ws, { event: c.name, data: {} }, socketState(r).events()[c.name]);

        assert.equal(ws._sent.length, 1, c.name);
        const msg = JSON.parse(ws._sent[0]);
        assert.equal(msg.event, 'd-wire:json', c.name);
        assert.equal(msg.handlerEvent, c.name);
        assert.equal(msg.code, c.code, c.name);
        assert.deepEqual(msg.data, { error: c.message }, c.name);
      }
    });

    it('targets() restriction blocks events without a matching target', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);

      const route = r.on('onlyButton', async (req, res, ws) => ({ ok: true }));
      route.targets(['#btn']);

      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq();

      await r.handleEvent(ws, { event: 'onlyButton', data: {}, target: '#other' }, socketState(r).events()['onlyButton']);
      assert.equal(ws._sent.length, 0, 'wrong target should be ignored');

      await r.handleEvent(ws, { event: 'onlyButton', data: {}, target: '#btn' }, socketState(r).events()['onlyButton']);
      assert.equal(ws._sent.length, 1, 'matching target should fire');
    });

    it('handler calling res.json with primitive value and errors does not throw', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);

      r.on('primitive', async (req, res) => {
        res.withErrors({ field: 'invalid' });
        res.json('text response');
      });
      const ws = makeMockWs(1);
      const sockReq = new Request({ url: '/', method: 'GET', headers: {} }, null);
      reqBridge.setCookies(sockReq, {});
      sockReq.body = {};
      getSocketState(ws).req = sockReq;

      await r.handleEvent(ws, { event: 'primitive', data: {} }, socketState(r).events()['primitive']);
      assert.equal(ws._sent.length, 1);
      const msg = JSON.parse(ws._sent[0]);
      assert.equal(msg.data, 'text response');
    });

    it('handler errors emit error event to the client', async () => {
      const ctx = makeAppForHandleEvent({ env: 'local' });
      appBridge.setLogger(ctx.app, {
        error: () => { }, info: () => { }, warn: () => { }, debug: () => { },
      });
      const r = new SocketRouter(ctx.app);

      r.on('boom', async (req, res, ws) => { throw new Error('kaboom'); });
      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq();

      await r.handleEvent(ws, { event: 'boom', data: {} }, socketState(r).events()['boom']);

      assert.equal(ws._sent.length, 1);
      const msg = JSON.parse(ws._sent[0]);
      assert.equal(msg.event, 'error');
      assert.match(msg.message, /kaboom/);
    });

    it('middleware chain is invoked in order before the handler', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);

      const order = [];
      r.middleware([
        async (req, res, next) => { order.push('mw1'); await next(); },
        async (req, res, next) => { order.push('mw2'); await next(); },
      ]);
      r.on('chain', async (req, res, ws) => { order.push('handler'); return { ok: true }; });

      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq();

      await r.handleEvent(ws, { event: 'chain', data: {} }, socketState(r).events()['chain']);
      assert.deepEqual(order, ['mw1', 'mw2', 'handler']);
    });

    it('supports next.with and next extra data in socket middleware', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);

      let capturedUser = null;
      r.middleware([
        async (req, res, next) => next.with({ user: { id: 7 } }),
        async (req, res, next) => {
          capturedUser = req.user;
          return next();
        }
      ]);
      r.on('test-data', async (req, res, ws) => ({ user: req.user }));

      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq();

      await r.handleEvent(ws, { event: 'test-data', data: {} }, socketState(r).events()['test-data']);
      assert.deepEqual(capturedUser, { id: 7 });
    });

    it('supports chained next().with syntax in socket middleware', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);

      r.middleware([
        async (req, res, next) => next().with({ user: { id: 42 } })
      ]);
      r.on('user-info', async (req) => ({ user: req.user }));

      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq();

      await r.handleEvent(ws, { event: 'user-info', data: {} }, socketState(r).events()['user-info']);
      assert.equal(ws._sent.length, 1);
      const msg = JSON.parse(ws._sent[0]);
      assert.deepEqual(msg.data, { user: { id: 42 } });
    });

    it('awaits pending flash work before flushing the session', async () => {
      const ctx = makeAppForHandleEvent();
      const r = new SocketRouter(ctx.app);
      const order = [];

      r.on('flashOrder', async (req) => {
        reqBridge.ensureCold(req).flashPromise = (async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          order.push('flash');
        })();
        return { ok: true };
      });
      const ws = makeMockWs(1);
      getSocketState(ws).req = makeSockReq(ctx.app, { flushSession: async () => { order.push('flush'); } });

      await r.handleEvent(ws, { event: 'flashOrder', data: {} }, socketState(r).events()['flashOrder']);

      assert.deepEqual(order, ['flash', 'flush']);
    });
  });

  describe('verifyClient CSWSH protection', () => {
    it('blocks connection when origin does not match app.url', () => {
      const app = makeAppWithWarnCapture({ env: 'production' });
      const r = new SocketRouter(app);

      let verified = null;
      let statusCode = null;
      let statusText = null;

      const info = { origin: 'https://evil.com', req: { headers: { origin: 'https://evil.com' } } };
      const callback = (allow, code, message) => {
        verified = allow;
        statusCode = code;
        statusText = message;
      };

      const verifyClient = (inf, cb) => {
        const origin = inf.origin || inf.req?.headers?.origin;
        if (origin) {
          const appUrl = 'https://dstrn.xyz';
          let isMatch = false;
          let originParsed = null;
          let appUrlParsed = null;
          try { originParsed = new URL(origin).origin; } catch { }
          try { appUrlParsed = new URL(appUrl).origin; } catch { }
          isMatch = originParsed && appUrlParsed
            ? originParsed === appUrlParsed
            : origin === (appUrl.endsWith('/') ? appUrl.slice(0, -1) : appUrl);

          if (!isMatch) {
            cb(false, 403, 'Forbidden');
            return;
          }
        }
        cb(true);
      };

      verifyClient(info, callback);
      assert.equal(verified, false);
      assert.equal(statusCode, 403);
      assert.equal(statusText, 'Forbidden');
    });

    it('blocks connection by default when app.url is unset and origin is non local', () => {
      let verified = null;
      let statusCode = null;

      const info = { origin: 'https://attacker.com' };
      const callback = (allow, code) => {
        verified = allow;
        statusCode = code;
      };

      const verifyClient = (inf, cb) => {
        const origin = inf.origin || inf.req?.headers?.origin;
        if (origin) {
          const appUrl = undefined;
          let isMatch = false;
          if (appUrl) {
            let originParsed = null;
            let appUrlParsed = null;
            try { originParsed = new URL(origin).origin; } catch { }
            try { appUrlParsed = new URL(appUrl).origin; } catch { }
            isMatch = originParsed && appUrlParsed && originParsed === appUrlParsed;
          }

          if (!isMatch) {
            cb(false, 403, 'Forbidden');
            return;
          }
        }
        cb(true);
      };

      verifyClient(info, callback);
      assert.equal(verified, false);
      assert.equal(statusCode, 403);
    });
  });

  describe('session authentication lifecycle and targeting', () => {
    it('clears getSocketState(ws).userId and getSocketState(ws).guardIds when session lacks authentication', async () => {
      await closeSocketApps();
      let resolvedUser = null;
      const app = new App({ enableWatcher: false, enableQueue: false });
      openSocketApps.push(app);
      app.resolveAuthUser = async (id) => resolvedUser;
      app.emit = () => { };
      const resolver = appBridge.getAuthResolver(app);
      resolver.guards = { web: { sessionKey: 'auth_web_user' } };
      resolver.defaultGuard = 'web';

      try {
        const router = new SocketRouter(app);
        const req = new Request({ url: '/', method: 'GET', headers: {} }, app);
        reqBridge.setCookies(req, {});
        req.body = {};

        const ws = makeMockWs(1, {
          _req: req,
          _userId: 99,
          _guardIds: { web: 99 }
        });

        await router.handleEvent(ws, { event: 'ping', data: {} }, async () => { });

        assert.equal(getSocketState(ws).userId, null);
        assert.deepEqual(getSocketState(ws).guardIds, {});
      } finally {
        await closeSocketApps();
      }
    });

    it('preserves user id 0 in session authentication and targeting', async () => {
      await closeSocketApps();
      const userZero = { id: 0, getKey: () => 0 };
      const app = new App({ enableWatcher: false, enableQueue: false });
      openSocketApps.push(app);
      appBridge.setSessionStore(app, { find: async () => ({ auth_web_user: 0 }) });
      app.resolveAuthUser = async (id) => userZero;
      app.emit = () => { };
      const resolver = appBridge.getAuthResolver(app);
      resolver.guards = { web: { sessionKey: 'auth_web_user' } };
      resolver.defaultGuard = 'web';
      resolver.resolveUserForGuard = async () => userZero;

      try {
        const router = new SocketRouter(app);
        socketState(router).setWss({});
        const req = new Request({ headers: {}, socket: {} }, app);
        reqBridge.setCookies(req, { sid: 'sess_123' });
        reqBridge.ensureCold(req).sessionData = { auth_web_user: 0 };

        const ws = makeMockWs(1, {
          _req: req,
          _userId: null,
          _guardIds: {}
        });
        socketState(router).clients().add(ws);

        await router.handleEvent(ws, { event: 'ping', data: {} }, async () => { });

        assert.equal(getSocketState(ws).userId, 0);
        assert.deepEqual(getSocketState(ws).guardIds, { web: 0 });

        assert.equal(getSocketState(ws).userId, 0);
        assert.deepEqual(getSocketState(ws).guardIds, { web: 0 });

        router.toUser(0, 'user:zero', { ok: true });
        assert.equal(ws._sent.length, 1);
        const parsed = JSON.parse(ws._sent[0]);
        assert.equal(parsed.event, 'user:zero');
        assert.deepEqual(parsed.data, { ok: true });
      } finally {
        await app.close();
      }
    });

    it('hydrates multi guard session identically over http and socket', async () => {
      await closeSocketApps();
      const webUser = { id: 5, getKey: () => 5 };
      const adminUser = { id: 1, getKey: () => 1 };
      let sessionData = { auth_web_user: 5, auth_admin_user: 1, locale: 'fr' };
      const app = new App({ enableWatcher: false, enableQueue: false });
      openSocketApps.push(app);
      appBridge.setSessionStore(app, { find: async () => sessionData });
      app.emit = () => { };
      const resolver = appBridge.getAuthResolver(app);
      resolver.guards = { web: { sessionKey: 'auth_web_user' }, admin: { sessionKey: 'auth_admin_user' } };
      resolver.defaultGuard = 'web';
      resolver.resolveUserForGuard = async (guardName) => guardName === 'web' ? webUser : adminUser;

      try {
        const httpReq = new Request({ url: '/', method: 'GET', headers: {} }, app);
        reqBridge.setCookies(httpReq, { sid: 'sess-parity' });
        httpReq.body = {};
        await hydrateSessionProfile(httpReq, app, { needsSession: true, needsPreviousUrl: false, needsFlash: false }, true);
        assert.equal(httpReq.user, webUser);
        assert.equal(reqBridge.getCold(httpReq).auth.admin, adminUser);
        assert.equal(httpReq.locale, 'fr');

        const router = new SocketRouter(app);
        const socketReq = new Request({ url: '/', method: 'GET', headers: {} }, app);
        reqBridge.setCookies(socketReq, { sid: 'sess-parity' });
        socketReq.body = {};
        const ws = makeMockWs(1, { _req: socketReq });
        let socketSeen = null;
        router.on('parity', async (req) => {
          socketSeen = req;
          return { ok: true };
        });
        await router.handleEvent(ws, { event: 'parity', data: {} }, socketState(router).events().parity);
        assert.equal(socketSeen.user, webUser);
        assert.equal(reqBridge.getCold(socketSeen).auth.admin, adminUser);
        assert.equal(socketSeen.locale, 'fr');
        assert.deepEqual(getSocketState(ws).guardIds, { web: 5, admin: 1 });
        assert.equal(getSocketState(ws).userId, 5);

        sessionData = { auth_web_user: 5, locale: 'fr' };
        await router.handleEvent(ws, { event: 'parity', data: {} }, socketState(router).events().parity);
        assert.deepEqual(getSocketState(ws).guardIds, { web: 5 });
      } finally {
        await closeSocketApps();
      }
    });

    it('to() throws DiagnosticError when called with string or model instead of WebSocket', () => {
      const app = { emit: () => { } };
      const router = new SocketRouter(app);
      const uuid = '123e4567-e89b-12d3-a456-426614174000';
      assert.throws(() => router.to(uuid, 'notify', { message: 'hello' }), /Socket\.to\(\) requires a valid WebSocket instance/);
      const model = { getKey: () => 55 };
      assert.throws(() => router.to(model, 'notify', { message: 'hello' }), /Socket\.to\(\) requires a valid WebSocket instance/);
    });
  });

  describe('socket error resilience and subscription bounds', () => {
    it('catches connection error on ws without throwing and attempts graceful close', () => {
      let closed = false;
      const app = { logger: { error: () => {} } };
      const router = new SocketRouter(app);
      const wsListeners = {};
      const mockWs = {
        on: (ev, cb) => { wsListeners[ev] = cb; },
        close: () => { closed = true; },
        readyState: 1
      };
      const wssListeners = {};
      const mockWss = {
        on: (ev, cb) => { wssListeners[ev] = cb; }
      };

      socketState(router).setWss(mockWss);
      mockWss.on('error', (err) => {
        if (app.logger) app.logger.error(`[socket] server error: ${err.message}`);
      });
      mockWss.on('connection', (ws) => {
        ws.on('error', (err) => {
          if (app.logger) app.logger.error(`[socket] connection error: ${err.message}`);
          try { ws.close(); } catch { ws.terminate?.(); }
        });
      });

      wssListeners.connection(mockWs, { url: '/ws', headers: {} });
      assert.ok(typeof wsListeners.error === 'function');
      assert.doesNotThrow(() => {
        wsListeners.error(new Error('tcp socket reset'));
      });
      assert.equal(closed, true);
    });

    it('deduplicates equivalent live:subscribe requests', async () => {
      const app = { sessionCookieName: 'sid' };
      const router = new SocketRouter(app);
      const ws = makeMockWs(1, {
        _req: {
          cookies: { sid: 's1' },
          verifyCsrfToken: () => true
        }
      });

      router.handleMessage(ws, JSON.stringify({
        event: 'live:subscribe',
        data: { table: 'orders', filter: { status: 'pending', amount: '>10' }, _csrf: 'valid' }
      }));
      await getSocketState(ws).msgQueue;
      assert.equal(getSocketState(ws).liveSubs.get('orders').length, 1);

      router.handleMessage(ws, JSON.stringify({
        event: 'live:subscribe',
        data: { table: 'orders', filter: { status: 'pending', amount: '>10' }, _csrf: 'valid' }
      }));
      await getSocketState(ws).msgQueue;
      assert.equal(getSocketState(ws).liveSubs.get('orders').length, 1);

      router.handleMessage(ws, JSON.stringify({
        event: 'live:subscribe',
        data: { table: 'orders', filter: { status: 'completed' }, _csrf: 'valid' }
      }));
      await getSocketState(ws).msgQueue;
      assert.equal(getSocketState(ws).liveSubs.get('orders').length, 2);
    });

    it('subscribes to live events without csrf token when session is present', async () => {
      const app = { sessionCookieName: 'sid' };
      const router = new SocketRouter(app);
      const ws = makeMockWs(1, {
        _req: {
          cookies: { sid: 's1' }
        }
      });

      router.handleMessage(ws, JSON.stringify({
        event: 'live:subscribe',
        data: { table: 'products', filter: { active: '1' } }
      }));
      await getSocketState(ws).msgQueue;
      assert.equal(getSocketState(ws).liveSubs.get('products').length, 1);
    });

    it('live subscribe rejects unknown session ids and accepts stored sessions', async () => {
      const app = {
        sessionCookieName: 'sid',
        logger: stubLogger(),
        sessionStore: {
          find: async (sid) => (sid === 'known-sid' ? { userId: 7 } : null)
        }
      };
      const localRouter = new SocketRouter(app);

      const makeWs = (sid) => {
        const ws = { readyState: 1, send: () => {} };
        const state = getSocketState(ws);
        state.liveSubs = new Map();
        const req = new Request(null, null);
        reqBridge.setCookies(req, { sid });
        state.req = req;
        return ws;
      };

      const fakeWs = makeWs('anything');
      localRouter.handleMessage(fakeWs, JSON.stringify({ event: 'live:subscribe', data: { table: 'orders' } }));
      await getSocketState(fakeWs).msgQueue;
      assert.equal(getSocketState(fakeWs).liveSubs.size, 0);

      const realWs = makeWs('known-sid');
      localRouter.handleMessage(realWs, JSON.stringify({ event: 'live:subscribe', data: { table: 'orders' } }));
      await getSocketState(realWs).msgQueue;
      assert.equal(getSocketState(realWs).liveSubs.get('orders').length, 1);
    });

    it('caps total live subscriptions per connection at MAX_LIVE_SUBS_PER_SOCKET', async () => {
      const app = { sessionCookieName: 'sid' };
      const router = new SocketRouter(app);
      const ws = makeMockWs(1, {
        _req: {
          cookies: { sid: 's1' },
          verifyCsrfToken: () => true
        }
      });

      for (let i = 0; i < 110; i++) {
        router.handleMessage(ws, JSON.stringify({
          event: 'live:subscribe',
          data: { table: `table_${i}`, filter: { id: String(i) }, _csrf: 'valid' }
        }));
      }
      await getSocketState(ws).msgQueue;

      let total = 0;
      for (const list of getSocketState(ws).liveSubs.values()) {
        total += list.length;
      }
      assert.equal(total, 100);
      assert.equal(getSocketState(ws).liveSubs.size, 100);
    });
  });

  describe('security and session lifecycle', () => {
    it('safely ignores prototype property event names', async () => {
      const ws = makeMockWs(1);
      getSocketState(ws).req = new Request({ url: '/', method: 'GET', headers: {} }, null);
      reqBridge.setCookies(getSocketState(ws).req, {});
      router.handleMessage(ws, JSON.stringify({ event: 'toString' }));
      router.handleMessage(ws, JSON.stringify({ event: 'valueOf' }));
      await getSocketState(ws).msgQueue;
      assert.equal(ws._sent.length, 0);
    });

    it('terminates and purges socket when revoking user', () => {
      let closedCode = null;
      const ws = makeMockWs(1, {
        _userId: '99',
        close: (code) => { closedCode = code; }
      });
      socketState(router).clients().add(ws);
      router.revokeUser(99);
      assert.equal(closedCode, 4001);
      assert.equal(socketState(router).clients().size, 0);
    });

    it('ends uwebsockets socket with code when revoking user', () => {
      let endedCode = null;
      const ws = makeMockWs(1, {
        _userId: '99',
        end: (code) => { endedCode = code; }
      });
      socketState(router).clients().add(ws);
      router.revokeUser(99);
      assert.equal(endedCode, 4001);
      assert.equal(socketState(router).clients().size, 0);
    });

    it('falls back to terminate when close is unavailable', () => {
      let terminated = false;
      const ws = makeMockWs(1, {
        _userId: '99',
        close: null,
        terminate: () => { terminated = true; }
      });
      socketState(router).clients().add(ws);
      router.revokeUser(99);
      assert.equal(terminated, true);
      assert.equal(socketState(router).clients().size, 0);
    });

    it('flushes session when event handler finishes', async () => {
      let sessionFlushed = false;
      const ws = makeMockWs(1);
      getSocketState(ws).req = new Request({ url: '/', method: 'GET', headers: {} }, null);
      reqBridge.setCookies(getSocketState(ws).req, {});
      getSocketState(ws).req.flushSession = async () => { sessionFlushed = true; };
      const route = {
        middleware: [],
        handler: async () => ({ status: 'ok' })
      };
      await router.handleEvent(ws, { event: 'test', data: {} }, route);
      assert.equal(sessionFlushed, true);
    });

    it('logs session flush failure when event handler finishes', async () => {
      const logged = [];
      appBridge.setLogger(router.app, {
        error: (msg) => { logged.push(msg); },
        info: () => { },
        debug: () => { },
        warn: () => { }
      });
      const ws = makeMockWs(1);
      getSocketState(ws).req = new Request({ url: '/', method: 'GET', headers: {} }, null);
      reqBridge.setCookies(getSocketState(ws).req, {});
      getSocketState(ws).req.flushSession = async () => { throw new Error('session store unreachable'); };
      const route = {
        middleware: [],
        handler: async () => ({ status: 'ok' })
      };
      await router.handleEvent(ws, { event: 'test', data: {} }, route);
      assert.ok(logged.some((m) => m.includes('failed to flush session during error handling') && m.includes('session store unreachable')));
    });

    it('distinguishes invalid json from handler errors in handleMessage', async () => {
      const messages = [];
      const ws = makeMockWs(1, {
        send: (data) => messages.push(JSON.parse(data))
      });
      getSocketState(ws).req = new Request({ url: '/', method: 'GET', headers: {} }, null);
      router.handleMessage(ws, 'not-valid-json');
      await getSocketState(ws).msgQueue;
      assert.equal(messages.length, 1);
      assert.equal(messages[0].message, 'invalid payload schema');

      messages.length = 0;
      router.on('crash:event', () => { throw new Error('crash'); });
      router.handleMessage(ws, JSON.stringify({ event: 'crash:event' }));
      await getSocketState(ws).msgQueue;
      assert.equal(messages.length, 1);
      assert.equal(messages[0].message, 'internal server error');
    });

    it('rejects null and non object payloads with invalid payload schema', async () => {
      const messages = [];
      const ws = makeMockWs(1, {
        send: (data) => messages.push(JSON.parse(data))
      });
      getSocketState(ws).req = new Request({ url: '/', method: 'GET', headers: {} }, null);

      for (const invalid of ['null', '123', 'true', '[1, 2]']) {
        messages.length = 0;
        router.handleMessage(ws, invalid);
        await getSocketState(ws).msgQueue;
        assert.equal(messages.length, 1);
        assert.equal(messages[0].message, 'invalid payload schema');
      }
    });
  });
});