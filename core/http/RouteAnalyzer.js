/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import {
  scanJs,
  parseModuleImports,
  extractLocalDeclarations,
  resolveRelativeImport,
  findMatchingBrace,
  stepNonCode,
  updateTplBrace,
  splitTopLevelParams,
  findTopLevelIndex,
  consumeQuotedEnd,
  isIdentStart,
  isIdentCont,
  isWhitespace
} from '../support/Scanner.js';
import { walkDirSync, normalizeDotName, isCodeFile, stripCodeExtension } from '../support/InternalHelpers.js';
import {
  SESSION_SIGNALS_LIST,
  PREVIOUS_URL_SIGNALS_LIST,
  FLASH_SIGNALS_LIST,
  LOCALE_JS_SIGNALS_LIST,
  containsSignal
} from '../views/ViewAnalyzer.js';

const KNOWN_SYNC_BARE_CALLS = new Set([
  'json', 'render', 'status', 'redirect', 'back', 'abort', 'cookie',
  'route', 'url', 'asset', 'storage', 'escapeHtml', 'escapeJs', 'ruby',
  'validate', 'sanitizeBody', 'isEmpty', 'old', 'routeIs', 'app',
  'get', 'set', 'has', 'forget', 'now', 'formatTime', 'formatDate',
  'isUndefined', 'isNull', 'isBoolean', 'isNumber', 'isInteger', 'isString',
  'isArray', 'isObject', 'isFunction', 'move', 'remove', 'replace',
  'limit', 'uniquify', 'random', 'arrayFirst', 'arrayLast', 'pluck', 'merge',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURI', 'encodeURIComponent',
  'decodeURI', 'decodeURIComponent', 'String', 'Number', 'Boolean', 'Array',
  'Object', 'Date', 'Math', 'RegExp', 'Map', 'Set', 'WeakMap', 'WeakSet',
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError',
  'Symbol', 'BigInt', 'console', 'Buffer', 'atob', 'btoa', 'URL', 'URLSearchParams'
]);

const JS_CALL_KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'throw',
  'typeof', 'void', 'delete', 'await', 'async', 'import', 'new', 'super', 'class', 'with'
]);

const NON_ALIAS_TOKENS = new Set([
  ...JS_CALL_KEYWORDS,
  'true', 'false', 'null', 'undefined', 'NaN', 'Infinity', 'this'
]);

const KNOWN_SYNC_NAMESPACES = new Set([
  'Config', 'Math', 'JSON', 'Object', 'Array', 'Date', 'String', 'Number',
  'RegExp', 'Locale', 'Log', 'Route', 'RequestContext', 'Paginator', 'Helpers', 'ShieldGuard',
  'Buffer', 'console', 'process', 'Intl', 'URL', 'URLSearchParams',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError'
]);

const SAFE_REQ_ROOT_PROPS = new Set([
  'params', 'query', 'body', 'headers', 'cookies', 'files', 'flash', 'user',
  'previousUrl', 'session', 'url', 'originalUrl', 'path', 'method', 'ip', 'locale'
]);

const REQ_ASYNC_METHODS = ['json', 'form', 'flushSession'];
const REQ_ASYNC_METHOD_SET = new Set(REQ_ASYNC_METHODS);
const REQ_ASYNC_PATTERN = REQ_ASYNC_METHODS.join('|');
const PROMISE_CHAIN_METHODS = new Set(['then', 'catch', 'finally']);
const ASYNC_FACADE_METHODS = new Set(['login', 'logout', 'flush']);
const SESSION_ASYNC_METHODS = new Set([
  'get', 'set', 'put', 'forget', 'flash', 'permanent', 'all', 'has', 'flush', 'regenerate'
]);
const FLASH_CHAIN_METHODS = new Set(['with', 'withErrors', 'withInput']);

