/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import vm from 'node:vm';
import Helpers, { t, ruby, SYM_TRANSLATE_SYNC } from '../support/Helpers.js';
import { escapeHtml, escapeJs, safeUrl, attr } from '../support/Escape.js';
import Config from '../support/Config.js';
import RequestContext from '../http/RequestContext.js';
import ShieldGuard from '../http/ShieldGuard.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import Locale from '../support/Locale.js';
import Paginator from '../database/Paginator.js';
import { normalizeDotName, signContent } from '../support/InternalHelpers.js';
import { projectBasePath } from '../support/BasePath.js';
import { isRequestCsrfEnabled } from '../http/RequestState.js';
import { parseCompiledViewMeta } from './ViewAnalyzer.js';

const SYM_VIEW_META = Symbol('viewMeta');
const EMPTY_VIEW_META = Object.freeze({ req: null, csrf: true });

export function getViewMeta(context) {
  return (context && context[SYM_VIEW_META]) || EMPTY_VIEW_META;
}

const AsyncFunction = Object.getPrototypeOf(async function () { }).constructor;

const translateSync = Helpers[SYM_TRANSLATE_SYNC];

let _helpersBase = null;
function getHelpersBase() {
  if (!_helpersBase) {
    _helpersBase = Object.assign(Object.create(null), Helpers);
    delete _helpersBase.app;
    delete _helpersBase.Job;
    delete _helpersBase.Mail;
    delete _helpersBase.Socket;
    delete _helpersBase.Tracker;
    delete _helpersBase[SYM_TRANSLATE_SYNC];
    _helpersBase.safeUrl = safeUrl;
    _helpersBase.attr = attr;
  }
  return _helpersBase;
}

const DANGEROUS_KEYS = ['__proto__', 'prototype', 'constructor', 'global', 'globalThis', 'process', 'require'];
const DANGEROUS_KEY_SET = new Set(DANGEROUS_KEYS);
const REQ_BLACKLIST = new Set(['app', 'db', 'res', 'socket', 'connection', 'session', 'cookies']);
const hasOwn = Object.prototype.hasOwnProperty;

