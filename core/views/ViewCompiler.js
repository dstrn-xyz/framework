/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import Config from "../support/Config.js";
import { projectBasePath } from "../support/BasePath.js";
import DiagnosticError from "../diagnostics/DiagnosticError.js";
import LruMap from "../support/LruMap.js";
import {
  getAppKey,
  walkDir,
  normalizeDotName,
  signContent,
  writeJsonManifest
} from "../support/InternalHelpers.js";
import { scanJs, scanBalancedParens, scanUntilToken, extractFreeIdentifiers } from "../support/Scanner.js";
import { analyzeViewCodeSignals, formatCompiledViewMeta } from "./ViewAnalyzer.js";
import {
  applySectionsToContent,
  extractSections,
  findTemplateDirectives,
  findExtendsDirective,
  hasUnparsedTemplateDirective,
  isIdentEnd,
  isDirectiveEnd,
  isJsBlockOpen,
  countNewlines
} from "./ViewTemplateHelpers.js";

export const SYM_COMPILE_VIEW_TO_CODE = Symbol('compileViewToCode');

export default class ViewCompiler {
  [SYM_COMPILE_VIEW_TO_CODE](viewName) { return this.#compileViewToCode(viewName); }
  static #DEFAULT_CORE_ERRORS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'errors');

  static #RE_TOKEN_DIRECTIVE = /@([a-zA-Z]+)(\s*\()?/y;

  static #PAREN_DIRECTIVES = new Set(['t', 'ruby', 'json', 'if', 'elseif', 'foreach', 'for', 'forelse', 'pagination', 'js']);
  static #INLINE_EXPR_DIRECTIVES = new Set(['t', 'ruby', 'json']);
  static #BARE_DIRECTIVES = new Set(['else', 'endif', 'endforeach', 'endfor', 'empty', 'endforelse', 'endpagination', 'endjs', 'js']);

  static #RESERVED_WORDS = new Set([
    "escapeHtml", "escapeJs", "t", "__translateSync", "ruby", "ShieldGuard",
    "STATIC_HEAD", "__buf",
    "__out", "data", "headMeta", "csrfField",
    "__csrfRequired", "__hasReq", "__csrfToken", "__shield", "__hmacKey",
    "STATIC_HEAD_FINAL", "$item", "$index", "$first", "$last",
    "Log", "Route", "Socket", "Locale", "Paginator"
  ]);

  static #LOOP_RESERVED_NAMES = new Set([
    "__buf", "__out", "data", "escapeHtml", "escapeJs", "t", "__translateSync", "ruby", "ShieldGuard",
    "STATIC_HEAD", "STATIC_HEAD_FINAL",
    "csrfField", "headMeta", "__csrfRequired", "__hasReq",
    "__csrfToken", "__shield", "__hmacKey",
    "$index", "$first", "$last",
    "Locale", "Paginator"
  ]);

  static #LOOP_RESERVED_PATTERNS = [
    { name: "__arr_", kind: "injected loop array" },
    { name: "__idx_", kind: "injected loop index" },
    { name: "__res_", kind: "injected pagination resource" },
    { name: "__p_", kind: "injected pagination piece" },
    { name: "__isSpa_", kind: "injected pagination" },
    { name: "__target_", kind: "injected pagination target" },
    { name: "__buf_idx_", kind: "injected pagination marker" },
    { name: "__out_idx_", kind: "injected pagination marker" },
    { name: "__len_", kind: "injected loop length" },
    { name: "__pageContent_", kind: "injected pagination" },
    { name: "__pLast_", kind: "injected pagination" }
  ];

  static #isValidBareDirective(content, dirName, pos, nextPos) {
    if (!ViewCompiler.#BARE_DIRECTIVES.has(dirName)) return false;
    if (dirName === 'js') return isJsBlockOpen(content, pos);
    if (dirName === 'endjs') return isDirectiveEnd(content, nextPos);
    return isIdentEnd(content, nextPos);
  }

  static #emitTextWithMarkers(text, tokens, sfState) {
    let cursor = 0;
    const textLen = text.length;

    while (cursor < textLen) {
      const markerStart = text.indexOf('\x00', cursor);
      if (markerStart === -1) {
        const seg = cursor === 0 ? text : text.slice(cursor);
        const lineNo = sfState.sourceFile ? sfState.lineBase + sfState.lineInSource : sfState.line;
        tokens.push({ type: 'text', val: seg, line: lineNo, file: sfState.sourceFile });
        const nl = countNewlines(seg, seg.length);
        sfState.line += nl;
        sfState.lineInSource += nl;
        return;
      }

      const markerEnd = text.indexOf('\x00', markerStart + 1);
      if (markerEnd === -1) {
        const seg = cursor === 0 ? text : text.slice(cursor);
        const lineNo = sfState.sourceFile ? sfState.lineBase + sfState.lineInSource : sfState.line;
        tokens.push({ type: 'text', val: seg, line: lineNo, file: sfState.sourceFile });
        const nl = countNewlines(seg, seg.length);
        sfState.line += nl;
        sfState.lineInSource += nl;
        return;
      }

      if (markerStart > cursor) {
        const seg = text.slice(cursor, markerStart);
        const lineNo = sfState.sourceFile ? sfState.lineBase + sfState.lineInSource : sfState.line;
        tokens.push({ type: 'text', val: seg, line: lineNo, file: sfState.sourceFile });
        const nl = countNewlines(seg, seg.length);
        sfState.line += nl;
        sfState.lineInSource += nl;
      }

      const marker = text.slice(markerStart + 1, markerEnd);
      if (marker.startsWith('SF:')) {
        const lastColon = marker.lastIndexOf(':');
        const file = marker.slice(3, lastColon);
        const offset = parseInt(marker.slice(lastColon + 1), 10);
        sfState.stack.push({
          sourceFile: sfState.sourceFile,
          lineBase: sfState.lineBase,
          lineInSource: sfState.lineInSource
        });
        sfState.sourceFile = file;
        sfState.lineBase = offset;
        sfState.lineInSource = 0;
      } else if (marker === 'SF_END' && sfState.stack.length > 0) {
        const prev = sfState.stack.pop();
        sfState.sourceFile = prev.sourceFile;
        sfState.lineBase = prev.lineBase;
        sfState.lineInSource = prev.lineInSource;
      }
      cursor = markerEnd + 1;
    }
  }

  static #isNonGetForm(formTag) {
    const match = formTag.match(/(?:^|\s)method\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    if (!match) return false;
    const rawMethod = match[1] || match[2] || match[3] || '';
    // a dynamic method expression can resolve to a non get verb at render so the token must be present and the server decides
    if (rawMethod.includes('{{') || rawMethod.includes('{!!')) return true;
    const method = rawMethod.trim().toUpperCase();
    return method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE';
  }

  static #scanHtmlTags(content, tagNames) {
    const wanted = new Set(tagNames.map(n => n.toLowerCase()));
    const tags = [];
    const re = /<([a-zA-Z][a-zA-Z0-9-]*)/g;
    let m;
    while ((m = re.exec(content)) !== null) {
      if (!wanted.has(m[1].toLowerCase())) continue;
      const after = content[re.lastIndex];
      if (after !== undefined && !/[\s/>]/.test(after)) continue;
      let quote = null;
      let i = re.lastIndex;
      // quoted attribute values can contain > so the tag scan tracks quotes until the real tag close
      while (i < content.length) {
        const c = content[i];
        if (quote) {
          if (c === quote) quote = null;
        } else if (c === '"' || c === "'") {
          quote = c;
        } else if (c === '>') {
          break;
        }
        i++;
      }
      if (i >= content.length) break;
      tags.push({ start: m.index, end: i + 1, text: content.slice(m.index, i + 1) });
      re.lastIndex = i + 1;
    }
    return tags;
  }

  static #hasAsyncToken(code) {
    if (!code || (!code.includes('await') && !code.includes('t(') && !code.includes('t ('))) return false;
    return /\bawait\b|(?<![\w$.])t\s*\(/.test(scanJs(code, true));
  }

  static #newHtmlContextState() {
    return { mode: 'text', sub: '', tagName: '', closing: false, attrName: '', quote: '', dashes: 0 };
  }

  static #isScriptCloseAt(text, i) {
    if (text[i + 1] !== '/' || i + 8 > text.length) return false;
    const name = 'script';
    for (let k = 0; k < 6; k++) {
      if ((text.charCodeAt(i + 2 + k) | 32) !== name.charCodeAt(k)) return false;
    }
    const after = text[i + 8];
    return after === undefined || after === '>' || after === '/' || /\s/.test(after);
  }

  static #advanceHtmlContext(state, text) {
    const endTag = () => {
      state.mode = state.tagName === 'script' && !state.closing ? 'script' : 'text';
      state.sub = '';
      state.tagName = '';
      state.attrName = '';
      state.closing = false;
      state.quote = '';
    };
    let i = 0;
    while (i < text.length) {
      const c = text[i];
      if (state.mode === 'comment') {
        if (c === '-') state.dashes++;
        else if (c === '>' && state.dashes >= 2) { state.mode = 'text'; state.dashes = 0; }
        else state.dashes = 0;
        i++;
        continue;
      }
      if (state.mode === 'script') {
        if (c === '<' && ViewCompiler.#isScriptCloseAt(text, i)) {
          state.mode = 'tag';
          state.sub = 'attrs';
          state.tagName = 'script';
          state.closing = true;
          state.attrName = '';
          i += 8;
          continue;
        }
        i++;
        continue;
      }
      if (state.mode === 'text') {
        if (c === '<') {
          const n1 = text[i + 1] || '';
          if (n1 === '!' && text[i + 2] === '-' && text[i + 3] === '-') {
            state.mode = 'comment';
            state.dashes = 0;
            i += 4;
            continue;
          }
          if (/[a-zA-Z]/.test(n1)) {
            state.mode = 'tag'; state.sub = 'tagName'; state.tagName = ''; state.closing = false; state.attrName = '';
            i++;
            continue;
          }
          if (n1 === '/' && /[a-zA-Z]/.test(text[i + 2] || '')) {
            state.mode = 'tag'; state.sub = 'tagName'; state.tagName = ''; state.closing = true; state.attrName = '';
            i += 2;
            continue;
          }
          if (n1 === '!' || n1 === '?') {
            state.mode = 'tag'; state.sub = 'skipTag'; state.tagName = ''; state.closing = false; state.attrName = ''; state.quote = '';
            i += 2;
            continue;
          }
        }
        i++;
        continue;
      }
      if (state.sub === 'tagName') {
        if (/[a-zA-Z0-9:-]/.test(c)) { state.tagName += c.toLowerCase(); i++; continue; }
        if (c === '>') { endTag(); i++; continue; }
        state.sub = 'attrs';
        continue;
      }
      if (state.sub === 'skipTag') {
        if (state.quote) {
          if (c === state.quote) state.quote = '';
        } else if (c === '"' || c === "'") state.quote = c;
        else if (c === '>') { endTag(); i++; continue; }
        i++;
        continue;
      }
      if (state.sub === 'attrs') {
        if (c === '>') { endTag(); i++; continue; }
        if (/\s/.test(c) || c === '/') { i++; continue; }
        state.sub = 'attrName';
        state.attrName = c.toLowerCase();
        i++;
        continue;
      }
      if (state.sub === 'attrName' || state.sub === 'afterName') {
        if (c === '=') { state.sub = 'beforeValue'; i++; continue; }
        if (c === '>') { endTag(); i++; continue; }
        if (c === '/') { state.sub = 'attrs'; i++; continue; }
        if (/\s/.test(c)) { state.sub = 'afterName'; i++; continue; }
        if (state.sub === 'afterName') { state.attrName = c.toLowerCase(); state.sub = 'attrName'; }
        else state.attrName += c.toLowerCase();
        i++;
        continue;
      }
      if (state.sub === 'beforeValue') {
        if (/\s/.test(c)) { i++; continue; }
        if (c === '"' || c === "'") { state.sub = 'valueQuoted'; state.quote = c; i++; continue; }
        if (c === '>') { endTag(); i++; continue; }
        state.sub = 'valueUnquoted';
        i++;
        continue;
      }
      if (state.sub === 'valueQuoted') {
        if (c === state.quote) { state.sub = 'attrs'; state.quote = ''; }
        i++;
        continue;
      }
      // valueUnquoted ends at whitespace or the tag close
      if (/\s/.test(c)) { state.sub = 'attrs'; i++; continue; }
      if (c === '>') { endTag(); i++; continue; }
      i++;
    }
  }

  static #currentExprContext(state) {
    if (state.mode === 'script') return { kind: 'script', attr: '' };
    if (state.mode !== 'tag') return null;
    // an interpolation right after = starts an unquoted attribute value
    if (state.sub === 'beforeValue') {
      const attr = state.attrName;
      if (attr.length > 2 && attr.startsWith('on')) return { kind: 'handler', attr, quoted: false };
      return { kind: 'unquoted', attr };
    }
    if (state.sub === 'valueQuoted' || state.sub === 'valueUnquoted') {
      const attr = state.attrName;
      const quoted = state.sub === 'valueQuoted';
      if (attr.length > 2 && attr.startsWith('on')) return { kind: 'handler', attr, quoted };
      if (!quoted) return { kind: 'unquoted', attr };
      return null;
    }
    return { kind: 'tag', attr: '' };
  }

  // an interpolation as the first character of an unquoted value puts the lexer in value so later text parses following attributes fresh
  static #advanceExprContext(state) {
    if (state.mode === 'tag' && state.sub === 'beforeValue') state.sub = 'valueUnquoted';
  }

  // context aware emission for escaped interpolation, explicit helper calls keep their legacy emission so nothing double wraps
  static #contextExpr(t, ctx) {
    const val = t.val;
    if (!ctx) return `escapeHtml(${val})`;
    const outermostAttr = /^attr\s*\(/.test(val);
    const outermostEscapeJs = /^escapeJs\s*\(/.test(val);
    if (ctx.kind === 'unquoted') {
      if (outermostAttr) return `escapeHtml(${val})`;
      return `attr(${val})`;
    }
    if (ctx.kind === 'handler') {
      if (outermostEscapeJs) return `escapeHtml(${val})`;
      return ctx.quoted ? `escapeHtml(escapeJs(${val}))` : `attr(escapeJs(${val}))`;
    }
    if (ctx.kind === 'tag') return outermostAttr ? `escapeHtml(${val})` : `attr(${val})`;
    return outermostEscapeJs ? `escapeHtml(${val})` : `escapeJs(${val})`;
  }

  #templateSourceCache;
  #errorPathCache;

  constructor(viewsRoot, options = {}) {
    this.viewsRoot = viewsRoot;
    this.coreErrorsPath = options.coreErrorsPath || ViewCompiler.#DEFAULT_CORE_ERRORS_DIR;
    this.env = options.env || "production";
    this.logger = options.logger || null;
    this.outputDir = options.outputDir || path.join(projectBasePath(), "storage", "framework", "views");
    this.viewAnalyzer = options.viewAnalyzer || null;
    // cached sources exist only so later error diagnostics can quote a failing line without reading the view again
    this.#templateSourceCache = options.templateSourceCache || new LruMap(500);
    this.#errorPathCache = options.errorPathCache || new LruMap(50);
  }

  clearCache() {
    this.#templateSourceCache.clear();
    this.#errorPathCache.clear();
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

  async #writeCompiledFile(outPath, fnBody, appKey) {
    await fs.promises.mkdir(path.dirname(outPath), { recursive: true });
    await fs.promises.writeFile(outPath, fnBody, "utf8");
    return signContent(fnBody, appKey);
  }

  async compileAll() {
    const { existsSync } = await import("fs");
    if (!existsSync(this.viewsRoot)) {
      this.#log("warn", "[viewcompiler] views directory does not exist: " + this.viewsRoot);
      return 0;
    }

    await fs.promises.mkdir(this.outputDir, { recursive: true });

    const dFiles = await walkDir(this.viewsRoot, {
      filter: (full) => full.endsWith(".d")
    });

    let successCount = 0;
    const manifest = {};
    const appKey = getAppKey();

    const errors = [];
    await Promise.all(dFiles.map(async (file) => {
      const relative = path.relative(this.viewsRoot, file);
      const viewName = relative.replace(/\.d$/, "").split(path.sep).join(".");

      try {
        const { body } = await this.#compileViewToCode(viewName, { strictIncludes: true });
        const fnBody = body.trim();
        const outPath = path.join(this.outputDir, relative.replace(/\.d$/, ".dc"));
        manifest[viewName + ".dc"] = await this.#writeCompiledFile(outPath, fnBody, appKey);
        successCount++;
      } catch (err) {
        this.#log("error", "[viewcompiler] error compiling " + viewName + ": " + err.message);
        errors.push({ viewName, file, error: err });
      }
    }));
    if (errors.length > 0) {
      const details = errors.map(e => `${e.viewName}: ${e.error.message}`).join(', ');
      const err = typeof AggregateError !== 'undefined'
        ? new AggregateError(errors.map(e => e.error), `failed to compile ${errors.length} view(s): ${details}`)
        : new Error(`failed to compile ${errors.length} view(s): ${details}`);
      err.errors = errors;
      throw err;
    }
    await writeJsonManifest(path.join(this.outputDir, "manifest.json"), manifest);
    this.#log("debug", "[viewcompiler] compiled " + successCount + " views");
    return successCount;
  }

  #buildLineMap(functionBody) {
    const lineMap = {};
    const lines = functionBody.split('\n');
    let currentSL = null;
    let currentSF = null;
    let currentExpr = null;
    let autoInc = false;
    let firstAutoLine = true;
    // compiled bodies run inside a two line wrapper so every mapped line shifts by the wrapper height
    const functionOffset = 2;
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(/\/\/ __SL:([^:]*):(\d+)(?::([^:_\n]*))?(?::(1))?__/);
      if (m) {
        currentSF = m[1] || null;
        currentSL = parseInt(m[2], 10);
        currentExpr = m[3] ? Buffer.from(m[3], 'base64').toString('utf8') : null;
        autoInc = m[4] === '1';
        firstAutoLine = true;
      } else if (currentSL !== null) {
        if (autoInc) {
          if (!firstAutoLine) currentSL += 1;
          firstAutoLine = false;
        }
        const expr = autoInc ? (lines[i].trim() || currentExpr) : currentExpr;
        lineMap[i + 1 + functionOffset] = { file: currentSF, line: currentSL, expr };
      }
    }
    return lineMap;
  }

  async #prepareViewLogic(viewName, { strictIncludes = false } = {}) {
    const cleanName = normalizeDotName(viewName);
    const deps = new Set();
    const depStats = new Map();
    const resolved = await this.#resolveView(cleanName, new Set(), deps, strictIncludes, depStats);
    let final = applySectionsToContent(resolved.content, resolved.sections);
    const hasHead = /<\/head>|<head(?:\s+[^>]*)?>/i.test(final);
    if (/<\/head>/i.test(final)) {
      final = final.replace(/<\/head>/i, '<!-- __STATIC_HEAD__ --></head>');
    } else if (/<head(?:\s+[^>]*)?>/i.test(final)) {
      final = final.replace(/(<head(?:\s+[^>]*)?>)/i, '$1<!-- __STATIC_HEAD__ -->');
    }

    const hasFormOrCsrf = /<(?:d-)?form[\s>]|_csrf/i.test(final);
    if (hasFormOrCsrf) {
      const edits = [];
      for (const tag of ViewCompiler.#scanHtmlTags(final, ['input'])) {
        if (/\bname\s*=\s*(?:"_csrf"|'_csrf'|_csrf(?=[\s>/]))/i.test(tag.text)) {
          edits.push({ start: tag.start, end: tag.end, replacement: '' });
        }
      }
      for (const tag of ViewCompiler.#scanHtmlTags(final, ['form', 'd-form'])) {
        if (ViewCompiler.#isNonGetForm(tag.text)) {
          edits.push({ start: tag.end, end: tag.end, replacement: '<!-- __CSRF_FIELD__ -->' });
        }
      }
      edits.sort((a, b) => b.start - a.start);
      for (const edit of edits) {
        final = final.slice(0, edit.start) + edit.replacement + final.slice(edit.end);
      }
    }

    const tokens = this.#tokenize(final);
    const logic = this.#compileLogic(tokens, cleanName);
    const strippedBody = scanJs(logic.flatBody, true);
    const profile = analyzeViewCodeSignals(strippedBody, logic.usedVars, {
      isAsync: logic.hasAsync,
      hasTranslationDirective: logic.hasTranslationDirective
    });
    if (this.viewAnalyzer) {
      this.viewAnalyzer.recordProfile(cleanName, profile);
    }

    return { cleanName, deps, depStats, hasHead, hasFormOrCsrf, profile, ...logic };
  }

  async analyzeView(viewName, { strictIncludes = true } = {}) {
    const { profile } = await this.#prepareViewLogic(viewName, { strictIncludes });
    return profile;
  }

  async #compileViewToCode(viewName, options = {}) {
    const {
      cleanName,
      deps,
      depStats,
      hasHead,
      hasFormOrCsrf,
      profile,
      processed,
      hasAsync,
      usedVars
    } = await this.#prepareViewLogic(viewName, { strictIncludes: Boolean(options.strictIncludes) });

    const viewMetaPrelude = `const __viewMeta = typeof __getViewMeta === 'function' ? __getViewMeta(data) : { req: null, csrf: false };\n        const __req = __viewMeta.req;`;
    let csrfSnippet = '';
    // csrf work is only emitted into views with a form, a head, or a csrf mention
    // csrf free views never pay for token generation
    if (hasHead || hasFormOrCsrf) {
      csrfSnippet = `
        const __hasReq = __req && __viewMeta.csrf !== false && typeof __req.csrfToken === 'function';
        if (__hasReq) {
            const __csrfToken = ${hasAsync ? 'await ' : ''}__req.csrfToken();
            ${hasHead ? 'headMeta = `<meta name="csrf-token" content="${escapeHtml(__csrfToken)}">`;' : ''}
            ${hasFormOrCsrf ? 'csrfField = `<input type="hidden" name="_csrf" value="${escapeHtml(__csrfToken)}">`;' : ''}
        }
      `;
    }

    const shieldSnippet = `
        if (data.Config && data.Config.get('app.shield')) {
            const __shield = ShieldGuard.generateChallenge(__req);
            headMeta += \`\\n<meta name="shield-challenge" content="\${escapeHtml(__shield.c)}" data-d="\${escapeHtml(__shield.d)}">\`;
        }
    `;

    const metaComment = formatCompiledViewMeta(profile, usedVars);
    const functionBody = `
        ${viewMetaPrelude}
        let headMeta = "";
        let csrfField = "";
        ${csrfSnippet}
        ${shieldSnippet}
        const STATIC_HEAD_FINAL = STATIC_HEAD + headMeta;

        let __out = "";
        ${processed}
        
        return __out;
        \n//# sourceURL=view:///${cleanName}.d
        \n${metaComment}
    `;

    const lineMap = this.env === 'local' ? this.#buildLineMap(functionBody) : null;
    return { body: functionBody, hasAsync, deps, depStats, raw: processed, lineMap, usedVars, profile };
  }

  #splitLoopHeader(header) {
    let inQuote = null;
    let parenDepth = 0;
    let braceDepth = 0;
    let bracketDepth = 0;
    let ofMatch = null;
    let asMatch = null;

    for (let i = 0; i < header.length; i++) {
      const c = header[i];
      if (inQuote) {
        if (c === '\\') { i++; continue; }
        if (c === inQuote) inQuote = null;
        continue;
      }
      if (c === "'" || c === '"' || c === '`') {
        inQuote = c;
        continue;
      }
      if (c === '(') { parenDepth++; continue; }
      if (c === ')') { if (parenDepth > 0) parenDepth--; continue; }
      if (c === '{') { braceDepth++; continue; }
      if (c === '}') { if (braceDepth > 0) braceDepth--; continue; }
      if (c === '[') { bracketDepth++; continue; }
      if (c === ']') { if (bracketDepth > 0) bracketDepth--; continue; }

      if (parenDepth === 0 && braceDepth === 0 && bracketDepth === 0) {
        const prevId = i > 0 && /[a-zA-Z0-9_$]/.test(header[i - 1]);
        if (!prevId && c === 'o' && header[i + 1] === 'f' && !/[a-zA-Z0-9_$]/.test(header[i + 2] || '')) {
          ofMatch = i;
          break;
        }
        if (!prevId && c === 'a' && header[i + 1] === 's' && !/[a-zA-Z0-9_$]/.test(header[i + 2] || '')) {
          asMatch = i;
          break;
        }
      }
    }

    if (ofMatch !== null) {
      const iter = header.slice(0, ofMatch).trim();
      const arr = header.slice(ofMatch + 2).trim();
      return [iter, arr];
    }
    if (asMatch !== null) {
      const arr = header.slice(0, asMatch).trim();
      const iter = header.slice(asMatch + 2).trim();
      return [iter, arr];
    }
    return ['$item', header.trim()];
  }

  #validateLoopIter(rawIter, directive, sourceFile, sourceLine) {
    const iter = rawIter.replace(/^(const|let|var)\s+/, '').trim();
    const where = sourceFile ? ` in ${sourceFile}.d${sourceLine ? `:${sourceLine}` : ''}` : '';
    if (ViewCompiler.#LOOP_RESERVED_NAMES.has(iter)) {
      throw new DiagnosticError(
        `loop variable "${iter}" is reserved in @${directive}${where}`,
        {
          for: 'iter',
          received: iter,
          expected: `an identifier that is not one of: ${Array.from(ViewCompiler.#LOOP_RESERVED_NAMES).join(', ')}`,
          tip: 'pick a different loop variable name (e.g. "item", "row", "entry")'
        }
      );
    }
    for (const pat of ViewCompiler.#LOOP_RESERVED_PATTERNS) {
      if (iter.startsWith(pat.name)) {
        throw new DiagnosticError(
          `loop variable "${iter}" starts with reserved prefix "${pat.name}" (${pat.kind}) in @${directive}${where}`,
          {
            for: 'iter',
            received: iter,
            expected: `an identifier that does not start with "${pat.name}"`,
            tip: `rename the loop variable`
          }
        );
      }
    }
    if (iter.startsWith('__')) {
      throw new DiagnosticError(
        `loop variable "${iter}" uses reserved "__" prefix in @${directive}${where}`,
        {
          for: 'iter',
          received: iter,
          expected: 'an identifier that does not start with "__"',
          tip: ' identifiers starting with "__" are reserved for compiler injected locals'
        }
      );
    }
    return iter;
  }


  #viewPath(name) {
    const filePath = path.join(this.viewsRoot, normalizeDotName(name).replace(/\./g, path.sep) + '.d');
    const resolvedRoot = path.resolve(this.viewsRoot);
    const resolvedFile = path.resolve(filePath);
    if (!resolvedFile.startsWith(resolvedRoot + path.sep)) {
      throw new DiagnosticError(
        `path traversal detected in view name`,
        {
          for: 'name',
          received: name,
          expected: `a view name resolving under ${resolvedRoot}`,
          tip: `the resolved path "${resolvedFile}" escapes the views root; check for ".." in ${JSON.stringify(name)}`
        }
      );
    }
    return filePath;
  }

  async #resolveViewPath(name) {
    const cleanName = normalizeDotName(name);
    const filePath = this.#viewPath(cleanName);
    if (cleanName.startsWith('errors.')) {
      // only positive user hits stay cached and are rechecked with access on every hit, fallbacks are never cached so a later user view wins immediately
      if (this.#errorPathCache && this.#errorPathCache.has(cleanName)) {
        const cachedPath = this.#errorPathCache.get(cleanName);
        try {
          await fs.promises.access(cachedPath);
          return cachedPath;
        } catch {
          this.#errorPathCache.delete(cleanName);
        }
      }
      try {
        await fs.promises.access(filePath);
        if (this.#errorPathCache) this.#errorPathCache.set(cleanName, filePath);
        return filePath;
      } catch {
        const code = cleanName.replace(/^errors\./, '');
        const coreFile = path.join(this.coreErrorsPath, `${code}.d`);
        try {
          await fs.promises.access(coreFile);
          return coreFile;
        } catch { }
        const isDebug = this.env === 'local' && Config.get('app.debug');
        if (isDebug) {
          const coreDebug = path.join(this.coreErrorsPath, 'debug.d');
          try {
            await fs.promises.access(coreDebug);
            return coreDebug;
          } catch { }
        }
        const core500 = path.join(this.coreErrorsPath, '500.d');
        try {
          await fs.promises.access(core500);
          return core500;
        } catch { }
      }
    }
    return filePath;
  }

  #suggestMissingIncludeTip(file, viewsRoot) {
    try {
      const parentDir = path.dirname(file);
      const targetDir = fs.existsSync(parentDir) ? parentDir : viewsRoot;
      if (!targetDir || !fs.existsSync(targetDir)) return 'ensure the view partial file exists';
      const files = fs.readdirSync(targetDir);
      const candidates = files
        .filter(f => f.endsWith('.d'))
        .map(f => f.replace(/\.d$/, ''));
      if (candidates.length > 0) {
        return `check for typos; available partials in ${path.relative(viewsRoot, targetDir) || 'root'}: ${candidates.slice(0, 5).join(', ')}`;
      }
    } catch { }
    return 'ensure the view partial file exists';
  }

  async #statDep(filePath, depStats) {
    if (!depStats) return;
    try {
      const st = await fs.promises.stat(filePath);
      depStats.set(filePath, { mtimeMs: st.mtimeMs, size: st.size });
    } catch { }
  }

  async #processIncludes(content, deps, isLocal = false, seen = new Set(), strictIncludes = false, depStats = null) {
    if (!content.includes('@include')) {
      return content;
    }

    const processInclude = async (m, inc) => {
      const cleanInc = normalizeDotName(inc);
      if (seen.has(cleanInc)) {
        const cycle = [...seen].join(' -> ') + ' -> ' + cleanInc;
        throw new DiagnosticError(
          `circular @include detected`,
          {
            for: 'include',
            received: cycle,
            expected: 'an acyclic tree of @include directives',
            tip: 'break the circular include chain'
          }
        );
      }
      const file = await this.#resolveViewPath(cleanInc);
      try {
        if (deps) deps.add(file);
        await this.#statDep(file, depStats);
        const fileContent = await fs.promises.readFile(file, 'utf8');
        this.#templateSourceCache.set(cleanInc, fileContent.split('\n'));
        if (findExtendsDirective(fileContent)) {
          throw new DiagnosticError(
            `@include('${inc}') of a view that uses @extends is not supported`,
            {
              for: 'inc',
              received: inc,
              expected: 'a partial that does not extend a layout',
              tip: 'move the @extends to the top level view, or split the partial'
            }
          );
        }
        const nextSeen = new Set(seen);
        nextSeen.add(cleanInc);
        const processed = await this.#processIncludes(fileContent, deps, isLocal, nextSeen, strictIncludes, depStats);
        if (isLocal) return `<!-- __SF:${cleanInc}:1 -->${processed}<!-- __SF_END -->`;
        return processed;
      } catch (err) {
        if (err.code === 'ENOENT') {
          if (isLocal || this.env === 'local' || strictIncludes) {
            const tip = this.#suggestMissingIncludeTip(file, this.viewsRoot);
            throw new DiagnosticError(
              `missing view partial "${inc}"`,
              {
                for: 'include',
                received: inc,
                expected: `existing view file at "${file}"`,
                tip
              }
            );
          }
          this.#log('warn', `[viewcompiler] @include('${inc}') not found, skipping`);
          return "";
        }
        this.#log('error', `[viewcompiler] error processing include '${inc}': ${err.message}`);
        throw err;
      }
    };

    const chunks = [];
    let lastIndex = 0;
    const includeMatches = findTemplateDirectives(content, 'include');
    let includeCount = 0;

    for (const incMatch of includeMatches) {
      includeCount++;
      chunks.push(content.substring(lastIndex, incMatch.start));
      const processed = await processInclude(content.slice(incMatch.start, incMatch.end), incMatch.name);
      chunks.push(processed);
      lastIndex = incMatch.end;
    }

    chunks.push(content.substring(lastIndex));

    if (includeCount === 0 && hasUnparsedTemplateDirective(content, 'include')) {
      this.#log('warn', `[viewcompiler] no @include directives matched in content: ${content.substring(0, 100)}`);
    }

    return chunks.join('');
  }

  // resolve nested extends up the chain and merge sections (child overrides parent)
  async #resolveView(viewName, seen = new Set(), deps = null, strictIncludes = false, depStats = null) {
    const cleanName = normalizeDotName(viewName);
    if (seen.has(cleanName)) {
      const cycle = [...seen].join(' -> ') + ' -> ' + cleanName;
      throw new DiagnosticError(
        `circular @extends detected`,
        {
          for: 'extends',
          received: cycle,
          expected: 'an acyclic chain of @extends directives',
          tip: 'break the cycle so each layout only extends a different (or no) parent'
        }
      );
    }
    seen.add(cleanName);
    const isLocal = this.env === 'local';

    const filePath = await this.#resolveViewPath(cleanName);
    if (deps) deps.add(filePath);
    await this.#statDep(filePath, depStats);
    let raw;
    try {
      raw = await fs.promises.readFile(filePath, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') {
        throw new DiagnosticError(
          `view ${filePath} not found`,
          {
            for: 'viewName',
            received: cleanName,
            expected: `a .d file under ${this.viewsRoot}`,
            tip: `looked for ${filePath}; create it or check the view name spelling/dots`
          }
        );
      }
      throw e;
    }
    this.#templateSourceCache.set(cleanName, raw.split('\n'));
    raw = await this.#processIncludes(raw, deps, isLocal, new Set([cleanName]), strictIncludes, depStats);

    const { content, layout, sections } = extractSections(raw, cleanName, isLocal);

    if (!layout) {
      if (isLocal) return { content: `<!-- __SF:${cleanName}:1 -->${content}`, sections };
      return { content, sections };
    }

    const parentResolved = await this.#resolveView(layout, seen, deps, strictIncludes, depStats);

    const mergedSections = Object.assign({}, parentResolved.sections, sections);

    return { content: parentResolved.content, sections: mergedSections };
  }

  #tokenize(content) {
    const hasSf = content.includes('__SF');
    if (hasSf) {
      content = content.replace(/<!--\s*__SF:([^:]+):(\d+)\s*-->/g, (m, file, offset) => `\x00SF:${file}:${offset}\x00`);
      content = content.replace(/<!--\s*__SF_END\s*-->/g, '\x00SF_END\x00');
    }

    let pos = 0;
    const len = content.length;
    const tokens = [];
    const sfState = { line: 1, sourceFile: null, lineBase: 0, lineInSource: 1, stack: [] };
    let nextI = content.indexOf('{{', 0);
    let nextB = content.indexOf('{!!', 0);
    let nextD = content.indexOf('@', 0);

    while (pos < len) {
      if (nextI !== -1 && nextI < pos) nextI = content.indexOf('{{', pos);
      if (nextB !== -1 && nextB < pos) nextB = content.indexOf('{!!', pos);
      if (nextD !== -1 && nextD < pos) nextD = content.indexOf('@', pos);

      let min = len;
      if (nextI !== -1 && nextI < min) min = nextI;
      if (nextB !== -1 && nextB < min) min = nextB;
      if (nextD !== -1 && nextD < min) min = nextD;

      if (min > pos) {
        const text = content.slice(pos, min);
        if (hasSf && text.indexOf('\x00') !== -1) {
          ViewCompiler.#emitTextWithMarkers(text, tokens, sfState);
        } else {
          const lineNo = sfState.sourceFile ? sfState.lineBase + sfState.lineInSource : sfState.line;
          tokens.push({ type: 'text', val: text, line: lineNo, file: sfState.sourceFile });
          const nl = countNewlines(text, text.length);
          sfState.line += nl;
          sfState.lineInSource += nl;
        }
        pos = min;
      }

      if (pos >= len) break;

      if (pos === nextI) {
        pos = this.#tokenizeExpr(content, pos, true, tokens, sfState);
      } else if (pos === nextB) {
        pos = this.#tokenizeExpr(content, pos, false, tokens, sfState);
      } else {
        pos = this.#tokenizeDirective(content, pos, len, tokens, sfState);
      }
    }
    return tokens;
  }

  #tokenizeExpr(content, pos, escape, tokens, sfState) {
    const offset = escape ? 2 : 3;
    const closeTok = escape ? '}}' : '!!}';
    const start = pos + offset;
    const end = scanUntilToken(content, start, closeTok);
    const curFile = sfState.sourceFile;
    if (end === -1) {
      const curLine = curFile ? sfState.lineBase + sfState.lineInSource : sfState.line;
      const openTok = escape ? '{{' : '{!!';
      const label = escape ? 'expression "{{"' : 'raw expression "{!!}"';
      throw new DiagnosticError(
        `failed to compile view "${curFile || 'view'}": unclosed ${label} at line ${curLine}`,
        {
          for: 'expression',
          received: openTok,
          expected: `matching ${closeTok}`,
          tip: `add closing ${closeTok} to the ${escape ? 'expression' : 'raw expression'}`
        }
      );
    }
    const slice = content.slice(start, end);
    const nl = countNewlines(slice, slice.length);
    sfState.line += nl;
    sfState.lineInSource += nl;
    const curLine = curFile ? sfState.lineBase + sfState.lineInSource : sfState.line;
    tokens.push({ type: 'expr', escape, val: slice.trim(), line: curLine, file: curFile });
    return end + offset;
  }

  #skipDirectiveTrailingNewline(content, pos, len, sfState) {
    let p = pos;
    while (p < len) {
      const c = content.charCodeAt(p);
      if (c !== 32 && c !== 9 && c !== 13) break;
      p++;
    }
    if (p < len && content.charCodeAt(p) === 10) {
      sfState.line++;
      sfState.lineInSource++;
      return p + 1;
    }
    return pos;
  }

  #tokenizeDirective(content, pos, len, tokens, sfState) {
    const curFile = sfState.sourceFile;
    const prevIsAt = pos > 0 && content.charCodeAt(pos - 1) === 64;
    ViewCompiler.#RE_TOKEN_DIRECTIVE.lastIndex = pos;
    const match = ViewCompiler.#RE_TOKEN_DIRECTIVE.exec(content);
    if (!match) {
      if (content.charCodeAt(pos) === 10) { sfState.line++; sfState.lineInSource++; }
      const curLine = curFile ? sfState.lineBase + sfState.lineInSource : sfState.line;
      tokens.push({ type: 'text', val: '@', line: curLine, file: curFile });
      return pos + 1;
    }

    const dirName = match[1];
    const hasParen = Boolean(match[2]);
    const matchNl = countNewlines(match[0], match[0].length);
    sfState.line += matchNl;
    sfState.lineInSource += matchNl;
    let nextPos = pos + match[0].length;

    if (!hasParen) {
      const curLine = curFile ? sfState.lineBase + sfState.lineInSource : sfState.line;
      if (prevIsAt || !ViewCompiler.#isValidBareDirective(content, dirName, pos, nextPos)) {
        tokens.push({ type: 'text', val: `@${dirName}`, line: curLine, file: curFile });
        return nextPos;
      }
      tokens.push({ type: dirName === 'js' ? 'js_block' : dirName, line: curLine, file: curFile });
      return this.#skipDirectiveTrailingNewline(content, nextPos, len, sfState);
    }

    if (prevIsAt || !ViewCompiler.#PAREN_DIRECTIVES.has(dirName)) {
      const curLine = curFile ? sfState.lineBase + sfState.lineInSource : sfState.line;
      tokens.push({ type: 'text', val: match[0], line: curLine, file: curFile });
      return nextPos;
    }

    const start = nextPos;
    const lineBefore = curFile ? sfState.lineBase + sfState.lineInSource : sfState.line;
    nextPos = this.#readBalancedParens(content, nextPos, dirName, lineBefore, curFile);
    const val = content.slice(start, nextPos - 1);
    const valNl = countNewlines(val, val.length);
    sfState.line += valNl;
    sfState.lineInSource += valNl;

    let tokenContent = val.trim();
    if (dirName === 't') {
      const commaIdx = tokenContent.indexOf(',');
      const firstArg = (commaIdx === -1 ? tokenContent : tokenContent.slice(0, commaIdx)).trim();
      if (firstArg && !firstArg.startsWith("'") && !firstArg.startsWith('"') && !firstArg.startsWith("`")) {
        tokenContent = `"${firstArg}"${commaIdx === -1 ? '' : tokenContent.slice(commaIdx)}`;
      }
    }

    const curLine = curFile ? sfState.lineBase + sfState.lineInSource : sfState.line;
    tokens.push({ type: dirName, val: tokenContent, line: curLine, file: curFile });
    if (ViewCompiler.#INLINE_EXPR_DIRECTIVES.has(dirName)) return nextPos;
    return this.#skipDirectiveTrailingNewline(content, nextPos, len, sfState);
  }

  #readBalancedParens(str, startIdx, dirName = null, line = null, file = null) {
    const { endIdx, closed } = scanBalancedParens(str, startIdx);
    if (!closed) {
      const targetName = dirName ? `@${dirName}` : 'directive';
      const fileContext = file || 'view';
      const lineContext = line ? ` at line ${line}` : '';
      throw new DiagnosticError(
        `failed to compile view "${fileContext}": unclosed parentheses in ${targetName} directive${lineContext}`,
        {
          for: 'directive',
          received: `${targetName}(`,
          expected: `matching ')'`,
          tip: `add closing ')' to ${targetName} directive`
        }
      );
    }
    return endIdx;
  }

  #throwUnexpectedDirective(t, viewName, received, expected, tip, orphaned = false) {
    throw new DiagnosticError(
      `failed to compile view "${t.file || viewName}": ${orphaned ? `orphaned ${received} without matching @if` : `unexpected ${received} directive`} at line ${t.line}`,
      {
        for: 'directive',
        received,
        expected,
        tip
      }
    );
  }

  #loopPreamble(tokens, ti, t, directive, loopId) {
    const usesMeta = this.#loopUsesMeta(tokens, ti);
    const [iter, arr] = this.#splitLoopHeader(t.val);
    const iterName = this.#validateLoopIter(iter, directive, t.file, t.line);
    const hasAsyncExpr = ViewCompiler.#hasAsyncToken(arr);
    const trimmedArr = arr.trim();
    const alreadyAwaited = trimmedArr.startsWith('await ') || trimmedArr.startsWith('await(');
    const arrExpr = hasAsyncExpr && !alreadyAwaited ? `await (${arr})` : arr;
    const metaInit = usesMeta ? `let __idx_${loopId} = 0; ` : '';
    // the index advances in the loop header so a continue in the body cannot skip it
    const metaBody = usesMeta ? `const $index = __idx_${loopId}++; const $first = $index === 0; const $last = $index === __len_${loopId} - 1; ` : '';
    // iterators without length or size are materialized so $last can be computed
    const lenInit = usesMeta ? `if (__arr_${loopId} && __arr_${loopId}.length === undefined && __arr_${loopId}.size === undefined && typeof __arr_${loopId}[Symbol.iterator] === 'function') { __arr_${loopId} = Array.from(__arr_${loopId}); } const __len_${loopId} = (__arr_${loopId} && (__arr_${loopId}.length ?? __arr_${loopId}.size)) ?? 0; ` : '';
    const escapedArr = arr.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\${/g, '\\${');
    const iterCheck = `if (__arr_${loopId} && typeof __arr_${loopId}[Symbol.asyncIterator] === 'function' && typeof __arr_${loopId}[Symbol.iterator] !== 'function') { throw new Error(\`${escapedArr} is an async iterable and cannot be iterated directly in views; await or resolve it to an array first\`); } `;
    return { usesMeta, iterName, hasAsyncExpr, arrExpr, metaInit, metaBody, lenInit, iterCheck };
  }

  #loopUsesMeta(tokens, startIndex) {
    let depth = 1;
    for (let i = startIndex + 1; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.type === 'foreach' || tok.type === 'forelse') {
        depth++;
      } else if (tok.type === 'endforeach' || tok.type === 'endforelse') {
        depth--;
        if (depth === 0) break;
      }
      const val = tok.val || '';
      if (val.includes('$index') || val.includes('$first') || val.includes('$last')) {
        return true;
      }
    }
    return false;
  }

  #compileLogic(tokens, viewName = 'view') {
    let hasAsync = false;
    let hasTranslationDirective = false;
    let stack = [];
    let exprCounter = 0;
    const isLocal = this.env === 'local';

    const rootLevelLines = [];

    let pushBuf = [];
    const optimizePushBuf = (items) => {
      if (items.length <= 1) return items;
      const optimized = [];
      let currentParts = null;

      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (typeof item === 'string' && item.startsWith('`') && item.endsWith('`') && !item.slice(1, -1).includes('`')) {
          const raw = item.slice(1, -1);
          if (currentParts === null) {
            currentParts = [raw];
          } else {
            currentParts.push(raw);
          }
        } else {
          if (currentParts !== null) {
            optimized.push(`\`${currentParts.join('')}\``);
            currentParts = null;
          }
          optimized.push(item);
        }
      }

      if (currentParts !== null) {
        optimized.push(`\`${currentParts.join('')}\``);
      }
      return optimized;
    };

    const flushPushBuf = () => {
      if (pushBuf.length > 0) {
        const optimized = optimizePushBuf(pushBuf);
        rootLevelLines.push(`__out += ${optimized.join(' + ')};\n`);
        pushBuf = [];
      }
    };

    const pushLine = (code, sourceLine, sourceFile, sourceExpr = '', autoIncrement = false) => {
      flushPushBuf();
      if (isLocal && sourceLine) {
        const encodedExpr = sourceExpr ? Buffer.from(sourceExpr).toString('base64') : '';
        const incSuffix = autoIncrement ? ':1' : '';
        rootLevelLines.push(`// __SL:${sourceFile || ''}:${sourceLine}:${encodedExpr}${incSuffix}__\n`);
      }
      rootLevelLines.push(code);
    };

    let insideJsBlock = false;
    const htmlContextState = ViewCompiler.#newHtmlContextState();
    let jsBlockTokens = [];
    let jsBlockStartLine = null;
    let jsBlockFile = null;

    const paginationStack = [];
    for (const t of tokens) {
      if (t.type === 'pagination') {
        paginationStack.push(t);
      } else if (t.type === 'endpagination') {
        if (paginationStack.length > 0) {
          const matching = paginationStack.pop();
          matching.hasEnd = true;
        }
      }
    }

    for (let ti = 0; ti < tokens.length; ti++) {
      const t = tokens[ti];

      if (insideJsBlock) {
        if (t.type === 'endjs') {
          const blockRaw = jsBlockTokens.map(tok => tok.text).join('');
          if (ViewCompiler.#hasAsyncToken(blockRaw)) hasAsync = true;
          const startLine = jsBlockTokens[0]?.line || jsBlockStartLine;
          const startFile = jsBlockTokens[0]?.file || jsBlockFile;
          pushLine(blockRaw + '\n', startLine, startFile, '@js', true);
          insideJsBlock = false;
          jsBlockStartLine = null;
          jsBlockFile = null;
        } else {
          const text = t.type === 'text' ? t.val
            : t.type === 'expr' ? (t.escape ? `{{ ${t.val} }}` : `{!! ${t.val} !!}`)
            : (t.val !== undefined ? `@${t.type}(${t.val})` : `@${t.type}`);
          jsBlockTokens.push({ text, line: t.line, file: t.file });
        }
        continue;
      }

      if (t.type === 'raw' || t.type === 'text') {
        let rawVal = t.val;
        if (isLocal && rawVal.includes('<script')) {
          const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
          let match;
          let newText = '';
          let lastIdx = 0;
          while ((match = re.exec(rawVal)) !== null) {
            const attrs = match[1] || '';
            const scriptContent = match[2] || '';
            const isExecutableJs = !attrs.includes('type=') ||
              attrs.includes('type="text/javascript"') ||
              attrs.includes("type='text/javascript'") ||
              attrs.includes('type="module"') ||
              attrs.includes("type='module'");
            if (isExecutableJs && !attrs.includes('data-view=') && !attrs.includes('data-source-file=')) {
              const prefix = rawVal.substring(0, match.index);
              const scriptLine = (t.line || 1) + (prefix.split('\n').length - 1);
              const viewFile = t.file || viewName;
              const cleanView = viewFile.replace(/\.d$/, '');
              const pad = scriptContent.startsWith('\n') ? '' : '\n';
              const attrStr = attrs ? ` ${attrs.trim()}` : '';
              const newTag = `<script data-view="${cleanView}.d" data-source-line="${scriptLine}"${attrStr}>${pad}${scriptContent}\n//# sourceURL=/views/${cleanView}\n</script>`;
              newText += rawVal.substring(lastIdx, match.index) + newTag;
            } else {
              newText += rawVal.substring(lastIdx, match.index) + match[0];
            }
            lastIdx = match.index + match[0].length;
          }
          newText += rawVal.substring(lastIdx);
          rawVal = newText;
        }

        ViewCompiler.#advanceHtmlContext(htmlContextState, rawVal);

        const emitRawSegment = (str) => {
          if (!str) return;
          let s = str.replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${');
          if (s) pushBuf.push(`\`${s}\``);
        };

        const emitRawWithMarkers = (str) => {
          if (!str) return;
          if (str.includes('<!-- __CSRF_FIELD__ -->')) {
            const parts = str.split(/(<!-- __CSRF_FIELD__ -->)/g);
            for (let pi = 0; pi < parts.length; pi++) {
              const part = parts[pi];
              if (part === '<!-- __CSRF_FIELD__ -->') {
                pushBuf.push('csrfField');
              } else {
                emitRawSegment(part);
              }
            }
          } else {
            emitRawSegment(str);
          }
        };

        if (rawVal.includes('<!-- __STATIC_HEAD__ -->')) {
          const segments = rawVal.split(/(<!-- __STATIC_HEAD__ -->)/g);
          for (let si = 0; si < segments.length; si++) {
            const seg = segments[si];
            if (seg === '<!-- __STATIC_HEAD__ -->') {
              pushBuf.push('STATIC_HEAD_FINAL');
            } else {
              emitRawWithMarkers(seg);
            }
          }
        } else {
          emitRawWithMarkers(rawVal);
        }
      } else if (t.type === 'expr') {
        const expr = t.escape
          ? ViewCompiler.#contextExpr(t, ViewCompiler.#currentExprContext(htmlContextState))
          : `('' + ((${t.val}) ?? ''))`;
        ViewCompiler.#advanceExprContext(htmlContextState);
        const raw = t.escape ? `{{ ${t.val} }}` : `{!! ${t.val} !!}`;
        const exprAsync = ViewCompiler.#hasAsyncToken(t.val);
        if (exprAsync) hasAsync = true;
        if (!isLocal && !exprAsync) {
          pushBuf.push(expr);
        } else {
          pushLine(`__out += ${expr};\n`, t.line, t.file, raw);
        }
      } else if (t.type === 't') {
        hasTranslationDirective = true;
        // sync emit unless the arguments themselves carry async work, the sync path loads a missing dictionary once and then serves from cache
        if (ViewCompiler.#hasAsyncToken(t.val)) {
          hasAsync = true;
          pushLine(`__out += await t(typeof __req !== 'undefined' ? __req : null, ${t.val});\n`, t.line, t.file, `@t(${t.val})`);
        } else {
          pushLine(`__out += __translateSync(typeof __req !== 'undefined' ? __req : null, ${t.val});\n`, t.line, t.file, `@t(${t.val})`);
        }
        ViewCompiler.#advanceExprContext(htmlContextState);
      } else if (t.type === 'ruby') {
        if (ViewCompiler.#hasAsyncToken(t.val)) hasAsync = true;
        const expr = `ruby(${t.val})`;
        pushLine(`__out += ${expr};\n`, t.line, t.file, `@ruby(${t.val})`);
        ViewCompiler.#advanceExprContext(htmlContextState);
      } else if (t.type === 'json') {
        if (ViewCompiler.#hasAsyncToken(t.val)) hasAsync = true;
        const expr = `String(JSON.stringify(${t.val}) || 'null').replace(/</g, '\\\\u003c').replace(/>/g, '\\\\u003e').replace(/&/g, '\\\\u0026').replace(/\\x27/g, '\\\\u0027').replace(/\\\\"/g, '\\\\u0022').replace(/\\u2028/g, '\\\\u2028').replace(/\\u2029/g, '\\\\u2029')`;
        pushLine(`__out += ${expr};\n`, t.line, t.file, `@json(${t.val})`);
        ViewCompiler.#advanceExprContext(htmlContextState);
      } else if (t.type === 'js_block') {
        insideJsBlock = true;
        jsBlockTokens = [];
        jsBlockStartLine = t.line;
        jsBlockFile = t.file;
        ViewCompiler.#advanceExprContext(htmlContextState);
      } else if (t.type === 'js') {
        if (t.val !== undefined) {
          if (ViewCompiler.#hasAsyncToken(t.val)) hasAsync = true;
          pushLine(t.val + '\n', t.line, t.file, `@js(${t.val})`);
          ViewCompiler.#advanceExprContext(htmlContextState);
        }
      } else if (t.type === 'if') {
        const cond = t.val;
        const condAsync = ViewCompiler.#hasAsyncToken(cond);
        if (condAsync) hasAsync = true;
        stack.push({ type: 'if', line: t.line, file: t.file, expr: `@if(${cond})` });
        pushLine(`if (${condAsync ? 'await ' : ''}(${cond})) {\n`, t.line, t.file, `@if(${cond})`);
      } else if (t.type === 'elseif') {
        if (stack.length === 0 || stack.at(-1).type !== 'if' || stack.at(-1).hasElse) {
          const top = stack.at(-1);
          this.#throwUnexpectedDirective(t, viewName, '@elseif', '@if', top ? (top.hasElse ? 'an @elseif directive cannot appear after @else' : `an @elseif directive can only appear inside an @if block (currently inside @${top.type} from line ${top.line})`) : 'an @elseif directive requires a preceding @if block', true);
        }
        const cond = t.val;
        const condAsync = ViewCompiler.#hasAsyncToken(cond);
        if (condAsync) hasAsync = true;
        pushLine(`} else if (${condAsync ? 'await ' : ''}(${cond})) {\n`, t.line, t.file, `@elseif(${cond})`);
      } else if (t.type === 'else') {
        if (stack.length === 0 || stack.at(-1).type !== 'if' || stack.at(-1).hasElse) {
          const top = stack.at(-1);
          this.#throwUnexpectedDirective(t, viewName, '@else', '@if', top ? (top.hasElse ? 'an @else directive cannot appear after another @else' : `an @else directive can only appear inside an @if block (currently inside @${top.type} from line ${top.line})`) : 'an @else directive requires a preceding @if block', true);
        }
        stack.at(-1).hasElse = true;
        pushLine(`} else {\n`, t.line, t.file, '@else');
      } else if (t.type === 'endif') {
        if (stack.length === 0 || stack.at(-1).type !== 'if') {
          const top = stack.at(-1);
          this.#throwUnexpectedDirective(t, viewName, '@endif', top ? `@end${top.type}` : 'no unmatched @endif', top ? `close the open @${top.type} from line ${top.line} first` : 'remove the unmatched @endif directive');
        }
        stack.pop();
        pushLine(`}\n`, t.line, t.file, '@endif');
      } else if (t.type === 'foreach') {
        const loopId = exprCounter++;
        const { usesMeta, iterName, hasAsyncExpr, arrExpr, metaInit, metaBody, lenInit, iterCheck } = this.#loopPreamble(tokens, ti, t, 'foreach', loopId);
        if (hasAsyncExpr) hasAsync = true;

        stack.push({ type: 'foreach', loopId, usesMeta, line: t.line, file: t.file, expr: `@foreach(${t.val})` });
        pushLine(`let __arr_${loopId} = ${arrExpr}; ${iterCheck}${lenInit}${metaInit}for (const ${iterName} of __arr_${loopId}) { ${metaBody}\n`, t.line, t.file, `@foreach(${t.val})`);
      } else if (t.type === 'endforeach') {
        if (stack.length === 0 || stack.at(-1).type !== 'foreach') {
          const top = stack.at(-1);
          this.#throwUnexpectedDirective(t, viewName, '@endforeach', top ? `@end${top.type}` : 'no unmatched @endforeach', top ? `close the open @${top.type} from line ${top.line} first` : 'remove the unmatched @endforeach directive');
        }
        stack.pop();
        pushLine(`}\n`, t.line, t.file, '@endforeach');
      } else if (t.type === 'for') {
        stack.push({ type: 'for', line: t.line, file: t.file, expr: `@for(${t.val})` });
        pushLine(`for (${t.val}) {\n`, t.line, t.file, `@for(${t.val})`);
      } else if (t.type === 'endfor') {
        if (stack.length === 0 || stack.at(-1).type !== 'for') {
          const top = stack.at(-1);
          this.#throwUnexpectedDirective(t, viewName, '@endfor', top ? `@end${top.type}` : 'no unmatched @endfor', top ? `close the open @${top.type} from line ${top.line} first` : 'remove the unmatched @endfor directive');
        }
        stack.pop();
        pushLine(`}\n`, t.line, t.file, '@endfor');
      } else if (t.type === 'forelse') {
        const loopId = exprCounter++;
        const { usesMeta, iterName, hasAsyncExpr, arrExpr, metaInit, metaBody, lenInit, iterCheck } = this.#loopPreamble(tokens, ti, t, 'forelse', loopId);
        if (hasAsyncExpr) hasAsync = true;

        stack.push({ type: 'forelse', loopId, usesMeta, state: 'loop', line: t.line, file: t.file, expr: `@forelse(${t.val})` });
        pushLine(`
             let __arr_${loopId} = ${arrExpr};
             ${iterCheck}
             ${lenInit}let __cnt_${loopId} = 0;
             ${metaInit}if (__arr_${loopId} && (Array.isArray(__arr_${loopId}) ? __arr_${loopId}.length > 0 : typeof __arr_${loopId}[Symbol.iterator] === 'function')) {
               for (const ${iterName} of __arr_${loopId}) {
                 ${metaBody}__cnt_${loopId}++;
           `, t.line, t.file, `@forelse(${t.val})`);
      } else if (t.type === 'empty') {
        if (stack.length === 0 || stack.at(-1).type !== 'forelse' || stack.at(-1).state !== 'loop') {
          this.#throwUnexpectedDirective(t, viewName, '@empty', '@endforelse or within a @forelse block', 'ensure @empty is placed directly inside a @forelse block before @endforelse');
        }
        const frame = stack.at(-1);
        frame.state = 'empty';
        pushLine(`
                 }
             }
             if (__cnt_${frame.loopId} === 0) {
           `, t.line, t.file, '@empty');
      } else if (t.type === 'endforelse') {
        if (stack.length === 0 || stack.at(-1)?.type !== "forelse") {
          const top = stack.at(-1);
          this.#throwUnexpectedDirective(t, viewName, '@endforelse', top ? `@end${top.type}` : 'no unmatched @endforelse', top ? `close the open @${top.type} from line ${top.line} first` : 'remove the unmatched @endforelse directive');
        }
        const frame = stack.pop();
        if (frame.state === 'loop') {
          throw new DiagnosticError(
            `failed to compile view "${t.file || viewName}": missing @empty directive in @forelse block at line ${t.line}`,
            {
              for: 'directive',
              received: '@endforelse',
              expected: '@empty',
              tip: `a @forelse block started at line ${frame.line} requires an @empty directive before @endforelse (or use @foreach if no fallback is needed)`
            }
          );
        }
        pushLine(`}\n`, t.line, t.file, '@endforelse');
      } else if (t.type === 'pagination') {
        const pId = exprCounter++;
        if (ViewCompiler.#hasAsyncToken(t.val)) hasAsync = true;
        if (!t.hasEnd) {
          pushLine(`
               {
                 const [__res_${pId}, __isSpa_${pId} = false, __target_${pId} = null] = [${t.val}];
                 const __p_${pId} = __res_${pId};
                 const __pLast_${pId} = __p_${pId}?.last_page ?? __p_${pId}?.lastPage ?? 1;
                 if (__pLast_${pId} > 1) {
                   __out += Paginator.renderHtml(__p_${pId}, { isSpa: __isSpa_${pId}, target: __target_${pId} });
                 }
               }
             `, t.line, t.file, `@pagination(${t.val})`);
        } else {
          stack.push({ type: 'pagination', pId, line: t.line, file: t.file, expr: `@pagination(${t.val})` });
          pushLine(`
               const [__res_${pId}, __isSpa_${pId} = false, __target_${pId} = null] = [${t.val}];
               const __p_${pId} = __res_${pId};
               const __out_idx_${pId} = __out.length;
               {
                 const prev = __p_${pId}?.prev_page_url ?? __p_${pId}?.prevPageUrl ?? null;
                 const next = __p_${pId}?.next_page_url ?? __p_${pId}?.nextPageUrl ?? null;
                 const current = __p_${pId}?.current_page ?? __p_${pId}?.currentPage ?? 1;
                 const last = __p_${pId}?.last_page ?? __p_${pId}?.lastPage ?? 1;
                 const total = __p_${pId}?.total ?? 0;
                 const perPage = __p_${pId}?.per_page ?? __p_${pId}?.perPage ?? 10;
                 const paginator = __p_${pId};
             `, t.line, t.file, `@pagination(${t.val})`);
        }
      } else if (t.type === 'endpagination') {
        if (stack.length === 0 || stack.at(-1)?.type !== 'pagination') {
          const top = stack.at(-1);
          this.#throwUnexpectedDirective(t, viewName, '@endpagination', top ? `@end${top.type}` : 'no unmatched @endpagination', top ? `close the open @${top.type} from line ${top.line} first` : 'remove the unmatched @endpagination directive');
        }
        const frame = stack.pop();
        const pId = frame.pId;
        pushLine(`
             }
             const __pageContent_${pId} = __out.slice(__out_idx_${pId});
             __out = __out.slice(0, __out_idx_${pId});
             const __pLast_${pId} = __p_${pId}?.last_page ?? __p_${pId}?.lastPage ?? 1;
             if (__pLast_${pId} > 1) {
               if (__pageContent_${pId}.trim() === "") {
                 __out += Paginator.renderHtml(__p_${pId}, { isSpa: __isSpa_${pId}, target: __target_${pId} });
               } else {
                 __out += __pageContent_${pId};
               }
             }
           `, t.line, t.file, '@endpagination');
      }
    }

    if (insideJsBlock) {
      throw new DiagnosticError(
        `failed to compile view "${viewName}": unclosed @js block starting at line ${jsBlockStartLine || 1}`,
        {
          for: 'directive',
          received: '@js',
          expected: '@endjs',
          tip: 'add @endjs to close the JavaScript block'
        }
      );
    }

    if (stack.length > 0) {
      const unclosed = stack.at(-1);
      throw new DiagnosticError(
        `failed to compile view "${unclosed.file || viewName}": unclosed @${unclosed.type} directive at line ${unclosed.line}`,
        {
          for: 'directive',
          received: unclosed.expr || `@${unclosed.type}`,
          expected: `@end${unclosed.type}`,
          tip: `add a matching @end${unclosed.type} directive on or after line ${unclosed.line}`
        }
      );
    }

    flushPushBuf();

    const flatBody = rootLevelLines.join('');
    const usedVars = extractFreeIdentifiers(flatBody, ViewCompiler.#RESERVED_WORDS);

    let destructureLine = "";
    if (usedVars.length > 0) {
      destructureLine = `let { ${usedVars.join(', ')} } = typeof data !== 'undefined' ? data : {};\n`;
    }

    const compiledOrchestrator = `
${destructureLine}
${flatBody}
    `;

    return { processed: compiledOrchestrator, flatBody, hasAsync, hasTranslationDirective, usedVars };
  }
}