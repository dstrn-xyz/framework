/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Config from '../support/Config.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { scanBalancedParens, scanUntilToken } from '../support/Scanner.js';

const RE_SECTION_TOKEN = /<!--|<[sS][cC][rR][iI][pP][tT](?=[\s>])|\{\{|\{!!|@(?:section|endsection|js|extends|yield|include)/g;
const RE_SCRIPT_CLOSE = /<\/script\s*>/gi;

function isWordChar(c) {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95;
}

function isAsciiLetter(c) {
  return (c >= 97 && c <= 122) || (c >= 65 && c <= 90);
}

function isSpaceChar(c) {
  return c === 32 || c === 9 || c === 10 || c === 13;
}

function isHyphenatedDomainTail(content, idx) {
  let p = idx + 1;
  const limit = Math.min(content.length, p + 64);
  while (p < limit) {
    const ch = content.charCodeAt(p);
    if (isAsciiLetter(ch) || (ch >= 48 && ch <= 57) || ch === 45) {
      p++;
      continue;
    }
    return ch === 46 && p > idx + 1 && p + 1 < content.length && isAsciiLetter(content.charCodeAt(p + 1));
  }
  return false;
}

export function isIdentEnd(content, idx) {
  return idx >= content.length || !isWordChar(content.charCodeAt(idx));
}

export function isDirectiveEnd(content, idx) {
  if (idx >= content.length) return true;
  const c = content.charCodeAt(idx);
  if (isWordChar(c)) return false;
  if (c === 46 && idx + 1 < content.length && isAsciiLetter(content.charCodeAt(idx + 1))) return false;
  if (c === 45 && isHyphenatedDomainTail(content, idx)) return false;
  return true;
}

export function isJsBlockOpen(content, pos) {
  if (pos > 0) {
    const prev = content.charCodeAt(pos - 1);
    if (prev === 64 || isWordChar(prev)) return false;
  }
  const after = pos + 3;
  return after < content.length && isSpaceChar(content.charCodeAt(after));
}

function skipSpaces(content, idx) {
  while (idx < content.length && isSpaceChar(content.charCodeAt(idx))) {
    idx++;
  }
  return idx;
}

function findCommentEnd(content, startPos) {
  const end = content.indexOf('-->', startPos);
  return end === -1 ? -1 : end + 3;
}

function findScriptClose(content, startPos) {
  const openEnd = content.indexOf('>', startPos + 7);
  if (openEnd === -1) return -1;
  RE_SCRIPT_CLOSE.lastIndex = openEnd + 1;
  const m = RE_SCRIPT_CLOSE.exec(content);
  return m ? m.index + m[0].length : -1;
}

function findJsBlockEnd(content, startPos) {
  let idx = content.indexOf('@endjs', startPos);
  while (idx !== -1) {
    if ((idx === 0 || content.charCodeAt(idx - 1) !== 64) && isDirectiveEnd(content, idx + 6)) {
      return idx + 6;
    }
    idx = content.indexOf('@endjs', idx + 6);
  }
  return -1;
}

export function countNewlines(str, end) {
  let count = 0;
  let idx = str.indexOf('\n');
  while (idx !== -1 && idx < end) {
    count++;
    idx = str.indexOf('\n', idx + 1);
  }
  return count;
}

function parseSectionOpen(content, afterKeyword) {
  let p = skipSpaces(content, afterKeyword);
  if (p >= content.length || content.charCodeAt(p) !== 40) return null;
  p = skipSpaces(content, p + 1);
  if (p >= content.length) return null;
  const quote = content.charCodeAt(p);
  if (quote !== 39 && quote !== 34) return null;
  const nameStart = p + 1;
  const quoteChar = quote === 39 ? "'" : '"';
  const nameEnd = content.indexOf(quoteChar, nameStart);
  if (nameEnd === -1 || nameEnd === nameStart) return null;
  const otherIdx = content.indexOf(quote === 39 ? '"' : "'", nameStart);
  if (otherIdx !== -1 && otherIdx < nameEnd) return null;
  p = skipSpaces(content, nameEnd + 1);
  if (p >= content.length || content.charCodeAt(p) !== 41) return null;
  return { name: content.slice(nameStart, nameEnd), end: p + 1 };
}

function scanTemplateTokens(content) {
  const tokens = [];
  const directives = [];
  const attempts = [];
  RE_SECTION_TOKEN.lastIndex = 0;
  let match;

  while ((match = RE_SECTION_TOKEN.exec(content)) !== null) {
    const pos = match.index;
    const tok = match[0];
    const c0 = tok.charCodeAt(0);

    if (c0 === 60) {
      const end = tok.charCodeAt(1) === 33
        ? findCommentEnd(content, pos + 4)
        : findScriptClose(content, pos);
      if (end !== -1) RE_SECTION_TOKEN.lastIndex = end;
      continue;
    }

    if (c0 === 123) {
      const isRaw = tok.charCodeAt(1) === 33;
      const offset = isRaw ? 3 : 2;
      const closeIdx = scanUntilToken(content, pos + offset, isRaw ? '!!}' : '}}');
      if (closeIdx !== -1) RE_SECTION_TOKEN.lastIndex = closeIdx + offset;
      continue;
    }

    if (pos > 0 && content.charCodeAt(pos - 1) === 64) continue;

    if (tok.length === 3) {
      const afterJs = skipSpaces(content, pos + 3);
      if (afterJs < content.length && content.charCodeAt(afterJs) === 40) {
        const paren = scanBalancedParens(content, afterJs + 1);
        if (paren.closed) RE_SECTION_TOKEN.lastIndex = paren.endIdx;
        continue;
      }
      if (isJsBlockOpen(content, pos)) {
        const end = findJsBlockEnd(content, pos + 3);
        if (end !== -1) RE_SECTION_TOKEN.lastIndex = end;
      }
      continue;
    }

    if (tok === '@section') {
      const opened = parseSectionOpen(content, pos + 8);
      if (opened) {
        tokens.push({ type: 1, name: opened.name, start: pos, end: opened.end });
        RE_SECTION_TOKEN.lastIndex = opened.end;
      }
      continue;
    }

    if (tok === '@endsection') {
      if (isDirectiveEnd(content, pos + 11)) {
        tokens.push({ type: 2, start: pos, end: pos + 11 });
      }
      continue;
    }

    const opened = parseSectionOpen(content, pos + tok.length);
    if (opened) {
      directives.push({ kind: tok.slice(1), name: opened.name, start: pos, end: opened.end });
      RE_SECTION_TOKEN.lastIndex = opened.end;
    } else {
      attempts.push({ kind: tok.slice(1), start: pos });
    }
  }

  return { tokens, directives, attempts };
}

export function findTemplateDirectives(content, kind) {
  return scanTemplateTokens(content).directives.filter(d => d.kind === kind);
}

export function hasUnparsedTemplateDirective(content, kind) {
  return scanTemplateTokens(content).attempts.some(d => d.kind === kind);
}

// a layout declaration only counts ahead of any other content so literal @extends text inside markup stays inert
function leadingExtendsMatch(content, ext) {
  if (!ext) return null;
  const prefix = content.slice(0, ext.start).replace(/<!--[\s\S]*?-->/g, '');
  return /^\s*$/.test(prefix) ? ext : null;
}

export function findExtendsDirective(content) {
  return leadingExtendsMatch(content, scanTemplateTokens(content).directives.find(d => d.kind === 'extends') || null);
}

function sliceExcludingTokens(content, start, end, tokens, fromIdx, toIdx) {
  let out = '';
  let cursor = start;
  for (let i = fromIdx; i < toIdx; i++) {
    const t = tokens[i];
    if (t.start > cursor) out += content.slice(cursor, t.start);
    cursor = t.end;
  }
  if (cursor < end) out += content.slice(cursor, end);
  return out;
}

export function applySectionsToContent(content, sections) {
  let result = content;
  let iter = 0;
  const maxDepth = Config.get('view.maxYieldDepth') || 30;

  while (iter < maxDepth) {
    const yields = findTemplateDirectives(result, 'yield');
    if (yields.length === 0) break;
    for (let i = yields.length - 1; i >= 0; i--) {
      const y = yields[i];
      const replacement = Object.hasOwn(sections, y.name) ? sections[y.name] : '';
      result = result.slice(0, y.start) + replacement + result.slice(y.end);
    }
    iter++;
  }

  if (findTemplateDirectives(result, 'yield').length > 0) {
    throw new DiagnosticError(
      'section yield recursion exceeded maximum allowed depth',
      {
        for: 'view.maxYieldDepth',
        received: iter,
        limit: maxDepth,
        tip: 'check for circular or deeply nested yield and section calls in your layout'
      }
    );
  }

  return result;
}

export function extractSections(content, viewName = null, isLocal = false) {
  const scanned = scanTemplateTokens(content);
  const extMatch = leadingExtendsMatch(content, scanned.directives.find(d => d.kind === 'extends') || null);
  const layout = extMatch ? extMatch.name : null;

  if (!content.includes('@section')) {
    const cleaned = extMatch ? content.slice(0, extMatch.start) + content.slice(extMatch.end) : content;
    return { content: cleaned, layout, sections: {} };
  }

  const tokens = scanned.tokens;
  const sections = {};
  const stack = [];
  const rangesToRemove = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type === 1) {
      if (stack.length > 0) stack[stack.length - 1].hasNested = true;
      stack.push({
        name: tok.name,
        startIndex: tok.start,
        contentStart: tok.end,
        tokenIdx: i,
        hasNested: false
      });
      continue;
    }

    if (stack.length === 0) continue;

    const open = stack.pop();
    const sectionContent = open.hasNested
      ? sliceExcludingTokens(content, open.contentStart, tok.start, tokens, open.tokenIdx + 1, i)
      : content.slice(open.contentStart, tok.start);
    if (isLocal && viewName) {
      const lineOffset = countNewlines(content, open.startIndex) + 1;
      sections[open.name] = `<!-- __SF:${viewName}:${lineOffset} -->${sectionContent}<!-- __SF_END -->`;
    } else {
      sections[open.name] = sectionContent;
    }
    if (stack.length === 0) {
      rangesToRemove.push({ start: open.startIndex, end: tok.end });
    }
  }

  if (stack.length > 0) {
    const open = stack[stack.length - 1];
    const where = viewName ? ` in ${viewName}.d` : '';
    throw new DiagnosticError(
      `unclosed @section("${open.name}") directive${where}`,
      {
        for: '@section',
        received: open.name,
        expected: '@endsection',
        tip: `add @endsection to close section "${open.name}"`
      }
    );
  }

  let cleaned = '';
  let lastIndex = 0;
  for (let i = 0; i < rangesToRemove.length; i++) {
    const range = rangesToRemove[i];
    cleaned += content.slice(lastIndex, range.start);
    lastIndex = range.end;
  }
  cleaned += content.slice(lastIndex);
  if (extMatch) {
    let removedBefore = 0;
    let insideRemoved = false;
    for (const range of rangesToRemove) {
      if (extMatch.start >= range.start && extMatch.end <= range.end) insideRemoved = true;
      else if (range.end <= extMatch.start) removedBefore += range.end - range.start;
    }
    if (!insideRemoved) {
      const adjStart = extMatch.start - removedBefore;
      cleaned = cleaned.slice(0, adjStart) + cleaned.slice(adjStart + (extMatch.end - extMatch.start));
    }
  }

  return { content: cleaned, layout, sections };
}
