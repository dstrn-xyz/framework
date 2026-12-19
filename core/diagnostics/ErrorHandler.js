/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import { realpathSync } from 'fs';
import { homedir } from 'os';
import Config from '../support/Config.js';
import { resolveBasePath } from '../support/BasePath.js';
import { fileURLToPath } from 'url';
import DiagnosticError from './DiagnosticError.js';
import RequestContext from '../http/RequestContext.js';
import RequestTracker from './RequestTracker.js';
import ViewEngine from '../views/ViewEngine.js';
import Request from '../http/Request.js';
import Response from '../http/Response.js';
import { getDebugMeta, createDebugState } from '../support/RuntimeState.js';
import { getRequestCold, ensureRequestCold } from '../http/RequestState.js';
import { isAppDebugEnabled } from '../support/AppState.js';
import { normalizeDotName } from '../support/InternalHelpers.js';
import LruMap from '../support/LruMap.js';
import { cleanStack } from './StackCleaner.js';
import { getResponseCold, setResponseErrorHandled } from '../http/ResponseState.js';
import Logger, { SYM_WRITE_FORMATTED_ERROR } from './Logger.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const coreDir = path.resolve(__dirname, '..');

const FILESYSTEM_ROOTS = new Set([
  'Users', 'home', 'var', 'private', 'srv', 'opt', 'etc', 'usr', 'root',
  'tmp', 'mnt', 'media', 'data', 'Volumes', 'app', 'workspace', 'code', 'project'
]);

const PROJECT_DIRS = new Set([
  'storage', 'config', 'database', 'views', 'routes', 'controllers', 'models',
  'logs', 'public', 'lang', 'resources', 'bootstrap', 'middlewares', 'jobs',
  'services', 'tests', 'seeders', 'migrations', 'node_modules', 'tmp', 'app'
]);

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitTrailingProse(candidate) {
  const tokens = candidate.split(' ');
  for (let i = 1; i < tokens.length; i++) {
    if (/[/\\.]/.test(tokens[i])) continue;
    const rest = tokens.slice(i).join(' ');
    if (/[/\\.]/.test(rest)) continue;
    return { path: tokens.slice(0, i).join(' '), rest: ` ${rest}` };
  }
  return { path: candidate, rest: '' };
}

export default class ErrorHandler {
  #fallbackViews;
  #viewSourceCache;
  #pathBases = null;

  /**
   * @param {App} app - the application instance
   */
  constructor(app) {
    this.app = app;
    this.coreErrorPath = path.join(coreDir, 'errors');
    this.errorPatterns = this.#buildErrorPatterns();
    this.#fallbackViews = null;
    this.#viewSourceCache = new LruMap(100);
  }

