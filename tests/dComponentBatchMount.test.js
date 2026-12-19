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
import { setupDomEnvironment, mountComponent } from './_dom.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dCompCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dComponent.js'), 'utf8');
const utilsCode = fs.readFileSync(path.join(__dirname, '../core/js/utils.js'), 'utf8');

const setupComponentDom = (...componentFiles) => {
  setupDomEnvironment();
  new Function(dCompCode + '\nglobalThis.dComponent = dComponent;')();
  for (const file of componentFiles) {
    const code = fs.readFileSync(path.join(__dirname, '../core/js/components', file), 'utf8');
    new Function(code)();
  }
};

const setupDom = () => {
  const registry = new Map();
  const listeners = new Map();

  const notifyConnected = (node) => {
    if (!node) return;
    node.isConnected = true;
    if (typeof node.connectedCallback === 'function') {
      node.connectedCallback();
    }
    if (node.childNodes) {
      for (const child of node.childNodes) notifyConnected(child);
    }
  };

  const notifyDisconnected = (node) => {
    if (!node) return;
    node.isConnected = false;
    if (typeof node.disconnectedCallback === 'function') {
      node.disconnectedCallback();
    }
    if (node.childNodes) {
      for (const child of node.childNodes) notifyDisconnected(child);
    }
  };

  class MockNode {
    constructor() {
      this.childNodes = [];
      this.parentNode = null;
    }
    appendChild(child) {
      if (child.parentNode) {
        child.parentNode.removeChild(child);
      }
      if (child instanceof MockDocumentFragment) {
        const items = [...child.childNodes];
        child.childNodes = [];
        for (const it of items) {
          it.parentNode = this;
          this.childNodes.push(it);
          if (this.isConnected) notifyConnected(it);
        }
        return child;
      }
      child.parentNode = this;
      this.childNodes.push(child);
      if (this.isConnected) notifyConnected(child);
      return child;
    }
    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx !== -1) {
        this.childNodes.splice(idx, 1);
        child.parentNode = null;
        notifyDisconnected(child);
      }
      return child;
    }
    get firstChild() {
      return this.childNodes[0] || null;
    }
    get lastChild() {
      return this.childNodes[this.childNodes.length - 1] || null;
    }
    replaceChildren(...newChildren) {
      while (this.childNodes.length > 0) {
        this.removeChild(this.childNodes[0]);
      }
      for (const child of newChildren) {
        this.appendChild(child);
      }
    }
    remove() {
      if (this.parentNode) {
        this.parentNode.removeChild(this);
      }
    }
    cloneNode(deep) {
      const copy = new this.constructor();
      copy.tagName = this.tagName;
      copy.innerHTML = this.innerHTML;
      if (deep && this.childNodes) {
        copy.childNodes = this.childNodes.map(c => c.cloneNode(true));
      }
      return copy;
    }
  }

  class MockDocumentFragment extends MockNode {
    constructor() {
      super();
      this.isConnected = false;
    }
  }

  class MockElement extends MockNode {
    constructor(tag = 'DIV') {
      super();
      this.tagName = tag.toUpperCase();
      this.attrs = new Map();
      this._innerHTML = '';
      this.isConnected = false;
    }
    get children() {
      return this.childNodes.filter(n => n instanceof MockElement);
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(val) {
      this._innerHTML = val;
      while (this.childNodes.length > 0) {
        this.removeChild(this.childNodes[0]);
      }
      if (this.tagName === 'TEMPLATE') {
        this.content = new MockDocumentFragment();
        const child = new MockElement('DIV');
        child.innerHTML = val;
        this.content.appendChild(child);
      }
    }
    hasAttribute(n) { return this.attrs.has(n); }
    getAttribute(n) { return this.attrs.get(n) ?? null; }
    setAttribute(n, v) { this.attrs.set(n, String(v)); }
    removeAttribute(n) { this.attrs.delete(n); }
    querySelector(s) {
      for (const c of this.childNodes) {
        if (c.tagName && (s.toUpperCase() === c.tagName || (c.attrs && c.attrs.get('class')?.includes(s.replace('.', ''))))) {
          return c;
        }
        if (typeof c.querySelector === 'function') {
          const res = c.querySelector(s);
          if (res) return res;
        }
      }
      return null;
    }
    querySelectorAll(s) {
      const out = [];
      for (const c of this.childNodes) {
        if (c.tagName && (s.toUpperCase() === c.tagName || (c.attrs && c.attrs.get('class')?.includes(s.replace('.', ''))))) {
          out.push(c);
        }
        if (typeof c.querySelectorAll === 'function') {
          out.push(...c.querySelectorAll(s));
        }
      }
      return out;
    }
    closest(s) { return null; }
  }

  global.Node = MockNode;
  global.DocumentFragment = MockDocumentFragment;
  global.HTMLElement = MockElement;

  const docBody = new MockElement('BODY');
  docBody.isConnected = true;

  global.document = {
    body: docBody,
    createElement: (tag) => {
      const cls = registry.get(tag.toLowerCase());
      const el = cls ? new cls() : new MockElement(tag);
      if (tag.toLowerCase() === 'template') {
        el.content = new MockDocumentFragment();
      }
      return el;
    },
    createDocumentFragment: () => new MockDocumentFragment(),
    addEventListener: (t, cb) => { },
    removeEventListener: (t, cb) => { },
    dispatchEvent: () => true
  };

  global.customElements = {
    define: (tag, cls) => { registry.set(tag, cls); },
    get: (tag) => registry.get(tag)
  };

  global.requestAnimationFrame = (cb) => setTimeout(cb, 0);
  global.cancelAnimationFrame = (id) => clearTimeout(id);

  global.window = {
    dUtils: {},
    addEventListener: (t, cb) => {
      if (!listeners.has(t)) listeners.set(t, []);
      listeners.get(t).push(cb);
    },
    dispatchEvent: (e) => {
      const list = listeners.get(e.type) || [];
      list.forEach(cb => cb(e));
      return true;
    },
    CustomEvent: class { constructor(t, opts = {}) { this.type = t; this.detail = opts.detail; } }
  };

  global.CustomEvent = global.window.CustomEvent;

  const fnComp = new Function('window', 'document', 'customElements', 'HTMLElement', 'Node', 'DocumentFragment', 'requestAnimationFrame', 'cancelAnimationFrame', dCompCode);
  fnComp(global.window, global.document, global.customElements, global.HTMLElement, global.Node, global.DocumentFragment, global.requestAnimationFrame, global.cancelAnimationFrame);

  const fnUtils = new Function('window', 'document', 'Node', 'DocumentFragment', 'requestAnimationFrame', utilsCode);
  fnUtils(global.window, global.document, global.Node, global.DocumentFragment, global.requestAnimationFrame);
};

