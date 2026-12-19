/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs/promises';
import path from 'path';
import { scanJs } from '../support/Scanner.js';
import { normalizeDotName } from '../support/InternalHelpers.js';

export const SESSION_SIGNALS_LIST = [
  'req.session', 'req?.session', 'Session.', 'Session[', 'Session(',
  'Auth.', 'Auth[', 'Auth(',
  'req.user', 'req?.user', 'req.auth', 'req?.auth', '{ session }', '{ user }', '{ auth }',
  'session.', 'session[', 'session?.',
  'user.', 'user[', 'user?.'
];

export const PREVIOUS_URL_SIGNALS_LIST = [
  /\bback\s*\(/, 'req.previousUrl', 'req?.previousUrl', 'session._previous', 'session?._previous'
];
export const FLASH_SIGNALS_LIST = [
  'req.flash', 'req?.flash', 'flash.', /(?:^|[^\w$.])flash\?\./,
  /\bold\s*\(/, 'Session.flash(', '.flash(', '.withErrors(', '.withInput(',
  /\b(?:redirect|back|render)\s*\([^;{}]*?\)\s*\.\s*with\s*\(/
];
export const LOCALE_JS_SIGNALS_LIST = [
  'req.locale', 'req?.locale', 'Locale.', 'LocaleManager.', /\bLocale\b/, /(?<![\w$.])t\s*\(/, /\blocalizeDate\s*\(/
];

export function containsSignal(source, signals) {
  for (let i = 0; i < signals.length; i++) {
    const signal = signals[i];
    if (typeof signal === 'string') {
      if (source.includes(signal)) return true;
    } else if (signal.test(source)) {
      return true;
    }
  }
  return false;
}

export function analyzeViewCodeSignals(strippedCode, usedVars = null, initialMeta = {}) {
  const needsFlash = Boolean(initialMeta.needsFlash) || containsSignal(strippedCode, FLASH_SIGNALS_LIST);
  const needsSession = Boolean(initialMeta.needsSession)
    || needsFlash
    || containsSignal(strippedCode, SESSION_SIGNALS_LIST)
    || /\b(Session|Auth)\b/.test(strippedCode);
  const needsPreviousUrl = Boolean(initialMeta.needsPreviousUrl)
    || needsSession
    || containsSignal(strippedCode, PREVIOUS_URL_SIGNALS_LIST);
  const hasUsedLocale = Array.isArray(usedVars) && usedVars.includes('locale');
  const needsLocale = Boolean(initialMeta.needsLocale || initialMeta.hasTranslationDirective || hasUsedLocale)
    || containsSignal(strippedCode, LOCALE_JS_SIGNALS_LIST);
  // @t emits the sync translation path unless its arguments are async, so a translation directive alone no longer forces async
  const isAsync = Boolean(initialMeta.isAsync)
    || /\bawait\b|(?<![\w$.])t\s*\(/.test(strippedCode);

  return {
    isAsync,
    needsLocale,
    needsSession,
    needsPreviousUrl,
    needsFlash
  };
}

export function formatCompiledViewMeta(profile, usedVars) {
  const compact = {
    isAsync: Boolean(profile?.isAsync),
    needsLocale: Boolean(profile?.needsLocale),
    needsSession: Boolean(profile?.needsSession),
    needsFlash: Boolean(profile?.needsFlash),
    needsPreviousUrl: Boolean(profile?.needsPreviousUrl)
  };
  return [
    compact.isAsync ? '/* ASYNC: 1 */' : '/* ASYNC: 0 */',
    `/* USED_VARS: ${JSON.stringify(usedVars || [])} */`,
    `/* VIEW_META: ${JSON.stringify(compact)} */`
  ].join('\n');
}

export function parseCompiledViewMeta(rawBody) {
  const hasAsyncMarker = rawBody.includes('/* ASYNC: 1 */');
  let usedVars = null;
  const usedVarsMatch = rawBody.match(/\/\* USED_VARS: (\[.*?\]) \*\//);
  if (usedVarsMatch) {
    try { usedVars = JSON.parse(usedVarsMatch[1]); } catch { }
  }

  let profile = null;
  const metaMatch = rawBody.match(/\/\* VIEW_META: (\{.*?\}) \*\//);
  if (metaMatch) {
    try {
      const parsed = JSON.parse(metaMatch[1]);
      if (parsed && typeof parsed === 'object') {
        profile = {
          isAsync: Boolean(parsed.isAsync),
          needsLocale: Boolean(parsed.needsLocale),
          needsSession: Boolean(parsed.needsSession),
          needsPreviousUrl: Boolean(parsed.needsPreviousUrl),
          needsFlash: Boolean(parsed.needsFlash)
        };
      }
    } catch { }
  }

  const isAsync = profile !== null ? Boolean(profile.isAsync) : hasAsyncMarker;
  return { isAsync, usedVars, profile };
}

export class ViewAnalyzer {
  #profileCache;

  constructor(options = {}) {
    this.dcPath = options.dcPath || null;
    this.viewsPath = options.viewsPath || null;
    this.viewCompiler = options.viewCompiler || null;
    this.logger = options.logger || null;
    this.#profileCache = new Map();
  }

  recordProfile(viewName, profile) {
    const cleanName = normalizeDotName(viewName);
    if (!cleanName || !profile) return;
    this.#profileCache.set(cleanName, profile);
  }

  async #readCompiledProfile(cleanName) {
    return readCompiledProfile(this.dcPath, cleanName, this.logger);
  }

  async getViewProfile(viewName, viewCompiler = null, options = {}) {
    const cleanName = normalizeDotName(viewName);
    if (!cleanName) return { profile: null, readError: false };

    if (this.#profileCache.has(cleanName)) {
      return { profile: this.#profileCache.get(cleanName), readError: false };
    }

    const compiled = await this.#readCompiledProfile(cleanName);
    if (compiled.found) {
      if (!compiled.readError && compiled.profile) this.#profileCache.set(cleanName, compiled.profile);
      return { profile: compiled.profile, readError: compiled.readError };
    }

    const compiler = viewCompiler || this.viewCompiler;
    if (!compiler) return { profile: null, readError: false };

    const strictIncludes = options.strictIncludes ?? (compiler.env === 'local');
    try {
      const profile = await compiler.analyzeView(cleanName, { strictIncludes });
      this.#profileCache.set(cleanName, profile);
      return { profile, readError: false };
    } catch (err) {
      if (err?.code === 'ENOENT' || err?.for === 'viewName') {
        if (this.logger?.warn) {
          this.logger.warn(`[viewanalyzer] view "${cleanName}" not found during route analysis`);
        }
        return { profile: null, readError: true };
      }
      throw err;
    }
  }
}

export async function readCompiledProfile(dcPath, cleanName, logger = null) {
  if (!dcPath || !cleanName || cleanName.includes('..') || cleanName.startsWith('.') || cleanName.endsWith('.')) {
    return { found: false, readError: false, profile: null };
  }
  const resolvedRoot = path.resolve(dcPath);
  const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : resolvedRoot + path.sep;
  const dcFile = path.resolve(resolvedRoot, `${cleanName.replace(/\./g, path.sep)}.dc`);
  if (!dcFile.startsWith(prefix)) {
    return { found: false, readError: false, profile: null };
  }
  let raw;
  try {
    raw = await fs.readFile(dcFile, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return { found: false, readError: false, profile: null };
    if (logger?.warn) {
      logger.warn(`[viewanalyzer] failed to read ${dcFile}: ${err.code || err.message}`);
    }
    return {
      found: true,
      readError: true,
      profile: {
        isAsync: false,
        needsLocale: true,
        needsSession: false,
        needsPreviousUrl: false,
        needsFlash: false
      }
    };
  }

  const parsed = parseCompiledViewMeta(raw);
  const profile = parsed.profile || analyzeViewCodeSignals(
    scanJs(raw, true),
    parsed.usedVars,
    { isAsync: parsed.isAsync }
  );
  return { found: true, readError: false, profile };
}

export default ViewAnalyzer;