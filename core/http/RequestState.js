/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import { isRetainedUploadedFile } from '../support/RuntimeState.js';
import { createStateAccessors } from '../support/StateRecord.js';

/* all response internals live in one record stored under
a module local symbol so response consumers stay acyclic, reads stay at
property load cost */
export const SYM_REQUEST_STATE = Symbol('requestState');

export const MAX_COOKIE_KEY_LENGTH = 256;
const MAX_COOKIE_VALUE_LENGTH = 16384;

export function createRequestCold() {
  return {
    sessionData: undefined,
    sessionLoadPromise: null,
    sessionDirty: false,
    pendingTtl: null,
    sid: null,
    shieldSid: null,
    auth: null,
    trackingId: null,
    trackingStartTime: null,
    trackingStartEpoch: null,
    trackingQueries: null,
    trackingJobs: null,
    trackingError: null,
    trackingCompleted: false,
    trackingErrorCompleted: false,
    flashPromise: null,
    debug: null,
    dbQueryCache: null,
    queryBatcher: null,
    sessionHelper: null,
    isNative: undefined,
    isAjax: undefined,
    page: undefined,
    parseBodyPromise: undefined,
    parsedHostAndPort: undefined,
    staticFile: undefined,
    csrfSecret: undefined,
    cookies: undefined,
    query: undefined
  };
}

function createRequestStateRecord() {
  return {
    app: null,
    res: undefined,
    transport: null,
    native: false,
    headers: null,
    ip: null,
    csrf: true,
    log: false,
    cold: null
  };
}

const requestStateAccessors = createStateAccessors(SYM_REQUEST_STATE, createRequestStateRecord);

export function getRequestState(req) {
  return requestStateAccessors.get(req);
}

export function ensureRequestState(req) {
  return requestStateAccessors.ensure(req);
}

export function getRequestCold(req) {
  if (!req || typeof req !== 'object') return null;
  return req[SYM_REQUEST_STATE]?.cold ?? null;
}

export function ensureRequestCold(req) {
  const state = ensureRequestState(req);
  if (!state) return null;
  if (!state.cold) state.cold = createRequestCold();
  return state.cold;
}

const resolvedPromise = Promise.resolve();

export function ensureRequestBodyParsed(req) {
  return req && typeof req.ensureBodyParsed === 'function' ? req.ensureBodyParsed() : resolvedPromise;
}

export async function awaitFlash(req) {
  const flashPromise = getRequestCold(req)?.flashPromise;
  if (!flashPromise) return;
  try { await flashPromise; } catch { }
}

export function isRequestRouteLog(req) {
  return Boolean(getRequestState(req)?.log);
}

export function getRequestTransport(req) {
  return getRequestState(req)?.transport ?? null;
}

export function isRequestNative(req) {
  return Boolean(getRequestState(req)?.native);
}

export function isRequestCsrfEnabled(req) {
  const state = getRequestState(req);
  return state ? state.csrf : true;
}

export function setRequestHeaders(req, headers) {
  const state = ensureRequestState(req);
  if (state) state.headers = headers;
}

export function setRequestIp(req, ip) {
  const state = ensureRequestState(req);
  if (state) state.ip = ip;
}

export function setRequestRouteFlags(req, csrf, log) {
  const state = ensureRequestState(req);
  if (!state) return;
  state.csrf = csrf;
  state.log = log;
}

export function setRequestCookies(req, cookies) {
  const cold = ensureRequestCold(req);
  if (cold) cold.cookies = cookies;
}

export function setRequestQuery(req, query) {
  const cold = ensureRequestCold(req);
  if (cold) cold.query = query;
}

export function initRequestJobContext(req, trackingId, routeLog) {
  if (!req || typeof req !== 'object') return;
  req.isJob = true;
  req.requestId = trackingId;
  const state = ensureRequestState(req);
  if (!state) return;
  state.log = Boolean(routeLog);
  ensureRequestCold(req).trackingId = trackingId;
}

