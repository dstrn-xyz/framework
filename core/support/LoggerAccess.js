/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import RequestContext from '../http/RequestContext.js';
import Logger from '../diagnostics/Logger.js';
import { getActiveApp, getActiveLogger, setActiveLogger, clearActiveLogger } from './RuntimeRegistry.js';

let fallbackLogger = null;

function resetFallbackLogger() {
  if (fallbackLogger) {
    try {
      fallbackLogger.close();
    } catch { }
    clearActiveLogger(fallbackLogger);
    fallbackLogger = null;
  }
}

export function getLogger() {
  const currentApp = RequestContext.get()?.app || getActiveApp() || null;
  const appLogger = currentApp?.logger;
  if (appLogger) {
    if (fallbackLogger && fallbackLogger !== appLogger) {
      resetFallbackLogger();
    }
    return appLogger;
  }
  const activeLogger = getActiveLogger();
  if (activeLogger) return activeLogger;
  fallbackLogger ??= new Logger();
  setActiveLogger(fallbackLogger);
  return fallbackLogger;
}
