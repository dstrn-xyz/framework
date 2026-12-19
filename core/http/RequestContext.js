/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { AsyncLocalStorage } from 'async_hooks';

const storage = new AsyncLocalStorage();

/* used by sync request handlers (those that complete before any await)
 *
 * async run() is 35x slower than a plain function
 * this bypass is safe because the sync handler returns before any other event loop turn
 * can run
 * no other request can clobber _currentSyncReq concurrently
 */
let _currentSyncReq = null;

export default class RequestContext {
  /**
   * run a callback with the given request stored in async local storage
   * @param {import('./Request.js').default} req
   * @param {Function} callback
   * @returns {*} return value of callback
   */
  static run(req, callback) {
    return storage.run(req, callback);
  }

  /**
   * run a sync callback with the request stored in a hot module level slot,
   * avoiding AsyncLocalStorage.run overhead
   *
   * only safe to use when the callback will not await or otherwise yield back
   * to the event loop before completing
   * @param {import('./Request.js').default} req
   * @param {Function} fn
   * @param {*} [a]
   * @param {*} [b]
   * @param {*} [c]
   * @param {*} [d]
   * @returns {*} return value of callback
   */
  static runSync(req, fn, a, b, c, d) {
    const prev = _currentSyncReq;
    _currentSyncReq = req;
    try {
      return a !== undefined ? fn(a, b, c, d) : fn();
    } finally {
      _currentSyncReq = prev;
    }
  }

  /**
   * get the current request from async local storage
   * @returns {import('./Request.js').default|undefined}
   */
  static get() {
    if (_currentSyncReq !== null && _currentSyncReq !== undefined) {
      return _currentSyncReq;
    }
    return storage.getStore();
  }
}