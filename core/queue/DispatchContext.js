/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import RequestContext from '../http/RequestContext.js';
import { getRequestCold, isRequestRouteLog } from '../http/RequestState.js';


/**
 * merge job dispatch options with the active request tracking context
 * @param {object} [options={}] - dispatch options
 * @param {object|null} [req=RequestContext.get()] - active request
 * @returns {{ options: object, trackingId: string|null, req: object|null }}
 */
export function resolveJobDispatchOptions(options = {}, req = RequestContext.get()) {
  const cold = req ? getRequestCold(req) : null;
  const trackingId = options?.trackingId || options?.requestId || cold?.trackingId || null;
  const routeLog = req ? isRequestRouteLog(req) : false;
  const hasExplicitLog = options?.log !== undefined;
  const log = hasExplicitLog ? Boolean(options.log) : routeLog;
  const needsRetry = options?.retry !== undefined && options?.tries === undefined;
  const needsTracking = Boolean(trackingId) && options?.trackingId !== trackingId;
  const needsLog = (hasExplicitLog || routeLog) && options?.log !== log;

  let merged = options;
  if (needsRetry || needsTracking || needsLog) {
    merged = options && typeof options === 'object' ? Object.assign({}, options) : {};
    if (needsRetry) merged.tries = options.retry;
    if (trackingId) merged.trackingId = trackingId;
    if (hasExplicitLog || routeLog) merged.log = log;
  }
  return { options: merged, trackingId, req };
}
