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
const dFileInputCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dFileInput.js'), 'utf8');
const dImageInputCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dImageInput.js'), 'utf8');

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
}

class MockNode {
  constructor(tagName = 'DIV') {
    this.tagName = tagName.toUpperCase();
    this.classList = new MockClassList();
    this.style = {};
    this.childNodes = [];
    this.children = [];
    this.parentNode = null;
    this._attrs = new Map();
    this._listeners = new Map();
  }

  cloneNode(deep = true) {
    const clone = new MockNode(this.tagName);
    this._attrs.forEach((v, k) => clone.setAttribute(k, v));
    this.classList._classes.forEach(c => clone.classList.add(c));
    if (deep) {
      this.children.forEach(c => clone.appendChild(c.cloneNode(true)));
    }
    return clone;
  }

  attachInternals() {
    return {
      setFormValue: (val) => {
        this._lastFormValue = val;
      },
      form: null
    };
  }

  get isConnected() {
    let curr = this;
    while (curr) {
      if (curr === global.document?.body || curr === global.document) return true;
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
    this._attrs.delete(k);
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    this.childNodes.push(child);
    if (typeof child.connectedCallback === 'function' && this.isConnected) {
      child.connectedCallback();
    }
    return child;
  }

  get firstChild() {
    return this.childNodes[0] || null;
  }

  removeChild(child) {
    const idx = this.children.indexOf(child);
    if (idx !== -1) this.children.splice(idx, 1);
    const nIdx = this.childNodes.indexOf(child);
    if (nIdx !== -1) this.childNodes.splice(nIdx, 1);
    child.parentNode = null;
    return child;
  }

  replaceChildren(...nodes) {
    while (this.firstChild) this.removeChild(this.firstChild);
    for (const node of nodes) {
      if (node) this.appendChild(node);
    }
  }

  querySelector(sel) {
    if (sel === 'input') return this.children.find(c => c.tagName === 'INPUT') || new MockNode('INPUT');
    return new MockNode('DIV');
  }

  querySelectorAll() {
    return [];
  }

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }

  removeEventListener(type, fn) {
    if (!this._listeners.has(type)) return;
    const arr = this._listeners.get(type).filter(f => f !== fn);
    this._listeners.set(type, arr);
  }

  dispatchEvent(event) {
    const list = this._listeners.get(event.type) || [];
    list.forEach(fn => fn.call(this, event));
    return true;
  }
}

class MockFile {
  constructor(bits, name, options = {}) {
    this.bits = bits;
    this.name = name;
    this.size = bits.reduce((acc, b) => acc + (typeof b === 'string' ? b.length : (b.byteLength || 0)), 0);
    this.type = options.type || '';
  }
}

class MockFormData {
  constructor() {
    this._entries = [];
  }
  append(k, v) {
    this._entries.push([k, v]);
  }
  get(k) {
    const entry = this._entries.find(([key]) => key === k);
    return entry ? entry[1] : null;
  }
  getAll(k) {
    return this._entries.filter(([key]) => key === k).map(e => e[1]);
  }
  entries() {
    return this._entries[Symbol.iterator]();
  }
}

