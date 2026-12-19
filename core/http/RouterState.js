/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { createStateAccessors } from '../support/StateRecord.js';

export const SYM_ROUTER_STATE = Symbol('routerState');

/* route compiler outputs live in one non enumerable symbol record per route
so dispatch reads stay at property load cost */
export const SYM_ROUTE_STATE = Symbol('routeState');

const routeStateAccessors = createStateAccessors(SYM_ROUTE_STATE, () => ({ compiled: null, views: null, profile: null }));

function routeState(route, create = false) {
  if (!route || typeof route !== 'object') return null;
  return create ? routeStateAccessors.ensure(route) : routeStateAccessors.get(route);
}

export function getRouteCompiled(route) {
  return routeState(route)?.compiled ?? null;
}

export function setRouteCompiled(route, fn) {
  const state = routeState(route, true);
  if (state) state.compiled = fn;
}

export function getRouteViews(route) {
  return routeState(route)?.views ?? null;
}

export function setRouteViews(route, views) {
  const state = routeState(route, true);
  if (state) state.views = views;
}

export function getRouteProfile(route) {
  return routeState(route)?.profile ?? null;
}

export function setRouteProfile(route, profile) {
  const state = routeState(route, true);
  if (state) state.profile = profile;
}

const routerStateAccessors = createStateAccessors(SYM_ROUTER_STATE);

export function registerRouterState(router, state) {
  return routerStateAccessors.register(router, state);
}

export function getRouterState(router) {
  return routerStateAccessors.get(router);
}

export function getRouterRoutes(router) {
  return getRouterState(router)?.routes ?? [];
}

export function getRouterNamedRoutes(router) {
  return getRouterState(router)?.namedRoutes ?? null;
}

export function setRouterFallbackRouter(router, value) {
  const state = getRouterState(router);
  if (state) state.fallbackRouter = value;
}
