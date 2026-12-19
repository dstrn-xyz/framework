/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';
import Config from '../support/Config.js';
import { resolveBasePath, projectBasePath } from '../support/BasePath.js';
import { getAppKey, hashContent, signContent, readJsonManifest, writeJsonManifest } from '../support/InternalHelpers.js';
import * as routeRuntime from './RouteRuntime.js';
import MiddlewareRunner from './MiddlewareRunner.js';
import './Router.js';
import { RouteAnalyzer, SYM_GET_MODULE, SYM_UNWRAP_ENTRY, SYM_LOOKUP_CLASS_MEMBER } from './RouteAnalyzer.js';
import ViewAnalyzer from '../views/ViewAnalyzer.js';
import ViewCompiler from '../views/ViewCompiler.js';
import { setDeferredBinder } from '../support/RuntimeRegistry.js';
import { splitTopLevelParams, findTopLevelIndex } from '../support/Scanner.js';
import { getRouteViews, setRouteCompiled, getRouteProfile } from './RouterState.js';

const { MUTATING_METHODS, RUNTIME_VERSION, finalizeSyncRoute } = routeRuntime;
const AsyncFunction = Object.getPrototypeOf(async function () { }).constructor;

function flushFailureLog(errVar) {
  return `rt.logSessionFlushFailure(${errVar}, app, router);`;
}

async function readControllerSource(filePath, logger) {
  try {
    return { source: await fs.readFile(filePath, 'utf8'), error: false };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { source: '', error: false };
    if (logger) logger.warn(`[routecompiler] failed to read ${filePath}: ${err && (err.code || err.message)}`);
    return { source: '', error: true };
  }
}

async function resolveHandlerPaths(handlerChain, basePath = projectBasePath()) {
  const files = [];
  for (const entry of handlerChain) {
    if (typeof entry !== 'string' || !entry.includes('@')) continue;
    const [className] = entry.split('@');
    const classPath = className.replace(/\./g, path.sep);
    const middlewareBase = path.join(basePath, 'middlewares', classPath);
    const controllerBase = path.join(basePath, 'controllers', classPath);
    const candidates = [
      `${middlewareBase}.js`,
      `${controllerBase}.js`,
      `${middlewareBase}.ts`,
      `${controllerBase}.ts`,
      `${middlewareBase}.mjs`,
      `${controllerBase}.mjs`,
    ];
    for (const candidate of candidates) {
      try {
        await fs.access(candidate);
        files.push(candidate);
        break;
      } catch { }
    }
  }
  return files;
}

export function routeKey(route) {
  if (!route.domain && (route.port === null || route.port === undefined)) {
    return `${route.method}:${route.pathPattern}`;
  }
  const dom = route.domain || '';
  const port = route.port !== null && route.port !== undefined ? route.port : '';
  return `${route.method}:${dom}:${port}:${route.pathPattern}`;
}

function emitSessionBlock(profile) {
  if (!profile.needsSession && !profile.needsPreviousUrl && !profile.needsFlash) return '';

  const profileArg = JSON.stringify({
    needsSession: profile.needsSession,
    needsPreviousUrl: profile.needsPreviousUrl,
    needsFlash: profile.needsFlash,
  });

  return `if (__hasSid) { __prev = await rt.hydrateSessionProfile(req, app, ${profileArg}, __hasSid); }`;
}

function emitBodyBlock(route, profile) {
  if (!MUTATING_METHODS.has(route.method)) return '';
  // mutating compiled routes always parse the body, matching the interpreted path which parses before csrf and shield checks
  // a handler that expected the raw stream on a mutating method was already broken on the interpreted path
  return 'await rt.ensureBodyParsed(req);';
}

function emitLocaleBlock(profile) {
  if (!profile.needsLocale) return '';
  return 'if (!req.locale) { req.locale = rt.detectLocaleFromCookies(req); }';
}

function emitCsrfBlock(profile) {
  if (!profile.hasCsrf) return '';
  return 'if (rt.verifyCsrfOrAbort(req, res, app, __urlPath)) return true;';
}

function emitShieldBlock(profile) {
  if (!profile.hasShield) return '';
  return 'if (await rt.verifyShieldOrAbort(req, res, app, __urlPath, __hasSid)) return true;';
}