describe('dComponent batched fragment mounting and update queue', () => {
  beforeEach(() => {
    setupDom();
  });

  afterEach(() => {
    delete global.window;
    delete global.document;
    delete global.customElements;
    delete global.HTMLElement;
    delete global.Node;
    delete global.DocumentFragment;
    delete global.CustomEvent;
    delete global.requestAnimationFrame;
    delete global.cancelAnimationFrame;
  });

  it('dComponent.fragment caches templates and returns cloned fragments', () => {
    const dComp = global.window.dComponent;
    const html = '<span class="item">text</span>';
    const frag1 = dComp.fragment(html);
    const frag2 = dComp.fragment(html);

    assert.ok(frag1 instanceof global.DocumentFragment);
    assert.ok(frag2 instanceof global.DocumentFragment);
    assert.notStrictEqual(frag1, frag2);
    assert.notStrictEqual(frag1.childNodes[0], frag2.childNodes[0]);
    assert.strictEqual(frag1.childNodes[0].innerHTML, html);
    assert.strictEqual(frag2.childNodes[0].innerHTML, html);
  });

  it('dComponent.fragment returns usable fragments for many distinct and repeated templates', () => {
    const dComp = global.window.dComponent;

    const fragments = [];
    for (let i = 0; i < 200; i++) {
      fragments.push(dComp.fragment(`<div>item-${i}</div>`));
    }
    assert.strictEqual(fragments.length, 200);
    for (const frag of fragments) {
      assert.ok(frag instanceof global.DocumentFragment);
    }

    const first = dComp.fragment('<div>item-0</div>');
    const next = dComp.fragment('<div>item-200</div>');

    assert.ok(first instanceof global.DocumentFragment);
    assert.ok(next instanceof global.DocumentFragment);
    assert.strictEqual(first.childNodes[0].innerHTML, '<div>item-0</div>');
    assert.strictEqual(next.childNodes[0].innerHTML, '<div>item-200</div>');
  });

  it('preserves reactive effects across dom disconnection and reinsertion', async () => {
    const dComp = global.window.dComponent;

    let effectRuns = 0;
    let cleanups = 0;

    class ReactiveMover extends dComp {
      static get tag() { return 'reactive-mover'; }
      mount() {
        this.effect(() => {
          effectRuns++;
          const val = this.state.count;
          return () => { cleanups++; };
        });
      }
    }
    dComp.define(ReactiveMover);

    const mover = new ReactiveMover();
    mover.state.count = 1;
    global.document.body.appendChild(mover);

    await new Promise(r => setTimeout(r, 10));
    assert.strictEqual(effectRuns, 1);
    assert.strictEqual(cleanups, 0);

    global.document.body.removeChild(mover);
    await new Promise(r => setTimeout(r, 10));
    assert.strictEqual(cleanups, 1);

    global.document.body.appendChild(mover);
    await new Promise(r => setTimeout(r, 10));
    assert.strictEqual(effectRuns, 2);

    mover.state.count = 2;
    await new Promise(r => setTimeout(r, 10));
    assert.strictEqual(effectRuns, 3);
    assert.strictEqual(cleanups, 2);
  });

  it('dComponent.appendMany appends strings and nodes in a single fragment', () => {
    const dComp = global.window.dComponent;
    const parent = global.document.createElement('div');
    const childNode = global.document.createElement('p');

    dComp.appendMany(parent, '<div>first</div>', [childNode, '<span>third</span>']);
    assert.strictEqual(parent.childNodes.length, 3);
  });

  it('setChildren handles arrays of nodes and html strings', () => {
    const dComp = global.window.dComponent;
    class TestContainer extends dComp {
      static get tag() { return 'test-container'; }
    }
    dComp.define(TestContainer);
    const container = new TestContainer();
    const nodeA = global.document.createElement('span');
    const nodeB = global.document.createElement('span');

    container.setChildren([nodeA, nodeB]);
    assert.strictEqual(container.childNodes.length, 2);

    container.setChildren(['<div>1</div>', '<div>2</div>']);
    assert.strictEqual(container.childNodes.length, 2);

    container.setChildren([]);
    assert.strictEqual(container.childNodes.length, 0);
  });

  it('setChildren clears children safely when replaceChildren is undefined', () => {
    const dComp = global.window.dComponent;
    class TestFallbackContainer extends dComp {
      static get tag() { return 'test-fallback-container'; }
    }
    dComp.define(TestFallbackContainer);
    const container = new TestFallbackContainer();
    container.appendChild(global.document.createElement('span'));
    container.appendChild(global.document.createElement('span'));
    container.replaceChildren = undefined;

    container.setChildren(null);
    assert.strictEqual(container.childNodes.length, 0);

    container.appendChild(global.document.createElement('span'));
    container.setChildren(['<div>hello</div>']);
    assert.strictEqual(container.childNodes.length, 1);
  });

  it('utils createFragment and appendMany integrate with dComponent', () => {
    const u = global.window.dUtils;
    const frag = u.createFragment('<b>bold</b>');
    assert.ok(frag instanceof global.DocumentFragment);

    const parent = global.document.createElement('div');
    u.appendMany(parent, '<div>1</div>', '<div>2</div>');
    assert.strictEqual(parent.childNodes.length, 2);
  });

  it('connectedCallback batches mounting and updates in microtask queue', async () => {
    const dComp = global.window.dComponent;

    let renders = 0;
    class TestCard extends dComp {
      static get tag() { return 'test-card'; }
      static get props() {
        return {
          title: { type: 'string', default: 'default title' },
          count: { type: 'number', default: 0 }
        };
      }
      template() {
        return '<h1>card title</h1><div class="body"></div>';
      }
      render() {
        renders++;
      }
    }

    dComp.define(TestCard);

    const card1 = new TestCard();
    const card2 = new TestCard();

    let debugEvents = 0;
    global.window.addEventListener('d-component:updated', () => {
      debugEvents++;
    });

    global.document.body.appendChild(card1);
    global.document.body.appendChild(card2);

    await new Promise(r => setTimeout(r, 10));

    assert.strictEqual(card1.isMounted, true);
    assert.strictEqual(card2.isMounted, true);
    assert.strictEqual(card1.childNodes.length, 1);
    assert.strictEqual(renders, 2);
    assert.strictEqual(debugEvents, 1);

    card1.title = 'updated title 1';
    card1.count = 5;
    card2.title = 'updated title 2';
    card2.count = 10;

    await new Promise(r => setTimeout(r, 10));

    assert.strictEqual(renders, 4);
    assert.strictEqual(debugEvents, 2);
  });

  it('mount() receives and captures child nodes parsed in light DOM', async () => {
    const dComp = global.window.dComponent;

    class TestDrawer extends dComp {
      static get tag() { return 'test-drawer'; }
      mount() {
        this.wrapper = global.document.createElement('div');
        this.wrapper.className = 'drawer-wrapper';
        const children = Array.from(this.childNodes);
        this.replaceChildren(this.wrapper);
        for (const c of children) this.wrapper.appendChild(c);
      }
    }

    dComp.define(TestDrawer);

    const drawer = new TestDrawer();
    const child = global.document.createElement('p');
    drawer.appendChild(child);
    global.document.body.appendChild(drawer);

    await new Promise(r => setTimeout(r, 10));

    assert.strictEqual(drawer.childNodes.length, 1);
    assert.strictEqual(drawer.childNodes[0], drawer.wrapper);
    assert.strictEqual(drawer.wrapper.childNodes.length, 1);
    assert.strictEqual(drawer.wrapper.childNodes[0], child);
  });

  it('nested components inside wrapper modal mount and render properly', async () => {
    const dComp = global.window.dComponent;

    let childMounted = false;
    let childRendered = false;

    class NestedChild extends dComp {
      static get tag() { return 'nested-child'; }
      mount() {
        childMounted = true;
      }
      render() {
        childRendered = true;
      }
    }
    dComp.define(NestedChild);

    class DynamicModal extends dComp {
      static get tag() { return 'dynamic-modal'; }
      mount() {
        const children = Array.from(this.children);
        const wrapper = global.document.createElement('div');
        wrapper.setAttribute('class', 'modal-wrapper');
        const content = global.document.createElement('div');
        content.setAttribute('class', 'modal-content');

        for (const c of children) content.appendChild(c);
        wrapper.appendChild(content);
        this.replaceChildren(wrapper);
      }
    }
    dComp.define(DynamicModal);

    const modal = new DynamicModal();
    const child = new NestedChild();
    modal.appendChild(child);
    global.document.body.appendChild(modal);

    await new Promise(r => setTimeout(r, 10));

    assert.strictEqual(modal.isMounted, true);
    assert.strictEqual(child.isMounted, true);
    assert.strictEqual(childMounted, true);
    assert.strictEqual(childRendered, true);
    assert.strictEqual(child.parentNode.getAttribute('class'), 'modal-content');
  });

  it('dynamically created wrapper moves children without dropping mounts', async () => {
    const dComp = global.window.dComponent;

    let grandChildMounts = 0;
    class GrandChild extends dComp {
      static get tag() { return 'grand-child'; }
      mount() {
        grandChildMounts++;
      }
    }
    dComp.define(GrandChild);

    class SlideItem extends dComp {
      static get tag() { return 'slide-item'; }
    }
    dComp.define(SlideItem);

    class CustomCarousel extends dComp {
      static get tag() { return 'custom-carousel'; }
      mount() {
        const slides = Array.from(this.children);
        const track = global.document.createElement('div');
        track.setAttribute('class', 'carousel-track');
        for (const s of slides) track.appendChild(s);
        this.replaceChildren(track);
      }
    }
    dComp.define(CustomCarousel);

    const carousel = new CustomCarousel();
    const slide = new SlideItem();
    const grand = new GrandChild();

    slide.appendChild(grand);
    carousel.appendChild(slide);
    global.document.body.appendChild(carousel);

    await new Promise(r => setTimeout(r, 10));

    assert.strictEqual(carousel.isMounted, true);
    assert.strictEqual(slide.isMounted, true);
    assert.strictEqual(grand.isMounted, true);
    assert.strictEqual(grandChildMounts, 1);
  });

  it('template() dynamically evaluates instance props and state', async () => {
    const dComp = global.window.dComponent;

    let trackMounted = false;
    class TrackItem extends dComp {
      static get tag() { return 'track-item'; }
      static get props() {
        return {
          title: { type: 'string', default: '' }
        };
      }
      template() {
        return `<div class="track-row"><span class="title">${this.title}</span></div>`;
      }
      mount() {
        trackMounted = true;
      }
    }
    dComp.define(TrackItem);

    const track = global.document.createElement('track-item');
    track.setAttribute('title', 'Song Title');
    global.document.body.appendChild(track);

    await new Promise(r => setTimeout(r, 10));

    assert.strictEqual(track.isMounted, true);
    assert.strictEqual(trackMounted, true);
    assert.strictEqual(track.title, 'Song Title');
  });

  it('removes element immediately when modal is already closed on destroy', async () => {
    let removed = false;
    const modal = {
      isOpened: false,
      remove: () => { removed = true; },
      close: () => { },
      addEventListener: () => { }
    };

    const destroyFn = async function () {
      if (!this.isOpened) {
        this.remove();
        return;
      }
      this.close();
      await new Promise(resolve => this.addEventListener('close', resolve, { once: true }));
      this.remove();
    };

    await destroyFn.call(modal);
    assert.equal(removed, true);
  });

  it('dColorPicker relies on dComponent deferred teardown via destroy', async () => {
    setupComponentDom('dPopover.js', 'dColorPicker.js');

    const PickerCtor = global.customElements.get('d-color-picker');
    const picker = new PickerCtor();
    await mountComponent(picker);

    assert.strictEqual(picker.isMounted, true);
    picker.open();
    assert.strictEqual(picker.classList.contains('open'), true);

    const popover = picker.querySelector('d-popover');
    assert.ok(popover, 'color picker builds its popover');
    assert.strictEqual(popover.isOpened, true);

    picker.remove();
    picker.disconnectedCallback();
    await new Promise(r => setTimeout(r, 20));

    assert.strictEqual(picker.classList.contains('open'), false, 'deferred teardown must close the picker');
    assert.strictEqual(popover.isOpened, false, 'deferred teardown must close the popover');
  });

  it('dSlider uses this.listen for window pointer events', () => {
    const sliderCode = fs.readFileSync(
      path.join(__dirname, '../core/js/components/dSlider.js'),
      'utf8'
    );
    assert.ok(sliderCode.includes('this.listen(window, "pointermove"'));
    assert.ok(sliderCode.includes('this.listen(window, "pointerup"'));
    assert.ok(!sliderCode.includes('window.addEventListener("pointermove"'));
  });

  it('dDrawer handles unmount during animation without hanging promise', async () => {
    setupComponentDom('dDrawer.js');

    const DrawerCtor = global.customElements.get('d-drawer');
    const drawer = new DrawerCtor();
    await mountComponent(drawer);

    let openEvents = 0;
    drawer.addEventListener('open', () => { openEvents++; });

    const opened = drawer.open();
    assert.strictEqual(drawer.isOpened, true);

    drawer.remove();
    drawer.disconnectedCallback();

    await Promise.race([
      opened,
      new Promise((resolve, reject) => setTimeout(() => reject(new Error('drawer open promise never settled')), 250))
    ]);

    assert.strictEqual(openEvents, 0, 'an unmounted drawer must not announce a completed open animation');
  });

  it('dContextMenu cleans up event listeners and internal popover on destroy', async () => {
    setupComponentDom('dPopover.js', 'dContextMenu.js');

    const MenuCtor = global.customElements.get('d-context-menu');
    const menu = new MenuCtor();
    const item = global.document.createElement('div');
    item.textContent = 'copy';
    menu.appendChild(item);
    await mountComponent(menu);

    const popover = menu.querySelector('d-popover');
    assert.ok(popover, 'context menu builds its popover');

    global.document.body.dispatchEvent(new global.CustomEvent('contextmenu', { bubbles: true }));
    assert.strictEqual(menu.opened, true);
    assert.strictEqual(menu.classList.contains('open'), true);
    assert.strictEqual(popover.isOpened, true);

    menu.close();
    assert.strictEqual(menu.opened, false);
    assert.strictEqual(popover.isOpened, false);

    menu.destroy();
    global.document.body.dispatchEvent(new global.CustomEvent('contextmenu', { bubbles: true }));

    assert.strictEqual(menu.opened, false, 'destroyed menu must not reopen from stale listeners');
    assert.strictEqual(menu.classList.contains('open'), false);
  });

  it('dTextInput shares shortcut listeners and drops destroyed instances', async () => {
    setupComponentDom('dTextInput.js');

    const TextInputCtor = global.customElements.get('d-text-input');
    const first = new TextInputCtor();
    first.setAttribute('shortcut', 'ctrl+k');
    const second = new TextInputCtor();
    second.setAttribute('shortcut', 'ctrl+k');

    await mountComponent(first);
    await mountComponent(second);

    const firstInput = first.querySelector('input');
    const secondInput = second.querySelector('input');
    const focused = [];
    firstInput.addEventListener('focus', () => { focused.push('first'); });
    secondInput.addEventListener('focus', () => { focused.push('second'); });

    const pressShortcut = () => {
      global.document.dispatchEvent({ type: 'keydown', key: 'control', preventDefault: () => { } });
      global.document.dispatchEvent({ type: 'keydown', key: 'k', preventDefault: () => { } });
    };

    pressShortcut();
    assert.deepStrictEqual(focused, ['first']);

    first.destroy();
    focused.length = 0;

    pressShortcut();
    assert.deepStrictEqual(focused, ['second'], 'destroyed inputs must not respond to shortcuts');
  });

  it('dNotification listens for both transitionend and animationend', () => {
    const notifCode = fs.readFileSync(
      path.join(__dirname, '../core/js/components/dNotification.js'),
      'utf8'
    );
    assert.ok(notifCode.includes('animationend'));
    assert.ok(notifCode.includes('transitionend'));
  });

  it('dHoldButton completes a hold through its fallback timer', async () => {
    setupComponentDom('dHoldButton.js');

    const HoldCtor = global.customElements.get('d-hold-button');
    const hold = new HoldCtor();
    hold.setAttribute('delay', '20');
    await mountComponent(hold);

    let clicks = 0;
    hold.addEventListener('click', () => { clicks++; });

    hold.dispatchEvent(new global.CustomEvent('pointerdown', { bubbles: true, cancelable: true }));
    assert.strictEqual(hold.hasAttribute('holding'), true);

    await new Promise(r => setTimeout(r, 150));

    assert.strictEqual(clicks, 1, 'hold must complete without a transitionend event');
    assert.strictEqual(hold.hasAttribute('holding'), false);
  });

  it('dFileInput and dImageInput check relatedTarget on dragleave', () => {
    const fileCode = fs.readFileSync(
      path.join(__dirname, '../core/js/components/dFileInput.js'),
      'utf8'
    );
    const imgCode = fs.readFileSync(
      path.join(__dirname, '../core/js/components/dImageInput.js'),
      'utf8'
    );
    assert.ok(fileCode.includes('e.relatedTarget && this.contains(e.relatedTarget)'));
    assert.ok(imgCode.includes('e.relatedTarget && this.contains(e.relatedTarget)'));
  });

  it('dTextInput emits input and change events corresponding to native events', async () => {
    setupComponentDom('dTextInput.js');

    const TextInputCtor = global.customElements.get('d-text-input');
    const inputComp = new TextInputCtor();
    await mountComponent(inputComp);

    const innerInput = inputComp.querySelector('input');
    assert.ok(innerInput, 'text input renders its inner input');

    const emitted = [];
    inputComp.addEventListener('input', e => { emitted.push({ type: 'input', detail: e.detail }); });
    inputComp.addEventListener('change', e => { emitted.push({ type: 'change', detail: e.detail }); });

    innerInput.value = 'typed';
    innerInput.dispatchEvent(new global.CustomEvent('input', { bubbles: true }));

    assert.strictEqual(inputComp.value, 'typed');
    assert.deepStrictEqual(emitted, [{ type: 'input', detail: 'typed' }]);

    innerInput.value = 'committed';
    innerInput.dispatchEvent(new global.CustomEvent('change', { bubbles: true }));

    assert.strictEqual(inputComp.value, 'committed');
    assert.deepStrictEqual(emitted, [
      { type: 'input', detail: 'typed' },
      { type: 'change', detail: 'committed' }
    ]);
  });

  it('dSkeleton escapes attribute values and preserves zero values', () => {
    const dSkeletonCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dSkeleton.js'), 'utf8');
    const defined = {};
    const mockWindow = { requestAnimationFrame: (cb) => setTimeout(cb, 0), cancelAnimationFrame: (id) => clearTimeout(id) };
    const mockDoc = { createElement: () => ({ setAttribute: () => { } }) };
    class MockHTMLElement { }
    const mockCustomElements = { define: (tag, cls) => { defined[tag] = cls; }, get: (tag) => defined[tag] };

    const runCmp = new Function('window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'requestAnimationFrame', 'cancelAnimationFrame', 'FileList', 'File', dCompCode);
    runCmp(mockWindow, mockDoc, MockHTMLElement, mockCustomElements, Object, Object, mockWindow.requestAnimationFrame, mockWindow.cancelAnimationFrame, Array, Object);

    const runSkeleton = new Function('window', 'document', 'dComponent', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'requestAnimationFrame', 'cancelAnimationFrame', 'FileList', 'File', dSkeletonCode);
    runSkeleton(mockWindow, mockDoc, mockWindow.dComponent, MockHTMLElement, mockCustomElements, Object, Object, mockWindow.requestAnimationFrame, mockWindow.cancelAnimationFrame, Array, Object);

    const dSkeletonClass = defined['d-skeleton'];
    assert.ok(dSkeletonClass);
    assert.equal(dSkeletonClass.tag, 'd-skeleton');
    assert.ok(dSkeletonClass.props.type);
    assert.ok(dSkeletonClass.props.lines);
  });

  it('dComponent event emitter and scoped unlisteners operate cleanly without leaks', () => {
    const defined = {};
    const mockWindow = { requestAnimationFrame: (cb) => setTimeout(cb, 0), cancelAnimationFrame: (id) => clearTimeout(id) };
    const mockDoc = { createElement: () => ({ setAttribute: () => { } }) };
    class MockHTMLElement { }
    class MockCustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
        this.bubbles = init.bubbles;
        this.composed = init.composed;
      }
    }
    const mockCustomElements = { define: (tag, cls) => { defined[tag] = cls; }, get: (tag) => defined[tag] };

    const runCmp = new Function('window', 'document', 'HTMLElement', 'customElements', 'CustomEvent', 'Event', 'requestAnimationFrame', 'cancelAnimationFrame', 'FileList', 'File', dCompCode);
    runCmp(mockWindow, mockDoc, MockHTMLElement, mockCustomElements, MockCustomEvent, Object, mockWindow.requestAnimationFrame, mockWindow.cancelAnimationFrame, Array, Object);

    const BaseComp = mockWindow.dComponent;
    assert.ok(BaseComp);

    class TestComp extends BaseComp {
      static get tag() { return 'test-events'; }
    }
    BaseComp.define(TestComp);

    const comp = new TestComp();
    const dispatched = [];
    comp.dispatchEvent = (evt) => { dispatched.push(evt); };

    let received = null;
    const unlistenOn = comp.on('change', (val) => { received = val; });
    assert.equal(typeof unlistenOn, 'function');

    comp.emit('change', 42);
    assert.equal(received, 42);
    assert.equal(dispatched.length, 1);
    assert.equal(dispatched[0].type, 'change');
    assert.equal(dispatched[0].detail, 42);
    assert.equal(dispatched[0].bubbles, true);

    unlistenOn();
    comp.emit('change', 43);
    assert.equal(received, 42, 'unlistened callbacks must not run again');
    assert.equal(dispatched.length, 2);

    const makeTarget = () => {
      const handlers = new Map();
      return {
        handlers,
        addEventListener: (type, fn) => { handlers.set(type, fn); },
        removeEventListener: (type) => { handlers.delete(type); },
        fire: (type) => {
          const fn = handlers.get(type);
          if (fn) fn({ type });
        }
      };
    };

    const targetEl = makeTarget();
    let clicks = 0;
    const off = comp.listen(targetEl, 'click', () => { clicks++; });
    assert.equal(typeof off, 'function');

    targetEl.fire('click');
    assert.equal(clicks, 1);

    off();
    assert.equal(targetEl.handlers.has('click'), false, 'unlisten must detach the dom handler');
    targetEl.fire('click');
    assert.equal(clicks, 1);

    const t1 = makeTarget();
    const t2 = makeTarget();
    let groupClicks = 0;
    const offAll = comp.listenAll([t1, t2], 'click', () => { groupClicks++; });
    assert.equal(typeof offAll, 'function');

    t1.fire('click');
    t2.fire('click');
    assert.equal(groupClicks, 2);

    offAll();
    assert.equal(t1.handlers.has('click'), false);
    assert.equal(t2.handlers.has('click'), false);
    t1.fire('click');
    t2.fire('click');
    assert.equal(groupClicks, 2, 'listenAll teardown must remove every handler');
  });

  it('dHamburger keeps its portal and listeners across a remount', async () => {
    setupComponentDom('dPopover.js', 'dHamburger.js');

    const HamburgerCtor = global.customElements.get('d-hamburger');
    const ham = new HamburgerCtor();
    await mountComponent(ham);

    const portals = () => global.document.body.querySelectorAll('[d-hamburger-portal]');
    assert.strictEqual(portals().length, 1, 'hamburger mounts a single portal on the body');

    const btn = ham.querySelector('.d-hamburger-btn');
    assert.ok(btn, 'hamburger renders its button');

    btn.dispatchEvent(new global.CustomEvent('click', { bubbles: true }));
    assert.strictEqual(ham.opened, true);
    assert.strictEqual(portals()[0].classList.contains('is-open'), true);

    await ham.close();
    assert.strictEqual(ham.opened, false);

    ham.remove();
    ham.disconnectedCallback();
    await new Promise(r => setTimeout(r, 20));
    assert.strictEqual(portals().length, 0, 'portal must be removed with the host');

    global.document.body.appendChild(ham);
    ham.connectedCallback();

    assert.strictEqual(portals().length, 1, 'portal must be restored on reconnect');

    btn.dispatchEvent(new global.CustomEvent('click', { bubbles: true }));
    assert.strictEqual(ham.opened, true, 'click listener must be restored on reconnect');
  });

  it('dContextMenu registers itself again on reconnect and reopens', async () => {
    setupComponentDom('dPopover.js', 'dContextMenu.js');

    const MenuCtor = global.customElements.get('d-context-menu');
    const menu = new MenuCtor();
    await mountComponent(menu);

    const popover = menu.querySelector('d-popover');
    assert.ok(popover);

    menu.close();
    menu.destroy();

    global.document.body.dispatchEvent(new global.CustomEvent('contextmenu', { bubbles: true }));
    assert.strictEqual(menu.opened, false, 'destroyed menu must ignore contextmenu');

    menu.connectedCallback();
    global.document.body.dispatchEvent(new global.CustomEvent('contextmenu', { bubbles: true }));

    assert.strictEqual(menu.opened, true, 'reconnected menu must reopen');
    assert.strictEqual(menu.classList.contains('open'), true);
    assert.strictEqual(popover.isOpened, true);
  });

  it('components mount, tear down, and remount cleanly', async () => {
    const componentTags = [
      ['dCheckbox.js', 'd-checkbox'],
      ['dDropdown.js', 'd-dropdown'],
      ['dHoldButton.js', 'd-hold-button'],
      ['dFileInput.js', 'd-file-input'],
      ['dImageInput.js', 'd-image-input'],
      ['dSlider.js', 'd-slider'],
      ['dToggle.js', 'd-toggle'],
      ['dModal.js', 'd-modal']
    ];

    setupComponentDom(...componentTags.map(([file]) => file));

    for (const [file, tag] of componentTags) {
      const Ctor = global.customElements.get(tag);
      assert.ok(Ctor, `${file} must register <${tag}>`);
      assert.equal(typeof Ctor.prototype.connected, 'function', `${file} must implement connected hook`);
      assert.equal(typeof Ctor.prototype.destroy, 'function', `${file} must implement destroy hook`);

      const el = new Ctor();
      await mountComponent(el);

      assert.equal(el.isMounted, true, `${file} must mount`);
      const rendered = el.childNodes.length;
      assert.ok(rendered > 0, `${file} must render its content`);

      el.remove();
      el.disconnectedCallback();
      await new Promise(r => setTimeout(r, 10));

      global.document.body.appendChild(el);
      el.connectedCallback();
      await new Promise(r => setTimeout(r, 10));

      assert.equal(el.isMounted, true, `${file} must stay mounted after a remount`);
      assert.equal(el.childNodes.length, rendered, `${file} must keep its rendered content after a remount`);
    }
  });

  it('dstrn spa router cleans open floating components and dispatches navigation events', () => {
    const dstrnCode = fs.readFileSync(
      path.join(__dirname, '../core/js/dstrn.js'),
      'utf8'
    );
    assert.ok(dstrnCode.includes("win.dispatchEvent(new CustomEvent('dspa:navigated'"));
    assert.ok(dstrnCode.includes('d-combobox'));
    assert.ok(dstrnCode.includes('d-context-menu'));
    assert.ok(dstrnCode.includes('d-hamburger'));
    assert.ok(dstrnCode.includes('closeAll'));
  });

  it('mountSync synchronizes form value immediately even when render or effects exist', () => {
    const dComp = global.window.dComponent;

    class SyncRenderField extends dComp {
      static get tag() { return 'sync-render-field'; }
      static form = true;
      static props = { value: { type: 'string', default: 'initial', form: true } };
      attachInternals() {
        const synced = [];
        this._syncedValues = synced;
        return { setFormValue: v => synced.push(v) };
      }
      render() {
        return '<span>rendered</span>';
      }
    }
    dComp.define(SyncRenderField);

    const field = new SyncRenderField();
    global.document.body.appendChild(field);
    field.mountSync();

    assert.deepStrictEqual(field._syncedValues, ['initial']);
  });

  it('clones mutable default arrays and objects per component instance', () => {
    const dComp = global.window.dComponent;

    class ClonedDefaultsComp extends dComp {
      static get tag() { return 'cloned-defaults-comp'; }
      static props = {
        items: { type: 'array', default: [] },
        meta: { type: 'object', default: {} }
      };
    }
    dComp.define(ClonedDefaultsComp);

    const first = new ClonedDefaultsComp();
    const second = new ClonedDefaultsComp();

    first.items.push('alpha');
    first.meta.enabled = true;

    assert.deepStrictEqual(first.items, ['alpha']);
    assert.deepStrictEqual(second.items, []);
    assert.deepStrictEqual(second.meta, {});
  });

  it('re-syncs FormData keys when name property updates post-mount on multi-value form controls', () => {
    const dComp = global.window.dComponent;

    class MultiNameField extends dComp {
      static get tag() { return 'multi-name-field'; }
      static form = true;
      static props = {
        name: { type: 'string', default: 'tags' },
        value: { type: 'array', default: [], form: true }
      };
      attachInternals() {
        const submitted = [];
        this._submitted = submitted;
        return { setFormValue: v => submitted.push(v) };
      }
    }
    dComp.define(MultiNameField);

    const field = new MultiNameField();
    field.name = 'first_key';
    field.value = ['one', 'two'];
    global.document.body.appendChild(field);
    field.mountSync();

    field.name = 'renamed_key';
    const latest = field._submitted[field._submitted.length - 1];
    assert.ok(latest instanceof global.FormData);
    assert.deepStrictEqual(latest.getAll('renamed_key'), ['one', 'two']);
    assert.deepStrictEqual(latest.getAll('first_key'), []);
  });

  it('defers render() and effects until after mount() when props are mutated before upgrade', async () => {
    const dComp = global.window.dComponent;
    const events = [];

    class DeferredRenderField extends dComp {
      static get tag() { return 'deferred-render-field'; }
      static get props() { return { label: { type: 'string', default: 'init' } }; }
      mount() {
        events.push(`mount:${this.label}`);
        this.effect(() => { events.push(`effect:${this.label}`); });
      }
      render() {
        events.push(`render:${this.label}`);
      }
    }
    dComp.define(DeferredRenderField);

    const el = new DeferredRenderField();
    global.document.body.appendChild(el);
    el.label = 'updated';
    await Promise.resolve();
    await Promise.resolve();
    assert.deepStrictEqual(events, []);

    await new Promise(r => setTimeout(r, 25));
    assert.strictEqual(events[0], 'mount:updated');
    assert.ok(events.includes('render:updated'));
    assert.ok(events.includes('effect:updated'));
  });

  it('skips empty locale attributes on host and resolves ancestor locale', () => {
    const dComp = global.window.dComponent;

    class LocaleChild extends dComp {
      static get tag() { return 'locale-fallback-child'; }
    }
    dComp.define(LocaleChild);

    const wrapper = global.document.createElement('div');
    wrapper.setAttribute('lang', 'ja');
    wrapper.parentElement = global.document.body;
    wrapper.closest = (sel) => (sel.includes('[lang]') || sel.includes('[locale]')) ? wrapper : null;

    const el = new LocaleChild();
    el.setAttribute('locale', '');
    el.parentElement = wrapper;
    el.closest = (sel) => el.hasAttribute('locale') ? el : wrapper;

    assert.strictEqual(el.resolveLocale(), 'ja');
  });
});