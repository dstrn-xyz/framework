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
const dComponentCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dComponent.js'), 'utf8');
const dPopoverCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dPopover.js'), 'utf8');
const dComboboxCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dCombobox.js'), 'utf8');

class MockClassList {
  constructor() {
    this._classes = new Set();
  }
  add(...names) {
    names.forEach(n => this._classes.add(n));
  }
  remove(...names) {
    names.forEach(n => this._classes.delete(n));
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
}

class MockNode {
  constructor(tagName = 'DIV') {
    this.tagName = tagName.toUpperCase();
    this.classList = new MockClassList();
    this.style = {};
    this.dataset = {};
    this.childNodes = [];
    this.children = [];
    this.parentNode = null;
    this._attrs = new Map();
    this._listeners = new Map();
  }

  get className() {
    return Array.from(this.classList._classes).join(' ');
  }

  set className(v) {
    this.classList._classes.clear();
    if (v) String(v).split(/\s+/).filter(Boolean).forEach(c => this.classList.add(c));
  }

  cloneNode(deep = true) {
    const clone = new MockNode(this.tagName);
    this._attrs.forEach((v, k) => clone.setAttribute(k, v));
    clone.classList = new MockClassList();
    this.classList._classes.forEach(c => clone.classList.add(c));
    clone.textContent = this.textContent;
    clone._innerHTML = this._innerHTML;
    if (deep) {
      this.children.forEach(c => clone.appendChild(c.cloneNode(true)));
    }
    return clone;
  }

  attachInternals() {
    return {
      setFormValue: () => {},
      form: null
    };
  }

  get isConnected() {
    let curr = this;
    while (curr) {
      if (curr === global.document.body || curr === global.document) return true;
      curr = curr.parentNode;
    }
    return false;
  }

  setAttribute(k, v) {
    const old = this._attrs.get(k);
    this._attrs.set(k, String(v));
    if (typeof this.attributeChangedCallback === 'function' && old !== String(v)) {
      this.attributeChangedCallback(k, old, String(v));
    }
  }

  getAttribute(k) {
    return this._attrs.get(k) ?? null;
  }

  hasAttribute(k) {
    return this._attrs.has(k);
  }

  removeAttribute(k) {
    const old = this._attrs.get(k);
    this._attrs.delete(k);
    if (typeof this.attributeChangedCallback === 'function' && old !== undefined) {
      this.attributeChangedCallback(k, old, null);
    }
  }

  appendChild(child) {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    this.children.push(child);
    if (child.connectedCallback && child.isConnected) {
      child.connectedCallback();
    }
    return child;
  }

  removeChild(child) {
    const idx = this.childNodes.indexOf(child);
    if (idx !== -1) {
      this.childNodes.splice(idx, 1);
      const cIdx = this.children.indexOf(child);
      if (cIdx !== -1) this.children.splice(cIdx, 1);
      child.parentNode = null;
      if (child.disconnectedCallback) child.disconnectedCallback();
    }
    return child;
  }

  remove() {
    if (this.parentNode) {
      this.parentNode.removeChild(this);
    }
  }

  replaceChildren(...newChildren) {
    while (this.childNodes.length) {
      this.removeChild(this.childNodes[0]);
    }
    newChildren.forEach(c => {
      if (c instanceof MockFragment) {
        c.children.forEach(fc => this.appendChild(fc));
      } else {
        this.appendChild(c);
      }
    });
  }

  set innerHTML(html) {
    this._innerHTML = html;
    this._textContent = html;
    this.childNodes = [];
    this.children = [];
    this._parseHTML(html);
  }

  get innerHTML() {
    return this._innerHTML || '';
  }

  set textContent(text) {
    this._textContent = text;
    this._innerHTML = text;
  }

  get textContent() {
    return this._textContent || '';
  }

  _parseHTML(html) {
    if (html.includes('combo')) {
      const combo = new MockNode('DIV');
      combo.classList.add('combo', 'border-s');
      const span = new MockNode('SPAN');
      span.classList.add('selected', 'placeholder');
      const i = new MockNode('I');
      i.classList.add('dstrn-angle-small-down');
      combo.appendChild(span);
      combo.appendChild(i);
      this.appendChild(combo);

      const dropdown = new MockNode('DIV');
      dropdown.classList.add('dropdown', 'border-s');
      const options = new MockNode('DIV');
      options.classList.add('options', 'options-vertical');
      dropdown.appendChild(options);
      this.appendChild(dropdown);
    }
  }

  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }

