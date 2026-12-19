/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { waitFor } from './_wait.js';

export class MockClassList {
  constructor() {
    this._classes = new Set();
  }

  add(...names) {
    names.forEach(n => {
      if (n) this._classes.add(n);
    });
  }

  remove(...names) {
    names.forEach(n => {
      if (n) this._classes.delete(n);
    });
  }

  contains(name) {
    return this._classes.has(name);
  }

  toggle(name, force) {
    if (force === true) {
      this._classes.add(name);
      return true;
    }
    if (force === false) {
      this._classes.delete(name);
      return false;
    }
    if (this._classes.has(name)) {
      this._classes.delete(name);
      return false;
    }
    this._classes.add(name);
    return true;
  }

  get value() {
    return Array.from(this._classes).join(' ');
  }

  [Symbol.iterator]() {
    return this._classes.values();
  }
}

export class MockStyle {
  constructor() {
    this._props = new Map();
  }

  setProperty(k, v) {
    this._props.set(k, String(v));
    const camel = k.replace(/-([a-z])/g, (_, l) => l.toUpperCase());
    this[camel] = String(v);
  }

  getPropertyValue(k) {
    return this._props.get(k) || this[k] || '';
  }

  removeProperty(k) {
    this._props.delete(k);
    const camel = k.replace(/-([a-z])/g, (_, l) => l.toUpperCase());
    delete this[camel];
  }
}

export class MockTextNode {
  constructor(text) {
    this.nodeType = 3;
    this.textContent = String(text ?? '');
    this.parentNode = null;
  }

  get nodeValue() {
    return this.textContent;
  }

  set nodeValue(value) {
    this.textContent = value === null || value === undefined ? '' : String(value);
  }

  cloneNode() {
    return new MockTextNode(this.textContent);
  }
}

