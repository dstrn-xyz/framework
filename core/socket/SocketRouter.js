/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { createRequire } from 'module';
import { randomUUID } from 'node:crypto';
import { parentPort } from 'worker_threads';
import MiddlewareRunner from '../http/MiddlewareRunner.js';
import RequestContext from '../http/RequestContext.js';
import Request from '../http/Request.js';
import { LocaleManager } from '../support/Locale.js';
import { isAllowedSocketOrigin } from '../support/InternalHelpers.js';
import { serializeModelId, extractTargetId } from '../support/ModelKey.js';
import { resolveModelKey } from '../support/ModelKey.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import SocketResponse from './SocketResponse.js';
import Config from '../support/Config.js';
import { getAppAuthResolver, isAppDebugEnabled } from '../support/AppState.js';
import { getRequestCold, ensureRequestCold, cloneRequestCold, awaitFlash } from '../http/RequestState.js';
import { logSessionFlushFailure, extractSessionGuardIds, resolveSessionAuth } from '../http/RouteRuntime.js';
import {
  registerSocketRouterState,
  getSocketRouterState as socketRouterState,
  getSocketRouterState
} from './SocketRouterState.js';
import { getSocketState, assignRequestData, createDebugState } from '../support/RuntimeState.js';

const require = createRequire(import.meta.url);

const WS_OPEN = 1;
const MAX_LIVE_SUBS_PER_SOCKET = 100;
const FILTER_OP_REGEX = /^([><]=?|!=|!)(.+)$/;
const FILTER_OPS = {
  '>': (a, b) => a > b,
  '<': (a, b) => a < b,
  '>=': (a, b) => a >= b,
  '<=': (a, b) => a <= b,
  '!=': (a, b) => a != b,
  '!': (a, b) => a != b,
  '=': (a, b) => a == b,
};

// sync middleware factories resolve once at registration like http routes, async factories stay unresolved so the runner can await them at dispatch without probing them here
function normalizeSocketEntry(entry) {
  if (!entry || typeof entry !== 'object' || typeof entry.middleware !== 'function') return entry;
  if (entry.middleware.constructor?.name === 'AsyncFunction') return entry;
  const resolved = entry.middleware();
  let isThenable = false;
  try {
    isThenable = Boolean(resolved && typeof resolved.then === 'function');
  } catch {
    return entry;
  }
  if (isThenable) {
    Promise.resolve(resolved).catch(() => { });
    return entry;
  }
  return typeof resolved === 'function' || typeof resolved === 'string' ? resolved : entry;
}

function assertValidSocketEntry(entry) {
  const isValid = typeof entry === 'function'
    || (typeof entry === 'string' && entry.trim().length > 0)
    || (entry !== null && typeof entry === 'object' && typeof entry.middleware === 'function');
  if (!isValid) {
    throw new DiagnosticError(
      'invalid socket handler or middleware: expected function or "Class@method" string',
      {
        for: 'handler',
        received: entry,
        expected: 'a handler function, a "Class@method" string, or an object with a middleware() method',
        tip: 'pass a controller reference like "UserController@handle" or a handler function'
      }
    );
  }
}

function normalizeSocketEntries(entries) {
  return entries.map((entry) => {
    assertValidSocketEntry(entry);
    return normalizeSocketEntry(entry);
  });
}

class SocketRoute {
  #allowedTargets = null;

  constructor(handler, middleware) {
    this.handler = handler;
    this.middleware = middleware;
  }

  targets(selectors) {
    this.#allowedTargets = Array.isArray(selectors) ? selectors : [selectors];
    return this;
  }

  static getAllowedTargets(route) {
    return route instanceof SocketRoute ? route.#allowedTargets : null;
  }
}

export function compileFilter(filter) {
  if (!filter) return null;
  const compiled = {};
  for (const col of Object.keys(filter)) {
    let val = String(filter[col]);
    let op = '=';
    const m = val.match(FILTER_OP_REGEX);
    if (m) { op = m[1]; val = m[2]; }
    compiled[col] = { op, val, isNum: val.trim() !== '' && !isNaN(Number(val)) };
  }
  return compiled;
}

