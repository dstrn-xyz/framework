/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Config from '../support/Config.js';
import { resolveBasePath } from '../support/BasePath.js';
import RequestContext from '../http/RequestContext.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import LruMap from '../support/LruMap.js';
import ViewCompiler, { SYM_COMPILE_VIEW_TO_CODE } from './ViewCompiler.js';
import { getRequestCold } from '../http/RequestState.js';

import {
  getAppKey,
  walkDir,
  normalizeDotName,
  readJsonManifest
} from '../support/InternalHelpers.js';
import {
  createSafeConfig,
  buildStaticHead,
  buildViewContext,
  compileViewFunction,
  instantiateCompiledView,
  invokeCompiledView,
  buildViewDiagnosticError,
  buildViewSyntaxDiagnosticError,
  filterInjectableVars
} from './ViewRuntime.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// short freshness window skips dependency stats on rapid local renders while watcher cache clears still surface edits immediately
const FRESH_CHECK_TTL_MS = 250;

export default class ViewEngine {
  #errorPathCache;
  #templateSourceCache;
  #manifestCache;

  /**
   * @param {App|null} [app=null]
   * @param {object} [options={}]
   * @param {string} [options.viewsPath]
   * @param {string} [options.viewsRoot]
   * @param {string} [options.basePath]
   * @param {string} [options.env='production']
   * @param {string[]} [options.css=[]]
   * @param {string[]} [options.js=[]]
   * @param {string[]} [options.deferJs=[]]
   * @param {Logger} [options.logger=null]
   */
  constructor(app = null, options = {}) {
    this.app = app;
    const base = resolveBasePath([app?.basePath, options.basePath, Config.get('app.basePath')]);
    this.viewsRoot = options.viewsPath || options.viewsRoot || (app?.viewsPath) || path.join(base, 'views');
    this.options = options;
    this.env = options.env || app?.env || 'production';
    this.logger = options.logger || app?.logger || null;
    this.dcPath = options.dcPath || path.join(base, 'storage', 'framework', 'views');
    this.coreErrorsPath = options.coreErrorsPath || path.join(__dirname, '..', 'errors');
    this.compiledCache = new LruMap(Config.get('app.maxCompiledCacheSize', 500));
    this.css = options.css || [];
    this.js = options.js || [];
    this.deferJs = options.deferJs || [];
    this.safeConfig = createSafeConfig();
    this.#errorPathCache = new LruMap(50);
    this.#templateSourceCache = new LruMap(Config.get('app.maxTemplateSourceCacheSize', 500));
    this.compiler = new ViewCompiler(this.viewsRoot, {
      ...options,
      env: this.env,
      coreErrorsPath: this.coreErrorsPath,
      logger: this.logger,
      templateSourceCache: this.#templateSourceCache,
      errorPathCache: this.#errorPathCache
    });
  }