export function matchesSingleSelector(node, sel) {
  if (!node || node.nodeType !== 1) return false;
  const s = sel.trim();
  if (!s || s === '*') return true;
  if (s.includes(',')) {
    return s.split(',').some(part => matchesSingleSelector(node, part.trim()));
  }

  const parts = s.match(/([a-zA-Z0-9_\-]+|#[a-zA-Z0-9_\-]+|\.[a-zA-Z0-9_\-]+|\[[^\]]+\]|:not\([^)]+\)|:checked|:disabled)/g);
  if (!parts) return false;

  for (const part of parts) {
    if (part === ':checked') {
      if (!node.checked) return false;
    } else if (part === ':disabled') {
      if (!node.disabled) return false;
    } else if (part.startsWith('.')) {
      if (!node.classList.contains(part.slice(1))) return false;
    } else if (part.startsWith('#')) {
      if (node.id !== part.slice(1)) return false;
    } else if (part.startsWith(':not(')) {
      const inner = part.slice(5, -1).trim();
      if (matchesSingleSelector(node, inner)) return false;
    } else if (part.startsWith('[')) {
      const inside = part.slice(1, -1);
      const eqIdx = inside.indexOf('=');
      if (eqIdx === -1) {
        if (!node.hasAttribute(inside.trim())) return false;
      } else {
        const attrName = inside.slice(0, eqIdx).trim();
        const rawExpected = inside.slice(eqIdx + 1).trim();
        const expected = rawExpected.replace(/^["']|["']$/g, '');
        if (node.getAttribute(attrName) !== expected) return false;
      }
    } else {
      if (node.tagName.toLowerCase() !== part.toLowerCase()) return false;
    }
  }

  return true;
}

function splitChildCombinator(selector) {
  const segments = [];
  let current = '';
  let bracket = 0;
  let paren = 0;
  let quote = null;
  for (let i = 0; i < selector.length; i++) {
    const char = selector[i];
    if (quote) {
      current += char;
      if (char === quote && selector[i - 1] !== '\\') quote = null;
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
    } else if (char === '>' && bracket === 0 && paren === 0) {
      segments.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  segments.push(current);
  const trimmed = segments.map(s => s.trim());
  if (trimmed.some(s => s.length === 0)) {
    throw new Error(`unsupported selector syntax: ${selector}`);
  }
  return trimmed;
}

export function querySelectorAllNodes(root, selector) {
  if (!selector || typeof selector !== 'string') return [];
  const commaSeparated = selector.split(',').map(s => s.trim()).filter(Boolean);
  if (commaSeparated.length > 1) {
    const seen = new Set();
    const all = [];
    for (const singleSel of commaSeparated) {
      const sub = querySelectorAllNodes(root, singleSel);
      for (const node of sub) {
        if (!seen.has(node)) {
          seen.add(node);
          all.push(node);
        }
      }
    }
    return all;
  }

  const segments = splitChildCombinator(selector.trim());
  if (segments.length === 0) return [];

  let currentCandidates = [root];
  for (let s = 0; s < segments.length; s++) {
    const parts = segments[s].split(/\s+/).filter(Boolean);
    for (let p = 0; p < parts.length; p++) {
      const part = parts[p];
      const directChildren = s > 0 && p === 0;
      const nextCandidates = [];
      for (const parent of currentCandidates) {
        if (directChildren) {
          for (const child of parent.children || []) {
            if (matchesSingleSelector(child, part)) nextCandidates.push(child);
          }
        } else {
          const walk = (node) => {
            if (node.nodeType === 1) {
              if (matchesSingleSelector(node, part)) nextCandidates.push(node);
              for (const child of node.children || []) walk(child);
            }
          };
          for (const child of parent.children || []) walk(child);
        }
      }
      currentCandidates = nextCandidates;
    }
  }
  return currentCandidates;
}

export function parseHtmlToElements(html) {
  const container = new MockElement('FRAGMENT');
  if (!html || typeof html !== 'string') return container;

  const tagRegex = /<(\/)?([a-zA-Z0-9_\-]+)([^>]*)>|([^<]+)/g;
  let match;
  const stack = [container];

  while ((match = tagRegex.exec(html)) !== null) {
    const isClosing = match[1] === '/';
    const tagName = match[2];
    const rawAttrs = match[3];
    const text = match[4];

    if (text) {
      const trimmed = text.trim();
      if (trimmed) {
        stack[stack.length - 1].appendChild(new MockTextNode(text));
      }
      continue;
    }

    if (isClosing) {
      if (stack.length > 1) {
        stack.pop();
      }
      continue;
    }

    const elem = new MockElement(tagName);
    if (rawAttrs) {
      const attrRegex = /([a-zA-Z0-9_:.\-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let attrMatch;
      while ((attrMatch = attrRegex.exec(rawAttrs)) !== null) {
        const attrName = attrMatch[1];
        const attrValue = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? '';
        elem.setAttribute(attrName, attrValue);
      }
    }

    stack[stack.length - 1].appendChild(elem);

    const isSelfClosing = rawAttrs && rawAttrs.endsWith('/') || ['INPUT', 'IMG', 'BR', 'HR', 'SOURCE', 'META', 'LINK'].includes(tagName.toUpperCase());
    if (!isSelfClosing) {
      stack.push(elem);
    }
  }

  return container;
}

const selectCollections = new WeakMap();

// array backed live collection standing in for HTMLCollection:
// length and indexes are computed on read, so a held reference sees later mutations
function liveList(compute) {
  const target = [];
  const isIndex = prop => typeof prop === 'string' && /^\d+$/.test(prop);
  const item = index => compute()[Math.trunc(Number(index)) >>> 0] ?? null;
  return new Proxy(target, {
    get(t, prop, receiver) {
      if (prop === 'length') return compute().length;
      if (prop === 'item') return item;
      if (prop === Symbol.iterator) return () => compute()[Symbol.iterator]();
      if (isIndex(prop)) return compute()[Number(prop)];
      return Reflect.get(t, prop, receiver);
    },
    has(t, prop) {
      if (prop === 'length') return true;
      if (isIndex(prop)) return Number(prop) < compute().length;
      return Reflect.has(t, prop);
    },
    ownKeys() {
      const keys = compute().map((_, i) => String(i));
      keys.push('length');
      return keys;
    },
    getOwnPropertyDescriptor(t, prop) {
      if (prop === 'length') {
        return { value: compute().length, writable: true, enumerable: false, configurable: false };
      }
      if (isIndex(prop)) {
        const list = compute();
        const n = Number(prop);
        return n < list.length
          ? { value: list[n], writable: false, enumerable: true, configurable: true }
          : undefined;
      }
      return Reflect.getOwnPropertyDescriptor(t, prop);
    }
  });
}

function toWebIdlLong(val) {
  const num = Number(val);
  if (Number.isNaN(num)) return 0;
  return Math.trunc(num) | 0;
}

function toWebIdlUnsignedLongString(val) {
  const num = Number(val);
  if (Number.isNaN(num) || num <= 0) return '0';
  return String(Math.trunc(num) >>> 0);
}

function collectOptions(root, out = []) {
  for (const child of root.childNodes || []) {
    if (child.nodeType === 3) continue;
    if (child.tagName === 'OPTION') out.push(child);
    collectOptions(child, out);
  }
  return out;
}

function ancestorSelect(node) {
  let curr = node ? node.parentNode : null;
  while (curr) {
    if (curr.tagName === 'SELECT') return curr;
    curr = curr.parentNode;
  }
  return null;
}

function optionValueOf(option) {
  const attr = typeof option.getAttribute === 'function' ? option.getAttribute('value') : null;
  if (attr !== null) return attr;
  return (option.textContent || '').replace(/\s+/g, ' ').trim();
}

function runSelectednessAlgorithm(select) {
  if (!select || select.multiple) return;
  const options = collectOptions(select);
  if (options.some(option => option._selected)) return;
  if (displaySizeOf(select) !== 1) return;
  const first = options.find(option => isOptionEnabled(option));
  if (first) first._selected = true;
}

function displaySizeOf(select) {
  return select.size >= 2 ? select.size : 1;
}

function isOptionEnabled(option) {
  if (option.disabled) return false;
  let curr = option.parentNode;
  while (curr && curr.tagName !== 'SELECT') {
    if (curr.tagName === 'OPTGROUP' && curr.disabled) return false;
    curr = curr.parentNode;
  }
  return true;
}

function enforceSingleSelection(select) {
  if (!select || select.multiple) return;
  const options = collectOptions(select);
  let winner = null;
  for (const option of options) {
    if (option._selected) winner = option;
  }
  if (!winner) return;
  for (const option of options) {
    if (option !== winner) option._selected = false;
  }
}

function enforceSelectOnInsert(child) {
  const select = ancestorSelect(child);
  if (!select) return;
  const inserted = child.tagName === 'OPTION' ? [child] : collectOptions(child);
  if (inserted.length === 0) return;
  enforceSingleSelection(select);
  runSelectednessAlgorithm(select);
}

export class MockElement {
  static ELEMENT_NODE = 1;
  static TEXT_NODE = 3;
  static DOCUMENT_FRAGMENT_NODE = 11;

  constructor(tagName = 'DIV') {
    this.tagName = (this.constructor.tag || tagName).toUpperCase();
    this.nodeType = this.tagName === 'FRAGMENT' ? 11 : 1;
    this.classList = new MockClassList();
    this.style = new MockStyle();
    this.dataset = {};
    this.childNodes = [];
    this.children = [];
    this.parentNode = null;
    this._attrs = new Map();
    this._listeners = new Map();
    this._value = '';
    this._checked = false;
    this._disabled = false;
    this._selected = false;
    this._selectedDirty = false;
    this._textContent = '';
    this._innerHTML = '';
    this._formInternals = null;
    this.offsetWidth = 100;
    this.offsetHeight = 40;
    this.offsetLeft = 0;
    this.offsetTop = 0;
    this._templateContent = this.tagName === 'TEMPLATE' ? new MockElement('FRAGMENT') : null;
  }

  get content() {
    if (this.tagName === 'TEMPLATE') return this._templateContent;
    if (this.tagName === 'META') return this.getAttribute('content') || '';
    return null;
  }

  set content(val) {
    if (this.tagName === 'META') {
      this.setAttribute('content', String(val ?? ''));
    } else {
      this._templateContent = val;
    }
  }

  get isConnected() {
    if (this._isConnected !== undefined) return this._isConnected;
    let curr = this;
    while (curr) {
      if (curr === globalThis.document?.body || curr === globalThis.document?.documentElement || curr === globalThis.document) return true;
      curr = curr.parentNode;
    }
    return false;
  }

  set isConnected(val) {
    this._isConnected = Boolean(val);
  }

  get className() {
    return this.classList.value;
  }

  set className(val) {
    this.classList._classes.clear();
    const str = String(val ?? '');
    this._attrs.set('class', str);
    str.split(/\s+/).filter(Boolean).forEach(c => this.classList.add(c));
  }

  get id() {
    return this._attrs.get('id') || '';
  }

  set id(val) {
    if (val) this._attrs.set('id', String(val));
    else this._attrs.delete('id');
  }

  get name() {
    return this._attrs.get('name') || '';
  }

  set name(val) {
    if (val) this._attrs.set('name', String(val));
    else this._attrs.delete('name');
  }

  get type() {
    return this._attrs.get('type') || 'text';
  }

  set type(val) {
    this._attrs.set('type', String(val));
  }

  get src() {
    return this._attrs.get('src') || '';
  }

  set src(val) {
    if (val === undefined || val === null) {
      this._attrs.delete('src');
      return;
    }
    this._attrs.set('src', String(val));
  }

  get value() {
    if (this.tagName === 'SELECT') {
      const selected = collectOptions(this).find(option => option.selected);
      return selected ? optionValueOf(selected) : '';
    }
    if (this.tagName === 'OPTION') return optionValueOf(this);
    return this._value;
  }

  set value(val) {
    if (this.tagName === 'OPTION') {
      this.setAttribute('value', String(val));
      return;
    }
    if (this.tagName === 'SELECT') {
      const str = String(val);
      let matched = false;
      for (const option of collectOptions(this)) {
        const isMatch = !matched && optionValueOf(option) === str;
        option._selected = isMatch;
        if (isMatch) {
          matched = true;
          option._selectedDirty = true;
        }
      }
      return;
    }
    this._value = String(val ?? '');
  }

  get checked() {
    return this._checked;
  }

  set checked(val) {
    this._checked = Boolean(val);
  }

  get disabled() {
    return this._disabled;
  }

  set disabled(val) {
    const flag = Boolean(val);
    this._disabled = flag;
    if (flag) this.setAttribute('disabled', '');
    else this.removeAttribute('disabled');
  }

  get selected() {
    return this._selected;
  }

  set selected(val) {
    const flag = Boolean(val);
    this._selectedDirty = true;
    this._selected = flag;
    if (this.tagName !== 'OPTION') return;
    const select = ancestorSelect(this);
    if (!select) return;
    if (flag) {
      enforceSingleSelection(select);
      return;
    }
    runSelectednessAlgorithm(select);
  }

  _syncSelectedFromAttribute(present) {
    const select = ancestorSelect(this);
    if (this._selectedDirty) {
      if (select) runSelectednessAlgorithm(select);
      return;
    }
    this._selected = present;
    if (!select) return;
    if (present) enforceSingleSelection(select);
    runSelectednessAlgorithm(select);
  }

  get defaultSelected() {
    return this.hasAttribute('selected');
  }

  set defaultSelected(val) {
    if (val) this.setAttribute('selected', '');
    else this.removeAttribute('selected');
  }

  get multiple() {
    return this.hasAttribute('multiple');
  }

  set multiple(val) {
    if (val) this.setAttribute('multiple', '');
    else this.removeAttribute('multiple');
  }

  get selectedIndex() {
    if (this.tagName !== 'SELECT') return -1;
    return collectOptions(this).findIndex(option => option.selected);
  }

  set selectedIndex(idx) {
    if (this.tagName !== 'SELECT') return;
    const options = collectOptions(this);
    const n = toWebIdlLong(idx);
    if (n >= 0 && n < options.length) {
      options.forEach((option, i) => { option._selected = i === n; });
      options[n]._selectedDirty = true;
      return;
    }
    for (const option of options) option._selected = false;
  }

  get options() {
    let cached = selectCollections.get(this);
    if (!cached) {
      cached = {};
      selectCollections.set(this, cached);
    }
    if (!cached.options) cached.options = liveList(() => collectOptions(this));
    return cached.options;
  }

  get selectedOptions() {
    let cached = selectCollections.get(this);
    if (!cached) {
      cached = {};
      selectCollections.set(this, cached);
    }
    if (!cached.selectedOptions) cached.selectedOptions = liveList(() => collectOptions(this).filter(option => option.selected));
    return cached.selectedOptions;
  }

  get size() {
    const raw = this.getAttribute('size');
    if (raw === null) return 0;
    const digits = raw.replace(/^[ \t\n\f\r]+/, '').replace(/^\+/, '').match(/^\d+/);
    if (!digits) return 0;
    return parseInt(digits[0], 10) >>> 0;
  }

  set size(val) {
    this.setAttribute('size', toWebIdlUnsignedLongString(val));
  }

  get textContent() {
    if (this.childNodes.length === 0) return this._textContent;
    return this.childNodes.map(c => c.textContent || '').join('');
  }

  set textContent(val) {
    this._textContent = String(val ?? '');
    this.childNodes = [];
    this.children = [];
    if (this._textContent) {
      this.appendChild(new MockTextNode(this._textContent));
    }
  }

  get innerText() {
    return this.textContent;
  }

  set innerText(val) {
    this.textContent = val;
  }

  get innerHTML() {
    return this._innerHTML || this._textContent;
  }

  set innerHTML(val) {
    this._innerHTML = String(val ?? '');
    this.childNodes = [];
    this.children = [];
    const parsed = parseHtmlToElements(this._innerHTML);
    const parsedChildren = [...parsed.childNodes];
    for (const child of parsedChildren) {
      this.appendChild(child);
    }
    if (this.tagName === 'TEMPLATE' && this.content) {
      this.content.childNodes = [];
      this.content.children = [];
      for (const child of parsedChildren) {
        this.content.appendChild(child.cloneNode ? child.cloneNode(true) : child);
      }
    }
  }

  hasAttribute(name) {
    return this._attrs.has(name.toLowerCase());
  }

  getAttribute(name) {
    return this._attrs.get(name.toLowerCase()) ?? null;
  }

  getAttributeNames() {
    return Array.from(this._attrs.keys());
  }

  setAttribute(name, val) {
    const key = name.toLowerCase();
    const strVal = String(val);
    const oldVal = this._attrs.get(key) ?? null;
    const isNoOp = oldVal === strVal;
    this._attrs.set(key, strVal);
    if (key === 'class') {
      this.classList._classes.clear();
      strVal.split(/\s+/).filter(Boolean).forEach(c => this.classList.add(c));
    }
    if (key === 'style') {
      strVal.split(';').forEach(rule => {
        const [k, v] = rule.split(':').map(s => s?.trim());
        if (k && v) this.style.setProperty(k, v);
      });
    }
    if (key.startsWith('data-')) {
      const prop = key.slice(5).replace(/-([a-z])/g, (_, l) => l.toUpperCase());
      this.dataset[prop] = strVal;
    }
    if (key === 'disabled') {
      this._disabled = true;
      if ((this.tagName === 'OPTION' || this.tagName === 'OPTGROUP') && oldVal === null) {
        const select = ancestorSelect(this);
        if (select) runSelectednessAlgorithm(select);
      }
    }
    if (key === 'size' && this.tagName === 'SELECT' && !isNoOp) runSelectednessAlgorithm(this);
    if (key === 'selected' && this.tagName === 'OPTION' && oldVal === null) this._syncSelectedFromAttribute(true);
  }

  removeAttribute(name) {
    const key = name.toLowerCase();
    const hadAttribute = this._attrs.has(key);
    const wasMultiple = key === 'multiple' && this.tagName === 'SELECT' && hadAttribute;
    this._attrs.delete(key);
    if (key === 'class') {
      this.classList._classes.clear();
    }
    if (key.startsWith('data-')) {
      const prop = key.slice(5).replace(/-([a-z])/g, (_, l) => l.toUpperCase());
      delete this.dataset[prop];
    }
    if (key === 'disabled') {
      this._disabled = false;
      if (hadAttribute && (this.tagName === 'OPTION' || this.tagName === 'OPTGROUP')) {
        const select = ancestorSelect(this);
        if (select) runSelectednessAlgorithm(select);
      }
    }
    if (key === 'size' && this.tagName === 'SELECT' && hadAttribute) runSelectednessAlgorithm(this);
    if (key === 'selected' && this.tagName === 'OPTION' && hadAttribute) this._syncSelectedFromAttribute(false);
    if (wasMultiple) {
      let kept = false;
      for (const option of collectOptions(this)) {
        if (!option._selected) continue;
        if (kept) option._selected = false;
        else kept = true;
      }
      runSelectednessAlgorithm(this);
    }
  }

  addEventListener(type, listener) {
    if (!this._listeners.has(type)) {
      this._listeners.set(type, []);
    }
    this._listeners.get(type).push(listener);
  }

  removeEventListener(type, listener) {
    const list = this._listeners.get(type);
    if (list) {
      const idx = list.indexOf(listener);
      if (idx !== -1) list.splice(idx, 1);
    }
  }

  dispatchEvent(event) {
    if (!event.target) event.target = this;
    event.currentTarget = this;

    const list = this._listeners.get(event.type) || [];
    for (const listener of [...list]) {
      if (event._immediatePropagationStopped) break;
      if (typeof listener === 'function') {
        listener.call(this, event);
      } else if (listener && typeof listener.handleEvent === 'function') {
        listener.handleEvent(event);
      }
    }

    if (event.bubbles && !event.cancelBubble && this.parentNode) {
      this.parentNode.dispatchEvent(event);
    } else if (event.bubbles && !event.cancelBubble && globalThis.document && (this === globalThis.document.documentElement || this === globalThis.document.body)) {
      globalThis.document.dispatchEvent(event);
    }

    return !event.defaultPrevented;
  }

  appendChild(child) {
    if (!child) return child;
    if (child.tagName === 'FRAGMENT' || child.nodeType === 11) {
      const nodes = [...child.childNodes];
      child.childNodes = [];
      child.children = [];
      for (const n of nodes) {
        this.appendChild(n);
      }
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    if (child.nodeType === 1) {
      this.children.push(child);
    }
    enforceSelectOnInsert(child);
    return child;
  }

  insertBefore(newChild, refChild) {
    if (!newChild) return newChild;
    if (!refChild) return this.appendChild(newChild);
    if (newChild.parentNode) newChild.parentNode.removeChild(newChild);
    newChild.parentNode = this;
    const cIdx = this.childNodes.indexOf(refChild);
    if (cIdx !== -1) this.childNodes.splice(cIdx, 0, newChild);
    else this.childNodes.push(newChild);
    if (newChild.nodeType === 1) {
      let refElement = refChild;
      if (refElement && refElement.nodeType !== 1 && cIdx !== -1) {
        for (let i = cIdx + 1; i < this.childNodes.length; i++) {
          if (this.childNodes[i].nodeType === 1) {
            refElement = this.childNodes[i];
            break;
          }
        }
      }
      const eIdx = refElement && refElement.nodeType === 1 ? this.children.indexOf(refElement) : -1;
      if (eIdx !== -1) this.children.splice(eIdx, 0, newChild);
      else this.children.push(newChild);
    }
    enforceSelectOnInsert(newChild);
    return newChild;
  }

  get nextSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx === -1 || idx === this.parentNode.childNodes.length - 1) return null;
    return this.parentNode.childNodes[idx + 1];
  }

  insertAdjacentElement(position, element) {
    if (!element) return null;
    const pos = String(position).toLowerCase();
    if (pos === 'beforebegin') {
      if (this.parentNode) return this.parentNode.insertBefore(element, this);
    } else if (pos === 'afterbegin') {
      return this.insertBefore(element, this.firstChild);
    } else if (pos === 'beforeend') {
      return this.appendChild(element);
    } else if (pos === 'afterend') {
      if (this.parentNode) return this.parentNode.insertBefore(element, this.nextSibling);
    }
    return null;
  }

  get firstChild() {
    return this.childNodes[0] || null;
  }

  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] || null;
  }

  append(...children) {
    for (const child of children) {
      if (child) this.appendChild(child);
    }
  }

  prepend(...children) {
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i];
      if (child) {
        if (this.firstChild) this.insertBefore(child, this.firstChild);
        else this.appendChild(child);
      }
    }
  }

  removeChild(child) {
    const select = ancestorSelect(child);
    const hadOptions = child.tagName !== 'SELECT' && (child.tagName === 'OPTION' || collectOptions(child).length > 0);
    const childIdx = this.childNodes.indexOf(child);
    if (childIdx !== -1) this.childNodes.splice(childIdx, 1);
    const elemIdx = this.children.indexOf(child);
    if (elemIdx !== -1) this.children.splice(elemIdx, 1);
    child.parentNode = null;
    if (select && hadOptions) runSelectednessAlgorithm(select);
    return child;
  }

  replaceChildren(...nodes) {
    for (const old of this.childNodes) old.parentNode = null;
    this.childNodes = [];
    this.children = [];
    for (const node of nodes) {
      if (node) this.appendChild(node);
    }
  }

  remove() {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  cloneNode(deep = true) {
    const clone = new MockElement(this.tagName);
    this._attrs.forEach((v, k) => clone.setAttribute(k, v));
    this.classList._classes.forEach(c => clone.classList.add(c));
    for (const [k, v] of this.style._props) {
      clone.style.setProperty(k, v);
    }
    for (const prop of Object.keys(this.style)) {
      if (prop !== '_props') clone.style[prop] = this.style[prop];
    }
    clone._textContent = this._textContent;
    clone._innerHTML = this._innerHTML;
    clone._value = this._value;
    clone.checked = this._checked;
    clone.disabled = this._disabled;
    clone._selected = this._selected;
    clone._selectedDirty = this._selectedDirty;
    if (deep) {
      for (const child of this.childNodes) {
        const childClone = child.cloneNode(true);
        childClone.parentNode = clone;
        clone.childNodes.push(childClone);
        if (childClone.nodeType === 1) clone.children.push(childClone);
      }
    }
    return clone;
  }

  closest(selector) {
    let current = this;
    while (current) {
      if (matchesSingleSelector(current, selector)) return current;
      current = current.parentNode;
    }
    return null;
  }

  matches(selector) {
    return matchesSingleSelector(this, selector);
  }

  contains(target) {
    let current = target;
    while (current) {
      if (current === this) return true;
      current = current.parentNode;
    }
    return false;
  }

  querySelector(selector) {
    const results = this.querySelectorAll(selector);
    return results[0] || null;
  }

  querySelectorAll(selector) {
    return querySelectorAllNodes(this, selector);
  }

  attachInternals() {
    if (!this._formInternals) {
      this._formInternals = {
        setFormValue: (val) => {
          this._formValue = val;
        },
        form: null
      };
    }
    return this._formInternals;
  }

  getContext(type) {
    const gradient = {
      addColorStop: () => {}
    };
    return {
      clearRect: () => {},
      beginPath: () => {},
      arc: () => {},
      stroke: () => {},
      fill: () => {},
      fillRect: () => {},
      drawImage: () => {},
      createLinearGradient: () => gradient,
      createRadialGradient: () => gradient,
      getImageData: () => ({ data: new Uint8ClampedArray(4) }),
      putImageData: () => {}
    };
  }

  setPointerCapture() {}
  releasePointerCapture() {}

  click() {
    this.dispatchEvent(new MockCustomEvent('click', { bubbles: true }));
  }

  focus() {
    const doc = globalThis.document;
    if (doc) doc.activeElement = this;
    this.dispatchEvent(new MockCustomEvent('focus'));
  }

  blur() {
    const doc = globalThis.document;
    if (doc && doc.activeElement === this) doc.activeElement = doc.body || null;
    this.dispatchEvent(new MockCustomEvent('blur'));
  }

  scrollIntoView() {}

  getBoundingClientRect() {
    return { top: 0, left: 0, bottom: 100, right: 100, width: 100, height: 100 };
  }
}

export class MockCustomEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
    this.detail = init.detail ?? null;
    this.defaultPrevented = false;
    this.cancelBubble = false;
    this._immediatePropagationStopped = false;
    this.target = null;
    this.currentTarget = null;
  }

  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }

  stopPropagation() {
    this.cancelBubble = true;
  }

  stopImmediatePropagation() {
    this._immediatePropagationStopped = true;
    this.cancelBubble = true;
  }
}

export class MockCustomElementRegistry {
  constructor() {
    this._registry = new Map();
  }

  define(name, constructor) {
    const upper = name.toUpperCase();
    this._registry.set(name.toLowerCase(), constructor);
    try {
      constructor.prototype.tagName = upper;
    } catch {}
  }

  get(name) {
    return this._registry.get(name.toLowerCase());
  }

  whenDefined(name) {
    return Promise.resolve(this.get(name));
  }
}

class MockAudio {
  constructor(src) {
    this.src = src;
    this.volume = 1;
  }

  play() {
    return Promise.resolve();
  }

  pause() {}
}

globalThis.Node = MockElement;
globalThis.CustomEvent = MockCustomEvent;
globalThis.Event = MockCustomEvent;
globalThis.Audio = MockAudio;

const DOM_ENV_GLOBAL_KEYS = [
  'window', 'document', 'customElements', 'HTMLElement', 'Element', 'Node',
  'CustomEvent', 'Event', 'Audio', 'btoa', 'atob', 'requestAnimationFrame',
  'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback',
  'uniqueId', 'nextFrame', 'getComputedStyle', 'ResizeObserver', 'IntersectionObserver'
];

export function setupDomEnvironment() {
  const savedGlobals = new Map(DOM_ENV_GLOBAL_KEYS.map((key) => [
    key,
    { exists: key in globalThis, value: globalThis[key] }
  ]));
  const customElements = new MockCustomElementRegistry();
  const documentElement = new MockElement('HTML');
  const body = new MockElement('BODY');
  const head = new MockElement('HEAD');
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const documentListeners = new Map();
  const document = {
    documentElement,
    body,
    head,
    activeElement: body,
    createElement: (tag) => {
      const Ctor = customElements.get(tag);
      if (Ctor) {
        const el = new Ctor();
        el.tagName = tag.toUpperCase();
        return el;
      }
      return new MockElement(tag);
    },
    createDocumentFragment: () => new MockElement('FRAGMENT'),
    createTextNode: (text) => new MockTextNode(text),
    querySelector: (sel) => querySelectorAllNodes(documentElement, sel)[0] || null,
    querySelectorAll: (sel) => querySelectorAllNodes(documentElement, sel),
    addEventListener: (type, cb) => {
      if (!documentListeners.has(type)) documentListeners.set(type, []);
      documentListeners.get(type).push(cb);
    },
    removeEventListener: (type, cb) => {
      const list = documentListeners.get(type);
      if (list) {
        const idx = list.indexOf(cb);
        if (idx !== -1) list.splice(idx, 1);
      }
    },
    dispatchEvent: (ev) => {
      const list = documentListeners.get(ev.type) || [];
      list.forEach(cb => cb(ev));
      return true;
    }
  };

  const windowListeners = new Map();
  const window = {
    document,
    customElements,
    HTMLElement: MockElement,
    CustomEvent: MockCustomEvent,
    Event: MockCustomEvent,
    Audio: MockAudio,
    Node: MockElement,
    addEventListener: (type, cb) => {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(cb);
    },
    removeEventListener: (type, cb) => {
      const list = windowListeners.get(type);
      if (list) {
        const idx = list.indexOf(cb);
        if (idx !== -1) list.splice(idx, 1);
      }
    },
    dispatchEvent: (ev) => {
      const list = windowListeners.get(ev.type) || [];
      list.forEach(cb => cb(ev));
      return true;
    },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    matchMedia: (query) => ({
      matches: !String(query).includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {}
    })
  };

  globalThis.window = window;
  globalThis.document = document;
  globalThis.customElements = customElements;
  globalThis.HTMLElement = MockElement;
  globalThis.Element = MockElement;
  globalThis.Node = MockElement;
  globalThis.CustomEvent = MockCustomEvent;
  globalThis.Event = MockCustomEvent;
  globalThis.Audio = MockAudio;
  globalThis.btoa = globalThis.btoa || ((str) => Buffer.from(str, 'binary').toString('base64'));
  globalThis.atob = globalThis.atob || ((str) => Buffer.from(str, 'base64').toString('binary'));
  globalThis.requestAnimationFrame = window.requestAnimationFrame;
  globalThis.cancelAnimationFrame = window.cancelAnimationFrame;
  globalThis.requestIdleCallback = globalThis.requestIdleCallback || ((cb, options) => {
    if (options !== undefined && (typeof options !== 'object' || options === null)) {
      throw new TypeError("Failed to execute 'requestIdleCallback' on 'Window': The provided value is not of type 'IdleRequestOptions'.");
    }
    return setTimeout(cb, 0);
  });
  globalThis.cancelIdleCallback = globalThis.cancelIdleCallback || ((id) => clearTimeout(id));
  globalThis.uniqueId = () => 'uid_' + Math.random().toString(36).slice(2, 9);
  globalThis.nextFrame = () => new Promise(r => setTimeout(r, 0));
  globalThis.getComputedStyle = (el) => el?.style || {};
  globalThis.ResizeObserver = class {
    observe(target) {
      if (!target || !(target instanceof MockElement || target.nodeType === 1)) {
        throw new TypeError("Failed to execute 'observe' on 'ResizeObserver': parameter 1 is not of type 'Element'.");
      }
    }
    disconnect() {}
    unobserve() {}
  };
  globalThis.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };

  return function teardownDomEnvironment() {
    body.childNodes = [];
    body.children = [];
    documentElement.childNodes = [];
    documentElement.children = [];
    for (const [key, saved] of savedGlobals) {
      if (saved.exists) globalThis[key] = saved.value;
      else delete globalThis[key];
    }
  };
}

