/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Hash from '../support/Hash.js';
import Config from '../support/Config.js';
import MemorySessionDriver from './MemorySessionDriver.js';
import DatabaseSessionDriver from './DatabaseSessionDriver.js';
import StealthSessionDriver from './StealthSessionDriver.js';

/**
 * manages session storage through pluggable drivers (memory/database/stealth)
 * provides session lifecycle operations and automatic gc
 */
export default class SessionStore {
  #gcInterval;

  /**
   * @param {App} app - the application instance
   */
  constructor(app) {
    this.app = app;
    this.ttl = Number(Config.get('session.lifetime', 120)) * 60 * 1000;
    this.driver = this.#createDriver();
    this.#gcInterval = setInterval(() => {
      this.driver.gc().catch(err => {
        const logger = this.app?.logger;
        if (logger?.warn) logger.warn(`[session] gc failed: ${err.message}`);
      });
    }, 15 * 60 * 1000);
    if (this.#gcInterval.unref) this.#gcInterval.unref();
    if (this.app && typeof this.app.registerCleanup === 'function') {
      this.app.registerCleanup(() => this.close());
    }
  }

  #createDriver() {
    switch (this.app.sessionDriver) {
      case 'database':
        return new DatabaseSessionDriver(this.app.db);
      case 'stealth':
        return new StealthSessionDriver();
      default:
        return new MemorySessionDriver();
    }
  }

  /**
   * get the underlying driver's session map (memory driver only)
   * @returns {Map|undefined}
   */
  get sessions() {
    return this.driver.sessions;
  }

  /**
   * ensure the sessions table exists (database driver only)
   * @returns {Promise<void>}
   */
  async ensureTable() {
    if (typeof this.driver.ensureTable === 'function') {
      return this.driver.ensureTable();
    }
  }

  /**
   * create a new session and return its id
   * in stealth mode the returned id is the encrypted blob the client must send back as the cookie
   * in memory/database mode the returned id is a random hex string
   * @param {object} [data={}] - initial session data
   * @returns {Promise<string>} session id (or encrypted blob in stealth mode)
   */
  async create(data = {}) {
    const sessionId = Hash.random(16);
    const expiresAt = Date.now() + this.ttl;

    if (this.app.sessionDriver === 'stealth') {
      const payload = { _sid: sessionId, ...data };
      return await this.driver.save(sessionId, payload, expiresAt);
    }

    if (typeof this.driver.save === 'function') {
      await this.driver.save(sessionId, data, expiresAt, true);
    }

    return sessionId;
  }

  /**
   * get session data by id
   * @param {string} sessionId - session id (encrypted blob in stealth mode)
   * @returns {Promise<object|null>} session data or null if expired/missing
   */
  async find(sessionId) {
    if (!sessionId) return null;
    return this.driver.find(sessionId);
  }

  /**
   * set or update session data
   * @param {string} sessionId - session id
   * @param {object} data - session data to store
   * @param {number|null} [ttl=null] - custom ttl in ms, defaults to 1 hour
   * @returns {Promise<boolean|string>} true on success, encrypted blob if stealth
   */
  async set(sessionId, data, ttl = null) {
    const isExplicit = ttl !== null && ttl !== undefined;
    const expiresAt = Date.now() + (ttl ?? this.ttl);
    if (this.app.sessionDriver !== 'stealth' && !sessionId) return false;
    if (this.app.sessionDriver === 'stealth' && data && typeof data === 'object') {
      if (isExplicit || !data._exp || expiresAt > data._exp) {
        data._exp = expiresAt;
      }
      if (!data._sid) {
        data._sid = Hash.random(16);
      }
    }
    return await this.driver.save(sessionId, data, data?._exp ?? expiresAt, isExplicit);
  }

  /**
   * destroy a session by id
   * @param {string} sessionId - session id
   * @returns {Promise<boolean>} true on success
   */
  async destroy(sessionId) {
    if (!sessionId) return true;
    return this.driver.destroy(sessionId);
  }

  close() {
    if (this.#gcInterval) {
      clearInterval(this.#gcInterval);
      this.#gcInterval = null;
    }
  }
}