function sanitizeConfigValue(val) {
  if (val === null || val === undefined || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(sanitizeConfigValue);
  const res = {};
  for (const k in val) {
    if (!hasOwn.call(val, k)) continue;
    const lowerK = k.toLowerCase();
    if (lowerK.includes('password') || lowerK.includes('pass') || lowerK.includes('database') || lowerK.includes('key') || lowerK.includes('secret')) {
      continue;
    }
    res[k] = sanitizeConfigValue(val[k]);
  }
  return res;
}

function isSensitiveConfigKey(key) {
  const k = (key || '').toLowerCase();
  return k.includes('password') || k.includes('pass') || k.includes('database') || k.includes('key') || k.includes('secret');
}

export function createSafeConfig() {
  const cache = new Map();
  return {
    get: (key, def = null) => {
      if (isSensitiveConfigKey(key)) return null;
      if (!Config.has(key)) {
        return typeof def === 'object' && def !== null ? sanitizeConfigValue(def) : def;
      }
      if (!cache.has(key)) {
        const val = Config.get(key);
        cache.set(key, typeof val === 'object' && val !== null ? sanitizeConfigValue(val) : val);
      }
      return cache.get(key);
    },
    has: (key) => {
      if (isSensitiveConfigKey(key)) return false;
      return Config.has(key);
    }
  };
}

export function buildStaticHead({ env = 'production', css = [], js = [], deferJs = [] } = {}) {
  const headContentArr = [];
  if (env === 'local') {
    headContentArr.push(`<script>window.__DF_ERR_BUF__=[];window.__DF_DEBUG__=true;window.onerror=function(msg,src,line,col,err){window.__DF_ERR_BUF__.push({level:'error',msg:String(msg),src:src,line:line,col:col,err:err,ts:new Date().toLocaleTimeString()})};window.onunhandledrejection=function(e){window.__DF_ERR_BUF__.push({level:'rejection',msg:String(e.reason),err:e.reason,ts:new Date().toLocaleTimeString()})};</script>`);
  }
  headContentArr.push(
    ...css.map(h => `<link rel="stylesheet" href="${escapeHtml(h)}">`),
    ...js.map(s => `<script src="${escapeHtml(s)}"></script>`),
    ...deferJs.map(s => `<script defer src="${escapeHtml(s)}"></script>`)
  );
  if (Config.get('app.shield')) {
    const v = Date.now().toString(36);
    headContentArr.push(`<script defer src="/js/shield.js?v=${v}"></script>`);
  }
  return headContentArr.length > 0 ? headContentArr.join('\n') + '\n' : '';
}

function validateDataKeys(data) {
  for (let i = 0; i < DANGEROUS_KEYS.length; i++) {
    const key = DANGEROUS_KEYS[i];
    if (!hasOwn.call(data, key)) continue;
    if (key === 'constructor') {
      throw new DiagnosticError(
        "template security violation: 'constructor' has been tampered with",
        {
          for: 'context.constructor',
          received: 'constructor',
          expected: 'plain object literals without own constructor property',
          tip: 'pass plain object literals as view data'
        }
      );
    }
    throw new DiagnosticError(
      `template security violation '${key}' is not allowed in view data`,
      {
        for: 'key',
        received: key,
        tip: 'avoid passing internal or prototype keys to view rendering context'
      }
    );
  }
}

export function filterInjectableVars(usedVars) {
  if (!usedVars) return null;
  const vars = [];
  for (const key of usedVars) {
    if (
      key.charCodeAt(0) === 95 ||
      REQ_BLACKLIST.has(key) ||
      DANGEROUS_KEY_SET.has(key) ||
      (key in getHelpersBase())
    ) {
      continue;
    }
    vars.push(key);
  }
  return vars;
}

function injectReqVars(context, req, usedVars) {
  if (Array.isArray(usedVars)) {
    for (let i = 0; i < usedVars.length; i++) {
      const key = usedVars[i];
      if (hasOwn.call(context, key) || !hasOwn.call(req, key)) continue;
      const val = req[key];
      if (val !== undefined) context[key] = val;
    }
    return;
  }
  if (usedVars) {
    for (const key of usedVars) {
      if ((key in context) || key.charCodeAt(0) === 95 || REQ_BLACKLIST.has(key) || DANGEROUS_KEY_SET.has(key)) continue;
      // restrict lookup to own properties so Request getters and prototype methods do not leak
      if (!hasOwn.call(req, key)) continue;
      const val = req[key];
      if (val !== undefined) context[key] = val;
    }
    return;
  }
  const reqKeys = Object.keys(req);
  for (let i = 0; i < reqKeys.length; i++) {
    const key = reqKeys[i];
    if (key.charCodeAt(0) === 95 || REQ_BLACKLIST.has(key) || DANGEROUS_KEY_SET.has(key) || (key in context)) continue;
    const val = req[key];
    if (val !== undefined) context[key] = val;
  }
}

export function buildViewContext(data, req, usedVars, safeConfig) {
  const context = Object.create(getHelpersBase());
  if (data) {
    validateDataKeys(data);
    for (const key in data) {
      if (key.charCodeAt(0) !== 95 && hasOwn.call(data, key)) {
        context[key] = data[key];
      }
    }
  }

  context.Config = (data && data.Config) || safeConfig;
  const reqCsrf = req ? isRequestCsrfEnabled(req) : true;
  const csrfEnabled = !(data && data.csrf === false) && reqCsrf;
  context[SYM_VIEW_META] = { req: req || null, csrf: csrfEnabled };

  if (req) {
    if (!hasOwn.call(context, 'req')) context.req = req;
    if (!context.locale) context.locale = req.locale || Config.get('app.locale') || 'en';
    injectReqVars(context, req, usedVars);
  } else if (!context.locale) {
    context.locale = Config.get('app.locale') || 'en';
  }
  return context;
}

export function compileViewFunction(body, isAsync) {
  const FuncCtor = isAsync ? AsyncFunction : Function;
  return new FuncCtor('data', 'escapeHtml', 'escapeJs', 't', 'ruby', 'Locale', 'ShieldGuard', 'STATIC_HEAD', 'Paginator', '__getViewMeta', '__translateSync', body);
}

export function instantiateCompiledView(viewName, cacheKey, rawBody, manifest, appKey) {
  // precompiled views are untrusted files until the manifest hmac matches, a tampered or stale dc body is never executed
  const hmac = signContent(rawBody, appKey);
  if (manifest[`${cacheKey}.dc`] !== hmac) {
    throw new DiagnosticError(
      `integrity verification failed for ${viewName}`,
      {
        for: 'viewName',
        received: viewName,
        expected: 'valid hmac sha256 checksum matching manifest.json',
        tip: 'precompiled view contents do not match manifest checksum; recompile views'
      }
    );
  }

  // precompiled bodies from before the internal rename still call the old sync name so rewrite at load
  const body = rawBody.replace(/(?<![\w$.])tSync\(/g, '__translateSync(');
  const { isAsync, usedVars } = parseCompiledViewMeta(body);
  try {
    const fn = compileViewFunction(body, isAsync);
    return {
      fn,
      deps: new Set(),
      isAsync,
      usedVars: usedVars ? new Set(usedVars) : null,
      injectableVars: filterInjectableVars(usedVars)
    };
  } catch (e) {
    if (e instanceof SyntaxError) {
      throw new DiagnosticError(
        `[viewengine] failed to preload compiled view "${viewName}": ${e.message}`,
        {
          for: 'viewName',
          received: viewName,
          cause: e,
          tip: 'check template syntax in view file'
        }
      );
    }
    throw e;
  }
}

export function invokeCompiledView(entry, context, staticHeadContent) {
  return entry.fn.call(entry, context, escapeHtml, escapeJs, t, ruby, Locale, ShieldGuard, staticHeadContent, Paginator, getViewMeta, translateSync);
}

export function tryFlushSyncView(views, viewName, data, req, isLocal) {
  const viewKey = normalizeDotName(viewName);
  const cached = !isLocal ? views?.compiledCache?.get(viewKey) : null;
  if (!cached || cached.isAsync || typeof views.renderSync !== 'function') {
    return { html: null, cacheMiss: !cached };
  }

  if (req && RequestContext.get() !== req) {
    return { html: RequestContext.run(req, () => views.renderSync(viewName, data, req, cached, viewKey)), cacheMiss: false };
  }
  return { html: views.renderSync(viewName, data, req, cached, viewKey), cacheMiss: false };
}

function extractLoopIterExpr(targetExpr) {
  if (!targetExpr) return null;
  const match = targetExpr.match(/@(?:foreach|forelse)\s*\(([\s\S]+)\)/i);
  if (!match) return null;
  const inner = match[1].trim();
  if (inner.includes(' as ')) return inner.split(/\s+as\s+/)[0].trim();
  if (inner.includes(' of ')) return inner.split(/\s+of\s+/).slice(1).join(' of ').trim();
  return null;
}

function readViewLineFromFile(templateSourceCache, viewFile, lineNum) {
  if (!lineNum) return '';
  const cached = templateSourceCache?.get(viewFile);
  if (cached && lineNum - 1 < cached.length) return cached[lineNum - 1].trim();
  return '';
}

function classifyViewError(cleanMsg, targetExpr, viewFile, viewLine, viewName) {
  const target = targetExpr || `${viewFile}.d`;
  if (cleanMsg.includes('is an async iterable') || cleanMsg.includes('is not async iterable')) {
    let iterExpr = extractLoopIterExpr(targetExpr);
    if (!iterExpr) {
      const m = cleanMsg.match(/^(.+?)\s+is (?:an\s+async\s+iterable|not async iterable)/i);
      iterExpr = (m && !m[1].startsWith('__arr_')) ? m[1].trim() : 'variable';
    }
    return {
      message: `${iterExpr} is an async iterable and cannot be iterated directly in views`,
      for: target,
      received: 'AsyncIterable',
      expected: `an iterable collection (Array, Set, or Map) for "${iterExpr}"`,
      tip: `await or resolve "${iterExpr}" to an array before passing it to the view`
    };
  }
  if (cleanMsg.includes('is not iterable')) {
    const isAsync = cleanMsg.includes('is not async iterable');
    let iterExpr = extractLoopIterExpr(targetExpr);
    if (!iterExpr) {
      const m = cleanMsg.match(/^(.+?)\s+is not (?:async\s+)?iterable/i);
      iterExpr = (m && !m[1].startsWith('__arr_')) ? m[1].trim() : 'variable';
    }
    return {
      message: `${iterExpr} is not ${isAsync ? 'async ' : ''}iterable`,
      for: target,
      received: 'undefined',
      expected: `an iterable (Array, Set, or Map) for "${iterExpr}"`,
      tip: /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(iterExpr)
        ? `pass variable "${iterExpr}" in view data: view('${viewName}', { ${iterExpr}: value })`
        : `ensure "${iterExpr}" is defined and is an array or iterable collection`
    };
  }
  const propMatch = cleanMsg.match(/Cannot read properties of (undefined|null) \(reading '([^']+)'\)/i)
    || cleanMsg.match(/Cannot read property '([^']+)' of (undefined|null)/i);
  if (propMatch) {
    const val = propMatch[1] === 'null' || propMatch[1] === 'undefined' ? propMatch[1] : propMatch[2];
    const prop = propMatch[1] === 'null' || propMatch[1] === 'undefined' ? propMatch[2] : propMatch[1];
    return {
      for: target,
      received: val,
      expected: `an object before accessing property "${prop}"`,
      tip: 'verify variable exists and is passed to view data or use optional chaining (?.)'
    };
  }
  if (cleanMsg.includes('is not a function')) {
    const fnMatch = cleanMsg.match(/(.+?) is not a function/i);
    return {
      for: target,
      received: 'undefined',
      expected: 'a function',
      tip: fnMatch ? `verify method "${fnMatch[1].trim()}" exists on the target object` : 'verify method exists'
    };
  }
  if (cleanMsg.includes('is not defined')) {
    const varMatch = cleanMsg.match(/(.+?) is not defined/i);
    const varName = varMatch ? varMatch[1].trim() : 'variable';
    return {
      for: target,
      received: 'undefined',
      expected: `variable "${varName}" passed to view`,
      tip: `pass variable "${varName}" in view data: view('${viewName}', { ${varName}: value })`
    };
  }
  return {
    for: target,
    tip: `check expression in view "${viewFile}.d"${viewLine ? ` at line ${viewLine}` : ''}`
  };
}

function remapViewStack(e, activeEntry) {
  let matchedSourceMap = null;
  if (!activeEntry?.lineMap || !e.stack) return matchedSourceMap;
  e.stack = e.stack.replace(/view:\/\/\/([^:]+)\.d:(\d+)/g, (match, vName, lineStr) => {
    const sourceMap = activeEntry.lineMap[parseInt(lineStr, 10)];
    if (!sourceMap) return match;
    if (!matchedSourceMap) matchedSourceMap = sourceMap;
    const file = sourceMap.file || vName;
    return match.replace(`${vName}.d:${lineStr}`, `${file}.d:${sourceMap.line}`);
  });
  return matchedSourceMap;
}

export function buildViewDiagnosticError(e, viewName, activeEntry, { viewsRoot, templateSourceCache } = {}) {
  const matchedSourceMap = remapViewStack(e, activeEntry);
  const viewFile = (matchedSourceMap?.file || viewName).replace(/\.d$/, '');
  const viewLine = matchedSourceMap?.line;
  const targetExpr = matchedSourceMap?.expr || readViewLineFromFile(templateSourceCache, viewFile, viewLine);

  const rawMsg = e.message || '';
  let cleanMsg = rawMsg.replace(/ in view [^:]+$/i, '');
  if (cleanMsg.includes('__arr_')) {
    const iterExpr = extractLoopIterExpr(targetExpr);
    cleanMsg = cleanMsg.replace(/__arr_\d+/g, iterExpr || 'variable');
  }

  const diagOptions = classifyViewError(cleanMsg, targetExpr, viewFile, viewLine, viewName);
  if (diagOptions.message) {
    cleanMsg = diagOptions.message;
    delete diagOptions.message;
  }

  const diag = new DiagnosticError(`${cleanMsg} in view ${viewName}`, { ...diagOptions, cause: e });
  diag.stack = e.stack;
  let viewsDir = 'views';
  if (viewsRoot) {
    const rel = path.relative(projectBasePath(), viewsRoot);
    if (rel && !rel.startsWith('..')) viewsDir = rel;
  }
  diag.viewFile = path.join(viewsDir, `${viewFile.replace(/\./g, '/')}.d`);
  diag.viewLine = viewLine;
  diag.viewExpr = targetExpr;
  return diag;
}

function extractCompiledSyntaxLine(body, isAsync, viewName) {
  const cleanName = normalizeDotName(viewName);
  const header = `${isAsync ? 'async ' : ''}function anonymous(data, escapeHtml, escapeJs, t, ruby, Locale, ShieldGuard, STATIC_HEAD, Paginator, __getViewMeta, __translateSync\n) {`;
  const wrapped = `${header}\n${body}\n}`;
  try {
    new vm.Script(wrapped, { filename: `view:///${cleanName}.d` });
  } catch (vmErr) {
    const stackText = vmErr?.stack || '';
    const m = stackText.match(/view:\/\/\/[^:]+:(\d+)/);
    if (m) return parseInt(m[1], 10);
  }
  return null;
}

function lookupNearestSourceMap(lineMap, compiledLine) {
  if (!lineMap || !compiledLine) return null;
  if (lineMap[compiledLine]) return lineMap[compiledLine];
  let bestLine = -1;
  for (const key of Object.keys(lineMap)) {
    const num = parseInt(key, 10);
    if (num <= compiledLine && num > bestLine) {
      bestLine = num;
    }
  }
  return bestLine !== -1 ? lineMap[bestLine] : null;
}

export function buildViewSyntaxDiagnosticError(e, viewName, body, isAsync, lineMap, { viewsRoot, templateSourceCache } = {}) {
  const compiledLine = extractCompiledSyntaxLine(body, isAsync, viewName);
  const sourceMap = lookupNearestSourceMap(lineMap, compiledLine);
  const cleanName = normalizeDotName(viewName);
  const viewFile = (sourceMap?.file || cleanName).replace(/\.d$/, '');
  const viewLine = sourceMap?.line || null;
  const targetExpr = sourceMap?.expr || readViewLineFromFile(templateSourceCache, viewFile, viewLine);

  let viewsDir = 'views';
  if (viewsRoot) {
    const rel = path.relative(projectBasePath(), viewsRoot);
    if (rel && !rel.startsWith('..')) viewsDir = rel;
  }
  const relViewPath = path.join(viewsDir, `${viewFile.replace(/\./g, '/')}.d`);
  const lineSuffix = viewLine ? ` at line ${viewLine}` : '';

  const diag = new DiagnosticError(
    `failed to compile view "${viewName}": ${e.message}${lineSuffix}`,
    {
      for: targetExpr || 'syntax',
      received: e.message,
      expected: 'valid javascript expression or template directive',
      cause: e,
      tip: `check view "${relViewPath}"${lineSuffix} for unclosed parenthesis, brackets, or syntax errors`
    }
  );
  diag.viewFile = relViewPath;
  diag.viewLine = viewLine;
  diag.viewExpr = targetExpr;
  if (viewLine) {
    const viewFrame = `    at ${targetExpr || 'view'} (view:///${viewFile}.d:${viewLine}:1)`;
    diag.stack = `${diag.name}: ${diag.message}\n${viewFrame}\n${(e.stack || '').split('\n').slice(1).join('\n')}`;
  }
  return diag;
}