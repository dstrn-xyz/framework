/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import Request from './Request.js';
import Response from './Response.js';
import Config from '../support/Config.js';
import { resolveBasePath } from '../support/BasePath.js';
import LruMap from '../support/LruMap.js';
import QueryAdvisor from '../database/QueryAdvisor.js';
import { guessMime } from '../support/MimeTypes.js';
import {
  isAppDebugEnabled,
  isAppShieldEnabled,
  isAppBooted,
  getAppStaticAssets
} from '../support/AppState.js';
import { getRequestCold, ensureRequestCold, getRequestTransport } from './RequestState.js';
import { createDebugState } from '../support/RuntimeState.js';
import {
  SYM_CTX_MARKER,
  isCtxAbortedOrOversize
} from './HttpState.js';

import {
  isResponseSent,
  isResponseCompleted,
  isResponseEnded,
  setResponseInDispatch,
  getResponseCold,
  getRawResponse,
  markResponseSent,
  flushResponsePending,
  hasResponsePendingAction,
  acceptsGzipEncoding
} from './ResponseState.js';

const STATIC_REVALIDATE_TTL_MS = 250;
const STATIC_COMPRESSIBLE_MIME = new Set([
  'text/html', 'application/json', 'text/css', 'application/javascript',
  'image/svg+xml', 'application/xml', 'text/plain', 'text/javascript'
]);

function readRequestHeader(req, name) {
  if (!req) return undefined;
  if (typeof req.header === 'function') {
    const value = req.header(name);
    if (value !== undefined) return value;
  }
  const headers = req.headers;
  if (!headers) return undefined;
  if (headers[name] !== undefined) return headers[name];
  const capitalized = name.split('-').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join('-');
  return headers[capitalized];
}

class StaticAssetStage {
  #urlPath;
  #filePath;
  #cacheControl;
  #contentType;
  #cache;

  constructor(urlPath, filePath, cacheControl = 'no-cache', contentType = 'application/javascript') {
    this.#urlPath = urlPath;
    this.#filePath = filePath;
    this.#cacheControl = cacheControl;
    this.#contentType = contentType;
    this.#cache = null;
  }

  match(req) {
    const p = req.path || (req.url ? (req.url.indexOf('?') === -1 ? req.url : req.url.slice(0, req.url.indexOf('?'))) : '');
    return p === this.#urlPath;
  }

  async process(req, res) {
    // bytes are cached for the process lifetime because these stages only serve the core debugbar and shield scripts
    if (!this.#cache) {
      try {
        this.#cache = await fs.promises.readFile(this.#filePath);
      } catch (e) {
        this.#cache = null;
      }
    }
    if (this.#cache) {
      res.type(this.#contentType).set('Cache-Control', this.#cacheControl).send(this.#cache);
    } else {
      res.status(404).send('');
    }
    return true;
  }
}

function getPathname(req) {
  if (req.path) return req.path;
  const url = req.url;
  if (!url) return '';
  const q = url.indexOf('?');
  return q === -1 ? url : url.slice(0, q);
}

class ViewSourceStage {
  #app;
  #viewsRoot = null;

  constructor(app) {
    this.#app = app;
  }

