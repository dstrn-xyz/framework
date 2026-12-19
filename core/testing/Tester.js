/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { Job, Socket, Mail, registerFakes, getActiveJobFake, getActiveSocketFake, getActiveMailFake } from '../facades/index.js';
import JobFake from './JobFake.js';
import SocketFake from './SocketFake.js';
import MailFake from './MailFake.js';
import TestClient, { SYM_JOB_FAKE, SYM_SOCKET_FAKE, SYM_MAIL_FAKE } from './TestClient.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { ensureJobFake, ensureSocketFake, ensureMailFake } from './fakeAssertions.js';

registerFakes(JobFake, SocketFake, MailFake);

let activeClient = null;
let transactionsEnabled = false;
let standaloneFakes = [];
let bufferedHeaders = null;
let bufferedCookies = null;
let bufferedUser = null;
let bufferedGuard = null;
let disableCsrf = false;
let clientFactory = null;

/**
 * register the factory that lazily creates the active test client
 * @param {Function} factory - async factory returning a test client
 */
export function registerClientFactory(factory) {
  clientFactory = factory;
}

/**
 * get the active test client, creating it through the registered factory on first use
 * @returns {Promise<object>} the active test client
 * @throws {DiagnosticError} when no client factory was registered through the testing entry point
 */
export async function getActiveClient() {
  if (!activeClient) {
    if (typeof clientFactory !== 'function') {
      throw new DiagnosticError(
        'no active test client and no client factory registered',
        {
          for: 'testing',
          received: 'no registered client factory',
          expected: 'import from the testing entry point so a client factory is registered',
          tip: 'import Tester or testApp from "@dstrn/framework/testing" instead of the internal Tester module'
        }
      );
    }
    activeClient = await clientFactory();
  }
  return activeClient;
}

/**
 * set the active test client used by every Tester delegation
 * @param {object} client - test client to activate
 */
export function setActiveClient(client) {
  activeClient = client;
}

/** @returns {boolean} whether useDatabaseTransactions was enabled */
export function areTransactionsEnabled() {
  return transactionsEnabled;
}

function clientFakeFor(symbol) {
  return activeClient instanceof TestClient ? activeClient[symbol] : null;
}

function resolveJobFake() {
  return ensureJobFake(clientFakeFor(SYM_JOB_FAKE), getActiveJobFake());
}

function resolveSocketFake() {
  return ensureSocketFake(clientFakeFor(SYM_SOCKET_FAKE), getActiveSocketFake());
}

function resolveMailFake() {
  return ensureMailFake(clientFakeFor(SYM_MAIL_FAKE), getActiveMailFake());
}

async function prepareClient() {
  const client = await getActiveClient();
  if (bufferedHeaders) {
    client.withHeaders(bufferedHeaders);
    bufferedHeaders = null;
  }
  if (bufferedCookies) {
    client.withCookies(bufferedCookies);
    bufferedCookies = null;
  }
  if (bufferedUser) {
    client.actingAs(bufferedUser, bufferedGuard);
    bufferedUser = null;
    bufferedGuard = null;
  }
  if (disableCsrf) {
    client.withoutCsrf();
    disableCsrf = false;
  }
  return client;
}

