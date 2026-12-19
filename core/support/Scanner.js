/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';

const IDENT_START_CHARS = new Set('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_$');
const IDENT_CONT_CHARS = new Set('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_$');
const WHITESPACE_CHARS = new Set([' ', '\t', '\r', '\n', '\v', '\f', '\u00A0', '\uFEFF']);

const IDENT_START_RE = /^[\p{ID_Start}_$]/u;
const IDENT_CONT_RE = /^[\p{ID_Continue}_$]/u;

const REGEX_PRECEDING_CHARS = new Set('([,=:[!&|?;{}~^*+-%<>'.split(''));
const REGEX_PRECEDING_WORDS = new Set([
  'return', 'typeof', 'instanceof', 'case', 'delete', 'throw', 'void',
  'yield', 'await', 'in', 'of', 'else', 'do'
]);
const REGEX_PRECEDING_TOKENS = new Set([
  '(', '[', '{', ',', ';', ':', '!', '?', '=',
  '+', '-', '*', '%', '&', '|', '^', '~', '<', '>',
  '<=', '>=', '==', '!=', '===', '!==', '+=', '-=', '*=', '/=', '%=',
  '&&', '||', '??', '=>',
  'return', 'case', 'throw', 'yield', 'await', 'typeof', 'void', 'delete', 'in', 'instanceof', 'from', 'else', 'do'
]);

const DECL_KEYWORDS = new Set(['const', 'let', 'var']);

const JS_RESERVED_WORDS = new Set([
  'true', 'false', 'null', 'undefined', 'NaN', 'Infinity',
  'const', 'let', 'var', 'if', 'else', 'for', 'while', 'do',
  'switch', 'case', 'default', 'break', 'continue', 'return', 'function', 'class', 'extends',
  'import', 'export', 'await', 'async', 'yield', 'this', 'super',
  'typeof', 'instanceof', 'new', 'delete', 'void', 'with', 'debugger', 'in', 'of',
  'try', 'catch', 'finally', 'throw', 'arguments',
  'console', 'Math', 'Date', 'JSON', 'String', 'Number', 'Boolean', 'Array', 'Object', 'Promise',
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError',
  'RegExp', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Symbol', 'BigInt',
  'ArrayBuffer', 'DataView', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray',
  'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array',
  'Intl', 'Reflect', 'Proxy', 'URL', 'URLSearchParams',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite',
  'encodeURI', 'encodeURIComponent', 'decodeURI', 'decodeURIComponent',
  'btoa', 'atob', 'escape', 'unescape',
  'Buffer', 'fetch', 'TextEncoder', 'TextDecoder', 'structuredClone', 'queueMicrotask',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
  'globalThis'
]);

export function isIdentStart(c) {
  if (!c) return false;
  return IDENT_START_CHARS.has(c) || IDENT_START_RE.test(c);
}

export function isIdentCont(c) {
  if (!c) return false;
  return IDENT_CONT_CHARS.has(c) || IDENT_CONT_RE.test(c);
}

export function isWhitespace(c) {
  return WHITESPACE_CHARS.has(c);
}

function isRegexStart(code, slashIdx, minIdx = 0) {
  let i = slashIdx - 1;
  while (i >= minIdx && isWhitespace(code[i])) i--;
  if (i < minIdx) return true;
  if (REGEX_PRECEDING_CHARS.has(code[i])) return true;
  if (!isIdentCont(code[i])) return false;
  let start = i;
  while (start >= minIdx && isIdentCont(code[start])) start--;
  return REGEX_PRECEDING_WORDS.has(code.slice(start + 1, i + 1));
}

export function consumeQuotedEnd(code, quoteIdx, quote) {
  let i = quoteIdx + 1;
  while (i < code.length) {
    if (code[i] === '\\') { i += 2; continue; }
    if (code[i] === quote) return i + 1;
    i++;
  }
  return code.length;
}

function consumeRegexEnd(code, slashIdx) {
  let i = slashIdx + 1;
  let inClass = false;
  while (i < code.length) {
    const c = code[i];
    if (c === '\\') { i += 2; continue; }
    if (c === '[') inClass = true;
    else if (c === ']') inClass = false;
    else if (c === '/' && !inClass) {
      i++;
      while (i < code.length && /[a-zA-Z]/.test(code[i])) i++;
      return i;
    } else if (c === '\n' || c === '\r') {
      return -1;
    }
    i++;
  }
  return -1;
}