const ASYNC_SIGNALS_RE = [
  /\basync(?=\s|\(|[A-Za-z0-9_$*])/,
  /\bawait\b/,
  /\bnew\s+Promise\b/,
  /\bPromise\s*\./,
  /\.(?:then|catch|finally)\s*\(/,
  /\bfetch\s*\(/,
  /\bimport\s*\(/,
  /\b(?:DB|Job)\s*\./,
  /\bAuth\s*\.\s*(?:login|logout|flush)\s*\(/,
  /\bSession\s*\.\s*(?:get|set|put|forget|flash|permanent|all|has|flush|regenerate)\s*\(/,
  /\bLocale\s*\.\s*set\s*\(/,
  /\bt\s*\(/
];

const BODY_DESTRUCTURE_RE = /\{[^}]*\b(?:body|files)\b[^}]*\}/;

const BODY_SIGNALS_LIST = [
  /\??\.\s*(?:body|files)\b/,
  /\??\.\s*(?:file|hasFile)\s*\(/,
  BODY_DESTRUCTURE_RE,
  /\bvalidate\s*\(/,
  /\bsanitizeBody\s*\(/,
  /\bRequestContext\s*\.\s*get\s*\(/
];

export { SESSION_SIGNALS_LIST, PREVIOUS_URL_SIGNALS_LIST, FLASH_SIGNALS_LIST, containsSignal };

function _markConservativeFlags(state) {
  state.isHandlerAsync = true;
  state.needsSession = true;
  state.needsPreviousUrl = true;
  state.needsLocale = true;
  if (state.isMutating) state.needsBody = true;
}

function _skipWs(code, idx) {
  while (idx < code.length && isWhitespace(code[idx])) idx++;
  return idx;
}

// a return annotation sits between the params and the body, so skip `: Type` up to the body brace or arrow
function _skipTypeAnnotation(code, idx) {
  let p = _skipWs(code, idx);
  if (code[p] !== ':') return p;
  p = _skipWs(code, p + 1);
  const typeStart = p;
  let angle = 0;
  while (p < code.length) {
    const c = code[p];
    if (c === '<') {
      angle++;
    } else if (c === '>') {
      if (angle > 0) angle--;
    } else if (angle === 0) {
      if (c === '{') {
        // a leading object type is still a type, a brace after it is the body
        if (p === typeStart) {
          const braceEnd = findMatchingBrace(code, p);
          if (braceEnd === -1) return p;
          p = braceEnd + 1;
          continue;
        }
        return p;
      }
      if (c === '=' && code[p + 1] === '>') return p;
    }
    p++;
  }
  return p;
}

function _readIdent(code, idx, allowHash = false) {
  if (idx >= code.length) return null;
  let start = idx;
  if (allowHash && code[idx] === '#') {
    if (!isIdentStart(code[idx + 1])) return null;
    idx++;
  } else if (!isIdentStart(code[idx])) {
    return null;
  }
  while (idx < code.length && isIdentCont(code[idx])) idx++;
  return { name: code.slice(start, idx), endIdx: idx };
}

function _readPrevIdent(code, endExclusive, allowHash = false) {
  let start = endExclusive - 1;
  while (start >= 0 && isIdentCont(code[start])) start--;
  let wordStart = start + 1;
  if (wordStart >= endExclusive) return null;
  if (!isIdentStart(code[wordStart])) return null;
  if (allowHash && start >= 0 && code[start] === '#') {
    wordStart = start;
    start--;
  }
  if (start >= 0 && isIdentCont(code[start])) return null;
  return { name: code.slice(wordStart, endExclusive), startIdx: wordStart };
}

function _isRenderCallSite(code, idx) {
  if (idx > 0 && (isIdentCont(code[idx - 1]) || code[idx - 1] === '#')) return -1;
  let p = idx - 1;
  while (p >= 0 && isWhitespace(code[p])) p--;
  if (p >= 0 && code[p] === '.') {
    let q = p - 1;
    while (q >= 0 && isWhitespace(code[q])) q--;
    let rStart = q;
    while (rStart >= 0 && isIdentCont(code[rStart])) rStart--;
    const receiver = code.slice(rStart + 1, q + 1);
    if (receiver !== 'res' && receiver !== 'views') return -1;
    if (rStart >= 0 && (code[rStart] === '.' || code[rStart] === '#' || isIdentCont(code[rStart]))) return -1;
  } else if (p >= 0 && isIdentCont(code[p])) {
    let wStart = p;
    while (wStart >= 0 && isIdentCont(code[wStart])) wStart--;
    if (code.slice(wStart + 1, p + 1) === 'function') return -1;
  }
  const parenIdx = _skipWs(code, idx + 6);
  if (code[parenIdx] !== '(') return -1;
  return _isDefinitionNotCall(code, parenIdx) ? -1 : parenIdx;
}

function _readStaticRenderViewName(code, openParenIdx) {
  const argStart = _skipWs(code, openParenIdx + 1);
  const quote = code[argStart];
  if (quote !== "'" && quote !== '"' && quote !== '`') return null;
  const quoteEnd = consumeQuotedEnd(code, argStart, quote);
  const afterArg = _skipWs(code, quoteEnd);
  if (code[afterArg] !== ',' && code[afterArg] !== ')') return null;
  const viewName = code.slice(argStart + 1, quoteEnd - 1);
  if (quote === '`' && viewName.includes('${')) return null;
  return /^[a-zA-Z0-9_./-]+$/.test(viewName) ? normalizeDotName(viewName) : null;
}

export function extractRenderInfo(strippedComments, strippedStrings, explicitViews = []) {
  const detectedViewNames = [];
  let staticCount = 0;
  let totalCalls = 0;
  const state = { i: 0, inString: false, stringChar: null, tplBraces: [] };

  while (state.i < strippedComments.length) {
    if (stepNonCode(strippedComments, state, 0)) continue;
    const idx = state.i;
    const c = strippedComments[idx];
    if (updateTplBrace(state, c)) { state.i++; continue; }

    const isRender = c === 'r' && strippedComments.startsWith('render', idx) && !isIdentCont(strippedComments[idx + 6]);
    const openParenIdx = isRender ? _isRenderCallSite(strippedComments, idx) : -1;
    if (openParenIdx === -1) { state.i++; continue; }

    totalCalls++;
    const viewName = _readStaticRenderViewName(strippedComments, openParenIdx);
    if (viewName) {
      staticCount++;
      if (!detectedViewNames.includes(viewName)) detectedViewNames.push(viewName);
    }
    state.i = openParenIdx + 1;
  }

  const hasBareRenderRef = /(?:^|[^\w$.#])(?:(?:res|views)\s*\.\s*)?render(?=\s*(?:[,);\}]|$))/.test(strippedStrings)
    && !/\bfunction\s+render\b/.test(strippedStrings);
  const hasExplicit = Array.isArray(explicitViews) && explicitViews.length > 0;
  const hasDynamicRender = !hasExplicit && (totalCalls > staticCount || (hasBareRenderRef && staticCount === 0));
  return { detectedViewNames, hasDynamicRender };
}

function _findArrowExpressionEnd(code, startIdx) {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  const state = { i: startIdx, inString: false, stringChar: null, tplBraces: [] };

  while (state.i < code.length) {
    if (stepNonCode(code, state, startIdx)) continue;
    const c = code[state.i];
    if (updateTplBrace(state, c)) { state.i++; continue; }
    if (c === '(') paren++;
    else if (c === ')') { if (paren === 0) return state.i; paren--; }
    else if (c === '{') brace++;
    else if (c === '}') { if (brace === 0) return state.i; brace--; }
    else if (c === '[') bracket++;
    else if (c === ']') { if (bracket === 0) return state.i; bracket--; }
    else if ((c === ';' || c === ',') && paren === 0 && brace === 0 && bracket === 0) return state.i;
    state.i++;
  }
  return code.length;
}

function _findDeclaratorEnd(code, startIdx, stopAtComma = true) {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  const state = { i: startIdx, inString: false, stringChar: null, tplBraces: [] };

  while (state.i < code.length) {
    if (stepNonCode(code, state, startIdx)) continue;
    const c = code[state.i];
    if (updateTplBrace(state, c)) { state.i++; continue; }
    if (c === '(') paren++;
    else if (c === ')') { if (paren > 0) paren--; }
    else if (c === '{') brace++;
    else if (c === '}') { if (brace === 0) return state.i; brace--; }
    else if (c === '[') bracket++;
    else if (c === ']') { if (bracket > 0) bracket--; }
    else if (paren === 0 && brace === 0 && bracket === 0) {
      if (c === ';') return state.i;
      if (stopAtComma && c === ',') return state.i;
      if (c === '\n') {
        const nextPos = _skipWs(code, state.i + 1);
        const nextCh = code[nextPos];
        if (!nextCh || (nextCh !== '.' && nextCh !== '?' && nextCh !== ':' && nextCh !== '+' && nextCh !== '-' && nextCh !== '*' && nextCh !== '&' && nextCh !== '|')) {
          return state.i;
        }
      }
    }
    state.i++;
  }
  return code.length;
}

function _skipTopLevelStatement(code, startIdx) {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  const state = { i: startIdx, inString: false, stringChar: null, tplBraces: [] };

  while (state.i < code.length) {
    if (stepNonCode(code, state, startIdx)) continue;
    const c = code[state.i];
    if (updateTplBrace(state, c)) { state.i++; continue; }
    if (c === '(') paren++;
    else if (c === ')') { if (paren > 0) paren--; }
    else if (c === '{') brace++;
    else if (c === '}') {
      if (brace > 0) {
        brace--;
        if (brace === 0 && paren === 0 && bracket === 0) return state.i + 1;
      } else {
        return state.i + 1;
      }
    } else if (c === '[') bracket++;
    else if (c === ']') { if (bracket > 0) bracket--; }
    else if (paren === 0 && brace === 0 && bracket === 0) {
      if (c === ';') return state.i + 1;
      if (c === '\n') {
        const nextPos = _skipWs(code, state.i + 1);
        const nextCh = code[nextPos];
        if (!nextCh || (nextCh !== '.' && nextCh !== '?' && nextCh !== ':' && nextCh !== '[' && nextCh !== '(')) {
          return state.i + 1;
        }
      }
    }
    state.i++;
  }
  return code.length;
}

function _extractBodyAfterParams(code, afterParamIdx) {
  const pos = _skipTypeAnnotation(code, afterParamIdx);
  if (code.slice(pos, pos + 2) === '=>') {
    const bodyStart = _skipWs(code, pos + 2);
    if (code[bodyStart] === '{') {
      const end = findMatchingBrace(code, bodyStart);
      if (end === -1) return null;
      return { body: code.slice(bodyStart + 1, end), endIdx: end + 1 };
    }
    const end = _findArrowExpressionEnd(code, bodyStart);
    return { body: code.slice(bodyStart, end), endIdx: end };
  }
  if (code[pos] === '{') {
    const end = findMatchingBrace(code, pos);
    if (end === -1) return null;
    return { body: code.slice(pos + 1, end), endIdx: end + 1 };
  }
  return null;
}

function _parseArrowAt(code, idx) {
  let p = _skipWs(code, idx);
  let isAsync = false;
  const kw = _readIdent(code, p);
  if (kw && kw.name === 'async') {
    const afterAsync = _skipWs(code, kw.endIdx);
    if (code[afterAsync] === '(' || isIdentStart(code[afterAsync])) {
      isAsync = true;
      p = afterAsync;
    }
  }
  if (code[p] === '(') {
    const parenEnd = findMatchingBrace(code, p, '(', ')');
    if (parenEnd === -1) return null;
    const afterParen = _skipTypeAnnotation(code, parenEnd + 1);
    if (code.slice(afterParen, afterParen + 2) !== '=>') return null;
    const bodyInfo = _extractBodyAfterParams(code, parenEnd + 1);
    if (!bodyInfo) return null;
    return {
      kind: 'callable',
      isAsync,
      paramsStr: code.slice(p + 1, parenEnd),
      body: bodyInfo.body,
      endIdx: bodyInfo.endIdx
    };
  }
  const paramId = _readIdent(code, p);
  if (!paramId) return null;
  const afterParam = _skipWs(code, paramId.endIdx);
  if (code.slice(afterParam, afterParam + 2) !== '=>') return null;
  const bodyInfo = _extractBodyAfterParams(code, paramId.endIdx);
  if (!bodyInfo) return null;
  return {
    kind: 'callable',
    isAsync,
    paramsStr: paramId.name,
    body: bodyInfo.body,
    endIdx: bodyInfo.endIdx
  };
}

function _parseFunctionAt(code, idx, requireName = true) {
  let p = _skipWs(code, idx);
  let isAsync = false;
  const firstKw = _readIdent(code, p);
  if (!firstKw) return null;
  if (firstKw.name === 'async') {
    isAsync = true;
    p = _skipWs(code, firstKw.endIdx);
  }
  const fnKw = firstKw.name === 'async' ? _readIdent(code, p) : firstKw;
  if (!fnKw || fnKw.name !== 'function') return null;
  p = _skipWs(code, fnKw.endIdx);
  if (code[p] === '*') {
    p = _skipWs(code, p + 1);
  }
  let name = null;
  const nameTok = _readIdent(code, p);
  if (nameTok) {
    name = nameTok.name;
    p = _skipWs(code, nameTok.endIdx);
  } else if (requireName) {
    return null;
  }
  if (code[p] !== '(') return null;
  const parenEnd = findMatchingBrace(code, p, '(', ')');
  if (parenEnd === -1) return null;
  const bodyInfo = _extractBodyAfterParams(code, parenEnd + 1);
  if (!bodyInfo) return null;
  return {
    name,
    entry: {
      kind: 'callable',
      isAsync,
      paramsStr: code.slice(p + 1, parenEnd),
      body: bodyInfo.body
    },
    endIdx: bodyInfo.endIdx
  };
}

function _extractSimpleExprEntry(code, startIdx, locals) {
  const p = _skipWs(code, startIdx);
  if (p >= code.length) return null;
  if (code[p] === '{') {
    const end = findMatchingBrace(code, p);
    if (end === -1) return null;
    return {
      entry: _parseObjectMethods(code.slice(p + 1, end), locals),
      endIdx: end + 1
    };
  }
  const arrow = _parseArrowAt(code, p);
  if (arrow) {
    const { endIdx, ...entry } = arrow;
    return { entry, endIdx };
  }
  const fnExpr = _parseFunctionAt(code, p, false);
  if (fnExpr) {
    return { entry: fnExpr.entry, endIdx: fnExpr.endIdx };
  }

  const endIdx = _findDeclaratorEnd(code, p, true);
  const tail = code.slice(p, endIdx).trim();
  const newMatch = tail.match(/^new\s+([A-Za-z_$][\w$]*)\s*(?:\([^)]*\))?$/);
  if (newMatch) {
    return { entry: { kind: 'instance', className: newMatch[1] }, endIdx };
  }
  if (/^[A-Za-z_$][\w$]*$/.test(tail) && !NON_ALIAS_TOKENS.has(tail)) {
    return {
      entry: locals?.get(tail) || { kind: 'alias', targetName: tail },
      endIdx
    };
  }
  return { entry: null, endIdx };
}

function _extractConstructorFields(body, instanceFields) {
  const cleanBody = scanJs(body, true);
  const reThisAssign = /\bthis\s*\.\s*(#?[A-Za-z_$][\w$]*)\s*=\s*([^\n;]+)/g;
  for (const m of cleanBody.matchAll(reThisAssign)) {
    const fieldName = m[1];
    const rhs = m[2].trim();
    const newMatch = rhs.match(/^new\s+([A-Za-z_$][\w$]*)\s*(?:\(|$|;)/);
    if (newMatch) {
      instanceFields.set(fieldName, { kind: 'instance', className: newMatch[1] });
      continue;
    }
    const idMatch = rhs.match(/^([A-Za-z_$][\w$]*)$/);
    if (idMatch && !NON_ALIAS_TOKENS.has(idMatch[1])) {
      instanceFields.set(fieldName, { kind: 'alias', targetName: idMatch[1] });
    }
  }
}

function _parseClassMethods(classBody, isModel, superClassName = null) {
  const methods = new Map();
  const instanceFields = new Map();
  let i = 0;

  while (i < classBody.length) {
    i = _skipWs(classBody, i);
    while (i < classBody.length && classBody[i] === ';') {
      i = _skipWs(classBody, i + 1);
    }
    if (i >= classBody.length) break;

    const c = classBody[i];
    if (c === "'" || c === '"' || c === '`') {
      i = consumeQuotedEnd(classBody, i, c);
      continue;
    }

    let isAsync = false;
    let isGetter = false;
    let isStatic = false;

    if (classBody.startsWith('static', i) && !isIdentCont(classBody[i + 6])) {
      const afterStatic = _skipWs(classBody, i + 6);
      if (classBody[afterStatic] === '{') {
        const blockEnd = findMatchingBrace(classBody, afterStatic);
        i = blockEnd === -1 ? classBody.length : blockEnd + 1;
        continue;
      }
      isStatic = true;
      i = afterStatic;
    }

    while (i < classBody.length) {
      const modTok = _readIdent(classBody, i);
      if (!modTok) break;
      const afterMod = _skipWs(classBody, modTok.endIdx);
      const nextCh = classBody[afterMod];
      const modCont = nextCh && nextCh !== '(' && nextCh !== '=' && nextCh !== ';' && nextCh !== ':';
      if (!modCont) break;
      if (modTok.name === 'static') isStatic = true;
      else if (modTok.name === 'async') isAsync = true;
      else if (modTok.name === 'get') isGetter = true;
      else if (modTok.name === 'set') { }
      else break;
      i = afterMod;
    }

    if (classBody[i] === '*') i = _skipWs(classBody, i + 1);

    if (classBody[i] === '[') {
      const compEnd = findMatchingBrace(classBody, i, '[', ']');
      i = compEnd === -1 ? classBody.length : _skipWs(classBody, compEnd + 1);
      if (classBody[i] === '(') {
        const parenEnd = findMatchingBrace(classBody, i, '(', ')');
        if (parenEnd === -1) break;
        const bodyInfo = _extractBodyAfterParams(classBody, parenEnd + 1);
        i = bodyInfo ? bodyInfo.endIdx : _findDeclaratorEnd(classBody, parenEnd + 1, false) + 1;
      } else {
        i = _findDeclaratorEnd(classBody, i, false) + 1;
      }
      continue;
    }

    const nameTok = _readIdent(classBody, i, true);
    if (!nameTok) {
      i = _findDeclaratorEnd(classBody, i + 1, false) + 1;
      continue;
    }
    const memberName = nameTok.name;
    if (JS_CALL_KEYWORDS.has(memberName) && memberName !== 'constructor') {
      i = _findDeclaratorEnd(classBody, nameTok.endIdx, false) + 1;
      continue;
    }

    const afterName = _skipWs(classBody, nameTok.endIdx);
    if (classBody[afterName] === '(') {
      const parenEnd = findMatchingBrace(classBody, afterName, '(', ')');
      if (parenEnd === -1) break;
      const bodyInfo = _extractBodyAfterParams(classBody, parenEnd + 1);
      if (!bodyInfo) {
        i = parenEnd + 1;
        continue;
      }
      if (memberName === 'constructor' && !isStatic) {
        _extractConstructorFields(bodyInfo.body, instanceFields);
      } else {
        methods.set(memberName, {
          kind: 'callable',
          isAsync,
          isGetter,
          isStatic,
          paramsStr: classBody.slice(afterName + 1, parenEnd),
          body: bodyInfo.body
        });
      }
      i = bodyInfo.endIdx;
      continue;
    }

    if (classBody[afterName] === '=') {
      const parsed = _extractSimpleExprEntry(classBody, afterName + 1, null);
      if (parsed?.entry) {
        if (parsed.entry.kind === 'callable') {
          methods.set(memberName, { ...parsed.entry, isStatic });
        } else {
          instanceFields.set(memberName, parsed.entry);
        }
        i = parsed.endIdx;
      } else {
        i = _findDeclaratorEnd(classBody, afterName + 1, false) + 1;
      }
      continue;
    }

    i = _findDeclaratorEnd(classBody, afterName, false) + 1;
  }

  return { kind: 'class', methods, instanceFields, isModel, superClassName };
}

function _parseObjectMethods(objBody, locals = null) {
  const methods = new Map();
  let i = 0;

  while (i < objBody.length) {
    i = _skipWs(objBody, i);
    while (i < objBody.length && objBody[i] === ',') {
      i = _skipWs(objBody, i + 1);
    }
    if (i >= objBody.length) break;

    if (objBody.slice(i, i + 3) === '...') {
      i = _findDeclaratorEnd(objBody, i + 3, true);
      continue;
    }

    let isAsync = false;
    let isGetter = false;
    const modTok = _readIdent(objBody, i);
    if (modTok && (modTok.name === 'async' || modTok.name === 'get' || modTok.name === 'set')) {
      const afterMod = _skipWs(objBody, modTok.endIdx);
      if (objBody[afterMod] && objBody[afterMod] !== ':' && objBody[afterMod] !== ',' && objBody[afterMod] !== '(') {
        if (modTok.name === 'async') isAsync = true;
        else if (modTok.name === 'get') isGetter = true;
        i = afterMod;
      }
    }

    if (objBody[i] === '*') i = _skipWs(objBody, i + 1);

    if (objBody[i] === '[') {
      const compEnd = findMatchingBrace(objBody, i, '[', ']');
      i = compEnd === -1 ? objBody.length : _findDeclaratorEnd(objBody, compEnd + 1, true);
      continue;
    }

    const keyTok = _readIdent(objBody, i);
    if (!keyTok) {
      i = _findDeclaratorEnd(objBody, i + 1, true);
      continue;
    }
    const keyName = keyTok.name;
    const afterKey = _skipWs(objBody, keyTok.endIdx);

    if (objBody[afterKey] === '(') {
      const parenEnd = findMatchingBrace(objBody, afterKey, '(', ')');
      if (parenEnd === -1) break;
      const bodyInfo = _extractBodyAfterParams(objBody, parenEnd + 1);
      if (!bodyInfo) {
        i = parenEnd + 1;
        continue;
      }
      methods.set(keyName, {
        kind: 'callable',
        isAsync,
        isGetter,
        paramsStr: objBody.slice(afterKey + 1, parenEnd),
        body: bodyInfo.body
      });
      i = bodyInfo.endIdx;
      continue;
    }

    if (objBody[afterKey] === ':') {
      const parsed = _extractSimpleExprEntry(objBody, afterKey + 1, locals);
      if (parsed?.entry) {
        methods.set(keyName, parsed.entry);
        i = parsed.endIdx;
      } else {
        i = _findDeclaratorEnd(objBody, afterKey + 1, true);
      }
      continue;
    }

    if (objBody[afterKey] === ',' || afterKey >= objBody.length) {
      if (!NON_ALIAS_TOKENS.has(keyName)) {
        methods.set(keyName, locals?.get(keyName) || { kind: 'alias', targetName: keyName });
      }
      i = afterKey + 1;
      continue;
    }

    i = _findDeclaratorEnd(objBody, afterKey, true);
  }

  return { kind: 'object', methods, isModel: false };
}

function _parseClassDeclAt(code, startIdx, isModelDir) {
  let p = _skipWs(code, startIdx);
  const classTok = _readIdent(code, p);
  if (!classTok || classTok.name !== 'class') return null;
  p = _skipWs(code, classTok.endIdx);

  let className = null;
  let superClassName = null;
  const nextTok = _readIdent(code, p);
  if (nextTok && nextTok.name !== 'extends') {
    className = nextTok.name;
    p = _skipWs(code, nextTok.endIdx);
  }

  const extTok = _readIdent(code, p);
  if (extTok && extTok.name === 'extends') {
    p = _skipWs(code, extTok.endIdx);
    const baseParts = [];
    const baseHead = _readIdent(code, p);
    if (baseHead) {
      baseParts.push(baseHead.name);
      p = baseHead.endIdx;
      while (true) {
        const dotPos = _skipWs(code, p);
        if (code[dotPos] !== '.') break;
        const seg = _readIdent(code, _skipWs(code, dotPos + 1));
        if (!seg) break;
        baseParts.push(seg.name);
        p = seg.endIdx;
      }
      superClassName = baseParts.join('.');
      p = _skipWs(code, p);
    }
    while (p < code.length && code[p] !== '{') p++;
  }

  if (code[p] !== '{') return null;
  const braceEnd = findMatchingBrace(code, p);
  if (braceEnd === -1) return null;
  const entry = _parseClassMethods(
    code.slice(p + 1, braceEnd),
    isModelDir || superClassName === 'Model',
    superClassName
  );
  return { name: className, entry, endIdx: braceEnd + 1 };
}

function _parseVarDeclsAt(code, startIdx, isExport, locals, exports) {
  let p = _skipWs(code, startIdx);
  while (p < code.length) {
    p = _skipWs(code, p);
    if (p >= code.length || code[p] === ';') return p + 1;

    if (code[p] === '{' || code[p] === '[') {
      const open = code[p];
      const close = open === '{' ? '}' : ']';
      const patEnd = findMatchingBrace(code, p, open, close);
      if (patEnd === -1) return _findDeclaratorEnd(code, p + 1, false);
      p = _skipWs(code, patEnd + 1);
      if (code[p] === '=') {
        p = _findDeclaratorEnd(code, p + 1, true);
      }
    } else {
      const idTok = _readIdent(code, p);
      if (!idTok) return _findDeclaratorEnd(code, p + 1, false);
      p = _skipWs(code, idTok.endIdx);
      if (code[p] === '=') {
        const parsed = _extractSimpleExprEntry(code, p + 1, locals);
        if (parsed?.entry) {
          locals.set(idTok.name, parsed.entry);
          if (isExport) exports.set(idTok.name, parsed.entry);
        }
        p = parsed ? parsed.endIdx : _findDeclaratorEnd(code, p + 1, true);
      }
    }

    p = _skipWs(code, p);
    if (code[p] === ',') {
      p++;
      continue;
    }
    return code[p] === ';' ? p + 1 : p;
  }
  return p;
}

function _parseExportClauseAt(code, startIdx, filePath, locals, exports, wildcardExports) {
  let p = _skipWs(code, startIdx);
  if (code[p] === '{') {
    const closeBrace = code.indexOf('}', p + 1);
    if (closeBrace === -1) return _skipTopLevelStatement(code, p);
    const listStr = code.slice(p + 1, closeBrace);
    p = _skipWs(code, closeBrace + 1);
    let fromTarget = null;
    const fromTok = _readIdent(code, p);
    if (fromTok && fromTok.name === 'from') {
      const qPos = _skipWs(code, fromTok.endIdx);
      const q = code[qPos];
      if (q === "'" || q === '"') {
        const qEnd = consumeQuotedEnd(code, qPos, q);
        fromTarget = resolveRelativeImport(code.slice(qPos + 1, qEnd - 1), filePath);
        p = qEnd;
      }
    }
    for (const part of listStr.split(',')) {
      const clean = part.trim();
      if (!clean) continue;
      const asM = clean.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/);
      const srcName = asM ? asM[1] : clean;
      const expName = asM ? asM[2] : clean;
      if (fromTarget) {
        exports.set(expName, { kind: 'reexport', targetPath: fromTarget, exportName: srcName });
      } else if (locals.has(srcName)) {
        exports.set(expName, locals.get(srcName));
      }
    }
    return code[p] === ';' ? p + 1 : p;
  }

  if (code[p] === '*') {
    p = _skipWs(code, p + 1);
    let aliasName = null;
    const tok1 = _readIdent(code, p);
    if (tok1 && tok1.name === 'as') {
      const aliasTok = _readIdent(code, _skipWs(code, tok1.endIdx));
      if (aliasTok) {
        aliasName = aliasTok.name;
        p = _skipWs(code, aliasTok.endIdx);
      }
    }
    const fromTok = _readIdent(code, p);
    if (fromTok && fromTok.name === 'from') {
      const qPos = _skipWs(code, fromTok.endIdx);
      const q = code[qPos];
      if (q === "'" || q === '"') {
        const qEnd = consumeQuotedEnd(code, qPos, q);
        const fromTarget = resolveRelativeImport(code.slice(qPos + 1, qEnd - 1), filePath);
        if (fromTarget) {
          if (aliasName) {
            exports.set(aliasName, { kind: 'reexport', targetPath: fromTarget, exportName: '*' });
          } else if (!wildcardExports.includes(fromTarget)) {
            wildcardExports.push(fromTarget);
          }
        }
        p = qEnd;
      }
    }
    return code[p] === ';' ? p + 1 : p;
  }

  return _skipTopLevelStatement(code, p);
}

function _parseModuleDeclarations(strippedComments, filePath) {
  const locals = new Map();
  const exports = new Map();
  const wildcardExports = [];
  const isModelDir = /[/\\]models[/\\]/.test(filePath);

  let i = 0;
  while (i < strippedComments.length) {
    i = _skipWs(strippedComments, i);
    while (i < strippedComments.length && strippedComments[i] === ';') {
      i = _skipWs(strippedComments, i + 1);
    }
    if (i >= strippedComments.length) break;

    const tok = _readIdent(strippedComments, i);
    if (!tok) {
      i = _skipTopLevelStatement(strippedComments, i);
      continue;
    }

    let isExport = false;
    let isDefault = false;
    let cursor = i;
    let lead = tok;

    if (lead.name === 'export') {
      isExport = true;
      cursor = _skipWs(strippedComments, lead.endIdx);
      const afterExp = strippedComments[cursor];
      if (afterExp === '{' || afterExp === '*') {
        i = _parseExportClauseAt(strippedComments, cursor, filePath, locals, exports, wildcardExports);
        continue;
      }
      lead = _readIdent(strippedComments, cursor);
      if (lead && lead.name === 'default') {
        isDefault = true;
        cursor = _skipWs(strippedComments, lead.endIdx);
        lead = _readIdent(strippedComments, cursor);
      }
    }

    if (lead && (lead.name === 'async' || lead.name === 'function')) {
      const parsedFn = _parseFunctionAt(strippedComments, cursor, !isDefault);
      if (parsedFn) {
        if (parsedFn.name) locals.set(parsedFn.name, parsedFn.entry);
        if (isDefault) exports.set('default', parsedFn.entry);
        else if (isExport && parsedFn.name) exports.set(parsedFn.name, parsedFn.entry);
        i = parsedFn.endIdx;
        continue;
      }
    }

    if (lead && lead.name === 'class') {
      const parsedCls = _parseClassDeclAt(strippedComments, cursor, isModelDir);
      if (parsedCls) {
        if (parsedCls.name) locals.set(parsedCls.name, parsedCls.entry);
        if (isDefault) exports.set('default', parsedCls.entry);
        else if (isExport && parsedCls.name) exports.set(parsedCls.name, parsedCls.entry);
        i = parsedCls.endIdx;
        continue;
      }
    }

    if (isDefault) {
      const parsedDef = _extractSimpleExprEntry(strippedComments, cursor, locals);
      if (parsedDef?.entry) {
        exports.set('default', parsedDef.entry);
        i = parsedDef.endIdx;
        continue;
      }
      i = _skipTopLevelStatement(strippedComments, cursor);
      continue;
    }

    if (lead && (lead.name === 'const' || lead.name === 'let' || lead.name === 'var')) {
      i = _parseVarDeclsAt(strippedComments, lead.endIdx, isExport, locals, exports);
      continue;
    }

    i = _skipTopLevelStatement(strippedComments, i);
  }

  return { locals, exports, wildcardExports };
}

function _splitTopLevelParams(paramsStr) {
  return splitTopLevelParams(paramsStr);
}

function _stripParamDefault(slot) {
  const eqIdx = findTopLevelIndex(slot, '=');
  return eqIdx === -1 ? slot.trim() : slot.slice(0, eqIdx).trim();
}

// a ts param may carry `: Type` after its pattern, which must not become a binding name
function _stripParamType(slot) {
  const withoutDefault = _stripParamDefault(slot);
  const colonIdx = findTopLevelIndex(withoutDefault, ':');
  const head = colonIdx === -1 ? withoutDefault : withoutDefault.slice(0, colonIdx);
  // the optional marker is syntax, not part of the name
  return head.trim().replace(/\?$/, '');
}

function _collectBindingIds(pattern, out) {
  const stripped = _stripParamType(pattern).replace(/^\.\.\./, '').trim();
  if (/^[A-Za-z_$][\w$]*$/.test(stripped)) {
    out.add(stripped);
    return;
  }
  for (const part of _splitTopLevelParams(stripped.replace(/^[\[{]|[\]}]$/g, ''))) {
    const clean = _stripParamDefault(part).replace(/^\.\.\./, '').trim();
    if (!clean) continue;
    const colon = clean.indexOf(':');
    const rhs = colon === -1 ? clean : clean.slice(colon + 1).trim();
    if (/^[A-Za-z_$][\w$]*$/.test(rhs)) out.add(rhs);
    // malformed or exotic type text can map back to itself, recursing forever without this guard
    else if (rhs !== pattern && rhs !== stripped) _collectBindingIds(rhs, out);
  }
}

function _parseParamInfo(paramsStr) {
  const paramSet = new Set();
  if (!paramsStr) return { reqParam: 'req', resParam: 'res', paramSet };
  const slots = _splitTopLevelParams(paramsStr);
  const slotId = (idx) => {
    if (idx >= slots.length) return null;
    const lhs = _stripParamType(slots[idx]).replace(/^\.\.\./, '').trim();
    return /^[A-Za-z_$][\w$]*$/.test(lhs) ? lhs : null;
  };
  for (const slot of slots) {
    _collectBindingIds(slot, paramSet);
  }
  const reqParam = slots.length > 0 ? slotId(0) : 'req';
  const resParam = slotId(1) || 'res';
  return { reqParam, resParam, paramSet };
}

function _extractHandlerParams(sc) {
  const trimmed = sc.trimStart();
  const bareArrow = trimmed.match(/^(?:async\s+)?([A-Za-z_$][\w$]*)\s*=>/);
  if (bareArrow) return bareArrow[1];
  const header = trimmed.match(/^(?:(?:static|async|get|set)\s+)*(?:function(?:\s*\*)?\s*)?(?:[A-Za-z_$][\w$]*\s*)?\(/);
  if (!header) return 'req, res';
  const openIdx = header[0].length - 1;
  const closeIdx = findMatchingBrace(trimmed, openIdx, '(', ')');
  if (closeIdx === -1) return 'req, res';
  return trimmed.slice(openIdx + 1, closeIdx);
}

function _resolveModuleOwnerClass(mod, filePath) {
  const def = mod.exports.get('default');
  if (def?.kind === 'class' || def?.kind === 'object') {
    return { module: mod, entry: def, name: stripCodeExtension(path.basename(filePath)) };
  }
  for (const [k, v] of mod.locals) {
    if (v.kind === 'class' || v.kind === 'object') {
      return { module: mod, entry: v, name: k };
    }
  }
  return null;
}

function _isDefinitionNotCall(code, openParenIdx) {
  const closeIdx = findMatchingBrace(code, openParenIdx, '(', ')');
  if (closeIdx === -1) return false;
  const nextPos = _skipWs(code, closeIdx + 1);
  return code[nextPos] === '{' || code.slice(nextPos, nextPos + 2) === '=>';
}

function _extractChainBackwards(code, identStartIdx) {
  let cursor = identStartIdx;
  const parts = [];

  while (cursor > 0) {
    let ws = cursor - 1;
    while (ws >= 0 && isWhitespace(code[ws])) ws--;
    if (ws < 0 || code[ws] !== '.') break;
    if (ws >= 1 && code[ws - 1] === '?') ws--;
    else if (ws >= 2 && code[ws - 1] === '.' && code[ws - 2] === '.') break;

    let propEnd = ws - 1;
    while (propEnd >= 0 && isWhitespace(code[propEnd])) propEnd--;
    if (propEnd < 0) return { parts, headIdx: cursor, rootKind: 'incomplete' };

    if (code[propEnd] === ')') {
      return { parts, headIdx: propEnd, rootKind: 'paren' };
    }
    if (code[propEnd] === ']') {
      return { parts, headIdx: propEnd, rootKind: 'bracket' };
    }

    const prevTok = _readPrevIdent(code, propEnd + 1, true);
    if (!prevTok) {
      return { parts, headIdx: propEnd, rootKind: 'expr' };
    }
    parts.unshift(prevTok.name);
    cursor = prevTok.startIdx;
  }

  let beforeHead = cursor - 1;
  while (beforeHead >= 0 && isWhitespace(code[beforeHead])) beforeHead--;
  let isNew = false;
  if (beforeHead >= 2) {
    const prevKw = _readPrevIdent(code, beforeHead + 1, false);
    if (prevKw && prevKw.name === 'new') {
      isNew = true;
    }
  }

  return { parts, headIdx: cursor, rootKind: 'ident', isNew };
}

function _scanCallExpressions(code) {
  const calls = [];
  const parenTags = new Map();
  let hasBracketCall = false;

  for (let i = 0; i < code.length; i++) {
    if (code[i] !== '(') continue;
    let prev = i - 1;
    while (prev >= 0 && isWhitespace(code[prev])) prev--;
    if (prev < 0) continue;

    if (code[prev] === ']') {
      hasBracketCall = true;
      continue;
    }

    const calleeTok = _readPrevIdent(code, prev + 1, true);
    if (!calleeTok) continue;
    if (_isDefinitionNotCall(code, i)) continue;

    const back = _extractChainBackwards(code, calleeTok.startIdx);
    const hasMemberPrefix = back.parts.length > 0 || back.rootKind === 'paren' || back.rootKind === 'bracket';
    if (!hasMemberPrefix && JS_CALL_KEYWORDS.has(calleeTok.name) && calleeTok.name !== 'super') continue;
    const fullChain = [...back.parts, calleeTok.name];
    const closeIdx = findMatchingBrace(code, i, '(', ')');

    if (back.rootKind === 'paren') {
      calls.push({
        kind: 'postParen',
        chain: fullChain,
        targetCloseIdx: back.headIdx,
        openParenIdx: i,
        closeParenIdx: closeIdx
      });
    } else if (back.rootKind === 'ident') {
      calls.push({
        kind: 'chain',
        chain: fullChain,
        isNew: Boolean(back.isNew),
        openParenIdx: i,
        closeParenIdx: closeIdx
      });
    }

    if (closeIdx !== -1 && back.rootKind === 'ident') {
      const isFlashFn = (fullChain.length === 1 && (fullChain[0] === 'redirect' || fullChain[0] === 'back' || fullChain[0] === 'render'))
        || (fullChain.length === 2 && (fullChain[1] === 'redirect' || fullChain[1] === 'back' || fullChain[1] === 'render'));
      if (isFlashFn) {
        parenTags.set(closeIdx, 'flashable');
      } else if (back.isNew) {
        parenTags.set(closeIdx, { kind: 'new', className: fullChain[fullChain.length - 1], fullChain });
      }
    }
  }

  return { calls, parenTags, hasBracketCall };
}

function _collectFlashAndAliasBindings(code, resParam) {
  const newClassBindings = new Map();
  const aliasBindings = new Map();
  const flashVars = new Set();

  const reNewAssign = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*new\s+([A-Za-z_$][\w$]*)\s*\(/g;
  for (const m of code.matchAll(reNewAssign)) {
    newClassBindings.set(m[1], m[2]);
  }

  const resPattern = resParam && resParam !== 'res'
    ? `(?:${resParam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}|res)`
    : 'res';
  const reFlashAssign = new RegExp(
    `(?:^|[^\\w$.])(?:(?:const|let|var)\\s+)?([A-Za-z_$][\\w$]*)\\s*=\\s*(?:${resPattern}\\s*\\.\\s*)?(?:redirect|back|render)\\s*\\(`,
    'g'
  );
  for (const m of code.matchAll(reFlashAssign)) {
    flashVars.add(m[1]);
  }

  const reAlias = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(this\s*\.\s*#?[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*|[A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)+)\s*(?:;|\n|$)/g;
  for (const m of code.matchAll(reAlias)) {
    const varName = m[1];
    const parts = m[2].split(/\s*\.\s*/).filter(Boolean);
    if (parts.length > 0 && !NON_ALIAS_TOKENS.has(parts[0])) {
      aliasBindings.set(varName, parts);
    } else if (parts[0] === 'this') {
      aliasBindings.set(varName, parts);
    }
  }

  return { newClassBindings, aliasBindings, flashVars };
}

export const SYM_GET_MODULE = Symbol('getModule');
export const SYM_UNWRAP_ENTRY = Symbol('unwrapEntry');
export const SYM_LOOKUP_CLASS_MEMBER = Symbol('lookupClassMember');

export class RouteAnalyzer {
  [SYM_GET_MODULE](filePath) { return this.#getModule(filePath); }
  [SYM_UNWRAP_ENTRY](mod, entry, seen) { return this.#unwrapEntry(mod, entry, seen); }
  [SYM_LOOKUP_CLASS_MEMBER](ownerClass, memberName, kind, startAtSuper) { return this.#lookupClassMember(ownerClass, memberName, kind, startAtSuper); }
  #moduleCache;
  #routeFiles;
  #routeModules;
  #entryModules;

  constructor(basePath) {
    this.basePath = basePath;
    this.#moduleCache = new Map();
    this.#routeFiles = null;
    this.#routeModules = null;
    this.#entryModules = null;
  }

  #collectRouteFiles() {
    if (this.#routeFiles !== null) return this.#routeFiles;
    const routesDir = path.join(this.basePath, 'routes');
    this.#routeFiles = walkDirSync(routesDir, { filter: full => isCodeFile(full) });
    return this.#routeFiles;
  }

  #collectFallbackEntryFiles() {
    const candidates = ['index', 'app', 'server', path.join('src', 'index'), path.join('src', 'app')]
      .flatMap(base => [`${base}.js`, `${base}.ts`, `${base}.mjs`]);
    const files = [];
    for (const rel of candidates) {
      const full = path.join(this.basePath, rel);
      try {
        if (fs.statSync(full).isFile()) files.push(full);
      } catch { }
    }
    return files;
  }

  #getModule(filePath) {
    const resolved = path.resolve(filePath);
    if (this.#moduleCache.has(resolved)) return this.#moduleCache.get(resolved);
    let raw;
    try { raw = fs.readFileSync(resolved, 'utf8'); } catch {
      this.#moduleCache.set(resolved, null);
      return null;
    }
    const strippedComments = scanJs(raw, false);
    const strippedStrings = scanJs(strippedComments, true);
    const { locals, exports, wildcardExports } = _parseModuleDeclarations(strippedComments, resolved);
    const mod = {
      filePath: resolved,
      strippedComments,
      strippedStrings,
      normalizedText: strippedComments.replace(/\s+/g, ' '),
      bindings: parseModuleImports(strippedComments, resolved),
      locals,
      exports,
      wildcardExports
    };
    this.#moduleCache.set(resolved, mod);
    return mod;
  }

  #getRouteModules() {
    if (this.#routeModules !== null) return this.#routeModules;
    this.#routeModules = this.#collectRouteFiles().map(f => this.#getModule(f)).filter(Boolean);
    return this.#routeModules;
  }

  #getEntryModules() {
    if (this.#entryModules !== null) return this.#entryModules;
    const routeMods = this.#getRouteModules();
    if (routeMods.length > 0) {
      this.#entryModules = routeMods;
      return this.#entryModules;
    }
    this.#entryModules = this.#collectFallbackEntryFiles().map(f => this.#getModule(f)).filter(Boolean);
    return this.#entryModules;
  }

  #unwrapEntry(mod, entry, seen = new Set()) {
    if (!mod || !entry) return null;
    if (entry.kind === 'reexport') {
      return this.#resolveExport(this.#getModule(entry.targetPath), entry.exportName, seen);
    }
    if (entry.kind === 'instance' || entry.kind === 'alias') {
      const refName = entry.kind === 'instance' ? entry.className : entry.targetName;
      const visitKey = `${mod.filePath}:${entry.kind}:${refName}`;
      if (seen.has(visitKey)) return null;
      seen.add(visitKey);
      const resolved = this.#resolveIdentifierInModule(refName, mod, seen);
      if (!resolved || resolved.external) return null;
      return { module: resolved.module, entry: resolved.entry };
    }
    return { module: mod, entry };
  }

  #collectNamespaceExports(mod, out = new Map(), visited = new Set()) {
    if (!mod || visited.has(mod.filePath)) return out;
    visited.add(mod.filePath);
    const isRoot = visited.size === 1;
    for (const [k, v] of mod.exports) {
      if (!isRoot && k === 'default') continue;
      if (out.has(k)) continue;
      out.set(k, isRoot ? v : { kind: 'reexport', targetPath: mod.filePath, exportName: k });
    }
    for (const targetPath of mod.wildcardExports || []) {
      this.#collectNamespaceExports(this.#getModule(targetPath), out, visited);
    }
    return out;
  }

  #resolveExport(mod, exportName, seen = new Set()) {
    if (!mod || seen.has(`${mod.filePath}:${exportName}`)) return null;
    seen.add(`${mod.filePath}:${exportName}`);
    if (exportName === '*') {
      return { module: mod, entry: { kind: 'object', methods: this.#collectNamespaceExports(mod) } };
    }
    const exp = mod.exports.get(exportName);
    if (exp) return this.#unwrapEntry(mod, exp, seen);
    if (exportName === 'default' || !mod.wildcardExports?.length) return null;
    for (const targetPath of mod.wildcardExports) {
      const resolved = this.#resolveExport(this.#getModule(targetPath), exportName, seen);
      if (resolved) return resolved;
    }
    return null;
  }

  #resolveIdentifierInModule(name, mod, seen = new Set()) {
    if (!mod) return null;
    if (mod.locals.has(name)) {
      const resolved = this.#unwrapEntry(mod, mod.locals.get(name), seen);
      return resolved ? { ...resolved, external: false } : { external: true };
    }
    const imp = mod.bindings.get(name);
    if (!imp) return null;
    if (imp.external) return { external: true };
    const targetMod = this.#getModule(imp.targetPath);
    const resolved = this.#resolveExport(targetMod, imp.exportName, seen);
    if (!resolved) return { external: true };
    return { ...resolved, external: false };
  }

  #resolveSuperClass(mod, classEntry, seen = new Set()) {
    const superName = classEntry?.superClassName;
    if (!superName) return { status: 'none' };
    if (classEntry.isModel || superName === 'Model') return { status: 'model' };

    const parts = superName.split('.');
    let cur = this.#resolveIdentifierInModule(parts[0], mod, seen);
    if (!cur) return { status: 'external' };
    if (cur.external) return { status: 'external' };

    for (let i = 1; i < parts.length; i++) {
      if (cur.entry?.isModel) return { status: 'model' };
      const next = cur.entry?.methods?.get(parts[i]);
      if (!next) return { status: 'external' };
      const unwrapped = this.#unwrapEntry(cur.module, next, seen);
      if (!unwrapped) return { status: 'external' };
      cur = unwrapped;
    }

    if (cur.entry?.isModel) return { status: 'model' };
    if (cur.entry?.kind !== 'class') return { status: 'external' };
    return { status: 'resolved', ownerClass: { module: cur.module, entry: cur.entry, name: superName } };
  }

  #lookupClassMember(ownerClass, memberName, kind = 'method', startAtSuper = false) {
    if (!ownerClass?.entry) return { status: 'missing' };
    let cur = ownerClass;
    const visitedClasses = new Set();

    if (startAtSuper) {
      visitedClasses.add(`${cur.module.filePath}:${cur.name}`);
      const parent = this.#resolveSuperClass(cur.module, cur.entry);
      if (parent.status === 'none') return { status: 'missing' };
      if (parent.status === 'model') return { status: 'model' };
      if (parent.status === 'external') return { status: 'unresolved_parent' };
      cur = parent.ownerClass;
    }

    while (cur?.entry) {
      if (cur.entry.isModel) return { status: 'model' };
      const classKey = `${cur.module.filePath}:${cur.name}`;
      if (visitedClasses.has(classKey)) return { status: 'missing' };
      visitedClasses.add(classKey);

      const store = kind === 'field' ? cur.entry.instanceFields : cur.entry.methods;
      if (store?.has(memberName)) {
        return { status: 'found', ownerClass: cur, target: store.get(memberName) };
      }

      const parent = this.#resolveSuperClass(cur.module, cur.entry);
      if (parent.status === 'none') return { status: 'missing' };
      if (parent.status === 'model') return { status: 'model' };
      if (parent.status === 'external') return { status: 'unresolved_parent' };
      cur = parent.ownerClass;
    }

    return { status: 'missing' };
  }

  #findOwnerRouteModules(fnStrippedComments) {
    const entryMods = this.#getEntryModules();
    if (entryMods.length === 0) return [];
    const norm = fnStrippedComments.replace(/\s+/g, ' ').trim();
    if (norm.length > 6) {
      const matched = entryMods.filter(m => m.normalizedText.includes(norm));
      if (matched.length > 0) return matched;
      const importedMods = [];
      for (const rm of entryMods) {
        for (const [, imp] of rm.bindings) {
          if (imp.external) continue;
          const m = this.#getModule(imp.targetPath);
          if (m && m.normalizedText.includes(norm) && !importedMods.includes(m)) importedMods.push(m);
        }
      }
      if (importedMods.length > 0) return importedMods;
    }
    return entryMods;
  }

  #resolveInCandidates(name, candidateMods) {
    const results = [];
    for (const mod of candidateMods) {
      const res = this.#resolveIdentifierInModule(name, mod);
      if (res) results.push(res);
    }
    return results;
  }

  #analyzeCodeUnit(strippedComments, strippedStrings, ownerMods, paramsStr, state, visited, allowCallResolution, ownerClass = null) {
    const { reqParam, resParam, paramSet } = _parseParamInfo(paramsStr);

    this.#collectDirectSignals(strippedComments, strippedStrings, reqParam, state, resParam, paramSet, paramsStr);

    const effectiveAllow = allowCallResolution || ownerMods.length > 0 || Boolean(ownerClass);
    const localIds = extractLocalDeclarations(strippedStrings);
    this.#analyzeCalls(strippedStrings, ownerMods, localIds, paramSet, reqParam, resParam, state, visited, effectiveAllow, ownerClass);
  }

  #detectBodySignal(strippedStrings, reqParam, resParam, paramSet, paramsStr) {
    if (containsSignal(strippedStrings, BODY_SIGNALS_LIST)) return true;
    if (paramsStr && BODY_DESTRUCTURE_RE.test(paramsStr)) return true;

    const candidates = new Set();
    if (reqParam) candidates.add(reqParam);
    if (paramSet) {
      for (const p of paramSet) {
        if (p) candidates.add(p);
      }
    }
    for (const p of candidates) {
      const esc = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const methods = p === resParam ? 'input|all|form' : 'input|all|form|json';
      if (new RegExp(`\\b${esc}\\s*\\??\\.\\s*(?:${methods})\\b`).test(strippedStrings)) {
        return true;
      }
    }
    return false;
  }

  #collectDirectSignals(strippedComments, strippedStrings, reqParam, state, resParam = 'res', paramSet = null, paramsStr = '') {
    if (containsSignal(strippedStrings, ASYNC_SIGNALS_RE)) state.isHandlerAsync = true;
    if (reqParam) {
      const reqEsc = reqParam.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`\\b${reqEsc}\\s*\\.\\s*(?:${REQ_ASYNC_PATTERN})\\s*\\(`).test(strippedStrings)) {
        state.isHandlerAsync = true;
      }
    }
    if (containsSignal(strippedStrings, LOCALE_JS_SIGNALS_LIST)) state.needsLocale = true;
    if (containsSignal(strippedStrings, SESSION_SIGNALS_LIST) || /\b(Session|Auth)\b/.test(strippedStrings)) {
      state.needsSession = true;
    }
    if (containsSignal(strippedStrings, PREVIOUS_URL_SIGNALS_LIST)) state.needsPreviousUrl = true;
    if (containsSignal(strippedStrings, FLASH_SIGNALS_LIST)) state.needsFlash = true;
    if (state.isMutating && this.#detectBodySignal(strippedStrings, reqParam, resParam, paramSet, paramsStr)) {
      state.needsBody = true;
    }

    const renderInfo = extractRenderInfo(strippedComments, strippedStrings, state.explicitViews);
    for (const v of renderInfo.detectedViewNames) {
      if (!state.viewNames.includes(v)) state.viewNames.push(v);
    }
    if (renderInfo.hasDynamicRender) state.hasDynamicRender = true;
  }

  #collectClassGetters(ownerClass) {
    const getters = new Set();
    let cur = ownerClass;
    const seen = new Set();
    while (cur?.entry) {
      const key = `${cur.module.filePath}:${cur.name}`;
      if (seen.has(key)) break;
      seen.add(key);
      for (const [k, m] of cur.entry.methods || []) {
        if (m.isGetter) getters.add(k);
      }
      const parent = this.#resolveSuperClass(cur.module, cur.entry);
      if (parent.status !== 'resolved') break;
      cur = parent.ownerClass;
    }
    return getters;
  }

  #analyzeCalls(strippedStrings, ownerMods, localIds, paramSet, reqParam, resParam, state, visited, allowCallResolution, ownerClass = null) {
    const { newClassBindings, aliasBindings, flashVars } = _collectFlashAndAliasBindings(strippedStrings, resParam);
    const { calls, parenTags, hasBracketCall } = _scanCallExpressions(strippedStrings);

    if (hasBracketCall && allowCallResolution) {
      _markConservativeFlags(state);
    }

    if (ownerClass?.entry) {
      const getters = this.#collectClassGetters(ownerClass);
      if (getters.size > 0) {
        const reThisGetter = /\b(this|super)\s*\.\s*(#?[A-Za-z_$][\w$]*)\b(?!\s*\()/g;
        for (const m of strippedStrings.matchAll(reThisGetter)) {
          if (getters.has(m[2])) {
            this.#inspectOwnerClassMethod(ownerClass, m[2], state, visited, m[1] === 'super');
          }
        }
      }
    }

    for (const call of calls) {
      if (call.kind === 'postParen') {
        const method = call.chain[0];
        if (PROMISE_CHAIN_METHODS.has(method)) state.isHandlerAsync = true;
        const tag = parenTags.get(call.targetCloseIdx);
        if (tag === 'flashable' && FLASH_CHAIN_METHODS.has(method)) {
          state.needsFlash = true;
          state.needsSession = true;
        } else if (tag && typeof tag === 'object' && tag.kind === 'new') {
          this.#inspectNewChain(tag.className, call.chain, ownerMods, state, visited, allowCallResolution);
        }
        continue;
      }

      const chain = call.chain;
      if (call.isNew) {
        if (chain.length === 1) {
          this.#inspectConstructorCall(chain[0], ownerMods, state, visited, allowCallResolution);
        }
        continue;
      }

      if (chain.length === 1) {
        this.#inspectBareCall(chain[0], ownerMods, localIds, paramSet, aliasBindings, newClassBindings, state, visited, allowCallResolution, ownerClass);
        continue;
      }

      this.#inspectMemberChain(chain, ownerMods, localIds, paramSet, newClassBindings, aliasBindings, flashVars, reqParam, resParam, state, visited, allowCallResolution, ownerClass);
    }
  }

  #inspectConstructorCall(className, ownerMods, state, visited, allowCallResolution) {
    if (className === 'Promise') {
      state.isHandlerAsync = true;
      return;
    }
    if (KNOWN_SYNC_BARE_CALLS.has(className)) return;
    if (!allowCallResolution) return;
    const resolved = this.#resolveInCandidates(className, ownerMods);
    if (resolved.length === 0) {
      _markConservativeFlags(state);
      return;
    }
    for (const r of resolved) {
      if (r.external) {
        _markConservativeFlags(state);
      } else if (r.entry?.isModel) {
        state.isHandlerAsync = true;
      }
    }
  }

  #inspectNewChain(className, trailingChain, ownerMods, state, visited, allowCallResolution) {
    if (KNOWN_SYNC_BARE_CALLS.has(className)) return;
    if (!allowCallResolution) return;
    const resolved = this.#resolveInCandidates(className, ownerMods);
    if (resolved.length === 0) {
      _markConservativeFlags(state);
      return;
    }
    for (const r of resolved) {
      this.#walkTargetSegments(r, trailingChain, state, visited, className);
    }
  }

  #inspectOwnerClassMethod(ownerClass, methodName, state, visited, startAtSuper = false, dispatchOwner = null) {
    const activeOwner = dispatchOwner || ownerClass;
    const lookup = this.#lookupClassMember(ownerClass, methodName, 'method', startAtSuper);
    if (lookup.status === 'model') {
      state.isHandlerAsync = true;
      return;
    }
    if (lookup.status !== 'found') {
      _markConservativeFlags(state);
      return;
    }
    const resolvedTarget = this.#unwrapEntry(lookup.ownerClass.module, lookup.target);
    if (!resolvedTarget?.entry || resolvedTarget.entry.kind !== 'callable') {
      _markConservativeFlags(state);
      return;
    }
    const callOwner = resolvedTarget.module === lookup.ownerClass.module ? activeOwner : { module: resolvedTarget.module, entry: lookup.ownerClass.entry, name: lookup.ownerClass.name };
    this.#recurseEntry(
      resolvedTarget.entry,
      [resolvedTarget.module],
      `${lookup.ownerClass.module.filePath}:${lookup.ownerClass.name}.${methodName}`,
      state,
      visited,
      callOwner
    );
  }

  #walkTargetSegments(resolvedRoot, segments, state, visited, rootName = 'Target') {
    if (!resolvedRoot || resolvedRoot.external) {
      _markConservativeFlags(state);
      return;
    }
    let cur = { module: resolvedRoot.module, entry: resolvedRoot.entry, name: resolvedRoot.entry?.className || rootName };

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const isLast = i === segments.length - 1;
      if (!cur?.entry) {
        _markConservativeFlags(state);
        return;
      }
      if (cur.entry.isModel) {
        state.isHandlerAsync = true;
        return;
      }

      if (cur.entry.kind === 'class') {
        const clsOwner = { module: cur.module, entry: cur.entry, name: cur.name };
        if (isLast) {
          this.#inspectOwnerClassMethod(clsOwner, seg, state, visited, false, clsOwner);
          return;
        }
        const fld = this.#lookupClassMember(clsOwner, seg, 'field', false);
        if (fld.status === 'found') {
          const next = this.#unwrapEntry(fld.ownerClass.module, fld.target);
          if (!next) {
            _markConservativeFlags(state);
            return;
          }
          cur = { ...next, name: fld.target?.className || seg };
          continue;
        }
        if (fld.status === 'model') {
          state.isHandlerAsync = true;
          return;
        }
        _markConservativeFlags(state);
        return;
      }

      if (cur.entry.kind === 'object') {
        const member = cur.entry.methods?.get(seg);
        if (!member) {
          _markConservativeFlags(state);
          return;
        }
        const next = this.#unwrapEntry(cur.module, member);
        if (!next?.entry) {
          _markConservativeFlags(state);
          return;
        }
        if (isLast) {
          if (next.entry.kind !== 'callable') {
            _markConservativeFlags(state);
            return;
          }
          const nextOwner = { module: cur.module, entry: cur.entry, name: seg };
          this.#recurseEntry(next.entry, [next.module], `${next.module.filePath}:${seg}`, state, visited, nextOwner);
          return;
        }
        cur = { ...next, name: member?.className || seg };
        continue;
      }

      _markConservativeFlags(state);
      return;
    }
  }

  #inspectMemberChain(chain, ownerMods, localIds, paramSet, newClassBindings, aliasBindings, flashVars, reqParam, resParam, state, visited, allowCallResolution, ownerClass = null) {
    const root = chain[0];
    const method = chain[chain.length - 1];

    if (PROMISE_CHAIN_METHODS.has(method)) state.isHandlerAsync = true;
    if (chain.length === 2 && flashVars.has(root) && FLASH_CHAIN_METHODS.has(method)) {
      state.needsFlash = true;
      state.needsSession = true;
    }

    if (root === 'DB' || root === 'Job') { state.isHandlerAsync = true; return; }
    if (root === 'Auth' && ASYNC_FACADE_METHODS.has(method)) { state.isHandlerAsync = true; return; }
    if (root === 'Session' && SESSION_ASYNC_METHODS.has(method)) { state.isHandlerAsync = true; return; }
    if (root === 'Locale' && method === 'set') { state.isHandlerAsync = true; return; }
    if (reqParam && root === reqParam) {
      if (chain.length === 2 && REQ_ASYNC_METHOD_SET.has(method)) {
        state.isHandlerAsync = true;
        return;
      }
      if (chain.length >= 3 && !SAFE_REQ_ROOT_PROPS.has(chain[1])) {
        _markConservativeFlags(state);
      }
      return;
    }
    if (root === resParam || KNOWN_SYNC_NAMESPACES.has(root)) return;

    if (root === 'this' || root === 'super') {
      if (!ownerClass?.entry) {
        if (allowCallResolution) _markConservativeFlags(state);
        return;
      }
      const isSuper = root === 'super';
      if (chain.length === 2) {
        this.#inspectOwnerClassMethod(ownerClass, chain[1], state, visited, isSuper);
        return;
      }
      const fld = this.#lookupClassMember(ownerClass, chain[1], 'field', isSuper);
      if (fld.status === 'model') { state.isHandlerAsync = true; return; }
      if (fld.status !== 'found') {
        _markConservativeFlags(state);
        return;
      }
      const rootEntry = this.#unwrapEntry(fld.ownerClass.module, fld.target);
      if (!rootEntry) {
        _markConservativeFlags(state);
        return;
      }
      this.#walkTargetSegments(rootEntry, chain.slice(2), state, visited, fld.target?.className || chain[1]);
      return;
    }

    const newCls = newClassBindings.get(root);
    if (newCls) {
      if (KNOWN_SYNC_BARE_CALLS.has(newCls)) return;
      if (!allowCallResolution) return;
      const resolved = this.#resolveInCandidates(newCls, ownerMods);
      if (resolved.length === 0) {
        _markConservativeFlags(state);
        return;
      }
      for (const r of resolved) {
        this.#walkTargetSegments(r, chain.slice(1), state, visited, newCls);
      }
      return;
    }

    const aliased = aliasBindings.get(root);
    if (aliased) {
      this.#inspectMemberChain([...aliased, ...chain.slice(1)], ownerMods, localIds, paramSet, newClassBindings, aliasBindings, flashVars, reqParam, resParam, state, visited, allowCallResolution, ownerClass);
      return;
    }

    if (!allowCallResolution) return;
    const resolved = this.#resolveInCandidates(root, ownerMods);
    if (resolved.length === 0) {
      if (!localIds.has(root) && !paramSet.has(root) && !flashVars.has(root)) {
        if (PROMISE_CHAIN_METHODS.has(method)) state.isHandlerAsync = true;
      }
      return;
    }
    for (const r of resolved) {
      this.#walkTargetSegments(r, chain.slice(1), state, visited, root);
    }
  }

  #inspectBareCall(name, ownerMods, localIds, paramSet, aliasBindings, newClassBindings, state, visited, allowCallResolution, ownerClass) {
    if (name === 't' || JS_CALL_KEYWORDS.has(name) || KNOWN_SYNC_BARE_CALLS.has(name)) return;
    if (paramSet.has(name)) return;

    const aliased = aliasBindings.get(name);
    if (aliased) {
      if (aliased.length >= 2) {
        this.#inspectMemberChain(aliased, ownerMods, localIds, paramSet, newClassBindings, aliasBindings, new Set(), null, null, state, visited, allowCallResolution, ownerClass);
        return;
      }
    }

    if (localIds.has(name)) return;
    if (!allowCallResolution) return;

    const resolved = this.#resolveInCandidates(name, ownerMods);
    if (resolved.length === 0) {
      _markConservativeFlags(state);
      return;
    }
    for (const r of resolved) {
      if (r.external) {
        _markConservativeFlags(state);
        continue;
      }
      if (r.entry?.kind === 'callable') {
        this.#recurseEntry(r.entry, [r.module], `${r.module.filePath}:${name}`, state, visited);
      } else {
        _markConservativeFlags(state);
      }
    }
  }

  #recurseEntry(entry, ownerMods, visitKey, state, visited, ownerClass = null) {
    if (entry.isAsync) state.isHandlerAsync = true;
    if (visited.has(visitKey) || visited.size >= 40) return;
    visited.add(visitKey);
    entry.strippedComments ??= scanJs(entry.body, false);
    entry.strippedStrings ??= scanJs(entry.strippedComments, true);
    this.#analyzeCodeUnit(entry.strippedComments, entry.strippedStrings, ownerMods, entry.paramsStr, state, visited, true, ownerClass);
  }

  analyzeHandlerFunctions(handlerChain, handlerPaths, explicitViews, isMutating) {
    const state = {
      isMutating,
      explicitViews,
      viewNames: Array.isArray(explicitViews) ? [...explicitViews] : [],
      hasDynamicRender: false,
      needsSession: false,
      needsPreviousUrl: false,
      needsFlash: false,
      needsBody: false,
      needsLocale: false,
      isHandlerAsync: false
    };

    const hasEntryFiles = this.#getEntryModules().length > 0;
    const visited = new Set();

    for (const h of handlerChain) {
      if (typeof h !== 'function') continue;
      if (h.constructor?.name === 'AsyncFunction' || h.constructor?.name === 'AsyncGeneratorFunction') {
        state.isHandlerAsync = true;
      }
      const sc = scanJs(h.toString(), false);
      const ss = scanJs(sc, true);
      const ownerMods = hasEntryFiles ? this.#findOwnerRouteModules(sc) : [];
      const paramsStr = _extractHandlerParams(sc);
      this.#analyzeCodeUnit(sc, ss, ownerMods, paramsStr, state, visited, ownerMods.length > 0);
    }

    const targetMethodsByPath = _mapTargetMethodsByPath(handlerChain, handlerPaths);
    for (const filePath of handlerPaths) {
      const mod = this.#getModule(filePath);
      if (!mod) continue;
      const ownerClass = _resolveModuleOwnerClass(mod, filePath);
      const targetMethods = targetMethodsByPath.get(filePath);
      if (targetMethods && ownerClass?.entry) {
        let allResolved = true;
        for (const methodName of targetMethods) {
          const lookup = this.#lookupClassMember(ownerClass, methodName, 'method', false);
          if (lookup.status === 'found') {
            this.#inspectOwnerClassMethod(ownerClass, methodName, state, visited, false, ownerClass);
          } else if (lookup.status === 'unresolved_parent') {
            _markConservativeFlags(state);
          } else if (lookup.status === 'model') {
            state.isHandlerAsync = true;
          } else {
            allResolved = false;
            break;
          }
        }
        if (allResolved) continue;
      }
      this.#collectDirectSignals(mod.strippedComments, mod.strippedStrings, 'req', state);
      const localIds = extractLocalDeclarations(mod.strippedStrings);
      this.#analyzeCalls(mod.strippedStrings, [mod], localIds, new Set(['req', 'res']), 'req', 'res', state, visited, true, ownerClass);
    }

    return state;
  }
}

function _mapTargetMethodsByPath(handlerChain, handlerPaths) {
  const byPath = new Map();
  if (!Array.isArray(handlerChain) || !Array.isArray(handlerPaths) || handlerPaths.length === 0) {
    return byPath;
  }
  for (let i = 0; i < handlerChain.length; i++) {
    const entry = handlerChain[i];
    if (typeof entry !== 'string' || !entry.includes('@')) continue;
    const [className, methodName] = entry.split('@');
    if (!className || !methodName) continue;
    const relBase = className.replace(/\./g, path.sep);
    const ctrlSuffix = `${path.sep}controllers${path.sep}${relBase}`;
    const mwSuffix = `${path.sep}middlewares${path.sep}${relBase}`;
    for (let j = 0; j < handlerPaths.length; j++) {
      const fp = handlerPaths[j];
      const stem = stripCodeExtension(fp);
      if (!stem.endsWith(ctrlSuffix) && !stem.endsWith(mwSuffix)) continue;
      let list = byPath.get(fp);
      if (!list) {
        list = [];
        byPath.set(fp, list);
      }
      list.push(methodName);
      break;
    }
  }
  return byPath;
}

export default RouteAnalyzer;