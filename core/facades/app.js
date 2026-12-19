/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import RequestContext from '../http/RequestContext.js';
import { getActiveApp } from '../support/RuntimeRegistry.js';

/**
 * get the active app instance, or one of its properties
 * @param {string} [key=null] - property to read from the app instance, whole instance when omitted
 * @returns {*} the app instance or the requested property, null when no app is active
 */
export function app(key = null) {
  const instance = RequestContext.get()?.app || getActiveApp() || null;
  if (!key) return instance;
  return instance?.[key];
}

export default app;