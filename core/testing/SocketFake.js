/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import assert from 'node:assert/strict';
import { serializeModelId, extractTargetId } from '../support/ModelKey.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';

function normalizeUserId(userOrId) {
  if (userOrId === null || userOrId === undefined || userOrId === '') return null;
  const raw = extractTargetId(userOrId);
  if (raw === null || raw === undefined || raw === '') return null;
  return serializeModelId(raw);
}

function normalizeUserIds(userIds) {
  const list = Array.isArray(userIds) ? userIds : [userIds];
  return list.map((id) => serializeModelId(extractTargetId(id)));
}

function assertFilterTypes(event, callback) {
  if (event !== null && typeof event !== 'string') {
    throw new TypeError(`unsupported event name type for SocketFake: expected string or null, received ${typeof event}`);
  }
  if (callback !== null && typeof callback !== 'function') {
    throw new TypeError(`unsupported predicate type for SocketFake: expected function or null, received ${typeof callback}`);
  }
}

export default class SocketFake {
  #events;
  #onRestore;

  /**
   * @param {Function} [onRestore=null] - callback invoked by restore to clear the active fake
   */
  constructor(onRestore = null) {
    this.#events = [];
    this.#onRestore = onRestore;
    this.clients = new Set();
  }

  /** @returns {Array<object>} copy of every recorded socket event */
  get events() {
    return [...this.#events];
  }

  #record(entry) {
    const item = {
      ...entry,
      timestamp: Date.now()
    };
    this.#events.push(item);
    return item;
  }

  /**
   * record a broadcast instead of sending it
   * @param {string} event - event name
   * @param {*} data - event payload
   * @param {*} [excludeWs=null] - excluded socket recorded on the entry
   * @returns {object} the recorded entry with a timestamp
   */
  broadcast(event, data, excludeWs = null) {
    return this.#record({ type: 'broadcast', event, data, excludeWs });
  }

  /**
   * record a state broadcast instead of sending it
   * @param {string} target - state target name
   * @param {*} state - state value
   * @param {*} [excludeWs=null] - excluded socket recorded on the entry
   * @returns {object} the recorded entry with a timestamp
   */
  setState(target, state, excludeWs = null) {
    return this.#record({ type: 'setState', target, state, excludeWs });
  }

