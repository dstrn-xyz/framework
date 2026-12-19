/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import TestResponse from './TestResponse.js';

import DatabaseAssertions from './DatabaseAssertions.js';
import MigrationRunner from '../database/MigrationRunner.js';
import SeederRunner from '../database/SeederRunner.js';
import { generateCsrfToken } from '../support/InternalHelpers.js';
import Config from '../support/Config.js';
import { extractModelId } from '../support/ModelKey.js';
import { resolveBasePath } from '../support/BasePath.js';
import { MUTATING_METHODS } from '../http/RouteRuntime.js';
import { Job, Socket, Mail, getActiveJobFake, getActiveSocketFake, getActiveMailFake } from '../facades/index.js';
import { getAppAuthResolver, getAppPipeline } from '../support/AppState.js';
import { getRouterNamedRoutes, getRouterRoutes } from '../http/RouterState.js';
import { resolveGuardSessionKey } from '../session/AuthResolver.js';
import { ensureJobFake, ensureSocketFake, ensureMailFake } from './fakeAssertions.js';

class SyntheticReq extends Readable {
  #payload;
  #pushed;

  constructor(options = {}) {
    super();
    this.method = options.method || 'GET';
    this.url = options.url || '/';
    this.headers = options.headers || {};
    this.socket = options.socket || { remoteAddress: '127.0.0.1' };
    this.#payload = options.payload ?? null;
    this.#pushed = false;
    if (options.user) {
      this.user = options.user;
    }
  }

