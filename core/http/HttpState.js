/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { createStateAccessors } from '../support/StateRecord.js';

// shared transport context symbols only. request, response, router, and
// runtime state live in their own modules. all mutable
// native context state lives in one record under SYM_CTX_STATE, installed
// lazily on first body or abort activity so plain get and head requests
// never allocate it. SYM_CTX_MARKER and SYM_CTX_MARK_ABORTED are prototype
// brand and trigger symbols, not state storage
export const SYM_CTX_MARKER = Symbol('ctxMarker');
export const SYM_CTX_MARK_ABORTED = Symbol('ctxMarkAborted');
export const SYM_CTX_STATE = Symbol('ctxState');

export function registerNativeContextProto(proto, markAbortedFn) {
  if (!proto) return;
  Object.defineProperty(proto, SYM_CTX_MARKER, { value: true });
  if (markAbortedFn) Object.defineProperty(proto, SYM_CTX_MARK_ABORTED, { value: markAbortedFn });
}

export function getCtxState(ctx) {
  if (!ctx || typeof ctx !== 'object') return null;
  return ctx[SYM_CTX_STATE] ?? null;
}

const ctxStateAccessors = createStateAccessors(SYM_CTX_STATE, () => ({
  aborted: false,
  oversize: false,
  bodyDone: false,
  chunks: null,
  stream: null,
  promise: null,
  streamHeaders: null,
  bodyPromiseDone: null
}));

export function ensureCtxState(ctx) {
  return ctxStateAccessors.ensure(ctx);
}

export function isCtxAborted(ctx) {
  return Boolean(getCtxState(ctx)?.aborted);
}

export function isCtxOversize(ctx) {
  return Boolean(getCtxState(ctx)?.oversize);
}

export function isCtxAbortedOrOversize(ctx) {
  const state = getCtxState(ctx);
  return Boolean(state && (state.aborted || state.oversize));
}

export function markCtxAborted(ctx) {
  ctx?.[SYM_CTX_MARK_ABORTED]?.(ctx);
}