function _consumeTemplateToken(code, state, stripStrings) {
  let out = '';
  while (state.i < code.length) {
    const c = code[state.i];
    const next = code[state.i + 1];
    if (c === '\\') {
      out += stripStrings ? '  ' : c + (next || '');
      state.i += 2;
      continue;
    }
    if (c === '$' && next === '{') {
      state.tplBraces[state.tplBraces.length - 1] = 1;
      state.i += 2;
      return out + '${';
    }
    if (c === '`') {
      state.tplBraces.pop();
      state.i++;
      return out + '`';
    }
    out += (c === '\n' ? '\n' : (stripStrings ? ' ' : c));
    state.i++;
  }
  return out;
}

export function scanJs(code, stripStrings = true) {
  if (!code) return '';
  let out = '';
  const state = { i: 0, tplBraces: [] };

  while (state.i < code.length) {
    if (state.tplBraces.length > 0 && state.tplBraces[state.tplBraces.length - 1] === 0) {
      out += _consumeTemplateToken(code, state, stripStrings);
      continue;
    }

    const i = state.i;
    const c = code[i];
    const next = code[i + 1];

    if (c === '/' && next === '/') {
      const nl = code.indexOf('\n', i + 2);
      out += ' ';
      state.i = nl === -1 ? code.length : nl;
      continue;
    }
    if (c === '/' && next === '*') {
      const close = code.indexOf('*/', i + 2);
      const end = close === -1 ? code.length : close + 2;
      out += code.slice(i, end).includes('\n') ? '\n' : ' ';
      state.i = end;
      continue;
    }
    if (c === "'" || c === '"') {
      const end = consumeQuotedEnd(code, i, c);
      out += stripStrings ? c + c : code.slice(i, end);
      state.i = end;
      continue;
    }
    if (c === '`') {
      out += '`';
      state.tplBraces.push(0);
      state.i++;
      continue;
    }
    if (c === '/' && isRegexStart(code, i)) {
      const end = consumeRegexEnd(code, i);
      if (end !== -1) {
        out += stripStrings ? '/x/' : code.slice(i, end);
        state.i = end;
        continue;
      }
    }
    if (state.tplBraces.length > 0 && c === '{') {
      state.tplBraces[state.tplBraces.length - 1]++;
    } else if (state.tplBraces.length > 0 && c === '}') {
      state.tplBraces[state.tplBraces.length - 1]--;
    }
    out += c;
    state.i++;
  }
  return out;
}

export function findMatchingBrace(code, openIdx, openCh = '{', closeCh = '}') {
  if (!code || openIdx < 0 || openIdx >= code.length || code[openIdx] !== openCh) return -1;
  let depth = 1;
  const state = { i: openIdx + 1, inString: false, stringChar: null, tplBraces: [] };

  while (state.i < code.length && depth > 0) {
    if (_stepNonCode(code, state, openIdx + 1)) continue;
    const c = code[state.i];
    if (_updateTplBrace(state, c)) {
      state.i++;
      continue;
    }
    if (c === openCh) depth++;
    else if (c === closeCh) depth--;
    state.i++;
  }
  return depth === 0 ? state.i - 1 : -1;
}

export function stepNonCode(str, state, startIdx = 0) {
  return _stepNonCode(str, state, startIdx);
}

export function updateTplBrace(state, c) {
  return _updateTplBrace(state, c);
}

function _stepNonCode(str, state, startIdx) {
  const i = state.i;
  const c = str[i];
  const next = str[i + 1];

  if (state.inString) {
    if (c === '\\') { state.i += 2; return true; }
    if (state.stringChar === '`' && c === '$' && next === '{') {
      state.tplBraces.push(1);
      state.inString = false;
      state.stringChar = null;
      state.i += 2;
      return true;
    }
    if (c === state.stringChar) state.inString = false;
    state.i++;
    return true;
  }

  if (c === '/' && next === '*') {
    const close = str.indexOf('*/', i + 2);
    state.i = close === -1 ? str.length : close + 2;
    return true;
  }
  if (c === '/' && next === '/') {
    const nl = str.indexOf('\n', i + 2);
    state.i = nl === -1 ? str.length : nl;
    return true;
  }
  if (c === '/' && isRegexStart(str, i, startIdx)) {
    const end = consumeRegexEnd(str, i);
    if (end !== -1) { state.i = end; return true; }
  }
  if (c === "'" || c === '"' || c === '`') {
    state.inString = true;
    state.stringChar = c;
    state.i++;
    return true;
  }
  return false;
}

function _updateTplBrace(state, c) {
  if (state.tplBraces.length === 0) return false;
  if (c === '{') {
    state.tplBraces[state.tplBraces.length - 1]++;
    return false;
  }
  if (c === '}') {
    state.tplBraces[state.tplBraces.length - 1]--;
    if (state.tplBraces[state.tplBraces.length - 1] === 0) {
      state.tplBraces.pop();
      state.inString = true;
      state.stringChar = '`';
      return true;
    }
  }
  return false;
}