  querySelectorAll(sel) {
    const results = [];
    const walk = (node) => {
      if (node !== this) {
        if (sel === 'option' && (node.tagName === 'OPTION' || node.constructor?.tag === 'option')) results.push(node);
        else if (sel === '.combo' && node.classList.contains('combo')) results.push(node);
        else if (sel === '.selected' && node.classList.contains('selected')) results.push(node);
        else if (sel === '.dropdown' && node.classList.contains('dropdown')) results.push(node);
        else if (sel === '.options' && node.classList.contains('options')) results.push(node);
        else if (sel === '.option' && node.classList.contains('option')) results.push(node);
        else if (sel === 'd-combobox' && (node.tagName === 'D-COMBOBOX' || node.constructor?.tag === 'd-combobox')) results.push(node);
        else if (sel === 'd-popover' && node.constructor?.tag === 'd-popover') results.push(node);
        else if (sel === 'input[type="search"]' && node.tagName === 'INPUT') results.push(node);
        else if (sel === '.add-input' && node.classList.contains('add-input')) results.push(node);
        else if (sel === '.add-btn' && node.classList.contains('add-btn')) results.push(node);
      }
      for (const child of node.children) {
        walk(child);
      }
    };
    walk(this);
    return results;
  }

  closest(sel) {
    let curr = this;
    while (curr) {
      if (sel === '.option' && curr.classList.contains('option')) return curr;
      if (sel === 'd-combobox' && (curr.tagName === 'D-COMBOBOX' || curr.constructor?.tag === 'd-combobox')) return curr;
      curr = curr.parentNode;
    }
    return null;
  }

  contains(target) {
    let curr = target;
    while (curr) {
      if (curr === this) return true;
      curr = curr.parentNode;
    }
    return false;
  }

  addEventListener(type, handler, opts) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    const capture = opts === true || Boolean(opts && opts.capture);
    this._listeners.get(type).push({ handler, capture });
  }

  removeEventListener(type, handler, opts) {
    const list = this._listeners.get(type);
    if (!list) return;
    const capture = opts === true || Boolean(opts && opts.capture);
    const idx = list.findIndex(entry => entry.handler === handler && entry.capture === capture);
    if (idx !== -1) list.splice(idx, 1);
  }

  dispatchEvent(event) {
    event.target = this;
    const path = [];
    let curr = this;
    while (curr) {
      path.push(curr);
      curr = curr.parentNode;
    }
    const run = (node, capture) => {
      const list = node._listeners.get(event.type);
      if (!list) return;
      for (const entry of [...list]) {
        if (entry.capture === capture) entry.handler.call(node, event);
      }
    };
    for (let i = path.length - 1; i >= 0 && !event.cancelBubble; i--) run(path[i], true);
    for (let i = 0; i < path.length && !event.cancelBubble; i++) run(path[i], false);
    return true;
  }

  getBoundingClientRect() {
    return { top: 100, bottom: 140, left: 50, right: 250, width: 200, height: 40 };
  }

  focus() {}
  scrollIntoView() {}
}

class MockFragment {
  constructor() {
    this.children = [];
  }
  appendChild(child) {
    this.children.push(child);
  }
}