export function cloneRequestCold(srcReq, targetReq) {
  const src = getRequestState(srcReq);
  const target = ensureRequestState(targetReq);
  if (!src || !target) return;
  target.transport = src.transport;
  target.native = src.native;
  target.headers = src.headers;
  target.ip = src.ip;
  target.csrf = src.csrf;
  target.log = src.log;
  if (!src.cold) return;
  const srcParsePromise = src.cold.parseBodyPromise;
  target.cold = {
    ...src.cold,
    sessionData: undefined,
    sessionHelper: null,
    sessionLoadPromise: null,
    dbQueryCache: null,
    queryBatcher: null,
    parseBodyPromise: undefined,
    auth: src.cold.auth ? { ...src.cold.auth } : null,
    trackingQueries: src.cold.trackingQueries ? [...src.cold.trackingQueries] : null,
    trackingJobs: src.cold.trackingJobs ? [...src.cold.trackingJobs] : null
  };
  if (srcParsePromise) {
    const copyParsedBody = () => {
      targetReq.body = srcReq.body;
      targetReq.files = srcReq.files;
    };
    if (srcReq.body !== undefined) {
      copyParsedBody();
      target.cold.parseBodyPromise = resolvedPromise;
    } else {
      target.cold.parseBodyPromise = srcParsePromise.then(copyParsedBody, (err) => {
        copyParsedBody();
        throw err;
      });
      target.cold.parseBodyPromise.catch(() => { });
    }
  }
}

export function decodeCookieValue(val) {
  if (val.length > MAX_COOKIE_VALUE_LENGTH) return undefined;
  let clean = val.trim();
  if (clean.length >= 2 && clean.startsWith('"') && clean.endsWith('"')) {
    clean = clean.slice(1, -1);
  }
  try {
    return decodeURIComponent(clean);
  } catch {
    return clean;
  }
}

export function getRequestHeader(req, name) {
  const state = getRequestState(req);
  if (!state) return undefined;
  if (state.headers) {
    return state.headers[name];
  }
  const transport = state.transport;
  if (state.native && transport) {
    if (transport.headers) {
      return transport.headers[name];
    }
    const nativeReq = transport.nativeReq;
    if (nativeReq && typeof nativeReq.getHeader === 'function') {
      try {
        return nativeReq.getHeader(name);
      } catch { }
    }
  }
  const rawReq = transport ? (transport.req || transport) : null;
  if (rawReq && rawReq.headers) {
    return rawReq.headers[name];
  }
  return undefined;
}

export function getRequestCookie(req, name, rawCookieHeader = undefined) {
  const cold = getRequestCold(req);
  if (cold?.cookies !== undefined) {
    return cold.cookies[name];
  }
  const cookieHeader = rawCookieHeader !== undefined ? rawCookieHeader : getRequestHeader(req, 'cookie');
  if (!cookieHeader) return undefined;
  const target = name + '=';
  let idx = cookieHeader.indexOf(target);
  while (idx !== -1) {
    let valid = false;
    if (idx === 0) {
      valid = true;
    } else {
      let p = idx - 1;
      while (p >= 0 && (cookieHeader.charCodeAt(p) === 32 || cookieHeader.charCodeAt(p) === 9)) {
        p--;
      }
      if (p >= 0 && cookieHeader.charCodeAt(p) === 59) {
        valid = true;
      }
    }

    if (valid) {
      const valStart = idx + target.length;
      let valEnd = cookieHeader.indexOf(';', valStart);
      if (valEnd === -1) valEnd = cookieHeader.length;
      const raw = cookieHeader.slice(valStart, valEnd);
      return decodeCookieValue(raw);
    }
    idx = cookieHeader.indexOf(target, idx + 1);
  }
  return undefined;
}

const tempFileQueue = [];
let tempFileFlushScheduled = false;

async function flushTempFileQueue() {
  tempFileFlushScheduled = false;
  while (tempFileQueue.length > 0) {
    const filePath = tempFileQueue.shift();
    try {
      await fs.promises.rm(filePath, { force: true });
    } catch { }
  }
}

export function cleanupRequestTempFiles(req) {
  if (!req || !req.files) return;
  for (const key of Object.keys(req.files)) {
    const fieldFiles = req.files[key];
    const list = Array.isArray(fieldFiles) ? fieldFiles : [fieldFiles];
    for (const file of list) {
      if (file && typeof file.path === 'string' && !isRetainedUploadedFile(file)) {
        tempFileQueue.push(file.path);
      }
    }
  }
  req.files = undefined;
  if (tempFileQueue.length > 0 && !tempFileFlushScheduled) {
    tempFileFlushScheduled = true;
    setImmediate(flushTempFileQueue);
  }
}