  /**
   * record a live table notification as a live:table event
   * @param {string} table - table name
   * @param {string} action - change action recorded as data
   * @param {object} [changedData={}] - changed data recorded on the entry
   * @returns {object} the recorded entry with a timestamp
   */
  liveNotify(table, action, changedData = {}) {
    return this.#record({
      type: 'liveNotify',
      table,
      action,
      changedData,
      event: `live:${table}`,
      data: { action }
    });
  }

  /**
   * record an event to one user, or return an emit/setState chain when event is omitted
   * @param {*} userOrId - user or user id
   * @param {string} [event] - event name, omit for the chainable form
   * @param {*} [data] - event payload
   * @returns {object} the recorded entry, or the chainable sender object
   */
  toUser(userOrId, event, data) {
    if (event === undefined) {
      return {
        emit: (evt, payload) => this.toUser(userOrId, evt, payload),
        setState: (target, state) => this.toUserState(userOrId, target, state)
      };
    }
    const user = normalizeUserId(userOrId);
    if (user === null) return undefined;
    return this.#record({
      type: 'toUser',
      user,
      rawUser: userOrId,
      event,
      data
    });
  }

  /**
   * record a state change to one user
   * @param {*} userOrId - user or user id
   * @param {string} target - state target name
   * @param {*} state - state value
   * @returns {object} the recorded entry with a timestamp
   */
  toUserState(userOrId, target, state) {
    const user = normalizeUserId(userOrId);
    if (user === null) return undefined;
    return this.#record({
      type: 'toUserState',
      user,
      rawUser: userOrId,
      target,
      state
    });
  }

  /**
   * record an event to several users, or return an emit/setState chain when event is omitted
   * @param {Array|*} userIds - user ids, a single id is wrapped
   * @param {string} [event] - event name, omit for the chainable form
   * @param {*} [data] - event payload
   * @returns {object} the recorded entry, or the chainable sender object
   */
  toUsers(userIds, event, data) {
    if (event === undefined) {
      return {
        emit: (evt, payload) => this.toUsers(userIds, evt, payload),
        setState: (target, state) => this.toUsersState(userIds, target, state)
      };
    }
    const normalized = normalizeUserIds(userIds);
    return this.#record({ type: 'toUsers', users: normalized, event, data });
  }

  /**
   * record a state change to several users
   * @param {Array|*} userIds - user ids, a single id is wrapped
   * @param {string} target - state target name
   * @param {*} state - state value
   * @returns {object} the recorded entry with a timestamp
   */
  toUsersState(userIds, target, state) {
    const normalized = normalizeUserIds(userIds);
    return this.#record({ type: 'toUsersState', users: normalized, target, state });
  }

  /**
   * record an event to one session, or return an emit/setState chain when event is omitted
   * @param {string} sessionId - socket session id
   * @param {string} [event] - event name, omit for the chainable form
   * @param {*} [data] - event payload
   * @returns {object} the recorded entry, or the chainable sender object
   */
  toSession(sessionId, event, data) {
    if (event === undefined) {
      return {
        emit: (evt, payload) => this.toSession(sessionId, evt, payload),
        setState: (target, state) => this.toSessionState(sessionId, target, state)
      };
    }
    if (!sessionId) return undefined;
    return this.#record({ type: 'toSession', session: sessionId, event, data });
  }

  /**
   * record a state change to one session
   * @param {string} sessionId - socket session id
   * @param {string} target - state target name
   * @param {*} state - state value
   * @returns {object} the recorded entry with a timestamp
   */
  toSessionState(sessionId, target, state) {
    if (!sessionId) return undefined;
    return this.#record({ type: 'toSessionState', session: sessionId, target, state });
  }

  /**
   * record an event to one socket, or return an emit/setState chain when event is omitted
   * @param {*} ws - socket handle recorded on the entry
   * @param {string} [event] - event name, omit for the chainable form
   * @param {*} [data] - event payload
   * @returns {object} the recorded entry, or the chainable sender object
   */
  to(ws, event, data) {
    if (!ws || typeof ws !== 'object' || typeof ws.send !== 'function') {
      throw new DiagnosticError('Socket.to() requires a valid WebSocket instance', {
        for: 'target',
        received: typeof ws,
        expected: 'WebSocket instance',
        tip: 'use Socket.toUser() for user targets or Socket.toSession() for session targets'
      });
    }
    if (event === undefined) {
      return {
        emit: (evt, payload) => this.to(ws, evt, payload),
        setState: (target, state) => {
          if ('readyState' in ws && ws.readyState !== 1) return undefined;
          return this.#record({ type: 'toState', ws, target, state });
        }
      };
    }
    if ('readyState' in ws && ws.readyState !== 1) return undefined;
    return this.#record({ type: 'to', ws, event, data });
  }

  /**
   * get guard-scoped toUser and toUsers senders recording the guard name
   * @param {string} name - guard name
   * @returns {object} senders with toUser and toUsers methods
   */
  guard(name) {
    return {
      toUser: (userOrId, event, data) => {
        if (event === undefined) {
          return {
            emit: (evt, payload) => this.toGuardUser(name, userOrId, evt, payload),
            setState: (target, state) => this.toGuardUserState(name, userOrId, target, state)
          };
        }
        return this.toGuardUser(name, userOrId, event, data);
      },
      toUsers: (userIds, event, data) => {
        if (event === undefined) {
          return {
            emit: (evt, payload) => this.toGuardUsers(name, userIds, evt, payload),
            setState: (target, state) => this.toGuardUsersState(name, userIds, target, state)
          };
        }
        return this.toGuardUsers(name, userIds, event, data);
      }
    };
  }

  /**
   * record an event to one user on a guard, or return an emit/setState chain when event is omitted
   * @param {string} guardName - guard name
   * @param {*} userOrId - user or user id
   * @param {string} [event] - event name, omit for the chainable form
   * @param {*} [data] - event payload
   * @returns {object} the recorded entry, or the chainable sender object
   */
  toGuardUser(guardName, userOrId, event, data) {
    if (event === undefined) {
      return {
        emit: (evt, payload) => this.toGuardUser(guardName, userOrId, evt, payload),
        setState: (target, state) => this.toGuardUserState(guardName, userOrId, target, state)
      };
    }
    const user = normalizeUserId(userOrId);
    if (user === null) return undefined;
    return this.#record({
      type: 'toGuardUser',
      guard: guardName,
      user,
      rawUser: userOrId,
      event,
      data
    });
  }

  /**
   * record a state change to one user on a guard
   * @param {string} guardName - guard name
   * @param {*} userOrId - user or user id
   * @param {string} target - state target name
   * @param {*} state - state value
   * @returns {object} the recorded entry with a timestamp
   */
  toGuardUserState(guardName, userOrId, target, state) {
    const user = normalizeUserId(userOrId);
    if (user === null) return undefined;
    return this.#record({
      type: 'toGuardUserState',
      guard: guardName,
      user,
      rawUser: userOrId,
      target,
      state
    });
  }

  /**
   * record an event to several users on a guard, or return an emit/setState chain when event is omitted
   * @param {string} guardName - guard name
   * @param {Array|*} userIds - user ids, a single id is wrapped
   * @param {string} [event] - event name, omit for the chainable form
   * @param {*} [data] - event payload
   * @returns {object} the recorded entry, or the chainable sender object
   */
  toGuardUsers(guardName, userIds, event, data) {
    if (event === undefined) {
      return {
        emit: (evt, payload) => this.toGuardUsers(guardName, userIds, evt, payload),
        setState: (target, state) => this.toGuardUsersState(guardName, userIds, target, state)
      };
    }
    const normalized = normalizeUserIds(userIds);
    return this.#record({
      type: 'toGuardUsers',
      guard: guardName,
      users: normalized,
      event,
      data
    });
  }

  /**
   * record a state change to several users on a guard
   * @param {string} guardName - guard name
   * @param {Array|*} userIds - user ids, a single id is wrapped
   * @param {string} target - state target name
   * @param {*} state - state value
   * @returns {object} the recorded entry with a timestamp
   */
  toGuardUsersState(guardName, userIds, target, state) {
    const normalized = normalizeUserIds(userIds);
    return this.#record({
      type: 'toGuardUsersState',
      guard: guardName,
      users: normalized,
      target,
      state
    });
  }

  /**
   * record a session revocation for a user
   * @param {*} userOrId - user or user id
   * @param {string} [guardName=null] - guard name recorded on the entry
   * @returns {object} the recorded entry with a timestamp
   */
  revokeUser(userOrId, guardName = null) {
    const user = normalizeUserId(userOrId);
    if (user === null) return undefined;
    return this.#record({
      type: 'revokeUser',
      user,
      guard: guardName
    });
  }

  /**
   * filter recorded entries by event name and a predicate over data and entry
   * @param {string} [event=null] - event name filter
   * @param {Function} [callback=null] - predicate receiving data and the recorded entry
   * @returns {Array<object>} matching recorded entries
   */
  sent(event = null, callback = null) {
    assertFilterTypes(event, callback);
    return this.#events.filter((item) => {
      if (event && item.event !== event) return false;
      if (callback) {
        return Boolean(callback(item.data, item));
      }
      return true;
    });
  }

  /**
   * filter recorded broadcasts by event name and a predicate over data and entry
   * @param {string} [event=null] - event name filter
   * @param {Function} [callback=null] - predicate receiving data and the recorded entry
   * @returns {Array<object>} matching broadcast entries
   */
  broadcasted(event = null, callback = null) {
    assertFilterTypes(event, callback);
    return this.#events.filter((item) => {
      if (item.type !== 'broadcast') return false;
      if (event && item.event !== event) return false;
      if (callback) {
        return Boolean(callback(item.data, item));
      }
      return true;
    });
  }

  /** @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {boolean} true on success, throws AssertionError otherwise */
  assertBroadcast(event, callback = null) {
    const matches = this.broadcasted(event, callback);
    if (matches.length > 0) return true;
    assert.fail(`expected event [${event}] to be broadcasted`);
  }

  /** @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {boolean} true on success, throws AssertionError otherwise */
  assertNotBroadcast(event, callback = null) {
    const matches = this.broadcasted(event, callback);
    if (matches.length === 0) return true;
    assert.fail(`expected event [${event}] not to be broadcasted`);
  }

  /** @param {*} userOrId - user or user id @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {boolean} true on success, throws AssertionError otherwise */
  assertSentToUser(userOrId, event, callback = null) {
    assertFilterTypes(event, callback);
    const expectedUser = normalizeUserId(userOrId);
    const matches = this.#events.filter((item) => {
      const isTarget = item.type === 'toUser' || item.type === 'toGuardUser' ||
        (Array.isArray(item.users) && item.users.includes(expectedUser));
      if (!isTarget) return false;
      if (item.user && item.user !== expectedUser) return false;
      if (item.event !== event) return false;
      if (callback) {
        return Boolean(callback(item.data, item));
      }
      return true;
    });
    if (matches.length > 0) return true;
    assert.fail(`expected event [${event}] to be sent to user [${expectedUser}]`);
  }

  /** @param {*} userOrId - user or user id @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {boolean} true on success, throws AssertionError otherwise */
  assertNotSentToUser(userOrId, event, callback = null) {
    assertFilterTypes(event, callback);
    const expectedUser = normalizeUserId(userOrId);
    const matches = this.#events.filter((item) => {
      const isTarget = item.type === 'toUser' || item.type === 'toGuardUser' ||
        (Array.isArray(item.users) && item.users.includes(expectedUser));
      if (!isTarget) return false;
      if (item.user && item.user !== expectedUser) return false;
      if (item.event !== event) return false;
      if (callback) {
        return Boolean(callback(item.data, item));
      }
      return true;
    });
    if (matches.length === 0) return true;
    assert.fail(`expected event [${event}] not to be sent to user [${expectedUser}]`);
  }

  /** @param {string} sessionId - socket session id @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {boolean} true on success, throws AssertionError otherwise */
  assertSentToSession(sessionId, event, callback = null) {
    assertFilterTypes(event, callback);
    const sid = sessionId;
    const matches = this.#events.filter((item) => {
      if (item.type !== 'toSession' || item.session !== sid || item.event !== event) return false;
      if (callback) {
        return Boolean(callback(item.data, item));
      }
      return true;
    });
    if (matches.length > 0) return true;
    assert.fail(`expected event [${event}] to be sent to session [${sid}]`);
  }

  /** @param {string} sessionId - socket session id @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {boolean} true on success, throws AssertionError otherwise */
  assertNotSentToSession(sessionId, event, callback = null) {
    assertFilterTypes(event, callback);
    const sid = sessionId;
    const matches = this.#events.filter((item) => {
      if (item.type !== 'toSession' || item.session !== sid || item.event !== event) return false;
      if (callback) {
        return Boolean(callback(item.data, item));
      }
      return true;
    });
    if (matches.length === 0) return true;
    assert.fail(`expected event [${event}] not to be sent to session [${sid}]`);
  }

  /** @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {boolean} true on success, throws AssertionError otherwise */
  assertSent(event, callback = null) {
    const matches = this.sent(event, callback);
    if (matches.length > 0) return true;
    assert.fail(`expected event [${event}] to be sent`);
  }

  /** @param {string} event - event name @param {Function} [callback=null] - predicate over data and entry @returns {boolean} true on success, throws AssertionError otherwise */
  assertNotSent(event, callback = null) {
    const matches = this.sent(event, callback);
    if (matches.length === 0) return true;
    assert.fail(`expected event [${event}] not to be sent`);
  }

  /** @param {string} event - event name @param {number} count - expected send count @returns {boolean} true on success, throws AssertionError otherwise */
  assertSentTimes(event, count) {
    if (typeof count !== 'number') {
      throw new TypeError(`unsupported count type for SocketFake.assertSentTimes: expected number, received ${typeof count}`);
    }
    const matches = this.sent(event);
    if (matches.length === count) return true;
    assert.fail(`expected event [${event}] to be sent ${count} times but was sent ${matches.length} times`);
  }

  /** @returns {boolean} true on success, throws AssertionError otherwise */
  assertNothingSent() {
    if (this.#events.length === 0) return true;
    assert.fail(`expected no socket events to be sent but ${this.#events.length} were recorded`);
  }

  /** @param {*} userOrId - user or user id @param {string} [guardName=null] - guard name filter @returns {boolean} true on success, throws AssertionError otherwise */
  assertRevoked(userOrId, guardName = null) {
    const expectedUser = normalizeUserId(userOrId);
    const matches = this.#events.filter((item) => {
      if (item.type !== 'revokeUser' || item.user !== expectedUser) return false;
      if (guardName && item.guard !== guardName) return false;
      return true;
    });
    if (matches.length > 0) return true;
    assert.fail(`expected user [${expectedUser}] session to be revoked`);
  }

  /** @returns {SocketFake} this instance for chaining */
  reset() {
    this.#events = [];
    return this;
  }

  /** @returns {SocketFake} this instance for chaining */
  restore() {
    if (typeof this.#onRestore === 'function') {
      this.#onRestore();
    }
    return this;
  }
}