  #log(level, msg) {
    if (this.logger && typeof this.logger[level] === 'function') {
      this.logger[level](msg);
      return;
    }
    // no logger means no level gating so debug stays silent instead of leaking to stdout
    if (level === 'debug') return;
    console[level](msg);
  }

  /**
   * clear the compiled view cache
   * @returns {void}
   */
  clearCache() {
    this.compiledCache.clear();
    this.#errorPathCache.clear();
    this.#templateSourceCache.clear();
    this.#manifestCache = undefined;
    this.staticHeadContent = undefined;
    this.safeConfig = createSafeConfig();
    if (this.compiler) this.compiler.clearCache();
  }

  #ensureStaticHead() {
    if (typeof this.staticHeadContent !== 'undefined') return;
    this.staticHeadContent = buildStaticHead({
      env: this.env,
      css: this.css,
      js: this.js,
      deferJs: this.deferJs
    });
  }

  // freshness is checked only in local against the dependency stats sampled at compile time while other environments trust the in memory cache until eviction
  async #isCachedFresh(cached) {
    if (this.env !== 'local') return true;
    const now = Date.now();
    if (cached.freshCheckedAt && now - cached.freshCheckedAt < FRESH_CHECK_TTL_MS) return true;
    cached.freshCheckedAt = now;
    if (cached.depStats && cached.depStats.size > 0) {
      const checks = await Promise.all(Array.from(cached.depStats.entries()).map(async ([dep, expected]) => {
        try {
          const stat = await fs.promises.stat(dep);
          return stat.mtimeMs === expected.mtimeMs && stat.size === expected.size;
        } catch {
          return false;
        }
      }));
      return checks.every(Boolean);
    }
    const mtimes = await Promise.all(Array.from(cached.deps).map(async (dep) => {
      try {
        const stat = await fs.promises.stat(dep);
        return stat.mtimeMs;
      } catch {
        return Infinity;
      }
    }));
    return mtimes.every(mtime => mtime <= cached.mtime);
  }

  async #readManifestCached() {
    const manifestPath = path.join(this.dcPath, 'manifest.json');
    let mtimeMs = null;
    try {
      const stat = await fs.promises.stat(manifestPath);
      mtimeMs = stat.mtimeMs;
    } catch { }
    if (mtimeMs !== null && this.#manifestCache && this.#manifestCache.mtimeMs === mtimeMs) {
      return this.#manifestCache.manifest;
    }
    const manifest = await readJsonManifest(manifestPath);
    if (mtimeMs !== null) this.#manifestCache = { mtimeMs, manifest };
    return manifest;
  }

  #buildEntry({ fn, isAsync, deps, depStats, lineMap, usedVars, body }) {
    const sampledStats = depStats && depStats.size > 0 ? depStats : new Map();
    let sampledMtime = Date.now();
    if (sampledStats.size > 0) {
      sampledMtime = 0;
      for (const expected of sampledStats.values()) sampledMtime = Math.max(sampledMtime, expected.mtimeMs);
    }
    const entry = {
      fn,
      mtime: sampledMtime,
      freshCheckedAt: Date.now(),
      depStats: sampledStats,
      deps,
      lineMap,
      isAsync,
      usedVars: usedVars ? new Set(usedVars) : null,
      injectableVars: filterInjectableVars(usedVars)
    };
    if (body !== undefined) entry.body = body;
    return entry;
  }

  async #tryLoadPrecompiled(viewName, cacheKey) {
    const absoluteDcRoot = path.resolve(this.dcPath);
    const prefix = absoluteDcRoot.endsWith(path.sep) ? absoluteDcRoot : absoluteDcRoot + path.sep;
    const dcFile = path.resolve(this.dcPath, `${cacheKey.replace(/\./g, path.sep)}.dc`);

    if (!dcFile.startsWith(prefix)) {
      throw new DiagnosticError(
        `template security violation: invalid view name '${viewName}' escapes dcPath`,
        {
          for: 'viewName',
          received: viewName,
          expected: 'view path within views directory',
          tip: 'do not use path traversal in view names'
        }
      );
    }

    try {
      const rawFnBody = await fs.promises.readFile(dcFile, 'utf8');
      const manifest = await this.#readManifestCached();
      const instantiated = instantiateCompiledView(viewName, cacheKey, rawFnBody, manifest, getAppKey());
      const entry = this.#buildEntry({
        fn: instantiated.fn,
        isAsync: instantiated.isAsync,
        deps: instantiated.deps,
        usedVars: instantiated.usedVars,
        body: this.env === 'local' ? rawFnBody : undefined
      });
      this.compiledCache.set(cacheKey, entry);
      return entry;
    } catch (e) {
      if (e.message.includes('integrity verification failed')) throw e;
      return null;
    }
  }

  async #compileAndCache(viewName, cacheKey) {
    const { body, hasAsync, deps, depStats, raw: processed, lineMap, usedVars } = await this.compiler[SYM_COMPILE_VIEW_TO_CODE](viewName);
    let fn;
    try {
      fn = compileViewFunction(body, hasAsync);
    } catch (e) {
      if (e instanceof SyntaxError) {
        throw buildViewSyntaxDiagnosticError(e, viewName, body, hasAsync, lineMap, {
          viewsRoot: this.viewsRoot,
          templateSourceCache: this.#templateSourceCache
        });
      }
      throw e;
    }

    const entry = this.#buildEntry({
      fn,
      isAsync: hasAsync,
      deps,
      depStats,
      lineMap,
      usedVars,
      body: this.env === 'local' ? processed : undefined
    });
    this.compiledCache.set(cacheKey, entry);
    return entry;
  }

  /**
   * precache all compiled .dc views in production environment
   * @returns {Promise<void>}
   */
  // production preloads views at boot so a first request usually hits the cache, loading or compiling only on a miss
  async preload() {
    if (this.env !== 'production') return;
    try {
      const { existsSync } = await import('fs');
      const dcExists = existsSync(this.dcPath);
      const files = dcExists ? await walkDir(this.dcPath, { filter: full => full.endsWith('.dc') }) : [];

      if (files.length === 0 && existsSync(this.viewsRoot)) {
        const viewFiles = await walkDir(this.viewsRoot, { filter: full => full.endsWith('.d') });
        let firstFailure = null;
        for (const file of viewFiles) {
          const relative = path.relative(this.viewsRoot, file);
          const viewName = relative.replace(/\.d$/, '').split(path.sep).join('.');
          try {
            const { body, hasAsync, deps, depStats, lineMap, usedVars } = await this.compiler[SYM_COMPILE_VIEW_TO_CODE](viewName);
            let fn;
            try {
              fn = compileViewFunction(body, hasAsync);
            } catch (e) {
              if (e instanceof SyntaxError) {
                throw buildViewSyntaxDiagnosticError(e, viewName, body, hasAsync, lineMap, {
                  viewsRoot: this.viewsRoot,
                  templateSourceCache: this.#templateSourceCache
                });
              }
              throw e;
            }
            this.compiledCache.set(viewName, this.#buildEntry({ fn, isAsync: hasAsync, deps, depStats, lineMap, usedVars }));
          } catch (err) {
            if (!firstFailure) firstFailure = err;
          }
        }
        if (firstFailure) throw firstFailure;
        return;
      }

      if (!dcExists) return;

      const manifest = await this.#readManifestCached();
      const appKey = getAppKey();
      const absoluteDcRoot = path.resolve(this.dcPath);
      const prefix = absoluteDcRoot.endsWith(path.sep) ? absoluteDcRoot : absoluteDcRoot + path.sep;

      let firstFailure = null;
      for (let i = 0; i < files.length; i += 16) {
        const chunk = files.slice(i, i + 16);
        const results = await Promise.allSettled(chunk.map(async (file) => {
          if (!file.startsWith(prefix)) return { skipped: file };
          const relative = path.relative(this.dcPath, file);
          const viewName = relative.replace(/\.dc$/, '').split(path.sep).join('.');
          const raw = await fs.promises.readFile(file, 'utf8');
          const instantiated = instantiateCompiledView(viewName, viewName, raw, manifest, appKey);
          const entry = this.#buildEntry({
            fn: instantiated.fn,
            isAsync: instantiated.isAsync,
            deps: instantiated.deps,
            usedVars: instantiated.usedVars,
            body: this.env === 'local' ? raw : undefined
          });
          return { viewName, entry };
        }));
        for (const result of results) {
          if (result.status === 'rejected') {
            if (!firstFailure) firstFailure = result.reason;
            continue;
          }
          if (result.value.skipped) this.#log('warn', `[viewengine] skipping out of bounds view file: ${result.value.skipped}`);
          else this.compiledCache.set(result.value.viewName, result.value.entry);
        }
      }
      if (firstFailure) throw firstFailure;

      this.#log('debug', `[viewengine] preloaded ${files.length} compiled views`);
      if (this.compiledCache.maxSize && files.length > this.compiledCache.maxSize) {
        this.#log('warn', `[viewengine] preloaded view count ${files.length} exceeds cache capacity ${this.compiledCache.maxSize}, ${files.length - this.compiledCache.maxSize} least recently used entries were evicted`);
      }
    } catch (err) {
      this.#log('warn', `[viewengine] failed to preload compiled views: ${err.message}`);
    }
  }

  /**
   * render a view template with given data
   * @param {string} viewName
   * @param {object} [data={}]
   * @param {object|null} [reqObj=null] (optional explicit request object)
   * @returns {Promise<string>} rendered html
   */
  async render(viewName, data = {}, reqObj = null, options = {}) {
    const req = reqObj || RequestContext.get();
    this.#ensureStaticHead();

    const cacheKey = normalizeDotName(viewName);
    const debug = req ? getRequestCold(req)?.debug : null;
    if (this.env === 'local' && debug) {
      if (!debug.renderedViews) debug.renderedViews = new Set();
      debug.renderedViews.add(cacheKey);
    }

    const cached = this.compiledCache.get(cacheKey);
    let activeEntry = (cached && await this.#isCachedFresh(cached)) ? cached : null;
    if (!activeEntry && this.env === 'production') {
      activeEntry = await this.#tryLoadPrecompiled(viewName, cacheKey);
    }
    if (!activeEntry) {
      activeEntry = await this.#compileAndCache(viewName, cacheKey);
    }

    try {
      const context = buildViewContext(data, req, activeEntry?.injectableVars || activeEntry?.usedVars, this.safeConfig);
      const head = options?.suppressAssets ? '' : this.staticHeadContent;
      if (activeEntry.isAsync) {
        return await invokeCompiledView(activeEntry, context, head);
      }
      return invokeCompiledView(activeEntry, context, head);
    } catch (e) {
      if (e instanceof DiagnosticError) throw e;
      if (this.env === 'local') {
        throw buildViewDiagnosticError(e, viewName, activeEntry, {
          viewsRoot: this.viewsRoot,
          templateSourceCache: this.#templateSourceCache
        });
      }
      try { e.message = `${e.message} in view ${viewName}`; } catch { }
      throw e;
    }
  }

  renderSync(viewName, data = {}, reqObj = null, preResolved = null, preKey = null, options = {}) {
    if (this.staticHeadContent === undefined) this.#ensureStaticHead();
    const cacheKey = preKey || normalizeDotName(viewName);
    const cached = preResolved || this.compiledCache.get(cacheKey);
    if (!cached || !cached.fn) return null;
    if (cached.isAsync) {
      throw new DiagnosticError(
        'sync render produced a promise, use render() instead',
        {
          for: 'renderSync',
          received: 'Promise',
          tip: 'templates with async components or operations must be rendered via view() or render()'
        }
      );
    }

    const req = reqObj || RequestContext.get();
    const debug = req ? getRequestCold(req)?.debug : null;
    if (this.env === 'local' && debug) {
      if (!debug.renderedViews) debug.renderedViews = new Set();
      debug.renderedViews.add(cacheKey);
    }

    const context = buildViewContext(data, req, cached?.injectableVars || cached?.usedVars, this.safeConfig);
    const head = options?.suppressAssets ? '' : this.staticHeadContent;
    try {
      const res = invokeCompiledView(cached, context, head);
      if (res instanceof Promise) {
        res.catch(() => { });
        throw new DiagnosticError(
          'sync render produced a promise, use render() instead',
          {
            for: 'renderSync',
            received: 'Promise',
            tip: 'templates with async components or operations must be rendered via view() or render()'
          }
        );
      }
      return res;
    } catch (e) {
      if (e instanceof DiagnosticError) throw e;
      if (this.env === 'local') {
        throw buildViewDiagnosticError(e, viewName, cached, {
          viewsRoot: this.viewsRoot,
          templateSourceCache: this.#templateSourceCache
        });
      }
      try { e.message = `${e.message} in view ${viewName}`; } catch { }
      throw e;
    }
  }
}