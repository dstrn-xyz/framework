/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import RequestContext from '../http/RequestContext.js';

export const Session = {
  /**
   * get a value from the current request session
   * @param {string} key - session key
   * @param {*} [fallback] - returned when the key is absent
   * @returns {*} the stored value, fallback, or undefined outside a request
   */
  get: (key, fallback) => RequestContext.get()?.session?.get(key, fallback),
  /**
   * store a value in the current request session
   * @param {string} key - session key
   * @param {*} value - value to store
   * @param {number|null} [ttl=null] - optional time to live in milliseconds
   */
  set: (key, value, ttl = null) => RequestContext.get()?.session?.set(key, value, ttl),
  /**
   * store a value in the current request session
   * @param {string} key - session key
   * @param {*} value - value to store
   * @param {number|null} [ttl=null] - optional time to live in milliseconds
   */
  put: (key, value, ttl = null) => RequestContext.get()?.session?.set(key, value, ttl),
  /**
   * remove a value from the current request session
   * @param {string} key - session key
   */
  forget: (key) => RequestContext.get()?.session?.forget(key),
  /**
   * store a value in the current request session for one subsequent request
   * @param {string} key - session key
   * @param {*} value - value to store
   */
  flash: (key, value) => RequestContext.get()?.session?.flash(key, value),
  /**
   * store a value in the current request session, kept across the session lifetime
   * @param {string} key - session key
   * @param {*} value - value to store
   */
  permanent: (key, value) => RequestContext.get()?.session?.permanent(key, value),
  /**
   * get every value in the current request session
   * @returns {object|undefined} all session data, undefined outside a request
   */
  all: () => RequestContext.get()?.session?.all(),
  /**
   * check whether the current request session holds a key
   * @param {string} key - session key
   * @returns {boolean|undefined} true when the key exists, undefined outside a request
   */
  has: (key) => RequestContext.get()?.session?.has(key),
  /**
   * remove every value from the current request session
   */
  flush: () => RequestContext.get()?.session?.flush(),
  /**
   * get the current session id, or set a new one
   * @param {string} [newId] - id to assign when provided
   * @returns {string|null} the session id, null outside a request
   */
  id: (newId) => RequestContext.get()?.session?.id(newId) || null,
  /**
   * regenerate the current session id
   * @param {boolean} [preserveData=true] - keep session data across regeneration
   * @returns {*} result of the underlying session regenerate call
   */
  regenerate: (preserveData = true) => RequestContext.get()?.session?.regenerate(preserveData)
};

export default Session;