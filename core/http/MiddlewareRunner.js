/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import fs from 'fs/promises';
import { pathToFileURL } from 'url';
import CacheBuster, { statCache } from '../views/CacheBuster.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import Config from '../support/Config.js';
import { resolveBasePath } from '../support/BasePath.js';
import LruMap from '../support/LruMap.js';
import Response from './Response.js';
import { applyRequestContextData } from '../support/RuntimeState.js';
import { isResponseEnded } from './ResponseState.js';

/** executes middleware chains and routes, resolving class string references to live instances */
export default class MiddlewareRunner {
  static #HANDLER_CACHE_MAX_SIZE = 500;
  static #FILE_CACHE_MAX = 100;
  static #handlerCache = new LruMap(MiddlewareRunner.#HANDLER_CACHE_MAX_SIZE);
  static #localHandlerCache = new LruMap(MiddlewareRunner.#HANDLER_CACHE_MAX_SIZE);
  static #fileCache = new LruMap(MiddlewareRunner.#FILE_CACHE_MAX);

  static #getCachedHandler(fn, router) {
    // handler bindings skip the cache in local so edits apply without a restart, other envs cache per handler with eviction
    if (!router || router.env === 'local') return null;
    return MiddlewareRunner.#handlerCache.get(fn) || null;
  }

  static #setHandlerCacheEntry(cache, fn, bound) {
    cache.set(fn, bound);
  }

  static #setStatCacheEntry(file, entry) {
    statCache.delete(file);
    statCache.set(file, entry);
  }

  static async #statMtimeCached(file) {
    const now = Date.now();
    const cached = statCache.get(file);
    if (cached && now - cached.ts < 250) {
      MiddlewareRunner.#setStatCacheEntry(file, cached);
      return cached.mtime;
    }
    try {
      const mtime = (await fs.stat(file)).mtimeMs;
      MiddlewareRunner.#setStatCacheEntry(file, { mtime, ts: now });
      return mtime;
    } catch (e) {
      statCache.delete(file);
      return null;
    }
  }

  static #isThenable(v) {
    return v instanceof Promise || (v != null && typeof v.then === 'function');
  }

  static #isEnded(res) {
    if (!res || typeof res !== 'object') return false;
    if (!(res instanceof Response)) {
      return Boolean(res.writableEnded || res.headersSent || res.aborted);
    }
    if (isResponseEnded(res)) return true;
    const sc = res.statusCode;
    // a redirect counts as ended here so later handlers never run after one was issued in the sync path
    if (sc && sc >= 300 && sc < 400) {
      const headers = res.headers;
      if (headers?.['Location'] || headers?.['location'] || (typeof res.getHeader === 'function' && res.getHeader('Location'))) {
        return true;
      }
    }
    return false;
  }

  static #createNext(req, res, onNext) {
    const applyData = (data) => applyRequestContextData(req, res, data);
    const next = (extraData) => {
      if (extraData instanceof Error) throw extraData;
      if (onNext) onNext();
      applyData(extraData);
      return {
        with: (data) => {
          applyData(data);
          return true;
        }
      };
    };
    next.with = (data) => {
      if (onNext) onNext();
      applyData(data);
      return true;
    };
    return next;
  }

  static #injectionPlans = new WeakMap();

  static #splitTopLevel(text) {
    const parts = [];
    let depth = 0;
    let quote = null;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quote) {
        if (ch === '\\') i++;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '/' && text[i + 1] === '*') {
        const end = text.indexOf('*/', i + 2);
        if (end === -1) break;
        i = end + 1;
        continue;
      }
      if (ch === '/' && text[i + 1] === '/') {
        const end = text.indexOf('\n', i + 2);
        if (end === -1) break;
        i = end - 1;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') depth--;
      else if (ch === ',' && depth === 0) {
        parts.push(text.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(text.slice(start));
    return parts;
  }

  static #extractParamText(src) {
    const single = src.trim().match(/^(?:async\s+)?([A-Za-z_$][\w$]*)\s*=>/);
    if (single) return single[1];
    const open = src.indexOf('(');
    if (open === -1) return null;
    let depth = 0;
    let quote = null;
    for (let i = open; i < src.length; i++) {
      const ch = src[i];
      if (quote) {
        if (ch === '\\') i++;
        else if (ch === quote) quote = null;
        continue;
      }
      if (ch === '/' && src[i + 1] === '*') {
        const end = src.indexOf('*/', i + 2);
        if (end === -1) break;
        i = end + 1;
        continue;
      }
      if (ch === '/' && src[i + 1] === '/') {
        const end = src.indexOf('\n', i + 2);
        if (end === -1) break;
        i = end - 1;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if (ch === ')' || ch === ']' || ch === '}') {
        depth--;
        if (depth === 0) return src.slice(open + 1, i);
      }
    }
    return null;
  }

  static #parseParamNames(fn) {
    let src;
    try { src = fn.toString(); } catch { return null; }
    if (typeof src !== 'string' || src.includes('[native code]')) return null;
    const text = MiddlewareRunner.#extractParamText(src);
    if (text === null) return null;
    if (!text.trim()) return [];
    const names = [];
    for (const part of MiddlewareRunner.#splitTopLevel(text)) {
      const trimmed = part.trim().replace(/^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*(?:\n|$))+/g, '');
      if (!trimmed) continue;
      const match = trimmed.match(/^[A-Za-z_$][\w$]*/);
      if (!match) return null;
      const name = match[0];
      const rest = trimmed.slice(name.length).trimStart();
      if (rest !== '' && !rest.startsWith('=') && !rest.startsWith('/')) return null;
      const normalized = name === 'request' ? 'req' : name === 'response' ? 'res' : name;
      if (normalized !== 'req' && normalized !== 'res' && normalized !== 'next') return null;
      names.push(normalized);
    }
    return names;
  }

  static #PLAN_REQ = Object.freeze(['req']);
  static #PLAN_REQ_NEXT = Object.freeze(['req', 'next']);
  static #PLAN_REQ_RES = Object.freeze(['req', 'res']);
  static #PLAN_REQ_RES_NEXT = Object.freeze(['req', 'res', 'next']);

  static #buildInjectionPlan(fn) {
    const names = MiddlewareRunner.#parseParamNames(fn);
    if (names && names.length > 0) {
      if (names.length === 1 && names[0] === 'req') return MiddlewareRunner.#PLAN_REQ;
      if (names.length === 2 && names[0] === 'req' && names[1] === 'next') return MiddlewareRunner.#PLAN_REQ_NEXT;
      if (names.length === 2 && names[0] === 'req' && names[1] === 'res') return MiddlewareRunner.#PLAN_REQ_RES;
      if (names.length === 3 && names[0] === 'req' && names[1] === 'res' && names[2] === 'next') return MiddlewareRunner.#PLAN_REQ_RES_NEXT;
      return names;
    }
    const arity = typeof fn === 'function' ? fn.length : 0;
    if (arity === 1) return MiddlewareRunner.#PLAN_REQ;
    if (arity === 2) return MiddlewareRunner.#PLAN_REQ_NEXT;
    return MiddlewareRunner.#PLAN_REQ_RES_NEXT;
  }

  static #getInjectionPlan(fn) {
    let plan = MiddlewareRunner.#injectionPlans.get(fn);
    if (!plan) {
      plan = MiddlewareRunner.#buildInjectionPlan(fn);
      if ((typeof fn === 'function' || (fn && typeof fn === 'object'))) {
        MiddlewareRunner.#injectionPlans.set(fn, plan);
      }
    }
    return plan;
  }

  static #invokeHandler(fn, req, res, next) {
    const plan = MiddlewareRunner.#getInjectionPlan(fn);
    if (plan === MiddlewareRunner.#PLAN_REQ_RES_NEXT) return fn(req, res, next);
    if (plan === MiddlewareRunner.#PLAN_REQ) return fn(req);
    if (plan === MiddlewareRunner.#PLAN_REQ_NEXT) return fn(req, next);
    if (plan === MiddlewareRunner.#PLAN_REQ_RES) return fn(req, res);
    const values = { req, res, next };
    return fn(...plan.map((name) => values[name]));
  }

  static invokeHandler(fn, req, res, next) {
    return MiddlewareRunner.#invokeHandler(fn, req, res, next);
  }

  static hasPositionalPrefixNames(names) {
    if (!Array.isArray(names) || names.length > 2) return false;
    return names.every((name, i) => {
      const normalized = name === 'request' ? 'req' : name === 'response' ? 'res' : name;
      return normalized === (i === 0 ? 'req' : 'res');
    });
  }

  static hasPositionalPrefix(fn) {
    if (typeof fn !== 'function' || fn.length >= 3) return false;
    const names = MiddlewareRunner.#parseParamNames(fn);
    if (names) return MiddlewareRunner.hasPositionalPrefixNames(names);
    let sourceUnavailable = false;
    try { sourceUnavailable = fn.toString().includes('[native code]'); } catch { }
    if ((fn.name && fn.name.startsWith('bound ')) || sourceUnavailable) {
      // bound handlers lose their source text so the cached injection plan stands in for the declared names
      const plan = MiddlewareRunner.#injectionPlans.get(fn);
      if (plan) {
        if (fn.length === 0) return true;
        if (plan[0] !== 'req') return false;
        return plan.length === 1 || plan[1] === 'res';
      }
      return true;
    }
    return fn.length <= 2;
  }

  static invalidateCaches() {
    MiddlewareRunner.#fileCache.clear();
    MiddlewareRunner.#handlerCache.clear();
    MiddlewareRunner.#localHandlerCache.clear();
  }

  /**
   * resolve a string reference ("UserController@login") or raw middleware function into a bound callable
   * @param {string|Function} fn - reference or function
   * @param {Router} router - the router instance
   * @returns {Promise<Function>} callable handler
   */
  static async resolveHandler(fn, router) {
    if (typeof fn === 'string' && fn.includes('@')) {
      const [className, methodName] = fn.split('@');

      if (router.env !== 'local') {
        const cached = MiddlewareRunner.#handlerCache.get(fn);
        if (cached) return cached;
      }

      const basePath = resolveBasePath([router?.app?.basePath, Config.get('app.basePath')]);
      const classPath = className.replace(/\./g, path.sep);
      const middlewareBase = path.join(basePath, 'middlewares', classPath);
      const controllerBase = path.join(basePath, 'controllers', classPath);
      const paths = [
        `${middlewareBase}.js`,
        `${controllerBase}.js`,
        `${middlewareBase}.ts`,
        `${controllerBase}.ts`,
        `${middlewareBase}.mjs`,
        `${controllerBase}.mjs`
      ];

      const cachedFile = MiddlewareRunner.#fileCache.get(className);

      let file = cachedFile?.path || null;
      let mtime = 0;
      if (file) {
        if (router.env === 'local') {
          mtime = await MiddlewareRunner.#statMtimeCached(file);
          if (mtime === null) {
            MiddlewareRunner.#fileCache.delete(className);
            MiddlewareRunner.#localHandlerCache.delete(fn);
            file = null;
          } else if (mtime === cachedFile.mtime) {
            const boundLocal = MiddlewareRunner.#localHandlerCache.get(fn);
            if (boundLocal) return boundLocal;
          }
        } else {
          mtime = cachedFile.mtime;
        }
      }

      if (!file) {
        for (const p of paths) {
          try {
            const stat = await fs.stat(p);
            file = p;
            mtime = stat.mtimeMs;
            break;
          } catch (e) { }
        }
        if (!file) {
          throw new DiagnosticError(
            `class "${className}" not found`,
            {
              for: 'fn',
              received: className,
              expected: 'a default exported class in /middlewares or /controllers',
              tip: `looked in:\n${paths.map(p => `  - ${p}`).join('\n')}`
            }
          );
        }
      }

      const isLocal = router.env === 'local';
      let mod;
      if (isLocal) {
        mod = await CacheBuster.importWithMtimes(file, { projectRoot: basePath });
      } else {
        mod = await import(pathToFileURL(file).href);
      }

      MiddlewareRunner.#fileCache.set(className, { path: file, mtime });

      const ClassRef = mod.default || mod;
      const instance = new ClassRef();

      if (typeof instance[methodName] !== 'function') {
        const methodList = Object.getOwnPropertyNames(Object.getPrototypeOf(instance))
          .filter(n => typeof instance[n] === 'function' && n !== 'constructor');
        throw new DiagnosticError(
          `method "${methodName}" not found on class "${className}"`,
          {
            for: 'fn',
            received: methodName,
            expected: methodList.length ? `one of: ${methodList.join(', ')}` : '(class has no methods)',
            tip: `check spelling of "${methodName}" or export it from ${file}`
          }
        );
      }

      const plan = MiddlewareRunner.#buildInjectionPlan(instance[methodName]);
      const bound = instance[methodName].bind(instance);
      MiddlewareRunner.#injectionPlans.set(bound, plan);
      Object.defineProperty(bound, 'name', { value: `${className}.${methodName}` });

      if (!isLocal) {
        MiddlewareRunner.#setHandlerCacheEntry(MiddlewareRunner.#handlerCache, fn, bound);
      } else {
        MiddlewareRunner.#setHandlerCacheEntry(MiddlewareRunner.#localHandlerCache, fn, bound);
      }

      return bound;
    }

    if (typeof fn === 'object' && fn !== null && typeof fn.middleware === 'function') {
      const resolved = await fn.middleware();
      if (typeof resolved === 'function') {
        MiddlewareRunner.#getInjectionPlan(resolved);
        return resolved;
      }
      fn = resolved;
    }

    if (typeof fn !== 'function') {
      throw new DiagnosticError(
        `invalid route handler or middleware: expected function or "Class@method" string, received ${typeof fn}`,
        {
          for: 'middleware',
          received: typeof fn === 'object' ? (fn?.constructor?.name || 'object') : String(fn),
          expected: 'a middleware function (req, res, next) or "Class@method" string',
          tip: 'pass a "ClassName@method" string, a middleware function, or a RateLimiter instance'
        }
      );
    }

    MiddlewareRunner.#getInjectionPlan(fn);
    return fn;
  }

  // next is a flag, not a continuation: the runner loop proceeds only after the current handler returns,
  // so code placed after a next() call runs before downstream handlers, never after them.
  // handlers receive req, res and next by declared parameter name in any subset or order, parsed once and cached with the handler
  // when names cannot be parsed the runner falls back to arity position, two params get (req, next) and three or more get (req, res, next). next(error) throws the error in both runners.

  /**
   * execute an array of sync middleware/handlers in sequence
   * @param {Array|Function|string} stack - handler stack
   * @param {Request} req - request
   * @param {Response} res - response
   * @param {Router} router - router instance
   * @returns {boolean} true if execution finishes normally
   */
  static runSync(stack, req, res, router = null) {
    const handlers = Array.isArray(stack) ? stack : [stack];
    const len = handlers.length;
    let i = 0;
    let nextCalled = false;
    const next = (extraData) => {
      nextCalled = true;
      if (extraData instanceof Error) throw extraData;
      applyRequestContextData(req, res, extraData);
      return next;
    };
    next.with = next;

    while (i < len) {
      const fn = handlers[i];
      nextCalled = false;
      const isLast = i === len - 1;
      const ret = MiddlewareRunner.#invokeHandler(fn, req, res, next);

      if (MiddlewareRunner.#isEnded(res) || (typeof ret === 'object' && ret !== null && (ret === res || ret.constructor?.name === 'Response'))) {
        return true;
      }
      // a sync classified handler that secretly returns a promise degrades the remainder of the chain to the async runner instead of breaking it
      if (MiddlewareRunner.#isThenable(ret)) {
        return ret.then(() => {
          if (MiddlewareRunner.#isEnded(res)) return true;
          return MiddlewareRunner.#runChain(handlers, i + 1, req, res, router);
        });
      }
      if (!nextCalled && !isLast) {
        const name = fn?.name || 'anonymous';
        throw new DiagnosticError(
          `next() was not called by middleware "${name}"`,
          {
            for: 'middleware',
            received: name,
            expected: 'a function that calls next()'
          }
        );
      }
      i++;
    }
    return true;
  }

  /**
   * execute an array of middleware/handlers in sequence
   * @param {Array|Function|string} stack - handler stack
   * @param {Request} req - request
   * @param {Response} res - response
   * @param {Router} router - router instance
   * @returns {Promise<boolean>} true if execution finishes normally
   */
  static run(stack, req, res, router) {
    if (!Array.isArray(stack) || stack.length === 1) {
      let fn = Array.isArray(stack) ? stack[0] : stack;
      if (typeof fn !== 'function') {
        const cached = MiddlewareRunner.#getCachedHandler(fn, router);
        if (cached) {
          fn = cached;
        } else {
          return this.resolveHandler(fn, router).then(resolved => this.run(resolved, req, res, router));
        }
      }
      try {
        const next = MiddlewareRunner.#createNext(req, res);
        const ret = MiddlewareRunner.#invokeHandler(fn, req, res, next);
        if (ret instanceof Promise) return ret.then(() => true);
        if (MiddlewareRunner.#isThenable(ret)) return ret.then(() => true);
        return true;
      } catch (e) {
        if (e?.isDiagnostic) throw e;
        if (e && typeof e === 'object') {
          try { e.message = `${e.message} (in ${fn.name || 'middleware'})`; } catch {}
        }
        throw e;
      }
    }

    return MiddlewareRunner.#runChain(stack, 0, req, res, router);
  }

  static #runChain(handlers, startIndex, req, res, router) {
    let i = startIndex;
    const execute = (resolvedFn) => {
      let pendingFn = resolvedFn;
      while (i < handlers.length) {
        const raw = handlers[i];
        let fn;
        if (pendingFn !== undefined) {
          fn = pendingFn;
          pendingFn = undefined;
        } else if (typeof raw === 'function') {
          fn = raw;
        } else {
          const cached = MiddlewareRunner.#getCachedHandler(raw, router);
          if (cached) {
            fn = cached;
          } else {
            return MiddlewareRunner.resolveHandler(raw, router).then((resolved) => execute(resolved));
          }
        }

        let nextCalled = false;
        const next = MiddlewareRunner.#createNext(req, res, () => { nextCalled = true; });
        let ret;

        try {
          const isLast = i === handlers.length - 1;
          ret = MiddlewareRunner.#invokeHandler(fn, req, res, next);
          if (MiddlewareRunner.#isThenable(ret)) {
            return ret.then((result) => {
              if (MiddlewareRunner.#isEnded(res) || MiddlewareRunner.#isEnded(result) || result === res || (result && typeof result === 'object' && result.constructor?.name === 'Response')) {
                return true;
              }
              if (!nextCalled && !isLast) {
                const name = raw?.controller || fn?.name || 'anonymous';
                throw new DiagnosticError(
                  `next() was not called by middleware "${name}"`,
                  {
                    for: 'middleware',
                    received: name,
                    expected: 'an async function that always calls next() (or returns without it for terminal middleware)',
                    tip: 'either call next() at the end of the middleware, or end the chain by sending a response and not calling next()'
                  }
                );
              }
              i++;
              return execute();
            });
          }
        } catch (e) {
          if (e?.isDiagnostic) throw e;
          if (e && typeof e === 'object') {
            try { e.message = `${e.message} (in ${raw?.controller || fn?.name || 'middleware'})`; } catch {}
          }
          throw e;
        }

        if (MiddlewareRunner.#isEnded(res) || (typeof ret === 'object' && ret !== null && (ret === res || ret.constructor?.name === 'Response'))) return true;
        if (!nextCalled && i < handlers.length - 1) {
          const name = raw?.controller || fn?.name || 'anonymous';
          throw new DiagnosticError(
            `next() was not called by middleware "${name}"`,
            {
              for: 'middleware',
              received: name,
              expected: 'an async function that always calls next()',
            }
          );
        }

        i++;
      }
      return true;
    };

    return execute();
  }
}