describe('dFileInput and dComponent form value sync', () => {
  let customRegistry = new Map();

  beforeEach(() => {
    customRegistry.clear();

    global.Node = MockNode;
    global.HTMLElement = MockNode;
    global.File = MockFile;
    global.FileList = class { };
    global.FormData = MockFormData;
    global.CustomEvent = class {
      constructor(type, opts = {}) {
        this.type = type;
        this.detail = opts.detail;
        this.bubbles = opts.bubbles ?? false;
      }
    };
    global.Event = class {
      constructor(type, opts = {}) {
        this.type = type;
        this.bubbles = opts.bubbles ?? false;
      }
    };
    global.URL = {
      createObjectURL: () => 'blob:mock-url',
      revokeObjectURL: () => { }
    };

    const doc = new MockNode('#document');
    const docBody = new MockNode('BODY');
    doc.appendChild(docBody);
    doc.body = docBody;
    doc.createElement = (tag) => new MockNode(tag);

    global.document = doc;
    global.window = {
      document: doc,
      setTimeout: (fn, ms) => setTimeout(fn, ms),
      clearTimeout: (id) => clearTimeout(id),
      setInterval: (fn, ms) => setInterval(fn, ms),
      clearInterval: (id) => clearInterval(id),
      requestAnimationFrame: (cb) => setTimeout(cb, 0),
      cancelAnimationFrame: (id) => clearTimeout(id)
    };

    global.requestAnimationFrame = global.window.requestAnimationFrame;
    global.cancelAnimationFrame = global.window.cancelAnimationFrame;

    global.customElements = {
      define: (tag, klass) => { customRegistry.set(tag.toLowerCase(), klass); },
      get: (tag) => customRegistry.get(tag.toLowerCase())
    };

    const runCmp = new Function('window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'requestAnimationFrame', 'cancelAnimationFrame', 'FileList', 'File', 'FormData', dComponentCode);
    runCmp(global.window, global.document, global.HTMLElement, global.customElements, global.CustomEvent, global.Event, global.requestAnimationFrame, global.cancelAnimationFrame, global.FileList, global.File, global.FormData);

    const runFile = new Function('window', 'document', 'dComponent', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'requestAnimationFrame', 'cancelAnimationFrame', 'FileList', 'File', 'FormData', dFileInputCode);
    runFile(global.window, global.document, global.window.dComponent, global.HTMLElement, global.customElements, global.CustomEvent, global.Event, global.requestAnimationFrame, global.cancelAnimationFrame, global.FileList, global.File, global.FormData);

    const runImage = new Function('window', 'document', 'dComponent', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'requestAnimationFrame', 'cancelAnimationFrame', 'FileList', 'File', 'FormData', dImageInputCode);
    runImage(global.window, global.document, global.window.dComponent, global.HTMLElement, global.customElements, global.CustomEvent, global.Event, global.requestAnimationFrame, global.cancelAnimationFrame, global.FileList, global.File, global.FormData);
  });

  afterEach(async () => {
    await new Promise(r => setTimeout(r, 10));
    delete global.window;
    delete global.document;
    delete global.HTMLElement;
    delete global.customElements;
    delete global.CustomEvent;
    delete global.Event;
    delete global.Node;
    delete global.requestAnimationFrame;
    delete global.cancelAnimationFrame;
    delete global.FileList;
    delete global.File;
    delete global.FormData;
    delete global.URL;
  });

  it('syncs single file under element name attribute in dImageInput', () => {
    const ImageKlass = global.customElements.get('d-image-input');
    const el = new ImageKlass();
    el.setAttribute('name', 'avatar');
    global.document.body.appendChild(el);

    const file = new MockFile(['img'], 'photo.png');
    el.value = file;

    assert.ok(el._lastFormValue instanceof MockFile);
    assert.strictEqual(el._lastFormValue.name, 'photo.png');
  });

  it('syncs multiple files under element name attribute in dFileInput', () => {
    const FileKlass = global.customElements.get('d-file-input');
    const el = new FileKlass();
    el.setAttribute('name', 'attachments');
    el.setAttribute('multiple', 'true');
    global.document.body.appendChild(el);

    const file1 = new MockFile(['hello'], 'doc1.pdf');
    const file2 = new MockFile(['world'], 'doc2.pdf');
    el.value = [file1, file2];

    assert.ok(el._lastFormValue instanceof MockFormData);
    const attached = el._lastFormValue.getAll('attachments');
    assert.strictEqual(attached.length, 2);
    assert.strictEqual(attached[0].name, 'doc1.pdf');
    assert.strictEqual(attached[1].name, 'doc2.pdf');
    assert.strictEqual(el._lastFormValue.getAll('value').length, 0);
  });

  it('syncs single file under element name attribute in dFileInput', () => {
    const FileKlass = global.customElements.get('d-file-input');
    const el = new FileKlass();
    el.setAttribute('name', 'resume');
    global.document.body.appendChild(el);

    const file = new MockFile(['resume'], 'resume.pdf');
    el.value = file;

    assert.ok(el._lastFormValue instanceof MockFile);
    assert.strictEqual(el._lastFormValue.name, 'resume.pdf');
  });

  it('clears form value when file input is reset', () => {
    const FileKlass = global.customElements.get('d-file-input');
    const el = new FileKlass();
    el.setAttribute('name', 'resume');
    global.document.body.appendChild(el);

    el.value = new MockFile(['resume'], 'resume.pdf');
    assert.ok(el._lastFormValue instanceof MockFile);

    el.reset();
    assert.strictEqual(el._lastFormValue, null);
  });

  it('handles preview assignment on dImageInput before mount without throwing', () => {
    const ImageKlass = global.customElements.get('d-image-input');
    const el = new ImageKlass();

    assert.doesNotThrow(() => {
      el.preview = 'https://dstrn.xyz/avatar.png';
    });
    assert.strictEqual(el.preview, 'https://dstrn.xyz/avatar.png');

    global.document.body.appendChild(el);
    if (typeof el.mount === 'function') el.mount();

    assert.strictEqual(el.preview, 'https://dstrn.xyz/avatar.png');
    if (el._img) {
      assert.strictEqual(el._img.src, 'https://dstrn.xyz/avatar.png');
      assert.ok(el._img.classList.contains('visible'));
    }
  });

  it('handles preview assignment on dImageInput after mount', () => {
    const ImageKlass = global.customElements.get('d-image-input');
    const el = new ImageKlass();
    global.document.body.appendChild(el);
    if (typeof el.mount === 'function') el.mount();

    assert.doesNotThrow(() => {
      el.preview = 'https://dstrn.xyz/photo.jpg';
    });
    assert.strictEqual(el.preview, 'https://dstrn.xyz/photo.jpg');
    if (el._img) {
      assert.strictEqual(el._img.src, 'https://dstrn.xyz/photo.jpg');
      assert.ok(el._img.classList.contains('visible'));
    }
  });
});

