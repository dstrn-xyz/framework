/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 */

import { createStateAccessors } from '../support/StateRecord.js';

export const SYM_SOCKET_ROUTER_STATE = Symbol('socketRouterState');

const socketRouterStateAccessors = createStateAccessors(SYM_SOCKET_ROUTER_STATE);

export function registerSocketRouterState(router, state) {
  return socketRouterStateAccessors.register(router, state);
}

export function getSocketRouterState(router) {
  return socketRouterStateAccessors.get(router);
}