describe('dCombobox multi instance behavior', () => {
  let customRegistry = new Map();

  beforeEach(() => {
    customRegistry.clear();

    global.Node = MockNode;
    global.HTMLElement = MockNode;
    global.FileList = class {};
    global.File = class {};
    global.CustomEvent = class {
      constructor(type, opts = {}) {
        this.type = type;
        this.detail = opts.detail;
        this.bubbles = opts.bubbles ?? false;
        this.cancelable = opts.cancelable ?? false;
        this.cancelBubble = false;
        this.defaultPrevented = false;
      }
      stopPropagation() { this.cancelBubble = true; }
      preventDefault() { this.defaultPrevented = true; }
    };
    global.Event = class {
      constructor(type, opts = {}) {
        this.type = type;
        this.bubbles = opts.bubbles ?? false;
        this.cancelable = opts.cancelable ?? false;
        this.cancelBubble = false;
        this.defaultPrevented = false;
      }
      stopPropagation() { this.cancelBubble = true; }
      preventDefault() { this.defaultPrevented = true; }
    };

    const windowNode = new MockNode('#window');
    const doc = new MockNode('#document');
    const docBody = new MockNode('BODY');
    doc.appendChild(docBody);
    doc.body = docBody;
    doc.createElement = (tag) => new MockNode(tag);
    doc.createDocumentFragment = () => new MockFragment();
    windowNode.appendChild(doc);

    global.document = doc;
    global.window = {
      innerWidth: 1024,
      innerHeight: 768,
      scrollX: 0,
      scrollY: 0,
      addEventListener: (type, cb, opts) => windowNode.addEventListener(type, cb, opts),
      removeEventListener: (type, cb, opts) => windowNode.removeEventListener(type, cb, opts),
      dispatchEvent: (e) => windowNode.dispatchEvent(e),
      getComputedStyle: () => ({ fontSize: '14px' }),
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      requestAnimationFrame: (cb) => {
        return setTimeout(cb, 0);
      },
      cancelAnimationFrame: (id) => clearTimeout(id)
    };

    global.requestAnimationFrame = global.window.requestAnimationFrame;
    global.cancelAnimationFrame = global.window.cancelAnimationFrame;

    global.customElements = {
      define: (tag, klass) => { customRegistry.set(tag, klass); },
      get: (tag) => customRegistry.get(tag)
    };

    const runCmp = new Function('window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'requestAnimationFrame', 'cancelAnimationFrame', 'FileList', 'File', dComponentCode);
    runCmp(global.window, global.document, global.HTMLElement, global.customElements, global.CustomEvent, global.Event, global.requestAnimationFrame, global.cancelAnimationFrame, global.FileList, global.File);
    global.dComponent = global.window.dComponent;

    const runPopover = new Function('window', 'document', 'dComponent', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'requestAnimationFrame', 'cancelAnimationFrame', 'FileList', 'File', dPopoverCode);
    runPopover(global.window, global.document, global.dComponent, global.HTMLElement, global.customElements, global.CustomEvent, global.Event, global.requestAnimationFrame, global.cancelAnimationFrame, global.FileList, global.File);

    const runCombo = new Function('window', 'document', 'dComponent', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'requestAnimationFrame', 'cancelAnimationFrame', 'FileList', 'File', dComboboxCode);
    runCombo(global.window, global.document, global.dComponent, global.HTMLElement, global.customElements, global.CustomEvent, global.Event, global.requestAnimationFrame, global.cancelAnimationFrame, global.FileList, global.File);
  });

  afterEach(() => {
    delete global.window;
    delete global.document;
    delete global.HTMLElement;
    delete global.customElements;
    delete global.CustomEvent;
    delete global.Event;
    delete global.Node;
    delete global.dComponent;
    delete globalThis.haptic;
    delete global.requestAnimationFrame;
    delete global.cancelAnimationFrame;
    delete global.FileList;
    delete global.File;
  });

  it('renders multiple comboboxes independently without cross pollution', async () => {
    const ComboboxClass = customRegistry.get('d-combobox');
    const combo1 = new ComboboxClass();
    const combo2 = new ComboboxClass();

    combo1.options = [
      { value: 'dark', text: 'dark' },
      { value: 'light', text: 'light' }
    ];
    combo2.options = [
      { value: 'iad', text: 'us-east' },
      { value: 'fra', text: 'eu-central' }
    ];

    global.document.body.appendChild(combo1);
    global.document.body.appendChild(combo2);

    await new Promise(r => setTimeout(r, 20));

    assert.equal(combo1.options.length, 2);
    assert.equal(combo2.options.length, 2);
    assert.equal(combo1.options[0].value, 'dark');
    assert.equal(combo2.options[0].value, 'iad');
  });

  it('opening one combobox automatically closes any other open combobox', async () => {
    const ComboboxClass = customRegistry.get('d-combobox');
    const combo1 = new ComboboxClass();
    const combo2 = new ComboboxClass();

    combo1.options = [{ value: 'a', text: 'option a' }];
    combo2.options = [{ value: 'b', text: 'option b' }];

    global.document.body.appendChild(combo1);
    global.document.body.appendChild(combo2);

    await new Promise(r => setTimeout(r, 20));

    const toggle = (combo) => combo.querySelector('.combo').dispatchEvent(new global.Event('click', { bubbles: true }));

    toggle(combo1);
    assert.equal(combo1.classList.contains('open'), true);
    assert.equal(combo2.classList.contains('open'), false);

    toggle(combo2);
    assert.equal(combo1.classList.contains('open'), false);
    assert.equal(combo2.classList.contains('open'), true);
  });

  it('selecting an option updates only that instance and dispatches change event', async () => {
    const ComboboxClass = customRegistry.get('d-combobox');
    const combo1 = new ComboboxClass();
    const combo2 = new ComboboxClass();

    combo1.placeholder = 'select one';
    combo2.placeholder = 'select two';
    combo1.options = [{ value: '1', text: 'one' }, { value: '2', text: 'two' }];
    combo2.options = [{ value: 'x', text: 'ex' }, { value: 'y', text: 'why' }];

    global.document.body.appendChild(combo1);
    global.document.body.appendChild(combo2);

    await new Promise(r => setTimeout(r, 20));

    assert.equal(combo1.value, null);
    assert.equal(combo2.value, null);

    let combo1Changed = null;
    let combo2Changed = null;

    combo1.addEventListener('change', e => { combo1Changed = e.detail; });
    combo2.addEventListener('change', e => { combo2Changed = e.detail; });

    combo1.querySelector('.combo').dispatchEvent(new global.Event('click', { bubbles: true }));
    combo1.querySelectorAll('.option')[1].dispatchEvent(new global.Event('click', { bubbles: true }));

    assert.equal(combo1.value, '2');
    assert.equal(combo1Changed, '2');
    assert.equal(combo2.value, null);
    assert.equal(combo2Changed, null);
    assert.equal(combo1.querySelector('.selected').textContent, 'two');
    assert.equal(combo1.classList.contains('open'), false);

    combo2.querySelector('.combo').dispatchEvent(new global.Event('click', { bubbles: true }));
    combo2.querySelectorAll('.option')[0].dispatchEvent(new global.Event('click', { bubbles: true }));

    assert.equal(combo2.value, 'x');
    assert.equal(combo2Changed, 'x');
    assert.equal(combo1.value, '2');
    assert.equal(combo2.querySelector('.selected').textContent, 'ex');
  });

  it('parses child options with selected attribute correctly', async () => {
    const ComboboxClass = customRegistry.get('d-combobox');
    const combo = new ComboboxClass();

    const opt1 = new MockNode('OPTION');
    opt1.setAttribute('value', 'v1');
    opt1.textContent = 'first';

    const opt2 = new MockNode('OPTION');
    opt2.setAttribute('value', 'v2');
    opt2.setAttribute('selected', '');
    opt2.textContent = 'second';

    combo.appendChild(opt1);
    combo.appendChild(opt2);

    global.document.body.appendChild(combo);

    await new Promise(r => setTimeout(r, 20));

    assert.equal(combo.value, 'v2');
    assert.equal(combo.options.length, 2);
  });

  it('handles setting value before mount without skipping component initialization', async () => {
    const ComboboxClass = customRegistry.get('d-combobox');
    const combo = new ComboboxClass();

    const opt1 = new MockNode('OPTION');
    opt1.setAttribute('value', 'dark');
    opt1.textContent = 'dark';

    const opt2 = new MockNode('OPTION');
    opt2.setAttribute('value', 'light');
    opt2.textContent = 'light';

    combo.appendChild(opt1);
    combo.appendChild(opt2);

    global.document.body.appendChild(combo);

    combo.value = 'light';
    assert.equal(combo.value, 'light');

    await new Promise(r => setTimeout(r, 20));

    assert.equal(combo.value, 'light');
    assert.equal(combo.options.length, 2);
    assert.equal(combo.querySelector('.selected').textContent, 'light');
    assert.equal(combo.querySelector('.selected').classList.contains('placeholder'), false);

    combo.value = 'dark';
    assert.equal(combo.value, 'dark');
    assert.equal(combo.querySelector('.selected').textContent, 'dark');
  });

  it('handles setting value to custom string not present in initial options', async () => {
    const ComboboxClass = customRegistry.get('d-combobox');
    const combo = new ComboboxClass();

    combo.options = [
      { value: '1h', text: '1 hour' },
      { value: '24h', text: '24 hours' }
    ];

    global.document.body.appendChild(combo);

    await new Promise(r => setTimeout(r, 20));

    combo.value = 'custom';
    assert.equal(combo.value, 'custom');
    const selected = combo.querySelector('.selected');
    assert.equal(selected.textContent, 'custom');
    assert.equal(selected.classList.contains('placeholder'), false);
  });

  it('renders options safely by default and only parses HTML when html is true', async () => {
    const ComboboxClass = customRegistry.get('d-combobox');
    const combo = new ComboboxClass();
    combo.options = [
      { value: '1', text: '<script>alert(1)</script>' },
      { value: '2', content: '<b>bold</b>', html: true }
    ];

    global.document.body.appendChild(combo);
    await new Promise(r => setTimeout(r, 20));

    const optionEls = combo.querySelectorAll('.option');
    assert.equal(optionEls.length, 2);
    assert.equal(optionEls[0].textContent, '<script>alert(1)</script>');
    assert.equal(optionEls[0].querySelector('script'), null);
    assert.equal(optionEls[1].textContent.includes('<b>bold</b>'), false);

    const boldChild = new MockNode('B');
    boldChild.textContent = 'bold';

    const childCombo = new ComboboxClass();
    const plain = new MockNode('OPTION');
    plain.setAttribute('value', 'plain');
    plain.textContent = 'plain';
    const markup = new MockNode('OPTION');
    markup.setAttribute('value', 'markup');
    markup.textContent = 'bold';
    markup.appendChild(boldChild);
    childCombo.appendChild(plain);
    childCombo.appendChild(markup);

    global.document.body.appendChild(childCombo);
    await new Promise(r => setTimeout(r, 20));

    assert.equal(childCombo.options.length, 2);
    assert.equal(childCombo.options[1].text, 'bold');

    const rendered = childCombo.querySelectorAll('.option');
    assert.equal(rendered[0].children.length, 0);
    assert.equal(rendered[1].children.length, 1);
    assert.equal(rendered[1].children[0].tagName, 'B');
    assert.equal(rendered[1].children[0].textContent, 'bold');
  });

  it('cleans up popover, scroll listener, and open state on destroy', async () => {
    const ComboboxClass = customRegistry.get('d-combobox');
    const combo = new ComboboxClass();
    combo.options = [
      { value: '1', text: 'one' },
      { value: '2', text: 'two' }
    ];

    global.document.body.appendChild(combo);
    await new Promise(r => setTimeout(r, 10));

    const popover = combo.querySelector('d-popover');
    const main = combo.querySelector('.combo');
    assert.ok(popover, 'combobox must build a popover');
    assert.equal(combo.querySelectorAll('.option').length, 2, 'combobox must render its options');
    assert.equal(popover.isOpened, false);

    main.dispatchEvent(new global.Event('click', { bubbles: true }));
    assert.equal(combo.classList.contains('open'), true);
    assert.equal(popover.isOpened, true);

    let scrollListenersRemoved = false;
    const origRemove = global.window.removeEventListener;
    global.window.removeEventListener = (type, fn, opts) => {
      if (type === 'scroll' || type === 'resize') {
        scrollListenersRemoved = true;
      }
      return origRemove(type, fn, opts);
    };

    try {
      combo.destroy();
      assert.equal(popover.isOpened, false, 'popover must be closed on destroy');
      assert.equal(scrollListenersRemoved, true, 'window scroll and resize listeners must be unbound');

      main.dispatchEvent(new global.Event('click', { bubbles: true }));
      assert.equal(combo.classList.contains('open'), false, 'destroyed combobox must not reopen');
    } finally {
      global.window.removeEventListener = origRemove;
    }
  });

  it('re attaches popover interaction on connected hook after destroy', async () => {
    const ComboboxClass = customRegistry.get('d-combobox');
    const combo = new ComboboxClass();
    combo.options = [
      { value: '1', text: 'one' }
    ];

    global.document.body.appendChild(combo);
    await new Promise(r => setTimeout(r, 10));

    const popover = combo.querySelector('d-popover');
    const main = combo.querySelector('.combo');

    combo.destroy();
    main.dispatchEvent(new global.Event('click', { bubbles: true }));
    assert.equal(combo.classList.contains('open'), false, 'destroyed combobox must ignore clicks');

    combo.connected();
    assert.equal(popover.parentNode, combo, 'popover must stay attached to the host');

    main.dispatchEvent(new global.Event('click', { bubbles: true }));
    assert.equal(combo.classList.contains('open'), true);
    assert.equal(popover.isOpened, true);
  });

  it('stops click event propagation when selecting an option or adding an item', async () => {
    const ComboboxClass = customRegistry.get('d-combobox');
    const combo = new ComboboxClass();
    combo.options = [{ value: '1', text: 'one' }];
    combo.allowInput = true;

    global.document.body.appendChild(combo);
    await new Promise(r => setTimeout(r, 20));

    let windowClicks = 0;
    global.window.addEventListener('click', () => { windowClicks++; });

    const main = combo.querySelector('.combo');
    main.dispatchEvent(new global.Event('click', { bubbles: true }));
    assert.equal(combo.classList.contains('open'), true);
    assert.equal(windowClicks, 0, 'opening the panel must not bubble past the component');

    combo.querySelectorAll('.option')[0].dispatchEvent(new global.Event('click', { bubbles: true }));
    assert.equal(combo.value, '1');
    assert.equal(windowClicks, 0, 'selecting an option must not bubble past the component');

    main.dispatchEvent(new global.Event('click', { bubbles: true }));
    const addInput = combo.querySelector('.add-input');
    addInput.value = 'custom';
    combo.querySelector('.add-btn').dispatchEvent(new global.Event('click', { bubbles: true }));

    assert.equal(combo.value, 'custom');
    assert.equal(windowClicks, 0, 'adding an item must not bubble past the component');
  });

  it('fires a selection haptic when toggling the panel by click', async () => {
    const ComboboxClass = customRegistry.get('d-combobox');
    const combo = new ComboboxClass();
    combo.options = [{ value: '1', text: 'one' }];

    global.document.body.appendChild(combo);
    await new Promise(r => setTimeout(r, 20));

    const hapticCalls = [];
    globalThis.haptic = (type, target) => hapticCalls.push({ type, target });

    const main = combo.querySelector('.combo');
    main.dispatchEvent(new global.Event('click', { bubbles: true }));

    assert.equal(hapticCalls.length, 1);
    assert.equal(hapticCalls[0].type, 'selection');
    assert.equal(hapticCalls[0].target, combo);
    assert.equal(combo.classList.contains('open'), true);

    main.dispatchEvent(new global.Event('click', { bubbles: true }));

    assert.equal(hapticCalls.length, 2);
    assert.equal(combo.classList.contains('open'), false);

    delete globalThis.haptic;
  });

  it('fires a selection haptic when selecting an option', async () => {
    const ComboboxClass = customRegistry.get('d-combobox');
    const combo = new ComboboxClass();
    combo.options = [{ value: '1', text: 'one' }, { value: '2', text: 'two' }];

    global.document.body.appendChild(combo);
    await new Promise(r => setTimeout(r, 20));

    combo.querySelector('.combo').dispatchEvent(new global.Event('click', { bubbles: true }));

    const hapticCalls = [];
    globalThis.haptic = (type, target) => hapticCalls.push({ type, target });

    combo.querySelectorAll('.option')[1].dispatchEvent(new global.Event('click', { bubbles: true }));

    assert.equal(hapticCalls.length, 1);
    assert.equal(hapticCalls[0].type, 'selection');
    assert.equal(hapticCalls[0].target, combo);
    assert.equal(combo.value, '2');

    delete globalThis.haptic;
  });

  it('fires a selection haptic when the keyboard opens the panel', async () => {
    const ComboboxClass = customRegistry.get('d-combobox');
    const combo = new ComboboxClass();
    combo.options = [{ value: '1', text: 'one' }];

    global.document.body.appendChild(combo);
    await new Promise(r => setTimeout(r, 20));

    const hapticCalls = [];
    globalThis.haptic = (type, target) => hapticCalls.push({ type, target });

    const keyEvent = new global.Event('keydown', { bubbles: true });
    keyEvent.key = 'ArrowDown';
    combo.querySelector('.combo').dispatchEvent(keyEvent);

    assert.equal(hapticCalls.length, 1);
    assert.equal(hapticCalls[0].type, 'selection');
    assert.equal(hapticCalls[0].target, combo);
    assert.equal(combo.classList.contains('open'), true);

    delete globalThis.haptic;
  });

  it('does not fire haptics while the combobox is disabled', async () => {
    const ComboboxClass = customRegistry.get('d-combobox');
    const combo = new ComboboxClass();
    combo.options = [{ value: '1', text: 'one' }];

    global.document.body.appendChild(combo);
    await new Promise(r => setTimeout(r, 20));

    combo.disabled = true;

    const hapticCalls = [];
    globalThis.haptic = (type, target) => hapticCalls.push({ type, target });

    const main = combo.querySelector('.combo');
    main.dispatchEvent(new global.Event('click', { bubbles: true }));
    const keyEvent = new global.Event('keydown', { bubbles: true });
    keyEvent.key = 'ArrowDown';
    main.dispatchEvent(keyEvent);

    assert.equal(hapticCalls.length, 0);
    assert.equal(combo.classList.contains('open'), false);

    delete globalThis.haptic;
  });
});