  _read() {
    if (this.#pushed) return;
    this.#pushed = true;

    if (this.#payload !== null && this.#payload !== undefined) {
      const buf = Buffer.isBuffer(this.#payload)
        ? this.#payload
        : Buffer.from(typeof this.#payload === 'string' ? this.#payload : JSON.stringify(this.#payload));
      this.push(buf);
    }
    this.push(null);
  }
}

class SyntheticRes extends EventEmitter {
  constructor() {
    super();
    this.statusCode = 200;
    this.headers = Object.create(null);
    this.headersSent = false;
    this.writableEnded = false;
    this.chunks = [];
  }

  setHeader(name, value) {
    this.headers[name.toLowerCase()] = value;
    return this;
  }

  getHeader(name) {
    return this.headers[name.toLowerCase()];
  }

  writeHead(statusCode, headers = {}) {
    this.statusCode = statusCode;
    this.headersSent = true;
    for (const [k, v] of Object.entries(headers)) {
      this.headers[k.toLowerCase()] = v;
    }
    return this;
  }

  write(chunk) {
    if (chunk) {
      this.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return true;
  }

  end(data) {
    if (data) {
      this.chunks.push(Buffer.isBuffer(data) ? data : Buffer.from(data));
    }
    this.writableEnded = true;
    this.headersSent = true;
    this.emit('finish');
    return this;
  }
}

export const SYM_JOB_FAKE = Symbol('jobFake');
export const SYM_SOCKET_FAKE = Symbol('socketFake');
export const SYM_MAIL_FAKE = Symbol('mailFake');

export default class TestClient {
  #customHeaders;
  #actingUser;
  #actingGuard;
  #disableCsrf;
  #jobFake;
  #socketFake;
  #mailFake;

  /**
   * create an in-process test client bound to an app instance
   * @param {object} app - booted or bootable app instance under test
   */
  constructor(app) {
    this.app = app;
    this.cookies = new Map();
    this.#customHeaders = {};
    this.#actingUser = null;
    this.#actingGuard = null;
    this.#disableCsrf = false;
    this.dbAssertions = new DatabaseAssertions(app);
    this.#jobFake = null;
    this.#socketFake = null;
    this.#mailFake = null;
  }

  get [SYM_JOB_FAKE]() { return this.#jobFake; }
  get [SYM_SOCKET_FAKE]() { return this.#socketFake; }
  get [SYM_MAIL_FAKE]() { return this.#mailFake; }

  /**
   * activate fakes by name, list or options object with jobs, socket and mail keys
   * @param {string|string[]|object} [options={}] - fakes to activate
   * @returns {TestClient} this instance for chaining
   */
  fake(options = {}) {
    let normalized = options;
    if (typeof options === 'string') {
      normalized = { [options]: true };
    } else if (Array.isArray(options)) {
      normalized = Object.fromEntries(options.map((k) => [k, true]));
    }
    if (normalized.jobs || normalized.queue) {
      this.fakeJobs();
    }
    if (normalized.socket) {
      this.fakeSocket();
    }
    if (normalized.mail) {
      this.fakeMail();
    }
    return this;
  }

  /** @returns {TestClient} this instance for chaining */
  fakeJobs() {
    this.#jobFake = Job.fake();
    return this;
  }

  /** @returns {TestClient} this instance for chaining */
  fakeSocket() {
    this.#socketFake = Socket.fake();
    return this;
  }

  /** @returns {TestClient} this instance for chaining */
  fakeMail() {
    this.#mailFake = Mail.fake();
    return this;
  }

  /**
   * restore every activated fake and clear cookies, headers, acting user and csrf state
   * @returns {TestClient} this instance for chaining
   */
  restore() {
    if (this.#jobFake) {
      Job.restore();
      this.#jobFake = null;
    }
    if (this.#socketFake) {
      Socket.restore();
      this.#socketFake = null;
    }
    if (this.#mailFake) {
      Mail.restore();
      this.#mailFake = null;
    }
    this.cookies.clear();
    this.#customHeaders = {};
    this.#actingUser = null;
    this.#actingGuard = null;
    this.#disableCsrf = false;
    return this;
  }

  /**
   * add headers sent with every subsequent request
   * @param {object} headers - header name/value pairs merged over previous custom headers
   * @returns {TestClient} this instance for chaining
   */
  withHeaders(headers) {
    Object.assign(this.#customHeaders, headers);
    return this;
  }

  /**
   * add cookies sent with every subsequent request
   * @param {object} cookies - cookie name/value pairs
   * @returns {TestClient} this instance for chaining
   */
  withCookies(cookies) {
    for (const [k, v] of Object.entries(cookies)) {
      this.cookies.set(k, v);
    }
    return this;
  }

  /** @returns {TestClient} this instance for chaining */
  withoutCsrf() {
    this.#disableCsrf = true;
    return this;
  }

  /**
   * authenticate subsequent requests as a user on a guard
   * @param {*} user - user or user id to act as
   * @param {string} [guard=null] - guard name, the default guard when omitted
   * @returns {TestClient} this instance for chaining
   */
  actingAs(user, guard = null) {
    this.#actingUser = user;
    this.#actingGuard = guard;
    return this;
  }

  #generateCsrfHeader(cookieSecret) {
    const key = Config.get('app.key');
    if (!key || !cookieSecret) return null;
    return generateCsrfToken(key, cookieSecret);
  }

  #csrfSecretFromJar() {
    const key = Config.get('app.key');
    for (const name of ['__Host-_csrf', '_csrf']) {
      const raw = this.cookies.get(name);
      if (!raw || typeof raw !== 'string') continue;
      if (!raw.startsWith('v1.')) return raw;
      if (!key) return null;
      const parts = raw.split('.');
      if (parts.length !== 4 || !parts[2]) return null;
      const expiresAt = Number(parts[1]);
      if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
      const expected = crypto.createHmac('sha256', String(key)).update(`v1.${parts[1]}.${parts[2]}`).digest('hex');
      const given = Buffer.from(parts[3]);
      const wanted = Buffer.from(expected);
      if (given.length !== wanted.length || !crypto.timingSafeEqual(given, wanted)) return null;
      return parts[2];
    }
    return null;
  }

  async #primeCsrfCookie() {
    if (this.#csrfSecretFromJar()) return;
    if (!this.app?.router || typeof this.app.router.add !== 'function') return;
    const primePath = `/__test_csrf_prime_${crypto.randomUUID()}`;
    const chain = this.app.router.add('GET', primePath, (req, res) => {
      req.csrfToken();
      res.json({ ok: true });
    });
    const routes = getRouterRoutes(this.app.router);
    const added = chain?.route || routes?.[routes.length - 1];
    try {
      await this.dispatch('GET', primePath);
    } finally {
      if (added && typeof this.app.router.remove === 'function') {
        this.app.router.remove(added);
      }
    }
  }

  async #prepareSession() {
    if (!this.#actingUser) return;
    const cookieName = this.app.sessionCookieName || 'sid';
    let sid = this.cookies.get(cookieName);
    if (!sid) {
      sid = 'test_sid_' + crypto.randomUUID();
      this.cookies.set(cookieName, sid);
    }

    const userId = extractModelId(this.#actingUser);
    const resolver = getAppAuthResolver(this.app);
    const defaultGuard = resolver?.defaultGuard || 'web';
    const guardName = this.#actingGuard || defaultGuard;
    const sessionKey = typeof resolver?.getSessionKey === 'function'
      ? resolver.getSessionKey(guardName)
      : resolveGuardSessionKey(guardName, defaultGuard, typeof resolver?.getGuard === 'function' ? resolver.getGuard(guardName) : null);

    if (this.app.sessionStore) {
      const existing = (await this.app.sessionStore.find(sid)) || {};
      existing[sessionKey] = userId;
      await this.app.sessionStore.set(sid, existing);
    }
  }

  /**
   * dispatch a synthetic request through the app pipeline without a socket
   * @param {string} method - http method
   * @param {string} uri - request uri
   * @param {*} [payload=null] - request payload, objects are sent as json
   * @param {object} [customHeaders={}] - per-request headers
   * @returns {Promise<TestResponse>} captured response with cookies folded back into the jar
   */
  async dispatch(method, uri, payload = null, customHeaders = {}) {
    await this.app.boot();
    await this.#prepareSession();

    const isMutating = MUTATING_METHODS.has(method.toUpperCase());
    const hasCsrfHeader = Boolean(
      customHeaders['x-csrf-token'] || customHeaders['X-CSRF-TOKEN'] ||
      this.#customHeaders['x-csrf-token'] || this.#customHeaders['X-CSRF-TOKEN']
    );
    if (isMutating && !this.#disableCsrf && !hasCsrfHeader) {
      await this.#primeCsrfCookie();
    }
    const csrfSecret = this.#csrfSecretFromJar();

    const cookieParts = [];
    for (const [k, v] of this.cookies.entries()) {
      cookieParts.push(`${k}=${encodeURIComponent(v)}`);
    }

    const headers = {
      'host': 'localhost',
      'user-agent': 'dframework-test-client',
      'accept': 'application/json, text/html, */*',
      ...this.#customHeaders,
      ...customHeaders
    };

    if (cookieParts.length > 0 && !headers['cookie']) {
      headers['cookie'] = cookieParts.join('; ');
    }

    if (!this.#disableCsrf && !headers['x-csrf-token'] && isMutating) {
      const token = this.#generateCsrfHeader(csrfSecret);
      if (token) headers['x-csrf-token'] = token;
    }

    let bodyPayload = payload;
    if (payload !== null && typeof payload === 'object' && !Buffer.isBuffer(payload)) {
      if (!headers['content-type'] && !headers['Content-Type']) {
        headers['content-type'] = 'application/json';
      }
      bodyPayload = JSON.stringify(payload);
    }

    const syntheticReq = new SyntheticReq({
      method: method.toUpperCase(),
      url: uri,
      headers,
      payload: bodyPayload,
      user: this.#actingUser
    });

    const syntheticRes = new SyntheticRes();

    await new Promise((resolve, reject) => {
      syntheticRes.once('finish', resolve);
      syntheticRes.once('error', reject);
      syntheticReq.once('error', reject);

      const handler = getAppPipeline(this.app)?.handler();
      try {
        const p = handler(syntheticReq, syntheticRes);
        if (p && typeof p.then === 'function') {
          p.catch(reject);
        }
      } catch (err) {
        reject(err);
      }
    });

    const setCookie = syntheticRes.getHeader('set-cookie');
    if (setCookie) {
      const items = Array.isArray(setCookie) ? setCookie : [setCookie];
      for (const item of items) {
        const pair = item.split(';')[0];
        const eqIdx = pair.indexOf('=');
        if (eqIdx !== -1) {
          const k = pair.slice(0, eqIdx).trim();
          const v = decodeURIComponent(pair.slice(eqIdx + 1).trim());
          this.cookies.set(k, v);
        }
      }
    }

    const rawBody = Buffer.concat(syntheticRes.chunks);
    return new TestResponse(syntheticRes, rawBody, this);
  }

  /**
   * dispatch a request with an explicit method
   * @param {string} method - http method
   * @param {string} uri - request uri
   * @param {*} [data=null] - request payload
   * @param {object} [headers={}] - per-request headers
   * @returns {Promise<TestResponse>} captured response
   */
  request(method, uri, data = null, headers = {}) {
    return this.dispatch(method, uri, data, headers);
  }

  /**
   * dispatch a GET request
   * @param {string} uri - request uri
   * @param {object} [headers={}] - per-request headers
   * @returns {Promise<TestResponse>} captured response
   */
  get(uri, headers = {}) {
    return this.dispatch('GET', uri, null, headers);
  }

  /**
   * dispatch a POST request
   * @param {string} uri - request uri
   * @param {*} [data=null] - request payload
   * @param {object} [headers={}] - per-request headers
   * @returns {Promise<TestResponse>} captured response
   */
  post(uri, data = null, headers = {}) {
    return this.dispatch('POST', uri, data, headers);
  }

  /**
   * dispatch a PUT request
   * @param {string} uri - request uri
   * @param {*} [data=null] - request payload
   * @param {object} [headers={}] - per-request headers
   * @returns {Promise<TestResponse>} captured response
   */
  put(uri, data = null, headers = {}) {
    return this.dispatch('PUT', uri, data, headers);
  }

  /**
   * dispatch a PATCH request
   * @param {string} uri - request uri
   * @param {*} [data=null] - request payload
   * @param {object} [headers={}] - per-request headers
   * @returns {Promise<TestResponse>} captured response
   */
  patch(uri, data = null, headers = {}) {
    return this.dispatch('PATCH', uri, data, headers);
  }

  /**
   * dispatch a DELETE request
   * @param {string} uri - request uri
   * @param {*} [data=null] - request payload
   * @param {object} [headers={}] - per-request headers
   * @returns {Promise<TestResponse>} captured response
   */
  delete(uri, data = null, headers = {}) {
    return this.dispatch('DELETE', uri, data, headers);
  }

  /**
   * dispatch a HEAD request
   * @param {string} uri - request uri
   * @param {object} [headers={}] - per-request headers
   * @returns {Promise<TestResponse>} captured response
   */
  head(uri, headers = {}) {
    return this.dispatch('HEAD', uri, null, headers);
  }

  /**
   * dispatch an OPTIONS request
   * @param {string} uri - request uri
   * @param {object} [headers={}] - per-request headers
   * @returns {Promise<TestResponse>} captured response
   */
  options(uri, headers = {}) {
    return this.dispatch('OPTIONS', uri, null, headers);
  }

  /**
   * assert the table holds at least one record matching the given columns
   * @param {string} table - table name
   * @param {object} [match] - column equality conditions
   * @returns {Promise<DatabaseAssertions>} database assertions instance
   */
  assertDatabaseHas(table, match) {
    return this.dbAssertions.assertDatabaseHas(table, match);
  }

  /**
   * assert the table holds no record matching the given columns
   * @param {string} table - table name
   * @param {object} [match] - column equality conditions
   * @returns {Promise<DatabaseAssertions>} database assertions instance
   */
  assertDatabaseMissing(table, match) {
    return this.dbAssertions.assertDatabaseMissing(table, match);
  }

  /**
   * assert the table holds exactly the expected number of records
   * @param {string} table - table name
   * @param {number} expected - expected record count
   * @returns {Promise<DatabaseAssertions>} database assertions instance
   */
  assertDatabaseCount(table, expected) {
    return this.dbAssertions.assertDatabaseCount(table, expected);
  }

  /**
   * assert a job was dispatched, optionally matching payload and options via callback, or exactly callback times when it is a number
   * @param {string} job - job name
   * @param {Function|number} [callback=null] - predicate over payload and options, or an expected count
   * @returns {*} result of the job fake assertion
   * @throws {DiagnosticError} when jobs were not faked first
   */
  assertDispatched(job, callback = null) {
    return ensureJobFake(this.#jobFake, getActiveJobFake()).assertDispatched(job, callback);
  }

  /**
   * assert a job was never dispatched, optionally scoped by callback
   * @param {string} job - job name
   * @param {Function} [callback=null] - predicate over payload and options
   * @returns {*} result of the job fake assertion
   * @throws {DiagnosticError} when jobs were not faked first
   */
  assertNotDispatched(job, callback = null) {
    return ensureJobFake(this.#jobFake, getActiveJobFake()).assertNotDispatched(job, callback);
  }

  /**
   * assert a job was dispatched exactly count times
   * @param {string} job - job name
   * @param {number} count - expected dispatch count
   * @returns {*} result of the job fake assertion
   * @throws {DiagnosticError} when jobs were not faked first
   */
  assertDispatchedTimes(job, count) {
    return ensureJobFake(this.#jobFake, getActiveJobFake()).assertDispatchedTimes(job, count);
  }

  /**
   * assert no job was dispatched
   * @returns {*} result of the job fake assertion
   * @throws {DiagnosticError} when jobs were not faked first
   */
  assertNothingDispatched() {
    return ensureJobFake(this.#jobFake, getActiveJobFake()).assertNothingDispatched();
  }

  /**
   * inspect dispatched job entries, optionally filtered by job name and callback
   * @param {string} [job=null] - job name filter
   * @param {Function} [callback=null] - predicate over payload and options
   * @returns {*} matching dispatched entries from the job fake
   * @throws {DiagnosticError} when jobs were not faked first
   */
  dispatched(job = null, callback = null) {
    return ensureJobFake(this.#jobFake, getActiveJobFake()).dispatched(job, callback);
  }

  /** @param {string} event - event name @param {Function} [callback=null] - predicate over broadcast entries @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertBroadcast(event, callback = null) {
    return ensureSocketFake(this.#socketFake, getActiveSocketFake()).assertBroadcast(event, callback);
  }

  /** @param {string} event - event name @param {Function} [callback=null] - predicate over broadcast entries @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertNotBroadcast(event, callback = null) {
    return ensureSocketFake(this.#socketFake, getActiveSocketFake()).assertNotBroadcast(event, callback);
  }

  /** @param {*} userOrId - user or user id @param {string} event - event name @param {Function} [callback=null] - predicate over sent entries @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertSentToUser(userOrId, event, callback = null) {
    return ensureSocketFake(this.#socketFake, getActiveSocketFake()).assertSentToUser(userOrId, event, callback);
  }

  /** @param {*} userOrId - user or user id @param {string} event - event name @param {Function} [callback=null] - predicate over sent entries @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertNotSentToUser(userOrId, event, callback = null) {
    return ensureSocketFake(this.#socketFake, getActiveSocketFake()).assertNotSentToUser(userOrId, event, callback);
  }

  /** @param {string} sessionId - socket session id @param {string} event - event name @param {Function} [callback=null] - predicate over sent entries @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertSentToSession(sessionId, event, callback = null) {
    return ensureSocketFake(this.#socketFake, getActiveSocketFake()).assertSentToSession(sessionId, event, callback);
  }

  /** @param {string} sessionId - socket session id @param {string} event - event name @param {Function} [callback=null] - predicate over sent entries @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertNotSentToSession(sessionId, event, callback = null) {
    return ensureSocketFake(this.#socketFake, getActiveSocketFake()).assertNotSentToSession(sessionId, event, callback);
  }

  /** @param {string} event - event name @param {Function} [callback=null] - predicate over sent entries @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertSent(event, callback = null) {
    return ensureSocketFake(this.#socketFake, getActiveSocketFake()).assertSent(event, callback);
  }

  /** @param {string} event - event name @param {Function} [callback=null] - predicate over sent entries @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertNotSent(event, callback = null) {
    return ensureSocketFake(this.#socketFake, getActiveSocketFake()).assertNotSent(event, callback);
  }

  /** @param {string} event - event name @param {number} count - expected send count @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertSentTimes(event, count) {
    return ensureSocketFake(this.#socketFake, getActiveSocketFake()).assertSentTimes(event, count);
  }

  /** @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertNothingSent() {
    return ensureSocketFake(this.#socketFake, getActiveSocketFake()).assertNothingSent();
  }

  /** @param {*} userOrId - user or user id @param {string} [guardName=null] - guard name filter @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertRevoked(userOrId, guardName = null) {
    return ensureSocketFake(this.#socketFake, getActiveSocketFake()).assertRevoked(userOrId, guardName);
  }

  /** @param {string} [event=null] - event name filter @param {Function} [callback=null] - predicate over sent entries @returns {*} matching sent entries from the socket fake, throws DiagnosticError when socket was not faked */
  sent(event = null, callback = null) {
    return ensureSocketFake(this.#socketFake, getActiveSocketFake()).sent(event, callback);
  }

  /** @param {string} [event=null] - event name filter @param {Function} [callback=null] - predicate over broadcast entries @returns {*} matching broadcast entries from the socket fake, throws DiagnosticError when socket was not faked */
  broadcasted(event = null, callback = null) {
    return ensureSocketFake(this.#socketFake, getActiveSocketFake()).broadcasted(event, callback);
  }

  /**
   * assert a mail was sent, matched by view, template or subject string, predicate, or any send when omitted
   * @param {string|Function} [predicate] - expected view, template or subject, or predicate over sent messages
   * @returns {*} result of the mail fake assertion
   * @throws {DiagnosticError} when mail was not faked first
   */
  assertSentMail(predicate) {
    return ensureMailFake(this.#mailFake, getActiveMailFake()).assertSent(predicate);
  }

  /**
   * assert a mail was queued, matched by view, template or subject string, predicate, or any queue when omitted
   * @param {string|Function} [predicate] - expected view, template or subject, or predicate over queued messages
   * @returns {*} result of the mail fake assertion
   * @throws {DiagnosticError} when mail was not faked first
   */
  assertQueuedMail(predicate) {
    return ensureMailFake(this.#mailFake, getActiveMailFake()).assertQueued(predicate);
  }

  /**
   * assert no mail was sent
   * @returns {*} result of the mail fake assertion
   * @throws {DiagnosticError} when mail was not faked first
   */
  assertNothingMailSent() {
    return ensureMailFake(this.#mailFake, getActiveMailFake()).assertNothingSent();
  }

  /**
   * assert exactly expectedCount mails were sent
   * @param {number} expectedCount - expected sent count
   * @returns {*} result of the mail fake assertion
   * @throws {DiagnosticError} when mail was not faked first
   */
  assertSentMailCount(expectedCount) {
    return ensureMailFake(this.#mailFake, getActiveMailFake()).assertSentCount(expectedCount);
  }

  /**
   * open the browser client sharing this client cookies, headers and acting user
   * @param {string} [uri=/] - uri to visit, the browser initializes in place when falsy
   * @param {object} [options={}] - browser options, app overrides the bound app
   * @returns {Promise<object>} initialized browser client
   */
  async browse(uri = '/', options = {}) {
    const targetApp = options?.app || this.app;
    await targetApp.boot();
    const { default: BrowserClient } = await import('./BrowserClient.js');
    const browser = new BrowserClient(targetApp, {
      cookies: this.cookies,
      headers: this.#customHeaders,
      user: this.#actingUser,
      guard: this.#actingGuard,
      ...options
    });
    if (uri) {
      await browser.visit(uri);
    } else {
      await browser.init();
    }
    return browser;
  }

  /**
   * dispatch to a named route using its registered method
   * @param {string} name - route name
   * @param {object} [params={}] - route parameters for url generation
   * @param {*} [payload=null] - request payload
   * @param {object} [headers={}] - per-request headers
   * @returns {Promise<TestResponse>} captured response
   */
  async route(name, params = {}, payload = null, headers = {}) {
    await this.app.boot();
    const uri = this.app.router.url(name, params);
    const targetRoute = getRouterNamedRoutes(this.app.router)?.get(name);
    const method = targetRoute?.method || 'GET';
    return this.dispatch(method, uri, payload, headers);
  }

  /**
   * register a temporary route for a handler string, dispatch to it, then remove it
   * @param {string} handlerStr - controller handler reference
   * @param {object} [options={}] - method, uri, params, query, headers, payload and user options
   * @returns {Promise<TestResponse>} captured response
   */
  async call(handlerStr, options = {}) {
    await this.app.boot();
    const method = (options.method || 'GET').toUpperCase();
    const routePattern = options.uri || `/__synthetic_${crypto.randomUUID()}`;
    let targetUri = routePattern;
    const customHeaders = options.headers || {};
    const payload = options.payload ?? options.body ?? options.data ?? null;

    if (options.params) {
      for (const [k, v] of Object.entries(options.params)) {
        targetUri = targetUri.replace(':' + k, encodeURIComponent(v));
      }
    }
    if (options.query) {
      const q = new URLSearchParams(options.query).toString();
      if (q) targetUri += (targetUri.includes('?') ? '&' : '?') + q;
    }

    if (options.user) {
      this.actingAs(options.user);
    }

    const chain = this.app.router.add(method, routePattern, handlerStr);
    const routerRoutes = getRouterRoutes(this.app.router);
    const addedRoute = chain.route || routerRoutes[routerRoutes.length - 1];

    try {
      return await this.dispatch(method, targetUri, payload, customHeaders);
    } finally {
      if (typeof this.app.router.remove === 'function') {
        this.app.router.remove(addedRoute);
      }
    }
  }

  /**
   * run every pending migration when a migrations directory exists
   * @returns {Promise<void>} resolves when migrations finish, always resolves without a database
   */
  async migrate() {
    await this.app.boot();
    if (!this.app.db) return;
    const migrationsDir = path.join(resolveBasePath([this.app?.basePath]), 'database', 'migrations');
    if (fs.existsSync(migrationsDir)) {
      await MigrationRunner.migrate(migrationsDir, this.app.db);
    }
  }

  /**
   * roll back the last migration batch when a migrations directory exists
   * @returns {Promise<void>} resolves when the rollback finishes, always resolves without a database
   */
  async rollback() {
    await this.app.boot();
    if (!this.app.db) return;
    const migrationsDir = path.join(resolveBasePath([this.app?.basePath]), 'database', 'migrations');
    if (fs.existsSync(migrationsDir)) {
      await MigrationRunner.rollback(migrationsDir, this.app.db);
    }
  }

  /**
   * run one seeder by name, or every seeder in a list, when a seeders directory exists
   * @param {string|string[]} [seederName=null] - seeder name or names
   * @returns {Promise<void>} resolves when seeding finishes, always resolves without a database or directory
   */
  async seed(seederName = null) {
    await this.app.boot();
    if (!this.app.db) return;
    const seedsDir = path.join(resolveBasePath([this.app?.basePath]), 'database', 'seeders');
    if (!fs.existsSync(seedsDir)) return;
    if (Array.isArray(seederName)) {
      for (const name of seederName) {
        await SeederRunner.seed(seedsDir, this.app.db, name);
      }
    } else {
      await SeederRunner.seed(seedsDir, this.app.db, seederName);
    }
  }

  /**
   * run a callback inside a transaction that always rolls back, returning its result
   * @param {Function} fn - callback receiving the transaction handle
   * @returns {Promise<*>} callback result, or the direct callback result without a database
   * @throws {*} any non rollback error thrown by the callback
   */
  async useTransaction(fn) {
    await this.app.boot();
    if (!this.app.db) return fn();
    const ROLLBACK_SENTINEL = new Error('__test_rollback__');
    let result;
    try {
      await this.app.db.transaction(async (trx) => {
        result = await fn(trx);
        throw ROLLBACK_SENTINEL;
      });
    } catch (err) {
      if (err !== ROLLBACK_SENTINEL) throw err;
    }
    return result;
  }
}