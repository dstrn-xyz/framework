/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { createStateAccessors } from './StateRecord.js';

/* app state lives in one record installed on the app instance under this
symbol by the App constructor. the stored object is the App owned state
object. no registry lookup: reads are one symbol load */
const SYM_APP_STATE = Symbol('appState');

const appStateAccessors = createStateAccessors(SYM_APP_STATE);

export function registerAppState(app, state) {
  return appStateAccessors.register(app, state);
}

export function getAppState(app) {
  return appStateAccessors.get(app);
}

export function isAppClosed(app) {
  return getAppState(app)?.closed ?? true;
}

export function isAppDebugEnabled(app) {
  return Boolean(getAppState(app)?.debugEnabled);
}

export function isAppShieldEnabled(app) {
  return Boolean(getAppState(app)?.shieldEnabled);
}

export function isAppBooted(app) {
  return Boolean(getAppState(app)?.booted);
}

export function isAppTrackingEnabled(app) {
  return Boolean(getAppState(app)?.trackingEnabled);
}

export function getAppTrackingMode(app) {
  return getAppState(app)?.trackingMode ?? 'off';
}

export function getAppStaticAssets(app) {
  return getAppState(app)?.staticAssets ?? null;
}

export function getAppAuthResolver(app) {
  return getAppState(app)?.authResolver ?? null;
}

export function getAppPipeline(app) {
  return getAppState(app)?.pipeline ?? null;
}

export function getAppBaseHeaders(app) {
  return getAppState(app)?.baseHeaders ?? null;
}

export function getAppBaseHtmlHeaders(app) {
  return getAppState(app)?.baseHtmlHeaders ?? null;
}

export function ensureAppRoutesLoaded(app) {
  const state = getAppState(app);
  if (!state || state.routesLoaded) return Promise.resolve();
  return state.ensureRoutesLoaded();
}

export function ensureAppSchedulerLoaded(app) {
  const state = getAppState(app);
  return state?.ensureSchedulerLoaded ? state.ensureSchedulerLoaded() : Promise.resolve();
}

export function setAppDb(app, value) {
  return updateAppState(app, { db: value });
}

export function updateAppState(app, patch) {
  if (!app || typeof app !== 'object' || !patch) return false;
  const state = getAppState(app);
  if (!state) return false;
  Object.assign(state, patch);
  return true;
}