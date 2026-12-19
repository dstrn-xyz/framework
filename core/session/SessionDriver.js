/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

export default class SessionDriver {
  /**
   * retrieve session data by id
   * @param {string} sessionId - the session identifier
   * @returns {Promise<object|null>} the parsed session data or null if invalid/expired
   */
  async find(sessionId) { throw new Error('find() not implemented'); }

  /**
   * store or update session data
   * @param {string} sessionId - the session identifier
   * @param {object} data - the data payload to store
   * @param {number} expiresAt - the expiration timestamp in milliseconds
   * @param {boolean} [explicit=false] - whether write was triggered explicitly
   * @returns {Promise<boolean|string>} true on success, or an encrypted string in stealth mode
   */
  async save(sessionId, data, expiresAt, explicit = false) { throw new Error('save() not implemented'); }

  /**
   * destroy a session by id
   * @param {string} sessionId - the session identifier
   * @returns {Promise<boolean>} true on success
   */
  async destroy(sessionId) { throw new Error('destroy() not implemented'); }

  /**
   * perform garbage collection on expired sessions
   * @returns {Promise<void>}
   */
  async gc() { }
}