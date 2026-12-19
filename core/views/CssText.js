/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

// css text transforms shared by the asset compiler and the css optimizer so
// neither module has to reach into the other through a late bound registry

export const BREAKPOINTS = ['sm', 'md', 'lg', 'xl', 'xxl', 'ultra'];

export const MEDIA_QUERIES = {
  sm: '(min-width:480px)',
  md: '(min-width:768px)',
  lg: '(min-width:1024px)',
  xl: '(min-width:1280px)',
  xxl: '(min-width:1536px)',
  ultra: '(min-width:1920px)',
};

function isEscapedAt(str, index) {
  let slashes = 0;
  let k = index - 1;
  while (k >= 0 && str[k] === '\\') {
    slashes++;
    k--;
  }
  return slashes % 2 === 1;
}

export function matchesDynamicPrefix(name, dynamicPrefixes) {
  if (!name) return false;
  for (const prefix of dynamicPrefixes) {
    if (prefix && prefix.length > 1 && name.startsWith(prefix)) return true;
  }
  return false;
}

export function matchesSafelist(cls, safelist) {
  if (!cls || !safelist || !safelist.length) return false;
  for (const item of safelist) {
    if (typeof item === 'string') {
      if (item.endsWith('*')) {
        if (cls.startsWith(item.slice(0, -1))) return true;
      } else if (item === cls) {
        return true;
      }
    } else if (item instanceof RegExp && item.test(cls)) {
      return true;
    }
  }
  return false;
}

// scan tokens truncate at characters outside the token set so a slash utility is scanned as its leading capture, responsive gating therefore checks the bare name and the capture
export function responsiveVariantUsed(bareClass, capture, prefix, usedClasses, dynamicPrefixes, safelist) {
  const candidates = [];
  if (bareClass) candidates.push(bareClass);
  if (capture && capture !== bareClass) candidates.push(capture);
  for (const cand of candidates) {
    const prefixed = `${prefix}:${cand}`;
    const scanPrefixed = prefixed.match(/^[a-zA-Z0-9\-_:]+/)?.[0];
    if (usedClasses.has(prefixed)
      || (scanPrefixed && scanPrefixed !== prefixed && usedClasses.has(scanPrefixed))
      || matchesDynamicPrefix(prefixed, dynamicPrefixes)
      || matchesSafelist(prefixed, safelist)
      || matchesSafelist(cand, safelist)) return true;
  }
  return false;
}

export function extractClassNames(content) {
  const names = new Set();
  const tokenRe = /[a-zA-Z0-9\-_:]+/g;
  let m;
  while ((m = tokenRe.exec(content)) !== null) {
    names.add(m[0]);
  }
  return names;
}