function snapshotDom(node) {
  if (!node) return '';
  if (node.nodeType === 3) return `#text:${node.textContent}`;
  const attrs = typeof node.getAttributeNames === 'function'
    ? node.getAttributeNames().map(name => `${name}=${node.getAttribute(name)}`).join(' ')
    : '';
  const styleProps = node.style && node.style._props
    ? Array.from(node.style._props.entries()).map(([k, v]) => `${k}:${v}`).join(' ')
    : '';
  const directStyle = node.style
    ? Object.keys(node.style).filter(key => key !== '_props').sort().map(key => `${key}=${node.style[key]}`).join(' ')
    : '';
  const classes = node.classList && node.classList._classes
    ? Array.from(node.classList._classes).sort().join(' ')
    : '';
  const dataset = node.dataset
    ? Object.keys(node.dataset).sort().map(key => `${key}=${node.dataset[key]}`).join(' ')
    : '';
  const stateParts = [node.value, node.checked, node.disabled];
  if (node.tagName === 'OPTION') stateParts.push(node.selected);
  if (node.tagName === 'SELECT') stateParts.push(node.selectedIndex);
  const state = stateParts.join(':');
  const children = (node.childNodes || []).map(snapshotDom).join('|');
  const contentChildren = node.tagName === 'TEMPLATE' && node.content && node.content.childNodes
    ? node.content.childNodes.map(snapshotDom).join('|')
    : '';
  return `${node.tagName}[${attrs}](${classes}){${styleProps}|${directStyle}}<${state}|${dataset}>(${children})[${contentChildren}]`;
}

export async function mountComponent(el, condition = null) {
  document.body.appendChild(el);
  el.connectedCallback();
  await new Promise(resolve => setTimeout(resolve, 0));
  if (typeof condition === 'function') {
    const met = await waitFor(condition, 1000, 5);
    if (!met) throw new Error('mountComponent condition was not met within 1000ms');
    return el;
  }
  let lastSnapshot = null;
  let stablePolls = 0;
  const stable = await waitFor(() => {
    const snapshot = snapshotDom(el);
    if (snapshot === lastSnapshot) {
      stablePolls += 1;
    } else {
      lastSnapshot = snapshot;
      stablePolls = 0;
    }
    return stablePolls >= 2;
  }, 100, 5);
  if (!stable) {
    throw new Error(`mountComponent did not reach a stable snapshot within 100ms: ${lastSnapshot}`);
  }
  return el;
}