function emitUrlPathSetup(profile, isMutating) {
  const needsSessionCheck = profile.needsSession || profile.needsPreviousUrl || profile.needsFlash || (isMutating && profile.hasShield);
  const lines = ['const __urlPath = req.path;'];
  if (needsSessionCheck) {
    lines.push(
      'const __cookieName = (app && app.sessionCookieName) || "sid";',
      'const __hasSid = rt.hasRequestSid(req, __cookieName);',
      'let __prev = { shouldWritePrevious: false, previousUrl: null };'
    );
  } else {
    lines.push('const __hasSid = false;', 'let __prev = null;');
  }
  return lines.join('\n');
}

function trackInitBlock(route) {
  return route.track ? `rt.RequestTracker.init(req, ${JSON.stringify({ track: route.track })}, app);` : '';
}

// compiled routes emit session and locale work only when the analyzer profile says the handler needs it
// body parsing is emitted for every mutating method so a missed profile need cannot skip work the dynamic path would have done
function buildHandlerBody(route, profile) {
  const isMutating = MUTATING_METHODS.has(route.method);
  const needsSession = profile.needsSession || profile.needsPreviousUrl || profile.needsFlash;
  const shouldLog = !!route.log;
  const handlers = Array.isArray(route.handler) ? route.handler : [route.handler];
  const singleFn = handlers.length === 1 && typeof handlers[0] === 'function' ? handlers[0] : null;
  const useFastPath = singleFn !== null && MiddlewareRunner.hasPositionalPrefix(singleFn);

  const blocks = [
    trackInitBlock(route),
    emitUrlPathSetup(profile, isMutating),
    `req.routeName = ${route.name ? JSON.stringify(route.name) : 'null'};`,
    `rt.setRouteRequestFlags(req, ${route.csrf !== false}, ${Boolean(route.log)});`,
    emitSessionBlock(profile),
    emitLocaleBlock(profile),
    emitBodyBlock(route, profile),
    isMutating ? emitCsrfBlock(profile) : '',
    isMutating ? emitShieldBlock(profile) : '',
    'try {',
    useFastPath
      ? '  await stack[0](req, res);'
      : '  await MiddlewareRunner.run(stack, req, res, router);',
    '} catch (__err) {',
    `  try { if (typeof req.flushSession === "function") await req.flushSession(); } catch (__flushErr) { ${flushFailureLog('__flushErr')} }`,
    '  throw __err;',
    '}',
    'const __p = rt.flushPendingResponse(res); if (__p && typeof __p.then === "function") await __p;',
    'const __rc = rt.requestCold(req);',
    'await rt.awaitFlash(req);',
    needsSession ? 'if (__prev && __prev.shouldWritePrevious) { const __st = res.statusCode; if (__st >= 200 && __st < 300 && res.isHtml) { await req.session.set("_previous", __prev.previousUrl); } }' : '',
    'if (__rc?.sessionDirty && typeof req.flushSession === "function") await req.flushSession();',
    'return true;',
  ];

  const body = blocks.filter(Boolean).join('\n');
  if (shouldLog) {
    const routeMeta = JSON.stringify({ method: route.method, pathPattern: route.pathPattern, log: true });
    return [
      'const __startTime = process.hrtime();',
      'const __logPayload = rt.buildLogPayload(req);',
      'try {',
      body,
      '} finally {',
      `  rt.finalizeRouteLog(req, ${routeMeta}, (app && app.logger) || (router && router.logger) || null, __startTime, __logPayload, true);`,
      '}',
    ].join('\n');
  }

  return body;
}

function paramsArePositionalPrefix(paramsStr) {
  if (!paramsStr || !paramsStr.trim()) return true;
  const names = [];
  for (const slot of splitTopLevelParams(paramsStr)) {
    const trimmed = slot.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^[A-Za-z_$][\w$]*/);
    if (!match) return false;
    names.push(match[0]);
  }
  return MiddlewareRunner.hasPositionalPrefixNames(names);
}