  #buildErrorPatterns() {
    return [
      { pattern: /Unexpected reserved word/, tip: 'check for missing async keyword before method definitions' },
      { pattern: /Unexpected token '}'/, tip: 'check for missing closing brackets or parentheses' },
      { pattern: /Unexpected token '{'/, tip: 'check for missing opening brackets or syntax before this line' },
      { pattern: /Cannot read propert(y|ies) of (undefined|null)/, tip: 'verify object exists before accessing properties' },
      { pattern: /is not a function/, tip: 'verify the method exists and is properly imported' },
      { pattern: /Cannot find module/, tip: 'check import path and ensure file exists' },
      { pattern: /Unexpected identifier/, tip: 'check for missing commas, semicolons, or keywords' },
      { pattern: /Missing initializer in const declaration/, tip: 'const variables must be initialized with a value' },
      { pattern: /Unexpected end of input/, tip: 'check for unclosed brackets, braces, or parentheses' },
      { pattern: /await is only valid in async/, tip: 'add async keyword to the function declaration' },
      { pattern: /Cannot use import statement outside a module/, tip: 'ensure file uses ES modules or check package.json type field' },
      { pattern: /ENOENT: no such file or directory/, tip: 'verify file path exists and is accessible' },
      { pattern: /EADDRINUSE/, tip: 'port is already in use, stop other processes or use a different port' },
      { pattern: /ER_NO_SUCH_TABLE|Table '.*' doesn't exist|relation ".*" does not exist|42P01|no such table:/i, tip: 'run migrations to create the database table' },
      { pattern: /ER_BAD_FIELD_ERROR|Unknown column|column ".*" does not exist|42703|no such column:/i, tip: 'column does not exist in table, check schema or migration' },
      { pattern: /ER_DUP_ENTRY|Duplicate entry|duplicate key value violates unique constraint|23505|UNIQUE constraint failed|SQLITE_CONSTRAINT_UNIQUE/i, tip: 'duplicate value for unique constraint, check data or schema' },
      { pattern: /ER_NO_REFERENCED_ROW|a foreign key constraint fails.*REFERENCES|violates foreign key constraint|23503|FOREIGN KEY constraint failed|SQLITE_CONSTRAINT_FOREIGNKEY/i, tip: 'referenced parent row does not exist in foreign table' },
      { pattern: /ER_ROW_IS_REFERENCED|a foreign key constraint fails/i, tip: 'cannot delete or update parent row while dependent child records exist' },
      { pattern: /ER_BAD_NULL_ERROR|Column '.*' cannot be null|null value in column ".*" violates not null constraint|23502|NOT NULL constraint failed|SQLITE_CONSTRAINT_NOTNULL/i, tip: 'column cannot be null; provide a value or make it nullable in migration' },
      { pattern: /ER_NO_DEFAULT_FOR_FIELD|Field '.*' doesn't have a default value/i, tip: 'column has no default value; provide a value or define defaultTo() in migration' },
      { pattern: /ER_DATA_TOO_LONG|Data too long for column|value too long for type/i, tip: 'data exceeds maximum column length defined in schema' },
      { pattern: /ER_PARSE_ERROR|You have an error in your SQL syntax|syntax error at or near|42601|syntax error/i, tip: 'check SQL query syntax and bindings' },
      { pattern: /ECONNREFUSED.*(?:3306|5432)|ER_ACCESS_DENIED_ERROR|Access denied for user|password authentication failed|SQLITE_CANTOPEN/i, tip: 'verify database connection credentials in .env' }
    ];
  }

  #getTipForError(message) {
    if (!message) return null;
    for (const { pattern, tip } of this.errorPatterns) {
      if (pattern.test(message)) return tip;
    }
    return null;
  }

