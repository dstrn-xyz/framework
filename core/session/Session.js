/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Hash from '../support/Hash.js';
import { getRequestCold, ensureRequestCold, getRequestHeader, getRequestState } from '../http/RequestState.js';
import { registerSessionRequest, getSessionRequest } from './SessionState.js';
import { buildCookieOptions } from '../support/CookieOptions.js';

export function buildSessionCookieOptions(session, ttl) {
  const req = getSessionRequest(session);
  if (!req) return undefined;
  return buildCookieOptions(req, ttl, { withExpires: true });
}

export default class Session {
  constructor(req) {
    registerSessionRequest(this, req);
  }

  get #isStealth() {
    return getSessionRequest(this).app?.sessionDriver === 'stealth';
  }

  get #cookieName() {
    return getSessionRequest(this).app?.sessionCookieName || 'sid';
  }

  #getCookie(name) {
    return getSessionRequest(this).cookies?.[name];
  }

  #setSidCookie(sid, ttl) {
    if (!getSessionRequest(this).res) return;
    getSessionRequest(this).res.cookie(this.#cookieName, sid, buildSessionCookieOptions(this, ttl));
  }

  #loadData() {
    const reqCold = ensureRequestCold(getSessionRequest(this));
    if (reqCold.sessionData) return reqCold.sessionData;
    if (reqCold.sessionLoadPromise) return reqCold.sessionLoadPromise;

    const request = getSessionRequest(this);
    const requestState = getRequestState(request);
    if (!reqCold.sid && !reqCold.cookies?.[this.#cookieName] && (!requestState.native || requestState.headers || requestState.transport?.headers) && !getRequestHeader(request, 'cookie')) {
      reqCold.sessionData = {};
      return reqCold.sessionData;
    }

    const cookieSid = this.#getCookie(this.#cookieName) ?? null;
    let sid = reqCold.sid || cookieSid;
    if (!sid) {
      reqCold.sessionData = {};
      return reqCold.sessionData;
    }

    reqCold.sessionLoadPromise = (async () => {
      const store = getSessionRequest(this).app?.sessionStore;
      const found = store ? await store.find(sid) : null;
      if (!found && !this.#isStealth && !reqCold.sid && cookieSid) {
        sid = Hash.random(16);
        reqCold.sid = sid;
        reqCold.sessionData = {};
      } else {
        reqCold.sid = sid;
        reqCold.sessionData = found ? { ...found } : {};
      }
      return reqCold.sessionData;
    })().finally(() => {
      reqCold.sessionLoadPromise = null;
    });

    return reqCold.sessionLoadPromise;
  }

  /**
   * retrieve session value by key with optional fallback
   * @param {string} [key] - session key name
   * @param {*} [fallback] - default value when key is missing
   * @returns {Promise<*>} resolved session value or full session data object
   */
  async get(key, fallback) {
    const pending = this.#loadData();
    const data = pending instanceof Promise ? await pending : pending;
    return key ? (data[key] ?? fallback) : { ...data };
  }

  /**
   * store value or key value object in session
   * @param {string|object} key - session key name or object of key value pairs
   * @param {*} [value] - session value when key is string
   * @param {number|null} [ttl=null] - optional time to live in milliseconds
   * @returns {Promise<boolean|string>} result status or token string
   */
  async put(key, value, ttl = null) {
    const reqCold = ensureRequestCold(getSessionRequest(this));
    if (!reqCold) return getSessionRequest(this).app?.sessionStore ? null : this.#getCookie(this.#cookieName);
    const store = getSessionRequest(this).app?.sessionStore;
    const defaultSid = this.#getCookie(this.#cookieName);
    let data = Object.create(null);

    if (typeof key === 'object' && key !== null) {
      for (const k in key) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype' || k === '_sid' || k === '_exp') continue;
        data[k] = key[k];
      }
    } else if (typeof key === 'string') {
      if (key !== '__proto__' && key !== 'constructor' && key !== 'prototype' && key !== '_sid' && key !== '_exp') {
        data[key] = value;
      }
    }

    await this.#loadData();
    let sid = reqCold.sid || defaultSid;
    const current = reqCold.sessionData || {};
    Object.assign(current, data);
    reqCold.sessionData = current;

    if (ttl !== null && ttl !== undefined) {
      current._exp = Date.now() + ttl;
      reqCold.pendingTtl = ttl;
    }

    if (this.#isStealth) {
      if (!store) return false;
      const result = await store.set(sid, current, ttl);
      if (typeof result === 'string') {
        sid = result;
        reqCold.sid = sid;
      }
      const effectiveTtl = ttl ?? reqCold.pendingTtl ?? (current._exp ? Math.max(0, current._exp - Date.now()) : null);
      if (getSessionRequest(this).res) this.#setSidCookie(sid, effectiveTtl);
      return result;
    }

    if (!sid) sid = Hash.random(16);
    reqCold.sid = sid;

    reqCold.sessionDirty = true;
    const effectiveTtl = ttl ?? reqCold.pendingTtl;
    if (getSessionRequest(this).res && (!defaultSid || effectiveTtl || sid !== defaultSid)) {
      this.#setSidCookie(sid, effectiveTtl);
    }

    return true;
  }

  /**
   * alias for put to store value in session
   * @param {string|object} key - session key name or object of key value pairs
   * @param {*} [value] - session value when key is string
   * @param {number|null} [ttl=null] - optional time to live in milliseconds
   * @returns {Promise<boolean|string>} result status or token string
   */
  async set(key, value, ttl = null) {
    return this.put(key, value, ttl);
  }

  /**
   * store persistent value in session for ten years
   * @param {string|object} key - session key name or object of key value pairs
   * @param {*} [value] - session value when key is string
   * @returns {Promise<boolean|string>} result status or token string
   */
  async permanent(key, value) {
    if (typeof key === 'string') {
      return this.put(key, value, 10 * 365 * 24 * 60 * 60 * 1000);
    }
    return this.put(key, undefined, 10 * 365 * 24 * 60 * 60 * 1000);
  }

  /**
   * retrieve all session data
   * @returns {Promise<object>} full session data object
   */
  async all() {
    return this.get();
  }

  /**
   * determine if session contains a non null key
   * @param {string} key - session key name
   * @returns {Promise<boolean>} true if key exists and is not null
   */
  async has(key) {
    if (!key) return false;
    const val = await this.get(key);
    return val !== undefined && val !== null;
  }

  /**
   * remove all session data and invalidate session
   * @returns {Promise<boolean>} deletion result
   */
  async flush() {
    return this.forget();
  }

  /**
   * remove specific key or all session data
   * @param {string} [key] - session key name to remove
   * @returns {Promise<boolean|string>} removal result status
   */
  async forget(key) {
    const reqCold = ensureRequestCold(getSessionRequest(this));
    if (!reqCold) return getSessionRequest(this).app?.sessionStore ? null : this.#getCookie(this.#cookieName);
    const store = getSessionRequest(this).app?.sessionStore;
    const defaultSid = this.#getCookie(this.#cookieName);
    const sid = reqCold.sid || defaultSid;

    if (key) {
      await this.#loadData();
      const data = reqCold.sessionData;
      if (!data) return false;
      delete data[key];
      reqCold.sessionData = data;

      if (this.#isStealth) {
        const effectiveTtl = reqCold.pendingTtl ?? (data._exp ? Math.max(0, data._exp - Date.now()) : null);
        const result = store ? await store.set(sid, data) : true;
        if (typeof result === 'string') {
          reqCold.sid = result;
          this.#setSidCookie(result, effectiveTtl);
        }
        return result;
      }

      reqCold.sessionDirty = true;
      return true;
    }

    reqCold.sessionData = null;
    reqCold.sessionDirty = false;
    reqCold.pendingTtl = null;

    if (getSessionRequest(this).res) {
      getSessionRequest(this).res.cookie(this.#cookieName, '', { ...buildSessionCookieOptions(this), expires: new Date(0) });
    }
    reqCold.sid = Hash.random(16);
    return this.#isStealth ? true : (store ? await store.destroy(sid) : true);
  }

  /**
   * flash value into session for next request
   * @param {string} key - flash key name
   * @param {*} value - flash value
   * @returns {Promise<boolean|string>} persistence result
   */
  async flash(key, value) {
    const reqCold = ensureRequestCold(getSessionRequest(this));
    if (!reqCold) return getSessionRequest(this).app?.sessionStore ? null : this.#getCookie(this.#cookieName);
    const store = getSessionRequest(this).app?.sessionStore;
    const defaultSid = this.#getCookie(this.#cookieName);

    await this.#loadData();
    let sid = reqCold.sid || defaultSid;
    const data = reqCold.sessionData || {};
    data._flash = data._flash || {};
    data._flash[key] = value;
    reqCold.sessionData = data;

    if (!sid) sid = Hash.random(16);
    reqCold.sid = sid;

    const effectiveTtl = reqCold.pendingTtl ?? (reqCold.sessionData?._exp ? Math.max(0, reqCold.sessionData._exp - Date.now()) : null);
    const result = store ? await store.set(sid, reqCold.sessionData, reqCold.pendingTtl) : true;
    reqCold.sessionDirty = false;

    if (this.#isStealth && typeof result === 'string') {
      reqCold.sid = result;
      if (getSessionRequest(this).res) this.#setSidCookie(result, effectiveTtl);
    } else if (getSessionRequest(this).res && (!defaultSid || sid !== defaultSid || effectiveTtl)) {
      this.#setSidCookie(sid, effectiveTtl);
    }

    return result;
  }

  /**
   * get or override session identifier
   * @param {string} [newId] - optional replacement session id
   * @returns {string|null} session identifier
   */
  id(newId) {
    if (newId) {
      const cold = ensureRequestCold(getSessionRequest(this));
      if (cold) cold.sid = newId;
    }
    return getRequestCold(getSessionRequest(this))?.sid || this.#getCookie(this.#cookieName);
  }

  /**
   * regenerate session identifier to prevent fixation
   * @param {boolean} [preserveData=true] - whether to keep current session data
   * @returns {Promise<string>} new session identifier
   */
  async regenerate(preserveData = true) {
    const reqCold = ensureRequestCold(getSessionRequest(this));
    if (!reqCold) return getSessionRequest(this).app?.sessionStore ? null : this.#getCookie(this.#cookieName);
    const store = getSessionRequest(this).app?.sessionStore;
    const defaultSid = this.#getCookie(this.#cookieName);
    const oldSid = reqCold.sid || defaultSid;

    if (preserveData && !reqCold.sessionData && oldSid && store) {
      reqCold.sessionData = (await store.find(oldSid)) || {};
    }

    const dataToKeep = preserveData && reqCold.sessionData
      ? Object.assign(Object.create(null), reqCold.sessionData)
      : Object.create(null);

    if (getSessionRequest(this) && typeof getSessionRequest(this).rotateCsrfToken === 'function') {
      getSessionRequest(this).rotateCsrfToken();
    }

    const remainingTtl = dataToKeep._exp ? Math.max(0, dataToKeep._exp - Date.now()) : null;
    const effectiveTtl = reqCold.pendingTtl ?? remainingTtl;

    if (this.#isStealth) {
      reqCold.sessionData = dataToKeep;
      dataToKeep._sid = Hash.random(16);
      if (store) {
        const result = await store.set(oldSid || Hash.random(16), dataToKeep, effectiveTtl);
        if (typeof result === 'string') {
          reqCold.sid = result;
          this.#setSidCookie(result, effectiveTtl);
        }
      }
      return reqCold.sid;
    }

    const newSid = Hash.random(16);
    reqCold.sid = newSid;
    reqCold.sessionData = dataToKeep;
    this.#setSidCookie(newSid, effectiveTtl);

    if (store) {
      await store.set(newSid, reqCold.sessionData, effectiveTtl);
      reqCold.sessionDirty = false;
    } else {
      reqCold.sessionDirty = true;
    }

    if (oldSid && oldSid !== newSid && store) {
      try {
        await store.destroy(oldSid);
      } catch { }
    }

    return newSid;
  }

  /**
   * persist dirty session data to configured session driver
   * @returns {Promise<void>}
   */
  async flushDirty() {
    const reqCold = getRequestCold(getSessionRequest(this));
    if (!reqCold?.sessionDirty || !reqCold.sessionData) return;
    const store = getSessionRequest(this).app?.sessionStore;
    let sid = reqCold.sid;
    if (!sid && !this.#isStealth) {
      const defaultSid = this.#getCookie(this.#cookieName);
      if (defaultSid && store) {
        const found = await store.find(defaultSid);
        if (found) sid = defaultSid;
      }
      if (!sid) {
        sid = Hash.random(16);
        if (getSessionRequest(this).res) this.#setSidCookie(sid, reqCold.pendingTtl);
      }
    } else if (!sid) {
      sid = this.#getCookie(this.#cookieName) || (this.#isStealth ? Hash.random(16) : null);
    }
    if (!store || !sid) return;
    reqCold.sid = sid;
    const result = await store.set(sid, reqCold.sessionData, reqCold.pendingTtl);
    if (this.#isStealth && typeof result === 'string') {
      reqCold.sid = result;
      const effectiveTtl = reqCold.pendingTtl ?? (reqCold.sessionData?._exp ? Math.max(0, reqCold.sessionData._exp - Date.now()) : null);
      if (getSessionRequest(this).res) this.#setSidCookie(result, effectiveTtl);
    }
    reqCold.sessionDirty = false;
  }
}