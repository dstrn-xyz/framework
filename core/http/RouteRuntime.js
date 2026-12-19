/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { LocaleManager } from '../support/Locale.js';
import ShieldGuard from './ShieldGuard.js';
import BasicAuth from './BasicAuth.js';
import RequestTracker from '../diagnostics/RequestTracker.js';
import { redact } from '../support/Redact.js';
import { resolveGuardSessionKey } from '../session/AuthResolver.js';
import { getAppAuthResolver, isAppShieldEnabled } from '../support/AppState.js';
import { getRequestCold, ensureRequestCold, getRequestHeader, getRequestCookie, getRequestTransport, setRequestRouteFlags, ensureRequestBodyParsed, awaitFlash } from './RequestState.js';
import { isResponseSent, flushResponsePending, ensureResponseCold } from './ResponseState.js';

export function resolveBasicAuthMiddleware(optionsOrUser, password, realm) {
  if (typeof optionsOrUser === 'function') {
    return BasicAuth.middleware(optionsOrUser, password, realm);
  }
  if (typeof optionsOrUser === 'string') {
    return BasicAuth.middleware(optionsOrUser, password, realm);
  }
  if (typeof optionsOrUser === 'object' && optionsOrUser !== null) {
    return BasicAuth.middleware(optionsOrUser);
  }
  return BasicAuth.middleware();
}

export function normalizeMiddleware(entry) {
  if (entry === null || entry === undefined) return entry;
  if (typeof entry !== 'function' && typeof entry.middleware === 'function') {
    return entry.middleware();
  }
  return entry;
}

export function compileConstraint(rule) {
  if (rule instanceof RegExp || typeof rule === 'function') return rule;
  if (typeof rule === 'string' || typeof rule === 'number') {
    const inner = String(rule).replace(/^\^/, '').replace(/\$$/, '');
    return new RegExp(`^(?:${inner})$`);
  }
  return rule;
}

export function checkWhereConstraints(constraints, params) {
  for (const key of Object.keys(constraints)) {
    const val = params[key];
    if (val === undefined) return false;
    const rule = constraints[key];
    if (rule instanceof RegExp) {
      if (rule.global || rule.sticky) rule.lastIndex = 0;
      if (!rule.test(val)) return false;
    } else if (typeof rule === 'function') {
      if (!rule(val)) return false;
    } else if (val !== rule) {
      return false;
    }
  }
  return true;
}

export class RouteTrieNode {
  constructor() {
    this.children = new Map();
    this.routes = [];
    this.paramChild = null;
    this.wildcardChild = null;
    this.catchAlls = new Map();
  }
}

const SEG_STATIC = 3;
const SEG_PARAM = 2;
const SEG_WILDCARD = 1;
export const WILDCARD_KEY = '*';
export const WILDCARD_PARAM = '*';

function segmentSpecificity(segment) {
  if (segment === WILDCARD_KEY) return SEG_WILDCARD;
  if (segment.startsWith(':')) return SEG_PARAM;
  return SEG_STATIC;
}

export function pathSpecificity(pathStr) {
  const segments = pathStr.split('/').filter(s => s !== '');
  const scores = new Array(segments.length);
  for (let i = 0; i < segments.length; i++) {
    scores[i] = segmentSpecificity(segments[i]);
  }
  return scores;
}

