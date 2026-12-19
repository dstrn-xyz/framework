/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import RequestContext from '../http/RequestContext.js';
import RequestTracker from '../diagnostics/RequestTracker.js';
import { ensureRequestCold } from '../http/RequestState.js';

// explicit frozen whitelist instead of the proxy factory so only tracker methods are exposed and capture keeps its custom flow
export const Tracker = Object.freeze({
  /**
   * register a diagnostic sink on the request tracker
   * @param {*} args - sink registration arguments forwarded to the request tracker
   */
  sink: (...args) => RequestTracker.sink(...args),
  /**
   * get a registered diagnostic sink
   * @param {*} args - sink lookup arguments forwarded to the request tracker
   * @returns {*} the registered sink
   */
  getSink: (...args) => RequestTracker.getSink(...args),
  /**
   * remove a registered diagnostic sink
   * @param {*} args - sink removal arguments forwarded to the request tracker
   */
  removeSink: (...args) => RequestTracker.removeSink(...args),
  /**
   * remove every registered diagnostic sink
   */
  clearSinks: () => RequestTracker.clearSinks(),
  /**
   * check whether any diagnostic sink is registered
   * @param {object} [targetApp=null] - app to scope the check to, all apps when omitted
   * @returns {boolean} true when at least one sink is registered
   */
  hasSinks: (targetApp = null) => RequestTracker.hasSinks(targetApp),
  /**
   * export a captured diagnostic snapshot through the registered sinks
   * @param {object} snapshot - snapshot to export
   */
  export: (snapshot) => RequestTracker.export(snapshot),
  /**
   * flush pending diagnostic snapshots, waiting up to a timeout
   * @param {number} [timeout] - milliseconds to wait at most
   * @returns {Promise<*>} resolves when the flush finishes or times out
   */
  drain: (timeout) => RequestTracker.drain(timeout),
  /**
   * capture and export a diagnostic snapshot for the current request
   * @param {object|number} [errOrStatus=null] - error to capture, or an http status code
   * @param {number} [maybeStatus=null] - http status code when the first argument is an error
   * @returns {object|null} the captured snapshot, null outside a request or when nothing was captured
   */
  capture: (errOrStatus = null, maybeStatus = null) => {
    const targetReq = RequestContext.get();
    if (!targetReq) return null;
    const tracker = RequestTracker.getActive(targetReq.app);
    const snapshot = tracker.capture(errOrStatus, maybeStatus);
    if (!snapshot) return null;
    tracker.export(snapshot);
    const reqCold = ensureRequestCold(targetReq);
    if (reqCold) {
      reqCold.trackingCompleted = true;
      const isErr = Boolean(snapshot.error) || (snapshot.statusCode >= 400);
      if (isErr) {
        reqCold.trackingErrorCompleted = true;
      }
    }
    return snapshot;
  }
});

export default Tracker;