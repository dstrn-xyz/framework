/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

const SYM_SYNC_CLASS_ATTR = Symbol('syncClassAttr');
const SYM_RESET_CLASSES = Symbol('resetClasses');

export class SimulatedClassList {
  #el;
  #classes;

  constructor(element) {
    this.#el = element;
    this.#classes = new Set();
  }

  [SYM_RESET_CLASSES](value) {
    this.#classes.clear();
    value.split(/\s+/).filter(Boolean).forEach(c => this.#classes.add(c));
  }

  add(...names) {
    names.forEach(n => { if (n) this.#classes.add(n); });
    this.#sync();
  }

  remove(...names) {
    names.forEach(n => { if (n) this.#classes.delete(n); });
    this.#sync();
  }

  contains(name) {
    return this.#classes.has(name);
  }

  toggle(name, force) {
    const res = force !== undefined ? force : !this.#classes.has(name);
    if (res) this.#classes.add(name);
    else this.#classes.delete(name);
    this.#sync();
    return res;
  }

  get value() {
    return Array.from(this.#classes).join(' ');
  }

  #sync() {
    this.#el?.[SYM_SYNC_CLASS_ATTR]?.(this.value);
  }

  [Symbol.iterator]() {
    return this.#classes.values();
  }
}

export class SimulatedTextNode {
  constructor(text) {
    this.nodeType = 3;
    this.textContent = String(text ?? '');
    this.parentNode = null;
  }
}

function unsupportedSelector(sel) {
  return new Error(`unsupported selector syntax: ${sel}`);
}

function splitTopLevelCommas(s) {
  const parts = [];
  let current = '';
  let bracket = 0;
  let paren = 0;
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const char = s[i];
    if (quote) {
      current += char;
      if (char === quote && s[i - 1] !== '\\') quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
      current += char;
    } else if (char === '[') {
      bracket++;
      current += char;
    } else if (char === ']') {
      bracket--;
      current += char;
    } else if (char === '(') {
      paren++;
      current += char;
    } else if (char === ')') {
      paren--;
      current += char;
    } else if (char === ',' && bracket === 0 && paren === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts;
}

function parseCompound(s) {
  const tokens = [];
  let i = 0;
  while (i < s.length) {
    const rest = s.slice(i);
    if (rest.startsWith('*')) {
      if (i !== 0) throw unsupportedSelector(s);
      tokens.push({ kind: 'universal' });
      i += 1;
    } else if (rest.startsWith('#')) {
      const m = rest.match(/^#([a-zA-Z0-9_-]+)/);
      if (!m) throw unsupportedSelector(s);
      tokens.push({ kind: 'id', value: m[1] });
      i += m[0].length;
    } else if (rest.startsWith('.')) {
      const m = rest.match(/^\.([a-zA-Z0-9_-]+)/);
      if (!m) throw unsupportedSelector(s);
      tokens.push({ kind: 'class', value: m[1] });
      i += m[0].length;
    } else if (rest.startsWith('[')) {
      let end = -1;
      let quote = null;
      for (let j = 1; j < rest.length; j++) {
        const char = rest[j];
        if (quote) {
          if (char === quote && rest[j - 1] !== '\\') quote = null;
        } else if (char === '"' || char === "'") {
          quote = char;
        } else if (char === ']') {
          end = j;
          break;
        }
      }
      if (end === -1) throw unsupportedSelector(s);
      const inside = rest.slice(1, end).trim();
      const m = inside.match(/^([a-zA-Z0-9_:\-.]+)(?:\s*(~=|\|=|\^=|\$=|\*=|=)\s*([\s\S]*))?$/);
      if (!m) throw unsupportedSelector(s);
      if (m[2] && m[2] !== '=') throw unsupportedSelector(s);
      let value = null;
      if (m[2] === '=') {
        const raw = (m[3] || '').trim();
        if ((raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) || (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2)) {
          value = raw.slice(1, -1);
        } else if (/["']/.test(raw)) {
          throw unsupportedSelector(s);
        } else {
          value = raw;
        }
      }
      tokens.push({ kind: 'attr', name: m[1], value });
      i += end + 1;
    } else if (rest.startsWith(':not(')) {
      let depth = 0;
      let end = -1;
      for (let j = 4; j < rest.length; j++) {
        if (rest[j] === '(') depth++;
        else if (rest[j] === ')') {
          depth--;
          if (depth === 0) { end = j; break; }
        }
      }
      if (end === -1) throw unsupportedSelector(s);
      const inner = rest.slice(5, end).trim();
      if (!inner) throw unsupportedSelector(s);
      tokens.push({ kind: 'not', value: inner });
      parseCompoundOrList(inner, s);
      i += end + 1;
    } else if (rest.startsWith(':')) {
      const m = rest.match(/^:([a-zA-Z-]+)/);
      if (!m) throw unsupportedSelector(s);
      const name = m[1].toLowerCase();
      if (name !== 'checked' && name !== 'disabled') throw unsupportedSelector(s);
      tokens.push({ kind: 'pseudo', value: name });
      i += m[0].length;
    } else if (/^[a-zA-Z]/.test(rest)) {
      if (i !== 0) throw unsupportedSelector(s);
      const m = rest.match(/^[a-zA-Z][a-zA-Z0-9-]*/);
      tokens.push({ kind: 'tag', value: m[0].toLowerCase() });
      i += m[0].length;
    } else {
      throw unsupportedSelector(s);
    }
  }
  if (tokens.length === 0) throw unsupportedSelector(s);
  return tokens;
}

function parseCompoundOrList(s, whole) {
  const parts = splitTopLevelCommas(s).map(p => p.trim()).filter(Boolean);
  if (parts.length === 0) throw unsupportedSelector(whole);
  for (const part of parts) parseCompound(part);
}

function tokensMatch(node, tokens) {
  for (const token of tokens) {
    if (token.kind === 'id') {
      if (node.id !== token.value) return false;
    } else if (token.kind === 'class') {
      if (!node.classList.contains(token.value)) return false;
    } else if (token.kind === 'attr') {
      if (token.value === null) {
        if (!node.hasAttribute(token.name)) return false;
      } else if (node.getAttribute(token.name) !== token.value) {
        return false;
      }
    } else if (token.kind === 'not') {
      if (matchesSelector(node, token.value)) return false;
    } else if (token.kind === 'pseudo') {
      if (token.value === 'checked' && !node.checked) return false;
      if (token.value === 'disabled' && !node.disabled) return false;
    } else if (token.kind === 'tag') {
      if (node.tagName.toLowerCase() !== token.value) return false;
    }
  }
  return true;
}

function matchesSelector(node, sel) {
  if (!node || node.nodeType !== 1) return false;
  if (typeof sel !== 'string') throw unsupportedSelector(String(sel));
  const s = sel.trim();
  if (!s) throw unsupportedSelector(sel);
  const parts = splitTopLevelCommas(s).map(p => p.trim());
  if (parts.length > 1) {
    return parts.some(part => matchesSelector(node, part));
  }
  return tokensMatch(node, parseCompound(s));
}

function parseSelectorChain(sel) {
  const chain = [];
  let current = '';
  let combinator = ' ';
  let bracket = 0;
  let paren = 0;
  let quote = null;
  const flush = () => {
    const compound = current.trim();
    if (compound) chain.push({ combinator, compound });
    current = '';
  };

  for (let i = 0; i < sel.length; i++) {
    const char = sel[i];
    if (quote) {
      current += char;
      if (char === quote && sel[i - 1] !== '\\') quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === '[') { bracket++; current += char; continue; }
    if (char === ']') { bracket--; current += char; continue; }
    if (char === '(') { paren++; current += char; continue; }
    if (char === ')') { paren--; current += char; continue; }
    if (bracket === 0 && paren === 0 && char === '>') {
      if (combinator === '>' && !current.trim()) throw unsupportedSelector(sel);
      flush();
      combinator = '>';
      continue;
    }
    if (bracket === 0 && paren === 0 && (char === '+' || char === '~')) {
      throw unsupportedSelector(sel);
    }
    if (bracket === 0 && paren === 0 && /\s/.test(char)) {
      if (current.trim().length > 0) {
        flush();
        combinator = ' ';
      }
      continue;
    }
    current += char;
  }
  flush();
  if (chain.length === 0) return chain;
  if (chain[0].combinator === '>') throw unsupportedSelector(sel);
  if (combinator === '>' && !current.trim() && sel.trim().endsWith('>')) throw unsupportedSelector(sel);
  return chain;
}

export function querySelectorAll(root, selector) {
  if (!selector || typeof selector !== 'string' || !selector.trim()) return [];
  const commaSeparated = splitTopLevelCommas(selector.trim()).map(s => s.trim()).filter(Boolean);
  if (commaSeparated.length > 1) {
    const seen = new Set();
    const all = [];
    for (const single of commaSeparated) {
      for (const node of querySelectorAll(root, single)) {
        if (!seen.has(node)) {
          seen.add(node);
          all.push(node);
        }
      }
    }
    return all;
  }

  const chain = parseSelectorChain(selector.trim());
  if (chain.length === 0) return [];
  for (const step of chain) parseCompoundOrList(step.compound, selector);

  let candidates = [root];
  for (const step of chain) {
    const next = [];
    for (const parent of candidates) {
      if (step.combinator === '>') {
        for (const child of parent.children || []) {
          if (matchesSelector(child, step.compound)) next.push(child);
        }
      } else {
        const walk = (node) => {
          if (node.nodeType === 1) {
            if (matchesSelector(node, step.compound)) next.push(node);
            for (const child of node.children || []) walk(child);
          }
        };
        for (const child of parent.children || []) walk(child);
      }
    }
    candidates = next;
    if (candidates.length === 0) break;
  }
  return candidates;
}

export class SimulatedElement {
  #attrs;
  #value;
  #checked;
  #selected;
  #disabled;

  constructor(tagName = 'DIV') {
    this.tagName = tagName.toUpperCase();
    this.nodeType = this.tagName === 'FRAGMENT' ? 11 : 1;
    this.classList = new SimulatedClassList(this);
    this.childNodes = [];
    this.children = [];
    this.parentNode = null;
    this.#attrs = new Map();
    this.#value = undefined;
    this.#checked = false;
  }

  get id() { return this.getAttribute('id') || ''; }
  set id(v) { this.setAttribute('id', v); }

  get name() { return this.getAttribute('name') || ''; }
  set name(v) { this.setAttribute('name', v); }

  get value() {
    if (this.#value !== undefined) return this.#value;
    const attrVal = this.getAttribute('value');
    if (attrVal !== undefined) return attrVal;
    if (this.tagName === 'TEXTAREA') {
      return this.textContent || '';
    }
    if (this.tagName === 'SELECT') {
      const selected = this.querySelector('option[selected]') || this.querySelector('option');
      return selected ? (selected.getAttribute('value') ?? selected.textContent) : '';
    }
    if (this.tagName === 'OPTION') {
      return this.textContent || '';
    }
    return '';
  }
  set value(v) {
    this.#value = String(v ?? '');
  }

  get checked() {
    return this.#checked;
  }
  set checked(v) {
    this.#checked = Boolean(v);
  }

  get selected() {
    return this.#selected !== undefined ? this.#selected : this.hasAttribute('selected');
  }
  set selected(v) {
    this.#selected = Boolean(v);
    if (v) this.setAttribute('selected', '');
    else this.removeAttribute('selected');
  }

  get disabled() {
    return this.#disabled !== undefined ? this.#disabled : this.hasAttribute('disabled');
  }
  set disabled(v) {
    this.#disabled = Boolean(v);
    if (v) this.setAttribute('disabled', '');
    else this.removeAttribute('disabled');
  }

  get multiple() {
    return this.hasAttribute('multiple');
  }

  get action() { return this.getAttribute('action') || ''; }
  get method() { return (this.getAttribute('method') || 'GET').toUpperCase(); }
  get href() { return this.getAttribute('href') || ''; }
  get type() { return (this.getAttribute('type') || (this.tagName === 'BUTTON' ? 'submit' : 'text')).toLowerCase(); }

  [SYM_SYNC_CLASS_ATTR](value) {
    this.#attrs.set('class', value);
  }

  getAttribute(name) {
    return this.#attrs.get(name.toLowerCase());
  }

  setAttribute(name, value) {
    const k = name.toLowerCase();
    const v = String(value ?? '');
    this.#attrs.set(k, v);
    if (k === 'class') {
      this.classList?.[SYM_RESET_CLASSES]?.(v);
    }
    if (k === 'value') {
      this.#value = v;
    }
    if (k === 'checked') {
      this.#checked = true;
    }
    if (k === 'selected') {
      this.#selected = true;
    }
    if (k === 'disabled') {
      this.#disabled = true;
    }
  }

  removeAttribute(name) {
    const k = name.toLowerCase();
    this.#attrs.delete(k);
    if (k === 'value') this.#value = undefined;
    if (k === 'checked') this.#checked = false;
    if (k === 'selected') this.#selected = false;
    if (k === 'disabled') this.#disabled = false;
  }

  hasAttribute(name) {
    return this.#attrs.has(name.toLowerCase());
  }

  appendChild(node) {
    node.parentNode = this;
    this.childNodes.push(node);
    if (node.nodeType === 1) {
      this.children.push(node);
    }
    return node;
  }

  querySelector(sel) {
    return querySelectorAll(this, sel)[0] || null;
  }

  querySelectorAll(sel) {
    return querySelectorAll(this, sel);
  }

  closest(sel) {
    let curr = this;
    while (curr) {
      if (curr.nodeType === 1 && matchesSelector(curr, sel)) return curr;
      curr = curr.parentNode;
    }
    return null;
  }

  get textContent() {
    let out = '';
    for (const child of this.childNodes) {
      out += child.textContent;
    }
    return out;
  }

  set textContent(v) {
    this.childNodes = [];
    this.children = [];
    if (v) {
      this.appendChild(new SimulatedTextNode(v));
    }
  }

  dispatchEvent() {
    return true;
  }
}

export function parseHtml(html) {
  const root = new SimulatedElement('DOCUMENT');
  if (!html || typeof html !== 'string') return root;

  const tagRegex = /<(\/)?([a-zA-Z0-9_\-]+)([^>]*)>|([^<]+)/g;
  let match;
  const stack = [root];

  while ((match = tagRegex.exec(html)) !== null) {
    const isClosing = match[1] === '/';
    const tagName = match[2];
    const rawAttrs = match[3];
    const text = match[4];

    if (text) {
      const trimmed = text.trim();
      if (trimmed) {
        stack[stack.length - 1].appendChild(new SimulatedTextNode(text));
      }
      continue;
    }

    if (isClosing) {
      if (stack.length > 1) {
        stack.pop();
      }
      continue;
    }

    const el = new SimulatedElement(tagName);
    if (rawAttrs) {
      const attrRegex = /([a-zA-Z0-9_:.\-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let attrMatch;
      while ((attrMatch = attrRegex.exec(rawAttrs)) !== null) {
        const attrName = attrMatch[1];
        const attrValue = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? '';
        el.setAttribute(attrName, attrValue);
      }
    }

    stack[stack.length - 1].appendChild(el);

    const isSelfClosing = (rawAttrs && rawAttrs.endsWith('/')) ||
      ['INPUT', 'IMG', 'BR', 'HR', 'META', 'LINK', 'SOURCE'].includes(tagName.toUpperCase());

    if (!isSelfClosing) {
      stack.push(el);
    }
  }

  return root;
}