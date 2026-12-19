/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { createStateAccessors, installState, hasOwnState } from './StateRecord.js';

export const SYM_SOCKET_STATE = Symbol('socketState');
export const SYM_TRANSPORT_STATE = Symbol('transportState');
export const SYM_DEBUG_META = Symbol('debugMeta');
export const SYM_RETAINED_FILE = Symbol('retainedFile');

const debugMetaAccessors = createStateAccessors(SYM_DEBUG_META, () => ({ n1Map: null, skipLoggerPush: false }));
const socketStateAccessors = createStateAccessors(SYM_SOCKET_STATE, () => ({
  req: null,
  liveSubs: null,
  msgQueue: null,
  identityPromise: null,
  sessionId: null,
  sessionPlainId: null,
  guardIds: null,
  userId: undefined
}));
const transportStateAccessors = createStateAccessors(SYM_TRANSPORT_STATE, () => ({
  app: null,
  nativeModule: null,
  nativeApp: null,
  nativeToken: null,
  tlsOptions: null,
  redirectServer: null,
  redirectToken: null,
  redirectApp: null
}));

export function createDebugState(overrides = {}) {
  return {
    startTime: process.hrtime.bigint(),
    startMem: process.memoryUsage().heapUsed,
    queries: [],
    logs: [],
    viewData: null,
    ...overrides
  };
}

export function getDebugMeta(debugObj) {
  if (!debugObj || typeof debugObj !== 'object') return null;
  return debugMetaAccessors.ensure(debugObj);
}

export function getSocketState(ws) {
  if (!ws || typeof ws !== 'object') return null;
  return socketStateAccessors.ensure(ws);
}

export function getTransportState(transport) {
  if (!transport || typeof transport !== 'object') return null;
  return transportStateAccessors.ensure(transport);
}

export function retainUploadedFile(file) {
  if (file && typeof file === 'object' && !hasOwnState(file, SYM_RETAINED_FILE)) {
    installState(file, SYM_RETAINED_FILE, { retained: true });
  }
}

export function isRetainedUploadedFile(file) {
  return Boolean(file && typeof file === 'object' && hasOwnState(file, SYM_RETAINED_FILE));
}

export function assignRequestData(req, data) {
  if (!req || !data || typeof data !== 'object') return;
  const keys = Object.keys(data);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    req[key] = data[key];
  }
}

export function applyRequestContextData(req, res, data) {
  if (!data || typeof data !== 'object') return;
  assignRequestData(req, data);
  res?.withData?.(data);
}