export function scanClassUsage(texts, { inverseMap = null } = {}) {
  const used = new Set();
  const dynamicPrefixes = new Set();
  const tokenRe = /[a-zA-Z0-9\-_:]+/g;
  const dynRe = /\b([a-zA-Z0-9_\-:]+)\$\{/g;
  for (const text of texts) {
    dynRe.lastIndex = 0;
    let dm;
    while ((dm = dynRe.exec(text)) !== null) {
      if (dm[1]) dynamicPrefixes.add(dm[1]);
    }
    tokenRe.lastIndex = 0;
    let m;
    while ((m = tokenRe.exec(text)) !== null) {
      const cls = m[0];
      // a bare token directly followed by [ comes from a regex character class such as the dstrn- icon validator, not from dynamic class construction
      if (text[m.index + cls.length] !== '[' && (cls.endsWith('-') || cls.endsWith('_')) && /^[a-zA-Z][a-zA-Z0-9_-]*[-_]$/.test(cls)) {
        dynamicPrefixes.add(cls);
      }
      if (inverseMap && inverseMap[cls]) {
        used.add(inverseMap[cls]);
        const colon = cls.indexOf(':');
        if (colon > -1) {
          const bp = cls.slice(0, colon);
          const rest = cls.slice(colon + 1);
          if (inverseMap[rest] && BREAKPOINTS.includes(bp)) {
            used.add(`${bp}:${inverseMap[rest]}`);
          }
        }
      } else {
        used.add(cls);
      }
    }
  }
  return { used, dynamicPrefixes };
}

function extractAtRules(cleanCss) {
  const atRules = [];
  let remainingCss = '';
  const len = cleanCss.length;
  let i = 0;

  while (i < len) {
    if (cleanCss[i] !== '@') {
      remainingCss += cleanCss[i];
      i++;
      continue;
    }

    const start = i;
    while (i < len && cleanCss[i] !== '{' && cleanCss[i] !== ';') {
      i++;
    }

    if (cleanCss[i] === ';') {
      atRules.push(cleanCss.slice(start, i + 1));
      i++;
      continue;
    }

    if (cleanCss[i] === '{') {
      let depth = 1;
      i++;
      let inString = false;
      let quote = null;
      while (i < len && depth > 0) {
        const c = cleanCss[i];
        if (inString) {
          if (c === '\\') { i += 2; continue; }
          if (c === quote) inString = false;
          i++;
          continue;
        }
        if (c === '"' || c === "'") {
          inString = true;
          quote = c;
          i++;
          continue;
        }
        if (c === '{') depth++;
        else if (c === '}') depth--;
        i++;
      }
      atRules.push(cleanCss.slice(start, i));
    }
  }

  return { atRules, remainingCss };
}

function stripCssComments(css) {
  let out = '';
  let i = 0;
  const len = css.length;
  while (i < len) {
    const c = css[i];
    if (c === '"' || c === "'") {
      const quote = c;
      out += c;
      i++;
      while (i < len) {
        const ch = css[i];
        out += ch;
        i++;
        if (ch === '\\') {
          if (i < len) {
            out += css[i];
            i++;
          }
          continue;
        }
        if (ch === quote) break;
      }
      continue;
    }
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end === -1 ? len : end + 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

export function parseUtilityRules(css) {
  const cleanCss = stripCssComments(css);
  const { atRules, remainingCss } = extractAtRules(cleanCss);
  const rules = [];
  const len = remainingCss.length;
  let pos = 0;
  while (pos < len) {
    let brace = -1;
    let inStr = false;
    let strCh = '';
    for (let j = pos; j < len; j++) {
      const ch = remainingCss[j];
      if (inStr) {
        if (ch === '\\') { j++; continue; }
        if (ch === strCh) inStr = false;
        continue;
      }
      if (ch === '"' || ch === "'") { inStr = true; strCh = ch; continue; }
      if (ch === '{') { brace = j; break; }
      if (ch === '}') pos = j + 1;
    }
    if (brace === -1) break;
    let depth = 1;
    let end = -1;
    inStr = false;
    strCh = '';
    for (let j = brace + 1; j < len; j++) {
      const ch = remainingCss[j];
      if (inStr) {
        if (ch === '\\') { j++; continue; }
        if (ch === strCh) inStr = false;
        continue;
      }
      if (ch === '"' || ch === "'") { inStr = true; strCh = ch; continue; }
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) { end = j; break; }
      }
    }
    if (end === -1) break;
    if (end === brace + 1) { pos = end + 1; continue; }
    const rawSelector = remainingCss.slice(pos, brace).trim();
    const declarations = remainingCss.slice(brace + 1, end).trim();
    pos = end + 1;
    if (!rawSelector) continue;

    const selectors = [];
    const parts = rawSelector.split(',');
    for (let part of parts) {
      part = part.trim();
      if (!part) continue;
      const selMatch = part.match(/^\.((?:\\[\s\S]|[\w\-])+)((?:(?:::?|:)[a-zA-Z0-9_\-]+(?:\([^)]*\))*)*)?(\s+.*)?$/);
      if (selMatch) {
        const rawClass = selMatch[1];
        const bareClass = rawClass.replace(/\\/g, '');
        const pseudo = selMatch[2] || '';
        const extra = selMatch[3] || '';
        selectors.push({ rawClass, bareClass, pseudo, extra, full: part });
      } else {
        selectors.push({ rawClass: null, bareClass: null, pseudo: '', extra: '', full: part });
      }
    }

    if (selectors.length > 0) {
      rules.push({ rawSelector, declarations, selectors });
    }
  }
  return { rules, atRules };
}

export function plainResponsiveSelector(sel, bp) {
  if (!sel || !sel.bareClass) return null;
  return `.${bp}\\:${sel.bareClass}${sel.pseudo}${sel.extra}`;
}