  // frozen by the pipeline when its handler is created after boot; the lazy
  // call in process only covers direct stage use before that point
  resolveRoots() {
    if (this.#viewsRoot) return;
    this.#viewsRoot = this.#app.views?.viewsRoot || path.join(resolveBasePath([this.#app?.basePath, Config.get('app.basePath')]), 'views');
  }

  match(req) {
    if (this.#app.env !== 'local') return false;
    const p = getPathname(req);
    return p.startsWith('/views/') && p.endsWith('.d');
  }

  async process(req, res) {
    const p = getPathname(req);
    this.resolveRoots();
    const viewsRoot = this.#viewsRoot;
    const relativePath = p.replace(/^\/views\//, '');
    const filePath = path.resolve(viewsRoot, relativePath);
    const normalizedRoot = path.resolve(viewsRoot);
    if (!filePath.startsWith(normalizedRoot + path.sep) && filePath !== normalizedRoot) {
      res.status(404).send('');
      return true;
    }
    try {
      const content = await fs.promises.readFile(filePath, 'utf8');
      res.type('text/plain; charset=utf-8').set('Cache-Control', 'no-cache').send(content);
    } catch (e) {
      res.status(404).send('');
    }
    return true;
  }
}

class AdvisorStage {
  #app;

  constructor(app) {
    this.#app = app;
  }

  match(req) {
    // this stage writes and runs a migration from a request, the local plus debug gate in match is the per request safety gate
    if (this.#app.env !== 'local' || !isAppDebugEnabled(this.#app)) return false;
    const method = req.method ? req.method.toUpperCase() : 'GET';
    return method === 'POST' && getPathname(req) === '/_debugbar/advisor/apply';
  }

  async process(req, res) {
    try {
      const fetchSite = readRequestHeader(req, 'sec-fetch-site');
      if (fetchSite === 'cross-site' || fetchSite === 'same-site') {
        res.status(403).type('application/json').send(JSON.stringify({ error: 'forbidden' }));
        return true;
      }
      const contentType = String(readRequestHeader(req, 'content-type') || '').split(';')[0].trim().toLowerCase();
      if (contentType !== 'application/json') {
        res.status(415).type('application/json').send(JSON.stringify({ error: 'expected application/json body' }));
        return true;
      }

      let body = req.body;
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { body = {}; }
      }
      if (!body && typeof req.json === 'function') {
        body = await req.json();
      }

      const { table, columns, indexName } = body || {};
      if (!table || !Array.isArray(columns) || columns.length === 0) {
        res.status(400).type('application/json').send(JSON.stringify({ error: 'invalid table or columns' }));
        return true;
      }

      const safeTable = table.replace(/[^a-zA-Z0-9_]/g, '');
      const safeCols = columns.map(c => String(c).replace(/[^a-zA-Z0-9_]/g, '')).filter(Boolean);
      if (!safeTable || safeCols.length === 0) {
        res.status(400).type('application/json').send(JSON.stringify({ error: 'invalid table or columns' }));
        return true;
      }

      const safeIndexName = (indexName ? String(indexName).replace(/[^a-zA-Z0-9_]/g, '') : `idx_${safeTable}_${safeCols.join('_')}`).slice(0, 64);
      const migrationsDir = path.join(resolveBasePath([this.#app?.basePath, Config.get('app.basePath')]), 'database', 'migrations');
      await fs.promises.mkdir(migrationsDir, { recursive: true });

      const prefix = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const fileName = `${prefix}_add_idx_${safeTable}_${safeCols.join('_')}.js`;
      const filePath = path.join(migrationsDir, fileName);

      const migrationCode = QueryAdvisor.generateMigrationCode({
        table: safeTable,
        columns: safeCols,
        indexName: safeIndexName
      });

      await fs.promises.writeFile(filePath, migrationCode, 'utf8');

      const { default: MigrationRunner } = await import('../database/MigrationRunner.js');
      await MigrationRunner.migrate(migrationsDir, this.#app.db);

      QueryAdvisor.clearTableCache(safeTable);

      res.status(200).type('application/json').send(JSON.stringify({
        success: true,
        migration: fileName,
        table: safeTable,
        columns: safeCols,
        indexName: safeIndexName
      }));
    } catch (err) {
      res.status(500).type('application/json').send(JSON.stringify({
        success: false,
        error: err.message
      }));
    }
    return true;
  }
}

class StaticFileStage {
  #app;
  #shadowRoot = null;
  #staticRoot = null;
  #realRootCache = new Map();
  #negativeCache = new LruMap(500);
  #cache;
  #maxBytes;
  #maxTotalBytes;
  #currentBytes;

  constructor(app) {
    this.#app = app;
    const maxFiles = Config.get('app.staticFileCache.maxFiles', 100);
    const maxBytes = Config.get('app.staticFileCache.maxSize', 1024 * 1024);
    const maxTotalBytes = Config.get('app.staticFileCache.maxTotalBytes', 32 * 1024 * 1024);
    this.#cache = new LruMap(maxFiles);
    this.#maxBytes = maxBytes;
    this.#maxTotalBytes = maxTotalBytes;
    this.#currentBytes = 0;
  }

  // frozen by the pipeline when its handler is created after boot; the lazy
  // call in #resolveCandidate only covers direct stage use before that point
  resolveRoots() {
    if (!this.#shadowRoot) {
      this.#shadowRoot = this.#app?.shadowPublicPath || path.join(resolveBasePath([this.#app?.basePath, Config.get('app.basePath')]), 'storage', 'framework', 'public');
    }
    if (this.#staticRoot === null) {
      const root = getAppStaticAssets(this.#app)?.root;
      this.#staticRoot = root ? path.resolve(root) : '';
    }
  }

  #deleteFromCache(key) {
    const entry = this.#cache.get(key);
    if (entry) {
      this.#currentBytes -= entry.size || 0;
      this.#cache.delete(key);
    }
  }

  #addToCache(key, value) {
    if (value.size > this.#maxTotalBytes) return;
    const existing = this.#cache.get(key);
    if (existing) {
      this.#currentBytes -= existing.size || 0;
    } else if (this.#cache.size >= this.#cache.maxSize) {
      const oldestKey = this.#cache.oldestKey;
      if (oldestKey) this.#deleteFromCache(oldestKey);
    }
    while (this.#cache.size > 0 && this.#currentBytes + value.size > this.#maxTotalBytes) {
      const oldestKey = this.#cache.oldestKey;
      if (!oldestKey) break;
      this.#deleteFromCache(oldestKey);
    }
    this.#currentBytes += value.size || 0;
    this.#cache.set(key, value);
  }

  #getStaticRoot() {
    if (this.#staticRoot !== null) return this.#staticRoot || null;
    const root = getAppStaticAssets(this.#app)?.root;
    return root ? path.resolve(root) : null;
  }

  #candidateFiles(relativePath) {
    this.resolveRoots();
    const isProd = this.#app.env === 'production';
    const isFrameworkAsset = relativePath === 'css/dstrn.css' || relativePath === 'js/dstrn.js' || relativePath.startsWith('font/');
    const candidates = [];
    const seen = new Set();
    const addCandidate = (root) => {
      if (!root) return;
      const file = path.resolve(root, relativePath);
      const contained = (file.startsWith(root + path.sep) || file === root) && !path.basename(file).startsWith('.');
      if (!contained || seen.has(file)) return;
      seen.add(file);
      candidates.push({ file, root });
    };
    // shadow copies win only in production or for framework assets, elsewhere the user static root is tried first so edits serve immediately
    if (isProd || isFrameworkAsset) addCandidate(this.#shadowRoot);
    addCandidate(this.#getStaticRoot());
    addCandidate(this.#shadowRoot);
    return candidates;
  }

  async #realRoot(root) {
    const now = Date.now();
    const cached = this.#realRootCache.get(root);
    if (cached && now - cached.ts < STATIC_REVALIDATE_TTL_MS) return cached.real;
    let real = null;
    try { real = await fs.promises.realpath(root); } catch { }
    this.#realRootCache.set(root, { real, ts: now });
    return real;
  }

  async #trustedStorageReal(file, root) {
    const linkPath = path.join(root, 'storage');
    if (!file.startsWith(linkPath + path.sep)) return null;
    let linkStats;
    try { linkStats = await fs.promises.lstat(linkPath); } catch { return null; }
    if (!linkStats.isSymbolicLink()) return null;
    const base = resolveBasePath([this.#app?.basePath, Config.get('app.basePath')]);
    const configuredRoot = Config.get('storage.disks.public.root');
    const expected = configuredRoot && typeof configuredRoot === 'string' && configuredRoot.trim()
      ? (path.isAbsolute(configuredRoot) ? configuredRoot : path.resolve(base, configuredRoot))
      : path.resolve(base, 'storage', 'public');
    let realLink;
    try { realLink = await fs.promises.realpath(linkPath); } catch { return null; }
    const realExpected = await this.#realRoot(expected);
    if (!realLink || !realExpected || realLink !== realExpected) return null;
    return realLink;
  }

  async #isContainedReal(file, root) {
    const realRoot = await this.#realRoot(root);
    if (!realRoot) return false;
    let realFile;
    try { realFile = await fs.promises.realpath(file); } catch { return false; }
    if (realFile === realRoot || realFile.startsWith(realRoot + path.sep)) return true;
    const trustedStorage = await this.#trustedStorageReal(file, root);
    return Boolean(trustedStorage && (realFile === trustedStorage || realFile.startsWith(trustedStorage + path.sep)));
  }

  async #resolveCandidate(relativePath) {
    if (!relativePath) return null;
    if (relativePath.split(/[\\/]/).some(s => s.startsWith('.'))) return null;

    for (const candidate of this.#candidateFiles(relativePath)) {
      try {
        const stats = await fs.promises.stat(candidate.file);
        if (!stats.isFile()) continue;
        if (!(await this.#isContainedReal(candidate.file, candidate.root))) continue;
        return { file: candidate.file, stats };
      } catch (err) {
        if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
      }
    }

    return null;
  }

  static #matchesEtag(header, etag) {
    if (!header || !etag) return false;
    if (header === '*' || etag === header) return true;
    const cleanEtag = etag.startsWith('W/') ? etag.slice(2) : etag;
    const tokens = header.split(',');
    for (let i = 0; i < tokens.length; i++) {
      let t = tokens[i].trim();
      if (t === '*' || t === etag) return true;
      if (t.startsWith('W/')) t = t.slice(2);
      if (t === cleanEtag || t === etag) return true;
    }
    return false;
  }

  matchPath(request, staticAssets = getAppStaticAssets(this.#app)) {
    if (!staticAssets || !staticAssets.enabled) return null;
    const method = request.method;
    if (method !== 'GET' && method !== 'HEAD') {
      const upper = method ? method.toUpperCase() : '';
      if (upper !== 'GET' && upper !== 'HEAD') return null;
    }
    let p = getPathname(request);
    if (!p || p === '/') return null;
    if (p.indexOf('%') !== -1) {
      try { p = decodeURIComponent(p); } catch { p = request.path || ''; }
      if (!p || p.indexOf('.') === -1) return null;
    } else if (p.indexOf('.') === -1) {
      // extensionless paths always reach the router, so a static file without an extension is unreachable by design
      return null;
    }
    if (p.charCodeAt(0) === 46 || p.indexOf('/.') !== -1) return null;
    return p.startsWith('/') ? p.slice(1) : p;
  }

  #buildEtag(stats) {
    return `W/"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`;
  }

  #handleFilePermissionError(err, filePath, response) {
    if (err.code === 'EACCES' || err.code === 'EPERM') {
      this.#app.logger?.error?.(`static file permission error for ${filePath}: ${err.message}`);
      if (!response.headersSent) {
        if (typeof response.status === 'function') response.status(500);
        response.send('');
      }
      return true;
    }
    return false;
  }

  async #serveCached(staticFile, initialStats, response, cacheControl, reqEtag, request) {
    const cached = this.#cache.get(staticFile);
    if (!cached) return null;

    let stats = initialStats;
    if (!stats) {
      try {
        stats = await fs.promises.stat(staticFile);
      } catch (err) {
        this.#deleteFromCache(staticFile);
        if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false;
        if (this.#handleFilePermissionError(err, staticFile, response)) return true;
        throw err;
      }
    }

    // cache validity is mtime plus size only, a same size edit inside one mtime tick serves stale bytes until the next touch
    if (!stats.isFile() || stats.mtimeMs !== cached.mtimeMs || stats.size !== cached.size) {
      this.#deleteFromCache(staticFile);
      return null;
    }

    cached.lastStatAt = Date.now();
    return this.#serveEntry(cached, request, response, cacheControl, reqEtag);
  }

  async #serveEntry(entry, request, response, cacheControl, reqEtag) {
    const mime = guessMime(entry.ext);
    const isHead = String(request?.method || '').toUpperCase() === 'HEAD';
    const wantGzip = acceptsGzipEncoding(readRequestHeader(request, 'accept-encoding'))
      && STATIC_COMPRESSIBLE_MIME.has(mime) && entry.size > 1400 && entry.content;

    if (StaticFileStage.#matchesEtag(reqEtag, entry.etag)) {
      response.set('ETag', entry.etag);
      response.set('Cache-Control', cacheControl);
      if (typeof response.status === 'function') response.status(304);
      response.send('');
      return true;
    }

    if (wantGzip) {
      if (!entry.gzip) {
        try {
          entry.gzip = await new Promise((resolve, reject) => {
            zlib.gzip(entry.content, (err, compressed) => err ? reject(err) : resolve(compressed));
          });
          entry.gzipEtag = entry.etag.replace(/"$/, '-gzip"');
        } catch {
          entry.gzip = null;
        }
      }
      if (entry.gzip) {
        if (entry.gzipEtag && StaticFileStage.#matchesEtag(reqEtag, entry.gzipEtag)) {
          response.set('ETag', entry.gzipEtag);
          response.set('Cache-Control', cacheControl);
          if (typeof response.status === 'function') response.status(304);
          response.send('');
          return true;
        }
        response.type(mime);
        response.set('ETag', entry.gzipEtag);
        response.set('Cache-Control', cacheControl);
        response.set('Vary', 'Accept-Encoding');
        response.set('Content-Encoding', 'gzip');
        response.set('Content-Length', String(entry.gzip.length));
        response.send(isHead ? '' : entry.gzip);
        return true;
      }
    }

    response.type(mime);
    response.set('ETag', entry.etag);
    response.set('Cache-Control', cacheControl);
    response.set('Content-Length', String(entry.size));
    response.send(isHead ? '' : entry.content);
    return true;
  }

  async #tryServeFreshCache(relativePath, request, response, cacheControl, reqEtag) {
    if (!relativePath) return null;
    if (relativePath.split(/[\\/]/).some(s => s.startsWith('.'))) return null;
    for (const candidate of this.#candidateFiles(relativePath)) {
      const entry = this.#cache.get(candidate.file);
      if (!entry) continue;
      if (Date.now() - entry.lastStatAt >= STATIC_REVALIDATE_TTL_MS) continue;
      return this.#serveEntry(entry, request, response, cacheControl, reqEtag);
    }
    return null;
  }

  async process(request, response, relativePath) {
    const isFrameworkAsset = relativePath === 'css/dstrn.css' || relativePath === 'js/dstrn.js' || (typeof relativePath === 'string' && relativePath.startsWith('font/'));
    const cacheControl = this.#app.env === 'local'
      ? 'no-cache, no-store, must-revalidate'
      : (isFrameworkAsset ? 'public, max-age=31536000, immutable' : 'public, max-age=3600, must-revalidate');
    const reqEtag = request.headers ? (request.headers['if-none-match'] || request.headers['If-None-Match']) : null;

    if (this.#app.env === 'production' && !getRequestCold(request)?.staticFile) {
      const freshResult = await this.#tryServeFreshCache(relativePath, request, response, cacheControl, reqEtag);
      if (freshResult !== null) return freshResult;
    }

    let staticFile = getRequestCold(request)?.staticFile;
    let initialStats = null;

    if (!staticFile) {
      const negativeSince = this.#negativeCache.get(relativePath);
      if (negativeSince !== undefined) {
        if (Date.now() - negativeSince < STATIC_REVALIDATE_TTL_MS) return false;
        this.#negativeCache.delete(relativePath);
      }
      try {
        const resolved = await this.#resolveCandidate(relativePath);
        if (!resolved) {
          this.#negativeCache.set(relativePath, Date.now());
          return false;
        }
        this.#negativeCache.delete(relativePath);
        staticFile = resolved.file;
        initialStats = resolved.stats;
        // delay allocating request cold object until an actual static file exists
        const reqCold = ensureRequestCold(request);
        if (reqCold) reqCold.staticFile = staticFile;
      } catch (err) {
        if (this.#handleFilePermissionError(err, relativePath, response)) return true;
        throw err;
      }
    }

    const cachedResult = await this.#serveCached(staticFile, initialStats, response, cacheControl, reqEtag, request);
    if (cachedResult !== null) return cachedResult;

    try {
      const stats = initialStats || await fs.promises.stat(staticFile);
      if (!stats.isFile()) return false;
      const ext = path.extname(staticFile).slice(1);
      const etag = this.#buildEtag(stats);

      if (StaticFileStage.#matchesEtag(reqEtag, etag)) {
        response.set('ETag', etag);
        response.set('Cache-Control', cacheControl);
        if (typeof response.status === 'function') response.status(304);
        response.send('');
        return true;
      }

      response.type(guessMime(ext));
      response.set('ETag', etag);
      response.set('Cache-Control', cacheControl);
      response.set('Content-Length', String(stats.size));

      if (stats.size <= this.#maxBytes) {
        try {
          const content = await fs.promises.readFile(staticFile);
          const entry = { content, ext, mtimeMs: stats.mtimeMs, size: stats.size, etag, lastStatAt: Date.now(), gzip: null, gzipEtag: null };
          this.#addToCache(staticFile, entry);
          return this.#serveEntry(entry, request, response, cacheControl, reqEtag);
        } catch (readErr) {
          if (readErr.code === 'ENOENT') return false;
          this.#app.logger?.error?.(`error reading static file ${staticFile}: ${readErr.message}`);
          if (!response.headersSent) {
            if (typeof response.status === 'function') response.status(500);
            response.send('');
          } else {
            response.send('');
          }
          return true;
        }
      }

      if (request.method === 'HEAD') {
        response.send('');
        return true;
      }

      if (typeof response.stream === 'function') {
        const stream = fs.createReadStream(staticFile);
        return new Promise((resolve) => {
          let streamFailed = false;
          stream.on('error', (streamErr) => {
            streamFailed = true;
            this.#app.logger?.error?.(`error streaming static file ${staticFile}: ${streamErr.message}`);
            stream.destroy();
            resolve(true);
          });
          response.stream(async (write, close) => {
            try {
              for await (const chunk of stream) {
                await write(chunk);
              }
              if (typeof close === 'function') await close();
              resolve(true);
            } catch (streamErr) {
              if (typeof close === 'function') {
                try { await close(); } catch { }
              }
              if (!streamFailed) {
                this.#app.logger?.error?.(`error streaming static file ${staticFile}: ${streamErr.message}`);
              }
              resolve(true);
            } finally {
              stream.destroy();
            }
          });
        });
      }

      const content = await fs.promises.readFile(staticFile);
      response.send(content);
      return true;
    } catch (err) {
      if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false;
      if (this.#handleFilePermissionError(err, staticFile, response)) return true;
      throw err;
    }
  }
}

/**
 * processes incoming requests through a series of specialized stages
 * handles request setup, dispatching, and route settlement
 */
export default class RequestPipeline {
  static #defaultCoreDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

  #app;
  #coreDir;
  #assetStages;
  #staticStage;
  #staticAssets;
  #debugEnabled;
  #handlerFn;

  /**
   * @param {App|null} [app=null]
   * @param {object} [options={}]
   * @param {string} [options.coreDir]
   */
  constructor(app = null, options = {}) {
    this.#app = app;
    this.#coreDir = options.coreDir || RequestPipeline.#defaultCoreDir;
    this.#assetStages = [];
    this.#staticStage = new StaticFileStage(app);
    this.#staticAssets = null;
    this.#debugEnabled = false;
    this.#handlerFn = null;
    this.initAssetStages();
  }

  initAssetStages() {
    this.#assetStages = [];
    const debugEnabled = isAppDebugEnabled(this.#app);
    const shieldEnabled = isAppShieldEnabled(this.#app);
    this.#staticAssets = getAppStaticAssets(this.#app);
    this.#debugEnabled = debugEnabled;
    if (debugEnabled) {
      this.#assetStages.push(new StaticAssetStage('/js/debugbar.js', path.join(this.#coreDir, 'js', 'debugbar.js'), 'no-cache'));
    }
    if (shieldEnabled) {
      this.#assetStages.push(new StaticAssetStage('/js/shield.js', path.join(this.#coreDir, 'js', 'shield.js'), 'public, max-age=86400'));
    }
    if (this.#app.env === 'local') {
      this.#assetStages.push(new ViewSourceStage(this.#app));
    }
    if (debugEnabled && this.#app.env === 'local') {
      this.#assetStages.push(new AdvisorStage(this.#app));
    }
  }

  /**
   * returns the http request handler function for use with http.createserver
   * @returns {Function} async (req, res) handler
   */
  handler() {
    if (this.#handlerFn) return this.#handlerFn;
    // the handler is created after boot completes, so freeze stage roots
    // here instead of on first request; per-request processing then never
    // re-resolves configuration and later mutations cannot drift the roots
    for (const stage of [this.#staticStage, ...this.#assetStages]) {
      if (typeof stage.resolveRoots === 'function') stage.resolveRoots();
    }
    const self = this;
    const app = this.#app;
    this.#handlerFn = function dframework_handler(req, res) {
      if (isAppBooted(app)) return self.handleNodeReq(req, res);
      return app.boot().then(() => self.handleNodeReq(req, res)).catch(err => self.#safeHandleError(app, err, req, null, res));
    };
    return this.#handlerFn;
  }

  /**
   * handle a node style (req, res) http request
   * @param {http.IncomingMessage} req
   * @param {http.ServerResponse} res
   */
  handleNodeReq(req, res) {
    const request = new Request(req, this.#app);
    const response = new Response(res, this.#app, request);
    return this.#runPipeline(request, response, res);
  }

  /**
   * unified request dispatch for both native and node transports
   * @param {Request} request
   * @param {Response} response
   */
  dispatch(request, response) {
    return this.#runPipeline(request, response, null);
  }

  #runPipeline(request, response, rawNodeRes = null) {
    const app = this.#app;
    setResponseInDispatch(response, true);

    try {
      const stages = this.#assetStages;
      for (let i = 0; i < stages.length; i++) {
        const stage = stages[i];
        if (!stage.match(request)) continue;
        const stageResult = stage.process(request, response);
        if (stageResult instanceof Promise) {
          return stageResult.then(handled => {
            if (!handled) return this.#dispatchRoute(app, request, response);
          }).catch(err => this.#safeHandleError(app, err, request, response, rawNodeRes));
        }
        // sync stage contract is false or undefined to fall through, anything else means the stage owned the response
        if (stageResult === false || stageResult === undefined) {
          return this.#dispatchRoute(app, request, response);
        }
        return stageResult;
      }

      const staticAssets = this.#staticAssets;
      if (staticAssets && staticAssets.enabled) {
        const staticRelPath = this.#staticStage.matchPath(request, staticAssets);
        if (staticRelPath) {
          return this.#staticStage.process(request, response, staticRelPath).then(handled => {
            if (!handled) return this.#dispatchRoute(app, request, response);
          }).catch(err => this.#safeHandleError(app, err, request, response, rawNodeRes));
        }
      }

      return this.#dispatchRoute(app, request, response);
    } catch (err) {
      setResponseInDispatch(response, false);
      this.#safeHandleError(app, err, request, response, rawNodeRes);
    }
  }

  /**
   * execute the request pipeline
   * @param {Request} request - request object
   * @param {Response} response - response object
   * @returns {Promise<void>|void}
   */
  execute(request, response) {
    return this.#runPipeline(request, response, null);
  }

  #dispatchRoute(app, request, response) {
    if (this.#debugEnabled) {
      const reqCold = ensureRequestCold(request);
      if (reqCold && !reqCold.debug) {
        reqCold.debug = createDebugState();
      }
    }
    return this.settleRoute(app.router.route(request, response), request, response);
  }

  static #finalizeSentResponse(response) {
    setResponseInDispatch(response, false);
    if (isResponseSent(response) && !isResponseCompleted(response) && !getResponseCold(response)?.streaming) {
      markResponseSent(response);
    }
  }

  /**
   * settle a route result, rendering 404 if no match and response not sent
   * @param {boolean|Promise|undefined} matched - route match result
   * @param {Request} request
   * @param {Response} response
   */
  settleRoute(matched, request, response) {
    // queued response actions flush before the not found decision, so a handler that queued work without awaiting it still settles first
    const pending = flushResponsePending(response);
    if (pending && typeof pending.then === 'function') {
      return pending
        .then(() => this.#finishRoute(matched, request, response))
        .catch((err) => this.#safeHandleError(this.#app, err, request, response));
    }
    return this.#finishRoute(matched, request, response);
  }

  #finishRoute(m, request, response) {
    const app = this.#app;
    if (m === true) {
      RequestPipeline.#finalizeSentResponse(response);
      return m;
    }
    if (m && typeof m.then === 'function') {
      return m
        .then(res => {
          setResponseInDispatch(response, false);
          if (!res && !isResponseSent(response) && !hasResponsePendingAction(response)) {
            app.errorHandler.renderError(404, { message: 'Not Found' }, response);
          }
          return res;
        })
        .catch(err => {
          setResponseInDispatch(response, false);
          return this.#safeHandleError(app, err, request, response);
        });
    }
    if (isResponseSent(response)) {
      RequestPipeline.#finalizeSentResponse(response);
      return m;
    }
    setResponseInDispatch(response, false);
    if (!m && !response.writableEnded && !isResponseEnded(response)) {
      app.errorHandler.renderError(404, { message: 'Not Found' }, response);
    }
    return m;
  }

  #safeHandleError(app, err, request, response, rawRes = null) {
    const targetRes = response || rawRes;
    try {
      if (app?.errorHandler?.handle && targetRes) {
        app.errorHandler.handle(err, request, targetRes);
      } else {
        this.#fallbackError(response, rawRes);
      }
    } catch {
      this.#fallbackError(response, rawRes);
    }
  }

  #fallbackError(response, rawRes = null) {
    try {
      if (response?.headersSent) return;
      if (response && typeof response.status === 'function' && typeof response.send === 'function') {
        response.status(500).send('500 internal server error');
        return;
      }
      const raw = getRawResponse(response) || rawRes;
      if (raw && !raw.headersSent) {
        if (typeof raw.writeHead === 'function') {
          raw.writeHead(500, { 'Content-Type': 'text/plain' });
          raw.end('500 internal server error');
        } else if (typeof raw.writeStatus === 'function') {
          const ctx = getRequestTransport(response?.req);
          if (!ctx || !ctx[SYM_CTX_MARKER] || !isCtxAbortedOrOversize(ctx)) {
            raw.writeStatus('500');
            raw.end('500 internal server error');
          }
        } else if (typeof raw.send === 'function') {
          raw.send('500 Internal Server Error', { 'Content-Type': 'text/plain' }, '500 internal server error');
        }
      }
    } catch { }
  }
}