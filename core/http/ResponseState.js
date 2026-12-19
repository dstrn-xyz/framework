/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { createStateAccessors } from '../support/StateRecord.js';

/* all response internals live in one record stored under
a module local symbol so response consumers stay acyclic, reads stay at
property load cost */
export const SYM_RESPONSE_STATE = Symbol('responseState');
export const SYM_MARK_SENT = Symbol('markSent');
export const SYM_FLUSH_PENDING = Symbol('flushPending');

const HTML_CT = 'text/html; charset=utf-8';
const CSP_LOCAL = "default-src * 'self' 'unsafe-inline' 'unsafe-eval' data: blob:; connect-src * 'self' ws: wss: ipc: http://ipc.localhost https://ipc.localhost; frame-ancestors 'none';";
const CSP_PROD = CSP_LOCAL + ' upgrade-insecure-requests;';
const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-XSS-Protection': '0',
  'Referrer-Policy': 'strict-origin-when-cross-origin'
};
export const RESPONSE_BASE_HEADERS = BASE_HEADERS;
const LOCAL_HEADERS = Object.assign({}, BASE_HEADERS, {
  'Content-Security-Policy': CSP_LOCAL
});
const PROD_HEADERS = Object.assign({}, BASE_HEADERS, {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
  'Content-Security-Policy': CSP_PROD
});
const LOCAL_HTML_HEADERS = Object.assign({}, LOCAL_HEADERS, {
  'Content-Type': HTML_CT
});
const PROD_HTML_HEADERS = Object.assign({}, PROD_HEADERS, {
  'Content-Type': HTML_CT
});
Object.freeze(BASE_HEADERS);
Object.freeze(LOCAL_HEADERS);
Object.freeze(PROD_HEADERS);
Object.freeze(LOCAL_HTML_HEADERS);
Object.freeze(PROD_HTML_HEADERS);

export function getResponseHeaderPresets(isLocal) {
  return isLocal
    ? { headers: LOCAL_HEADERS, htmlHeaders: LOCAL_HTML_HEADERS }
    : { headers: PROD_HEADERS, htmlHeaders: PROD_HTML_HEADERS };
}

function createResponseStateRecord() {
  return {
    app: undefined,
    req: undefined,
    raw: null,
    native: false,
    headers: null,
    sent: false,
    completed: false,
    inDispatch: false,
    isJson: false,
    headersDirty: false,
    pendingContentType: null,
    debugEnabled: false,
    cold: null
  };
}

const responseStateAccessors = createStateAccessors(SYM_RESPONSE_STATE, createResponseStateRecord);

export function getResponseState(res) {
  return responseStateAccessors.get(res);
}

export function ensureResponseState(res) {
  return responseStateAccessors.ensure(res);
}

export function createResponseCold() {
  return {
    errors: undefined,
    renderData: undefined,
    renderView: undefined,
    renderStack: undefined,
    renderScheduled: false,
    errorHandled: false,
    writableReady: true,
    onComplete: null,
    streaming: false,
    pendingAbortAjax: null,
    pendingRedirect: null,
    abortScheduled: false,
    redirected: false,
    handled: false,
    renderHandle: null,
    coldViewRender: false,
    syncHandlerPromise: false,
    renderDataOwned: false
  };
}

export function getResponseCold(res) {
  if (!res || typeof res !== 'object') return null;
  return res[SYM_RESPONSE_STATE]?.cold ?? null;
}

export function ensureResponseCold(res) {
  const state = ensureResponseState(res);
  if (!state) return null;
  if (!state.cold) state.cold = createResponseCold();
  return state.cold;
}

export function isResponseSent(res) {
  return Boolean(getResponseState(res)?.sent);
}

export function isResponseCompleted(res) {
  return Boolean(getResponseState(res)?.completed);
}

export function setResponseInDispatch(res, value) {
  const state = getResponseState(res);
  if (state) state.inDispatch = value;
}

export function getRawResponse(res) {
  return getResponseState(res)?.raw ?? null;
}

export function markResponseSent(res) {
  const state = getResponseState(res);
  if (!state) return;
  if (typeof res[SYM_MARK_SENT] === 'function') {
    res[SYM_MARK_SENT]();
    return;
  }
  state.sent = true;
  const cold = state.cold;
  if (cold?.onComplete) {
    const cb = cold.onComplete;
    cold.onComplete = null;
    cb();
  }
}

export function flushResponsePending(res) {
  if (!getResponseCold(res)) return undefined;
  return typeof res?.[SYM_FLUSH_PENDING] === 'function' ? res[SYM_FLUSH_PENDING]() : undefined;
}

export function hasResponsePendingAction(res) {
  const cold = getResponseCold(res);
  return Boolean(cold && (cold.abortScheduled || cold.renderScheduled || cold.pendingRedirect !== null || cold.pendingAbortAjax !== null));
}

export function isResponseEnded(res) {
  if (!res) return false;
  const state = getResponseState(res);
  if (state?.sent) return true;
  const cold = state?.cold ?? null;
  return Boolean(cold && (cold.streaming || cold.redirected || cold.handled || cold.pendingRedirect !== null || cold.pendingAbortAjax !== null || cold.abortScheduled || cold.renderScheduled));
}

export function acceptsGzipEncoding(acceptEncoding) {
  if (!acceptEncoding || typeof acceptEncoding !== 'string') return false;
  let gzipQ = null;
  let starQ = null;
  const entries = acceptEncoding.split(',');
  for (let i = 0; i < entries.length; i++) {
    const parts = entries[i].split(';');
    const token = parts[0].trim().toLowerCase();
    if (token !== 'gzip' && token !== '*') continue;
    let q = 1;
    for (let j = 1; j < parts.length; j++) {
      const param = parts[j].trim().toLowerCase();
      if (param.startsWith('q=')) {
        const parsed = parseFloat(param.slice(2));
        q = Number.isNaN(parsed) ? 0 : parsed;
      }
    }
    if (token === 'gzip') gzipQ = q;
    else starQ = q;
  }
  if (gzipQ !== null) return gzipQ > 0;
  return starQ !== null && starQ > 0;
}

export function setResponseErrorHandled(res, value) {
  const cold = ensureResponseCold(res);
  if (cold) cold.errorHandled = value;
}