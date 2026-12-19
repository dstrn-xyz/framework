/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs/promises';
import { realpathSync, existsSync } from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { projectBasePath } from '../support/BasePath.js';
import { hashContent } from '../support/InternalHelpersCrypto.js';
import LruMap from '../support/LruMap.js';

const HOT_FILE_ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;
const RELATIVE_IMPORT_RE = /(from\s+['"]|import\s*\(\s*['"]|import\s+['"])(\.\.?\/[^'"]+)(['"])/g;

const STAT_CACHE_TTL = 250;
const STAT_CACHE_MAX = 1000;
const HOT_MAP_MAX = 1000;

let statCacheInstance = null;

// diagnostics imports this module while LruMap can still be evaluating so the shared stat cache initializes on first use
function ensureStatCache() {
  if (!statCacheInstance) statCacheInstance = new LruMap(STAT_CACHE_MAX);
  return statCacheInstance;
}

export const statCache = new Proxy({}, {
  get(_target, prop) {
    const cache = ensureStatCache();
    const value = Reflect.get(cache, prop, cache);
    return typeof value === 'function' ? value.bind(cache) : value;
  },
  has(_target, prop) {
    return prop in ensureStatCache();
  },
  set(_target, prop, value) {
    return Reflect.set(ensureStatCache(), prop, value);
  },
  deleteProperty(_target, prop) {
    return Reflect.deleteProperty(ensureStatCache(), prop);
  },
  ownKeys() {
    return Reflect.ownKeys(ensureStatCache());
  },
  getOwnPropertyDescriptor(_target, prop) {
    const desc = Reflect.getOwnPropertyDescriptor(ensureStatCache(), prop);
    if (desc) desc.configurable = true;
    return desc;
  }
});

export default class CacheBuster {
  static #hotMap = null;
  static get hotMap() {
    if (!CacheBuster.#hotMap) CacheBuster.#hotMap = new LruMap(HOT_MAP_MAX);
    return CacheBuster.#hotMap;
  }
  static set hotMap(value) {
    CacheBuster.#hotMap = value;
  }
  static #reloadNonce = 0;
  static #inFlight = new Map();

  static async #statMtime(absPath, bypass = false) {
    const now = Date.now();
    const cache = ensureStatCache();
    const cached = cache.get(absPath);
    if (!bypass && cached && now - cached.ts < STAT_CACHE_TTL) return cached.mtime;
    try {
      const stats = await fs.stat(absPath);
      const mtime = stats.mtimeMs;
      cache.set(absPath, { mtime, ts: now });
      return mtime;
    } catch (e) {
      cache.delete(absPath);
      return null;
    }
  }

  static resolve(loc, projectRoot = projectBasePath()) {
    if (!loc || !loc.includes('.hot.')) return loc;

    let res = loc;
    for (const [hotPath, origPath] of this.hotMap.entries()) {
      const cleanHot = hotPath.replace(/^file:\/\//, '');
      const cleanOrig = origPath.replace(/^file:\/\//, '');
      if (res.includes(cleanHot)) {
        res = res.replace(cleanHot, cleanOrig);
        break;
      }
      const hotBase = path.basename(cleanHot);
      if (res.includes(hotBase)) {
        let origRel = cleanOrig;
        if (origRel.startsWith(projectRoot + path.sep)) origRel = origRel.slice(projectRoot.length + 1);
        res = res.replace(hotBase, origRel);
        break;
      }
    }

    res = res.replace(/\?[^:]*?(?=(?::\d+|$))/, '');
    if (!res.includes('.hot.')) return res;

    const hotMatch = res.match(/(?:storage[/\\]framework[/\\]hot[/\\]|^)([\w.-]+)\.[a-f0-9]{64}\.hot\.([a-z0-9]+)/);
    if (hotMatch) {
      const base = hotMatch[1];
      const ext = hotMatch[2];
      if (base.includes('__')) {
        const asPath = `${base.replace(/__/g, '/')}.${ext}`;
        if (existsSync(path.join(projectRoot, asPath))) {
          return res.replace(hotMatch[0], asPath);
        }
        if (existsSync(path.join(projectRoot, `${base}.${ext}`))) {
          return res.replace(hotMatch[0], `${base}.${ext}`);
        }
        return res.replace(hotMatch[0], asPath);
      }
      if (base.endsWith('Controller')) {
        return res.replace(hotMatch[0], `controllers/${base}.${ext}`);
      } else if (base.endsWith('Middleware')) {
        return res.replace(hotMatch[0], `middlewares/${base}.${ext}`);
      } else if (base.endsWith('Job')) {
        return res.replace(hotMatch[0], `jobs/${base}.${ext}`);
      }
      if (existsSync(path.join(projectRoot, `${base}.${ext}`))) {
        return res.replace(hotMatch[0], `${base}.${ext}`);
      }
      return res.replace(hotMatch[0], `models/${base}.${ext}`);
    }
    return res;
  }

  /**
   * import a module whose relative imports get rewritten with ?t=<mtime> cachebusts
   * @param {string} filePath - absolute path to the module to import
   * @param {object} [options={}] - import options
   * @returns {Promise<module>} the imported module
   */
  static async importWithMtimes(filePath, options = {}) {
    try {
      await fs.access(filePath);
    } catch {
      const importUrl = options.reload
        ? `${pathToFileURL(filePath).href}?t=${Date.now()}.${++this.#reloadNonce}`
        : pathToFileURL(filePath).href;
      return await import(importUrl);
    }

    const flightKey = options.reload ? `${filePath}::reload::${++this.#reloadNonce}` : filePath;
    const pending = this.#inFlight.get(flightKey);
    if (pending) return await pending;

    const promise = this.#doImportWithMtimes(filePath, options);
    this.#inFlight.set(flightKey, promise);
    try {
      return await promise;
    } finally {
      this.#inFlight.delete(flightKey);
    }
  }

  static async #doImportWithMtimes(filePath, options = {}) {
    const ext = path.extname(filePath);
    const base = path.basename(filePath, ext);

    let content = options.content;
    if (typeof content !== 'string') {
      try {
        content = await fs.readFile(filePath, 'utf8');
      } catch {
        return await import(pathToFileURL(filePath).href);
      }
    }

    content = await this.#rewriteImportsWithMtimes(content, filePath, Boolean(options.reload));

    const projectRoot = options.projectRoot || projectBasePath();
    let relPath = path.relative(projectRoot, filePath);
    if (relPath.startsWith('..')) {
      try {
        const realRoot = realpathSync(projectRoot);
        const realFile = realpathSync(filePath);
        relPath = path.relative(realRoot, realFile);
      } catch {}
    }
    let prefix = base;
    if (relPath && !relPath.startsWith('..') && !path.isAbsolute(relPath)) {
      const withoutExt = relPath.slice(0, relPath.length - ext.length);
      prefix = withoutExt.replace(/[/\\]+/g, '__');
    }

    const hash = hashContent(content);
    const hotDir = path.join(projectRoot, 'storage', 'framework', 'hot');
    await fs.mkdir(hotDir, { recursive: true });

    const tempFile = path.join(hotDir, `${prefix}.${hash}.hot${ext || '.js'}`);

    this.hotMap.set(tempFile, filePath);
    this.hotMap.set(pathToFileURL(tempFile).href, pathToFileURL(filePath).href);

    let tempExists = false;
    try {
      await fs.access(tempFile);
      tempExists = true;
    } catch {}

    if (!tempExists) {
      const escapedPrefix = prefix.replace(HOT_FILE_ESCAPE_RE, '\\$&');
      const staleRe = new RegExp(`^${escapedPrefix}\\.[a-f0-9]{64}\\.hot`);
      const files = await fs.readdir(hotDir);
      const cleanups = [];
      for (const f of files) {
        if (staleRe.test(f) && f !== path.basename(tempFile)) {
          const stalePath = path.join(hotDir, f);
          this.hotMap.delete(stalePath);
          this.hotMap.delete(pathToFileURL(stalePath).href);
          cleanups.push(fs.unlink(stalePath).catch(() => {}));
        }
      }
      await Promise.all(cleanups);
      const uniqueSuffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
      const writeTmp = `${tempFile}.tmp.${uniqueSuffix}`;
      await fs.writeFile(writeTmp, content, 'utf8');
      try {
        await fs.rename(writeTmp, tempFile);
      } catch (renameErr) {
        try {
          await fs.access(tempFile);
        } catch {
          throw renameErr;
        }
        await fs.unlink(writeTmp).catch(() => {});
      }
    }

    const importUrl = options.reload
      ? `${pathToFileURL(tempFile).href}?t=${Date.now()}.${++this.#reloadNonce}`
      : pathToFileURL(tempFile).href;

    return await import(importUrl);
  }

  /**
   * compute content hash with relative import mtimes
   * @param {string} filePath - absolute path to module
   * @returns {Promise<string|null>}
   */
  static async computeHash(filePath, options = {}) {
    const result = await this.#computeHashInternal(filePath, options);
    return result ? result.hash : null;
  }

  static async computeHashWithContent(filePath) {
    // reload callers reuse the read content for the import so one edit costs one read instead of two
    const result = await this.#computeHashInternal(filePath, { reload: true });
    return result || { hash: null, content: null };
  }

  static async #rewriteImportsWithMtimes(content, filePath, reload) {
    const importSpecs = Array.from(content.matchAll(RELATIVE_IMPORT_RE));
    if (importSpecs.length === 0) return content;
    const resolvedMap = new Map();
    await Promise.all(
      importSpecs.map(async ([, prefix, relPath]) => {
        if (!resolvedMap.has(relPath)) {
          const absolute = path.resolve(path.dirname(filePath), relPath);
          const mtime = await this.#statMtime(absolute, Boolean(reload));
          resolvedMap.set(relPath, mtime);
        }
      })
    );
    return content.replace(
      RELATIVE_IMPORT_RE,
      (match, prefix, relPath, suffix) => {
        const absolute = path.resolve(path.dirname(filePath), relPath);
        const mtime = resolvedMap.get(relPath);
        if (mtime === null || mtime === undefined) return `${prefix}${relPath}${suffix}`;
        return `${prefix}${pathToFileURL(absolute).href}?t=${mtime}${suffix}`;
      }
    );
  }

  static async #computeHashInternal(filePath, options = {}) {
    try {
      const content = await fs.readFile(filePath, 'utf8');
      const rewritten = await this.#rewriteImportsWithMtimes(content, filePath, Boolean(options.reload));
      return { hash: hashContent(rewritten), content };
    } catch {
      return null;
    }
  }

  /**
   * invalidate any cached stat for the given path so the next import picks up the new mtime
   * @param {string} absPath - absolute file path that changed
   */
  static invalidatePath(absPath) {
    ensureStatCache().delete(absPath);
  }
}