export function compareSpecificity(a, b) {
  const aScores = Array.isArray(a) ? a : (a ? [a] : []);
  const bScores = Array.isArray(b) ? b : (b ? [b] : []);
  const len = Math.max(aScores.length, bScores.length);
  for (let i = 0; i < len; i++) {
    const diff = (bScores[i] || 0) - (aScores[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

// segment wise percent decoding for route matching, encoded separators stay encoded so %2F and %5C never become path separators
export function decodePathSegments(pathStr) {
  if (!pathStr || pathStr.indexOf('%') === -1) return pathStr;
  const segments = pathStr.split('/');
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment.indexOf('%') === -1) continue;
    const protectedSegment = segment.replace(/%(2f|5c)/gi, '%25$1');
    try {
      segments[i] = decodeURIComponent(protectedSegment);
    } catch {
      segments[i] = segment;
    }
  }
  return segments.join('/');
}

// percent decode one param value, keeping encoded separators encoded so a param can never smuggle a path separator or traversal step
export function decodeRouteParam(value) {
  if (value === undefined || value === null) return value;
  if (value.indexOf('%') === -1) return value;
  const protectedValue = value.replace(/%(2f|5c)/gi, '%25$1');
  try {
    return decodeURIComponent(protectedValue);
  } catch {
    return value;
  }
}



export function pathToRegex(pathStr) {
  const paramNames = [];
  let catchAllSuffix = false;
  let isDynamic = false;
  const segments = pathStr.split('/');
  const segments2 = segments.filter(s => s !== '');
  const parts = [];
  for (let i = 0; i < segments2.length; i++) {
    const segment = segments2[i];
    if (segment === WILDCARD_KEY) {
      isDynamic = true;
      if (i === segments2.length - 1) {
        catchAllSuffix = true;
        paramNames.push(WILDCARD_PARAM);
        parts.push('(?:/(.*))?');
      } else {
        parts.push('/(?:[^/]+)');
      }
    } else if (segment.startsWith(':')) {
      isDynamic = true;
      paramNames.push(segment.slice(1));
      parts.push('/([^/]+)');
    } else {
      parts.push('/' + segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    }
  }
  if (parts.length === 0) parts.push('/');
  const regexStr = parts.join('');
  const regex = new RegExp('^' + regexStr + '$');
  return { regex, paramNames, catchAllSuffix, isDynamic };
}

export function domainToRegex(domainStr) {
  if (domainStr.startsWith('[') && domainStr.endsWith(']')) {
    const escaped = domainStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp('^' + escaped + '$', 'i');
    return { regex, paramNames: [], isDynamic: false };
  }
  const paramNames = [];
  let isDynamic = false;
  const pattern = domainStr.replace(/:([a-zA-Z0-9_]+)|\{([a-zA-Z0-9_]+)\}/g, (match, p1, p2) => {
    isDynamic = true;
    const name = p1 || p2;
    paramNames.push(name);
    return '___PARAM___';
  });
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const regexStr = '^' + escaped.replace(/___PARAM___/g, '([^.:]+)') + '$';
  const regex = new RegExp(regexStr, 'i');
  return { regex, paramNames, isDynamic };
}

export function parseReqHostAndPort(req) {
  const cached = getRequestCold(req)?.parsedHostAndPort;
  if (cached !== undefined) return cached;
  const rawHost = getRequestHeader(req, 'host') || '';
  let host = '';
  let port = null;
  if (rawHost) {
    if (rawHost.startsWith('[')) {
      const closeBracket = rawHost.indexOf(']');
      if (closeBracket !== -1) {
        host = rawHost.slice(0, closeBracket + 1).toLowerCase();
        const post = rawHost.slice(closeBracket + 1);
        if (post.startsWith(':')) {
          port = parseInt(post.slice(1), 10) || null;
        }
      } else {
        host = rawHost.toLowerCase();
      }
    } else {
      const colonIdx = rawHost.indexOf(':');
      if (colonIdx !== -1) {
        host = rawHost.slice(0, colonIdx).toLowerCase();
        port = parseInt(rawHost.slice(colonIdx + 1), 10) || null;
      } else {
        host = rawHost.toLowerCase();
      }
    }
  }
  if (port === null) {
    const transport = getRequestTransport(req);
    const rawReq = transport ? (transport.req || transport) : null;
    const socket = (rawReq && rawReq.socket) ? rawReq.socket : (req.socket || null);
    if (socket && socket.localPort) {
      port = socket.localPort;
    }
  }
  const result = { host, port };
  const cold = ensureRequestCold(req);
  if (cold) cold.parsedHostAndPort = result;
  return result;
}

export function matchRouteDomainAndPort(route, host, port) {
  let domainParams = null;
  if (route.domain) {
    if (!host) return null;
    if (!route.isDynamicDomain) {
      if (host !== route.domain) return null;
    } else {
      const m = host.match(route.domainRegex);
      if (!m) return null;
      domainParams = {};
      const pNames = route.domainParamNames;
      for (let i = 0; i < pNames.length; i++) {
        domainParams[pNames[i]] = decodeRouteParam(m[i + 1]);
      }
    }
  }
  if (route.port !== null && route.port !== undefined) {
    if (port === null || Number(port) !== Number(route.port)) return null;
  }
  return domainParams || {};
}

export const SUPPORTED_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS']);
export const MUTATING_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

export const CSRF_MESSAGE = 'session expired. please refresh the page.';
export const SHIELD_BLOCKED_MESSAGE = 'request blocked by security check';

export const RUNTIME_VERSION = 6;

export function buildLogPayload(req) {
  const payload = {};
  let has = false;
  if (req.body) { payload.body = redact(req.body); has = true; }
  if (req.query) { payload.query = redact(req.query); has = true; }
  return has ? payload : null;
}

export function detectLocaleFromCookies(req) {
  return LocaleManager.detect(
    {
      'accept-language': getRequestHeader(req, 'accept-language'),
      'Accept-Language': getRequestHeader(req, 'Accept-Language')
    },
    { locale: getRequestCookie(req, 'locale') }
  );
}

export function isLocalEnv(logger) {
  return !!(logger && logger.env === 'local');
}

export function extractSessionGuardIds(sessionData, resolver) {
  const guardIds = {};
  if (!sessionData || !resolver?.guards) return guardIds;
  for (const [guardName, guard] of Object.entries(resolver.guards)) {
    const id = sessionData[guard.sessionKey];
    if (id === undefined || id === null || id === '') continue;
    guardIds[guardName] = id;
  }
  return guardIds;
}

export async function resolveSessionAuth(req, app, sessionData) {
  const reqCold = ensureRequestCold(req);
  if (!reqCold) return null;
  if (!reqCold.auth) reqCold.auth = {};
  const resolvedUsers = {};
  const resolver = app ? getAppAuthResolver(app) : null;
  if (resolver && resolver.guards) {
    const guardIds = extractSessionGuardIds(sessionData, resolver);
    for (const guardName of Object.keys(resolver.guards)) {
      const id = guardIds[guardName];
      if (id === undefined) continue;
      const user = typeof resolver.resolveUserForGuard === 'function'
        ? await resolver.resolveUserForGuard(guardName, id, req)
        : (app.resolveAuthUser ? await app.resolveAuthUser(id, req, guardName) : null);
      if (!user) continue;
      reqCold.auth[guardName] = user;
      resolvedUsers[guardName] = user;
      if (guardName === resolver.defaultGuard) req.user = user;
    }
    return resolvedUsers;
  }
  const fallbackGuard = resolver?.defaultGuard || 'web';
  const fallbackKey = typeof resolver?.getSessionKey === 'function'
    ? resolver.getSessionKey(fallbackGuard)
    : resolveGuardSessionKey(fallbackGuard, fallbackGuard, typeof resolver?.getGuard === 'function' ? resolver.getGuard(fallbackGuard) : null);
  const fallbackId = sessionData?.[fallbackKey];
  if (fallbackId !== undefined && fallbackId !== null && fallbackId !== '') {
    req.user = resolver
      ? await resolver.resolveUser(fallbackId, req)
      : (app?.resolveAuthUser ? await app.resolveAuthUser(fallbackId, req) : null);
  }
  return resolvedUsers;
}

export async function hydrateSessionProfile(req, app, profile, hasSid) {
  const needsSessionLike = !profile || profile.needsSession || profile.needsPreviousUrl || profile.needsFlash;
  if (!needsSessionLike) {
    return { shouldWritePrevious: false, previousUrl: null };
  }

  if (!hasSid || !req.session) {
    return { shouldWritePrevious: false, previousUrl: null };
  }

  const sessionData = await req.session.get();
  req.previousUrl = sessionData?._previous;

  if (!profile || profile.needsSession) {
    await resolveSessionAuth(req, app, sessionData);
  }

  if (sessionData?.locale && !getRequestCookie(req, 'locale')) {
    req.locale = sessionData.locale;
  }

  let shouldWritePrevious = false;
  let previousUrl = null;
  const isExcludedAjax = req.isAjax && !req.isSPA;
  if ((!profile || profile.needsPreviousUrl) && req.method === 'GET' && !isExcludedAjax) {
    const currentUrl = req.originalUrl || req.url;
    if (req.previousUrl !== currentUrl) {
      shouldWritePrevious = true;
      previousUrl = currentUrl;
    }
  }

  if ((!profile || profile.needsFlash) && sessionData?._flash) {
    req.flash = sessionData._flash;
    await req.session.forget('_flash');
  }

  return { shouldWritePrevious, previousUrl };
}

export function verifyCsrfOrAbort(req, res, app, urlPath) {
  let csrfVal = getRequestHeader(req, 'x-csrf-token') || req.body?._csrf || '';
  if (Array.isArray(csrfVal)) csrfVal = csrfVal[0];
  if (req.verifyCsrfToken(csrfVal)) return false;

  if (app.logger) app.logger.error(`csrf verification failed for ${urlPath}`);
  if (req.isAjax) {
    res.status(419).json({ success: false, errors: { _global: CSRF_MESSAGE } });
  } else {
    res.abort(419);
  }
  return true;
}

export async function verifyShieldOrAbort(req, res, app, urlPath, hasSid) {
  if (!app || !isAppShieldEnabled(app) || req.isNative) return false;

  const rawToken = getRequestHeader(req, 'x-shield-token') || req.body?._shield || '';
  const shieldToken = Array.isArray(rawToken) ? rawToken[0] : (typeof rawToken === 'string' ? rawToken : '');
  let result;
  if (!shieldToken) {
    result = { valid: false, score: 60, reason: 'no_token' };
  } else {
    result = ShieldGuard.verify(shieldToken, req);
  }

  if (result.valid) return false;

  if (app.logger) app.logger.warn(`[shield] blocked ${urlPath} (score: ${result.score}, reason: ${result.reason})`);

  if (req.isAjax) {
    const newChallenge = ShieldGuard.generateChallenge(req);
    res.status(403).json({
      success: false,
      errors: { _global: SHIELD_BLOCKED_MESSAGE },
      _shield: { flagged: true, score: result.score, reason: result.reason, challenge: newChallenge }
    });
  } else {
    try {
      if (hasSid && req.session) {
        await req.session.flash('_shield', { blocked: true, score: result.score, reason: result.reason, path: urlPath, at: Date.now() });
        await req.flushSession();
      }
    } catch (err) {
      if (app.logger) app.logger.debug(`shield flash write failed: ${err.message}`);
    }
    res.abort(403);
  }
  return true;
}

// shared by router error paths and compiled route handlers so a session
// flush failure during error handling is reported the same way everywhere
// and never replaces the original handler error
export function logSessionFlushFailure(flushErr, app, router) {
  try {
    const logger = app?.logger || router?.logger || null;
    if (logger && typeof logger.error === 'function') {
      logger.error(`failed to flush session during error handling: ${flushErr?.message || flushErr}`);
    }
  } catch { }
}

export function finalizeRouteLog(req, r, logger, startTime, logPayload, shouldLog) {
  if (!shouldLog) return;
  const diff = process.hrtime(startTime);
  const responseTimeMs = (diff[0] * 1e3) + (diff[1] / 1e6);

  const reqCold = getRequestCold(req);
  if (logger && logger.env !== 'testing' && (r.log || logger.env === 'local')) {
    const actualUrl = (req.originalUrl || req.url || '').split('?')[0];
    const pathLog = r.pathPattern === actualUrl ? r.pathPattern : `${r.pathPattern} (matched ${actualUrl})`;
    const reqId = reqCold?.trackingId || null;
    logger.route(req.method, pathLog, logPayload, responseTimeMs, reqId);
  }

  const dbg = reqCold?.debug;
  if (dbg) {
    dbg.routerTime = responseTimeMs;
  }
}

function afterFlash(req) {
  if (getRequestCold(req)?.sessionDirty && typeof req.flushSession === 'function') {
    const flushed = req.flushSession();
    if (flushed && typeof flushed.then === 'function') {
      return flushed.then(() => true);
    }
  }
  return true;
}

function flushFlashAndSession(req) {
  const flashPromise = getRequestCold(req)?.flashPromise;
  if (!flashPromise) {
    return afterFlash(req);
  }
  return flashPromise.then(() => afterFlash(req)).catch(() => afterFlash(req));
}

// marks a promise returned by the route handler itself, as opposed to a promise from sync finalize work like session flush or redirect flush, so the compiled route runner can tell a misclassified handler from framework finalize work
export function markSyncHandlerPromise(res) {
  const cold = ensureResponseCold(res);
  if (cold) cold.syncHandlerPromise = true;
}

export function finalizeSyncRoute(req, res) {
  if (!isResponseSent(res)) {
    const p = flushResponsePending(res);
    if (p && typeof p.then === 'function') {
      return p.then(() => flushFlashAndSession(req));
    }
  }
  return flushFlashAndSession(req);
}

export function hasRequestSid(req, cookieName) {
  if (getRequestCold(req)?.sid) return true;
  return Boolean(getRequestCookie(req, cookieName));
}

export function shouldFlushSessionSync(req) {
  return Boolean(getRequestCold(req)?.sessionDirty && typeof req.flushSession === 'function');
}

export { ensureRequestBodyParsed as ensureBodyParsed };
export { awaitFlash };
export { flushResponsePending as flushPendingResponse };
export { getRequestCold as requestCold };
export { setRequestRouteFlags as setRouteRequestFlags };
export { RequestTracker };