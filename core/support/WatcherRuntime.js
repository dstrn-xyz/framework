/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import fs from 'fs/promises';
import { walkDir, isCodeFile } from './InternalHelpers.js';
import MiddlewareRunner from '../http/MiddlewareRunner.js';
import CacheBuster from '../views/CacheBuster.js';
import Router from '../http/Router.js';
import SocketRouter from '../socket/SocketRouter.js';
import { Route, Socket } from '../facades/index.js';
import Config from './Config.js';
import { resolveBasePath } from './BasePath.js';
import { lazyImport } from './Lazy.js';
import { getBoundMethod } from './RuntimeRegistry.js';
import { setRouterFallbackRouter } from '../http/RouterState.js';

function isPathInDir(targetPath, dirPath) {
  if (!dirPath) return false;
  const resolvedDir = path.resolve(dirPath);
  return targetPath === resolvedDir || targetPath.startsWith(resolvedDir + path.sep);
}

export default class WatcherRuntime {
  #routeHashes;
  #reloading;
  #reloadPending;
  #reloadForce;
  #debounceTimers;
  #assetInFlight = new Set();
  #assetPending = new Set();

  constructor(app, getWatchPaths, routeFiles) {
    this.app = app;
    this.logger = app.logger;
    this.getWatchPaths = getWatchPaths;
    this.routeFiles = routeFiles;
    this.#routeHashes = new Map();
    this.#reloading = false;
    this.#reloadPending = false;
    this.#reloadForce = false;
    this.#debounceTimers = new Map();
  }

  get projectRoot() {
    return resolveBasePath([this.app?.basePath, Config.get('app.basePath')]);
  }

  get watchPaths() {
    return this.getWatchPaths();
  }

  logHot(msg) {
    if (typeof this.logger?.hot === 'function') this.logger.hot(msg);
    else if (typeof this.logger?.info === 'function') this.logger.info(msg);
    else console.log(msg);
  }

