/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import fs from 'fs/promises';
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import ViewCompiler from '../views/ViewCompiler.js';
import CssOptimizer from '../views/CssOptimizer.js';
import RouteCompiler from '../http/RouteCompiler.js';
import RouteAnalyzer from '../http/RouteAnalyzer.js';
import ViewAnalyzer from '../views/ViewAnalyzer.js';
import AssetCompiler from '../views/AssetCompiler.js';
import Config from './Config.js';
import { resolveBasePath } from './BasePath.js';
import { scanJs, parseModuleDependencies } from './Scanner.js';
import { walkDir, getAppKey, readJsonManifest, writeJsonManifest, isCodeFile } from './InternalHelpers.js';
import { FRAMEWORK_BANNER } from '../Version.js';

export default class BuildPipeline {
  static #getPipelineManifestPath(basePath = null) {
    const base = resolveBasePath([basePath, Config.get('app.basePath')]);
    return path.join(base, 'storage', 'framework', 'pipeline.json');
  }

  static async #hashDirectory(dir) {
    if (!dir || !existsSync(dir)) return 'empty';
    const hash = crypto.createHash('sha256');
    const files = await walkDir(dir);
    const sorted = files.slice().sort();

    // reads run in bounded chunks while hashing stays in sorted order so the digest is unchanged
    for (let i = 0; i < sorted.length; i += 16) {
      const chunk = sorted.slice(i, i + 16);
      const contents = await Promise.all(chunk.map(full => fs.readFile(full)));
      for (let j = 0; j < chunk.length; j++) {
        const rel = path.relative(dir, chunk[j]).split(path.sep).join('/');
        hash.update(rel);
        hash.update(contents[j]);
      }
    }

    return hash.digest('hex');
  }

  static #isInsideDir(filePath, dirs) {
    const resolved = path.resolve(filePath);
    for (let i = 0; i < dirs.length; i++) {
      const d = dirs[i];
      if (!d) continue;
      const prefix = d.endsWith(path.sep) ? d : d + path.sep;
      if (resolved === d || resolved.startsWith(prefix)) return true;
    }
    return false;
  }

  static async #hashRouteDependencies(basePath, seedDirs) {
    const resolvedBase = path.resolve(resolveBasePath([basePath]));
    const basePrefix = resolvedBase.endsWith(path.sep) ? resolvedBase : resolvedBase + path.sep;
    const resolvedSeedDirs = seedDirs.filter(Boolean).map(d => path.resolve(d));
    const queue = [];
    const seen = new Set();
    const extraDeps = new Set();

    for (const dir of resolvedSeedDirs) {
      if (!existsSync(dir)) continue;
      const files = await walkDir(dir, { filter: p => isCodeFile(p) });
      for (const f of files) {
        const r = path.resolve(f);
        if (!seen.has(r)) {
          seen.add(r);
          queue.push(r);
        }
      }
    }

    const entryCandidates = ['index', 'app', 'server', path.join('src', 'index'), path.join('src', 'app')]
      .flatMap(base => [`${base}.js`, `${base}.ts`, `${base}.mjs`]);
    for (const entryRel of entryCandidates) {
      const full = path.join(resolvedBase, entryRel);
      if (!existsSync(full)) continue;
      const r = path.resolve(full);
      if (!seen.has(r)) {
        seen.add(r);
        queue.push(r);
        extraDeps.add(r);
      }
    }

    for (let qi = 0; qi < queue.length; qi++) {
      const file = queue[qi];
      let raw;
      try {
        raw = await fs.readFile(file, 'utf8');
      } catch {
        continue;
      }
      const stripped = scanJs(raw, false);
      const depPaths = parseModuleDependencies(stripped, file);
      for (const depPath of depPaths) {
        const target = path.resolve(depPath);
        if (!target.startsWith(basePrefix) || target.includes(`${path.sep}node_modules${path.sep}`)) continue;
        if (!seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
        if (!BuildPipeline.#isInsideDir(target, resolvedSeedDirs)) {
          extraDeps.add(target);
        }
      }
    }

    if (extraDeps.size === 0) return 'empty';
    const hash = crypto.createHash('sha256');
    const sortedDeps = Array.from(extraDeps).sort();
    for (let i = 0; i < sortedDeps.length; i += 16) {
      const chunk = sortedDeps.slice(i, i + 16);
      const contents = await Promise.all(chunk.map(async (full) => {
        try {
          return await fs.readFile(full);
        } catch {
          return null;
        }
      }));
      for (let j = 0; j < chunk.length; j++) {
        if (contents[j] === null) continue;
        const rel = path.relative(resolvedBase, chunk[j]).split(path.sep).join('/');
        hash.update(rel);
        hash.update(contents[j]);
      }
    }
    return hash.digest('hex');
  }

  static async #computeFingerprints(basePath, viewsDir, routesDir, controllersDir, middlewaresDir, coreJsDir, coreCssDir, publicCssDir, publicJsDir) {
    const [views, routes, controllers, middlewares, routeDeps, coreJs, coreCss, publicCss, publicJs] = await Promise.all([
      BuildPipeline.#hashDirectory(viewsDir),
      BuildPipeline.#hashDirectory(routesDir),
      BuildPipeline.#hashDirectory(controllersDir),
      BuildPipeline.#hashDirectory(middlewaresDir),
      BuildPipeline.#hashRouteDependencies(basePath, [routesDir, controllersDir, middlewaresDir]),
      coreJsDir && existsSync(coreJsDir) ? BuildPipeline.#hashDirectory(coreJsDir) : Promise.resolve('none'),
      coreCssDir && existsSync(coreCssDir) ? BuildPipeline.#hashDirectory(coreCssDir) : Promise.resolve('none'),
      publicCssDir && existsSync(publicCssDir) ? BuildPipeline.#hashDirectory(publicCssDir) : Promise.resolve('empty'),
      publicJsDir && existsSync(publicJsDir) ? BuildPipeline.#hashDirectory(publicJsDir) : Promise.resolve('empty'),
    ]);
    return { views, routes, controllers, middlewares, routeDeps, coreJs, coreCss, publicCss, publicJs };
  }
  constructor(options = {}) {
    const base = resolveBasePath([options.basePath, Config.get('app.basePath')]);
    this.basePath = base;
    this.appKey = options.appKey || getAppKey();
    this.viewsDir = options.viewsDir || path.join(base, 'views');
    this.routesDir = options.routesDir || path.join(base, 'routes');
    this.controllersDir = options.controllersDir || path.join(base, 'controllers');
    this.middlewaresDir = options.middlewaresDir || path.join(base, 'middlewares');
    this.publicCssDir = options.publicCssDir || path.join(base, 'public', 'css');
    this.publicJsDir = options.publicJsDir || path.join(base, 'public', 'js');
    this.coreCssDir = options.coreCssDir === undefined
      ? path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'css')
      : options.coreCssDir;
    this.dcPath = options.dcPath || path.join(base, 'storage', 'framework', 'views');
    this.rcPath = options.rcPath || path.join(base, 'storage', 'framework', 'routes');
    this.cssOutputPath = options.cssOutputPath || path.join(base, 'storage', 'framework', 'public', 'css', 'dstrn.css');
    this.cssSafelist = options.cssSafelist || options.safelist;
    this.pruneComponents = options.pruneComponents;
    this.banner = options.banner || FRAMEWORK_BANNER;
    this.logger = options.logger || { warn: () => { }, error: () => { }, info: () => { }, debug: () => { } };
  }

  #viewAnalyzer = null;
  #routeAnalyzer = null;

  #getViewAnalyzer() {
    if (!this.#viewAnalyzer) {
      this.#viewAnalyzer = new ViewAnalyzer({
        dcPath: this.dcPath,
        viewsPath: this.viewsDir,
        logger: this.logger
      });
    }
    return this.#viewAnalyzer;
  }

  #getRouteAnalyzer() {
    if (!this.#routeAnalyzer) {
      this.#routeAnalyzer = new RouteAnalyzer(this.basePath);
    }
    return this.#routeAnalyzer;
  }

  #createRouteCompiler() {
    return new RouteCompiler({
      basePath: this.basePath,
      dcPath: this.dcPath,
      rcPath: this.rcPath,
      viewsPath: this.viewsDir,
      appKey: this.appKey,
      logger: this.logger,
      viewAnalyzer: this.#getViewAnalyzer(),
      routeAnalyzer: this.#getRouteAnalyzer()
    });
  }

  #pruneComponentsOption() {
    return this.pruneComponents !== undefined ? this.pruneComponents : Config.get('app.pruneComponents', true);
  }

  async #buildViewsAndAssets() {
    const jsResult = await AssetCompiler.compileJs(this.basePath, { pruneComponents: this.#pruneComponentsOption() });
    if (jsResult && !jsResult.success) {
      const msg = jsResult.error?.message || 'compiling js failed';
      if (this.logger) this.logger.error(`[buildpipeline] ${msg}`);
      throw jsResult.error instanceof Error ? jsResult.error : new Error(msg);
    }
    AssetCompiler.syncFonts(this.basePath);

    const hasViews = existsSync(this.viewsDir);
    const viewsTmp = `${this.viewsDir}_tmp_${Date.now()}`;
    const dcTmp = `${this.dcPath}_tmp_${Date.now()}`;
    try {
      if (this.coreCssDir && hasViews) {
        await fs.cp(this.viewsDir, viewsTmp, { recursive: true });
        await this.#optimizeCss(viewsTmp);
        await this.#compileViews(dcTmp, viewsTmp);
      } else if (this.coreCssDir) {
        await this.#optimizeCss(this.dcPath);
        await this.#compileViews(dcTmp, this.viewsDir);
      } else {
        await this.#compileViews(dcTmp, this.viewsDir);
      }
      await this.#atomicSwapViews(dcTmp);
    } catch (err) {
      if (existsSync(dcTmp)) {
        await fs.rm(dcTmp, { recursive: true, force: true }).catch(() => { });
      }
      throw err;
    } finally {
      if (existsSync(viewsTmp)) {
        await fs.rm(viewsTmp, { recursive: true, force: true }).catch(() => { });
      }
    }
  }

  async #refreshCssIfNeeded(cssStale) {
    if (!this.coreCssDir || !cssStale) return;
    const jsBundlePath = path.join(this.basePath, 'storage', 'framework', 'public', 'js', 'dstrn.js');
    if (!existsSync(jsBundlePath)) {
      const jsResult = await AssetCompiler.compileJs(this.basePath, { pruneComponents: this.#pruneComponentsOption() });
      if (jsResult && !jsResult.success) {
        const msg = jsResult.error?.message || 'compiling js failed';
        if (this.logger) this.logger.error(`[buildpipeline] ${msg}`);
        throw jsResult.error instanceof Error ? jsResult.error : new Error(msg);
      }
    }
    await this.#optimizeCss(this.dcPath);
  }

  async #buildRoutes(routes, routesStale, options = {}) {
    if (routesStale) return this.#compileRoutes(routes, options);
    const cached = await this.#loadCachedRoutes(routes, options);
    if (cached && cached.size > 0) return cached;
    return this.#compileRoutes(routes, options);
  }

  async run(routes, options = {}) {
    const coreDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const coreJsDir = path.join(coreDir, 'js');
    const coreCssDir = this.coreCssDir || path.join(coreDir, 'css');
    const manifestPath = BuildPipeline.#getPipelineManifestPath(this.basePath);

    this.#viewAnalyzer = new ViewAnalyzer({
      dcPath: this.dcPath,
      viewsPath: this.viewsDir,
      logger: this.logger
    });
    this.#routeAnalyzer = new RouteAnalyzer(this.basePath);

    try {
      const manifest = await readJsonManifest(manifestPath);
      const fingerprints = await BuildPipeline.#computeFingerprints(
        this.basePath,
        this.viewsDir,
        this.routesDir,
        this.controllersDir,
        this.middlewaresDir,
        coreJsDir,
        coreCssDir,
        this.publicCssDir,
        this.publicJsDir
      );

      const viewsStale = manifest.viewsHash !== fingerprints.views;
      const jsStale = manifest.coreJsHash !== fingerprints.coreJs || manifest.publicJsHash !== fingerprints.publicJs;
      const cssStale = viewsStale || jsStale || manifest.coreCssHash !== fingerprints.coreCss || manifest.publicCssHash !== fingerprints.publicCss;
      const routesStale = manifest.routesHash !== fingerprints.routes
        || manifest.controllersHash !== fingerprints.controllers
        || manifest.middlewaresHash !== fingerprints.middlewares
        || manifest.routeDepsHash !== fingerprints.routeDeps
        || jsStale
        || viewsStale;

      const needsViews = viewsStale || jsStale;
      if (needsViews) {
        await this.#buildViewsAndAssets();
      } else {
        await this.#refreshCssIfNeeded(cssStale);
      }

      const compiledHandlers = await this.#buildRoutes(routes, routesStale, options);

      await writeJsonManifest(manifestPath, {
        viewsHash: fingerprints.views,
        routesHash: fingerprints.routes,
        controllersHash: fingerprints.controllers,
        middlewaresHash: fingerprints.middlewares,
        routeDepsHash: fingerprints.routeDeps,
        cssHash: crypto.createHash('sha256').update(fingerprints.coreCss).update(fingerprints.publicCss).digest('hex'),
        coreJsHash: fingerprints.coreJs,
        coreCssHash: fingerprints.coreCss,
        publicCssHash: fingerprints.publicCss,
        publicJsHash: fingerprints.publicJs,
        builtAt: Date.now(),
      });

      return compiledHandlers;
    } finally {
      this.#viewAnalyzer = null;
      this.#routeAnalyzer = null;
    }
  }

  async #atomicSwapViews(dcTmp) {
    if (!existsSync(dcTmp)) return;
    if (!existsSync(this.dcPath)) {
      await fs.rename(dcTmp, this.dcPath);
      return;
    }
    const dcOld = `${this.dcPath}_old_${Date.now()}`;
    await fs.rename(this.dcPath, dcOld);
    try {
      await fs.rename(dcTmp, this.dcPath);
    } catch (swapErr) {
      await fs.rename(dcOld, this.dcPath).catch(() => { });
      throw swapErr;
    }
    fs.rm(dcOld, { recursive: true, force: true }).catch(() => { });
  }

  async #compileViews(outputDir = this.dcPath, viewsDir = this.viewsDir) {
    const compiler = new ViewCompiler(viewsDir, {
      outputDir,
      logger: this.logger,
      viewAnalyzer: this.#getViewAnalyzer()
    });
    await compiler.compileAll();
  }

  async #optimizeCss(dcPath = this.dcPath) {
    const optimizer = new CssOptimizer({
      dcPath,
      coreCssDir: this.coreCssDir,
      outputPath: this.cssOutputPath,
      storagePublicDir: path.join(this.basePath, 'storage', 'framework', 'public'),
      jsPath: path.join(this.basePath, 'storage', 'framework', 'public', 'js', 'dstrn.js'),
      publicDir: path.join(this.basePath, 'public'),
      userComponentsDir: path.join(this.basePath, 'public', 'css', 'components'),
      mapPath: path.join(this.basePath, 'storage', 'framework', 'css-map.json'),
      banner: this.banner,
      optimize: Config.get('app.css.optimize', true),
      safelist: this.cssSafelist || Config.get('app.css.safelist', []),
      appKey: this.appKey,
    });
    await optimizer.optimize();
  }

  async #compileRoutes(routes, options = {}) {
    return this.#createRouteCompiler().compile(routes, options);
  }

  async #loadCachedRoutes(routes, options = {}) {
    return this.#createRouteCompiler().loadCached(routes, options);
  }
}