export const Tester = {
  /** @returns {object} this tester for chaining */
  useDatabaseTransactions() {
    transactionsEnabled = true;
    return this;
  },

  /** @returns {object} this tester for chaining */
  withoutDatabaseTransactions() {
    transactionsEnabled = false;
    return this;
  },

  /**
   * activate fakes on the active client, or standalone fakes when no client exists yet
   * @param {string|string[]|object} [options={}] - fakes to activate by name, list or jobs/socket/mail keys
   * @returns {object} this tester for chaining
   */
  fake(options = {}) {
    let normalized = options;
    if (typeof options === 'string') {
      normalized = { [options]: true };
    } else if (Array.isArray(options)) {
      normalized = Object.fromEntries(options.map((k) => [k, true]));
    }
    if (activeClient) {
      activeClient.fake(normalized);
      return this;
    }
    if (normalized.jobs || normalized.queue) {
      standaloneFakes.push(Job.fake());
    }
    if (normalized.socket) {
      standaloneFakes.push(Socket.fake());
    }
    if (normalized.mail) {
      standaloneFakes.push(Mail.fake());
    }
    return this;
  },

  /** @returns {object} this tester for chaining */
  fakeJobs() {
    return this.fake({ jobs: true });
  },

  /** @returns {object} this tester for chaining */
  fakeSocket() {
    return this.fake({ socket: true });
  },

  /** @returns {object} this tester for chaining */
  fakeMail() {
    return this.fake({ mail: true });
  },

  /**
   * restore the active client fakes and every standalone fake, clearing buffered state
   * @returns {object} this tester for chaining
   */
  restore() {
    if (activeClient) {
      activeClient.restore();
    }
    for (const f of standaloneFakes) {
      try { f.restore(); } catch {}
    }
    standaloneFakes = [];
    bufferedHeaders = null;
    bufferedCookies = null;
    bufferedUser = null;
    bufferedGuard = null;
    disableCsrf = false;
    return this;
  },

  /**
   * add headers to the active client, buffered until a client exists
   * @param {object} headers - header name/value pairs
   * @returns {object} this tester for chaining
   */
  withHeaders(headers) {
    if (activeClient) {
      activeClient.withHeaders(headers);
    } else {
      bufferedHeaders = { ...(bufferedHeaders || {}), ...headers };
    }
    return this;
  },

  /**
   * add cookies to the active client, buffered until a client exists
   * @param {object} cookies - cookie name/value pairs
   * @returns {object} this tester for chaining
   */
  withCookies(cookies) {
    if (activeClient) {
      activeClient.withCookies(cookies);
    } else {
      bufferedCookies = { ...(bufferedCookies || {}), ...cookies };
    }
    return this;
  },

  /** @returns {object} this tester for chaining */
  withoutCsrf() {
    if (activeClient) {
      activeClient.withoutCsrf();
    } else {
      disableCsrf = true;
    }
    return this;
  },

  /**
   * authenticate as a user on the active client, buffered until a client exists
   * @param {*} user - user or user id to act as
   * @param {string} [guard=null] - guard name
   * @returns {object} this tester for chaining
   */
  actingAs(user, guard = null) {
    if (activeClient) {
      activeClient.actingAs(user, guard);
    } else {
      bufferedUser = user;
      bufferedGuard = guard;
    }
    return this;
  },

  /** @param {string} method - http method @param {string} uri - request uri @param {*} [data=null] - payload @param {object} [headers={}] - per-request headers @returns {Promise<TestResponse>} captured response from the prepared client */
  async request(method, uri, data = null, headers = {}) {
    const client = await prepareClient();
    return client.request(method, uri, data, headers);
  },

  /** @param {string} uri - request uri @param {object} [headers={}] - per-request headers @returns {Promise<TestResponse>} captured response from the prepared client */
  async get(uri, headers = {}) {
    const client = await prepareClient();
    return client.get(uri, headers);
  },

  /** @param {string} uri - request uri @param {*} [data=null] - payload @param {object} [headers={}] - per-request headers @returns {Promise<TestResponse>} captured response from the prepared client */
  async post(uri, data = null, headers = {}) {
    const client = await prepareClient();
    return client.post(uri, data, headers);
  },

  /** @param {string} uri - request uri @param {*} [data=null] - payload @param {object} [headers={}] - per-request headers @returns {Promise<TestResponse>} captured response from the prepared client */
  async put(uri, data = null, headers = {}) {
    const client = await prepareClient();
    return client.put(uri, data, headers);
  },

  /** @param {string} uri - request uri @param {*} [data=null] - payload @param {object} [headers={}] - per-request headers @returns {Promise<TestResponse>} captured response from the prepared client */
  async patch(uri, data = null, headers = {}) {
    const client = await prepareClient();
    return client.patch(uri, data, headers);
  },

  /** @param {string} uri - request uri @param {*} [data=null] - payload @param {object} [headers={}] - per-request headers @returns {Promise<TestResponse>} captured response from the prepared client */
  async delete(uri, data = null, headers = {}) {
    const client = await prepareClient();
    return client.delete(uri, data, headers);
  },

  /** @param {string} uri - request uri @param {object} [headers={}] - per-request headers @returns {Promise<TestResponse>} captured response from the prepared client */
  async head(uri, headers = {}) {
    const client = await prepareClient();
    return client.head(uri, headers);
  },

  /** @param {string} uri - request uri @param {object} [headers={}] - per-request headers @returns {Promise<TestResponse>} captured response from the prepared client */
  async options(uri, headers = {}) {
    const client = await prepareClient();
    return client.options(uri, headers);
  },

  /** @param {string} name - route name @param {object} [params={}] - route parameters @param {*} [payload=null] - payload @param {object} [headers={}] - per-request headers @returns {Promise<TestResponse>} captured response from the prepared client */
  async route(name, params = {}, payload = null, headers = {}) {
    const client = await prepareClient();
    return client.route(name, params, payload, headers);
  },

  /** @param {string} handlerStr - controller handler reference @param {object} [options={}] - method, uri, params, query, headers, payload and user options @returns {Promise<TestResponse>} captured response from the prepared client */
  async call(handlerStr, options = {}) {
    const client = await prepareClient();
    return client.call(handlerStr, options);
  },

  /** @returns {Promise<void>} delegated to the prepared client */
  async migrate() {
    const client = await prepareClient();
    return client.migrate();
  },

  /** @returns {Promise<void>} delegated to the prepared client */
  async rollback() {
    const client = await prepareClient();
    return client.rollback();
  },

  /** @param {string|string[]} [seederName=null] - seeder name or names @returns {Promise<void>} delegated to the prepared client */
  async seed(seederName = null) {
    const client = await prepareClient();
    return client.seed(seederName);
  },

  /** @param {string} table - table name @param {object} [match] - column equality conditions @returns {Promise<DatabaseAssertions>} delegated to the prepared client */
  async assertDatabaseHas(table, match) {
    const client = await prepareClient();
    return client.assertDatabaseHas(table, match);
  },

  /** @param {string} table - table name @param {object} [match] - column equality conditions @returns {Promise<DatabaseAssertions>} delegated to the prepared client */
  async assertDatabaseMissing(table, match) {
    const client = await prepareClient();
    return client.assertDatabaseMissing(table, match);
  },

  /** @param {string} table - table name @param {number} expected - expected record count @returns {Promise<DatabaseAssertions>} delegated to the prepared client */
  async assertDatabaseCount(table, expected) {
    const client = await prepareClient();
    return client.assertDatabaseCount(table, expected);
  },

  /** @param {Function} fn - callback receiving the transaction handle @returns {Promise<*>} delegated to the prepared client */
  async useTransaction(fn) {
    const client = await prepareClient();
    return client.useTransaction(fn);
  },

  /** @param {string} job - job name @param {Function|number} [callback=null] - predicate over payload and options, or an expected count @returns {*} job fake assertion result, throws DiagnosticError when jobs were not faked */
  assertDispatched(job, callback = null) {
    return resolveJobFake().assertDispatched(job, callback);
  },

  /** @param {string} job - job name @param {Function} [callback=null] - predicate over payload and options @returns {*} job fake assertion result, throws DiagnosticError when jobs were not faked */
  assertNotDispatched(job, callback = null) {
    return resolveJobFake().assertNotDispatched(job, callback);
  },

  /** @param {string} job - job name @param {number} count - expected dispatch count @returns {*} job fake assertion result, throws DiagnosticError when jobs were not faked */
  assertDispatchedTimes(job, count) {
    return resolveJobFake().assertDispatchedTimes(job, count);
  },

  /** @returns {*} job fake assertion result, throws DiagnosticError when jobs were not faked */
  assertNothingDispatched() {
    return resolveJobFake().assertNothingDispatched();
  },

  /** @param {string} [job=null] - job name filter @param {Function} [callback=null] - predicate over payload and options @returns {Array<object>} matching dispatched records, throws DiagnosticError when jobs were not faked */
  dispatched(job = null, callback = null) {
    return resolveJobFake().dispatched(job, callback);
  },

  /** @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertBroadcast(event, callback = null) {
    return resolveSocketFake().assertBroadcast(event, callback);
  },

  /** @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertNotBroadcast(event, callback = null) {
    return resolveSocketFake().assertNotBroadcast(event, callback);
  },

  /** @param {*} userOrId - user or user id @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertSentToUser(userOrId, event, callback = null) {
    return resolveSocketFake().assertSentToUser(userOrId, event, callback);
  },

  /** @param {*} userOrId - user or user id @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertNotSentToUser(userOrId, event, callback = null) {
    return resolveSocketFake().assertNotSentToUser(userOrId, event, callback);
  },

  /** @param {string} sessionId - socket session id @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertSentToSession(sessionId, event, callback = null) {
    return resolveSocketFake().assertSentToSession(sessionId, event, callback);
  },

  /** @param {string} sessionId - socket session id @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertNotSentToSession(sessionId, event, callback = null) {
    return resolveSocketFake().assertNotSentToSession(sessionId, event, callback);
  },

  /** @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertSent(event, callback = null) {
    return resolveSocketFake().assertSent(event, callback);
  },

  /** @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertNotSent(event, callback = null) {
    return resolveSocketFake().assertNotSent(event, callback);
  },

  /** @param {string} event - event name @param {number} count - expected send count @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertSentTimes(event, count) {
    return resolveSocketFake().assertSentTimes(event, count);
  },

  /** @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertNothingSent() {
    return resolveSocketFake().assertNothingSent();
  },

  /** @param {*} userOrId - user or user id @param {string} [guardName=null] - guard name filter @returns {*} socket fake assertion result, throws DiagnosticError when socket was not faked */
  assertRevoked(userOrId, guardName = null) {
    return resolveSocketFake().assertRevoked(userOrId, guardName);
  },

  /** @param {string} [event=null] - event name filter @param {Function} [callback=null] - predicate over data and entry @returns {Array<object>} matching sent entries, throws DiagnosticError when socket was not faked */
  sent(event = null, callback = null) {
    return resolveSocketFake().sent(event, callback);
  },

  /** @param {string} [event=null] - event name filter @param {Function} [callback=null] - predicate over data and entry @returns {Array<object>} matching broadcast entries, throws DiagnosticError when socket was not faked */
  broadcasted(event = null, callback = null) {
    return resolveSocketFake().broadcasted(event, callback);
  },

  /** @param {string|Function} [predicate] - expected view, template or subject, or predicate over sent messages @returns {*} mail fake assertion result, throws DiagnosticError when mail was not faked */
  assertSentMail(predicate) {
    return resolveMailFake().assertSent(predicate);
  },

  /** @param {string|Function} [predicate] - expected view, template or subject, or predicate over queued messages @returns {*} mail fake assertion result, throws DiagnosticError when mail was not faked */
  assertQueuedMail(predicate) {
    return resolveMailFake().assertQueued(predicate);
  },

  /** @returns {*} mail fake assertion result, throws DiagnosticError when mail was not faked */
  assertNothingMailSent() {
    return resolveMailFake().assertNothingSent();
  },

  /** @param {number} expectedCount - expected sent count @returns {*} mail fake assertion result, throws DiagnosticError when mail was not faked */
  assertSentMailCount(expectedCount) {
    return resolveMailFake().assertSentCount(expectedCount);
  },

  /**
   * open a browser client on the prepared client, or on a fresh client for options.app
   * @param {string} [uri=/] - uri to visit
   * @param {object} [options={}] - browser options, app selects a fresh client
   * @returns {Promise<object>} initialized browser client
   */
  async browse(uri = '/', options = {}) {
    if (options?.app) {
      const client = new TestClient(options.app);
      return client.browse(uri, options);
    }
    const client = await prepareClient();
    return client.browse(uri, options);
  }
};

export default Tester;