function countParamsBeforeDefault(paramsStr) {
  if (!paramsStr || !paramsStr.trim()) return 0;
  let count = 0;
  for (const slot of splitTopLevelParams(paramsStr)) {
    if (!slot) continue;
    if (slot.startsWith('...') || findTopLevelIndex(slot, '=') !== -1) return count;
    count++;
  }
  return count;
}

function isSyncBody(route, profile) {
  if (route.log) return false;
  if (MUTATING_METHODS.has(route.method)) return false;
  if (profile.readError) return false;
  if (profile.needsSession || profile.needsPreviousUrl || profile.needsFlash) return false;
  if (profile.needsLocale) return false;
  if (profile.hasCsrf || profile.hasShield) return false;
  if (profile.isHandlerAsync) return false;
  const handlers = Array.isArray(route.handler) ? route.handler : [route.handler];
  if (handlers.length === 0) return false;
  if (handlers.length === 1) {
    const fn = handlers[0];
    if (typeof fn === 'function') return MiddlewareRunner.hasPositionalPrefix(fn);
    return typeof fn === 'string';
  }
  for (let i = 0; i < handlers.length; i++) {
    const h = handlers[i];
    if (typeof h !== 'function' && typeof h !== 'string') return false;
    if (typeof h === 'function' && (h.constructor?.name === 'AsyncFunction' || h.constructor?.name === 'AsyncGeneratorFunction')) {
      return false;
    }
  }
  return true;
}

function routeHasStringHandler(handler) {
  return Array.isArray(handler)
    ? handler.some(h => typeof h === 'string')
    : typeof handler === 'string';
}

function buildSyncHandlerBody(route) {
  const isChain = Array.isArray(route.handler) && route.handler.length > 1;
  const dispatch = isChain
    ? '  __ret = runSync(handler, req, res, router);'
    : '  __ret = handler(req, res);';
  const warnMsg = JSON.stringify(
    `[routecompiler] sync route ${route.method} ${route.pathPattern} returned a promise, mark it async or set .profile({ isHandlerAsync: true })`
  );
  const blocks = [
    trackInitBlock(route),
    route.name ? `req.routeName = ${JSON.stringify(route.name)};` : 'req.routeName = null;',
    `rt.setRouteRequestFlags(req, ${route.csrf !== false}, ${Boolean(route.log)});`,
    'let __ret;',
    'try {',
    dispatch,
    '} catch (__err) {',
    '  if (rt.shouldFlushSessionSync(req)) {',
    `    try { const __f = req.flushSession(); if (__f && typeof __f.then === "function") return __f.catch((__flushErr) => { ${flushFailureLog('__flushErr')} }).then(() => { throw __err; }); } catch (__flushErr) { ${flushFailureLog('__flushErr')} }`,
    '  }',
    '  throw __err;',
    '}',
    'if (__ret && typeof __ret.then === "function") {',
    '  rt.markSyncHandlerPromise(res);',
    '  const __logger = (app && app.logger) || (router && router.logger) || null;',
    '  if (__logger && typeof __logger.warn === "function") {',
    `    __logger.warn(${warnMsg});`,
    '  }',
    '  return __ret.then(() => finalize(req, res)).catch(async (__err) => {',
    '    if (rt.shouldFlushSessionSync(req)) {',
    `      try { await req.flushSession(); } catch (__flushErr) { ${flushFailureLog('__flushErr')} }`,
    '    }',
    '    throw __err;',
    '  });',
    '}',
    'const __rc = rt.requestCold(req);',
    'if (res.writableEnded && !__rc?.flashPromise && !__rc?.sessionDirty) return true;',
    'return finalize(req, res);',
  ];

  return blocks.filter(Boolean).join('\n');
}

function buildHandlerSignature(key, body, isSync) {
  return `route:${RUNTIME_VERSION}:${key}:${isSync ? 1 : 0}:${body}`;
}

export default class RouteCompiler {
  #basePath;
  #dcPath;
  #rcPath;
  #viewsPath;
  #viewCompiler;
  #routeAnalyzer;
  #localViewAnalyzer;

  static routeKey(route) {
    return routeKey(route);
  }

