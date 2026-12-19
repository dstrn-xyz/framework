/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Config from '../support/Config.js';
import { safeCompare } from '../support/Hash.js';

export default class BasicAuth {
  /**
   * @param {object|string|Function} [optionsOrUser]
   * @param {string} [password]
   * @param {string} [realm]
   */
  constructor(optionsOrUser = {}, password = null, realm = 'Restricted') {
    this.validator = null;
    this.username = null;
    this.password = null;
    this.realm = 'Restricted';

    if (typeof optionsOrUser === 'function') {
      this.validator = optionsOrUser;
      if (typeof password === 'string') this.realm = password;
      if (typeof realm === 'string' && realm !== 'Restricted') this.realm = realm;
    } else if (typeof optionsOrUser === 'string' || typeof optionsOrUser === 'number') {
      this.username = BasicAuth.#normalizeCredential(optionsOrUser);
      this.password = password !== null && password !== undefined ? BasicAuth.#normalizeCredential(password) : null;
      if (typeof realm === 'string') this.realm = realm;
    } else if (typeof optionsOrUser === 'object' && optionsOrUser !== null) {
      if (typeof optionsOrUser.validator === 'function') {
        this.validator = optionsOrUser.validator;
      }
      const rawUser = optionsOrUser.username ?? optionsOrUser.user ?? null;
      this.username = rawUser !== null && rawUser !== undefined ? BasicAuth.#normalizeCredential(rawUser) : null;
      this.password = optionsOrUser.password !== undefined ? BasicAuth.#normalizeCredential(optionsOrUser.password) : (optionsOrUser.pass !== undefined ? BasicAuth.#normalizeCredential(optionsOrUser.pass) : null);
      if (optionsOrUser.realm) this.realm = optionsOrUser.realm;
    }
  }

  static #normalizeCredential(value) {
    if (value === null || value === undefined) return null;
    const str = String(value);
    return str === '' ? null : str;
  }

  #getCredentials() {
    const instanceUser = BasicAuth.#normalizeCredential(this.username);
    const instancePassword = BasicAuth.#normalizeCredential(this.password);
    if (instanceUser !== null && instancePassword !== null) {
      return { username: instanceUser, password: instancePassword, realm: this.realm };
    }
    const configBasic = Config.get('auth.basic') || {};
    const rawConfigUser = configBasic.username ?? configBasic.user ?? null;
    const configUser = rawConfigUser !== null && rawConfigUser !== undefined ? BasicAuth.#normalizeCredential(rawConfigUser) : null;
    const username = instanceUser ?? configUser;
    const configPassword = configBasic.password !== undefined ? BasicAuth.#normalizeCredential(configBasic.password) : (configBasic.pass !== undefined ? BasicAuth.#normalizeCredential(configBasic.pass) : null);
    const password = instancePassword !== null ? instancePassword : configPassword;
    const realm = this.realm !== 'Restricted' ? this.realm : (configBasic.realm || 'Restricted');
    return { username, password, realm };
  }

  /**
   * return middleware function (req, res, next)
   * @returns {Function}
   */
  middleware() {
    return async (req, res, next) => {
      const authHeader = typeof req.header === 'function' ? req.header('authorization') : (req.headers?.authorization || req.headers?.Authorization);
      if (typeof authHeader !== 'string' || authHeader.slice(0, 6).toLowerCase() !== 'basic ') {
        return this.#unauthorized(req, res);
      }

      const encoded = authHeader.slice(6).trim();
      let decoded;
      try {
        decoded = Buffer.from(encoded, 'base64').toString('utf8');
      } catch {
        return this.#unauthorized(req, res);
      }

      const colonIndex = decoded.indexOf(':');
      if (colonIndex === -1) {
        return this.#unauthorized(req, res);
      }

      const user = decoded.slice(0, colonIndex);
      const pass = decoded.slice(colonIndex + 1);

      if (this.validator) {
        try {
          const isValid = await this.validator(user, pass, req);
          if (!isValid) {
            return this.#unauthorized(req, res);
          }
        } catch {
          return this.#unauthorized(req, res);
        }
      } else {
        const creds = this.#getCredentials();
        if (!creds.username || !creds.password) {
          return this.#unauthorized(req, res, creds.realm);
        }
        const userMatches = safeCompare(user, creds.username);
        const passMatches = safeCompare(pass, creds.password);
        if (!userMatches || !passMatches) {
          return this.#unauthorized(req, res, creds.realm);
        }
      }

      if (typeof next === 'function') return next();
    };
  }

  #unauthorized(req, res, realmOverride = null) {
    const configRealm = Config.get('auth.basic')?.realm;
    const rawRealm = realmOverride || (this.realm !== 'Restricted' ? this.realm : (configRealm || 'Restricted'));
    const realm = String(rawRealm).replace(/[\r\n]/g, '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    res.status(401);
    res.set('WWW-Authenticate', `Basic realm="${realm}", charset="UTF-8"`);
    if (req.headers?.accept && req.headers.accept.includes('application/json')) {
      return res.json({ error: 'Unauthorized' });
    }
    return res.send('Unauthorized');
  }

  /**
   * create a basic auth middleware instance
   * @param {object|string|Function} [optionsOrUser]
   * @param {string} [password]
   * @param {string} [realm]
   * @returns {Function} middleware
   */
  static middleware(optionsOrUser, password, realm) {
    const instance = new BasicAuth(optionsOrUser, password, realm);
    return instance.middleware();
  }
}