export function buildResponsiveRules(rules, transformSelector) {
  const blocks = [];
  for (const bp of BREAKPOINTS) {
    const bpRules = [];
    for (const rule of rules) {
      const activeSelectors = [];
      for (const sel of rule.selectors) {
        const transformed = transformSelector(sel, bp);
        if (transformed) activeSelectors.push(transformed);
      }
      if (activeSelectors.length > 0) {
        bpRules.push(`${activeSelectors.join(',')}{${rule.declarations}}`);
      }
    }
    if (bpRules.length > 0) {
      blocks.push(`@media ${MEDIA_QUERIES[bp]}{${bpRules.join('')}}`);
    }
  }
  return blocks.join('\n');
}

/**
 * split a stylesheet into selector/body pairs, skipping comments and strings
 * @param {string} css
 * @returns {Array<{selector: string, body: string}>}
 */
export function parseRules(css) {
  const rules = [];
  let i = 0;
  const len = css.length;
  let selectorStart = 0;
  let inString = false;
  let stringChar = '';

  const extractRuleBody = (start) => {
    let depth = 1;
    let pos = start;
    let bodyInString = false;
    let bodyStringChar = '';

    while (pos < len && depth > 0) {
      const ch = css[pos];
      if (!bodyInString && ch === '/' && css[pos + 1] === '*') {
        pos += 2;
        while (pos < len && !(css[pos] === '*' && css[pos + 1] === '/')) pos++;
        pos += 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        if (!bodyInString) {
          bodyInString = true;
          bodyStringChar = ch;
        } else if (ch === bodyStringChar && !isEscapedAt(css, pos)) {
          bodyInString = false;
        }
        pos++;
        continue;
      }
      if (!bodyInString && ch === '{') depth++;
      if (!bodyInString && ch === '}') depth--;
      pos++;
    }
    return pos;
  };

  while (i < len) {
    const c = css[i];
    if (!inString && c === '/' && css[i + 1] === '*') {
      i += 2;
      while (i < len && !(css[i] === '*' && css[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    if (c === '"' || c === "'") {
      if (!inString) {
        inString = true;
        stringChar = c;
      } else if (c === stringChar && !isEscapedAt(css, i)) {
        inString = false;
      }
    }
    if (!inString && c === '{') {
      const rawSelector = css.slice(selectorStart, i);
      const selector = rawSelector.replace(/\/\*[\s\S]*?\*\//g, '').trim();
      const bodyStart = i + 1;
      i = extractRuleBody(bodyStart);
      const body = css.slice(bodyStart, i - 1).trim();
      if (selector && !selector.startsWith('@')) {
        rules.push({ selector, body });
      }
      selectorStart = i;
      continue;
    }
    i++;
  }
  return rules;
}

function protectMath(input) {
  const mathExpressions = [];
  const re = /\b(calc|min|max|clamp)\(/gi;
  let result = '';
  let lastIndex = 0;
  let match;

  while ((match = re.exec(input)) !== null) {
    const startIndex = match.index;
    result += input.slice(lastIndex, startIndex);
    const openIndex = startIndex + match[0].length;
    let depth = 1;
    let i = openIndex;

    while (i < input.length && depth > 0) {
      const ch = input[i];
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      i++;
    }

    if (depth === 0) {
      const fullExpr = input.slice(startIndex, i);
      result += `___MATH_EXPR_${mathExpressions.length}___`;
      mathExpressions.push(fullExpr);
      lastIndex = i;
      re.lastIndex = i;
    } else {
      result += match[0];
      lastIndex = openIndex;
    }
  }

  result += input.slice(lastIndex);
  return { text: result, mathExpressions };
}

/**
 * minify a stylesheet without a parser dependency
 * @param {string} input
 * @returns {string}
 */
export function minifyCss(input) {
  let out = '';
  let i = 0;
  let buf = '';
  const len = input.length;
  let inString = false;
  let stringChar = '';
  let wsRun = '';
  let lastOutChar = '';

  const peek = (n = 1) => i + n < len ? input[i + n] : '';
  const isSig = (c) => '{};:,'.includes(c);
  const isWs = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

  const isSelectorColon = (pos) => {
    let depth = 0;
    let j = pos + 1;
    let scanStr = false;
    let scanCh = '';
    while (j < len) {
      const c = input[j];
      if (!scanStr && c === '/' && input[j + 1] === '*') {
        const end = input.indexOf('*/', j + 2);
        j = end === -1 ? len : end + 2;
        continue;
      }
      if (c === '"' || c === "'") {
        if (!scanStr) {
          scanStr = true;
          scanCh = c;
        } else if (c === scanCh && input[j - 1] !== '\\') {
          scanStr = false;
        }
        j++;
        continue;
      }
      if (scanStr) {
        j++;
        continue;
      }
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth = Math.max(0, depth - 1);
      else if (depth === 0 && c === '{') return true;
      else if (depth === 0 && (c === ';' || c === '}')) return false;
      j++;
    }
    return false;
  };

  const flushWs = (nextIsSig) => {
    if (!wsRun) return;
    if (!nextIsSig && lastOutChar && !isSig(lastOutChar) && !isWs(lastOutChar)) {
      out += ' ';
      lastOutChar = ' ';
    }
    wsRun = '';
  };

  while (i < len) {
    const c = input[i];

    if (!inString && c === '/' && peek() === '*') {
      flushWs(false);
      i += 2;
      while (i < len && !(input[i] === '*' && peek() === '/')) i++;
      i += 2;
      continue;
    }

    if (inString) {
      buf += c;
      if (c === '\\' && peek()) {
        buf += peek();
        i += 2;
        continue;
      }
      if (c === stringChar) {
        out += buf;
        lastOutChar = buf[buf.length - 1] || lastOutChar;
        buf = '';
        inString = false;
        stringChar = '';
      }
      i++;
      continue;
    }

    if (c === '"' || c === "'") {
      flushWs(false);
      inString = true;
      stringChar = c;
      buf = c;
      i++;
      continue;
    }

    if (isWs(c)) {
      wsRun += c;
      i++;
      continue;
    }

    if (isSig(c)) {
      if (c === ':' && isSelectorColon(i)) {
        if (wsRun && lastOutChar && !isSig(lastOutChar) && !isWs(lastOutChar) && !'>+~('.includes(lastOutChar)) {
          out += ' ';
          lastOutChar = ' ';
        }
        wsRun = '';
      } else {
        flushWs(true);
      }
      if (c === '}' && out.endsWith(';')) out = out.slice(0, -1);
      out += c;
      lastOutChar = c;
      i++;
      continue;
    }

    flushWs(false);
    out += c;
    lastOutChar = c;
    i++;
  }

  const { text: protectedOut, mathExpressions } = protectMath(out);

  const stripZeros = (text) => text
    .replace(/(^|[: ])(?:0(?:px|em|rem))/g, '$10')
    .replace(/(^|[: ])\.0+(?=[^0-9a-zA-Z.])/g, '$10');

  let stripped = '';
  let segStart = 0;
  let scan = 0;
  while (scan < protectedOut.length) {
    const c = protectedOut[scan];
    if (c === '"' || c === "'") {
      stripped += stripZeros(protectedOut.slice(segStart, scan));
      let j = scan + 1;
      while (j < protectedOut.length) {
        if (protectedOut[j] === '\\') {
          j += 2;
          continue;
        }
        if (protectedOut[j] === c) {
          j++;
          break;
        }
        j++;
      }
      stripped += protectedOut.slice(scan, j);
      scan = j;
      segStart = j;
      continue;
    }
    scan++;
  }
  stripped += stripZeros(protectedOut.slice(segStart));

  if (mathExpressions.length > 0) {
    stripped = stripped.replace(/___MATH_EXPR_(\d+)___/g, (_, idx) => mathExpressions[Number(idx)]);
  }

  return stripped.trim();
}

export function pruneCssClassRules(css, shouldKeepClass) {
  if (!css || typeof shouldKeepClass !== 'function') return css;
  const out = [];
  const len = css.length;
  let i = 0;

  const scanSegment = (from) => {
    let j = from;
    let inStr = false;
    let strCh = '';
    let paren = 0;
    let brack = 0;
    while (j < len) {
      const c = css[j];
      if (!inStr && c === '/' && css[j + 1] === '*') {
        const end = css.indexOf('*/', j + 2);
        j = end === -1 ? len : end + 2;
        continue;
      }
      if (c === '"' || c === "'") {
        if (!inStr) {
          inStr = true;
          strCh = c;
        } else if (c === strCh && !isEscapedAt(css, j)) {
          inStr = false;
        }
        j++;
        continue;
      }
      if (inStr) {
        j++;
        continue;
      }
      if (c === '(') paren++;
      else if (c === ')') paren = Math.max(0, paren - 1);
      else if (c === '[') brack++;
      else if (c === ']') brack = Math.max(0, brack - 1);
      else if (paren === 0 && brack === 0 && (c === '{' || c === ';')) return { pos: j, ch: c };
      j++;
    }
    return { pos: j, ch: '' };
  };

  while (i < len) {
    const start = i;
    const head = scanSegment(i);
    if (!head.ch) {
      out.push(css.slice(start));
      break;
    }
    if (head.ch === ';') {
      out.push(css.slice(start, head.pos + 1));
      i = head.pos + 1;
      continue;
    }
    const bracePos = head.pos;
    let depth = 1;
    let j = bracePos + 1;
    let inStr = false;
    let strCh = '';
    while (j < len && depth > 0) {
      const c = css[j];
      if (!inStr && c === '/' && css[j + 1] === '*') {
        const end = css.indexOf('*/', j + 2);
        j = end === -1 ? len : end + 2;
        continue;
      }
      if (c === '"' || c === "'") {
        if (!inStr) {
          inStr = true;
          strCh = c;
        } else if (c === strCh && !isEscapedAt(css, j)) {
          inStr = false;
        }
        j++;
        continue;
      }
      if (!inStr && c === '{') depth++;
      else if (!inStr && c === '}') depth--;
      j++;
    }
    const prelude = css.slice(start, bracePos);
    const trimmed = prelude.replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (!trimmed || trimmed.startsWith('@')) {
      out.push(css.slice(start, j));
      i = j;
      continue;
    }
    const selectors = [];
    let selStart = 0;
    let paren = 0;
    let brack = 0;
    let selStr = '';
    let inComment = false;
    let commentStart = -1;
    for (let k = 0; k <= prelude.length; k++) {
      const c = prelude[k] || '';
      if (!selStr && !inComment && c === '/' && prelude[k + 1] === '*') {
        inComment = true;
        commentStart = k;
      } else if (inComment && c === '*' && prelude[k + 1] === '/' && k >= commentStart + 2) inComment = false;
      if (c === '"' || c === "'") {
        if (!selStr && !inComment) selStr = c;
        else if (c === selStr && !isEscapedAt(prelude, k)) selStr = '';
      }
      if (!selStr && !inComment) {
        if (c === '(') paren++;
        else if (c === ')') paren = Math.max(0, paren - 1);
        else if (c === '[') brack++;
        else if (c === ']') brack = Math.max(0, brack - 1);
        else if (c === ',' && paren === 0 && brack === 0) {
          selectors.push(prelude.slice(selStart, k));
          selStart = k + 1;
        }
      }
    }
    selectors.push(prelude.slice(selStart));
    const kept = selectors.filter((sel) => {
      const bare = sel.replace(/\/\*[\s\S]*?\*\//g, '').replace(/"[^"]*"|'[^']*'/g, '""');
      const tokens = [];
      const stack = [];
      for (const m of bare.matchAll(/(:not\(|:-[a-z]+-not\()|(\()|(\))|\.([a-zA-Z0-9_-]+)/gi)) {
        if (m[1]) stack.push(true);
        else if (m[2]) stack.push(false);
        else if (m[3]) stack.pop();
        else if (m[4] && !stack.includes(true)) tokens.push(m[4]);
      }
      return tokens.length === 0 || tokens.some(cls => shouldKeepClass(cls));
    });
    if (kept.length === selectors.length) {
      out.push(css.slice(start, j));
    } else if (kept.length > 0) {
      out.push(kept.map(s => s.trim()).join(',') + css.slice(bracePos, j));
    }
    i = j;
  }
  return out.join('');
}

/**
 * strip the framework copyright banner from generated sources
 * @param {string} content
 * @returns {string}
 */
export function stripBanner(content) {
  if (typeof content !== 'string') return content;
  return content
    .replace(/\/\*(?:(?!\*\/)[\s\S])*?copyright\s+[0-9]{4}(?:-[0-9]{4})?\s+dstrn[\s\S]*?\*\/\s*/gi, '')
    .replace(/^\s*\/\*(?:(?!\*\/)[\s\S])*?(?:copyright|licensed?\s+under)[\s\S]*?\*\/\s*/i, '');
}