export function scanBalancedParens(str, startIdx) {
  let depth = 1;
  const state = { i: startIdx, inString: false, stringChar: null, tplBraces: [] };

  while (state.i < str.length && depth > 0) {
    if (_stepNonCode(str, state, startIdx)) continue;
    const c = str[state.i];
    if (_updateTplBrace(state, c)) { state.i++; continue; }
    if (c === '(') depth++;
    else if (c === ')') depth--;
    state.i++;
  }
  return { endIdx: state.i, closed: depth === 0 };
}

export function splitTopLevelParams(paramsStr) {
  const parts = [];
  let start = 0;
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  let angle = 0;
  let inDefault = false;
  const state = { i: 0, inString: false, stringChar: null, tplBraces: [] };

  while (state.i < paramsStr.length) {
    if (_stepNonCode(paramsStr, state, 0)) continue;
    const c = paramsStr[state.i];
    if (_updateTplBrace(state, c)) { state.i++; continue; }
    if (c === '(') paren++;
    else if (c === ')' && paren > 0) paren--;
    else if (c === '{') brace++;
    else if (c === '}' && brace > 0) brace--;
    else if (c === '[') bracket++;
    else if (c === ']' && bracket > 0) bracket--;
    // angle brackets only mean generics in the type region, a comparison in a default must not open a depth
    else if (c === '<' && !inDefault) angle++;
    // the > of an arrow is not a generic closer
    else if (c === '>' && angle > 0 && paramsStr[state.i - 1] !== '=' && !inDefault) angle--;
    else if (c === '=' && !inDefault && angle === 0 && paren === 0 && brace === 0 && bracket === 0 && paramsStr[state.i + 1] !== '>') inDefault = true;
    else if (c === ',' && paren === 0 && brace === 0 && bracket === 0 && angle === 0) {
      parts.push(paramsStr.slice(start, state.i).trim());
      start = state.i + 1;
      angle = 0;
      inDefault = false;
    }
    state.i++;
  }
  const tail = paramsStr.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

export function findTopLevelIndex(str, target) {
  let paren = 0;
  let brace = 0;
  let bracket = 0;
  const state = { i: 0, inString: false, stringChar: null, tplBraces: [] };

  while (state.i < str.length) {
    if (_stepNonCode(str, state, 0)) continue;
    const c = str[state.i];
    if (_updateTplBrace(state, c)) { state.i++; continue; }
    if (paren === 0 && brace === 0 && bracket === 0 && str.startsWith(target, state.i)) return state.i;
    if (c === '(') paren++;
    else if (c === ')' && paren > 0) paren--;
    else if (c === '{') brace++;
    else if (c === '}' && brace > 0) brace--;
    else if (c === '[') bracket++;
    else if (c === ']' && bracket > 0) bracket--;
    state.i++;
  }
  return -1;
}

export function scanUntilToken(str, startIdx, endToken) {
  const endLen = endToken.length;
  const state = { i: startIdx, inString: false, stringChar: null, tplBraces: [] };
  let braceDepth = 0;

  while (state.i < str.length) {
    if (_stepNonCode(str, state, startIdx)) continue;
    const c = str[state.i];
    if (_updateTplBrace(state, c)) { state.i++; continue; }
    if (state.tplBraces.length === 0 && braceDepth === 0 && c === endToken[0] && str.slice(state.i, state.i + endLen) === endToken) {
      return state.i;
    }
    if (c === '{') braceDepth++;
    else if (c === '}' && braceDepth > 0) braceDepth--;
    state.i++;
  }
  return -1;
}

function _isImportFromTokens(tokens) {
  let braceDepth = 0;
  for (let j = tokens.length - 3; j >= 0; j--) {
    const tok = tokens[j];
    if (tok === '}') { braceDepth++; continue; }
    if (tok === '{') {
      braceDepth--;
      if (braceDepth < 0) return false;
      continue;
    }
    if (braceDepth === 0 && (tok === 'import' || tok === 'export')) return true;
    if (tok === ',' || tok === '*' || tok === 'as' || /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(tok)) continue;
    return false;
  }
  return false;
}

function _readQuotedLiteral(code, quoteIdx, quote) {
  let i = quoteIdx + 1;
  let str = '';
  while (i < code.length) {
    if (code[i] === '\\') { i += 2; continue; }
    if (code[i] === quote) return { str, endIdx: i + 1 };
    str += code[i];
    i++;
  }
  return { str, endIdx: i };
}

function _readTemplateSegment(code, state, stringLiterals, tokens) {
  let str = '';
  while (state.i < code.length) {
    const c = code[state.i];
    if (c === '`') {
      if (str) { stringLiterals.push(str); tokens.push(str); }
      state.tplStack.pop();
      state.i++;
      return;
    }
    if (c === '$' && code[state.i + 1] === '{') {
      if (str) { stringLiterals.push(str); tokens.push(str); }
      state.tplStack[state.tplStack.length - 1].inExpr = true;
      state.tplStack[state.tplStack.length - 1].braceDepth = 0;
      tokens.push('${');
      state.i += 2;
      return;
    }
    if (c === '\\') { state.i += 2; continue; }
    str += c;
    state.i++;
  }
  if (str) { stringLiterals.push(str); tokens.push(str); }
}

export function lexJs(code) {
  const stringLiterals = [];
  const imports = [];
  const tokens = [];
  const state = { i: 0, tplStack: [] };

  while (state.i < code.length) {
    const topTpl = state.tplStack.length > 0 ? state.tplStack[state.tplStack.length - 1] : null;
    if (topTpl && !topTpl.inExpr) {
      _readTemplateSegment(code, state, stringLiterals, tokens);
      continue;
    }

    const i = state.i;
    const ch = code[i];
    const next = code[i + 1];

    if (isWhitespace(ch)) { state.i++; continue; }
    if (ch === '/' && next === '/') {
      const nl = code.indexOf('\n', i + 2);
      state.i = nl === -1 ? code.length : nl + 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      const close = code.indexOf('*/', i + 2);
      state.i = close === -1 ? code.length : close + 2;
      continue;
    }
    if (ch === '/' && (tokens.length === 0 || REGEX_PRECEDING_TOKENS.has(tokens[tokens.length - 1]))) {
      const end = consumeRegexEnd(code, i);
      if (end !== -1) { tokens.push('REGEX'); state.i = end; continue; }
    }
    if (ch === '`') {
      state.tplStack.push({ inExpr: false, braceDepth: 0 });
      state.i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const lit = _readQuotedLiteral(code, i, ch);
      stringLiterals.push(lit.str);
      tokens.push(lit.str);
      if (tokens.length > 2 && tokens[tokens.length - 2] === 'from' && _isImportFromTokens(tokens)) {
        imports.push({ source: lit.str });
      }
      state.i = lit.endIdx;
      continue;
    }
    if (ch === '{' && topTpl?.inExpr) { topTpl.braceDepth++; tokens.push('{'); state.i++; continue; }
    if (ch === '}' && topTpl?.inExpr) {
      tokens.push('}');
      if (topTpl.braceDepth === 0) topTpl.inExpr = false;
      else topTpl.braceDepth--;
      state.i++;
      continue;
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let end = i + 1;
      while (end < code.length && /[A-Za-z0-9_$]/.test(code[end])) end++;
      tokens.push(code.slice(i, end));
      state.i = end;
      continue;
    }
    tokens.push(ch);
    state.i++;
  }

  return { imports, tokens, stringLiterals };
}

function _isLhsDestructuring(jsCode, wordStart) {
  let bw = wordStart - 1;
  while (bw >= 0 && isWhitespace(jsCode[bw])) bw--;
  if (bw >= 0 && jsCode[bw] === '=' && !'=<>!'.includes(jsCode[bw - 1] || '')) return false;

  let depth = 0;
  let pos = wordStart - 1;
  while (pos >= 0) {
    const ch = jsCode[pos];
    if (ch === ';') return false;
    if (ch === '}' || ch === ']') { depth++; pos--; continue; }
    if (ch === '{' || ch === '[') {
      if (depth > 0) { depth--; pos--; continue; }
      let prev = pos - 1;
      while (prev >= 0 && isWhitespace(jsCode[prev])) prev--;
      if (prev < 0) return false;
      const wEnd = prev;
      while (prev >= 0 && isIdentCont(jsCode[prev])) prev--;
      const kw = jsCode.slice(prev + 1, wEnd + 1);
      if (DECL_KEYWORDS.has(kw)) return kw;
      if (jsCode[wEnd] === ':' || jsCode[wEnd] === ',') {
        const scanned = _scanCommaDestructureKw(jsCode, wEnd);
        if (scanned) return scanned;
        pos = wEnd - 1;
        continue;
      }
      return false;
    }
    pos--;
  }
  return false;
}

function _scanCommaDestructureKw(jsCode, commaIdx) {
  if (jsCode[commaIdx] !== ',') return false;
  let scan = commaIdx - 1;
  let sDepth = 0;
  while (scan >= 0) {
    const sc = jsCode[scan];
    if (sc === ';' || sc === '\n') return false;
    if (sc === '}' || sc === ']' || sc === ')') { sDepth++; scan--; continue; }
    if (sc === '{' || sc === '[' || sc === '(') {
      if (sDepth > 0) { sDepth--; scan--; continue; }
      return false;
    }
    if (sDepth === 0 && isIdentCont(sc)) {
      const kwE = scan;
      while (scan >= 0 && isIdentCont(jsCode[scan])) scan--;
      const word = jsCode.slice(scan + 1, kwE + 1);
      if (DECL_KEYWORDS.has(word)) return word;
      continue;
    }
    scan--;
  }
  return false;
}

function _resetDeclOnBoundary(ctx, c) {
  if (c === '[') { ctx.bracketDepth++; return true; }
  if (c === ']') {
    if (ctx.bracketDepth > 0) ctx.bracketDepth--;
    _clearExpiredDecl(ctx);
    return true;
  }
  if (c === '(') { ctx.parenDepth++; return true; }
  if (c === ')') {
    if (ctx.parenDepth > 0) ctx.parenDepth--;
    if (ctx.inForHeader && ctx.parenDepth <= ctx.forParenDepth) ctx.inForHeader = false;
    _clearExpiredDecl(ctx);
    return true;
  }
  if (ctx.pendingLoopBrace && !ctx.inForHeader && !isWhitespace(c)) {
    ctx.pendingLoopBrace = false;
    if (c === '{') {
      ctx.braceStack.push('}');
      ctx.loopBraceDepths.push(ctx.braceStack.length);
      ctx.loopDepth++;
      return true;
    }
  }
  if (c === '{') { ctx.braceStack.push('}'); return true; }
  if (c === '}') {
    if (ctx.loopDepth > 0 && ctx.loopBraceDepths[ctx.loopBraceDepths.length - 1] === ctx.braceStack.length) {
      ctx.loopBraceDepths.pop();
      ctx.loopDepth--;
    }
    if (ctx.braceStack.length > 0 && ctx.braceStack.pop() === '{') {
      ctx.inStr = true;
      ctx.strChar = '`';
      return true;
    }
    _clearExpiredDecl(ctx);
    return true;
  }
  return false;
}

function _clearExpiredDecl(ctx) {
  if (!ctx.currentDecl) return;
  if (ctx.bracketDepth < ctx.declBracketDepth || ctx.braceStack.length < ctx.declBraceDepth || ctx.parenDepth < ctx.declParenDepth) {
    ctx.currentDecl = null;
    ctx.awaitingDecl = false;
  }
}

function _handleDeclPunctuation(ctx, c) {
  if (c === ';') { ctx.currentDecl = null; ctx.awaitingDecl = false; return true; }
  const atDeclDepth = ctx.currentDecl && ctx.parenDepth === ctx.declParenDepth && ctx.braceStack.length === ctx.declBraceDepth && ctx.bracketDepth === ctx.declBracketDepth;
  if (c === '=') { if (atDeclDepth) ctx.awaitingDecl = false; return true; }
  if (c === '\n') { if (atDeclDepth && !ctx.awaitingDecl) ctx.currentDecl = null; return true; }
  if (c === ',') { if (atDeclDepth) ctx.awaitingDecl = true; return true; }
  return false;
}

function _handleIdentToken(ctx, jsCode, reservedWords) {
  const wordStart = ctx.i;
  let isProp = wordStart > 0 && jsCode[wordStart - 1] === '.' && (wordStart < 3 || jsCode[wordStart - 2] !== '.' || jsCode[wordStart - 3] !== '.');
  while (ctx.i < jsCode.length && isIdentCont(jsCode[ctx.i])) ctx.i++;
  const word = jsCode.slice(wordStart, ctx.i);

  if (!isProp && word === 'for') {
    ctx.inForHeader = true;
    ctx.forParenDepth = ctx.parenDepth;
    ctx.pendingLoopBrace = true;
  } else if ((word === 'of' || word === 'in') && ctx.currentDecl) {
    ctx.currentDecl = null;
    ctx.awaitingDecl = false;
  }

  const declFlag = _classifyDeclToken(ctx, jsCode, wordStart);
  let j = ctx.i;
  while (j < jsCode.length && isWhitespace(jsCode[j])) j++;
  let bw = wordStart - 1;
  while (bw >= 0 && isWhitespace(jsCode[bw])) bw--;
  if (j < jsCode.length && jsCode[j] === ':' && (bw < 0 || jsCode[bw] === '{' || jsCode[bw] === ',')) isProp = true;

  if (declFlag) {
    if (ctx.inForHeader) ctx.forHeaderDeclared.add(word);
    const isRoot = ctx.currentDecl
      ? (ctx.currentDecl === 'var' || (ctx.declBraceDepth === 0 && !ctx.inForHeader && ctx.declParenDepth === 0))
      : (ctx.braceStack.length === 0 && !ctx.inForHeader && ctx.parenDepth === 0);
    if (isRoot) ctx.rootDeclared.add(word);
  } else if (!isProp && !JS_RESERVED_WORDS.has(word) && (!reservedWords || !reservedWords.has(word)) && !word.startsWith('__')) {
    ctx.vars.add(word);
    if (ctx.loopDepth === 0 && !ctx.inForHeader) ctx.outerReferenced.add(word);
  }
}

function _readPrecedingKeyword(jsCode, wordStart) {
  let bw = wordStart - 1;
  while (bw >= 0 && isWhitespace(jsCode[bw])) bw--;
  let hadStar = false;
  if (bw >= 0 && jsCode[bw] === '*') {
    hadStar = true;
    bw--;
    while (bw >= 0 && isWhitespace(jsCode[bw])) bw--;
  }
  let lastWordStart = bw;
  while (lastWordStart >= 0 && isIdentCont(jsCode[lastWordStart])) lastWordStart--;
  return { precedingWord: jsCode.slice(lastWordStart + 1, bw + 1), hadStar };
}

function _classifyDeclToken(ctx, jsCode, wordStart) {
  const { precedingWord, hadStar } = _readPrecedingKeyword(jsCode, wordStart);

  if (precedingWord === 'class' && !hadStar && !ctx.currentDecl) {
    return true;
  }
  if (DECL_KEYWORDS.has(precedingWord) || precedingWord === 'function') {
    ctx.currentDecl = precedingWord;
    ctx.declParenDepth = ctx.parenDepth;
    ctx.declBraceDepth = ctx.braceStack.length;
    ctx.declBracketDepth = ctx.bracketDepth;
    ctx.awaitingDecl = false;
    return true;
  }
  if (hadStar) return false;
  if (ctx.currentDecl && ctx.parenDepth === ctx.declParenDepth && ctx.braceStack.length === ctx.declBraceDepth && ctx.bracketDepth === ctx.declBracketDepth && ctx.awaitingDecl) {
    ctx.awaitingDecl = false;
    return true;
  }
  const lhsKw = _isLhsDestructuring(jsCode, wordStart);
  if (!lhsKw) return false;
  if (!ctx.currentDecl) {
    ctx.currentDecl = lhsKw;
    ctx.declParenDepth = ctx.parenDepth;
    ctx.declBraceDepth = ctx.braceStack.length > 0 ? ctx.braceStack.length - 1 : 0;
    ctx.declBracketDepth = ctx.bracketDepth > 0 ? ctx.bracketDepth - 1 : 0;
    ctx.awaitingDecl = false;
  }
  return true;
}

export function extractFreeIdentifiers(jsCode, reservedWords = null) {
  const ctx = {
    vars: new Set(),
    rootDeclared: new Set(),
    forHeaderDeclared: new Set(),
    outerReferenced: new Set(),
    i: 0,
    inStr: false,
    strChar: null,
    braceStack: [],
    bracketDepth: 0,
    parenDepth: 0,
    currentDecl: null,
    declParenDepth: 0,
    declBraceDepth: 0,
    declBracketDepth: 0,
    awaitingDecl: false,
    inForHeader: false,
    forParenDepth: 0,
    pendingLoopBrace: false,
    loopDepth: 0,
    loopBraceDepths: []
  };

  while (ctx.i < jsCode.length) {
    const c = jsCode[ctx.i];
    const next = jsCode[ctx.i + 1];

    if (ctx.inStr) {
      if (c === '\\') { ctx.i += 2; continue; }
      if (ctx.strChar === '`' && c === '$' && next === '{') {
        ctx.braceStack.push('{');
        ctx.inStr = false;
        ctx.i += 2;
        continue;
      }
      if (c === ctx.strChar) ctx.inStr = false;
      ctx.i++;
      continue;
    }
    if (c === '/' && next === '*') {
      const close = jsCode.indexOf('*/', ctx.i + 2);
      ctx.i = close === -1 ? jsCode.length : close + 2;
      continue;
    }
    if (c === '/' && next === '/') {
      const nl = jsCode.indexOf('\n', ctx.i + 2);
      ctx.i = nl === -1 ? jsCode.length : nl + 1;
      continue;
    }
    if (c === '/' && isRegexStart(jsCode, ctx.i)) {
      const end = consumeRegexEnd(jsCode, ctx.i);
      if (end !== -1) { ctx.i = end; continue; }
    }
    if (c === "'" || c === '"' || c === '`') {
      ctx.inStr = true;
      ctx.strChar = c;
      ctx.i++;
      continue;
    }
    if (_resetDeclOnBoundary(ctx, c) || _handleDeclPunctuation(ctx, c)) {
      ctx.i++;
      continue;
    }
    if (isIdentStart(c)) {
      _handleIdentToken(ctx, jsCode, reservedWords);
      continue;
    }
    ctx.i++;
  }

  for (const d of ctx.rootDeclared) ctx.vars.delete(d);
  for (const d of ctx.forHeaderDeclared) {
    if (!ctx.outerReferenced.has(d)) ctx.vars.delete(d);
  }
  return Array.from(ctx.vars);
}

function _resolveRelativeImport(specifier, fromFile) {
  if (!specifier.startsWith('.')) return null;
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [base, `${base}.js`, path.join(base, 'index.js')];
  for (let i = 0; i < candidates.length; i++) {
    try {
      if (fs.statSync(candidates[i]).isFile()) return candidates[i];
    } catch { }
  }
  return null;
}

function _skipCommentsAndWs(code, pos) {
  let p = pos;
  while (p < code.length) {
    if (isWhitespace(code[p])) { p++; continue; }
    if (code[p] === '/' && code[p + 1] === '/') {
      const nl = code.indexOf('\n', p + 2);
      p = nl === -1 ? code.length : nl + 1;
      continue;
    }
    if (code[p] === '/' && code[p + 1] === '*') {
      const close = code.indexOf('*/', p + 2);
      p = close === -1 ? code.length : close + 2;
      continue;
    }
    break;
  }
  return p;
}

function _matchFromClause(code, p, clauseStart) {
  if (!code.startsWith('from', p)) return null;
  if (p > clauseStart && isIdentCont(code[p - 1])) return null;
  const afterFrom = p + 4;
  if (isIdentCont(code[afterFrom])) return null;
  const q = _skipCommentsAndWs(code, afterFrom);
  if (code[q] !== "'" && code[q] !== '"') return null;
  const specEnd = consumeQuotedEnd(code, q, code[q]);
  return {
    clause: scanJs(code.slice(clauseStart, p), false).trim(),
    spec: code.slice(q + 1, specEnd - 1),
    nextIdx: specEnd
  };
}

function _scanImportAfterKeyword(code, startPos) {
  let p = _skipCommentsAndWs(code, startPos);
  if (p >= code.length || code[p] === '(' || code[p] === '.') {
    return { clause: null, spec: null, nextIdx: p };
  }
  if (code[p] === "'" || code[p] === '"') {
    const specEnd = consumeQuotedEnd(code, p, code[p]);
    return {
      clause: null,
      spec: code.slice(p + 1, specEnd - 1),
      nextIdx: specEnd,
      sideEffect: true
    };
  }

  const clauseStart = p;
  let inBraces = false;
  while (p < code.length) {
    const nextPos = _skipCommentsAndWs(code, p);
    if (nextPos !== p) { p = nextPos; continue; }
    const c = code[p];
    if (c === '{') { inBraces = true; p++; continue; }
    if (c === '}') { inBraces = false; p++; continue; }
    if (c === ';' || c === '(' || c === '=' || c === "'" || c === '"') {
      return { clause: null, spec: null, nextIdx: p };
    }
    if (!inBraces && c === 'f') {
      const matched = _matchFromClause(code, p, clauseStart);
      if (matched) return matched;
    }
    p++;
  }
  return { clause: null, spec: null, nextIdx: p };
}

function _scanExportFrom(code, startPos) {
  let p = _skipCommentsAndWs(code, startPos);
  if (code.startsWith('type', p) && !isIdentCont(code[p + 4])) {
    const afterType = _skipCommentsAndWs(code, p + 4);
    if (code[afterType] === '{' || code[afterType] === '*') p = afterType;
  }
  const c = code[p];
  if (c === '{') {
    const close = findMatchingBrace(code, p);
    if (close === -1) return null;
    p = close + 1;
  } else if (c === '*') {
    p++;
    const afterStar = _skipCommentsAndWs(code, p);
    if (code.startsWith('as', afterStar) && !isIdentCont(code[afterStar + 2]) && !isIdentCont(code[afterStar - 1])) {
      p = _skipCommentsAndWs(code, afterStar + 2);
      if (code[p] === "'" || code[p] === '"') {
        p = consumeQuotedEnd(code, p, code[p]);
      } else {
        while (p < code.length && isIdentCont(code[p])) p++;
      }
    } else {
      p = afterStar;
    }
  } else {
    return null;
  }
  p = _skipCommentsAndWs(code, p);
  if (!code.startsWith('from', p) || isIdentCont(code[p + 4]) || (p > 0 && isIdentCont(code[p - 1]))) return null;
  const q = _skipCommentsAndWs(code, p + 4);
  if (code[q] !== "'" && code[q] !== '"') return null;
  const specEnd = consumeQuotedEnd(code, q, code[q]);
  return { spec: code.slice(q + 1, specEnd - 1), nextIdx: specEnd };
}

function _bindImportClause(bindings, clause, target) {
  const braceStart = clause.indexOf('{');
  const preRaw = braceStart === -1 ? clause : clause.slice(0, braceStart);
  for (const seg of preRaw.split(',')) {
    const pre = seg.trim();
    if (!pre) continue;
    if (pre.startsWith('*')) {
      const nsMatch = pre.match(/^\*\s+as\s+([A-Za-z_$][\w$]*)$/);
      if (nsMatch) bindings.set(nsMatch[1], { ...target, exportName: '*' });
    } else if (/^[A-Za-z_$][\w$]*$/.test(pre)) {
      bindings.set(pre, { ...target, exportName: 'default' });
    }
  }
  if (braceStart === -1) return;
  const braceEnd = clause.indexOf('}', braceStart);
  const inner = braceEnd !== -1 ? clause.slice(braceStart + 1, braceEnd) : '';
  for (const part of inner.split(',')) {
    const clean = part.trim();
    if (!clean) continue;
    const asMatch = clean.match(/^([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)$/);
    if (asMatch) bindings.set(asMatch[2], { ...target, exportName: asMatch[1] });
    else if (/^[A-Za-z_$][\w$]*$/.test(clean)) bindings.set(clean, { ...target, exportName: clean });
  }
}

function _walkStaticImports(strippedComments, filePath, onImport) {
  if (!strippedComments) return;
  const state = { i: 0, inString: false, stringChar: null, tplBraces: [] };

  while (state.i < strippedComments.length) {
    if (_stepNonCode(strippedComments, state, 0)) continue;
    const idx = state.i;
    const c = strippedComments[idx];
    if (_updateTplBrace(state, c)) { state.i++; continue; }

    const atWordStart = idx === 0 || (!isIdentCont(strippedComments[idx - 1]) && strippedComments[idx - 1] !== '.');
    if (c === 'i' && atWordStart && strippedComments.startsWith('import', idx) && !isIdentCont(strippedComments[idx + 6])) {
      const { clause, spec, nextIdx, sideEffect } = _scanImportAfterKeyword(strippedComments, idx + 6);
      state.i = nextIdx;
      if (!spec) continue;
      if (!sideEffect && (!clause || clause.includes('=>'))) continue;
      const resolved = _resolveRelativeImport(spec, filePath);
      const target = spec.startsWith('.')
        ? (resolved ? { external: false, targetPath: resolved } : { external: true, specifier: spec })
        : { external: true, specifier: spec };
      onImport(clause, target, Boolean(sideEffect));
      continue;
    }
    if (c === 'e' && atWordStart && strippedComments.startsWith('export', idx) && !isIdentCont(strippedComments[idx + 6])) {
      const matched = _scanExportFrom(strippedComments, idx + 6);
      if (matched) {
        state.i = matched.nextIdx;
        const resolved = _resolveRelativeImport(matched.spec, filePath);
        const target = matched.spec.startsWith('.')
          ? (resolved ? { external: false, targetPath: resolved } : { external: true, specifier: matched.spec })
          : { external: true, specifier: matched.spec };
        onImport(null, target, false, true);
        continue;
      }
    }
    state.i++;
  }
}

export function parseModuleImports(strippedComments, filePath) {
  const bindings = new Map();
  _walkStaticImports(strippedComments, filePath, (clause, target, sideEffect, isExport) => {
    if (!sideEffect && !isExport) _bindImportClause(bindings, clause, target);
  });
  return bindings;
}

export function parseModuleDependencies(strippedComments, filePath) {
  const deps = [];
  const seen = new Set();
  _walkStaticImports(strippedComments, filePath, (_, target) => {
    if (target.external || !target.targetPath || seen.has(target.targetPath)) return;
    seen.add(target.targetPath);
    deps.push(target.targetPath);
  });
  return deps;
}

export function extractLocalDeclarations(code) {
  const ids = new Set();
  const reDecl = /\b(?:const|let|var)\s+(?:\{([^}]+)\}|\[([^\]]+)\]|([A-Za-z_$][\w$]*))|\bfunction\s+([A-Za-z_$][\w$]*)/g;
  for (const m of code.matchAll(reDecl)) {
    if (m[3]) { ids.add(m[3]); continue; }
    if (m[4]) { ids.add(m[4]); continue; }
    for (const part of (m[1] || m[2] || '').split(',')) {
      const clean = part.trim().replace(/=[\s\S]*$/, '').replace(/^\.\.\./, '').trim();
      const colon = clean.indexOf(':');
      const id = colon === -1 ? clean : clean.slice(colon + 1).trim();
      if (/^[A-Za-z_$][\w$]*$/.test(id)) ids.add(id);
    }
  }
  return ids;
}

export { _resolveRelativeImport as resolveRelativeImport };