  // exit 51 only works when the watchdog spawn marked this process as supervised
  #requestRestart(label) {
    if (process.env.DSTRN_SUPERVISED === '1') {
      this.logHot(`${label} changed, restarting server`);
      process.exit(51);
      return;
    }
    this.logHot(`${label} changed, no watchdog supervising this process, restart required to apply it`);
  }

  handleFile(file) {
    if (this.#debounceTimers.has(file)) {
      clearTimeout(this.#debounceTimers.get(file));
    }
    const timer = setTimeout(() => {
      this.#debounceTimers.delete(file);
      this.processFile(file);
    }, 75);
    this.#debounceTimers.set(file, timer);
  }

  handleRemove(file) {
    if (this.#debounceTimers.has(file)) {
      clearTimeout(this.#debounceTimers.get(file));
    }
    const timer = setTimeout(async () => {
      this.#debounceTimers.delete(file);
      try {
        await fs.stat(file);
        await this.processFile(file);
        return;
      } catch { }
      await this.processRemove(file);
    }, 75);
    this.#debounceTimers.set(file, timer);
  }

  // overlapping asset rebuilds coalesce into one rerun so a slower older build never overwrites a newer bundle
  async #runAssetRebuild(kind, build) {
    if (this.#assetInFlight.has(kind)) {
      this.#assetPending.add(kind);
      return;
    }
    this.#assetInFlight.add(kind);
    try {
      do {
        this.#assetPending.delete(kind);
        await build();
      } while (this.#assetPending.has(kind));
    } finally {
      this.#assetInFlight.delete(kind);
    }
  }

  async #rebuildPluginAssets() {
    await this.#runAssetRebuild('plugin', async () => {
      try {
        const AssetCompiler = await lazyImport('../views/AssetCompiler.js', import.meta.url);
        const result = await AssetCompiler.compileJs(this.projectRoot);
        if (!result.success) {
          this.logger.error(`plugin bundle failed: ${result.error?.message || 'unknown error'}`);
        } else {
          this.app?.views?.clearCache?.();
        }
      } catch (err) {
        this.logger.error(`plugin bundle rebuild failed: ${err.stack || err}`);
      }
    });
  }

  async #rebuildJsComponents() {
    await this.#runAssetRebuild('js', async () => {
      try {
        const AssetCompiler = await lazyImport('../views/AssetCompiler.js', import.meta.url);
        const result = await AssetCompiler.compileJs(this.projectRoot);
        if (!result.success) {
          this.logger.error(`component bundle failed: ${result.error?.message || 'unknown error'}`);
        } else {
          this.app?.views?.clearCache?.();
        }
      } catch (err) {
        this.logger.error(`component bundle rebuild failed: ${err.stack || err}`);
      }
    });
  }

  async #rebuildCssComponents() {
    await this.#runAssetRebuild('css', async () => {
      try {
        const AssetCompiler = await lazyImport('../views/AssetCompiler.js', import.meta.url);
        const result = AssetCompiler.compileCss(this.projectRoot);
        if (!result.success) {
          this.logger.error(`component css bundle failed: ${result.error?.message || 'unknown error'}`);
        } else {
          this.app?.views?.clearCache?.();
        }
      } catch (err) {
        this.logger.error(`component css bundle rebuild failed: ${err.stack || err}`);
      }
    });
  }

  async processFile(file) {
    try {
      const resolved = path.resolve(file);
      const isJs = file.endsWith('.js');
      const isCode = isCodeFile(file);
      const watchedEnvPaths = [this.watchPaths.env, this.watchPaths.envTesting].filter(Boolean).map(p => path.resolve(p));
      const envBase = path.basename(file);
      const isEnv = watchedEnvPaths.includes(resolved) || (watchedEnvPaths.length === 0 && (envBase === '.env' || envBase === '.env.testing'));
      const isCss = file.endsWith('.css');
      const isView = file.endsWith('.d');

      if (isView) {
        if (isPathInDir(resolved, this.watchPaths.views)) this.app?.views?.clearCache?.();
        return;
      }

      if (!isCode && !isEnv && !isCss) return;

      if (isEnv) {
        this.#requestRestart('.env');
        return;
      }

      if (isPathInDir(resolved, this.watchPaths.config)) {
        this.#requestRestart('config');
        return;
      }

      if (isPathInDir(resolved, this.watchPaths.routes)) {
        CacheBuster.invalidatePath(resolved);
        if (!this.routeFiles.has(resolved)) this.routeFiles.add(resolved);
        MiddlewareRunner.invalidateCaches();
        await this.reloadAllRoutes();
        return;
      }

      const inControllers = isPathInDir(resolved, this.watchPaths.controllers);
      const inMiddlewares = isPathInDir(resolved, this.watchPaths.middlewares);
      const inModels = isPathInDir(resolved, this.watchPaths.models);

      if (inControllers || inMiddlewares || inModels) {
        CacheBuster.invalidatePath(resolved);
        MiddlewareRunner.invalidateCaches();
        await this.reloadAllRoutes();
        return;
      }

      if (isPathInDir(resolved, this.watchPaths.plugins)) {
        await this.#rebuildPluginAssets();
        return;
      }

      if (isJs && isPathInDir(resolved, this.watchPaths.publicJsComponents)) {
        await this.#rebuildJsComponents();
        return;
      }

      if (isCss && isPathInDir(resolved, this.watchPaths.publicCssComponents)) {
        await this.#rebuildCssComponents();
      }
    } catch (err) {
      this.logger.error(`failed to reload ${file}: ${err.stack || err}`);
    }
  }

  async processRemove(file) {
    try {
      const resolved = path.resolve(file);
      const isJs = file.endsWith('.js');
      const isCode = isCodeFile(file);
      const isCss = file.endsWith('.css');
      const isView = file.endsWith('.d');
      const watchedEnvPaths = [this.watchPaths.env, this.watchPaths.envTesting].filter(Boolean).map(p => path.resolve(p));
      const envBase = path.basename(file);
      const isEnv = watchedEnvPaths.includes(resolved) || (watchedEnvPaths.length === 0 && (envBase === '.env' || envBase === '.env.testing'));
      if (!isCode && !isCss && !isView && !isEnv) return;

      if (isView) {
        if (isPathInDir(resolved, this.watchPaths.views)) this.app?.views?.clearCache?.();
        return;
      }

      if (isEnv) {
        this.#requestRestart('.env');
        return;
      }

      if (isPathInDir(resolved, this.watchPaths.config)) {
        this.#requestRestart('config');
        return;
      }

      if (isPathInDir(resolved, this.watchPaths.routes)) {
        if (this.routeFiles.has(resolved)) {
          this.routeFiles.delete(resolved);
          MiddlewareRunner.invalidateCaches();
          await this.reloadAllRoutes();
        }
        return;
      }

      const inControllers = isPathInDir(resolved, this.watchPaths.controllers);
      const inMiddlewares = isPathInDir(resolved, this.watchPaths.middlewares);
      const inModels = isPathInDir(resolved, this.watchPaths.models);

      if (inControllers || inMiddlewares || inModels) {
        CacheBuster.invalidatePath(resolved);
        MiddlewareRunner.invalidateCaches();
        await this.reloadAllRoutes();
        return;
      }

      if (isPathInDir(resolved, this.watchPaths.plugins)) {
        await this.#rebuildPluginAssets();
        return;
      }

      if (isJs && isPathInDir(resolved, this.watchPaths.publicJsComponents)) {
        await this.#rebuildJsComponents();
        return;
      }

      if (isCss && isPathInDir(resolved, this.watchPaths.publicCssComponents)) {
        await this.#rebuildCssComponents();
      }
    } catch (err) {
      this.logger.error(`failed to process removal of ${file}: ${err.stack || err}`);
    }
  }

  async scanForRouteFiles() {
    const p = this.watchPaths.routes;
    if (!p) return;
    try {
      const stat = await fs.stat(p);
      if (!stat.isDirectory()) return;
    } catch {
      return;
    }

    const files = await walkDir(p, {
      filter: (full) => isCodeFile(full)
    });
    for (const file of files) {
      this.routeFiles.add(file);
    }
  }

  async initRouteHashes() {
    const files = Array.from(this.routeFiles);
    for (let i = 0; i < files.length; i += 16) {
      const chunk = files.slice(i, i + 16);
      const hashes = await Promise.all(chunk.map(file => CacheBuster.computeHash(file)));
      for (let j = 0; j < chunk.length; j++) {
        if (hashes[j]) this.#routeHashes.set(chunk[j], hashes[j]);
      }
    }
  }

  #syncRouteHashes() {
    for (const file of this.#routeHashes.keys()) {
      if (!this.routeFiles.has(file)) {
        this.#routeHashes.delete(file);
      }
    }
  }

  async #hasRouteChanges(currentHashes, force = false, currentContents = null) {
    let changed = Boolean(force || this.#routeHashes.size !== this.routeFiles.size);
    const files = Array.from(this.routeFiles);
    for (let i = 0; i < files.length; i += 16) {
      const chunk = files.slice(i, i + 16);
      const results = await Promise.all(chunk.map(file => CacheBuster.computeHashWithContent(file)));
      for (let j = 0; j < chunk.length; j++) {
        const routeFile = chunk[j];
        const { hash, content } = results[j];
        currentHashes.set(routeFile, hash);
        if (currentContents) currentContents.set(routeFile, typeof content === 'string' ? content : undefined);
        if (!this.#routeHashes.has(routeFile) || this.#routeHashes.get(routeFile) !== hash) {
          changed = true;
        }
      }
    }
    return changed;
  }

  async #executeRouteReload(options = {}) {
    do {
      this.#reloadPending = false;
      const force = options.force || this.#reloadForce;
      this.#reloadForce = false;

      if (this.routeFiles.size === 0) {
        this.app.router?.clear?.();
        this.app.socketRouter?.clear?.();
        this.#routeHashes.clear();
        if (!this.#reloadPending) return;
        continue;
      }

      const currentHashes = new Map();
      const currentContents = new Map();
      const hasChanges = await this.#hasRouteChanges(currentHashes, force, currentContents);
      if (!hasChanges) {
        if (!this.#reloadPending) return;
        continue;
      }

      const canReloadRouter = typeof this.app.router?.replaceRoutes === 'function';

      const tempSocketRouter = (canReloadRouter && typeof this.app.socketRouter?.replaceEvents === 'function')
        ? new SocketRouter(this.app)
        : null;

      if (tempSocketRouter && this.app.socketRouter) {
        tempSocketRouter.adoptRuntimeState(this.app.socketRouter);
      }

      let tempRouter = null;
      if (canReloadRouter) {
        const tempApp = new Proxy(this.app, {
          get: (target, prop) => {
            if (tempSocketRouter && prop === 'socketRouter') return tempSocketRouter;
            const val = Reflect.get(target, prop, target);
            return typeof val === 'function' ? getBoundMethod(target, prop, val) : val;
          },
          set: (target, prop, value) => Reflect.set(target, prop, value, target)
        });
        tempRouter = new Router(tempApp);
      }

      const prevRouter = Route.router;
      const prevSocketRouter = Socket.router;
      if (tempRouter) {
        if (prevRouter) setRouterFallbackRouter(tempRouter, prevRouter);
        Route.router = tempRouter;
        if (tempSocketRouter) Socket.router = tempSocketRouter;
      } else {
        this.app.router?.clear?.();
        this.app.socketRouter?.clear?.();
      }

      let failed = false;
      const loadedHashes = new Map();

      for (const routeFile of this.routeFiles) {
        const hash = currentHashes.get(routeFile);
        try {
          await CacheBuster.importWithMtimes(routeFile, { reload: true, projectRoot: this.projectRoot, content: currentContents.get(routeFile) });
          if (hash) loadedHashes.set(routeFile, hash);
        } catch (err) {
          failed = true;
          this.logger?.error?.(`error reloading route file ${routeFile}:`, err);
          break;
        }
      }

      if (failed) {
        Route.router = prevRouter;
        Socket.router = prevSocketRouter;
        if (!this.#reloadPending) return;
        continue;
      }

      this.#syncRouteHashes();
      for (const [file, hash] of loadedHashes) {
        this.#routeHashes.set(file, hash);
      }

      if (tempRouter) {
        this.app.router.replaceRoutes(tempRouter);
        Route.router = this.app.router;
        if (tempSocketRouter && this.app.socketRouter) {
          this.app.socketRouter.replaceEvents(tempSocketRouter);
          Socket.router = this.app.socketRouter;
        }
      }
    } while (this.#reloadPending);
  }

  async reloadAllRoutes(options = {}) {
    if (this.#reloading) {
      this.#reloadPending = true;
      if (options.force) this.#reloadForce = true;
      return;
    }
    this.#reloading = true;
    try {
      await this.#executeRouteReload(options);
    } finally {
      this.#reloading = false;
      this.#reloadForce = false;
    }
  }

  close() {
    for (const timer of this.#debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.#debounceTimers.clear();
    this.#routeHashes.clear();
  }
}