  constructor(options = {}) {
    this.#basePath = resolveBasePath([options.basePath, Config.get('app.basePath')], null);
    this.#dcPath = options.dcPath || null;
    this.#rcPath = options.rcPath || null;
    this.#viewsPath = options.viewsPath || null;
    this.appKey = options.appKey || getAppKey();
    this.logger = options.logger || { warn: () => { }, error: () => { }, info: () => { }, debug: () => { } };
    this.viewAnalyzer = options.viewAnalyzer || null;
    this.routeAnalyzer = options.routeAnalyzer || null;
    this.#viewCompiler = options.viewCompiler || null;
    this.#routeAnalyzer = null;
    this.#localViewAnalyzer = null;
  }

  get basePath() {
    return resolveBasePath([this.#basePath, Config.get('app.basePath')]);
  }

  set basePath(val) {
    this.#basePath = val;
  }

  get dcPath() {
    return this.#dcPath || path.join(this.basePath, 'storage', 'framework', 'views');
  }

  set dcPath(val) {
    this.#dcPath = val;
  }

  get rcPath() {
    return this.#rcPath || path.join(this.basePath, 'storage', 'framework', 'routes');
  }

  set rcPath(val) {
    this.#rcPath = val;
  }

  get viewsPath() {
    return this.#viewsPath || path.join(this.basePath, 'views');
  }

  set viewsPath(val) {
    this.#viewsPath = val;
  }

  #getViewCompiler() {
    if (!this.#viewCompiler) {
      this.#viewCompiler = new ViewCompiler(this.viewsPath, {
        outputDir: this.dcPath,
        logger: this.logger,
        env: 'production',
        viewAnalyzer: this.#getViewAnalyzer()
      });
    }
    return this.#viewCompiler;
  }

  #getViewAnalyzer() {
    if (this.viewAnalyzer) return this.viewAnalyzer;
    if (!this.#localViewAnalyzer) {
      this.#localViewAnalyzer = new ViewAnalyzer({
        dcPath: this.dcPath,
        viewsPath: this.viewsPath,
        logger: this.logger
      });
    }
    return this.#localViewAnalyzer;
  }

  async #analyzeRoute(route, viewNames = []) {
    const handlerChain = Array.isArray(route.handler) ? route.handler : [route.handler];
    const handlerPaths = await resolveHandlerPaths(handlerChain, this.basePath);
    const handlerReads = await Promise.all(handlerPaths.map(p => readControllerSource(p, this.logger)));
    const handlerReadError = handlerReads.some(r => r.error);

    const isMutating = MUTATING_METHODS.has(route.method);
    const analyzer = this.#routeAnalyzer || this.routeAnalyzer || new RouteAnalyzer(this.basePath);
    const handlerState = analyzer.analyzeHandlerFunctions(handlerChain, handlerPaths, viewNames, isMutating);

    const viewAnalyzer = this.#getViewAnalyzer();
    const viewCompiler = this.#getViewCompiler();
    const viewResults = await Promise.all(
      handlerState.viewNames.map(name => viewAnalyzer.getViewProfile(name, viewCompiler, { strictIncludes: false }))
    );

    let viewReadError = false;
    let viewIsAsync = false;
    let viewNeedsLocale = false;
    let viewNeedsSession = false;
    let viewNeedsPreviousUrl = false;
    let viewNeedsFlash = false;

    for (let i = 0; i < viewResults.length; i++) {
      const res = viewResults[i];
      if (res.readError) viewReadError = true;
      const p = res.profile;
      if (!p) continue;
      if (p.isAsync) viewIsAsync = true;
      if (p.needsLocale) viewNeedsLocale = true;
      if (p.needsSession) viewNeedsSession = true;
      if (p.needsPreviousUrl) viewNeedsPreviousUrl = true;
      if (p.needsFlash) viewNeedsFlash = true;
    }

    const readError = handlerReadError || viewReadError || handlerState.hasDynamicRender;
    const needsFlash = handlerState.needsFlash || viewNeedsFlash;
    const needsSession = handlerState.needsSession || needsFlash || viewNeedsSession || handlerState.hasDynamicRender || viewReadError;
    const needsPreviousUrl = needsSession || handlerState.needsPreviousUrl || viewNeedsPreviousUrl;
    const needsLocale = handlerState.needsLocale || viewNeedsLocale || handlerState.hasDynamicRender || viewReadError;

    return {
      needsSession,
      needsPreviousUrl,
      needsFlash,
      needsBody: handlerState.needsBody,
      needsLocale,
      isHandlerAsync: handlerState.isHandlerAsync || viewIsAsync,
      readError,
      hasCsrf: route.csrf !== false && isMutating,
      hasShield: route.shield !== false && isMutating,
    };
  }

  async #resolveSyncHandler(route, runner = MiddlewareRunner) {
    const handlers = Array.isArray(route.handler) ? route.handler : [route.handler];
    if (handlers.length === 0) return null;

    if (handlers.length === 1) {
      const fn = handlers[0];
      if (typeof fn === 'function') {
        return MiddlewareRunner.hasPositionalPrefix(fn) ? fn : null;
      }
      if (typeof fn !== 'string' || !runner || typeof runner.resolveHandler !== 'function') {
        return null;
      }
      try {
        const resolved = await runner.resolveHandler(fn, {
          env: 'production',
          app: { basePath: this.basePath }
        });
        if (typeof resolved !== 'function' || !MiddlewareRunner.hasPositionalPrefix(resolved)) return null;
        if (resolved.constructor?.name === 'AsyncFunction' || resolved.constructor?.name === 'AsyncGeneratorFunction') {
          return null;
        }
        return resolved;
      } catch {
        return null;
      }
    }

    const resolvedStack = [];
    for (let i = 0; i < handlers.length; i++) {
      const fn = handlers[i];
      if (typeof fn === 'function') {
        if (fn.constructor?.name === 'AsyncFunction' || fn.constructor?.name === 'AsyncGeneratorFunction') {
          return null;
        }
        resolvedStack.push(fn);
      } else if (typeof fn === 'string') {
        if (!runner || typeof runner.resolveHandler !== 'function') return null;
        try {
          const resolved = await runner.resolveHandler(fn, {
            env: 'production',
            app: { basePath: this.basePath }
          });
          if (typeof resolved !== 'function' || resolved.constructor?.name === 'AsyncFunction' || resolved.constructor?.name === 'AsyncGeneratorFunction') {
            return null;
          }
          resolvedStack.push(resolved);
        } catch {
          return null;
        }
      } else {
        return null;
      }
    }
    return resolvedStack;
  }

  async #isStaticStringSyncEligible(route) {
    const handlers = Array.isArray(route.handler) ? route.handler : [route.handler];
    for (let i = 0; i < handlers.length; i++) {
      const fn = handlers[i];
      if (typeof fn === 'function') {
        if (fn.constructor?.name === 'AsyncFunction' || fn.constructor?.name === 'AsyncGeneratorFunction') return false;
        continue;
      }
      if (typeof fn !== 'string' || !fn.includes('@')) return false;
      const [className, methodName] = fn.split('@');
      if (!className || !methodName) return false;
      const paths = await resolveHandlerPaths([fn], this.basePath);
      if (paths.length === 0) return false;
      const analyzer = this.#routeAnalyzer || this.routeAnalyzer || new RouteAnalyzer(this.basePath);
      const isAnalyzer = analyzer instanceof RouteAnalyzer;
      const mod = isAnalyzer ? analyzer[SYM_GET_MODULE](paths[0]) : null;
      if (!mod) return false;
      const rawDef = mod.exports.get('default');
      const unwrappedDef = rawDef && isAnalyzer ? analyzer[SYM_UNWRAP_ENTRY](mod, rawDef) : null;
      const owner = (unwrappedDef?.entry?.kind === 'class' || unwrappedDef?.entry?.kind === 'object')
        ? { module: unwrappedDef.module, entry: unwrappedDef.entry, name: className }
        : null;
      if (!owner) return false;
      const lookup = isAnalyzer ? analyzer[SYM_LOOKUP_CLASS_MEMBER](owner, methodName, 'method', false) : null;
      if (lookup.status !== 'found') return false;
      const unwrapped = analyzer[SYM_UNWRAP_ENTRY](lookup.ownerClass.module, lookup.target);
      if (!unwrapped?.entry || unwrapped.entry.kind !== 'callable') return false;
      if (unwrapped.entry.isAsync) return false;
      // handlers declaring a third parameter are excluded from the sync path because the sync wrapper only ever passes req and res
      if (handlers.length === 1 && countParamsBeforeDefault(unwrapped.entry.paramsStr) >= 3) return false;
      if (handlers.length === 1 && !paramsArePositionalPrefix(unwrapped.entry.paramsStr)) return false;
    }
    return true;
  }

  async #compileRoute(route, existingManifest, MiddlewareRunner, options = {}, deferred = null) {
    const key = routeKey(route);
    const views = getRouteViews(route) || [];
    const analyzed = await this.#analyzeRoute(route, views);
    const profileOverride = getRouteProfile(route);
    const profile = profileOverride
      ? { ...analyzed, ...profileOverride }
      : analyzed;

    const hasStringHandler = routeHasStringHandler(route.handler);
    let useSync = isSyncBody(route, profile);
    let syncHandler = null;
    let deferStringSync = false;

    if (useSync) {
      if (options.deferSyncBind && hasStringHandler) {
        const eligible = await this.#isStaticStringSyncEligible(route);
        if (eligible) {
          deferStringSync = true;
        } else {
          useSync = false;
        }
      } else {
        syncHandler = await this.#resolveSyncHandler(route, MiddlewareRunner);
        if (!syncHandler) useSync = false;
      }
    }

    const handlerBody = useSync ? buildSyncHandlerBody(route) : buildHandlerBody(route, profile);
    const signature = signContent(buildHandlerSignature(key, handlerBody, useSync), this.appKey);
    const buildFn = async (body) => {
      if (deferStringSync) {
        if (deferred) {
          deferred.set(key, { key, route, body, fallbackProfile: profile });
        }
        // the placeholder claims the route as handled so dispatch never falls through to dynamic routing while the real sync handler is still being bound
        const placeholder = async () => true;
        return placeholder;
      }
      if (deferred) deferred.delete(key);
      return useSync
        ? this.#buildSyncFunction(body, route, syncHandler)
        : this.#buildFunction(body, MiddlewareRunner, route);
    };

    // the manifest signature is an app key hmac of the handler body
    // cache load recomputes that hmac over the cached body and a mismatch is a miss that rebuilds, so a tampered cache file cannot compile without the app key
    if (existingManifest[key] === signature) {
      const cached = await this.#loadFromCache(key, signature);
      const cachedFn = cached ? await buildFn(cached.body) : null;
      if (cachedFn) return { key, signature, fn: cachedFn };
    }

    const fn = await buildFn(handlerBody);
    if (fn) await this.#saveToCache(key, handlerBody, signature, useSync);
    return { key, signature, fn };
  }

  #attachDeferredBinder(compiled, deferred, MiddlewareRunner) {
    if (!deferred || deferred.size === 0) return;
    setDeferredBinder(compiled, async () => {
      const bound = new Map();
      for (const item of deferred.values()) {
        const syncHandler = await this.#resolveSyncHandler(item.route, MiddlewareRunner);
        let fn;
        if (syncHandler) {
          fn = this.#buildSyncFunction(item.body, item.route, syncHandler);
        } else {
          const views = getRouteViews(item.route) || [];
          const profile = item.fallbackProfile || await this.#analyzeRoute(item.route, views);
          fn = await this.#buildFunction(buildHandlerBody(item.route, profile), MiddlewareRunner, item.route);
        }
        if (fn) {
          setRouteCompiled(item.route, fn);
          compiled.set(item.key, fn);
          bound.set(item.key, fn);
        }
      }
      return bound;
    });
  }

  async compile(routes, options = {}) {
    if (!existsSync(this.rcPath)) {
      await fs.mkdir(this.rcPath, { recursive: true });
    }

    const MiddlewareRunner = (await import('./MiddlewareRunner.js')).default;
    const manifestPath = path.join(this.rcPath, 'manifest.json');
    const existingManifest = await readJsonManifest(manifestPath);

    const manifest = {};
    const compiled = new Map();
    const deferred = options.deferSyncBind ? new Map() : null;

    this.#routeAnalyzer = this.routeAnalyzer || new RouteAnalyzer(this.basePath);
    try {
      for (const route of routes) {
        const { key, signature, fn } = await this.#compileRoute(route, existingManifest, MiddlewareRunner, options, deferred);
        manifest[key] = signature;
        if (fn) compiled.set(key, fn);
      }
    } finally {
      this.#routeAnalyzer = null;
    }

    if (deferred) this.#attachDeferredBinder(compiled, deferred, MiddlewareRunner);
    await writeJsonManifest(manifestPath, manifest);
    return compiled;
  }

  async loadCached(routes, options = {}) {
    const compiled = new Map();
    const manifest = await readJsonManifest(path.join(this.rcPath, 'manifest.json'));
    if (Object.keys(manifest).length === 0) return compiled;

    const MiddlewareRunner = (await import('./MiddlewareRunner.js')).default;
    const deferred = options.deferSyncBind ? new Map() : null;

    for (const route of routes) {
      const key = routeKey(route);
      const expectedSig = manifest[key];
      if (!expectedSig) continue;

      const cached = await this.#loadFromCache(key, expectedSig);
      if (!cached) continue;

      let fn = null;
      const hasStringHandler = routeHasStringHandler(route.handler);
      if (cached.isSync) {
        if (options.deferSyncBind && hasStringHandler) {
          deferred.set(key, { key, route, body: cached.body, fallbackProfile: null });
          fn = async () => true;
        } else {
          const syncHandler = await this.#resolveSyncHandler(route, MiddlewareRunner);
          if (syncHandler) {
            fn = this.#buildSyncFunction(cached.body, route, syncHandler);
          }
        }
      } else {
        if (deferred) deferred.delete(key);
        fn = await this.#buildFunction(cached.body, MiddlewareRunner, route);
      }
      if (fn) compiled.set(key, fn);
    }

    if (deferred) this.#attachDeferredBinder(compiled, deferred, MiddlewareRunner);
    return compiled;
  }

  async #buildFunction(handlerBody, MiddlewareRunner, route) {
    try {
      const stack = Array.isArray(route.handler) ? route.handler : [route.handler];
      const fn = new AsyncFunction(
        'MiddlewareRunner', 'rt', 'stack',
        `return async function compiledRoute(req, res, app, router) {\n${handlerBody}\n};`
      );
      return await fn(MiddlewareRunner, routeRuntime, stack);
    } catch (err) {
      this.logger.error(`[routecompiler] failed to build function for ${route.method} ${route.pathPattern}: ${err.message}`);
      return null;
    }
  }

  #buildSyncFunction(handlerBody, route, syncHandler = null) {
    try {
      const handler = syncHandler || (Array.isArray(route.handler) ? (route.handler.length === 1 ? route.handler[0] : route.handler) : route.handler);
      if (typeof handler !== 'function' && !Array.isArray(handler)) return null;
      const fn = new Function(
        'handler',
        'finalize',
        'runSync',
        'rt',
        `return function compiledRoute(req, res, app, router) {\n${handlerBody}\n};`
      );
      const compiled = fn(
        handler,
        finalizeSyncRoute,
        MiddlewareRunner.runSync,
        routeRuntime
      );
      compiled.isAsync = false;
      return compiled;
    } catch (err) {
      this.logger.error(`[routecompiler] failed to build sync function for ${route.method} ${route.pathPattern}: ${err.message}`);
      return null;
    }
  }

  #cacheFileName(key) {
    const hash = hashContent(key).slice(0, 12);
    const sanitized = key.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 80);
    return `${sanitized}_${hash}.rc`;
  }

  async #saveToCache(key, body, signature, isSync) {
    const file = path.join(this.rcPath, this.#cacheFileName(key));
    const payload = JSON.stringify({ signature, body, isSync: !!isSync });
    await fs.writeFile(file, payload, 'utf8');
  }

  async #loadFromCache(key, expectedSig) {
    try {
      const file = path.join(this.rcPath, this.#cacheFileName(key));
      const raw = await fs.readFile(file, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed.signature !== expectedSig) return null;
      if (typeof parsed.body !== 'string') return null;
      if (signContent(buildHandlerSignature(key, parsed.body, parsed.isSync === true), this.appKey) !== expectedSig) return null;
      return { body: parsed.body, isSync: parsed.isSync === true };
    } catch {
      return null;
    }
  }
}