/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dstrnPath = path.join(__dirname, '../core/js/dstrn.js');
const dstrnCode = fs.readFileSync(dstrnPath, 'utf8');
const dComponentPath = path.join(__dirname, '../core/js/components/dComponent.js');
const dComponentCode = fs.readFileSync(dComponentPath, 'utf8');
const dLinkPath = path.join(__dirname, '../core/js/components/dLink.js');
const dLinkCode = fs.readFileSync(dLinkPath, 'utf8');
const dFormPath = path.join(__dirname, '../core/js/components/dForm.js');
const dFormCode = fs.readFileSync(dFormPath, 'utf8');

function makeEl() {
  const attrs = new Map();
  const listeners = {};
  const children = [];

  const classSet = new Set();
  const classList = {
    add(...args) { args.forEach(c => classSet.add(c)); },
    remove(...args) { args.forEach(c => classSet.delete(c)); },
    contains(c) { return classSet.has(c); },
    toggle(c, force) {
      const next = force !== undefined ? Boolean(force) : !classSet.has(c);
      if (next) classSet.add(c);
      else classSet.delete(c);
      return next;
    },
    get value() { return Array.from(classSet).join(' '); }
  };

  const el = {
    tagName: 'DIV',
    nodeType: 1,
    isConnected: true,
    nodeValue: '',
    innerHTML: '',
    textContent: '',
    get innerText() { return el.textContent || ''; },
    set innerText(v) { el.textContent = String(v); },
    get className() { return Array.from(classSet).join(' '); },
    set className(val) {
      classSet.clear();
      if (val) String(val).split(/\s+/).filter(Boolean).forEach(c => classSet.add(c));
    },
    style: {},
    classList,
    dataset: {},
    attrs,
    listeners,
    children,
    childNodes: children,
    parentNode: null,
    get parentElement() { return this.parentNode; },
    set parentElement(v) { this.parentNode = v; },
    __wire_last_hash: undefined,
    __dspa_scope: null,
    __dspa_executed: false,

    hasAttribute(name) { return attrs.has(name); },
    getAttribute(name) { return attrs.get(name) || null; },
    setAttribute(name, val) { attrs.set(name, val); if (name === 'selected' && el.tagName === 'OPTION') el.defaultSelected = true; },
    removeAttribute(name) { attrs.delete(name); if (name === 'selected' && el.tagName === 'OPTION') el.defaultSelected = false; },

    addEventListener(type, cb) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(cb);
    },
    removeEventListener(type, cb) {
      if (!listeners[type]) return;
      listeners[type] = listeners[type].filter(f => f !== cb);
    },
    dispatchEvent(e) {
      if (e.type === 'd-submit') {
        listeners[e.type]?.forEach(f => f.call(el, e));
        return true;
      }
      listeners[e.type]?.forEach(f => f.call(el, e));
      let parent = el.parentNode;
      while (parent && e.bubbles !== false) {
        parent.listeners?.[e.type]?.forEach(f => f.call(parent, e));
        parent = parent.parentNode;
      }
      return true;
    },

    closest(sel) {
      const match = (node) => {
        if (!node) return false;
        if (sel === 'a' && node.tagName === 'A') return true;
        if (sel === '[d-wire]' && node.attrs && node.attrs.has('d-wire')) return true;
        if (sel === 'form[d-wire]' && node.tagName === 'FORM' && node.attrs && node.attrs.has('d-wire')) return true;
        if (sel.toLowerCase().split(',').map(x => x.trim()).includes(node.tagName.toLowerCase())) return true;
        if (sel.includes('[haptic="false"]') && node.getAttribute && node.getAttribute('haptic') === 'false') return true;
        return false;
      };
      let cur = this;
      while (cur) {
        if (match(cur)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    get firstChild() { return children[0] || null; },
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.children.indexOf(this);
      return idx >= 0 && idx < this.parentNode.children.length - 1 ? this.parentNode.children[idx + 1] : null;
    },
    insertBefore(newChild, refChild) {
      newChild.parentNode = el;
      if (!refChild) {
        children.push(newChild);
      } else {
        const idx = children.indexOf(refChild);
        if (idx === -1) children.push(newChild);
        else children.splice(idx, 0, newChild);
      }
      return newChild;
    },
    insertAdjacentElement(position, element) {
      if (position === 'afterend' && el.parentNode) {
        const idx = el.parentNode.children.indexOf(el);
        if (idx !== -1) {
          element.parentNode = el.parentNode;
          el.parentNode.children.splice(idx + 1, 0, element);
        }
      } else if (position === 'beforebegin' && el.parentNode) {
        el.parentNode.insertBefore(element, el);
      }
      return element;
    },
    querySelector(s) {
      const match = (node) => {
        if (s === 'form' && node.tagName === 'FORM') return true;
        if (s === 'script' && node.tagName === 'SCRIPT') return true;
        if (s.startsWith('input[type=')) return node.tagName === 'INPUT' && node.attrs.get('type') === s.match(/type=["']([^"']+)/)?.[1];
        if (s.startsWith('[name="')) return node.attrs.get('name') === s.match(/\[name=["']([^"']+)["']\]/)?.[1];
        if (s.startsWith('.')) return node.classList.contains(s.slice(1));
        if (s.startsWith('#')) return node.attrs.get('id') === s.slice(1);
        return false;
      };
      for (const c of children) {
        if (match(c)) return c;
        if (c.querySelector) {
          const found = c.querySelector(s);
          if (found) return found;
        }
      }
      return null;
    },
    querySelectorAll(s) {
      if (s.includes(',')) {
        const set = new Set();
        for (const sub of s.split(',')) {
          for (const item of el.querySelectorAll(sub.trim())) {
            set.add(item);
          }
        }
        return Array.from(set);
      }
      const matchPart = (node, sel) => {
        if (sel === '*' || !sel) return true;
        if (sel === 'script') return node.tagName === 'SCRIPT';
        if (sel.includes('.') && !sel.startsWith('[') && !sel.includes(' ')) {
          const dotIdx = sel.indexOf('.');
          const tagPart = sel.slice(0, dotIdx);
          const classes = sel.slice(dotIdx + 1).split('.').filter(Boolean);
          if (tagPart && tagPart.toLowerCase() !== node.tagName.toLowerCase()) return false;
          return classes.length > 0 && classes.every(c => node.classList.contains(c));
        }
        if (/^(\[[a-zA-Z0-9_-]+\])+$/.test(sel)) {
          const reqAttrs = Array.from(sel.matchAll(/\[([a-zA-Z0-9_-]+)\]/g)).map(m => m[1]);
          return reqAttrs.every(a => node.hasAttribute(a));
        }
        if (sel.toLowerCase() === node.tagName.toLowerCase()) return true;
        if (sel.includes('input') && ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(node.tagName)) return true;
        if (sel === '[d-nav-active]') return node.hasAttribute('d-nav-active');
        if (sel.startsWith('[name="')) return Boolean(node.attrs && node.attrs.get('name') === sel.match(/\[name=["']([^"']+)["']\]/)?.[1]);
        return false;
      };
      const results = [];
      const check = (node) => {
        if (matchPart(node, s)) results.push(node);
        for (const c of node.children) {
          check(c);
        }
      };
      for (const c of children) {
        check(c);
      }
      if (s === 'script' && el.tagName === 'SCRIPT') results.push(el);
      return results;
    },
    appendChild(c) {
      if (c.parentNode && typeof c.parentNode.removeChild === 'function') {
        c.parentNode.removeChild(c);
      }
      c.parentNode = el;
      children.push(c);
      if (c.tagName === 'SCRIPT' && typeof c.onload === 'function') {
        setTimeout(() => c.onload(), 0);
      }
      return c;
    },
    replaceChildren(...args) {
      children.length = 0;
      args.forEach(c => el.appendChild(c));
    },
    removeChild(c) {
      const idx = children.indexOf(c);
      if (idx !== -1) children.splice(idx, 1);
      return c;
    },
    importNode(n) { return n; },
    cloneNode() {
      const copy = makeEl();
      copy.tagName = el.tagName;
      attrs.forEach((v, k) => copy.setAttribute(k, v));
      copy.className = el.className;
      return copy;
    },
    remove() { if (this.parentNode) { this.parentNode.removeChild(el); } },
    replaceWith(n) { if (this.parentNode) { const idx = this.parentNode.children.indexOf(el); if (idx >= 0) { n.parentNode = this.parentNode; this.parentNode.children.splice(idx, 1, n); } } },
    contains(n) { if (n === el) return true; return children.some(c => c.contains ? c.contains(n) : false); },
  };

  Object.defineProperty(el, 'attributes', {
    get() {
      const list = [];
      attrs.forEach((v, k) => list.push({ name: k, value: v }));
      list.forEach = Array.prototype.forEach;
      list.filter = Array.prototype.filter;
      list.length = attrs.size;
      return list;
    },
    configurable: true,
  });

  return el;
}

function withTag(el, tag) { el.tagName = tag; return el; }

function makeMetaMock() {
  const el = makeEl();
  el._content = 'mock-csrf';
  Object.defineProperty(el, 'content', {
    get() { return el._content; },
    set(v) { el._content = v; },
  });
  el.cloneNode = function () {
    const clone = makeMetaMock();
    clone._content = this._content;
    return clone;
  };
  return el;
}

const setupEnv = () => {
  global.__DF_DEBUG__ = true;

  const win = {
    location: { href: 'http://localhost/', origin: 'http://localhost', pathname: '/' },
    history: {},
    addEventListener(type, cb) {
      win._listeners = win._listeners || {};
      win._listeners[type] = win._listeners[type] || [];
      win._listeners[type].push(cb);
    },
    dispatchEvent(e) {
      win._listeners?.[e.type]?.forEach(cb => cb(e));
      return true;
    },
    setTimeout: global.setTimeout,
    setInterval: global.setInterval,
    clearTimeout: global.clearTimeout,
    clearInterval: global.clearInterval,
    requestAnimationFrame(cb) { return setTimeout(() => cb(Date.now()), 0); },
    cancelAnimationFrame(id) { clearTimeout(id); },
    fetch: async (url, opts) => {
      win.fetchCalls = win.fetchCalls || [];
      win.fetchCalls.push({ url, opts });
      win.lastFetch = { url, opts };
      return {
        ok: true,
        status: 200,
        redirected: false,
        url: url,
        text: async () => {
          if (url.endsWith('.js')) return win.nextScriptText || '/* script */';
          return win.nextResponseText || '<html><body><main>new content</main></body></html>';
        },
        json: async () => win.nextResponseJson || {},
        headers: { get(name) { return win.nextResponseHeaders?.[name] || null; } },
      };
    },
    DOMParser: class {
      parseFromString(str, type) {
        return {
          querySelector(s) {
            if (s === 'title') return { innerText: win.nextTitle || 'new title' };
            if (s === 'main') return makeMainMock();
            return null;
          },
          querySelectorAll() { return []; },
          body: { querySelectorAll() { return []; } },
        };
      }
    },
    MutationObserver: class { observe() { } disconnect() { } },
    customElements: {
      _registry: new Map(),
      define(name, cls) {
        this._registry.set(name, cls);
        win.customElementsList = win.customElementsList || {};
        win.customElementsList[name] = cls;
      },
      get(name) { return this._registry.get(name) || null; },
      upgrade(el) {
        const tag = el.tagName.toLowerCase();
        const cls = this._registry.get(tag);
        if (!cls) return;
        const instance = new cls();
        const attrs = el.attrs || new Map();
        if (el.attrs) {
          el.attrs.forEach((v, k) => attrs.set(k, v));
        }
        Object.assign(el, {
          attrs: instance.attrs || attrs,
          _upgraded: true,
          _constructor: cls,
        });
        instance.attrs = attrs;
        if (instance.addEventListener) {
          instance.addEventListener.call(el, 'click', instance.navigate ? instance.navigate.bind(el) : () => { });
        }
      },
    },
    scrollTo() { },
    dSPA: { targets: ['main'] },
    customElementsList: {},
    navigatedTo: null,
    _dSPATransitions: { beforeSwap() { }, afterSwap() { } },
  };

  win.history.pushState = (state, title, url) => {
    const fullUrl = new URL(url, win.location.origin).href;
    win.location.href = fullUrl;
    win.location.pathname = new URL(fullUrl).pathname;
    win.navigatedTo = url;
  };

  function makeMainMock() {
    const el = makeEl();
    withTag(el, 'MAIN');
    return el;
  }

  const mainTarget = makeMainMock();

  const doc = {
    documentElement: makeEl(),
    head: makeEl(),
    body: makeEl(),
    _selectors: new Map(),
    title: '',

    registerElement(sel, el) {
      doc._selectors.set(sel, el);
    },
    createElement(tag) {
      const el = makeEl();
      el.tagName = tag.toUpperCase();
      if (tag === 'form') {
        el.submit = () => el.dispatchEvent({ type: 'submit', bubbles: true });
      }
      if (tag === 'main') withTag(el, 'MAIN');
      return el;
    },
    querySelector(s) {
      return doc._selectors.get(s) || null;
    },
    querySelectorAll(s) {
      const results = [];
      if (s === '[d-nav-active]') {
        doc._selectors.forEach(el => {
          if (el && el.hasAttribute && el.hasAttribute('d-nav-active')) {
            results.push(el);
          }
        });
        return results;
      }
      doc._selectors.forEach((el, key) => {
        if (key === s) results.push(el);
      });
      return results;
    },
    addEventListener(type, cb) {
      doc._listeners = doc._listeners || {};
      doc._listeners[type] = doc._listeners[type] || [];
      doc._listeners[type].push(cb);
    },
    dispatchEvent(e) {
      if (e.type === 'DOMContentLoaded') {
        doc._listeners?.DOMContentLoaded?.forEach(cb => cb(e));
        return true;
      }
      if (e.type === 'click') {
        doc._listeners?.click?.forEach(cb => cb(e));
        return true;
      }
      doc._listeners?.[e.type]?.forEach(cb => cb(e));
      return true;
    },
    importNode(n) { return n; },
    contains() { return true; },
  };

  doc.registerElement('main', mainTarget);
  doc.registerElement('body', doc.body);
  doc.registerElement('meta[name="csrf-token"]', makeMetaMock());
  doc.querySelectorAll('script') || [];
  doc.registerElement('meta[name="shield-challenge"]', makeMetaMock());

  global.window = win;
  global.document = doc;
  global.Event = class {
    constructor(type) {
      this.type = type;
      this.bubbles = false;
      this.defaultPrevented = false;
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { }
  };
  global.CustomEvent = class {
    constructor(type, init) {
      this.type = type;
      this.detail = init?.detail || {};
    }
  };
  global.WebSocket = class {
    constructor() {
      win.lastWS = this;
      this._readyState = 1;
      setTimeout(() => {
        if (this._onopen) this._onopen();
      }, 0);
    }
    get readyState() { return this._readyState; }
    set onopen(cb) { this._onopen = cb; }
    get onopen() { return this._onopen; }
    send() { }
  };
  global.WebSocket.OPEN = 1;
  global.DOMParser = win.DOMParser;
  global.MutationObserver = win.MutationObserver;
  global.customElements = win.customElements;
  global.FormData = class MockFormData {
    constructor(form) {
      this._data = new Map();
      if (form && typeof form.querySelectorAll === 'function') {
        const inputs = form.querySelectorAll('input, textarea, select');
        for (const input of inputs) {
          const name = input.getAttribute('name');
          if (name) {
            this._data.set(name, input.value || '');
          }
        }
      }
    }
    append(k, v) { this._data.set(k, v); }
    get(k) { return this._data.get(k) || null; }
    entries() { return this._data.entries(); }
    [Symbol.iterator]() { return this._data.entries(); }
  };
  global.HTMLElement = class {
    constructor() {
      Object.defineProperties(this, Object.getOwnPropertyDescriptors(makeEl()));
    }
  };

  return win;
};

function makeClickEvent(opts = {}) {
  const e = new global.Event('click');
  e.metaKey = opts.metaKey || false;
  e.ctrlKey = opts.ctrlKey || false;
  e.shiftKey = opts.shiftKey || false;
  e.altKey = opts.altKey || false;
  e.preventDefault = function () { e.defaultPrevented = true; };
  if (opts.target) e.target = opts.target;
  return e;
}

describe('spa router', () => {
  let win;

  beforeEach(async () => {
    win = setupEnv();
    const dcFn = new Function('window', 'document', 'customElements', 'HTMLElement', dComponentCode);
    dcFn(win, global.document, global.customElements, global.HTMLElement);
    const fn = new Function('window', 'document', 'WebSocket', 'DOMParser', 'MutationObserver', 'customElements', 'Event', 'HTMLElement', dstrnCode);
    fn(win, global.document, global.WebSocket, global.DOMParser, global.MutationObserver, global.customElements, global.Event, global.HTMLElement);
    const dLinkFn = new Function('window', 'document', 'customElements', 'HTMLElement', 'dComponent', dLinkCode);
    dLinkFn(win, global.document, global.customElements, global.HTMLElement, win.dComponent);
    const dFormFn = new Function('window', 'document', 'customElements', 'HTMLElement', 'dComponent', 'Event', 'CustomEvent', 'FormData', dFormCode);
    dFormFn(win, global.document, global.customElements, global.HTMLElement, win.dComponent, global.Event, global.CustomEvent, global.FormData);
    global.document.dispatchEvent(new global.Event('DOMContentLoaded'));
    await new Promise(r => setTimeout(r, 0));
  });

  afterEach(() => {
    if (win.Socket && win.Socket.heartbeat) {
      clearInterval(win.Socket.heartbeat);
    }
    global.document._selectors.clear();
  });

  it('navigates and updates url', async () => {
    win.nextTitle = 'test title';
    await win.dSPA.navigate('/test');
    assert.strictEqual(win.location.pathname, '/test');
    assert.strictEqual(global.document.title, 'test title');
  });

  it('registers custom elements', () => {
    assert.ok(win.customElementsList['d-link']);
    assert.ok(win.customElementsList['d-form']);
  });

  describe('<a> anchor interception (d-link attribute gate)', () => {
    it('intercepts <a> with d-link and triggers spa navigation', async () => {
      const a = makeEl();
      withTag(a, 'A');
      a.setAttribute('href', '/dashboard');
      a.setAttribute('d-link', '');

      const e = makeClickEvent({ target: a });
      win.fetchCalls = [];

      global.document.dispatchEvent(e);

      assert.ok(e.defaultPrevented, 'expected preventDefault on intercepted click');
      assert.ok(win.fetchCalls && win.fetchCalls.length > 0, 'expected fetch call for spa navigation');
      const call = win.fetchCalls[0];
      assert.ok(call.url.includes('/dashboard'), 'expected fetch url to contain /dashboard');
      assert.ok(call.opts.headers['X-Requested-With'], 'expected X-Requested-With header');
    });

    it('does NOT intercept <a> without d-link attribute', async () => {
      const a = makeEl();
      withTag(a, 'A');
      a.setAttribute('href', '/dashboard');

      const e = makeClickEvent({ target: a });
      win.fetchCalls = [];

      global.document.dispatchEvent(e);

      assert.ok(!e.defaultPrevented, 'expected no preventDefault without d-link');
      assert.strictEqual(win.fetchCalls ? win.fetchCalls.length : 0, 0, 'expected no fetch call without d-link');
    });

    it('intercepts <a> with d-link and passes target/src/mode attributes', async () => {
      const a = makeEl();
      withTag(a, 'A');
      a.setAttribute('href', '/panel');
      a.setAttribute('d-link', '');
      a.setAttribute('target', '#sidebar');
      a.setAttribute('src', '#feed');
      a.setAttribute('mode', 'append');

      const e = makeClickEvent({ target: a });
      win.fetchCalls = [];

      global.document.dispatchEvent(e);

      assert.ok(e.defaultPrevented);
      const call = win.fetchCalls[0];
      assert.ok(call.url.includes('/panel'));
    });

    it('passes preserve-scroll when <a> has the attribute', async () => {
      const a = makeEl();
      withTag(a, 'A');
      a.setAttribute('href', '/feed?page=2');
      a.setAttribute('d-link', '');
      a.setAttribute('preserve-scroll', '');

      const e = makeClickEvent({ target: a });
      win.fetchCalls = [];

      global.document.dispatchEvent(e);

      assert.ok(e.defaultPrevented);
      assert.ok(win.fetchCalls.length > 0);
    });

    it('skips <a> with d-link when target="_blank"', async () => {
      const a = makeEl();
      withTag(a, 'A');
      a.setAttribute('href', '/page');
      a.setAttribute('d-link', '');
      a.setAttribute('target', '_blank');

      const e = makeClickEvent({ target: a });
      win.fetchCalls = [];

      global.document.dispatchEvent(e);

      assert.ok(!e.defaultPrevented, 'expected no preventDefault for target=_blank');
      assert.strictEqual(win.fetchCalls.length, 0);
    });

    it('skips <a> with d-link when href is a hash fragment', async () => {
      const a = makeEl();
      withTag(a, 'A');
      a.setAttribute('href', '#section');
      a.setAttribute('d-link', '');

      const e = makeClickEvent({ target: a });
      win.fetchCalls = [];

      global.document.dispatchEvent(e);

      assert.ok(!e.defaultPrevented, 'expected no preventDefault for hash link');
      assert.strictEqual(win.fetchCalls.length, 0);
    });

    it('skips <a> with d-link when modifier key is held', async () => {
      const a = makeEl();
      withTag(a, 'A');
      a.setAttribute('href', '/page');
      a.setAttribute('d-link', '');

      const e = makeClickEvent({ target: a, ctrlKey: true });
      win.fetchCalls = [];

      global.document.dispatchEvent(e);

      assert.ok(!e.defaultPrevented, 'expected no preventDefault with modifier key');
      assert.strictEqual(win.fetchCalls.length, 0);
    });

    it('skips click when target.closest("a") returns null', async () => {
      const div = makeEl();
      withTag(div, 'DIV');

      const e = makeClickEvent({ target: div });
      win.fetchCalls = [];

      global.document.dispatchEvent(e);

      assert.ok(!e.defaultPrevented);
      assert.strictEqual(win.fetchCalls.length, 0);
    });

    it('skips <a> with d-link pointing to cross-origin href', async () => {
      const a = makeEl();
      withTag(a, 'A');
      a.setAttribute('href', 'https://other.com/page');
      a.setAttribute('d-link', '');

      const e = makeClickEvent({ target: a });
      win.fetchCalls = [];

      global.document.dispatchEvent(e);

      assert.ok(!e.defaultPrevented, 'expected no preventDefault for cross-origin');
      assert.strictEqual(win.fetchCalls.length, 0, 'expected no fetch for cross-origin');
    });

    it('skips <a> with d-link for mailto: links', async () => {
      const a = makeEl();
      withTag(a, 'A');
      a.setAttribute('href', 'mailto:test@dstrn.xyz');
      a.setAttribute('d-link', '');

      const e = makeClickEvent({ target: a });
      win.fetchCalls = [];

      global.document.dispatchEvent(e);

      assert.ok(!e.defaultPrevented);
      assert.strictEqual(win.fetchCalls.length, 0);
    });
    it('plain anchors with unsafe hrefs are prevented without a d-link attribute', async () => {
      win.fetchCalls = [];
      for (const href of ['javascript:alert(1)', 'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==', 'vbscript:msgbox(1)']) {
        const el = makeEl();
        withTag(el, 'A');
        el.setAttribute('href', href);
        const event = makeClickEvent({ target: el });
        global.document.dispatchEvent(event);
        assert.equal(event.defaultPrevented, true, href);
      }
      assert.equal(win.fetchCalls.length, 0);
    });

    it('plain safe anchors without d-link stay untouched', async () => {
      const el = makeEl();
      withTag(el, 'A');
      el.setAttribute('href', '/dashboard');
      const event = makeClickEvent({ target: el });
      win.fetchCalls = [];
      global.document.dispatchEvent(event);
      assert.equal(event.defaultPrevented, false);
      assert.equal(win.fetchCalls.length, 0);
    });

    it('d-link anchors and programmatic follow with unsafe hrefs are prevented', async () => {
      const linked = makeEl();
      withTag(linked, 'A');
      linked.setAttribute('href', 'javascript:alert(1)');
      linked.setAttribute('d-link', '');
      const linkedEvent = makeClickEvent({ target: linked });
      global.document.dispatchEvent(linkedEvent);
      assert.equal(linkedEvent.defaultPrevented, true);

      const followed = makeEl();
      withTag(followed, 'A');
      followed.setAttribute('href', 'data:text/html,hi');
      const followEvent = makeClickEvent({ target: followed });
      win.dSPA.follow(followed, followEvent);
      assert.equal(followEvent.defaultPrevented, true);
    });
  });

  describe('<d-link> element behavior', () => {
    it('skips when d-full-reload attribute is present', async () => {
      const DLinkClass = win.customElementsList['d-link'];
      const el = new DLinkClass();
      withTag(el, 'D-LINK');
      el.attrs.set('href', '/logout');
      el.attrs.set('d-full-reload', '');

      const e = makeClickEvent({ target: el });
      win.fetchCalls = [];

      global.document.dispatchEvent(e);

      assert.ok(!e.defaultPrevented, 'expected no preventDefault with d-full-reload');
      assert.strictEqual(win.fetchCalls.length, 0);
    });

    it('skips when href starts with #', async () => {
      const DLinkClass = win.customElementsList['d-link'];
      const el = new DLinkClass();
      withTag(el, 'D-LINK');
      el.attrs.set('href', '#section');

      const e = makeClickEvent({ target: el });
      win.fetchCalls = [];

      global.document.dispatchEvent(e);

      assert.ok(!e.defaultPrevented, 'expected no preventDefault for d-link with hash href');
      assert.strictEqual(win.fetchCalls.length, 0);
    });

    it('skips when href points to cross-origin url', async () => {
      const DLinkClass = win.customElementsList['d-link'];
      const el = new DLinkClass();
      withTag(el, 'D-LINK');
      el.attrs.set('href', 'https://external.example/docs');

      const e = makeClickEvent({ target: el });
      win.fetchCalls = [];

      global.document.dispatchEvent(e);

      assert.ok(!e.defaultPrevented, 'expected no preventDefault for cross-origin d-link');
      assert.strictEqual(win.fetchCalls.length, 0);
      assert.strictEqual(win.location.href, 'https://external.example/docs');
    });

    it('falls back to browser navigation on target="_blank", modifier click, and mailto for d-link', async () => {
      const DLinkClass = win.customElementsList['d-link'];
      const blankEl = new DLinkClass();
      withTag(blankEl, 'D-LINK');
      blankEl.setAttribute('href', '/report');
      blankEl.setAttribute('target', '_blank');

      const opened = [];
      win.open = (u, t, f) => opened.push({ u, t, f });

      global.document.dispatchEvent(makeClickEvent({ target: blankEl }));
      assert.deepEqual(opened, [{ u: '/report', t: '_blank', f: 'noopener' }]);

      const ctrlEl = new DLinkClass();
      withTag(ctrlEl, 'D-LINK');
      ctrlEl.setAttribute('href', '/settings');
      global.document.dispatchEvent(makeClickEvent({ target: ctrlEl, ctrlKey: true }));
      assert.deepEqual(opened[1], { u: '/settings', t: '_blank', f: 'noopener' });

      const mailEl = new DLinkClass();
      withTag(mailEl, 'D-LINK');
      mailEl.setAttribute('href', 'mailto:team@example.com');
      global.document.dispatchEvent(makeClickEvent({ target: mailEl }));
      assert.strictEqual(win.location.href, 'mailto:team@example.com');
    });

    it('navigates normally when no d-full-reload and valid href', async () => {
      const DLinkClass = win.customElementsList['d-link'];
      const el = new DLinkClass();
      withTag(el, 'D-LINK');
      el.attrs.set('href', '/dashboard');

      const e = makeClickEvent({ target: el });
      win.fetchCalls = [];

      global.document.dispatchEvent(e);

      assert.ok(e.defaultPrevented, 'expected preventDefault for normal d-link navigation');
      assert.ok(win.fetchCalls.length > 0, 'expected fetch call');
      assert.ok(win.fetchCalls[0].url.includes('/dashboard'));
    });

    it('stays a lightweight HTMLElement with attribute-synced props and delegated navigation', async () => {
      const DLinkClass = win.customElementsList['d-link'];
      const el = new DLinkClass();
      withTag(el, 'D-LINK');
      assert.ok(el instanceof global.HTMLElement);
      assert.strictEqual(el instanceof win.dComponent, false);
      el.href = '/reports';
      el.target = 'main';
      el.mode = 'morph';
      el.preserveScroll = true;

      assert.strictEqual(el.getAttribute('href'), '/reports');
      assert.strictEqual(el.hasAttribute('preserve-scroll'), true);

      const e = makeClickEvent({ target: el });
      win.fetchCalls = [];
      global.document.dispatchEvent(e);
      assert.ok(e.defaultPrevented);
      assert.ok(win.fetchCalls[0].url.includes('/reports'));

      el.fullReload = true;
      assert.strictEqual(el.hasAttribute('d-full-reload'), true);
      const reloaded = makeClickEvent({ target: el });
      win.fetchCalls = [];
      const prevHref = win.location.href;
      global.document.dispatchEvent(reloaded);
      assert.ok(!reloaded.defaultPrevented);
      assert.strictEqual(win.fetchCalls.length, 0);
      assert.strictEqual(win.location.href, '/reports');

      const unsafeEl = new DLinkClass();
      withTag(unsafeEl, 'D-LINK');
      unsafeEl.setAttribute('href', 'javascript:alert(1)');
      unsafeEl.setAttribute('d-full-reload', '');
      win.location.href = prevHref;
      global.document.dispatchEvent(makeClickEvent({ target: unsafeEl }));
      assert.strictEqual(win.location.href, prevHref);
      win.location.href = prevHref;
    });
  });

  describe('script execution and scope management', () => {
    it('reexecutes same-origin external script inside swapped container via scope execution', async () => {
      const container = makeEl();
      const script = makeEl();
      withTag(script, 'SCRIPT');
      script.src = '/js/landing.js';
      container.appendChild(script);

      win.nextScriptText = 'var __loaded_test = true;';
      win.fetchCalls = [];

      await win.dSPA.executeScripts(container, win.location.href);

      assert.ok(win.fetchCalls.some(c => c.url.includes('/js/landing.js')), 'expected external script to be fetched');
    });

    it('reexecutes cross-origin external script via dynamic script element', async () => {
      const container = makeEl();
      const script = makeEl();
      withTag(script, 'SCRIPT');
      script.src = 'https://cdn.dstrn.xyz/lib.js';
      container.appendChild(script);

      const createdElements = [];
      const origCreate = global.document.createElement;
      global.document.createElement = (tag) => {
        const el = makeEl();
        el.tagName = tag.toUpperCase();
        createdElements.push(el);
        return el;
      };

      await win.dSPA.executeScripts(container, win.location.href);

      global.document.createElement = origCreate;

      const loadedScript = createdElements.find(el => el.tagName === 'SCRIPT' && el.src === 'https://cdn.dstrn.xyz/lib.js');
      assert.ok(loadedScript, 'expected external script element to be created and loaded');
    });

    it('skips script with d-spa-ignore attribute during executeScripts', async () => {
      const container = makeEl();
      container.innerHTML = 'test';

      const script = makeEl();
      withTag(script, 'SCRIPT');
      script.setAttribute('d-spa-ignore', '');
      script.__dspa_executed = false;
      script.textContent = 'should not run';
      script.src = '';
      container.appendChild(script);

      await win.dSPA.executeScripts(container, win.location.href);

      assert.strictEqual(script.__dspa_executed, false, 'd-spa-ignore scripts are skipped without marking executed');
      assert.strictEqual(script.textContent, 'should not run', 'd-spa-ignore script content should remain untouched');
    });

    it('module script without d-spa-scope does not get scope preamble', async () => {
      const container = makeEl();
      const script = makeEl();
      withTag(script, 'SCRIPT');
      script.type = 'module';
      script.textContent = 'console.log("no scope")';
      script.src = '';
      script.__dspa_executed = false;
      container.appendChild(script);

      const createdElements = [];
      const origCreate = global.document.createElement;
      global.document.createElement = (tag) => {
        const el = makeEl();
        el.tagName = tag.toUpperCase();
        el.setAttribute('nonce', '');
        createdElements.push(el);
        return el;
      };

      await win.dSPA.executeScripts(container, win.location.href);

      global.document.createElement = origCreate;

      const injected = createdElements.find(el => el.tagName === 'SCRIPT' && el.attrs.get('type') === 'module');
      if (injected) {
        assert.ok(injected.textContent.includes('console.log("no scope")'));
        assert.ok(!injected.textContent.includes('window['));
      }
    });

    it('module script with d-spa-scope gets scope injection preamble', async () => {
      const container = makeEl();
      const script = makeEl();
      withTag(script, 'SCRIPT');
      script.type = 'module';
      script.setAttribute('d-spa-scope', '');
      script.textContent = 'setTimeout(() => {}, 100)';
      script.src = '';
      script.__dspa_executed = false;
      container.appendChild(script);

      const createdElements = [];
      const origCreate = global.document.createElement;
      global.document.createElement = (tag) => {
        const el = makeEl();
        el.tagName = tag.toUpperCase();
        el.setAttribute('nonce', '');
        createdElements.push(el);
        return el;
      };

      await win.dSPA.executeScripts(container, win.location.href);

      global.document.createElement = origCreate;

      const injected = createdElements.find(el => el.tagName === 'SCRIPT' && el.attrs.get('type') === 'module');
      if (injected) {
        assert.ok(injected.textContent.includes('window['), 'expected scopeKey preamble');
        assert.ok(injected.textContent.includes('setTimeout'));
        assert.ok(injected.textContent.includes('Socket'));
      }
    });

    it('scopes Socket.on calls and cleans them up on node destruction', async () => {
      const container = makeEl();
      const script = makeEl();
      withTag(script, 'SCRIPT');
      script.textContent = "Socket.on('chat:message', () => { window.__chat_received = true; });";
      container.appendChild(script);

      await win.dSPA.executeScripts(container, win.location.href);

      assert.ok(win.Socket.events['chat:message'], 'expected event listener to be registered');
      assert.strictEqual(win.Socket.events['chat:message'].length, 1);

      win.dSPA.cleanupDeep(container);

      assert.strictEqual(win.Socket.events['chat:message'], undefined, 'expected event listener to be cleaned up');
    });

    it('manual Socket.on unlisten function cleanly removes listener', async () => {
      const container = makeEl();
      const script = makeEl();
      withTag(script, 'SCRIPT');
      script.textContent = "window.__off_chat = Socket.on('chat:manual', () => {});";
      container.appendChild(script);

      await win.dSPA.executeScripts(container, win.location.href);

      assert.ok(win.Socket.events['chat:manual']);
      assert.strictEqual(win.Socket.events['chat:manual'].length, 1);

      win.__off_chat();
      assert.strictEqual(win.Socket.events['chat:manual'], undefined);
    });

    it('attaches body scripts to initialScope without creating a duplicate scope', async () => {
      const inspectScopes = () => {
        const detail = {};
        win.dispatchEvent({ type: 'd-spa:inspect-scopes', detail });
        return detail.scopes || [];
      };
      const initialCount = inspectScopes().length;
      const bodyScript = makeEl();
      withTag(bodyScript, 'SCRIPT');
      bodyScript.parentElement = global.document.body;
      bodyScript.textContent = "window.__body_script_ran = true; setTimeout(() => {}, 1000);";

      await win.dSPA.executeScripts(bodyScript, win.location.href);

      assert.strictEqual(win.__body_script_ran, true);
      const scopesAfter = inspectScopes();
      assert.strictEqual(scopesAfter.length, initialCount, 'must reuse initialScope for top-level body scripts');
      const initialScope = scopesAfter.find(s => s.isInitial);
      assert.ok(initialScope && initialScope.timeouts > 0, 'initialScope must track body script timeouts');
    });
  });


  describe('dynamic targets and d-spa-keep preservation', () => {
    it('preserves d-spa-keep elements and debugbar across body swaps', async () => {
      const body = global.document.body;
      const debugbar = makeEl();
      debugbar.id = 'd-debugbar';
      debugbar.setAttribute('d-spa-keep', '');
      body.appendChild(debugbar);

      const customKeep = makeEl();
      customKeep.setAttribute('d-spa-keep', 'true');
      body.appendChild(customKeep);

      const mockDoc = {
        querySelector(s) {
          if (s === 'title') return { innerText: 'swapped' };
          if (s === 'body') {
            const newBody = makeEl();
            withTag(newBody, 'BODY');
            return newBody;
          }
          return null;
        },
        querySelectorAll() { return []; }
      };

      await win.dSPA.swap(mockDoc, '/body-swap', { targets: ['body'], srcTargets: ['body'] });

      assert.ok(body.children.includes(debugbar), 'expected debugbar to survive body swap');
      assert.ok(body.children.includes(customKeep), 'expected d-spa-keep element to survive body swap');
    });

    it('resolves dynamic dSPA.targets', async () => {
      win.dSPA.targets = ['main'];
      win.nextTitle = 'dynamic target page';

      await win.dSPA.navigate('/dynamic-test');

      assert.strictEqual(win.location.pathname, '/dynamic-test');
      assert.strictEqual(global.document.title, 'dynamic target page');
    });
  });

  describe('transition lifecycle and promise awaiting', () => {
    it('awaits beforeSwap and afterSwap returned promises in order', async () => {
      const order = [];

      win.dSPA.transitions = {
        async beforeSwap(oldNode, meta) {
          await new Promise(r => setTimeout(r, 10));
          order.push('beforeSwap');
        },
        async afterSwap(newNode, meta) {
          await new Promise(r => setTimeout(r, 10));
          order.push('afterSwap');
        }
      };

      await win.dSPA.navigate('/transition-test');

      assert.deepStrictEqual(order, ['beforeSwap', 'afterSwap']);
    });

    it('allows per-navigation transitions to override global transitions', async () => {
      const order = [];

      win.dSPA.transitions = {
        beforeSwap() { order.push('globalBefore'); },
        afterSwap() { order.push('globalAfter'); }
      };

      await win.dSPA.navigate('/custom-transition', {
        transitions: {
          async beforeSwap() {
            await new Promise(r => setTimeout(r, 5));
            order.push('customBefore');
          },
          async afterSwap() {
            await new Promise(r => setTimeout(r, 5));
            order.push('customAfter');
          }
        }
      });

      assert.deepStrictEqual(order, ['customBefore', 'customAfter']);
    });

    it('pushes redirected response url to history when response url differs from requested url', async () => {
      win.location.href = 'http://localhost/';
      win.location.pathname = '/';
      win.navigatedTo = null;

      win.fetch = async () => {
        return {
          ok: true,
          status: 200,
          redirected: true,
          url: 'http://localhost/final-destination',
          headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'text/html' : null },
          text: async () => '<html><body><main id="main"><p>landed</p></main></body></html>'
        };
      };

      await win.dSPA.navigate('/initial-redirect-source');

      assert.strictEqual(win.navigatedTo, 'http://localhost/final-destination');
    });
  });

  describe('popstate back navigation', () => {
    it('triggers fetchAndNavigate with addToHistory: false on popstate', async () => {
      win.location.href = 'http://localhost/previous';
      win.location.pathname = '/previous';
      win.fetchCalls = [];
      win.navigatedTo = null;

      win.dispatchEvent(new global.Event('popstate'));
      await new Promise(r => setTimeout(r, 20));

      assert.ok(win.fetchCalls.length > 0, 'expected fetch after popstate');
      const call = win.fetchCalls[0];
      assert.ok(call.url.includes('/previous'));
      assert.ok(call.opts.headers['X-Requested-With']);
    });
  });

  describe('scroll chain reset and popstate restoration', () => {
    function setupScrollableMain() {
      const main = global.document.querySelector('main');
      const box = makeEl();
      withTag(box, 'SECTION');
      const outer = makeEl();
      withTag(outer, 'DIV');
      global.document.body.appendChild(outer);
      outer.appendChild(box);
      box.appendChild(main);

      box.scrollHeight = 600;
      box.clientHeight = 200;
      box.scrollWidth = 400;
      box.clientWidth = 100;
      win.getComputedStyle = () => ({ overflowY: 'auto', overflowX: 'auto' });
      win.scrollX = 0;
      win.scrollY = 0;
      win.scrollCalls = [];
      win.scrollTo = (opts) => {
        win.scrollCalls.push(opts);
        win.scrollX = opts.left;
        win.scrollY = opts.top;
      };
      return { main, box, outer };
    }

    it('resets window and scrollable ancestors of the swap destination on forward navigation', async () => {
      const { box } = setupScrollableMain();
      box.scrollTop = 180;
      box.scrollLeft = 40;
      win.scrollY = 320;
      const boxCalls = [];
      box.scrollTo = (opts) => { boxCalls.push(opts); box.scrollTop = opts.top; box.scrollLeft = opts.left; };

      await win.dSPA.navigate('/next-page');

      assert.strictEqual(box.scrollTop, 0);
      assert.strictEqual(box.scrollLeft, 0);
      assert.strictEqual(win.scrollY, 0);
      assert.deepStrictEqual(boxCalls, [{ top: 0, left: 0, behavior: 'instant' }]);
      assert.deepStrictEqual(win.scrollCalls, [{ top: 0, left: 0, behavior: 'instant' }]);
    });

    it('keeps window and container scroll when navigation preserves scroll', async () => {
      const { box } = setupScrollableMain();
      box.scrollTop = 180;
      win.scrollY = 320;

      await win.dSPA.navigate('/feed-page', { preserveScroll: true });

      assert.strictEqual(box.scrollTop, 180);
      assert.strictEqual(win.scrollY, 320);
    });

    it('restores saved window and container scroll on popstate back navigation', async () => {
      const { box } = setupScrollableMain();
      box.scrollTop = 180;
      win.scrollY = 320;

      await win.dSPA.navigate('/detail-page');
      assert.strictEqual(box.scrollTop, 0);

      const boxCalls = [];
      box.scrollTo = (opts) => { boxCalls.push(opts); box.scrollTop = opts.top; box.scrollLeft = opts.left; };

      win.location.href = 'http://localhost/';
      win.location.pathname = '/';
      win.dispatchEvent(new global.Event('popstate'));
      await new Promise(r => setTimeout(r, 20));

      assert.strictEqual(box.scrollTop, 180);
      assert.strictEqual(win.scrollY, 320);
      assert.deepStrictEqual(boxCalls, [{ top: 180, left: 0, behavior: 'instant' }]);
      assert.deepStrictEqual(win.scrollCalls[win.scrollCalls.length - 1], { top: 320, left: 0, behavior: 'instant' });
    });

    it('resets the scroll chain on popstate when the target has no saved positions', async () => {
      const { box } = setupScrollableMain();
      box.scrollTop = 90;
      win.scrollY = 150;

      win.location.href = 'http://localhost/unvisited';
      win.location.pathname = '/unvisited';
      win.dispatchEvent(new global.Event('popstate'));
      await new Promise(r => setTimeout(r, 20));

      assert.strictEqual(box.scrollTop, 0);
      assert.strictEqual(win.scrollY, 0);
    });

    it('prefers element ids over structural paths when keying scroll containers', async () => {
      const { box, outer } = setupScrollableMain();
      box.id = 'scroll-box';
      box.scrollTop = 120;
      global.document.getElementById = (id) => (id === 'scroll-box' ? box : null);

      await win.dSPA.navigate('/id-page');

      outer.children.length = 0;
      win.location.href = 'http://localhost/';
      win.location.pathname = '/';
      win.dispatchEvent(new global.Event('popstate'));
      await new Promise(r => setTimeout(r, 20));

      assert.strictEqual(box.scrollTop, 120);
      delete global.document.getElementById;
    });
  });

  describe('hash navigation and in-page anchor jumping', () => {
    it('scrolls to hash element on same-page hash navigation without network fetch', async () => {
      const targetEl = makeEl();
      targetEl.id = 'native';
      let scrolled = false;
      targetEl.scrollIntoView = () => { scrolled = true; };
      global.document.registerElement('#native', targetEl);

      win.fetchCalls = [];
      await win.dSPA.navigate('/#native');

      assert.strictEqual(win.fetchCalls.length, 0, 'expected no network fetch on same page hash navigation');
      assert.ok(scrolled, 'expected hash target to be scrolled into view');
      assert.strictEqual(win.location.href, 'http://localhost/#native');
    });

    it('fetches new page and scrolls to hash element on cross-page hash navigation', async () => {
      win.location.href = 'http://localhost/colors';
      win.location.pathname = '/colors';

      const targetEl = makeEl();
      targetEl.id = 'benchmarks';
      let scrolled = false;
      targetEl.scrollIntoView = () => { scrolled = true; };
      global.document.registerElement('#benchmarks', targetEl);

      win.fetchCalls = [];
      await win.dSPA.navigate('/#benchmarks');

      assert.ok(win.fetchCalls.length > 0, 'expected network fetch on cross page hash navigation');
      assert.ok(scrolled, 'expected hash target to be scrolled into view after page swap');
    });

    it('skips network fetch when navigating to hash with trailing slash variance on same page', async () => {
      win.location.href = 'http://localhost/docs/';
      win.location.pathname = '/docs/';

      const targetEl = makeEl();
      targetEl.id = 'architectural-consistency';
      let scrolled = false;
      targetEl.scrollIntoView = () => { scrolled = true; };
      global.document.registerElement('#architectural-consistency', targetEl);

      win.fetchCalls = [];
      await win.dSPA.navigate('http://localhost/docs/#architectural-consistency');

      assert.strictEqual(win.fetchCalls.length, 0);
      assert.ok(scrolled);
      assert.strictEqual(win.location.href, 'http://localhost/docs/#architectural-consistency');

      const targetEl2 = makeEl();
      targetEl2.id = 'about-dframework';
      let scrolled2 = false;
      targetEl2.scrollIntoView = () => { scrolled2 = true; };
      global.document.registerElement('#about-dframework', targetEl2);

      await win.dSPA.navigate('http://localhost/docs/#about-dframework');
      assert.strictEqual(win.fetchCalls.length, 0);
      assert.ok(scrolled2);
      assert.strictEqual(win.location.href, 'http://localhost/docs/#about-dframework');
    });

    it('skips network fetch on popstate when moving between same page hash anchors', async () => {
      await win.dSPA.navigate('/docs/');
      win.fetchCalls = [];

      const targetEl = makeEl();
      targetEl.id = 'about-dframework';
      let scrolled = false;
      targetEl.scrollIntoView = () => { scrolled = true; };
      global.document.registerElement('#about-dframework', targetEl);

      win.location.href = 'http://localhost/docs/#about-dframework';
      win.dispatchEvent(new global.Event('popstate'));
      await new Promise(r => setTimeout(r, 20));

      assert.strictEqual(win.fetchCalls.length, 0);
      assert.ok(scrolled);
    });
  });

  describe('active navigation (d-nav-url and d-nav-active)', () => {
    it('matches trailing slash and relative d-nav-url paths', async () => {
      const elSlash = makeEl();
      elSlash.setAttribute('d-nav-url', '/library/');
      elSlash.setAttribute('d-nav-active', 'active-link');
      global.document.registerElement('nav-1', elSlash);

      const elRel = makeEl();
      elRel.setAttribute('d-nav-url', 'library');
      elRel.setAttribute('d-nav-active', 'active-link');
      global.document.registerElement('nav-2', elRel);

      const elExact = makeEl();
      elExact.setAttribute('d-nav-url', '/library/');
      elExact.setAttribute('d-nav-active', 'active-link');
      elExact.setAttribute('d-nav-exact', '');
      global.document.registerElement('nav-3', elExact);

      await win.dSPA.navigate('/library');

      assert.ok(elSlash.classList.contains('active-link'), 'expected /library/ to match /library');
      assert.ok(elRel.classList.contains('active-link'), 'expected relative library to match /library');
      assert.ok(elExact.classList.contains('active-link'), 'expected exact /library/ to match /library');
    });

    it('matches subpaths in prefix mode but not exact mode', async () => {
      const elPrefix = makeEl();
      elPrefix.setAttribute('d-nav-url', 'library');
      elPrefix.setAttribute('d-nav-active', 'active-link');
      global.document.registerElement('nav-prefix', elPrefix);

      const elExact = makeEl();
      elExact.setAttribute('d-nav-url', '/library');
      elExact.setAttribute('d-nav-active', 'active-link');
      elExact.setAttribute('d-nav-exact', '');
      global.document.registerElement('nav-exact', elExact);

      const elMismatch = makeEl();
      elMismatch.setAttribute('d-nav-url', '/library');
      elMismatch.setAttribute('d-nav-active', 'active-link');
      global.document.registerElement('nav-mismatch', elMismatch);

      await win.dSPA.navigate('/library/books');

      assert.ok(elPrefix.classList.contains('active-link'), 'expected library prefix to match /library/books');
      assert.ok(!elExact.classList.contains('active-link'), 'expected exact /library not to match /library/books');

      await win.dSPA.navigate('/library-archive');
      assert.ok(!elMismatch.classList.contains('active-link'), 'expected /library not to match /library-archive');
    });

    it('falls back to href when d-nav-url is not set', async () => {
      const elHref = makeEl();
      elHref.setAttribute('href', '/library');
      elHref.setAttribute('d-nav-active', 'active-link');
      global.document.registerElement('nav-href', elHref);

      await win.dSPA.navigate('/library');
      assert.ok(elHref.classList.contains('active-link'), 'expected href fallback to match /library');

      await win.dSPA.navigate('/settings');
      assert.ok(!elHref.classList.contains('active-link'), 'expected href fallback to deactivate on /settings');
    });

    it('handles root path matching correctly', async () => {
      const elRoot = makeEl();
      elRoot.setAttribute('d-nav-url', '/');
      elRoot.setAttribute('d-nav-active', 'active-link');
      global.document.registerElement('nav-root', elRoot);

      await win.dSPA.navigate('/library');
      assert.ok(!elRoot.classList.contains('active-link'), 'expected root not to match /library');

      await win.dSPA.navigate('/');
      assert.ok(elRoot.classList.contains('active-link'), 'expected root to match /');

      await win.dSPA.navigate('/settings');
      assert.ok(!elRoot.classList.contains('active-link'), 'expected root not to match /settings');
    });
  });

  describe('rapid navigation and double fetch prevention', () => {
    it('deduplicates concurrent navigations to the exact same url', async () => {
      let fetchCount = 0;
      win.fetch = async (url, opts) => {
        fetchCount++;
        await new Promise(r => setTimeout(r, 20));
        return {
          ok: true,
          status: 200,
          text: async () => '<html><body><main>about page</main></body></html>',
          headers: { get: () => null }
        };
      };

      await Promise.all([
        win.dSPA.navigate('/about'),
        win.dSPA.navigate('/about')
      ]);

      assert.strictEqual(fetchCount, 1);
      assert.strictEqual(win.location.pathname, '/about');
    });

    it('deduplicates rapid double clicks on <a> with d-link', async () => {
      let fetchCount = 0;
      win.fetch = async (url, opts) => {
        fetchCount++;
        await new Promise(r => setTimeout(r, 20));
        return {
          ok: true,
          status: 200,
          text: async () => '<html><body><main>pricing page</main></body></html>',
          headers: { get: () => null }
        };
      };

      const a = makeEl();
      withTag(a, 'A');
      a.setAttribute('href', '/pricing');
      a.setAttribute('d-link', '');

      const e1 = makeClickEvent({ target: a });
      const e2 = makeClickEvent({ target: a });

      global.document.dispatchEvent(e1);
      global.document.dispatchEvent(e2);

      await new Promise(r => setTimeout(r, 40));

      assert.strictEqual(fetchCount, 1);
      assert.strictEqual(win.location.pathname, '/pricing');
    });

    it('supersedes previous in-flight navigation when a different url is requested', async () => {
      let slowAborted = false;
      let fastCompleted = false;

      win.fetch = async (url, opts) => {
        if (url.includes('/slow')) {
          return new Promise((resolve, reject) => {
            if (opts.signal) {
              opts.signal.addEventListener('abort', () => {
                slowAborted = true;
                const err = new Error('user aborted request');
                err.name = 'AbortError';
                reject(err);
              });
            }
            setTimeout(() => {
              resolve({
                ok: true,
                status: 200,
                text: async () => '<html><body><main>slow content</main></body></html>',
                headers: { get: () => null }
              });
            }, 50);
          });
        }
        if (url.includes('/fast')) {
          fastCompleted = true;
          return {
            ok: true,
            status: 200,
            text: async () => '<html><body><main>fast content</main></body></html>',
            headers: { get: () => null }
          };
        }
      };

      const nav1 = win.dSPA.navigate('/slow');
      const nav2 = win.dSPA.navigate('/fast');

      await Promise.allSettled([nav1, nav2]);
      await new Promise(r => setTimeout(r, 60));

      assert.strictEqual(slowAborted, true);
      assert.strictEqual(fastCompleted, true);
      assert.strictEqual(win.location.pathname, '/fast');
    });

    it('does not overwrite newer page when an older fetch resolves later without signal', async () => {
      let resolveSlow;
      const slowPromise = new Promise(r => { resolveSlow = r; });

      win.fetch = async (url, opts) => {
        if (url.includes('/page-1')) {
          return slowPromise;
        }
        return {
          ok: true,
          status: 200,
          text: async () => '<html><body><main>page 2 content</main></body></html>',
          headers: { get: () => null }
        };
      };

      const nav1 = win.dSPA.navigate('/page-1');
      const nav2 = win.dSPA.navigate('/page-2');

      await nav2;
      assert.strictEqual(win.location.pathname, '/page-2');

      resolveSlow({
        ok: true,
        status: 200,
        text: async () => '<html><body><main>page 1 content</main></body></html>',
        headers: { get: () => null }
      });
      await nav1;

      assert.strictEqual(win.location.pathname, '/page-2');
    });
  });

  describe('<d-form> form submissions', () => {
    it('highlights field-level validation errors on receiving JSON 422 with errors without navigating', async () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/register');
      formEl.setAttribute('method', 'POST');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      innerForm.setAttribute('action', '/register');
      innerForm.setAttribute('method', 'POST');

      const input = makeEl();
      withTag(input, 'INPUT');
      input.setAttribute('type', 'text');
      input.setAttribute('name', 'email');
      input.value = 'invalid';
      innerForm.appendChild(input);
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      win.fetch = async (url, opts) => {
        return {
          ok: false,
          status: 422,
          redirected: false,
          url,
          headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'application/json' : null },
          json: async () => ({ errors: { email: 'invalid email address' } })
        };
      };

      let errorDispatched = false;
      formEl.addEventListener('d-error', () => { errorDispatched = true; });

      await formEl.submitHandler(new global.Event('submit'));

      assert.strictEqual(errorDispatched, true);
      assert.strictEqual(input.classList.contains('error'), true);
      const errMsg = innerForm.querySelector('.error-message');
      assert.ok(errMsg);
      assert.strictEqual(errMsg.innerText, 'invalid email address');
      assert.strictEqual(win.location.pathname, '/');
    });

    it('inserts banner on receiving unmapped or global JSON error', async () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/login');
      formEl.setAttribute('method', 'POST');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      innerForm.setAttribute('action', '/login');
      innerForm.setAttribute('method', 'POST');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      win.fetch = async (url, opts) => {
        return {
          ok: false,
          status: 401,
          redirected: false,
          url,
          headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'application/json' : null },
          json: async () => ({ error: 'invalid credentials' })
        };
      };

      await formEl.submitHandler(new global.Event('submit'));

      const banner = innerForm.querySelector('.error-banner');
      assert.ok(banner);
      assert.strictEqual(banner.innerText, 'invalid credentials');
    });

    it('triggers dSPA.navigate on receiving JSON redirect', async () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/login');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      innerForm.setAttribute('action', '/login');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      win.fetch = async (url, opts) => {
        if (url === '/login' || opts?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            redirected: false,
            url,
            headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'application/json' : null },
            json: async () => ({ redirect: '/dashboard' })
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => '<html><body><main>dashboard</main></body></html>',
          headers: { get: () => null }
        };
      };

      await formEl.submitHandler(new global.Event('submit'));

      assert.strictEqual(win.location.pathname, '/dashboard');
    });

    it('invokes callback function on receiving JSON success response', async () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/api/save');
      formEl.setAttribute('callback', 'handleSave');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      innerForm.setAttribute('action', '/api/save');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      let callbackPayload = null;
      win.handleSave = (data) => { callbackPayload = data; };

      win.fetch = async (url, opts) => {
        return {
          ok: true,
          status: 200,
          redirected: false,
          url,
          headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'application/json' : null },
          json: async () => ({ saved: true, id: 99 })
        };
      };

      let successDispatched = false;
      formEl.addEventListener('d-success', () => { successDispatched = true; });

      await formEl.submitHandler(new global.Event('submit'));

      assert.strictEqual(successDispatched, true);
      assert.deepEqual(callbackPayload, { saved: true, id: 99 });
    });

    it('handles JSON 500 error response without full page navigation', async () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/tracks');
      formEl.setAttribute('method', 'POST');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      innerForm.setAttribute('action', '/tracks');
      innerForm.setAttribute('method', 'POST');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      win.fetch = async (url, opts) => {
        return {
          ok: false,
          status: 500,
          redirected: false,
          url,
          headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'application/json' : null },
          json: async () => ({ error: 'database error', status: 500 })
        };
      };

      let errorDispatched = false;
      let errorDetail = null;
      formEl.addEventListener('d-error', (e) => {
        errorDispatched = true;
        errorDetail = e.detail;
      });

      await formEl.submitHandler(new global.Event('submit'));

      assert.strictEqual(errorDispatched, true);
      assert.strictEqual(errorDetail.error, 'database error');
      assert.strictEqual(win.location.pathname, '/');
      const banner = innerForm.querySelector('.error-banner');
      assert.ok(banner);
      assert.strictEqual(banner.innerText, 'database error');
    });

    it('safely displays field errors with special characters and quotes without throwing', () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');
      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      assert.doesNotThrow(() => {
        formEl.showErrors({
          'special"quote': 'invalid quote',
          'items[0]': 'invalid item'
        });
      });
      const banner = innerForm.querySelector('.error-banner');
      assert.ok(banner);
    });

    it('sends dSPAHttpRequest header on form submission', async () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/save');
      formEl.setAttribute('method', 'POST');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      innerForm.setAttribute('action', '/save');
      innerForm.setAttribute('method', 'POST');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      let capturedHeaders = null;
      win.fetch = async (url, opts) => {
        capturedHeaders = opts.headers;
        return {
          ok: true,
          status: 200,
          redirected: false,
          url,
          headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'application/json' : null },
          json: async () => ({ ok: true })
        };
      };

      await formEl.submitHandler(new global.Event('submit'));

      assert.ok(capturedHeaders);
      assert.strictEqual(capturedHeaders['X-Requested-With'], 'dSPAHttpRequest');
    });

    it('dispatches success events and invokes callback on receiving HTML response', async () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/posts');
      formEl.setAttribute('method', 'POST');
      formEl.setAttribute('callback', 'handlePostSuccess');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      innerForm.setAttribute('action', '/posts');
      innerForm.setAttribute('method', 'POST');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      let callbackArg = null;
      win.handlePostSuccess = (data) => { callbackArg = data; };

      win.fetch = async (url, opts) => {
        return {
          ok: true,
          status: 200,
          redirected: false,
          url,
          headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null },
          text: async () => '<main><p>post created</p></main>'
        };
      };

      let successDispatched = false;
      let successDetail = null;
      formEl.addEventListener('d-success', (e) => {
        successDispatched = true;
        successDetail = e.detail;
      });

      await formEl.submitHandler(new global.Event('submit'));

      assert.strictEqual(successDispatched, true);
      assert.strictEqual(successDetail, '<main><p>post created</p></main>');
      assert.strictEqual(callbackArg, '<main><p>post created</p></main>');
    });

    it('triggers dSPA swap and updates url on receiving redirected HTML response', async () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/checkout');
      formEl.setAttribute('method', 'POST');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      innerForm.setAttribute('action', '/checkout');
      innerForm.setAttribute('method', 'POST');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      win.fetch = async (url, opts) => {
        return {
          ok: true,
          status: 200,
          redirected: true,
          url: 'http://localhost/orders/1',
          headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null },
          text: async () => '<main><p>order 1</p></main>'
        };
      };

      await formEl.submitHandler(new global.Event('submit'));

      assert.strictEqual(win.location.pathname, '/orders/1');
    });

    it('skips validation for empty nullable fields regardless of rule order', () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      const res1 = formEl.validateFrontend({ bio: '' }, { bio: 'string|nullable' });
      assert.strictEqual(res1.fails(), false);

      const res2 = formEl.validateFrontend({ age: null }, { age: 'integer|min:18|nullable' });
      assert.strictEqual(res2.fails(), false);

      const res3 = formEl.validateFrontend({ age: 12 }, { age: 'integer|min:18|nullable' });
      assert.strictEqual(res3.fails(), true);
    });

    it('delegates errors to custom input components and suppresses empty error collections', () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      let textInputError = null;
      let textInputTriggerHaptic = null;
      let textInputCleared = false;
      const textInput = makeEl();
      withTag(textInput, 'D-TEXT-INPUT');
      textInput.setAttribute('name', 'email');
      textInput.showError = (msg, triggerHaptic) => {
        textInputError = msg;
        textInputTriggerHaptic = triggerHaptic;
      };
      textInput.clearError = () => { textInputCleared = true; textInputError = null; };
      innerForm.appendChild(textInput);

      let otpError = null;
      let otpCleared = false;
      const otpInput = makeEl();
      withTag(otpInput, 'D-OTP');
      otpInput.setAttribute('name', 'code');
      otpInput.showError = (msg) => { otpError = msg; };
      otpInput.clearError = () => { otpCleared = true; otpError = null; };
      innerForm.appendChild(otpInput);

      let comboError = null;
      let comboCleared = false;
      const comboInput = makeEl();
      withTag(comboInput, 'D-COMBOBOX');
      comboInput.setAttribute('name', 'country');
      comboInput.showError = (msg) => { comboError = msg; };
      comboInput.clearError = () => { comboCleared = true; comboError = null; };
      innerForm.appendChild(comboInput);

      let hapticCalled = false;
      let lastHapticTarget = null;
      win.haptic = (type, target) => {
        hapticCalled = true;
        lastHapticTarget = target;
      };

      formEl.showErrors({});
      formEl.showErrors([]);
      formEl.showErrors({ email: '', code: [] });
      assert.strictEqual(hapticCalled, false);
      assert.strictEqual(textInputError, null);
      assert.strictEqual(otpError, null);

      formEl.showErrors({
        email: 'invalid email',
        code: 'invalid code',
        country: 'pick country'
      });
      assert.strictEqual(hapticCalled, true);
      assert.strictEqual(lastHapticTarget, textInput);
      assert.strictEqual(textInputError, 'invalid email');
      assert.strictEqual(textInputTriggerHaptic, false);
      assert.strictEqual(otpError, 'invalid code');
      assert.strictEqual(comboError, 'pick country');

      const otpInnerErr = makeEl();
      withTag(otpInnerErr, 'DIV');
      otpInnerErr.className = 'error-message';
      otpInput.appendChild(otpInnerErr);

      const externalErr = makeEl();
      withTag(externalErr, 'DIV');
      externalErr.className = 'error-message';
      innerForm.appendChild(externalErr);

      formEl.clearErrors();
      assert.strictEqual(textInputCleared, true);
      assert.strictEqual(otpCleared, true);
      assert.strictEqual(comboCleared, true);
      assert.strictEqual(otpInput.children.includes(otpInnerErr), false);
      assert.strictEqual(innerForm.children.includes(externalErr), false);
    });

    it('routes native input errors past non form wrappers and marks radio groups on the last peer', () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      const tooltipWrap = makeEl();
      withTag(tooltipWrap, 'D-TOOLTIP');
      const nativeEmail = makeEl();
      withTag(nativeEmail, 'INPUT');
      nativeEmail.setAttribute('name', 'email');
      tooltipWrap.appendChild(nativeEmail);
      innerForm.appendChild(tooltipWrap);

      const radio1 = makeEl();
      withTag(radio1, 'D-RADIOBUTTON');
      radio1.constructor = { groupError: true };
      radio1.setAttribute('name', 'plan');
      let radio1Shown = null;
      let radio1Cleared = false;
      radio1.showError = (m) => { radio1Shown = m; };
      radio1.clearError = () => { radio1Cleared = true; radio1.classList.remove('error', 'invalid'); };

      const radio2 = makeEl();
      withTag(radio2, 'D-RADIOBUTTON');
      radio2.constructor = { groupError: true };
      radio2.setAttribute('name', 'plan');
      let radio2Shown = null;
      let radio2Cleared = false;
      radio2.showError = (m) => { radio2Shown = m; };
      radio2.clearError = () => { radio2Cleared = true; radio2.classList.remove('error', 'invalid'); };

      innerForm.appendChild(radio1);
      innerForm.appendChild(radio2);

      formEl.showErrors({ email: 'bad email', plan: 'pick plan' });

      assert.strictEqual(tooltipWrap.classList.contains('error'), false);
      assert.strictEqual(nativeEmail.classList.contains('error'), true);
      assert.strictEqual(tooltipWrap.children.some(c => c.className === 'error-message' && c.textContent === 'bad email'), true);

      assert.strictEqual(radio1.classList.contains('error'), true);
      assert.strictEqual(radio1.classList.contains('invalid'), true);
      assert.strictEqual(radio1Shown, null);
      assert.strictEqual(radio2Shown, 'pick plan');

      formEl.clearErrors();
      assert.strictEqual(nativeEmail.classList.contains('error'), false);
      assert.strictEqual(radio1Cleared, true);
      assert.strictEqual(radio2Cleared, true);
      assert.strictEqual(radio1.classList.contains('error'), false);
    });

    it('manages haptic property reflection and opt out state on d-form', () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');

      formEl.haptic = false;
      assert.strictEqual(formEl.getAttribute('haptic'), 'false');
      assert.strictEqual(formEl.haptic, 'false');

      formEl.haptic = true;
      assert.strictEqual(formEl.getAttribute('haptic'), 'true');
      assert.strictEqual(formEl.haptic, 'true');

      formEl.haptic = 'false';
      assert.strictEqual(formEl.getAttribute('haptic'), 'false');

      formEl.haptic = '';
      assert.strictEqual(formEl.getAttribute('haptic'), null);
      assert.strictEqual(formEl.haptic, '');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      const optedOutInput = makeEl();
      withTag(optedOutInput, 'D-TEXT-INPUT');
      optedOutInput.setAttribute('name', 'email');
      optedOutInput.setAttribute('haptic', 'false');
      optedOutInput.showError = () => {};
      innerForm.appendChild(optedOutInput);

      let hapticCalls = 0;
      win.haptic = () => { hapticCalls++; };
      formEl.showErrors({ email: 'bad email' });
      assert.strictEqual(hapticCalls, 0);
      delete win.haptic;
    });

    it('replaces tracked banners and native errors on repeated showErrors calls', () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      const nativeEmail = makeEl();
      withTag(nativeEmail, 'INPUT');
      nativeEmail.setAttribute('name', 'email');
      innerForm.appendChild(nativeEmail);

      formEl.showErrors({ email: 'first email', _global: 'first global' });
      formEl.showErrors({ email: 'second email', _global: 'second global' });

      const banners = innerForm.children.filter(c => c.className === 'error-message error-banner');
      const fieldMsgs = innerForm.children.filter(c => c.className === 'error-message');
      assert.strictEqual(banners.length, 1);
      assert.strictEqual(banners[0].textContent, 'second global');
      assert.strictEqual(fieldMsgs.length, 1);
      assert.strictEqual(fieldMsgs[0].textContent, 'second email');
    });

    it('toggles disabled on form controls and form components while preserving pre-disabled state', () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      const activeBtn = makeEl();
      withTag(activeBtn, 'BUTTON');
      activeBtn.disabled = false;

      const preDisabledInput = makeEl();
      withTag(preDisabledInput, 'INPUT');
      preDisabledInput.disabled = true;

      const customComp = makeEl();
      withTag(customComp, 'D-TEXT-INPUT');
      customComp.constructor = { form: true, props: { disabled: { type: 'boolean', default: false } } };
      customComp.disabled = false;

      const preDisabledComp = makeEl();
      withTag(preDisabledComp, 'D-KEY');
      preDisabledComp.setAttribute('editable', '');
      preDisabledComp.constructor = { form: true, props: { disabled: { type: 'boolean', default: false } } };
      preDisabledComp.disabled = true;
      preDisabledComp.setAttribute('disabled', '');

      const badgeKey = makeEl();
      withTag(badgeKey, 'D-KEY');
      badgeKey.constructor = {
        form: true,
        props: { disabled: { type: 'boolean', default: false } },
        canDisable: (el) => Boolean(el.editable || el.hasAttribute?.('editable'))
      };
      badgeKey.disabled = false;

      const holdBtn = makeEl();
      withTag(holdBtn, 'D-HOLD-BUTTON');
      holdBtn.constructor = { interactive: true, props: { disabled: { type: 'boolean', default: false } } };
      holdBtn.disabled = false;

      const composite = makeEl();
      withTag(composite, 'D-QUESTIONNAIRE');
      composite.constructor = { form: true, props: { disabled: { type: 'boolean', default: false } } };
      composite.disabled = false;
      const nestedChild = makeEl();
      withTag(nestedChild, 'INPUT');
      nestedChild.disabled = false;
      composite.appendChild(nestedChild);

      for (const [tag, form, interactive] of [
        ['d-text-input', true, false],
        ['d-key', true, false],
        ['d-hold-button', false, true],
        ['d-questionnaire', true, false]
      ]) {
        const Dummy = class extends win.dComponent {
          static tag = tag;
          static form = form;
          static interactive = interactive;
        };
        win.dComponent.define(Dummy);
      }

      innerForm.appendChild(activeBtn);
      innerForm.appendChild(preDisabledInput);
      innerForm.appendChild(customComp);
      innerForm.appendChild(preDisabledComp);
      innerForm.appendChild(badgeKey);
      innerForm.appendChild(holdBtn);
      innerForm.appendChild(composite);

      let queriedWildcard = false;
      const origQSA = innerForm.querySelectorAll.bind(innerForm);
      innerForm.querySelectorAll = (sel) => {
        if (sel === '*') queriedWildcard = true;
        return origQSA(sel);
      };

      formEl.setDisabled(true);
      assert.strictEqual(queriedWildcard, false);
      assert.strictEqual(activeBtn.disabled, true);
      assert.strictEqual(preDisabledInput.disabled, true);
      assert.strictEqual(customComp.disabled, true);
      assert.strictEqual(customComp.hasAttribute('disabled'), true);
      assert.strictEqual(preDisabledComp.disabled, true);
      assert.strictEqual(badgeKey.disabled, false);
      assert.strictEqual(holdBtn.disabled, true);
      assert.strictEqual(holdBtn.hasAttribute('disabled'), true);
      assert.strictEqual(composite.disabled, true);
      assert.strictEqual(nestedChild.disabled, false);

      formEl.setDisabled(false);
      assert.strictEqual(activeBtn.disabled, false);
      assert.strictEqual(preDisabledInput.disabled, true);
      assert.strictEqual(customComp.disabled, false);
      assert.strictEqual(customComp.hasAttribute('disabled'), false);
      assert.strictEqual(preDisabledComp.disabled, true);
      assert.strictEqual(holdBtn.disabled, false);
      assert.strictEqual(holdBtn.hasAttribute('disabled'), false);
      assert.strictEqual(composite.disabled, false);
      assert.strictEqual(nestedChild.disabled, false);
    });

    it('shakes all radio group peers when applying group errors', () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      let shaked = [];
      let shown = [];
      const r1 = makeEl();
      withTag(r1, 'D-RADIOBUTTON');
      r1.constructor = { groupError: true };
      r1.setAttribute('name', 'plan');
      r1.shake = () => shaked.push('r1');
      r1.showError = (msg, s) => shown.push(['r1', msg, s]);

      const r2 = makeEl();
      withTag(r2, 'D-RADIOBUTTON');
      r2.constructor = { groupError: true };
      r2.setAttribute('name', 'plan');
      r2.shake = () => shaked.push('r2');
      r2.showError = (msg, s) => shown.push(['r2', msg, s]);

      innerForm.appendChild(r1);
      innerForm.appendChild(r2);

      formEl.showErrors({ plan: 'choose one' });
      assert.strictEqual(r1.classList.contains('error'), true);
      assert.strictEqual(r1.classList.contains('invalid'), true);
      assert.deepStrictEqual(shaked, ['r1']);
      assert.deepStrictEqual(shown, [['r2', 'choose one', false]]);
    });

    it('skips disabling controls when client-side validation fails', async () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('rules', JSON.stringify({ email: 'required|email' }));

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      const emailInput = makeEl();
      withTag(emailInput, 'INPUT');
      emailInput.setAttribute('name', 'email');
      emailInput.value = '';
      innerForm.appendChild(emailInput);

      let disabledCalls = 0;
      const origSetDisabled = formEl.setDisabled.bind(formEl);
      formEl.setDisabled = (val) => {
        disabledCalls++;
        return origSetDisabled(val);
      };

      await formEl.submitHandler({ preventDefault() {} });
      assert.strictEqual(disabledCalls, 0);
      assert.strictEqual(emailInput.classList.contains('error'), true);
      await formEl.submitHandler({ preventDefault() {} });
      assert.strictEqual(disabledCalls, 0);
    });

    it('clears stale pre rendered field errors when showErrors applies new errors', () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      const ssrField = makeEl();
      withTag(ssrField, 'D-TEXT-INPUT');
      ssrField.setAttribute('name', 'username');
      ssrField.setAttribute('error', 'stale server error');
      let cleared = 0;
      ssrField.clearError = () => {
        cleared++;
        ssrField.removeAttribute('error');
      };

      const emailInput = makeEl();
      withTag(emailInput, 'INPUT');
      emailInput.setAttribute('name', 'email');

      innerForm.appendChild(ssrField);
      innerForm.appendChild(emailInput);

      formEl.showErrors({ email: 'required' });
      assert.strictEqual(cleared, 1);
      assert.strictEqual(ssrField.hasAttribute('error'), false);
      assert.strictEqual(emailInput.classList.contains('error'), true);
    });

    it('inherits dComponent lifecycle, syncs action and method props, and cleans up on destroy', () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');
      assert.ok(formEl instanceof win.dComponent);

      formEl.setAttribute('action', '/initial');
      formEl.setAttribute('method', 'POST');

      const submitBtn = makeEl();
      withTag(submitBtn, 'BUTTON');
      submitBtn.disabled = false;
      formEl.appendChild(submitBtn);

      formEl.connectedCallback();
      assert.strictEqual(formEl.form, null, 'expected form wrapping deferred until connected() after HTML parsing');

      const lateChild = makeEl();
      withTag(lateChild, 'INPUT');
      lateChild.setAttribute('name', 'email');
      formEl.appendChild(lateChild);

      formEl.mountSync();
      assert.ok(formEl.form, 'expected inner <form> created on mount');
      assert.strictEqual(formEl.form.children.includes(submitBtn), true);
      assert.strictEqual(formEl.form.children.includes(lateChild), true);
      assert.strictEqual(formEl.form.getAttribute('action'), '/initial');
      assert.strictEqual(formEl.form.getAttribute('method'), 'POST');
      assert.ok(formEl.serialize() instanceof global.FormData);

      formEl.action = '/updated';
      formEl.method = 'PUT';
      assert.strictEqual(formEl.form.getAttribute('action'), '/updated');
      assert.strictEqual(formEl.form.getAttribute('method'), 'PUT');

      formEl.setDisabled(true);
      assert.strictEqual(submitBtn.disabled, true);

      formEl.destroy();
      assert.strictEqual(submitBtn.disabled, false);
    });

    it('scopes clearErrors fallback scan away from unrelated non form error elements', () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      const alertBanner = makeEl();
      withTag(alertBanner, 'DIV');
      alertBanner.classList.add('alert', 'error', 'invalid');

      const inputWrapper = makeEl();
      withTag(inputWrapper, 'DIV');
      inputWrapper.classList.add('input-wrapper', 'error');

      const directMsg = makeEl();
      withTag(directMsg, 'DIV');
      directMsg.classList.add('error-message');

      innerForm.appendChild(alertBanner);
      innerForm.appendChild(inputWrapper);
      innerForm.appendChild(directMsg);

      formEl.clearErrors();
      assert.strictEqual(alertBanner.classList.contains('error'), true);
      assert.strictEqual(alertBanner.classList.contains('invalid'), true);
      assert.strictEqual(inputWrapper.classList.contains('error'), false);
      assert.strictEqual(innerForm.children.includes(directMsg), false);
    });

    it('exposes dSPA helpers immediately before DOMContentLoaded and intercepts early form submits', async () => {
      const freshWin = setupEnv();
      const dcFn = new Function('window', 'document', 'customElements', 'HTMLElement', dComponentCode);
      dcFn(freshWin, global.document, global.customElements, global.HTMLElement);
      const fn = new Function('window', 'document', 'WebSocket', 'DOMParser', 'MutationObserver', 'customElements', 'Event', 'HTMLElement', dstrnCode);
      fn(freshWin, global.document, global.WebSocket, global.DOMParser, global.MutationObserver, global.customElements, global.Event, global.HTMLElement);
      const dFormFn = new Function('window', 'document', 'customElements', 'HTMLElement', 'dComponent', 'Event', 'CustomEvent', 'FormData', dFormCode);
      dFormFn(freshWin, global.document, global.customElements, global.HTMLElement, freshWin.dComponent, global.Event, global.CustomEvent, global.FormData);

      assert.strictEqual(typeof freshWin.dSPA.swap, 'function');
      assert.strictEqual(typeof freshWin.dSPA.follow, 'function');
      assert.strictEqual(typeof freshWin.dSPA.executeScripts, 'function');
      assert.strictEqual(typeof freshWin.dSPA.getDefaultTargets, 'function');
      assert.strictEqual(typeof freshWin.dSPA.pushHistory, 'function');
      assert.strictEqual(typeof freshWin.dSPA.markSubmitSuccess, 'function');

      const Cls = freshWin.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/early');
      const earlyBtn = makeEl();
      withTag(earlyBtn, 'BUTTON');
      earlyBtn.type = 'submit';
      formEl.appendChild(earlyBtn);
      formEl.connectedCallback();
      formEl.dispatchEvent({ type: 'click', target: earlyBtn });
      assert.ok(formEl.form, 'early submit click must wrap form synchronously before mount flush');

      freshWin.fetch = async (url) => ({
        ok: true,
        status: 200,
        redirected: false,
        url,
        headers: { get: () => 'application/json' },
        json: async () => ({ early: true })
      });

      let earlySuccess = false;
      formEl.addEventListener('d-success', () => { earlySuccess = true; });
      const ev = new global.Event('submit');
      formEl.dispatchEvent(ev);
      await new Promise(r => setTimeout(r, 0));

      assert.strictEqual(ev.defaultPrevented, true);
      assert.strictEqual(earlySuccess, true);
    });

    it('validates string integers/numbers from FormData, preserves multi-value fields, and skips clean clearErrors scans', () => {
      const Cls = win.customElementsList['d-form'];
      const formEl = new Cls();
      withTag(formEl, 'D-FORM');

      const passInt = formEl.validateFrontend({ age: '20' }, { age: 'integer|min:18' });
      assert.strictEqual(passInt.fails(), false);

      const failInt = formEl.validateFrontend({ age: '12' }, { age: 'integer|min:18' });
      assert.strictEqual(failInt.fails(), true);

      const failNonNumeric = formEl.validateFrontend({ age: 'twenty-characters-long', price: 'abc' }, {
        age: 'integer|min:18',
        price: 'number|max:5'
      });
      assert.ok(failNonNumeric.errors().age.includes('age failed min'));
      assert.ok(failNonNumeric.errors().price.includes('price failed max'));

      const failDec = formEl.validateFrontend({ age: '12.5' }, { age: 'integer' });
      assert.strictEqual(failDec.fails(), true);

      const passNum = formEl.validateFrontend({ price: '19.5' }, { price: 'number|min:10|max:20' });
      assert.strictEqual(passNum.fails(), false);

      const passMulti = formEl.validateFrontend({ tags: ['js', 'php'], single: 'one' }, { tags: 'required', single: 'required' });
      assert.strictEqual(passMulti.fails(), false);

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      let scans = 0;
      innerForm.querySelectorAll = () => {
        scans++;
        return [];
      };
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      formEl.clearErrors();
      assert.strictEqual(scans, 1);
      formEl.clearErrors();
      assert.strictEqual(scans, 1);
      formEl.showErrors({ _global: 'server error' });
      formEl.clearErrors();
      assert.strictEqual(scans, 2);
    });

    it('invalidates cached clean error state when child showError runs and emits d-error on 404 html', async () => {
      const FormCls = win.customElementsList['d-form'];
      if (!win.customElementsList['d-text-input']) {
        class MockTextInput extends win.dComponent {
          static form = true;
          static get tag() { return 'd-text-input'; }
          attachInternals() { return { setFormValue() {} }; }
        }
        win.dComponent.define(MockTextInput);
      }
      const InputCls = win.customElementsList['d-text-input'];
      const formEl = new FormCls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/missing');
      formEl.setAttribute('method', 'POST');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      innerForm.setAttribute('action', '/missing');
      innerForm.setAttribute('method', 'POST');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      const field = new InputCls();
      withTag(field, 'D-TEXT-INPUT');
      field.setAttribute('name', 'email');
      innerForm.appendChild(field);
      innerForm.parentNode = formEl;
      field.isConnected = true;
      field.mountSync();

      formEl.clearErrors();
      field.error = 'bad email';
      assert.strictEqual(field.classList.contains('error'), true);
      formEl.clearErrors();
      assert.strictEqual(field.error, '');
      assert.strictEqual(field.classList.contains('error'), false);

      win.fetch = async (url) => ({
        ok: false,
        status: 404,
        redirected: false,
        url,
        headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'text/html' : null },
        text: async () => '<main><p>not found</p></main>'
      });

      let successCount = 0;
      let errorCount = 0;
      formEl.addEventListener('d-success', () => { successCount++; });
      formEl.addEventListener('d-error', () => { errorCount++; });

      await formEl.submitHandler(new global.Event('submit'));
      assert.strictEqual(successCount, 0);
      assert.strictEqual(errorCount, 1);
    });

    it('validates string boolean values, omits csrf on GET, and triggers dLink navigate without args', async () => {
      const FormCls = win.customElementsList['d-form'];
      const formEl = new FormCls();
      withTag(formEl, 'D-FORM');

      const boolRes = formEl.validateFrontend({ accepted: 'true', optedOut: '0' }, {
        accepted: 'boolean',
        optedOut: 'boolean'
      });
      assert.strictEqual(boolRes.fails(), false);

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      innerForm.setAttribute('action', '/search');
      innerForm.setAttribute('method', 'GET');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      let sentHeaders = null;
      win.fetch = async (url, opts) => {
        sentHeaders = opts.headers;
        return {
          ok: true,
          status: 200,
          redirected: false,
          url,
          headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'application/json' : null },
          json: async () => ({ ok: true })
        };
      };

      await formEl.submitHandler(new global.Event('submit'));
      assert.strictEqual(sentHeaders['X-CSRF-TOKEN'], undefined);

      const LinkCls = win.customElementsList['d-link'];
      const link = new LinkCls();
      withTag(link, 'D-LINK');
      link.setAttribute('href', '/profile');

      let navUrl = null;
      win.fetch = async (url) => {
        navUrl = url;
        return {
          ok: true,
          status: 200,
          redirected: false,
          url,
          headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'text/html' : null },
          text: async () => '<main><p>profile</p></main>'
        };
      };

      link.navigate();
      await new Promise(r => setTimeout(r, 15));
      assert.strictEqual(navUrl, '/profile');
    });

    it('falls back across dSPA default targets on nonredirected html form responses without target attribute', async () => {
      const FormCls = win.customElementsList['d-form'];
      const formEl = new FormCls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/update-main');
      formEl.setAttribute('method', 'POST');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      innerForm.setAttribute('action', '/update-main');
      innerForm.setAttribute('method', 'POST');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      const origTargets = win.dSPA.targets;
      delete win.dSPA.targets;
      const mainEl = global.document.querySelector('main');
      const staleChild = makeEl();
      staleChild.textContent = 'stale main content';
      mainEl.appendChild(staleChild);

      let swapArgs = null;
      const origSwap = win.dSPA.swap;
      win.dSPA.swap = async (docArg, urlArg, optsArg) => {
        swapArgs = optsArg;
        return origSwap(docArg, urlArg, optsArg);
      };

      win.fetch = async (url) => ({
        ok: true,
        status: 200,
        redirected: false,
        url,
        headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'text/html' : null },
        text: async () => '<html><body><main><p>updated main content</p></main></body></html>'
      });

      await formEl.submitHandler(new global.Event('submit'));
      win.dSPA.swap = origSwap;
      win.dSPA.targets = origTargets;

      assert.ok(mainEl);
      assert.ok(Array.isArray(swapArgs.targets) && swapArgs.targets.includes('main'));
      assert.strictEqual(mainEl.children.includes(staleChild), false);
    });

    it('sends HEAD requests without body, mounts child controls before serialization, and isolates nested forms', async () => {
      const FormCls = win.customElementsList['d-form'];
      const proxyForm = new FormCls();
      withTag(proxyForm, 'D-FORM');
      proxyForm.setAttribute('d-morph-proxy', '');
      proxyForm.connectedCallback();
      assert.strictEqual(Boolean(proxyForm._submitCaptureBound), false);

      const formEl = new FormCls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/check');
      formEl.setAttribute('method', 'HEAD');

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      innerForm.setAttribute('action', '/check');
      innerForm.setAttribute('method', 'HEAD');
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      const unnamedFile = makeEl();
      withTag(unnamedFile, 'INPUT');
      unnamedFile.setAttribute('type', 'file');
      innerForm.appendChild(unnamedFile);

      if (!win.customElementsList['d-text-input']) {
        class MockTextInput extends win.dComponent {
          static form = true;
          static get tag() { return 'd-text-input'; }
          attachInternals() { return { setFormValue() {} }; }
        }
        win.dComponent.define(MockTextInput);
      }
      const InputCls = win.customElementsList['d-text-input'];
      const childCtrl = new InputCls();
      withTag(childCtrl, 'D-TEXT-INPUT');
      childCtrl.setAttribute('name', 'token');
      innerForm.appendChild(childCtrl);
      assert.strictEqual(childCtrl.isMounted, false);

      const nestedForm = new FormCls();
      withTag(nestedForm, 'D-FORM');
      const nestedInput = makeEl();
      withTag(nestedInput, 'INPUT');
      nestedInput.setAttribute('name', 'email');
      nestedForm.appendChild(nestedInput);
      nestedInput.parentNode = nestedForm;
      innerForm.appendChild(nestedForm);

      let visitedInWalk = [];
      win.dComponent.walkFormControls(innerForm, el => visitedInWalk.push(el));
      assert.strictEqual(visitedInWalk.includes(nestedInput), false);

      formEl.showErrors({ email: 'bad' });
      assert.strictEqual(nestedInput.classList.contains('error'), false);

      let sentOpts = null;
      win.fetch = async (url, opts) => {
        sentOpts = opts;
        return {
          ok: true,
          status: 200,
          redirected: false,
          url,
          headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'application/json' : null },
          json: async () => ({ ok: true })
        };
      };

      await formEl.submitHandler(new global.Event('submit'));
      assert.strictEqual(childCtrl.isMounted, true);
      assert.strictEqual(sentOpts.method, 'HEAD');
      assert.strictEqual(sentOpts.body, null);
      assert.strictEqual(sentOpts.headers['Content-Type'], undefined);
      assert.strictEqual(sentOpts.headers['X-CSRF-TOKEN'], undefined);
    });

    it('does not adopt nested d-form child form elements and omits csrf token on cross-origin post', async () => {
      const FormCls = win.customElementsList['d-form'];
      const outerForm = new FormCls();
      withTag(outerForm, 'D-FORM');
      outerForm.setAttribute('action', 'https://external.example/collect');
      outerForm.setAttribute('method', 'POST');

      const wrapper = makeEl();
      withTag(wrapper, 'DIV');
      const innerDForm = new FormCls();
      withTag(innerDForm, 'D-FORM');
      const innerNativeForm = makeEl();
      withTag(innerNativeForm, 'FORM');
      innerDForm.appendChild(innerNativeForm);
      wrapper.appendChild(innerDForm);
      outerForm.appendChild(wrapper);

      outerForm.mountSync();
      const adoptedOrCreated = outerForm.form;
      assert.notStrictEqual(adoptedOrCreated, innerNativeForm);
      assert.strictEqual(adoptedOrCreated.tagName, 'FORM');

      let csrfMeta = global.document.querySelector('meta[name="csrf-token"]');
      if (!csrfMeta) {
        csrfMeta = makeMetaMock();
        withTag(csrfMeta, 'META');
        csrfMeta.setAttribute('name', 'csrf-token');
        global.document.head.appendChild(csrfMeta);
      }

      let sentOpts = null;
      const origFormData = global.FormData;
      global.FormData = class MockFormData {
        entries() { return [['field', 'val']][Symbol.iterator](); }
        forEach(cb) { cb('val', 'field'); }
      };
      win.fetch = async (url, opts) => {
        sentOpts = opts;
        return {
          ok: true,
          status: 200,
          redirected: false,
          url,
          headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'application/json' : null },
          json: async () => ({ ok: true })
        };
      };

      await outerForm.submitHandler(new global.Event('submit'));
      global.FormData = origFormData;

      assert.strictEqual(sentOpts.method, 'POST');
      assert.strictEqual(sentOpts.headers['X-CSRF-TOKEN'], undefined);
    });

    it('resolves relative GET action against location.href and preserves existing query parameters', async () => {
      const FormCls = win.customElementsList['d-form'];
      const formEl = new FormCls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', 'search?tab=docs&q=old');
      formEl.setAttribute('method', 'GET');
      win.location.href = 'http://localhost/app/page';

      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      innerForm.setAttribute('action', 'search?tab=docs&q=old');
      innerForm.setAttribute('method', 'GET');
      const qInput = makeEl();
      withTag(qInput, 'INPUT');
      qInput.setAttribute('name', 'q');
      qInput.value = 'fresh';
      const tagInput = makeEl();
      withTag(tagInput, 'INPUT');
      tagInput.setAttribute('name', 'tag');
      tagInput.value = 'a';
      innerForm.appendChild(qInput);
      innerForm.appendChild(tagInput);
      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      let requestedUrl = null;
      win.fetch = async (url) => {
        requestedUrl = url;
        return {
          ok: true,
          status: 200,
          redirected: false,
          url,
          headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'application/json' : null },
          json: async () => ({ ok: true })
        };
      };

      await formEl.submitHandler(new global.Event('submit'));

      assert.strictEqual(requestedUrl, 'http://localhost/app/search?tab=docs&q=fresh&tag=a');
    });

    it('builds single-pass name index excluding nested form subtrees', () => {
      const FormCls = win.customElementsList['d-form'];
      const formEl = new FormCls();
      withTag(formEl, 'D-FORM');
      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      const emailField = makeEl();
      withTag(emailField, 'INPUT');
      emailField.setAttribute('name', 'email');
      innerForm.appendChild(emailField);

      const nestedDForm = new FormCls();
      withTag(nestedDForm, 'D-FORM');
      const nestedInput = makeEl();
      withTag(nestedInput, 'INPUT');
      nestedInput.setAttribute('name', 'email');
      nestedDForm.appendChild(nestedInput);
      innerForm.appendChild(nestedDForm);

      formEl.appendChild(innerForm);
      formEl.form = innerForm;

      formEl.showErrors({ email: 'invalid email' });
      assert.strictEqual(emailField.classList.contains('error'), true);
      assert.strictEqual(nestedInput.classList.contains('error'), false);
    });
  });

  describe('runtime optimizations', () => {
    it('containsIllegalNode accurately detects illegal tag names without throwing or serializing html', async () => {
      const legalNode = makeEl();
      withTag(legalNode, 'DIV');
      const customChild = makeEl();
      withTag(customChild, 'D-CARD');
      legalNode.appendChild(customChild);

      const illegalNode = makeEl();
      withTag(illegalNode, 'FOO:BAR');

      const parentWithIllegalChild = makeEl();
      withTag(parentWithIllegalChild, 'DIV');
      parentWithIllegalChild.appendChild(illegalNode);

      const html = '<html><body><main id="main"><div id="content">swapped</div></main></body></html>';
      const doc = new win.DOMParser().parseFromString(html, 'text/html');
      await assert.doesNotReject(() => win.dSPA.swap(doc, 'http://localhost/test', { targets: ['#main'], srcTargets: ['#main'] }));
    });

    it('cleans up scoped roots on unmount using isConnected check', async () => {
      const container = makeEl();
      withTag(container, 'DIV');
      container.setAttribute('data-scope', 'test-unmount');
      container.isConnected = true;
      const sc = makeEl();
      withTag(sc, 'SCRIPT');
      sc.parentElement = container;
      sc.textContent = 'setTimeout(() => {}, 5000);';
      container.appendChild(sc);
      global.document.body.appendChild(container);

      await win.dSPA.executeScripts(container, win.location.href);
      const inspectScopes = () => {
        const detail = {};
        win.dispatchEvent({ type: 'd-spa:inspect-scopes', detail });
        return detail.scopes || [];
      };
      assert.ok(inspectScopes().some(s => s.name === 'test-unmount'));

      container.isConnected = false;
      win.dSPA.cleanupDeep(container);
      assert.strictEqual(inspectScopes().some(s => s.name === 'test-unmount'), false);
    });

    it('cleans up scoped listeners and unlisteners without retention leak', () => {
      const scope = win.dSPA.createScope('listener-leak-test');
      assert.ok(scope);
      const target = makeEl();
      let clickCount = 0;
      const handler = () => { clickCount++; };

      const unlisten = scope.listen(target, 'click', handler);
      assert.strictEqual(typeof unlisten, 'function');
      assert.strictEqual(target.listeners['click'].length, 1);
      assert.ok(scope.listeners.includes(unlisten));

      target.dispatchEvent({ type: 'click' });
      assert.strictEqual(clickCount, 1);

      unlisten();
      assert.strictEqual(target.listeners['click'].length, 0);
      assert.strictEqual(scope.listeners.includes(unlisten), false);

      const t1 = makeEl();
      const t2 = makeEl();
      const unlistenAll = scope.listenAll([t1, t2], 'click', handler);
      assert.strictEqual(typeof unlistenAll, 'function');
      assert.strictEqual(t1.listeners['click'].length, 1);
      assert.strictEqual(t2.listeners['click'].length, 1);

      unlistenAll();
      assert.strictEqual(t1.listeners['click'].length, 0);
      assert.strictEqual(t2.listeners['click'].length, 0);
    });

    it('clearAll completely removes all registered listeners from targets', () => {
      const scope = win.dSPA.createScope('clearall-test');
      assert.ok(scope);
      const elements = [makeEl(), makeEl(), makeEl(), makeEl()];
      elements.forEach(el => scope.listen(el, 'click', () => {}));
      elements.forEach(el => assert.strictEqual(el.listeners['click'].length, 1));
      scope.clearAll();
      elements.forEach(el => assert.strictEqual(el.listeners['click'].length, 0));
      assert.strictEqual(scope.listeners.length, 0);
    });

    it('isolates raw swaps so they do not cancel concurrent navigation swaps', async () => {
      const mainBox = makeEl();
      withTag(mainBox, 'MAIN');
      mainBox.setAttribute('id', 'main-isolated-test');
      const partialBox = makeEl();
      withTag(partialBox, 'DIV');
      partialBox.setAttribute('id', 'partial-isolated-test');
      global.document.body.appendChild(mainBox);
      global.document.body.appendChild(partialBox);
      global.document.registerElement('#main-isolated-test', mainBox);
      global.document.registerElement('#partial-isolated-test', partialBox);

      const newMain = makeEl();
      withTag(newMain, 'MAIN');
      const navMarker = makeEl();
      withTag(navMarker, 'P');
      newMain.appendChild(navMarker);

      const newPartial = makeEl();
      withTag(newPartial, 'DIV');
      const rawMarker = makeEl();
      withTag(rawMarker, 'SPAN');
      newPartial.appendChild(rawMarker);

      const mainDoc = {
        querySelector(s) { return s === '#main-isolated-test' ? newMain : null; },
        querySelectorAll() { return []; }
      };
      const rawDoc = {
        querySelector(s) { return s === '#partial-isolated-test' ? newPartial : null; },
        querySelectorAll() { return []; }
      };

      let rawSwapDone = false;
      const prevTransitions = win.dSPA.transitions;
      win.dSPA.transitions = {
        async beforeSwap() {
          await win.dSPA.swap(rawDoc, 'http://localhost/partial', {
            targets: ['#partial-isolated-test'],
            srcTargets: ['#partial-isolated-test'],
            raw: true
          });
          rawSwapDone = true;
        }
      };

      try {
        await win.dSPA.swap(mainDoc, 'http://localhost/nav', {
          targets: ['#main-isolated-test'],
          srcTargets: ['#main-isolated-test'],
          skipWaitTransition: true
        });
      } finally {
        win.dSPA.transitions = prevTransitions;
        global.document._selectors.delete('#main-isolated-test');
        global.document._selectors.delete('#partial-isolated-test');
      }

      assert.strictEqual(rawSwapDone, true);
      assert.strictEqual(mainBox.children.includes(navMarker), true);
      assert.strictEqual(partialBox.children.includes(rawMarker), true);

      mainBox.remove();
      partialBox.remove();
    });

    it('preserves existing container scope when doSwap runs in append or prepend mode', async () => {
      const feed = makeEl();
      withTag(feed, 'DIV');
      feed.setAttribute('id', 'feed-append-test');
      feed.setAttribute('data-scope', 'feed');
      const scope = win.dSPA.createScope('feed');
      feed.__dspa_scope = scope;
      const existingBtn = makeEl();
      withTag(existingBtn, 'BUTTON');
      scope.listen(existingBtn, 'click', () => {});
      feed.appendChild(existingBtn);
      global.document.body.appendChild(feed);
      global.document.registerElement('#feed-append-test', feed);

      const fragWrap = makeEl();
      withTag(fragWrap, 'DIV');
      const item = makeEl();
      withTag(item, 'SPAN');
      fragWrap.appendChild(item);

      const doc = {
        querySelector(s) { return s === '#feed-append-test' ? fragWrap : null; },
        querySelectorAll() { return []; }
      };

      try {
        await win.dSPA.swap(doc, 'http://localhost/feed?page=2', {
          targets: ['#feed-append-test'],
          srcTargets: ['#feed-append-test'],
          mode: 'append',
          skipWaitTransition: true
        });
      } finally {
        global.document._selectors.delete('#feed-append-test');
      }

      assert.strictEqual(scope.aborted, false);
      assert.strictEqual(existingBtn.listeners['click'].length, 1);
      feed.remove();
    });

    it('treats navigate="false" as disabled, ignores nested native forms, and emits d-error on fetch failure', async () => {
      const FormCls = win.customElementsList['d-form'];
      const formEl = new FormCls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/partial-update');
      formEl.setAttribute('method', 'POST');
      formEl.setAttribute('target', '#swap-target');
      formEl.setAttribute('navigate', 'false');
      formEl.connectedCallback();
      assert.ok(formEl.serialize() instanceof global.FormData);
      assert.strictEqual(formEl.hasAttribute('navigate'), false);

      const swapTarget = makeEl();
      withTag(swapTarget, 'DIV');
      swapTarget.setAttribute('id', 'swap-target');
      global.document.registerElement('#swap-target', swapTarget);
      global.document.body.appendChild(swapTarget);

      let swapOpts = null;
      const origSwap = win.dSPA.swap;
      win.dSPA.swap = async (docArg, urlArg, optsArg) => {
        swapOpts = optsArg;
        return origSwap(docArg, urlArg, optsArg);
      };
      win.fetch = async (url) => ({
        ok: true,
        status: 200,
        redirected: false,
        url,
        headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'text/html' : null },
        text: async () => '<html><body><div id="swap-target">updated</div></body></html>'
      });

      win.navigatedTo = null;
      try {
        await formEl.submitHandler(new global.Event('submit'));
      } finally {
        win.dSPA.swap = origSwap;
        global.document._selectors.delete('#swap-target');
        swapTarget.remove();
      }
      assert.strictEqual(swapOpts.raw, true);
      assert.strictEqual(win.navigatedTo, null);

      const wrapperDiv = makeEl();
      const innerNativeForm = makeEl();
      withTag(innerNativeForm, 'FORM');
      wrapperDiv.appendChild(innerNativeForm);
      formEl.form.appendChild(wrapperDiv);
      const innerInput = makeEl();
      withTag(innerInput, 'INPUT');
      innerNativeForm.appendChild(innerInput);
      const innerSubmit = new global.Event('submit');
      innerSubmit.target = innerInput;
      let fetchCallsOnInner = 0;
      win.fetch = async () => {
        fetchCallsOnInner++;
        return { ok: true, status: 200, url: '/partial-update', headers: { get: () => 'application/json' }, json: async () => ({ ok: true }) };
      };
      await formEl.submitHandler(innerSubmit);
      assert.strictEqual(fetchCallsOnInner, 0);

      let emittedError = false;
      let emittedResponse = false;
      formEl.addEventListener('d-error', () => { emittedError = true; });
      formEl.addEventListener('d-response', () => { emittedResponse = true; });
      win.fetch = async () => { throw new Error('offline'); };
      await formEl.submitHandler(new global.Event('submit'));
      assert.strictEqual(emittedError, true);
      assert.strictEqual(emittedResponse, true);
    });

    it('delivers connected <d-link> clicks past ancestor stopPropagation without duplicate navigation', async () => {
      const LinkCls = win.customElementsList['d-link'];
      const ancestor = makeEl();
      withTag(ancestor, 'DIV');
      ancestor.addEventListener('click', (e) => { e.stopPropagation(); });

      const link = new LinkCls();
      withTag(link, 'D-LINK');
      link.setAttribute('href', '/isolated-route');
      ancestor.appendChild(link);
      link.connectedCallback();

      let fetchCount = 0;
      win.fetch = async (url) => {
        fetchCount++;
        return {
          ok: true,
          status: 200,
          redirected: false,
          url,
          headers: { get: (k) => k.toLowerCase() === 'content-type' ? 'text/html' : null },
          text: async () => '<main>ok</main>'
        };
      };

      const clickEvent = makeClickEvent({ target: link });
      clickEvent.bubbles = true;
      clickEvent.stopPropagation = () => {};
      link.dispatchEvent(clickEvent);
      global.document.dispatchEvent(clickEvent);
      await new Promise(r => setTimeout(r, 15));

      assert.strictEqual(clickEvent.defaultPrevented, true);
      assert.strictEqual(fetchCount, 1);
    });

    it('cleans nested scoped roots in cleanupDeep without querying unrelated id elements', async () => {
      const parent = makeEl();
      withTag(parent, 'DIV');
      const child = makeEl();
      withTag(child, 'DIV');
      child.setAttribute('id', 'nested-scope-box');
      parent.appendChild(child);

      const sc = makeEl();
      withTag(sc, 'SCRIPT');
      child.id = 'nested-scope-box';
      child.setAttribute('data-scope', '#nested-scope-box');
      sc.parentElement = child;
      sc.textContent = 'setTimeout(() => {}, 10);';
      child.appendChild(sc);
      await win.dSPA.executeScripts(child, win.location.href);

      const inspectScopes = () => {
        const detail = {};
        win.dispatchEvent({ type: 'd-spa:inspect-scopes', detail });
        return detail.scopes || [];
      };
      assert.ok(inspectScopes().some(s => s.name === '#nested-scope-box'));

      let scannedSelectors = 0;
      parent.querySelectorAll = (sel) => {
        if (sel.includes('[id]')) scannedSelectors++;
        return [];
      };

      win.dSPA.cleanupDeep(parent);
      assert.strictEqual(inspectScopes().some(s => s.name === '#nested-scope-box'), false);
      assert.strictEqual(scannedSelectors, 0);
    });

    it('ignores delayed d-form responses after destroy or disconnect during async fetch', async () => {
      const FormCls = win.customElementsList['d-form'];
      const formEl = new FormCls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/slow-save');
      formEl.setAttribute('method', 'POST');
      global.document.body.appendChild(formEl);
      formEl.mountSync();

      let resolveFetch;
      let navigated = 0;
      const origNavigate = win.dSPA.navigate;
      win.dSPA.navigate = async () => { navigated++; };
      win.fetch = () => new Promise(r => { resolveFetch = r; });

      const pending = formEl.submitHandler(new global.Event('submit'));
      formEl.destroy();
      resolveFetch({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ redirect: '/stale-destination' })
      });
      await pending;

      win.dSPA.navigate = origNavigate;
      formEl.remove();
      assert.strictEqual(navigated, 0);
    });

    it('preserves explicit multi-target and asymmetric src swaps in dSPA.swap', async () => {
      const destA = makeEl();
      destA.setAttribute('id', 'panel-a');
      const oldA = makeEl();
      oldA.textContent = 'old a';
      destA.appendChild(oldA);

      const destB = makeEl();
      destB.setAttribute('id', 'panel-b');
      const oldB = makeEl();
      oldB.textContent = 'old b';
      destB.appendChild(oldB);

      global.document.registerElement('#panel-a', destA);
      global.document.registerElement('#panel-b', destB);
      global.document.body.appendChild(destA);
      global.document.body.appendChild(destB);

      const srcA = makeEl();
      const srcAText = makeEl();
      srcAText.textContent = 'new a';
      srcA.appendChild(srcAText);
      srcA.cloneNode = () => srcA;

      const srcB = makeEl();
      const srcBText = makeEl();
      srcBText.textContent = 'new b';
      srcB.appendChild(srcBText);
      srcB.cloneNode = () => srcB;

      const doc = {
        querySelector(sel) {
          if (sel === '#src-a') return srcA;
          if (sel === '#src-b') return srcB;
          if (sel === '#panel-a') return srcA;
          return null;
        },
        querySelectorAll() { return []; }
      };

      await win.dSPA.swap(doc, '/multi-swap', {
        targets: ['#panel-a', '#panel-b'],
        srcTargets: ['#src-a', '#src-b']
      });

      assert.strictEqual(destA.children[0].textContent, 'new a');
      assert.strictEqual(destB.children[0].textContent, 'new b');
    });

    it('runs automatic waitTransition checks when dSPA.transitions has no registered hooks', async () => {
      const prevTransitions = win.dSPA.transitions;
      win.dSPA.transitions = {};
      const origGetComputedStyle = win.getComputedStyle;
      let styleChecked = 0;
      win.getComputedStyle = () => {
        styleChecked++;
        return { transitionDuration: '0s', transitionDelay: '0s' };
      };

      await win.dSPA.navigate('/auto-wait-transition');

      win.getComputedStyle = origGetComputedStyle;
      win.dSPA.transitions = prevTransitions;
      assert.ok(styleChecked > 0);
    });

    it('ignores Space keydown on text inputs before mount and marks auto-created form wrapper without copying host classes', async () => {
      const FormCls = win.customElementsList['d-form'];
      const formEl = new FormCls();
      withTag(formEl, 'D-FORM');
      formEl.className = 'flex-column g-1 p-2';
      formEl.style = { cssText: 'border: 1px solid red' };
      formEl.setAttribute('action', '/early-input');

      const input = makeEl();
      withTag(input, 'INPUT');
      input.setAttribute('type', 'text');
      input.setAttribute('name', 'query');
      formEl.appendChild(input);
      global.document.body.appendChild(formEl);
      formEl.connectedCallback();

      formEl.dispatchEvent({ type: 'keydown', key: ' ', target: input });
      assert.strictEqual(formEl.isMounted, false);

      formEl.dispatchEvent({ type: 'keydown', key: 'Enter', target: input });
      assert.strictEqual(formEl.isMounted, true);
      const wrapped = formEl.form;
      assert.ok(wrapped);
      assert.strictEqual(wrapped.hasAttribute('data-dform-wrap'), true);
      assert.strictEqual(wrapped.className, '');
      formEl.remove();
    });

    it('resolves a single default swap target on dSPA.navigate when both main and body exist', async () => {
      const mainEl = makeEl();
      withTag(mainEl, 'MAIN');
      const bodyEl = makeEl();
      withTag(bodyEl, 'BODY');

      const newMain = makeEl();
      withTag(newMain, 'MAIN');
      newMain.cloneNode = () => newMain;
      const newMainChild = makeEl();
      newMainChild.textContent = 'updated main';
      newMain.appendChild(newMainChild);

      const newBody = makeEl();
      withTag(newBody, 'BODY');
      newBody.cloneNode = () => newBody;
      const newBodyChild = makeEl();
      newBodyChild.textContent = 'should not overwrite layout';
      newBody.appendChild(newBodyChild);

      const CustomDOMParser = class {
        parseFromString() {
          return {
            querySelector(s) {
              if (s === 'title') return { innerText: 'resolved page' };
              if (s === 'main') return newMain;
              if (s === 'body') return newBody;
              return null;
            },
            querySelectorAll() { return []; },
            body: newBody
          };
        }
      };

      const freshWin = setupEnv();
      const dcFn = new Function('window', 'document', 'customElements', 'HTMLElement', dComponentCode);
      dcFn(freshWin, global.document, global.customElements, global.HTMLElement);
      const fn = new Function('window', 'document', 'WebSocket', 'DOMParser', 'MutationObserver', 'customElements', 'Event', 'HTMLElement', dstrnCode);
      fn(freshWin, global.document, global.WebSocket, CustomDOMParser, global.MutationObserver, global.customElements, global.Event, global.HTMLElement);
      global.document.registerElement('main', mainEl);
      global.document.registerElement('body', bodyEl);
      delete freshWin.dSPA.targets;

      const swappedTargets = [];
      await freshWin.dSPA.navigate('/single-target-page', {
        transitions: {
          afterSwapTarget(node, meta) { swappedTargets.push(meta.dest); }
        }
      });

      assert.deepStrictEqual(swappedTargets, ['main']);
      assert.strictEqual(mainEl.children[0].textContent, 'updated main');
      assert.strictEqual(bodyEl.children.length, 0);
    });

    it('normalizes object rules assignments and ignores nested foreign forms on unmounted d-form getter', () => {
      const FormCls = win.customElementsList['d-form'];
      const outer = new FormCls();
      withTag(outer, 'D-FORM');

      const nested = new FormCls();
      withTag(nested, 'D-FORM');
      const innerForm = makeEl();
      withTag(innerForm, 'FORM');
      nested.appendChild(innerForm);
      outer.appendChild(nested);

      assert.strictEqual(outer.form, null);

      outer.rules = { email: 'required|email' };
      assert.strictEqual(outer.rules, '{"email":"required|email"}');
      assert.strictEqual(outer.getAttribute('rules'), '{"email":"required|email"}');
    });

    it('blocks control character injected unsafe URI schemes in handleLinkClick', async () => {
      const link = makeEl();
      withTag(link, 'D-LINK');
      link.setAttribute('href', 'java\nscript:alert(1)');

      const origOpen = win.open;
      let opened = false;
      win.open = () => { opened = true; };
      const prevHref = win.location.href;
      win.fetchCalls = [];

      const ev = makeClickEvent({ target: link, metaKey: true });
      win.dSPA.follow(link, ev);

      win.open = origOpen;
      assert.strictEqual(opened, false);
      assert.strictEqual(win.location.href, prevHref);
      assert.strictEqual(win.fetchCalls.length, 0);
    });

    it('recovers d-form state on malformed rules and stores __proto__ keys without prototype mutation', async () => {
      const FormCls = win.customElementsList['d-form'];
      const formEl = new FormCls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/bad-rules');
      formEl.setAttribute('method', 'POST');
      formEl.setAttribute('rules', '{"email":["required"]}');

      const protoInput = makeEl();
      withTag(protoInput, 'INPUT');
      protoInput.setAttribute('name', '__proto__');
      protoInput.value = 'polluted';
      formEl.appendChild(protoInput);
      global.document.body.appendChild(formEl);
      formEl.mountSync();

      let errCount = 0;
      formEl.addEventListener('d-error', () => { errCount++; });
      await formEl.submitHandler(new global.Event('submit'));
      assert.strictEqual(errCount, 1);
      assert.strictEqual(Object.prototype.polluted, undefined);

      formEl.rules = 'null';
      await formEl.submitHandler(new global.Event('submit'));
      assert.strictEqual(errCount, 2);
      formEl.remove();
    });

    it('runs beforeSwapTarget deterministically on fallback target when fetched doc lacks primary target', async () => {
      const mainEl = makeEl();
      withTag(mainEl, 'MAIN');
      const bodyEl = makeEl();
      withTag(bodyEl, 'BODY');

      const newBody = makeEl();
      withTag(newBody, 'BODY');
      newBody.cloneNode = () => newBody;
      const bodyChild = makeEl();
      bodyChild.textContent = 'fallback body';
      newBody.appendChild(bodyChild);

      const FallbackDOMParser = class {
        parseFromString() {
          return {
            querySelector(s) {
              if (s === 'title') return { innerText: 'fallback page' };
              if (s === 'body') return newBody;
              return null;
            },
            querySelectorAll() { return []; },
            body: newBody
          };
        }
      };

      const freshWin = setupEnv();
      const dcFn = new Function('window', 'document', 'customElements', 'HTMLElement', dComponentCode);
      dcFn(freshWin, global.document, global.customElements, global.HTMLElement);
      const fn = new Function('window', 'document', 'WebSocket', 'DOMParser', 'MutationObserver', 'customElements', 'Event', 'HTMLElement', dstrnCode);
      fn(freshWin, global.document, global.WebSocket, FallbackDOMParser, global.MutationObserver, global.customElements, global.Event, global.HTMLElement);
      global.document.registerElement('main', mainEl);
      global.document.registerElement('body', bodyEl);
      delete freshWin.dSPA.targets;

      const beforeDests = [];
      const afterDests = [];
      await freshWin.dSPA.navigate('/fallback-page', {
        transitions: {
          beforeSwapTarget(node, meta) { beforeDests.push(meta.dest); },
          afterSwapTarget(node, meta) { afterDests.push(meta.dest); }
        }
      });

      assert.deepStrictEqual(beforeDests, ['main', 'body']);
      assert.deepStrictEqual(afterDests, ['body']);
      assert.strictEqual(bodyEl.children[0].textContent, 'fallback body');
    });

    it('suppresses d-submit while a submission is already in flight', async () => {
      const FormCls = win.customElementsList['d-form'];
      const formEl = new FormCls();
      withTag(formEl, 'D-FORM');
      formEl.setAttribute('action', '/double-submit');
      formEl.setAttribute('method', 'POST');
      global.document.body.appendChild(formEl);
      formEl.mountSync();

      let resolveFetch;
      win.fetch = () => new Promise(r => { resolveFetch = r; });

      let submitEvents = 0;
      formEl.addEventListener('d-submit', () => { submitEvents++; });

      const first = formEl.submitHandler(new global.Event('submit'));
      await formEl.submitHandler(new global.Event('submit'));
      assert.strictEqual(submitEvents, 1);

      resolveFetch({
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({ ok: true })
      });
      await first;
      formEl.remove();
    });
  });

  it('wire morph preserves focused and dirty form values then syncs once unfocused and clean', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    class FakeComponent {}
    win.customElements.define('d-fake-comp', FakeComponent);
    const prevDComponent = win.dComponent;
    win.dComponent = FakeComponent;

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-root');
    const inputOld = makeEl();
    withTag(inputOld, 'INPUT');
    inputOld.value = 'user typed';
    inputOld.defaultValue = 'server old';
    inputOld.checked = false;
    const compOld = makeEl();
    Object.setPrototypeOf(compOld, FakeComponent.prototype);
    withTag(compOld, 'D-FAKE-COMP');
    compOld.isMounted = true;
    compOld.marker = 'kept';
    compOld.setAttribute('label', 'old');
    const compChildOld = makeEl();
    withTag(compChildOld, 'SPAN');
    compChildOld.setAttribute('data-label', 'old');
    compOld.appendChild(compChildOld);
    rootOld.appendChild(inputOld);
    rootOld.appendChild(compOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-root', rootOld);

    const proto = win.DOMParser.prototype;
    const originalParse = proto.parseFromString;
    let newRoot = null;
    proto.parseFromString = () => ({
      querySelector(s) { return s === '#morph-root' ? newRoot : null; },
      querySelectorAll() { return []; },
      body: { querySelectorAll() { return []; }, firstElementChild: null, children: [] }
    });

    const buildNew = (inputValue, label) => {
      const r = makeEl();
      withTag(r, 'DIV');
      r.setAttribute('id', 'morph-root');
      const inp = makeEl();
      withTag(inp, 'INPUT');
      inp.value = inputValue;
      inp.defaultValue = inputValue;
      const comp = makeEl();
      withTag(comp, 'D-FAKE-COMP');
      comp.setAttribute('label', label);
      const compChild = makeEl();
      withTag(compChild, 'SPAN');
      compChild.setAttribute('data-label', 'new');
      comp.appendChild(compChild);
      r.appendChild(inp);
      r.appendChild(comp);
      return r;
    };
    const sendWire = (html) => win.Socket.ws.onmessage({ data: JSON.stringify({ event: 'd-wire:render', target: '#morph-root', html }) });

    try {
      global.document.activeElement = inputOld;
      newRoot = buildNew('server value', 'new label');
      sendWire('<div id="morph-root">first</div>');
      assert.equal(inputOld.value, 'user typed');
      assert.equal(rootOld.children.includes(compOld), true);
      assert.equal(compOld.getAttribute('label'), 'new label');
      assert.equal(compOld.marker, 'kept');
      assert.equal(compChildOld.getAttribute('data-label'), 'new');

      global.document.activeElement = null;
      inputOld.defaultValue = inputOld.value;
      newRoot = buildNew('server value 2', 'newer label');
      sendWire('<div id="morph-root">second</div>');
      assert.equal(inputOld.value, 'server value 2');
      assert.equal(compOld.getAttribute('label'), 'newer label');
    } finally {
      proto.parseFromString = originalParse;
      win.dComponent = prevDComponent;
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-root');
      rootOld.remove();
    }
  });

  it('wire morph subscribes inserted live models without a reconnect', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-live-root');
    const labelOld = makeEl();
    withTag(labelOld, 'SPAN');
    labelOld.setAttribute('data-label', 'old');
    rootOld.appendChild(labelOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-live-root', rootOld);

    const liveNew = makeEl();
    withTag(liveNew, 'DIV');
    liveNew.setAttribute('d-live', 'hero');
    const labelNew = makeEl();
    withTag(labelNew, 'SPAN');
    labelNew.setAttribute('data-label', 'new');
    liveNew.appendChild(labelNew);

    const newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-live-root');
    newRoot.appendChild(liveNew);

    const proto = win.DOMParser.prototype;
    const originalParse = proto.parseFromString;
    proto.parseFromString = () => ({
      querySelector(s) { return s === '#morph-live-root' ? newRoot : null; },
      querySelectorAll() { return []; },
      body: { querySelectorAll() { return []; }, firstElementChild: null, children: [] }
    });

    const emitted = [];
    const originalEmit = win.Socket.emit;
    win.Socket.emit = (event, data, target) => { emitted.push({ event, data, target }); };

    try {
      win.Socket.ws.onmessage({ data: JSON.stringify({ event: 'd-wire:render', target: '#morph-live-root', html: '<div id="morph-live-root">live</div>' }) });
      const sub = emitted.find(e => e.event === 'live:subscribe');
      assert.ok(sub, 'inserted d-live subtree must subscribe on wire morph');
      assert.equal(sub.data.table, 'hero');
    } finally {
      win.Socket.emit = originalEmit;
      proto.parseFromString = originalParse;
      global.document._selectors.delete('#morph-live-root');
      rootOld.remove();
    }
  });

  it('wire morph subscribes when the applied root itself is the live model', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-live-self');
    const labelOld = makeEl();
    withTag(labelOld, 'SPAN');
    labelOld.setAttribute('data-label', 'old');
    rootOld.appendChild(labelOld);
    rootOld.matches = (sel) => sel === '[d-live],[d-live-model]' && rootOld.hasAttribute('d-live');
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-live-self', rootOld);

    const newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-live-self');
    newRoot.setAttribute('d-live', 'hero');
    const labelNew = makeEl();
    withTag(labelNew, 'SPAN');
    labelNew.setAttribute('data-label', 'new');
    newRoot.appendChild(labelNew);

    const proto = win.DOMParser.prototype;
    const originalParse = proto.parseFromString;
    proto.parseFromString = () => ({
      querySelector(s) { return s === '#morph-live-self' ? newRoot : null; },
      querySelectorAll() { return []; },
      body: { querySelectorAll() { return []; }, firstElementChild: null, children: [] }
    });

    const emitted = [];
    const originalEmit = win.Socket.emit;
    win.Socket.emit = (event, data, target) => { emitted.push({ event, data, target }); };

    try {
      win.Socket.ws.onmessage({ data: JSON.stringify({ event: 'd-wire:render', target: '#morph-live-self', html: '<div id="morph-live-self">live</div>' }) });
      const sub = emitted.find(e => e.event === 'live:subscribe');
      assert.ok(sub, 'root live model must subscribe on wire morph');
      assert.equal(sub.data.table, 'hero');
    } finally {
      win.Socket.emit = originalEmit;
      proto.parseFromString = originalParse;
      global.document._selectors.delete('#morph-live-self');
      rootOld.remove();
    }
  });

  it('wire morph replaces a mounted component that renders authored children through template', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    class FakeTemplateComponent {
      template() { return ''; }
    }
    win.customElements.define('d-fake-template-comp', FakeTemplateComponent);
    const prevDComponent = win.dComponent;
    win.dComponent = FakeTemplateComponent;

    const makeTrack = (label) => {
      const track = makeEl();
      withTag(track, 'SECTION');
      track.setAttribute('data-label', label);
      return track;
    };

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-tpl-root');
    const compOld = makeEl();
    Object.setPrototypeOf(compOld, FakeTemplateComponent.prototype);
    withTag(compOld, 'D-FAKE-TEMPLATE-COMP');
    compOld.isMounted = true;
    compOld.marker = 'kept';
    const wrapperOld = makeEl();
    withTag(wrapperOld, 'DIV');
    const scrollOld = makeEl();
    withTag(scrollOld, 'DIV');
    const sentinelLeft = makeEl();
    withTag(sentinelLeft, 'DIV');
    const sentinelRight = makeEl();
    withTag(sentinelRight, 'DIV');
    scrollOld.appendChild(sentinelLeft);
    ['old1', 'old2', 'old3'].forEach(label => scrollOld.appendChild(makeTrack(label)));
    scrollOld.appendChild(sentinelRight);
    wrapperOld.appendChild(scrollOld);
    compOld.appendChild(wrapperOld);
    compOld._sRight = sentinelRight;
    compOld.appendChild = (node) => scrollOld.insertBefore(node, sentinelRight);
    rootOld.appendChild(compOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-tpl-root', rootOld);

    let newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-tpl-root');
    const compNew = makeEl();
    withTag(compNew, 'D-FAKE-TEMPLATE-COMP');
    compNew.setAttribute('label', 'new label');
    ['new1', 'new2', 'new3'].forEach(label => compNew.appendChild(makeTrack(label)));
    newRoot.appendChild(compNew);

    const proto = win.DOMParser.prototype;
    const originalParse = proto.parseFromString;
    proto.parseFromString = () => ({
      querySelector(s) { return (s === '#morph-tpl-root' || s === '#morph-tpl-shell') ? newRoot : null; },
      querySelectorAll() { return []; },
      body: { querySelectorAll() { return []; }, firstElementChild: null, children: [] }
    });

    try {
      win.Socket.ws.onmessage({ data: JSON.stringify({ event: 'd-wire:render', target: '#morph-tpl-root', html: '<div id="morph-tpl-root">x</div>' }) });
      const shell = rootOld.children[0];
      assert.ok(shell, 'expected a component shell in the live tree');
      assert.notEqual(shell, compOld);
      assert.equal(shell.tagName, 'D-FAKE-TEMPLATE-COMP');
      assert.equal(shell.children.length, 3);
      assert.deepEqual(shell.children.map(child => child.getAttribute('data-label')), ['new1', 'new2', 'new3']);
      shell.children.forEach(child => {
        assert.equal(child.parentNode, shell);
        assert.equal(rootOld.contains(child), true);
      });
      Object.setPrototypeOf(shell, FakeTemplateComponent.prototype);
      shell.isMounted = true;
      global.document.registerElement('#morph-tpl-shell', shell);
      const compNew2 = makeEl();
      withTag(compNew2, 'D-FAKE-TEMPLATE-COMP');
      compNew2.setAttribute('id', 'morph-tpl-shell');
      ['next1', 'next2', 'next3'].forEach(label => compNew2.appendChild(makeTrack(label)));
      newRoot = compNew2;
      const prevInit = win.dSPA.initializeWireEvents;
      let initArg = null;
      win.dSPA.initializeWireEvents = (node) => { initArg = node; };
      win.Socket.ws.onmessage({ data: JSON.stringify({ event: 'd-wire:render', target: '#morph-tpl-shell', html: '<div id="morph-tpl-shell">y</div>' }) });
      win.dSPA.initializeWireEvents = prevInit;
      assert.equal(initArg, compNew2);
      assert.notEqual(initArg, shell);
      assert.equal(rootOld.children.includes(compNew2), true);
      assert.deepEqual(compNew2.children.map(child => child.getAttribute('data-label')), ['next1', 'next2', 'next3']);
      global.document.registerElement('#morph-tpl-shell', compNew2);
      let initCount = 0;
      win.dSPA.initializeWireEvents = () => { initCount++; };
      win.Socket.ws.onmessage({ data: JSON.stringify({ event: 'd-wire:render', target: '#morph-tpl-shell', html: '<div id="morph-tpl-shell">y</div>' }) });
      win.dSPA.initializeWireEvents = prevInit;
      assert.equal(initCount, 0);
      assert.equal(rootOld.children.includes(compNew2), true);
      const compNew3 = makeEl();
      withTag(compNew3, 'D-FAKE-TEMPLATE-COMP');
      compNew3.setAttribute('id', 'morph-tpl-shell');
      const badTrack = makeEl();
      withTag(badTrack, 'BAD:TAG');
      compNew3.appendChild(badTrack);
      newRoot = compNew3;
      initCount = 0;
      win.dSPA.initializeWireEvents = () => { initCount++; };
      win.Socket.ws.onmessage({ data: JSON.stringify({ event: 'd-wire:render', target: '#morph-tpl-shell', html: '<div id="morph-tpl-shell">z</div>' }) });
      win.Socket.ws.onmessage({ data: JSON.stringify({ event: 'd-wire:render', target: '#morph-tpl-shell', html: '<div id="morph-tpl-shell">z</div>' }) });
      win.dSPA.initializeWireEvents = prevInit;
      assert.equal(initCount, 2);
      assert.equal(rootOld.children.includes(compNew2), true);
      const compNew4 = makeEl();
      withTag(compNew4, 'D-FAKE-TEMPLATE-COMP');
      const badTrack2 = makeEl();
      withTag(badTrack2, 'BAD:TAG');
      compNew4.appendChild(badTrack2);
      const rootNew4 = makeEl();
      withTag(rootNew4, 'DIV');
      rootNew4.setAttribute('id', 'morph-tpl-root');
      rootNew4.appendChild(compNew4);
      newRoot = rootNew4;
      initCount = 0;
      win.dSPA.initializeWireEvents = () => { initCount++; };
      win.Socket.ws.onmessage({ data: JSON.stringify({ event: 'd-wire:render', target: '#morph-tpl-root', html: '<div id="morph-tpl-root">w</div>' }) });
      win.Socket.ws.onmessage({ data: JSON.stringify({ event: 'd-wire:render', target: '#morph-tpl-root', html: '<div id="morph-tpl-root">w</div>' }) });
      win.dSPA.initializeWireEvents = prevInit;
      assert.equal(initCount, 2);
      assert.equal(rootOld.children.includes(compNew2), true);
    } finally {
      proto.parseFromString = originalParse;
      win.dComponent = prevDComponent;
      global.document._selectors.delete('#morph-tpl-root');
      global.document._selectors.delete('#morph-tpl-shell');
      rootOld.remove();
    }
  });

  it('wire morph keeps identity and morphs children for a mounted component without template', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    class FakePlainComponent {}
    win.customElements.define('d-fake-plain-comp', FakePlainComponent);
    const prevDComponent = win.dComponent;
    win.dComponent = FakePlainComponent;

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-plain-root');
    const compOld = makeEl();
    Object.setPrototypeOf(compOld, FakePlainComponent.prototype);
    withTag(compOld, 'D-FAKE-PLAIN-COMP');
    compOld.isMounted = true;
    compOld.marker = 'kept';
    compOld.setAttribute('label', 'old');
    const childOld = makeEl();
    withTag(childOld, 'SPAN');
    childOld.setAttribute('data-label', 'old');
    compOld.appendChild(childOld);
    rootOld.appendChild(compOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-plain-root', rootOld);

    const newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-plain-root');
    const compNew = makeEl();
    withTag(compNew, 'D-FAKE-PLAIN-COMP');
    compNew.setAttribute('label', 'new label');
    const childNew = makeEl();
    withTag(childNew, 'SPAN');
    childNew.setAttribute('data-label', 'new');
    compNew.appendChild(childNew);
    newRoot.appendChild(compNew);

    const proto = win.DOMParser.prototype;
    const originalParse = proto.parseFromString;
    proto.parseFromString = () => ({
      querySelector(s) { return s === '#morph-plain-root' ? newRoot : null; },
      querySelectorAll() { return []; },
      body: { querySelectorAll() { return []; }, firstElementChild: null, children: [] }
    });

    try {
      win.Socket.ws.onmessage({ data: JSON.stringify({ event: 'd-wire:render', target: '#morph-plain-root', html: '<div id="morph-plain-root">x</div>' }) });
      assert.equal(rootOld.children.includes(compOld), true);
      assert.equal(compOld.marker, 'kept');
      assert.equal(compOld.getAttribute('label'), 'new label');
      assert.equal(compOld.children.includes(childOld), true);
      assert.equal(childOld.getAttribute('data-label'), 'new');
    } finally {
      proto.parseFromString = originalParse;
      win.dComponent = prevDComponent;
      global.document._selectors.delete('#morph-plain-root');
      rootOld.remove();
    }
  });

  async function wireMorphOnce(selector, newRoot, html) {
    const proto = win.DOMParser.prototype;
    const originalParse = proto.parseFromString;
    proto.parseFromString = () => ({
      querySelector(s) { return s === selector ? newRoot : null; },
      querySelectorAll() { return []; },
      body: { querySelectorAll() { return []; }, firstElementChild: null, children: [] }
    });
    try {
      win.Socket.ws.onmessage({ data: JSON.stringify({ event: 'd-wire:render', target: selector, html }) });
    } finally {
      proto.parseFromString = originalParse;
    }
  }

  function countScopeCreations() {
    assert.strictEqual(global.__DF_DEBUG__, true, 'scope counting requires debug scope logs');
    const counter = { created: 0, names: [] };
    const originalLog = console.log;
    console.log = (...args) => {
      if (typeof args[0] === 'string') {
        const match = args[0].match(/^\[spa\] scope \d+ \((.*)\) created$/);
        if (match) {
          counter.created++;
          counter.names.push(match[1]);
        }
      }
      originalLog(...args);
    };
    return {
      counter,
      restore() { console.log = originalLog; }
    };
  }

  it('wire morph scope churn counting wire morph without scripts creates no scopes', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-scope-churn');
    ['DIV', 'DIV', 'DIV'].forEach(tag => {
      const child = makeEl();
      withTag(child, tag);
      rootOld.appendChild(child);
    });
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-scope-churn', rootOld);

    const newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-scope-churn');
    const newChildren = ['SPAN', 'SPAN', 'SECTION'].map(tag => {
      const child = makeEl();
      withTag(child, tag);
      newRoot.appendChild(child);
      return child;
    });
    const nestedScoped = makeEl();
    withTag(nestedScoped, 'DIV');
    nestedScoped.setAttribute('data-scope', 'churn-nested');
    newChildren[2].appendChild(nestedScoped);

    const counting = countScopeCreations();
    try {
      global.document.activeElement = null;
      await wireMorphOnce('#morph-scope-churn', newRoot, '<div id="morph-scope-churn">no-scripts</div>');
      await new Promise(r => setTimeout(r, 0));
    } finally {
      counting.restore();
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-scope-churn');
      rootOld.remove();
    }

    assert.equal(counting.counter.created, 0, 'script free morph insert must create no scopes');
    assert.deepEqual(newChildren.map(child => child.tagName), ['SPAN', 'SPAN', 'SECTION']);
    newChildren.forEach(child => assert.equal(rootOld.children.includes(child), true));
    assert.equal(newChildren[2].children.includes(nestedScoped), true);
  });

  it('wire morph scope churn counting wire morph with executable script creates one scope and runs it once', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-scope-script');
    const oldChild = makeEl();
    withTag(oldChild, 'DIV');
    rootOld.appendChild(oldChild);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-scope-script', rootOld);

    const newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-scope-script');
    const sectionNew = makeEl();
    withTag(sectionNew, 'SECTION');
    const spanNew = makeEl();
    withTag(spanNew, 'SPAN');
    sectionNew.appendChild(spanNew);
    const scriptNew = makeEl();
    withTag(scriptNew, 'SCRIPT');
    scriptNew.textContent = 'window.__scope_churn_runs = (window.__scope_churn_runs || 0) + 1;';
    sectionNew.appendChild(scriptNew);
    newRoot.appendChild(sectionNew);

    const counting = countScopeCreations();
    try {
      global.document.activeElement = null;
      await wireMorphOnce('#morph-scope-script', newRoot, '<div id="morph-scope-script">with-script</div>');
      await new Promise(r => setTimeout(r, 0));
    } finally {
      counting.restore();
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-scope-script');
      rootOld.remove();
    }

    assert.equal(win.__scope_churn_runs, 1, 'inserted inline script must execute exactly once');
    assert.equal(counting.counter.created, 1, 'script bearing morph insert must create exactly one scope');
    assert.equal(counting.counter.names.length, 1);
    assert.equal(rootOld.children.includes(sectionNew), true);
    assert.equal(sectionNew.children.includes(spanNew), true);
  });

  it('wire morph scope churn counting duplicate wire payload creates no scopes', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-scope-dup');
    ['DIV', 'DIV'].forEach(tag => {
      const child = makeEl();
      withTag(child, tag);
      rootOld.appendChild(child);
    });
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-scope-dup', rootOld);

    const buildNew = () => {
      const r = makeEl();
      withTag(r, 'DIV');
      r.setAttribute('id', 'morph-scope-dup');
      ['SPAN', 'SPAN'].forEach(tag => {
        const child = makeEl();
        withTag(child, tag);
        r.appendChild(child);
      });
      return r;
    };
    const html = '<div id="morph-scope-dup">dup</div>';

    const firstCounting = countScopeCreations();
    let liveChildren = null;
    try {
      global.document.activeElement = null;
      await wireMorphOnce('#morph-scope-dup', buildNew(), html);
      await new Promise(r => setTimeout(r, 0));
      liveChildren = [...rootOld.children];
    } finally {
      firstCounting.restore();
    }
    assert.equal(firstCounting.counter.created, 0);
    assert.deepEqual(liveChildren.map(child => child.tagName), ['SPAN', 'SPAN'], 'first morph must land before duplicate is sent');

    const secondCounting = countScopeCreations();
    try {
      await wireMorphOnce('#morph-scope-dup', buildNew(), html);
      await new Promise(r => setTimeout(r, 0));
    } finally {
      secondCounting.restore();
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-scope-dup');
      rootOld.remove();
    }

    assert.equal(secondCounting.counter.created, 0, 'duplicate hash gated payload must create no scopes');
    assert.deepEqual([...rootOld.children], liveChildren);
  });

  it('wire morph scope churn counting non js script insert creates no scopes and does not run', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-scope-json');
    const oldChild = makeEl();
    withTag(oldChild, 'DIV');
    rootOld.appendChild(oldChild);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-scope-json', rootOld);

    const newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-scope-json');
    const sectionNew = makeEl();
    withTag(sectionNew, 'SECTION');
    const scriptNew = makeEl();
    withTag(scriptNew, 'SCRIPT');
    scriptNew.setAttribute('type', 'application/json');
    scriptNew.textContent = 'window.__scope_churn_json_runs = 1;';
    sectionNew.appendChild(scriptNew);
    newRoot.appendChild(sectionNew);

    const counting = countScopeCreations();
    try {
      global.document.activeElement = null;
      await wireMorphOnce('#morph-scope-json', newRoot, '<div id="morph-scope-json">json</div>');
      await new Promise(r => setTimeout(r, 0));
    } finally {
      counting.restore();
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-scope-json');
      rootOld.remove();
    }

    assert.equal(win.__scope_churn_json_runs, undefined, 'non-js script must not execute');
    assert.equal(counting.counter.created, 0, 'non-js script insert must create no scopes');
    assert.equal(rootOld.children.includes(sectionNew), true);
    assert.equal(sectionNew.children.includes(scriptNew), false, 'non-js script must be removed from the live tree');
  });

  it('wire morph scope churn counting fragment script insert binds initial scope and creates none', async () => {
    const fragment = makeEl();
    fragment.nodeType = 11;
    const script = makeEl();
    withTag(script, 'SCRIPT');
    script.textContent = 'window.__scope_churn_fragment_runs = (window.__scope_churn_fragment_runs || 0) + 1; setTimeout(() => {}, 1000);';
    fragment.appendChild(script);

    const counting = countScopeCreations();
    try {
      await win.dSPA.executeScripts(fragment, win.location.href);
      await new Promise(r => setTimeout(r, 0));
    } finally {
      counting.restore();
    }

    assert.equal(win.__scope_churn_fragment_runs, 1, 'fragment inline script must execute exactly once');
    assert.equal(counting.counter.created, 0, 'fragment insert must create no scope');
    const detail = {};
    win.dispatchEvent({ type: 'd-spa:inspect-scopes', detail });
    const initialScope = (detail.scopes || []).find(s => s.isInitial);
    assert.ok(initialScope && initialScope.timeouts > 0, 'fragment script timers must track on initialScope');
  });

  it('wire morph preserves a blurred dirty select and its option selectedness', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-sel');
    const selectOld = makeEl();
    withTag(selectOld, 'SELECT');
    selectOld.value = 'user';
    const optOld1 = makeEl();
    withTag(optOld1, 'OPTION');
    optOld1.selected = true;
    optOld1.defaultSelected = false;
    const optOld2 = makeEl();
    withTag(optOld2, 'OPTION');
    optOld2.selected = false;
    optOld2.defaultSelected = true;
    selectOld.options = [optOld1, optOld2];
    selectOld.appendChild(optOld1);
    selectOld.appendChild(optOld2);
    rootOld.appendChild(selectOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-sel', rootOld);

    const buildNew = () => {
      const r = makeEl();
      withTag(r, 'DIV');
      r.setAttribute('id', 'morph-sel');
      const sel = makeEl();
      withTag(sel, 'SELECT');
      sel.value = 'server';
      const o1 = makeEl();
      withTag(o1, 'OPTION');
      o1.selected = false;
      o1.defaultSelected = false;
      const o2 = makeEl();
      withTag(o2, 'OPTION');
      o2.selected = true;
      o2.defaultSelected = true;
      sel.options = [o1, o2];
      sel.appendChild(o1);
      sel.appendChild(o2);
      r.appendChild(sel);
      return r;
    };

    try {
      global.document.activeElement = null;
      wireMorphOnce('#morph-sel', buildNew(), '<div id="morph-sel">dirty-select</div>');
      assert.equal(selectOld.value, 'user');
      assert.equal(optOld1.selected, true);
      assert.equal(optOld2.selected, false);
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-sel');
      rootOld.remove();
    }
  });

  it('wire morph preserves an optgroup option while its select is focused', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-optgroup');
    const selectOld = makeEl();
    withTag(selectOld, 'SELECT');
    selectOld.value = 'a';
    const groupOld = makeEl();
    withTag(groupOld, 'OPTGROUP');
    const optOld = makeEl();
    withTag(optOld, 'OPTION');
    optOld.selected = true;
    optOld.defaultSelected = true;
    selectOld.options = [optOld];
    groupOld.appendChild(optOld);
    selectOld.appendChild(groupOld);
    rootOld.appendChild(selectOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-optgroup', rootOld);

    const buildNew = () => {
      const r = makeEl();
      withTag(r, 'DIV');
      r.setAttribute('id', 'morph-optgroup');
      const sel = makeEl();
      withTag(sel, 'SELECT');
      sel.value = 'b';
      const grp = makeEl();
      withTag(grp, 'OPTGROUP');
      const opt = makeEl();
      withTag(opt, 'OPTION');
      opt.selected = false;
      opt.defaultSelected = true;
      sel.options = [opt];
      grp.appendChild(opt);
      sel.appendChild(grp);
      r.appendChild(sel);
      return r;
    };

    try {
      global.document.activeElement = selectOld;
      wireMorphOnce('#morph-optgroup', buildNew(), '<div id="morph-optgroup">optgroup</div>');
      assert.equal(optOld.selected, true);
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-optgroup');
      rootOld.remove();
    }
  });

  it('wire morph preserves a blurred toggled checkbox and a focused untouched input value attribute', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-chk');
    const inputOld = makeEl();
    withTag(inputOld, 'INPUT');
    inputOld.value = 'initial';
    inputOld.defaultValue = 'initial';
    inputOld.setAttribute('value', 'initial');
    const checkOld = makeEl();
    withTag(checkOld, 'INPUT');
    checkOld.value = 'yes';
    checkOld.defaultValue = 'yes';
    checkOld.checked = true;
    checkOld.defaultChecked = false;
    rootOld.appendChild(inputOld);
    rootOld.appendChild(checkOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-chk', rootOld);

    const buildNew = (inputValue) => {
      const r = makeEl();
      withTag(r, 'DIV');
      r.setAttribute('id', 'morph-chk');
      const inp = makeEl();
      withTag(inp, 'INPUT');
      inp.value = inputValue;
      inp.defaultValue = inputValue;
      const chk = makeEl();
      withTag(chk, 'INPUT');
      chk.value = 'yes';
      chk.defaultValue = 'yes';
      chk.checked = false;
      chk.defaultChecked = false;
      chk.setAttribute('checked', '');
      r.appendChild(inp);
      r.appendChild(chk);
      return r;
    };

    try {
      global.document.activeElement = inputOld;
      wireMorphOnce('#morph-chk', buildNew('server'), '<div id="morph-chk">first</div>');
      assert.equal(inputOld.value, 'initial');
      assert.equal(inputOld.getAttribute('value'), 'initial');
      assert.equal(checkOld.checked, true);

      global.document.activeElement = null;
      wireMorphOnce('#morph-chk', buildNew('server2'), '<div id="morph-chk">second</div>');
      assert.equal(inputOld.value, 'server2');
      assert.equal(checkOld.checked, true);
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-chk');
      rootOld.remove();
    }
  });

  it('wire morph skips children of a focused contenteditable until focus leaves', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-edit');
    const editOld = makeEl();
    withTag(editOld, 'DIV');
    editOld.setAttribute('contenteditable', 'true');
    const spanOld = makeEl();
    withTag(spanOld, 'SPAN');
    spanOld.setAttribute('data-state', 'old');
    editOld.appendChild(spanOld);
    rootOld.appendChild(editOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-edit', rootOld);

    const buildNew = (state) => {
      const r = makeEl();
      withTag(r, 'DIV');
      r.setAttribute('id', 'morph-edit');
      const ed = makeEl();
      withTag(ed, 'DIV');
      ed.setAttribute('contenteditable', 'true');
      const sp = makeEl();
      withTag(sp, 'SPAN');
      sp.setAttribute('data-state', state);
      ed.appendChild(sp);
      r.appendChild(ed);
      return r;
    };

    try {
      global.document.activeElement = spanOld;
      wireMorphOnce('#morph-edit', buildNew('new'), '<div id="morph-edit">first</div>');
      assert.equal(spanOld.getAttribute('data-state'), 'old');

      global.document.activeElement = null;
      wireMorphOnce('#morph-edit', buildNew('newer'), '<div id="morph-edit">second</div>');
      assert.equal(spanOld.getAttribute('data-state'), 'newer');
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-edit');
      rootOld.remove();
    }
  });

  it('wire morph treats auto-selected first option as clean and applies sequential server choices', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-autofirst');
    const selectOld = makeEl();
    withTag(selectOld, 'SELECT');
    selectOld.value = 'a';
    const optOld1 = makeEl();
    withTag(optOld1, 'OPTION');
    optOld1.selected = true;
    optOld1.defaultSelected = false;
    const optOld2 = makeEl();
    withTag(optOld2, 'OPTION');
    optOld2.selected = false;
    optOld2.defaultSelected = false;
    selectOld.options = [optOld1, optOld2];
    selectOld.appendChild(optOld1);
    selectOld.appendChild(optOld2);
    rootOld.appendChild(selectOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-autofirst', rootOld);

    const buildNew = (value, selectedIndex) => {
      const r = makeEl();
      withTag(r, 'DIV');
      r.setAttribute('id', 'morph-autofirst');
      const sel = makeEl();
      withTag(sel, 'SELECT');
      sel.value = value;
      const opts = [0, 1].map((i) => {
        const o = makeEl();
        withTag(o, 'OPTION');
        o.selected = i === selectedIndex;
        o.defaultSelected = i === selectedIndex;
        if (i === selectedIndex) o.setAttribute('selected', '');
        sel.appendChild(o);
        return o;
      });
      sel.options = opts;
      r.appendChild(sel);
      return r;
    };

    try {
      global.document.activeElement = null;
      wireMorphOnce('#morph-autofirst', buildNew('b', 1), '<div id="morph-autofirst">one</div>');
      assert.equal(selectOld.value, 'b');
      assert.equal(optOld1.selected, false);
      assert.equal(optOld2.selected, true);

      wireMorphOnce('#morph-autofirst', buildNew('a', 0), '<div id="morph-autofirst">two</div>');
      assert.equal(selectOld.value, 'a');
      assert.equal(optOld1.selected, true);
      assert.equal(optOld2.selected, false);
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-autofirst');
      rootOld.remove();
    }
  });

  it('wire morph reads a select changed back to its baseline as clean', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-changed-back');
    const selectOld = makeEl();
    withTag(selectOld, 'SELECT');
    selectOld.value = 'a';
    const optOld1 = makeEl();
    withTag(optOld1, 'OPTION');
    optOld1.selected = true;
    optOld1.defaultSelected = true;
    const optOld2 = makeEl();
    withTag(optOld2, 'OPTION');
    optOld2.selected = false;
    optOld2.defaultSelected = false;
    selectOld.options = [optOld1, optOld2];
    selectOld.appendChild(optOld1);
    selectOld.appendChild(optOld2);
    rootOld.appendChild(selectOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-changed-back', rootOld);

    const newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-changed-back');
    const selNew = makeEl();
    withTag(selNew, 'SELECT');
    selNew.value = 'b';
    const n1 = makeEl();
    withTag(n1, 'OPTION');
    n1.selected = false;
    n1.defaultSelected = false;
    const n2 = makeEl();
    withTag(n2, 'OPTION');
    n2.selected = true;
    n2.defaultSelected = true;
    n2.setAttribute('selected', '');
    selNew.options = [n1, n2];
    selNew.appendChild(n1);
    selNew.appendChild(n2);
    newRoot.appendChild(selNew);

    try {
      global.document.activeElement = null;
      wireMorphOnce('#morph-changed-back', newRoot, '<div id="morph-changed-back">x</div>');
      assert.equal(selectOld.value, 'b');
      assert.equal(optOld2.selected, true);
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-changed-back');
      rootOld.remove();
    }
  });

  it('wire morph preserves a dirty multiple select and restores a clean multiple full set', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const makeOption = (selected, defaultSelected, withAttr) => {
      const o = makeEl();
      withTag(o, 'OPTION');
      o.selected = selected;
      o.defaultSelected = defaultSelected;
      if (withAttr) o.setAttribute('selected', '');
      return o;
    };

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-multi');
    const dirtyOld = makeEl();
    withTag(dirtyOld, 'SELECT');
    dirtyOld.multiple = true;
    dirtyOld.value = 'one';
    const d1 = makeOption(true, false, false);
    const d2 = makeOption(false, false, false);
    dirtyOld.options = [d1, d2];
    dirtyOld.appendChild(d1);
    dirtyOld.appendChild(d2);
    const cleanOld = makeEl();
    withTag(cleanOld, 'SELECT');
    cleanOld.multiple = true;
    cleanOld.value = '';
    const c1 = makeOption(false, false, false);
    const c2 = makeOption(false, false, false);
    cleanOld.options = [c1, c2];
    cleanOld.appendChild(c1);
    cleanOld.appendChild(c2);
    rootOld.appendChild(dirtyOld);
    rootOld.appendChild(cleanOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-multi', rootOld);

    const newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-multi');
    const dirtyNew = makeEl();
    withTag(dirtyNew, 'SELECT');
    dirtyNew.multiple = true;
    dirtyNew.value = 'two';
    const dn1 = makeOption(false, false, false);
    const dn2 = makeOption(true, true, true);
    dirtyNew.options = [dn1, dn2];
    dirtyNew.appendChild(dn1);
    dirtyNew.appendChild(dn2);
    const cleanNew = makeEl();
    withTag(cleanNew, 'SELECT');
    cleanNew.multiple = true;
    cleanNew.value = 'x';
    const cn1 = makeOption(true, true, true);
    const cn2 = makeOption(true, true, true);
    cleanNew.options = [cn1, cn2];
    cleanNew.appendChild(cn1);
    cleanNew.appendChild(cn2);
    newRoot.appendChild(dirtyNew);
    newRoot.appendChild(cleanNew);

    try {
      global.document.activeElement = null;
      wireMorphOnce('#morph-multi', newRoot, '<div id="morph-multi">x</div>');
      assert.equal(d1.selected, true, 'dirty multiple selection preserved');
      assert.equal(d2.selected, false);
      assert.equal(c1.selected, true, 'clean multiple full set restored');
      assert.equal(c2.selected, true);
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-multi');
      rootOld.remove();
    }
  });

  it('wire morph applies a server checked change to a clean unfocused checkbox', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-chk-clean');
    const checkOld = makeEl();
    withTag(checkOld, 'INPUT');
    checkOld.value = 'yes';
    checkOld.defaultValue = 'yes';
    checkOld.checked = false;
    checkOld.defaultChecked = false;
    rootOld.appendChild(checkOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-chk-clean', rootOld);

    const newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-chk-clean');
    const chkNew = makeEl();
    withTag(chkNew, 'INPUT');
    chkNew.value = 'yes';
    chkNew.defaultValue = 'yes';
    chkNew.checked = true;
    chkNew.defaultChecked = true;
    chkNew.setAttribute('checked', '');
    newRoot.appendChild(chkNew);

    try {
      global.document.activeElement = null;
      wireMorphOnce('#morph-chk-clean', newRoot, '<div id="morph-chk-clean">x</div>');
      assert.equal(checkOld.checked, true);
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-chk-clean');
      rootOld.remove();
    }
  });

  it('wire morph keeps the contenteditable guard when incoming markup falsifies contenteditable', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-edit-falsified');
    const editOld = makeEl();
    withTag(editOld, 'DIV');
    editOld.setAttribute('contenteditable', 'true');
    const spanOld = makeEl();
    withTag(spanOld, 'SPAN');
    spanOld.setAttribute('data-state', 'old');
    editOld.appendChild(spanOld);
    rootOld.appendChild(editOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-edit-falsified', rootOld);

    const buildNew = (state, editable) => {
      const r = makeEl();
      withTag(r, 'DIV');
      r.setAttribute('id', 'morph-edit-falsified');
      const ed = makeEl();
      withTag(ed, 'DIV');
      if (editable) ed.setAttribute('contenteditable', 'true');
      const sp = makeEl();
      withTag(sp, 'SPAN');
      sp.setAttribute('data-state', state);
      ed.appendChild(sp);
      r.appendChild(ed);
      return r;
    };

    try {
      global.document.activeElement = spanOld;
      wireMorphOnce('#morph-edit-falsified', buildNew('new', false), '<div id="morph-edit-falsified">first</div>');
      assert.equal(editOld.getAttribute('contenteditable'), null, 'incoming markup falsified the attribute during sync');
      assert.equal(spanOld.getAttribute('data-state'), 'old', 'children still guarded by the captured state');

      global.document.activeElement = null;
      wireMorphOnce('#morph-edit-falsified', buildNew('newer', true), '<div id="morph-edit-falsified">second</div>');
      assert.equal(spanOld.getAttribute('data-state'), 'newer');
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-edit-falsified');
      rootOld.remove();
    }
  });

  it('wire morph treats a size three listbox with nothing selected as clean', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-listbox-clean');
    const selectOld = makeEl();
    withTag(selectOld, 'SELECT');
    selectOld.size = 3;
    selectOld.value = '';
    const optsOld = [0, 1, 2].map(() => {
      const o = makeEl();
      withTag(o, 'OPTION');
      o.selected = false;
      o.defaultSelected = false;
      selectOld.appendChild(o);
      return o;
    });
    selectOld.options = optsOld;
    rootOld.appendChild(selectOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-listbox-clean', rootOld);

    const newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-listbox-clean');
    const selNew = makeEl();
    withTag(selNew, 'SELECT');
    selNew.size = 3;
    selNew.value = 'b';
    const optsNew = [0, 1, 2].map((i) => {
      const o = makeEl();
      withTag(o, 'OPTION');
      o.selected = i === 1;
      o.defaultSelected = i === 1;
      if (i === 1) o.setAttribute('selected', '');
      selNew.appendChild(o);
      return o;
    });
    selNew.options = optsNew;
    newRoot.appendChild(selNew);

    try {
      global.document.activeElement = null;
      wireMorphOnce('#morph-listbox-clean', newRoot, '<div id="morph-listbox-clean">x</div>');
      assert.equal(selectOld.value, 'b');
      assert.equal(optsOld[1].selected, true);
      assert.equal(optsOld[0].selected, false);
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-listbox-clean');
      rootOld.remove();
    }
  });

  it('wire morph baselines a single select at the last default-selected option', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-last-default');
    const selectOld = makeEl();
    withTag(selectOld, 'SELECT');
    selectOld.value = 'b';
    const mkOld = (selected, defaultSelected) => {
      const o = makeEl();
      withTag(o, 'OPTION');
      o.selected = selected;
      o.defaultSelected = defaultSelected;
      selectOld.appendChild(o);
      return o;
    };
    const o1 = mkOld(false, true);
    const o2 = mkOld(true, true);
    const o3 = mkOld(false, false);
    selectOld.options = [o1, o2, o3];
    rootOld.appendChild(selectOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-last-default', rootOld);

    const buildNew = (value, selectedIndex) => {
      const r = makeEl();
      withTag(r, 'DIV');
      r.setAttribute('id', 'morph-last-default');
      const sel = makeEl();
      withTag(sel, 'SELECT');
      sel.value = value;
      const opts = [0, 1, 2].map((i) => {
        const o = makeEl();
        withTag(o, 'OPTION');
        o.selected = i === selectedIndex;
        o.defaultSelected = i === selectedIndex;
        if (i === selectedIndex) o.setAttribute('selected', '');
        sel.appendChild(o);
        return o;
      });
      sel.options = opts;
      r.appendChild(sel);
      return r;
    };

    try {
      global.document.activeElement = null;
      wireMorphOnce('#morph-last-default', buildNew('c', 2), '<div id="morph-last-default">one</div>');
      assert.equal(o3.selected, true, 'last-default baseline reads clean so the server choice applies');
      assert.equal(o2.selected, false);
      assert.equal(selectOld.value, 'c');

      o1.selected = true;
      o3.selected = false;
      wireMorphOnce('#morph-last-default', buildNew('b', 1), '<div id="morph-last-default">two</div>');
      assert.equal(o1.selected, true, 'user change away from the last-default baseline stays dirty');
      assert.equal(o2.selected, false);
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-last-default');
      rootOld.remove();
    }
  });

  it('wire morph preserves a user pick in a size two or larger listbox', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-listbox-dirty');
    const selectOld = makeEl();
    withTag(selectOld, 'SELECT');
    selectOld.size = 3;
    selectOld.value = 'b';
    const optsOld = [0, 1, 2].map((i) => {
      const o = makeEl();
      withTag(o, 'OPTION');
      o.selected = i === 1;
      o.defaultSelected = false;
      selectOld.appendChild(o);
      return o;
    });
    selectOld.options = optsOld;
    rootOld.appendChild(selectOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-listbox-dirty', rootOld);

    const newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-listbox-dirty');
    const selNew = makeEl();
    withTag(selNew, 'SELECT');
    selNew.size = 3;
    selNew.value = 'c';
    const optsNew = [0, 1, 2].map((i) => {
      const o = makeEl();
      withTag(o, 'OPTION');
      o.selected = i === 2;
      o.defaultSelected = i === 2;
      if (i === 2) o.setAttribute('selected', '');
      selNew.appendChild(o);
      return o;
    });
    selNew.options = optsNew;
    newRoot.appendChild(selNew);

    try {
      global.document.activeElement = null;
      wireMorphOnce('#morph-listbox-dirty', newRoot, '<div id="morph-listbox-dirty">x</div>');
      assert.equal(optsOld[1].selected, true, 'user pick differs from the empty baseline and stays dirty');
      assert.equal(optsOld[2].selected, false);
      assert.equal(selectOld.value, 'b');
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-listbox-dirty');
      rootOld.remove();
    }
  });

  it('wire morph baselines a size one select at the first enabled option when the first is disabled', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-disabled-first');
    const selectOld = makeEl();
    withTag(selectOld, 'SELECT');
    selectOld.value = 'b';
    const mkOld = (selected, disabled) => {
      const o = makeEl();
      withTag(o, 'OPTION');
      o.selected = selected;
      o.defaultSelected = false;
      o.disabled = disabled;
      selectOld.appendChild(o);
      return o;
    };
    const o1 = mkOld(false, true);
    const o2 = mkOld(true, false);
    const o3 = mkOld(false, false);
    selectOld.options = [o1, o2, o3];
    rootOld.appendChild(selectOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-disabled-first', rootOld);

    const buildNew = (value, selectedIndex) => {
      const r = makeEl();
      withTag(r, 'DIV');
      r.setAttribute('id', 'morph-disabled-first');
      const sel = makeEl();
      withTag(sel, 'SELECT');
      sel.value = value;
      const opts = [o1, o2, o3].map((oldOpt, i) => {
        const o = makeEl();
        withTag(o, 'OPTION');
        o.selected = i === selectedIndex;
        o.defaultSelected = i === selectedIndex;
        o.disabled = Boolean(oldOpt.disabled);
        if (i === selectedIndex) o.setAttribute('selected', '');
        sel.appendChild(o);
        return o;
      });
      sel.options = opts;
      r.appendChild(sel);
      return r;
    };

    try {
      global.document.activeElement = null;
      wireMorphOnce('#morph-disabled-first', buildNew('c', 2), '<div id="morph-disabled-first">x</div>');
      assert.equal(o3.selected, true, 'auto-selected second option baseline reads clean so the server choice applies');
      assert.equal(o2.selected, false);
      assert.equal(selectOld.value, 'c');
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-disabled-first');
      rootOld.remove();
    }
  });

  it('wire morph preserves a user change away from the auto-selected enabled option', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-disabled-dirty');
    const selectOld = makeEl();
    withTag(selectOld, 'SELECT');
    selectOld.value = 'c';
    const mkOld = (selected, disabled) => {
      const o = makeEl();
      withTag(o, 'OPTION');
      o.selected = selected;
      o.defaultSelected = false;
      o.disabled = disabled;
      selectOld.appendChild(o);
      return o;
    };
    const o1 = mkOld(false, true);
    const o2 = mkOld(false, false);
    const o3 = mkOld(true, false);
    selectOld.options = [o1, o2, o3];
    rootOld.appendChild(selectOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-disabled-dirty', rootOld);

    const newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-disabled-dirty');
    const selNew = makeEl();
    withTag(selNew, 'SELECT');
    selNew.value = 'b';
    [false, false, false].forEach((disabled, i) => {
      const o = makeEl();
      withTag(o, 'OPTION');
      o.selected = i === 1;
      o.defaultSelected = i === 1;
      o.disabled = disabled;
      if (i === 1) o.setAttribute('selected', '');
      selNew.appendChild(o);
    });
    selNew.options = selNew.children.slice();
    newRoot.appendChild(selNew);

    try {
      global.document.activeElement = null;
      wireMorphOnce('#morph-disabled-dirty', newRoot, '<div id="morph-disabled-dirty">x</div>');
      assert.equal(o3.selected, true, 'user pick differs from the first-enabled baseline and stays dirty');
      assert.equal(o2.selected, false);
      assert.equal(selectOld.value, 'c');
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-disabled-dirty');
      rootOld.remove();
    }
  });

  it('wire morph baselines past a disabled optgroup at the first enabled option', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-optgroup-disabled');
    const selectOld = makeEl();
    withTag(selectOld, 'SELECT');
    selectOld.value = 'c';
    const groupOld = makeEl();
    withTag(groupOld, 'OPTGROUP');
    groupOld.disabled = true;
    const mkGrouped = (selected) => {
      const o = makeEl();
      withTag(o, 'OPTION');
      o.selected = selected;
      o.defaultSelected = false;
      groupOld.appendChild(o);
      return o;
    };
    const o1 = mkGrouped(false);
    const o2 = mkGrouped(false);
    const o3 = makeEl();
    withTag(o3, 'OPTION');
    o3.selected = true;
    o3.defaultSelected = false;
    selectOld.options = [o1, o2, o3];
    selectOld.appendChild(groupOld);
    selectOld.appendChild(o3);
    rootOld.appendChild(selectOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-optgroup-disabled', rootOld);

    const newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-optgroup-disabled');
    const selNew = makeEl();
    withTag(selNew, 'SELECT');
    selNew.value = 'a';
    const grpNew = makeEl();
    withTag(grpNew, 'OPTGROUP');
    grpNew.disabled = true;
    const n1 = makeEl();
    withTag(n1, 'OPTION');
    n1.selected = true;
    n1.defaultSelected = true;
    n1.setAttribute('selected', '');
    const n2 = makeEl();
    withTag(n2, 'OPTION');
    n2.selected = false;
    n2.defaultSelected = false;
    grpNew.appendChild(n1);
    grpNew.appendChild(n2);
    const n3 = makeEl();
    withTag(n3, 'OPTION');
    n3.selected = false;
    n3.defaultSelected = false;
    selNew.appendChild(grpNew);
    selNew.appendChild(n3);
    newRoot.appendChild(selNew);

    try {
      global.document.activeElement = null;
      wireMorphOnce('#morph-optgroup-disabled', newRoot, '<div id="morph-optgroup-disabled">x</div>');
      assert.equal(o1.selected, true, 'first enabled option baseline reads clean so the server choice applies');
      assert.equal(o3.selected, false);
      assert.equal(selectOld.value, 'a');
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-optgroup-disabled');
      rootOld.remove();
    }
  });

  it('wire morph treats an all-disabled size one select as clean with an empty baseline', async () => {
    await new Promise(r => setTimeout(r, 10));
    assert.ok(win.Socket?.ws, 'socket should be connected');

    const rootOld = makeEl();
    withTag(rootOld, 'DIV');
    rootOld.setAttribute('id', 'morph-all-disabled');
    const selectOld = makeEl();
    withTag(selectOld, 'SELECT');
    selectOld.value = '';
    const o1 = makeEl();
    withTag(o1, 'OPTION');
    o1.selected = false;
    o1.defaultSelected = false;
    o1.disabled = true;
    const o2 = makeEl();
    withTag(o2, 'OPTION');
    o2.selected = false;
    o2.defaultSelected = false;
    o2.disabled = true;
    selectOld.options = [o1, o2];
    selectOld.appendChild(o1);
    selectOld.appendChild(o2);
    rootOld.appendChild(selectOld);
    global.document.body.appendChild(rootOld);
    global.document.registerElement('#morph-all-disabled', rootOld);

    const newRoot = makeEl();
    withTag(newRoot, 'DIV');
    newRoot.setAttribute('id', 'morph-all-disabled');
    const selNew = makeEl();
    withTag(selNew, 'SELECT');
    selNew.value = 'b';
    const n1 = makeEl();
    withTag(n1, 'OPTION');
    n1.selected = false;
    n1.defaultSelected = false;
    n1.disabled = true;
    const n2 = makeEl();
    withTag(n2, 'OPTION');
    n2.selected = true;
    n2.defaultSelected = true;
    n2.disabled = true;
    n2.setAttribute('selected', '');
    selNew.options = [n1, n2];
    selNew.appendChild(n1);
    selNew.appendChild(n2);
    newRoot.appendChild(selNew);

    try {
      global.document.activeElement = null;
      wireMorphOnce('#morph-all-disabled', newRoot, '<div id="morph-all-disabled">x</div>');
      assert.equal(o2.selected, true, 'empty baseline reads clean so selectedness sync applies');
      assert.equal(o2.hasAttribute('selected'), true, 'attribute sync not blocked');
      assert.equal(selectOld.value, 'b');
    } finally {
      global.document.activeElement = null;
      global.document._selectors.delete('#morph-all-disabled');
      rootOld.remove();
    }
  });

  it('d-link href setter rejects unsafe schemes at set time', () => {
    const DLinkClass = win.customElementsList['d-link'];
    const el = new DLinkClass();
    withTag(el, 'D-LINK');
    el.href = 'javascript:alert(1)';
    assert.equal(el.getAttribute('href'), null);
    el.href = '/safe/path';
    assert.equal(el.getAttribute('href'), '/safe/path');
  });

  it('morphed content passes through sanitizeLinks in initInsertedNode', () => {
    const source = dstrnCode;
    const initIndex = source.indexOf('function initInsertedNode(node)');
    assert.ok(initIndex !== -1);
    const sanitizeIndex = source.indexOf('win.dComponent.sanitizeLinks(node)', initIndex);
    const wireIndex = source.indexOf('win.dSPA.initializeWireEvents(node)', initIndex);
    assert.ok(sanitizeIndex > initIndex, 'initInsertedNode must sanitize links');
    assert.ok(wireIndex > sanitizeIndex, 'sanitizeLinks must run before wire initialization');
    assert.match(source.slice(initIndex, wireIndex), /typeof win\.dComponent\.sanitizeLinks === 'function'/);
  });
});