/** websocket event router with middleware support, mirrors the route architecture */
export default class SocketRouter {
  static #extractSocketId(target) {
    if (typeof target === 'string' || typeof target === 'number') return String(target);
    if (!target || typeof target !== 'object') return null;
    const stateId = getSocketState(target)?.socketId;
    if (stateId !== undefined && stateId !== null && stateId !== '') return String(stateId);
    if (typeof target.socketId === 'string' || typeof target.socketId === 'number') return String(target.socketId);
    return null;
  }

  static #extractClientId(client) {
    const clientState = getSocketState(client);
    if (clientState?.userId !== undefined && clientState.userId !== null) {
      return serializeModelId(clientState.userId);
    }
    const user = clientState?.req?.user;
    if (!user) return '';
    return serializeModelId(extractTargetId(user));
  }

  static #filtersEqual(a, b) {
    if (a === b) return true;
    if (!a || !b) return false;
    const keysA = Object.keys(a);
    const keysB = Object.keys(b);
    if (keysA.length !== keysB.length) return false;
    for (const key of keysA) {
      const colA = a[key];
      const colB = b[key];
      if (!colB) return false;
      if (colA.op !== colB.op || colA.val !== colB.val) return false;
    }
    return true;
  }

  static #matchSessionClient(client, sessionId, cookieName) {
    const clientState = getSocketState(client);
    const sid = clientState?.sessionId || clientState?.req?.cookies?.[cookieName];
    const reqCold = clientState?.req ? getRequestCold(clientState.req) : null;
    const plainId = clientState?.sessionPlainId || reqCold?.sessionData?._sid;
    return (sid && sid === sessionId) || (plainId && plainId === sessionId);
  }

  static #matchGuardClient(client, guardName, targetId) {
    const clientState = getSocketState(client);
    const reqCold = clientState?.req ? getRequestCold(clientState.req) : null;
    const gid = clientState?.guardIds?.[guardName] ?? extractTargetId(reqCold?.auth?.[guardName]);
    return gid !== undefined && gid !== null && serializeModelId(gid) === targetId;
  }
  #app;

  /**
   * @param {App} app - the application instance
   */
  constructor(app) {
    this.#app = app;
    registerSocketRouterState(this, {
      events: Object.create(null),
      currentMiddleware: [],
      wss: null,
      clients: new Set()
    });
  }

  get app() { return this.#app; }
  set app(_) { throw DiagnosticError.readonly('socket router', 'app'); }

  clear() {
    socketRouterState(this).events = Object.create(null);
    socketRouterState(this).currentMiddleware = [];
    for (const ws of socketRouterState(this).clients) {
      try {
        if (typeof ws.end === 'function') ws.end(1001, 'route reload');
        else if (typeof ws.close === 'function') ws.close(1001, 'route reload');
        else if (typeof ws.terminate === 'function') ws.terminate();
      } catch (e) {
        if (this.app.logger) this.app.logger.debug(`[socket] teardown client failed: ${e.message}`);
      }
    }
    socketRouterState(this).clients.clear();
  }

  async close() {
    const state = socketRouterState(this);
    const wss = state.wss;
    state.wss = null;
    const clients = [...state.clients];
    state.clients.clear();

    let closePromise = null;
    if (wss && typeof wss.close === 'function') {
      if (wss.close.length > 0) {
        closePromise = new Promise((resolve) => {
          let settled = false;
          const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            if (this.app?.logger?.error) this.app.logger.error('[socket] websocket server close timed out; terminating clients');
            for (const ws of clients) {
              try { ws.terminate?.(); } catch {}
            }
            resolve();
          }, 2000);
          try {
            wss.close(() => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              resolve();
            });
          } catch {
            clearTimeout(timer);
            resolve();
          }
        });
      } else {
        try { wss.close(); } catch {}
      }
    }

    for (const ws of clients) {
      try {
        if (typeof ws.end === 'function') ws.end(1001, 'server shutting down');
        else if (typeof ws.close === 'function') ws.close(1001, 'server shutting down');
        else if (typeof ws.terminate === 'function') ws.terminate();
      } catch (e) {
        if (this.app?.logger?.debug) this.app.logger.debug(`[socket] teardown client failed: ${e.message}`);
      }
    }

    if (closePromise) await closePromise;
  }

  replaceEvents(source) {
    const sourceState = getSocketRouterState(source);
    if (!sourceState) return;
    const state = socketRouterState(this);
    if (!state) return;
    state.events = sourceState.events;
    state.currentMiddleware = sourceState.currentMiddleware;
  }

  /**
   * share the live server and connection set with a replacement router
   * @param {SocketRouter} source
   */
  adoptRuntimeState(source) {
    if (!(source instanceof SocketRouter)) return;
    const sourceState = getSocketRouterState(source);
    const state = socketRouterState(this);
    if (!sourceState || !state) return;
    state.wss = sourceState.wss;
    state.clients = sourceState.clients;
  }

  /**
   * attach an already running websocket server
   * @param {object|null} wss
   */
  attachServer(wss) {
    socketRouterState(this).wss = wss;
  }

  /**
   * registered event routes keyed by wire name
   * @returns {Array<[string, object]>}
   */
  routes() {
    return Object.entries(socketRouterState(this).events);
  }

  #cloneReq(ws, extra = {}) {
    const baseReq = getSocketState(ws).req;
    const req = new Request(null, this.app);
    assignRequestData(req, baseReq);
    assignRequestData(req, extra);
    if (baseReq) cloneRequestCold(baseReq, req);
    req.ws = ws;
    return req;
  }

  /**
   * register a socket event handler
   * @param {string} event - event name (e.g. 'chat:message')
   * @param {string|Array<string|SocketHandler>|SocketHandler} handler - controller reference, inline handler, or an array defining a middleware chain ending with the handler
   * @returns {SocketRouter} chainable
   */
  on(event, ...handlers) {
    let finalHandler;
    const additionalMiddleware = [];
    if (handlers.length === 1 && Array.isArray(handlers[0])) {
      const cloned = [...handlers[0]];
      finalHandler = cloned.pop();
      additionalMiddleware.push(...cloned);
    } else if (handlers.length > 1) {
      finalHandler = handlers[handlers.length - 1];
      for (let i = 0; i < handlers.length - 1; i++) {
        if (Array.isArray(handlers[i])) {
          additionalMiddleware.push(...handlers[i]);
        } else {
          additionalMiddleware.push(handlers[i]);
        }
      }
    } else {
      finalHandler = handlers[0];
    }
    assertValidSocketEntry(finalHandler);
    finalHandler = normalizeSocketEntry(finalHandler);
    const route = new SocketRoute(finalHandler, [...socketRouterState(this).currentMiddleware, ...normalizeSocketEntries(additionalMiddleware)]);
    socketRouterState(this).events[event] = route;
    return route;
  }

  /**
   * group socket events with shared middleware
   * @param {{middleware?: string|string[]}} attributes - group options
   * @param {Function} callback - receives the socket router instance
   */
  group(attributes, callback) {
    if (typeof attributes === 'function' && !callback) {
      callback = attributes;
      attributes = {};
    }
    attributes = attributes || {};
    const previousMiddleware = [...socketRouterState(this).currentMiddleware];
    if (attributes.middleware) {
      const mw = Array.isArray(attributes.middleware) ? attributes.middleware : [attributes.middleware];
      socketRouterState(this).currentMiddleware = socketRouterState(this).currentMiddleware.concat(normalizeSocketEntries(mw));
    }

    try {
      callback(this);
    } finally {
      socketRouterState(this).currentMiddleware = previousMiddleware;
    }
  }

  /**
   * chain a middleware function before subsequent event definitions
   * @param {Function} fn - middleware function (req, res, next)
   * @returns {{group: Function, on: Function}}
   */
  middleware(fn) {
    const previousMiddleware = [...socketRouterState(this).currentMiddleware];
    const entries = Array.isArray(fn) ? fn : [fn];
    socketRouterState(this).currentMiddleware.push(...normalizeSocketEntries(entries));
    const self = this;
    return {
      group(attributes, callback) {
        try {
          self.group(attributes, callback);
        } finally {
          socketRouterState(self).currentMiddleware = previousMiddleware;
        }
      },
      on(event, ...handlers) {
        try {
          return self.on(event, ...handlers);
        } finally {
          socketRouterState(self).currentMiddleware = previousMiddleware;
        }
      }
    };
  }

  /**
   * attach the socket server to an http server
   * @param {http.Server} server - the http server to listen on
   * @returns {Promise<void>}
   */
  async boot(server) {
    let WebSocketServer;
    try {
      ({ WebSocketServer } = require('ws'));
    } catch {
      if (this.app?.logger?.debug) {
        this.app.logger.debug('[socket] ws package not found, skipping websocket attachment for pure node transport');
      }
      return;
    }

    const app = this.app;
    const socketRouter = this;

    const maxPayload = (parseInt(Config.get('socket.maxPayload')) || 1) * 1024 * 1024;
    const wss = new WebSocketServer({
      server,
      maxPayload,
      verifyClient: (info, callback) => {
        const origin = info.origin || info.req?.headers?.origin;
        if (!isAllowedSocketOrigin(origin, app)) {
          callback(false, 403, 'Forbidden');
          return;
        }
        callback(true);
      }
    });
    socketRouterState(this).wss = wss;
    wss.on('error', (err) => {
      if (app.logger) app.logger.error(`[socket] server error: ${err.message}`);
    });

    wss.on('connection', (ws, req) => {
      const mockRawReq = { method: 'GET', url: req.url, headers: req.headers, socket: req.socket, ip: req.socket?.remoteAddress };
      socketRouter.handleConnection(ws, mockRawReq);

      ws.on('error', (err) => {
        if (app.logger) app.logger.error(`[socket] connection error: ${err.message}`);
        try {
          ws.close();
        } catch {
          ws.terminate?.();
        }
      });

      ws.on('message', (data) => {
        socketRouter.handleMessage(ws, data);
      });

      ws.on('close', () => {
        socketRouter.handleClose(ws);
      });
    });
  }

  handleConnection(ws, rawReq) {
    const state = getSocketState(ws);
    state.socketId = randomUUID();
    try { ws.socketId = state.socketId; } catch {}
    state.req = new Request(rawReq, this.app);
    state.liveSubs = new Map();
    state.msgQueue = Promise.resolve();
    this.#trackOpen(ws);
  }

  handleMessage(ws, data) {
    let text;
    try {
      text = typeof data === 'string' ? data : Buffer.from(data).toString();
    } catch (e) {
      if (this.app.logger) this.app.logger.error(`[socket] invalid payload: ${e.message}`);
      SocketResponse.safeSend(ws, JSON.stringify({ event: 'error', message: 'invalid payload schema' }), this.app);
      return;
    }
    const state = getSocketState(ws);
    if (!state.msgQueue) state.msgQueue = Promise.resolve();
    const next = state.msgQueue.then(async () => {
      let payload;
      try {
        payload = JSON.parse(text);
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          throw new Error('payload must be an object');
        }
      } catch (e) {
        if (this.app.logger) this.app.logger.error(`[socket] invalid payload: ${e.message}`);
        SocketResponse.safeSend(ws, JSON.stringify({ event: 'error', message: 'invalid payload schema' }), this.app);
        return;
      }
      if (!payload.event) return;

      try {
        if (state.identityPromise) {
          await state.identityPromise;
        }

        if (payload.event === 'live:subscribe' || payload.event === 'live:unsubscribe') {
          await this.#handleLiveEvent(ws, payload);
          return;
        }

        const route = socketRouterState(this).events[payload.event];
        if (!route) return;

        if (state.req) await this.handleEvent(ws, payload, route);
      } catch (e) {
        if (this.app.logger) this.app.logger.error(`[socket] event error: ${e.message}`);
        SocketResponse.safeSend(ws, JSON.stringify({ event: 'error', message: 'internal server error' }), this.app);
      }
    }).catch(() => { }).finally(() => {
      if (state.msgQueue === next) {
        state.msgQueue = Promise.resolve();
      }
    });
    state.msgQueue = next;
  }

  handleClose(ws) {
    socketRouterState(this).clients.delete(ws);
    const state = getSocketState(ws);
    if (state?.req) {
      state.req = null;
    }
  }

  async #handleLiveEvent(ws, payload) {
    const state = getSocketState(ws);
    if (!state.liveSubs) state.liveSubs = new Map();
    if (payload.event === 'live:subscribe') {
      const { table, filter } = payload.data || {};
      if (!table) return;

      const cookieName = this.app?.sessionCookieName || 'sid';
      const sid = state.req?.cookies?.[cookieName];
      if (!sid) return;

      const compiled = compileFilter(filter);
      const subs = state.liveSubs.get(table);
      if (subs) {
        const exists = subs.some(sub => SocketRouter.#filtersEqual(sub, compiled));
        if (exists) return;
      }

      let totalSubs = 0;
      for (const list of state.liveSubs.values()) {
        totalSubs += list.length;
      }
      if (totalSubs >= MAX_LIVE_SUBS_PER_SOCKET) return;

      const store = this.app?.sessionStore;
      if (store && typeof store.find === 'function') {
        let sessionData = null;
        try { sessionData = await store.find(sid); } catch { sessionData = null; }
        if (sessionData === null || sessionData === undefined) return;
      }

      if (!subs) {
        state.liveSubs.set(table, [compiled]);
      } else {
        subs.push(compiled);
      }
      return;
    }

    if (payload.event === 'live:unsubscribe') {
      const { table } = payload.data || {};
      if (table) state.liveSubs.delete(table);
      else state.liveSubs.clear();
    }
  }

  #trackOpen(ws) {
    socketRouterState(this).clients.add(ws);
    const state = getSocketState(ws);
    if (state.req && !state.req.locale) {
      state.req.locale = LocaleManager.detect(state.req.headers, state.req.cookies);
    }
    state.identityPromise = this.#resolveSocketIdentity(ws);
  }

  async #resolveSocketIdentity(ws) {
    const state = getSocketState(ws);
    try {
      if (!state.req) return;
      const cookieName = this.app?.sessionCookieName || 'sid';
      const sid = state.req?.cookies?.[cookieName];
      if (!sid) return;
      state.sessionId = sid;
      if (!state.req.session) return;

      const sessionData = await state.req.session.get();
      if (!state.req || !sessionData) return;
      if (sessionData.locale) {
        state.req.locale = sessionData.locale;
      }
      const resolver = getAppAuthResolver(this.app);
      state.guardIds = extractSessionGuardIds(sessionData, resolver);
      if (resolver?.guards && state.guardIds[resolver.defaultGuard] !== undefined) {
        state.userId = state.guardIds[resolver.defaultGuard];
      }
      if (state.userId === undefined && sessionData.userId !== undefined && sessionData.userId !== null && sessionData.userId !== '') {
        state.userId = sessionData.userId;
      }
      if (sessionData._sid) {
        state.sessionPlainId = sessionData._sid;
      }
    } catch (e) {
      if (this.app?.logger?.debug) {
        this.app.logger.debug(`[socket] identity resolution failed: ${e.message}`);
      }
    }
  }

  async handleEvent(ws, payload, route) {
    const allowedTargets = SocketRoute.getAllowedTargets(route);
    if (allowedTargets && allowedTargets.length > 0) {
      if (!payload.target || !allowedTargets.includes(payload.target)) {
        return;
      }
    }

    const wsState = getSocketState(ws);
    const req = this.#cloneReq(ws, { body: payload.data || {} });
    const reqCold = ensureRequestCold(req);
    if (!req.locale) {
      req.locale = wsState.req?.locale || LocaleManager.detect(req.headers, req.cookies);
    }

    if (isAppDebugEnabled(this.app)) {
      reqCold.debug = createDebugState();
    }

    const app = this.app;
    const buildSocketDebug = () => {
      if (!reqCold.debug) return undefined;
      const d = reqCold.debug;
      const elapsed = Number(process.hrtime.bigint() - d.startTime) / 1e6;
      return {
        time: Math.round(elapsed * 100) / 100,
        queries: d.queries,
        logs: d.logs,
        reqHeaders: req.headers
      };
    };

    const res = new SocketResponse(ws, payload, app, buildSocketDebug);
    req.res = res;

    const cookieName = this.app?.sessionCookieName || 'sid';
    if (req.cookies[cookieName] && req.session) {
      const sessionData = await req.session.get();
      if (sessionData?.locale) {
        req.locale = sessionData.locale;
        if (wsState.req) wsState.req.locale = sessionData.locale;
      }
      const resolvedUsers = await resolveSessionAuth(req, this.app, sessionData);
      const resolver = getAppAuthResolver(this.app);
      if (resolver && resolver.guards) {
        wsState.guardIds = wsState.guardIds || {};
        for (const guardName of Object.keys(resolver.guards)) {
          const user = resolvedUsers?.[guardName];
          if (!user) {
            delete wsState.guardIds[guardName];
            continue;
          }
          wsState.guardIds[guardName] = resolveModelKey(user);
        }
      }
      const resolvedUserId = resolveModelKey(req.user);
      if (resolvedUserId !== undefined && resolvedUserId !== null && resolvedUserId !== '') {
        wsState.userId = resolvedUserId;
      } else {
        wsState.userId = null;
      }
    } else {
      wsState.userId = null;
      wsState.guardIds = {};
    }

    await RequestContext.run(req, () => this.#dispatchEvent(req, res, ws, route));
  }

  async #dispatchEvent(req, res, ws, route) {
    try {
      const middleware = Array.isArray(route?.middleware) ? route.middleware : [];
      const rawHandler = typeof route === 'function' ? route : route?.handler;
      const terminal = async (req, res) => {
        let actualHandler = rawHandler;
        if (typeof actualHandler !== 'function') {
          actualHandler = await MiddlewareRunner.resolveHandler(actualHandler, this.app?.router);
        }
        const result = await actualHandler(req, res, ws);
        if (result && !res.aborted) {
          res.status(200).json(result);
        }
      };
      await MiddlewareRunner.run([...middleware, terminal], req, res, this.app?.router);
    } catch (err) {
      if (this.app.errorHandler) {
        this.app.errorHandler.formatAndLog(err, '[socket] event handler failed:');
      } else if (this.app.logger) {
        this.app.logger.error(`[socket] event handler failed: ${err.stack || err.message}`);
      }
      if (!res.aborted) {
        const clientMessage = this.app.env === 'local' ? err.message : 'internal server error';
        SocketResponse.safeSend(ws, JSON.stringify({ event: 'error', message: clientMessage }), this.app);
      }
    } finally {
      await awaitFlash(req);
      if (typeof req.flushSession === 'function') {
        try { await req.flushSession(); } catch (flushErr) { logSessionFlushFailure(flushErr, this.app, null); }
      }
    }
  }

  /**
   * push component state to all connected clients matching a target selector
   * @param {string} target - css selector for the target element
   * @param {object} state - state object to merge into the component
   * @param {WebSocket|null} [excludeWs=null] - optional connection to exclude
   */
  setState(target, state, excludeWs = null) {
    if (parentPort) {
      parentPort.postMessage({ __dfw_socket: true, action: 'setState', target, state });
      return;
    }
    if (!socketRouterState(this).wss) return;
    const payload = JSON.stringify({ event: 'd-sync:state', target, state });
    for (const client of socketRouterState(this).clients) {
      if (client !== excludeWs && client.readyState === WS_OPEN) {
        SocketResponse.safeSend(client, payload, this.app);
      }
    }
  }

  /**
   * send an event to all connected clients
   * @param {string} event - event name
   * @param {*} data - payload to send
   * @param {WebSocket|null} [excludeWs=null] - optional connection to exclude
   */
  broadcast(event, data, excludeWs = null) {
    // worker threads own no sockets, broadcasts hop through the parent port to the main thread that holds every client
    if (parentPort) {
      parentPort.postMessage({ __dfw_socket: true, action: 'broadcast', event, data });
      return;
    }
    if (!socketRouterState(this).wss) return;
    // the payload is serialized once and reused for every client instead of per socket
    const payload = JSON.stringify({ event, data });
    for (const client of socketRouterState(this).clients) {
      if (client !== excludeWs && client.readyState === WS_OPEN) {
        SocketResponse.safeSend(client, payload, this.app);
      }
    }
  }

  liveNotify(table, action, changedData = {}) {
    if (parentPort) {
      parentPort.postMessage({ __dfw_socket: true, action: 'liveNotify', table, actionName: action, changedData });
      return;
    }
    if (!socketRouterState(this).wss) return;
    const event = `live:${table}`;
    const payloadStr = JSON.stringify({ event, data: { action } });
    for (const client of socketRouterState(this).clients) {
      if (client.readyState !== WS_OPEN) continue;
      const subs = getSocketState(client)?.liveSubs?.get(table);
      if (!subs) continue;

      const shouldSend = subs.some(filter => {
        if (!filter) return true;
        for (const col of Object.keys(filter)) {
          if (!(col in changedData)) return false;
          const { op, val, isNum } = filter[col];
          let result;
          if (isNum) {
            result = FILTER_OPS[op](Number(changedData[col]), Number(val));
          } else {
            result = FILTER_OPS[op](String(changedData[col]), val);
          }
          if (!result) return false;
        }
        return true;
      });

      if (shouldSend) {
        SocketResponse.safeSend(client, payloadStr, this.app);
      }
    }
  }

  #dispatchTarget({ action, postData, payload, matchClient }) {
    if (parentPort) {
      parentPort.postMessage({ __dfw_socket: true, action, ...postData });
      return;
    }
    if (!socketRouterState(this).wss) return;
    const serialized = JSON.stringify(payload);
    for (const client of socketRouterState(this).clients) {
      if (client.readyState === WS_OPEN && matchClient(client)) {
        SocketResponse.safeSend(client, serialized, this.app);
      }
    }
  }

  /**
   * send an event or state to a specific user
   * @param {number|string|object} userOrId
   * @param {string} [event]
   * @param {*} [data]
   * @returns {void|{emit: Function, setState: Function}}
   */
  toUser(userOrId, event, data) {
    if (event === undefined) {
      return {
        emit: (evt, payload) => this.toUser(userOrId, evt, payload),
        setState: (target, state) => this.toUserState(userOrId, target, state)
      };
    }
    if (userOrId === null || userOrId === undefined || userOrId === '') return;
    const userId = extractTargetId(userOrId);
    if (userId === null || userId === undefined || userId === '') return;
    const targetId = serializeModelId(userId);
    this.#dispatchTarget({
      action: 'toUser',
      postData: { userId, event, data },
      payload: { event, data },
      matchClient: client => {
        const cid = SocketRouter.#extractClientId(client);
        return cid && cid === targetId;
      }
    });
  }

  #closeClient(client, code = 4001, reason = 'revoked') {
    try {
      if (typeof client.end === 'function') client.end(code, reason);
      else if (typeof client.close === 'function') client.close(code, reason);
      else if (typeof client.terminate === 'function') client.terminate();
    } catch {}
    socketRouterState(this).clients.delete(client);
  }

  revokeUser(userOrId, guardName = null) {
    const userId = extractTargetId(userOrId);
    if (userId === null || userId === undefined || userId === '') return;
    if (parentPort) {
      parentPort.postMessage({ __dfw_socket: true, action: 'revokeUser', userId, guardName });
      return;
    }
    const targetId = serializeModelId(userId);
    const resolver = getAppAuthResolver(this.app);
    const defaultGuard = resolver?.defaultGuard || 'web';

    for (const client of [...socketRouterState(this).clients]) {
      const clientState = getSocketState(client);
      const reqCold = clientState?.req ? getRequestCold(clientState.req) : null;
      if (guardName) {
        const gid = clientState?.guardIds?.[guardName] ?? extractTargetId(reqCold?.auth?.[guardName]);
        const matchesGuard = gid !== undefined && gid !== null && serializeModelId(gid) === targetId;

        const isDefault = guardName === defaultGuard;
        const defaultId = clientState?.userId ?? extractTargetId(clientState?.req?.user);
        const matchesDefault = isDefault && defaultId !== null && defaultId !== undefined && serializeModelId(defaultId) === targetId;

        if (matchesGuard || matchesDefault) {
          if (clientState?.guardIds) delete clientState.guardIds[guardName];
          if (reqCold?.auth) delete reqCold.auth[guardName];
          if (isDefault) {
            if (clientState) clientState.userId = null;
            if (clientState?.req) clientState.req.user = null;
          }
          this.#closeClient(client);
        }
      } else {
        const clientUserId = SocketRouter.#extractClientId(client);
        const matchesUser = clientUserId !== '' && clientUserId === targetId;
        const matchesAnyGuard = clientState?.guardIds
          && Object.values(clientState.guardIds).some(g => g !== undefined && g !== null && serializeModelId(g) === targetId);
        const matchesAnyAuth = reqCold?.auth
          && Object.values(reqCold.auth).some(u => {
            if (!u) return false;
            const uid = extractTargetId(u);
            return uid !== null && uid !== undefined && serializeModelId(uid) === targetId;
          });

        if (matchesUser || matchesAnyGuard || matchesAnyAuth) {
          if (clientState) {
            clientState.userId = null;
            clientState.guardIds = {};
          }
          if (clientState?.req) clientState.req.user = null;
          if (reqCold) reqCold.auth = {};
          this.#closeClient(client);
        }
      }
    }
  }

  /**
   * push component state to a specific user
   * @param {number|string|object} userOrId
   * @param {string} target
   * @param {object} state
   */
  toUserState(userOrId, target, state) {
    if (userOrId === null || userOrId === undefined || userOrId === '') return;
    const userId = extractTargetId(userOrId);
    if (userId === null || userId === undefined || userId === '') return;
    const targetId = serializeModelId(userId);
    this.#dispatchTarget({
      action: 'toUserState',
      postData: { userId, target, state },
      payload: { event: 'd-sync:state', target, state },
      matchClient: client => {
        const cid = SocketRouter.#extractClientId(client);
        return cid && cid === targetId;
      }
    });
  }

  /**
   * send an event or state to multiple users
   * @param {Array<number|string|object>} userIds
   * @param {string} [event]
   * @param {*} [data]
   * @returns {void|{emit: Function, setState: Function}}
   */
  toUsers(userIds, event, data) {
    const ids = (Array.isArray(userIds) ? userIds : [userIds])
      .map(extractTargetId)
      .map(serializeModelId);
    if (event === undefined) {
      return {
        emit: (evt, payload) => this.toUsers(ids, evt, payload),
        setState: (target, state) => this.toUsersState(ids, target, state)
      };
    }
    this.#dispatchTarget({
      action: 'toUsers',
      postData: { userIds: ids, event, data },
      payload: { event, data },
      matchClient: client => {
        const cid = SocketRouter.#extractClientId(client);
        return Boolean(cid && ids.includes(cid));
      }
    });
  }

  /**
   * push component state to multiple users
   * @param {Array<number|string|object>} userIds
   * @param {string} target
   * @param {object} state
   */
  toUsersState(userIds, target, state) {
    const ids = (Array.isArray(userIds) ? userIds : [userIds])
      .map(extractTargetId)
      .map(serializeModelId);
    this.#dispatchTarget({
      action: 'toUsersState',
      postData: { userIds: ids, target, state },
      payload: { event: 'd-sync:state', target, state },
      matchClient: client => {
        const cid = SocketRouter.#extractClientId(client);
        return Boolean(cid && ids.includes(cid));
      }
    });
  }

  /**
   * send an event or state to a specific session
   * @param {string} sessionId
   * @param {string} [event]
   * @param {*} [data]
   * @returns {void|{emit: Function, setState: Function}}
   */
  toSession(sessionId, event, data) {
    if (event === undefined) {
      return {
        emit: (evt, payload) => this.toSession(sessionId, evt, payload),
        setState: (target, state) => this.toSessionState(sessionId, target, state)
      };
    }
    if (!sessionId) return;
    const cookieName = this.app?.sessionCookieName || 'sid';
    this.#dispatchTarget({
      action: 'toSession',
      postData: { sessionId, event, data },
      payload: { event, data },
      matchClient: client => SocketRouter.#matchSessionClient(client, sessionId, cookieName)
    });
  }

  /**
   * push component state to a specific session
   * @param {string} sessionId
   * @param {string} target
   * @param {object} state
   */
  toSessionState(sessionId, target, state) {
    if (!sessionId) return;
    const cookieName = this.app?.sessionCookieName || 'sid';
    this.#dispatchTarget({
      action: 'toSessionState',
      postData: { sessionId, target, state },
      payload: { event: 'd-sync:state', target, state },
      matchClient: client => SocketRouter.#matchSessionClient(client, sessionId, cookieName)
    });
  }

  /**
   * send an event directly to a websocket connection instance
   * @param {WebSocket} ws
   * @param {string} [event]
   * @param {*} [data]
   * @returns {void|{emit: Function, setState: Function}}
   */
  to(target, event, data) {
    const socketId = SocketRouter.#extractSocketId(target);
    const isWs = target !== null && typeof target === 'object' && typeof target.send === 'function';
    const invalidTarget = () => new DiagnosticError('Socket.to() requires a valid WebSocket instance', {
      for: 'target',
      received: typeof target,
      expected: 'WebSocket instance or connected socket id',
      tip: 'use Socket.toUser() for user targets, Socket.toSession() for session targets, or pass a connected socket id'
    });

    if (parentPort) {
      if (!socketId) throw invalidTarget();
      if (event === undefined) {
        return {
          emit: (evt, payload) => this.to(socketId, evt, payload),
          setState: (selector, state) => this.to(socketId, 'd-sync:state', { target: selector, state })
        };
      }
      parentPort.postMessage({ __dfw_socket: true, action: 'to', socketId, event, data });
      return;
    }

    if (isWs) {
      if (event === undefined) {
        return {
          emit: (evt, payload) => this.to(target, evt, payload),
          setState: (selector, state) => {
            if (target.readyState === WS_OPEN) {
              SocketResponse.safeSend(target, JSON.stringify({ event: 'd-sync:state', target: selector, state }), this.app);
            }
          }
        };
      }
      if (target.readyState === WS_OPEN) {
        SocketResponse.safeSend(target, JSON.stringify({ event, data }), this.app);
      }
      return;
    }

    if (!socketId) throw invalidTarget();
    const ws = [...socketRouterState(this).clients].find(client => SocketRouter.#extractSocketId(client) === socketId);
    if (!ws) throw invalidTarget();
    if (event === undefined) return this.to(ws);
    if (ws.readyState === WS_OPEN) {
      const payload = event === 'd-sync:state'
        ? { event, target: data?.target, state: data?.state }
        : { event, data };
      SocketResponse.safeSend(ws, JSON.stringify(payload), this.app);
    }
  }

  /**
   * scope targeted dispatch to a specific auth guard
   * @param {string} name - guard name (e.g. 'admin', 'partner')
   * @returns {{toUser: Function, toUsers: Function}}
   */
  guard(name) {
    const self = this;
    return {
      toUser(userOrId, event, data) {
        if (event === undefined) {
          return {
            emit: (evt, payload) => self.toGuardUser(name, userOrId, evt, payload),
            setState: (target, state) => self.toGuardUserState(name, userOrId, target, state)
          };
        }
        return self.toGuardUser(name, userOrId, event, data);
      },
      toUsers(userIds, event, data) {
        return self.toGuardUsers(name, userIds, event, data);
      }
    };
  }

  /**
   * send an event or state to a specific guard user
   * @param {string} guardName - guard name (e.g. 'admin', 'partner')
   * @param {number|string|object} userOrId
   * @param {string} [event]
   * @param {*} [data]
   * @returns {void|{emit: Function, setState: Function}}
   */
  toGuardUser(guardName, userOrId, event, data) {
    if (event === undefined) {
      return {
        emit: (evt, payload) => this.toGuardUser(guardName, userOrId, evt, payload),
        setState: (target, state) => this.toGuardUserState(guardName, userOrId, target, state)
      };
    }
    if (userOrId === null || userOrId === undefined || userOrId === '') return;
    const userId = extractTargetId(userOrId);
    if (userId === null || userId === undefined || userId === '') return;
    const targetId = serializeModelId(userId);
    this.#dispatchTarget({
      action: 'toGuardUser',
      postData: { guardName, userId, event, data },
      payload: { event, data },
      matchClient: client => SocketRouter.#matchGuardClient(client, guardName, targetId)
    });
  }

  /**
  * push component state to a specific guard user
  * @param {string} guardName - guard name (e.g. 'admin', 'partner')
  * @param {number|string|object} userOrId
  * @param {string} target
  * @param {object} state
  */
  toGuardUserState(guardName, userOrId, target, state) {
    if (userOrId === null || userOrId === undefined || userOrId === '') return;
    const userId = extractTargetId(userOrId);
    if (userId === null || userId === undefined || userId === '') return;
    const targetId = serializeModelId(userId);
    this.#dispatchTarget({
      action: 'toGuardUserState',
      postData: { guardName, userId, target, state },
      payload: { event: 'd-sync:state', target, state },
      matchClient: client => SocketRouter.#matchGuardClient(client, guardName, targetId)
    });
  }

  /**
   * send an event or state to multiple guard users
   * @param {string} guardName - guard name (e.g. 'admin', 'partner')
   * @param {Array<number|string|object>} userIds
   * @param {string} [event]
   * @param {*} [data]
   * @returns {void|{emit: Function, setState: Function}}
   */
  toGuardUsers(guardName, userIds, event, data) {
    const ids = (Array.isArray(userIds) ? userIds : [userIds])
      .map(extractTargetId)
      .map(serializeModelId);
    if (event === undefined) {
      return {
        emit: (evt, payload) => this.toGuardUsers(guardName, ids, evt, payload),
        setState: (target, state) => this.toGuardUsersState(guardName, ids, target, state)
      };
    }
    this.#dispatchTarget({
      action: 'toGuardUsers',
      postData: { guardName, userIds: ids, event, data },
      payload: { event, data },
      matchClient: client => {
        const clientState = getSocketState(client);
        const reqCold = clientState?.req ? getRequestCold(clientState.req) : null;
        const gid = clientState?.guardIds?.[guardName] ?? extractTargetId(reqCold?.auth?.[guardName]);
        return gid !== undefined && gid !== null && ids.includes(serializeModelId(gid));
      }
    });
  }

  /**
   * push component state to multiple guard users
   * @param {string} guardName - guard name (e.g. 'admin', 'partner')
   * @param {Array<number|string|object>} userIds
   * @param {string} target
   * @param {object} state
   */
  toGuardUsersState(guardName, userIds, target, state) {
    const ids = (Array.isArray(userIds) ? userIds : [userIds])
      .map(extractTargetId)
      .map(serializeModelId);
    this.#dispatchTarget({
      action: 'toGuardUsersState',
      postData: { guardName, userIds: ids, target, state },
      payload: { event: 'd-sync:state', target, state },
      matchClient: client => {
        const clientState = getSocketState(client);
        const reqCold = clientState?.req ? getRequestCold(clientState.req) : null;
        const gid = clientState?.guardIds?.[guardName] ?? extractTargetId(reqCold?.auth?.[guardName]);
        return gid !== undefined && gid !== null && ids.includes(serializeModelId(gid));
      }
    });
  }
}