  #cleanStack(stack, err = null) {
    return cleanStack(stack, err, { app: this.app, viewSourceCache: this.#viewSourceCache });
  }

  #getViewEngine() {
    if (this.app?.views) return this.app.views;
    if (!this.#fallbackViews) {
      const viewsRoot = path.join(resolveBasePath([this.app?.basePath, Config.get('app.basePath')]), 'views');
      const isLocal = ['local', 'testing'].includes(this.app?.env || Config.get('app.env'));
      const isDebug = isLocal && Config.get('app.debug');
      const jsFiles = ['/js/dstrn.js'];
      if (isDebug) jsFiles.push('/js/debugbar.js');
      this.#fallbackViews = new ViewEngine(this.app, {
        viewsPath: viewsRoot,
        env: this.app?.env || Config.get('app.env') || 'production',
        css: ['/css/dstrn.css'],
        js: jsFiles,
        coreErrorsPath: this.coreErrorPath,
        logger: this.app?.logger
      });
    }
    return this.#fallbackViews;
  }

  /**
   * pre render every bundled error view so the first real error never pays compile cost
   * @returns {Promise<void>} resolves when pre rendering finishes, per code failures are swallowed
   */
  async boot() {
    const views = this.#getViewEngine();
    if (!views) return;
    const statusCodes = [400, 401, 403, 404, 405, 419, 429, 500, 502, 503, 504, 'debug'];
    for (const code of statusCodes) {
      try {
        await views.render(`errors.${code}`, { status: code, message: '', stack: '' });
      } catch (e) { }
    }
  }

  #wantsJson(req) {
    if (!req) return false;
    const accept = req.headers && (req.headers.accept || req.headers.Accept);
    const contentType = req.headers && (req.headers['content-type'] || req.headers['Content-Type']);
    if (accept && accept.includes('application/json')) return true;
    if (contentType && contentType.includes('application/json')) return true;
    if (accept && accept.includes('text/html')) return false;
    if (req.isAjax && !req.isSPA) return true;
    return false;
  }

  #extractFrames(err) {
    if (!err) return [];

    const candidates = [];
    if (err.callerStack) candidates.push(err.callerStack);
    if (err.stack && err.stack !== err.callerStack) candidates.push(err.stack);
    if (err.cause?.stack) candidates.push(err.cause.stack);
    if (candidates.length === 0) candidates.push(String(err));

    for (const raw of candidates) {
      const cleaned = this.#cleanStack(raw, err);
      if (cleaned.length > 0) return cleaned;
    }
    return [];
  }

  #extractDiagnosticLines(err, includeDiagnostic) {
    if (!includeDiagnostic || !err?.isDiagnostic) return null;
    const lines = DiagnosticError.render(err, this.#collectHidden());
    return lines?.length ? lines : null;
  }

  #parseDiagnosticEntries(diagnosticLines) {
    if (!diagnosticLines?.length) return [];
    const entries = [];
    for (const line of diagnosticLines) {
      const idx = line.indexOf(': ');
      if (idx === -1) continue;
      entries.push({
        label: line.slice(0, idx).trim(),
        value: line.slice(idx + 2)
      });
    }
    return entries;
  }

  #maxFrameFnWidth(frames) {
    let maxFn = 28;
    for (let i = 0; i < frames.length; i++) {
      const len = frames[i].fnName ? frames[i].fnName.length : 11;
      if (len > maxFn) maxFn = len;
    }
    return maxFn;
  }

  #formatFrameText(frames) {
    if (!frames.length) return '';
    const maxFn = this.#maxFrameFnWidth(frames);
    return frames.map(f => {
      const tag = `[${f.category}]`.padEnd(14);
      const name = f.fnName || '(anonymous)';
      const fn = name.padEnd(maxFn + 4);
      const loc = f.filePath + (f.lineNum ? ':' + f.lineNum : '');
      return `▸ ${tag} ${fn} ${loc}`;
    }).join('\n');
  }

  #buildStackText(err, frames, diagnosticLines) {
    const diagnosticText = diagnosticLines?.length ? diagnosticLines.join('\n') : '';
    const frameText = this.#formatFrameText(frames);
    if (diagnosticText && frameText) return `${diagnosticText}\n\n${frameText}`;
    if (diagnosticText) return diagnosticText;
    if (frameText) return frameText;
    return err?.stack || '';
  }

  #prepareError(err, includeDiagnostic) {
    return {
      frames: this.#extractFrames(err),
      diagnosticLines: this.#extractDiagnosticLines(err, includeDiagnostic),
      text: null
    };
  }

  #getStackText(err, prepared) {
    if (prepared.text === null) {
      prepared.text = this.#buildStackText(err, prepared.frames, prepared.diagnosticLines);
    }
    return prepared.text;
  }

  #getPathBases() {
    if (this.#pathBases) return this.#pathBases;
    const bases = new Set();
    for (const candidate of [this.app?.basePath, Config.get('app.basePath'), process.cwd(), homedir()]) {
      if (!candidate) continue;
      bases.add(candidate);
      try { bases.add(realpathSync(candidate)); } catch { }
    }
    this.#pathBases = [...bases]
      .map(base => base.replace(/[\\/]+$/, ''))
      .filter(Boolean)
      .sort((a, b) => b.length - a.length)
      .map(root => new RegExp(`${escapeRegExp(root)}(?:[/\\\\][^'"\`<>\\n]*)?`, 'g'));
    return this.#pathBases;
  }

  #sanitizeMessage(message, isDebug) {
    if (isDebug || !message) return message;
    let out = String(message);
    for (const pattern of this.#getPathBases()) {
      out = out.replace(pattern, (match) => {
        const { rest } = splitTrailingProse(match);
        return '[path]' + rest;
      });
    }

    out = out.replace(/(?<![A-Za-z0-9])[A-Za-z]:[\\/](?![\\/])[^'"`<>]+/g, (match) => {
      const { rest } = splitTrailingProse(match);
      return '[path]' + rest;
    });
    out = out.replace(/\\\\[^'"`<>]+(?:[\\/][^'"`<>]+)+/g, (match) => {
      const { rest } = splitTrailingProse(match);
      return '[path]' + rest;
    });

    out = out.replace(/\bfile:\/\/[^\s'"`<>]+/gi, (match) => {
      const { rest } = splitTrailingProse(match);
      return '[path]' + rest;
    });

    out = out.replace(/(^|[\s'"`(=:,\[])((?:\/[^/'"`<>]+)+\/?)/g, (match, prefix, p, offset, full) => {
      if (prefix === ':' && offset > 0 && /[A-Za-z0-9]/.test(full[offset - 1])) return match;
      const { path: candidate, rest } = splitTrailingProse(p);
      const trimmed = candidate.replace(/[.,;:!?]+$/, '');
      const segments = trimmed.split('/').map(segment => segment.trim()).filter(Boolean);
      const last = segments[segments.length - 1] || '';
      if (last.includes('.') || (segments.length >= 2 && FILESYSTEM_ROOTS.has(segments[0])) || segments.length >= 7
        || (segments.length >= 3 && segments.some(segment => PROJECT_DIRS.has(segment)))) {
        return prefix + '[path]' + candidate.slice(trimmed.length) + rest;
      }
      return match;
    });
  
    out = out.replace(/(^|[\s'"`(=:,\[])((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]*)/g, (match, prefix, p) => {
      const trimmed = p.replace(/[.,;:!?]+$/, '');
      const segments = trimmed.split('/').filter(Boolean);
      const named = segments.filter(segment => segment !== '.' && segment !== '..');
      const last = named[named.length - 1] || '';
      if (last.includes('.') || PROJECT_DIRS.has(named[0])) {
        return prefix + '[path]' + p.slice(trimmed.length);
      }
      return match;
    });

    out = out.replace(/(^|[\s'"`(=:,\[])~\/[^'"`<>]+/g, (match, prefix, offset, full) => {
      if (prefix === ':' && offset > 0 && /[A-Za-z0-9]/.test(full[offset - 1])) return match;
      const { rest } = splitTrailingProse(match.slice(prefix.length));
      return prefix + '[path]' + rest;
    });
    return out;
  }

  #buildViewData(status, err, request, isDebug, prepared = null) {
    const showDebug = isDebug && status !== 404;
    let stack = '';
    if (showDebug) {
      const resolved = prepared || this.#prepareError(err, true);
      stack = this.#getStackText(err, resolved);
    }
    const fallbackMsg = showDebug
      ? 'Error'
      : (status === 404 ? 'Not Found' : 'Server Error');
    const safeMessage = this.#sanitizeMessage(err?.message, showDebug);

    return {
      status,
      message: safeMessage || fallbackMsg,
      stack,
      error: err,
      requestId: request instanceof Request ? (getRequestCold(request)?.trackingId || null) : null
    };
  }

  #buildJsonPayload(status, err, prepared = null, req = null) {
    const isLocal = ['local', 'testing'].includes(this.app?.env || Config.get('app.env'));
    const debug = isLocal && Config.get('app.debug');
    const message = (!debug && status >= 500)
      ? 'Internal Server Error'
      : (this.#sanitizeMessage(err?.message, debug) || (status === 404 ? 'Not Found' : 'Internal Server Error'));
    const payload = { error: message, status };
    const trackingId = req instanceof Request ? getRequestCold(req)?.trackingId : null;
    if (trackingId) payload.id = trackingId;
    if (debug) {
      const resolved = prepared || this.#prepareError(err, true);
      const text = this.#getStackText(err, resolved);
      if (text) payload.stack = text;
    }
    return payload;
  }

  /**
   * render an error as json or html through the response, tracking it on the request
   * @param {number} status - http status code
   * @param {Error} err - error to render
   * @param {object} res - response object, framework response or raw transport response
   * @param {object} [req=null] - request, taken from the response or request context when omitted
   * @param {object} [prepared=null] - pre computed prepared error data, computed here when omitted
   * @returns {Promise<*>} result of the response or raw rendering path
   */
  renderError(status, err, res, req = null, prepared = null) {
    if (res && typeof res.status === 'function') {
      res.status(status);
    }
    const isResponse = res && typeof res.json === 'function';
    const request = req || res?.req || RequestContext.get();
    if (request) {
      if (request instanceof Request) ensureRequestCold(request).trackingError = err;
      RequestTracker.init(request, res, this.app, status >= 400);
    }

    if (isResponse) {
      return this.#renderErrorToResponse(status, err, res, request, prepared);
    }

    const rawResult = this.#renderErrorToRaw(status, err, res, request, prepared);
    if (request) {
      RequestTracker.complete(request, res, err, status);
    }
    return rawResult;
  }

  #tryRenderSyncView(views, viewTarget, viewData, reqObj = null) {
    const cacheKey = normalizeDotName(viewTarget);
    const cached = views.compiledCache?.get(cacheKey);
    if (cached?.isAsync) return null;
    try {
      return views.renderSync(viewTarget, viewData, reqObj);
    } catch (err) {
      if (err?.for === 'renderSync') return null;
      throw err;
    }
  }

  #renderErrorToResponse(status, err, res, req = null, prepared = null) {
    const request = req || res.req || RequestContext.get();
    try {
      if (this.#wantsJson(request)) {
        return res.status(status).json(this.#buildJsonPayload(status, err, prepared, request));
      }

      const isLocal = ['local', 'testing'].includes(this.app?.env || Config.get('app.env'));
      const isDebug = isLocal && Config.get('app.debug');
      const views = this.#getViewEngine();

      if (typeof res.type === 'function') res.type('text/html');
      else if (typeof res.set === 'function') res.set('Content-Type', 'text/html');

      const viewTarget = (isDebug && status !== 404) ? 'errors.debug' : `errors.${status}`;
      const viewData = this.#buildViewData(status, err, request, isDebug, prepared);

      if (views) {
        const syncHtml = this.#tryRenderSyncView(views, viewTarget, viewData, request);
        if (typeof syncHtml === 'string') {
          return res.status(status).send(syncHtml);
        }
        return views.render(viewTarget, viewData, request)
          .then(html => res.status(status).send(html))
          .catch(() => {
            try { res.status(status).send(`${status} Error`); } catch { }
          });
      }

      return res.status(status).send(`${status} Error`);
    } catch {
      if (!res.headersSent) {
        try {
          if (typeof res.status === 'function' && typeof res.send === 'function') {
            res.status(status).send(`${status} Error`);
          } else if (typeof res.end === 'function') {
            res.end(`${status} Error`);
          }
        } catch { }
      }
    }
  }

  #renderErrorToRaw(status, err, res, req = null, prepared = null) {
    const request = req || RequestContext.get();
    try {
      if (this.#wantsJson(request)) {
        const json = JSON.stringify(this.#buildJsonPayload(status, err, prepared, request));
        if (!res.headersSent) {
          res.writeHead(status, { 'Content-Type': 'application/json' });
        }
        return res.end(json);
      }

      const isLocal = ['local', 'testing'].includes(this.app?.env || Config.get('app.env'));
      const isDebug = isLocal && Config.get('app.debug');
      const views = this.#getViewEngine();

      const viewTarget = (isDebug && status !== 404) ? 'errors.debug' : `errors.${status}`;
      const viewData = this.#buildViewData(status, err, request, isDebug, prepared);

      if (views) {
        const syncHtml = this.#tryRenderSyncView(views, viewTarget, viewData, request);
        if (typeof syncHtml === 'string') {
          if (!res.headersSent) {
            res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
          }
          return res.end(syncHtml);
        }
        return views.render(viewTarget, viewData, request)
          .then(html => {
            if (!res.headersSent) {
              res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
            }
            res.end(html);
          })
          .catch(() => {
            if (!res.headersSent) {
              res.writeHead(status, { 'Content-Type': 'text/plain' });
            }
            res.end(`${status} Error`);
          });
      }

      if (!res.headersSent) {
        res.writeHead(status, { 'Content-Type': 'text/plain' });
      }
      return res.end(`${status} Error`);
    } catch {
      try {
        if (!res.headersSent && typeof res.end === 'function') {
          res.end(`${status} Error`);
        }
      } catch { }
    }
  }

  #formatAnsiDiagnostic(lines, c) {
    if (!lines?.length) return '';
    const rendered = lines.map(l => {
      const idx = l.indexOf(': ');
      if (idx === -1) return l;
      const label = l.slice(0, idx);
      const rest = l.slice(idx + 2).replace(/\r?\n/g, '\n      ');
      const vc = label.trim() === 'tip' ? c.content_d : c.content;
      return `${c.content_d}${label}:${c.reset} ${vc}${rest}${c.reset}`;
    }).join('\n');
    return `${rendered}\n`;
  }

  #formatAnsiFrames(frames, c) {
    if (!frames.length) return '';
    const maxFn = this.#maxFrameFnWidth(frames);
    const colors = {
      controller: c.yellow,
      middleware: c.blue,
      model: c.green,
      view: c.magenta,
      route: c.accent,
      job: c.cyan,
      command: c.cyan,
      config: c.orange,
      app: c.white
    };
    return frames.map(f => {
      const fc = colors[f.category] || c.white;
      const tag = `[${f.category}]`.padEnd(14);
      const name = (f.fnName || '(anonymous)').replace(/\r?\n/g, ' ');
      const fn = name.padEnd(maxFn + 4);
      const loc = (f.filePath + (f.lineNum ? ':' + f.lineNum : '')).replace(/\r?\n/g, ' ');
      return ` ${c.dim}▸${c.reset} ${fc}${tag}${c.reset} ${c.bright}${fn}${c.reset} ${c.dim}${loc}${c.reset}`;
    }).join('\n');
  }

  /**
   * format and log an error with classified stack trace and helpful tips
   * @param {Error} err - error object
   * @param {string} [prefix=''] - optional prefix for the banner
   * @param {object} [prepared=null] - pre-computed prepared error data, computed here when omitted
   * @returns {void}
   */
  formatAndLog(err, prefix = '', prepared = null) {
    if (this.app?.env === 'testing') return;
    const isLocal = this.app?.env === 'local';
    const resolved = prepared || this.#prepareError(err, isLocal);

    const logger = this.app?.logger;
    const c = {
      reset: '', bright: '', dim: '', red: '', green: '', yellow: '', blue: '',
      magenta: '', cyan: '', white: '', orange: '', accent: '', content: '', content_d: '',
      ...logger?.colors
    };

    const prefixText = prefix ? `${String(prefix).replace(/\r?\n/g, '\n    ')} ` : '';
    const rawMsg = err?.message || String(err || 'Unknown error');
    const safeMsg = String(rawMsg).replace(/\r?\n/g, '\n    ');
    const banner = `${prefixText}${c.red}${safeMsg}${c.reset}\n`;
    const filePrefixText = prefix ? `${String(prefix).replace(/\r?\n/g, '\\n')} ` : '';
    const fileSafeMsg = String(rawMsg).replace(/\r?\n/g, '\\n');
    const fileBanner = `${filePrefixText}${c.red}${fileSafeMsg}${c.reset}\n`;

    const tip = isLocal ? this.#getTipForError(rawMsg) : null;
    const showStandaloneTip = isLocal && (!err?.isDiagnostic || !err.tip) && tip;
    const tipLine = showStandaloneTip ? `    ${c.content_d}tip:${c.reset} ${c.content_d}${tip}${c.reset}\n` : '';

    const diagnosticBlock = isLocal ? this.#formatAnsiDiagnostic(resolved.diagnosticLines, c) : '';
    const frameLines = this.#formatAnsiFrames(resolved.frames, c);
    const formatted = (banner + diagnosticBlock + tipLine + frameLines).replace(/\n+$/, '');
    const fileFormatted = (fileBanner + diagnosticBlock + tipLine + frameLines).replace(/\n+$/, '');

    if (!(logger instanceof Logger ? logger[SYM_WRITE_FORMATTED_ERROR](formatted, fileFormatted) : false)) {
      logger?.error?.(formatted);
    }
  }

  #collectHidden() {
    const app = this.app;
    const out = [];
    if (!app?.models) return out;
    try {
      for (const name of Object.keys(app.models)) {
        const ModelClass = app.models[name];
        const h = ModelClass && ModelClass.hidden;
        if (Array.isArray(h)) for (const k of h) out.push(k);
      }
    } catch { }
    return out;
  }

  /**
   * handle an error: log it and render the error page
   * @param {Error} err - error object
   * @param {http.IncomingMessage} req - http request
   * @param {http.ServerResponse} res - http response
   */
  handle(err, req, res) {
    if (!res) return;
    if (res instanceof Response) {
      if (getResponseCold(res)?.errorHandled) return;
      setResponseErrorHandled(res, true);
    }
    if (req) {
      RequestTracker.init(req, res, this.app, true);
    }
    const status = err?.status || 500;
    const isLocal = ['local', 'testing'].includes(this.app?.env || Config.get('app.env'));
    const prepared = this.#prepareError(err, isLocal);
    const debugState = req instanceof Request ? getRequestCold(req)?.debug : null;
    const debugMeta = debugState ? getDebugMeta(debugState) : null;
    if (debugMeta) debugMeta.skipLoggerPush = true;
    try {
      this.formatAndLog(err, '', prepared);
    } finally {
      if (debugMeta) debugMeta.skipLoggerPush = false;
    }
    this.#pushDebugError(status, err, req, prepared);
    this.renderError(status, err, res, req, prepared);
  }

  #pushDebugError(status, err, req, prepared = null) {
    if (!this.app || this.app.env !== 'local' || !isAppDebugEnabled(this.app)) return;
    if (!(req instanceof Request)) return;
    const reqCold = ensureRequestCold(req);
    if (!reqCold.debug) {
      reqCold.debug = createDebugState({ startMem: 0 });
    }
    if (status === 404) return;
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const ts = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const resolved = prepared || this.#prepareError(err, true);
    const diagnostics = this.#parseDiagnosticEntries(resolved.diagnosticLines);
    const entry = {
      level: 'error',
      msg: err?.message || String(err || 'Unknown error'),
      stack: this.#getStackText(err, resolved),
      frames: resolved.frames.map(f => ({
        category: f.category,
        fnName: f.fnName || '(anonymous)',
        filePath: f.filePath,
        lineNum: f.lineNum
      })),
      status,
      ts,
      source: 'server'
    };
    if (diagnostics.length > 0) entry.diagnostics = diagnostics;
    reqCold.debug.logs.push(entry);
  }
}