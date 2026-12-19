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
const dCompCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dComponent.js'), 'utf8');
const dMotionCode = fs.readFileSync(path.join(__dirname, '../core/js/components/dMotion.js'), 'utf8');

describe('dMotion and dComponent optimizations', () => {
  let win, doc;
  let createdElements = [];
  let allAnimRecords = [];
  let holdResolvers = null;

  const defaultComputed = {
    position: 'absolute',
    borderLeftWidth: '0px',
    borderTopWidth: '0px',
    borderRightWidth: '0px',
    borderBottomWidth: '0px',
    borderRadius: '0px',
    boxShadow: 'none',
    clipPath: 'none',
    backgroundColor: 'rgb(255, 255, 255)',
    paddingTop: '0px',
    paddingBottom: '0px',
    paddingLeft: '0px',
    paddingRight: '0px',
    marginTop: '0px',
    marginBottom: '0px',
    marginLeft: '0px',
    marginRight: '0px',
    fontSize: '16px',
    fontFamily: 'sans-serif',
    fontWeight: '400',
    fontStyle: 'normal',
    lineHeight: '20px',
    letterSpacing: 'normal',
    textTransform: 'none',
    fontFeatureSettings: 'normal',
    fontVariationSettings: 'normal',
    color: 'rgb(0, 0, 0)',
    display: 'block'
  };

  const expandStartRect = { left: 110, top: 600, width: 100, height: 40 };
  const expandTargetRect = { left: 0, top: 0, width: 320, height: 640 };
  const disjointEqualStartRect = { left: 20, top: 30, width: 100, height: 40 };
  const disjointEqualTargetRect = { left: 300, top: 200, width: 100, height: 40 };
  const disjointStartRect = { left: 130, top: 30, width: 100, height: 40 };
  const disjointTargetRect = { left: 20, top: 400, width: 320, height: 640 };
  const edgeStartRect = { left: 220, top: 600, width: 100, height: 40 };
  const edgeTargetRect = { left: 0, top: 0, width: 320, height: 640 };

  const makeStyle = (initial = {}) => {
    const style = { ...initial };
    const setCalls = [];
    Object.defineProperty(style, '_setCalls', { value: setCalls });
    Object.defineProperty(style, 'setProperty', {
      value: (name, value, priority) => {
        setCalls.push({ name, value: String(value), priority: priority || '' });
        const prop = String(name).replace(/-([a-z])/g, (unused, ch) => ch.toUpperCase());
        style[prop] = String(value);
      }
    });
    return style;
  };

  const cloneElement = (src) => {
    const clone = makeEl(src.tagName.toLowerCase(), { attrs: Object.fromEntries(src._attrs), style: { ...src.style } });
    clone._isClone = true;
    clone._rect = { ...src._rect };
    clone._computed = src._computed ? { ...src._computed } : undefined;
    clone._queryResolver = src._queryResolver;
    clone.firstElementChild = src.firstElementChild;
    return clone;
  };

  const makeEl = (tag = 'div', options = {}) => {
    const el = {
      tagName: String(tag).toUpperCase(),
      style: makeStyle(options.style || {}),
      _attrs: new Map(Object.entries(options.attrs || {})),
      _queryResolver: null,
      _rect: { ...(options.rect || { left: 0, top: 0, width: 0, height: 0 }) },
      _computed: options.computed,
      _isClone: false,
      children: [],
      anims: [],
      className: '',
      parentElement: null,
      parentNode: null,
      firstElementChild: options.firstElementChild || null,
      isConnected: true,
      removed: false,
      scrollLeft: 0,
      scrollTop: 0,
      getAttribute(name) { return this._attrs.has(name) ? this._attrs.get(name) : null; },
      setAttribute(name, value) { this._attrs.set(name, String(value)); },
      hasAttribute(name) { return this._attrs.has(name); },
      removeAttribute(name) { this._attrs.delete(name); },
      appendChild(node) { node.parentElement = this; node.parentNode = this; this.children.push(node); return node; },
      remove() {
        this.removed = true;
        if (this.parentElement) {
          const parent = this.parentElement;
          parent.children = parent.children.filter((child) => child !== this);
          this.parentElement = null;
          this.parentNode = null;
        }
      },
      getBoundingClientRect() { return { ...this._rect }; },
      animate(keyframes, animOptions) {
        const record = { el: this, keyframes, options: animOptions, anim: null };
        const anim = {
          finished: holdResolvers ? new Promise((resolve) => { holdResolvers.push(resolve); }) : Promise.resolve(),
          cancelled: false,
          cancel() { this.cancelled = true; }
        };
        record.anim = anim;
        this.anims.push(record);
        allAnimRecords.push(record);
        return anim;
      },
      querySelectorAll(selector) { return this._queryResolver ? this._queryResolver(this, selector) : []; },
      querySelector() { return null; },
      cloneNode() { return cloneElement(this); }
    };
    el.classList = { contains: (name) => el.className.split(/\s+/).includes(name) };
    return el;
  };

  const makeMorph = (options = {}) => {
    const el = makeEl('d-morph', { attrs: options.attrs || {}, style: options.style || {}, rect: options.rect, computed: options.computed });
    const savedProps = ['width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight', 'borderTopWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderRightWidth', 'overflow', 'boxSizing', 'contain', 'visibility', 'opacity', 'transform', 'scale', 'display', 'transition'];
    for (const prop of savedProps) {
      if (el.style[prop] === undefined) el.style[prop] = '';
    }
    el.firstElementChild = makeEl('div');
    el._hidden = false;
    el._hideCalls = 0;
    el._showCalls = 0;
    el.hide = () => { el._hidden = true; el._hideCalls++; el.style.display = 'none'; };
    el.show = () => { el._hidden = false; el._showCalls++; el.style.display = ''; };
    const srcInputs = options.inputs || [];
    const srcCanvases = options.canvases || [];
    const destInputs = options.destInputs || [];
    const destCanvases = options.destCanvases || [];
    const destControls = options.destControls || [];
    const destNested = options.destNested || [];
    el._queryResolver = (self, selector) => {
      if (selector === 'img') return self._isClone ? [] : (options.imgs || []);
      if (selector === 'input, select, textarea') return self._isClone ? destInputs : srcInputs;
      if (selector === 'input, select, textarea, button') return self._isClone ? destControls : [];
      if (selector === 'canvas') return self._isClone ? destCanvases : srcCanvases;
      if (selector === 'd-morph') return self._isClone ? destNested : [];
      return [];
    };
    return el;
  };

  const installHarness = (options = {}) => {
    createdElements = [];
    allAnimRecords = [];
    holdResolvers = options.hold ? [] : null;
    doc.body = makeEl('body');
    doc.createElement = (tag) => { const el = makeEl(tag); createdElements.push(el); return el; };
    if (options.listeners) doc.addEventListener = (type, cb) => { options.listeners[type] = cb; };
    global.getComputedStyle = (el) => ({ ...defaultComputed, ...((el && el._computed) || {}) });
  };

  const loadMotion = () => {
    const motionFn = new Function('window', 'document', 'dComponent', 'customElements', 'HTMLElement', 'requestAnimationFrame', dMotionCode);
    motionFn(win, doc, win.dComponent, win.customElements, global.HTMLElement, global.requestAnimationFrame);
    return win.dMotion;
  };

  const releaseHeld = () => { if (holdResolvers) holdResolvers.forEach((resolve) => resolve()); };

  const FRAMEWORK_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

  const clipParts = () => {
    const group = createdElements.find((el) => el.children.some((child) => child.hasAttribute && child.hasAttribute('d-morph-clip')));
    if (!group) return {};
    const clipLayer = group.children.find((child) => child.hasAttribute && child.hasAttribute('d-morph-clip'));
    const shadowEl = group.children.find((child) => child.hasAttribute && child.hasAttribute('d-morph-shadow')) || null;
    const surfaceOld = clipLayer.children[0];
    const contentWrap = clipLayer.children[1];
    const contentNew = contentWrap ? contentWrap.children[0] : null;
    return { group, clipLayer, shadowEl, surfaceOld, contentWrap, contentNew };
  };

  const animWhere = (el, predicate) => (el ? el.anims.find((record) => predicate(record.keyframes)) : undefined);
  const clipAnim = (clipLayer) => animWhere(clipLayer, (keyframes) => keyframes[0].clipPath !== undefined);
  const transformAnim = (el) => animWhere(el, (keyframes) => keyframes[0].transform !== undefined);
  const fadeAnim = (el) => animWhere(el, (keyframes) => keyframes[0].opacity !== undefined);
  const parseTranslate = (value) => {
    const match = /^translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(value);
    return match ? [Number(match[1]), Number(match[2])] : [0, 0];
  };
  const parseInset = (value) => {
    const match = /^inset\((-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px round (.+)\)$/.exec(value);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4]), match[5]] : null;
  };
  const assertFramework = (record, duration, message) => {
    assert.ok(record, message);
    assert.equal(record.options.duration, duration, message);
    assert.equal(record.options.easing, FRAMEWORK_EASE, message);
    assert.equal(record.options.fill, 'both', message);
  };

  const runClipTransition = async (options = {}) => {
    installHarness({ hold: options.hold || false });
    const motion = loadMotion();
    const hooks = [];
    motion.listen('src', 'dest', () => hooks.push('before'), 'before');
    motion.listen('src', 'dest', () => hooks.push('after'), 'after');
    const startMorph = makeMorph({
      rect: options.startRect,
      computed: options.startComputed,
      style: options.startStyle,
      attrs: options.startAttrs,
      inputs: options.startInputs,
      destInputs: options.startDestInputs,
      canvases: options.startCanvases,
      destCanvases: options.startDestCanvases,
      destControls: options.startDestControls,
      destNested: options.startDestNested
    });
    const targetMorph = makeMorph({
      rect: options.targetRect,
      computed: options.targetComputed,
      style: options.targetStyle,
      attrs: options.targetAttrs,
      inputs: options.targetInputs,
      destInputs: options.targetDestInputs,
      canvases: options.targetCanvases,
      destCanvases: options.targetDestCanvases,
      destControls: options.targetDestControls,
      destNested: options.targetDestNested,
      imgs: options.targetImgs
    });
    if (options.onTargetHide) {
      const hideTarget = targetMorph.hide;
      targetMorph.hide = () => { hideTarget(); options.onTargetHide(); };
    }
    if (options.sharedParent) {
      options.sharedParent.appendChild(startMorph);
      options.sharedParent.appendChild(targetMorph);
    }
    motion.register('src', startMorph);
    motion.register('dest', targetMorph);
    const trigger = options.trigger || (options.triggerDuration === null ? null : makeEl('div', {
      attrs: { 'd-duration': String(options.triggerDuration || 600) },
      firstElementChild: makeEl('div')
    }));
    const promise = motion.transition('src', 'dest', trigger || undefined);
    if (!options.hold) await promise;
    return { motion, hooks, startMorph, targetMorph, trigger, promise, parts: clipParts(), createdElements, animations: allAnimRecords };
  };

  beforeEach(() => {
    createdElements = [];
    allAnimRecords = [];
    holdResolvers = null;
    global.__DF_DEBUG__ = false;
    global.requestAnimationFrame = (cb) => { cb(Date.now()); return 1; };
    global.cancelAnimationFrame = () => { };

    win = {
      location: { href: 'http://localhost/', origin: 'http://localhost' },
      addEventListener: () => { },
      setTimeout: global.setTimeout,
      clearTimeout: global.clearTimeout,
      requestAnimationFrame: global.requestAnimationFrame,
      cancelAnimationFrame: global.cancelAnimationFrame,
      customElements: {
        _defs: new Map(),
        get: (tag) => win.customElements._defs.get(tag),
        define: (tag, cls) => { win.customElements._defs.set(tag, cls); }
      }
    };

    doc = {
      body: {
        appendChild: (n) => n,
        removeChild: (n) => n,
        querySelectorAll: () => []
      },
      createElement: (tag) => {
        const attrs = new Map();
        return {
          tagName: tag.toUpperCase(),
          style: {},
          setAttribute: (k, v) => attrs.set(k, String(v)),
          getAttribute: (k) => attrs.get(k) || null,
          hasAttribute: (k) => attrs.has(k),
          removeAttribute: (k) => attrs.delete(k),
          querySelectorAll: () => [],
          querySelector: () => null,
          appendChild: (n) => n,
          cloneNode: () => ({ style: {}, setAttribute: () => { }, removeAttribute: () => { }, querySelectorAll: () => [] })
        };
      },
      addEventListener: () => { },
      querySelectorAll: () => []
    };

    global.window = win;
    global.document = doc;
    global.customElements = win.customElements;
    global.HTMLElement = class {
      constructor() {
        this._attrs = new Map();
        this.style = {};
        this.childNodes = [];
        this.innerHTML = '';
        this.isConnected = true;
      }
      setAttribute(k, v) { this._attrs.set(k, String(v)); }
      getAttribute(k) { return this._attrs.get(k) || null; }
      hasAttribute(k) { return this._attrs.has(k); }
      removeAttribute(k) { this._attrs.delete(k); }
      closest(s) {
        if (s === '[d-morph-proxy]' && this.hasAttribute('d-morph-proxy')) return this;
        return null;
      }
      querySelectorAll() { return []; }
    };

    const compFn = new Function('window', 'document', 'customElements', 'HTMLElement', 'requestAnimationFrame', dCompCode);
    compFn(win, doc, win.customElements, global.HTMLElement, global.requestAnimationFrame);
  });

  afterEach(() => {
    delete global.getComputedStyle;
    delete global.window;
    delete global.document;
    delete global.customElements;
    delete global.HTMLElement;
    delete global.requestAnimationFrame;
    delete global.cancelAnimationFrame;
  });

  it('dComponent ignores connectedCallback and disconnectedCallback when marked as d-morph-proxy', async () => {
    let mounted = false;
    let destroyed = false;

    class TestCard extends win.dComponent {
      static get tag() { return 'test-card'; }
      mount() { mounted = true; }
      destroy() { destroyed = true; }
    }
    win.dComponent.define(TestCard);

    const normalEl = new TestCard();
    normalEl.connectedCallback();
    await new Promise(r => queueMicrotask(r));
    assert.equal(mounted, true);

    mounted = false;
    const proxyEl = new TestCard();
    proxyEl.setAttribute('d-morph-proxy', '');
    proxyEl.connectedCallback();
    await new Promise(r => queueMicrotask(r));
    assert.equal(mounted, false);

    proxyEl.disconnectedCallback();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(destroyed, false);
  });

  it('dMorph ignores lifecycle callbacks when marked as d-morph-proxy', () => {
    const motionFn = new Function('window', 'document', 'dComponent', 'customElements', 'HTMLElement', 'requestAnimationFrame', dMotionCode);
    motionFn(win, doc, win.dComponent, win.customElements, global.HTMLElement, global.requestAnimationFrame);

    const dMorphClass = win.customElements.get('d-morph');
    assert.ok(dMorphClass);

    const realMorph = new dMorphClass();
    realMorph.setAttribute('name', 'main-view');
    realMorph.setAttribute('d-visible', '');
    realMorph.mount();

    assert.equal(win.dMotion.get('main-view'), realMorph);

    const proxyMorph = new dMorphClass();
    proxyMorph.setAttribute('name', 'main-view');
    proxyMorph.setAttribute('d-morph-proxy', '');
    proxyMorph.connectedCallback();

    assert.equal(win.dMotion.get('main-view'), realMorph);

    proxyMorph.disconnectedCallback();
    assert.equal(win.dMotion.get('main-view'), realMorph);
  });

  it('dMotion maintains subpixel precision and does not force font smoothing or 3d transforms', () => {
    assert.equal(dMotionCode.includes('Math.round(_sr.left'), false);
    assert.equal(dMotionCode.includes('Math.round(_tr.left'), false);
    assert.equal(dMotionCode.includes('webkitFontSmoothing'), false);
    assert.equal(dMotionCode.includes('translate3d'), false);
  });

  it('dMotion hides start element during target measurement to avoid parent overflow', () => {
    assert.ok(dMotionCode.includes("startMorph.style.display = 'none'"));
    assert.ok(dMotionCode.includes("startMorph.style.display = savedStartDisplay"));
  });

  it('dMotion cleans up inline styles on completion to remain responsive to window resizes', () => {
    assert.ok(dMotionCode.includes('startMorph.style.width = savedStartWidth'));
    assert.ok(dMotionCode.includes('targetMorph.style.width = savedTargetWidth'));
    assert.ok(dMotionCode.includes('startMorph.style.height = savedStartHeight'));
    assert.ok(dMotionCode.includes('targetMorph.style.height = savedTargetHeight'));
    assert.ok(dMotionCode.includes('startMorph.style.paddingTop = savedStartPaddingTop'));
    assert.ok(dMotionCode.includes('startMorph.style.marginTop = savedStartMarginTop'));
  });

  it('dMotion removes disconnected nodes on get', () => {
    const motionFn = new Function('window', 'document', 'dComponent', 'customElements', 'HTMLElement', 'requestAnimationFrame', dMotionCode);
    motionFn(win, doc, win.dComponent, win.customElements, global.HTMLElement, global.requestAnimationFrame);

    const dummyNode = { isConnected: true, getAttribute: () => null };
    win.dMotion.register('test-node', dummyNode);
    assert.equal(win.dMotion.get('test-node'), dummyNode);

    dummyNode.isConnected = false;
    assert.equal(win.dMotion.get('test-node'), null);
  });

  it('dMorph re registers with dMotion on connected() hook', () => {
    const motionFn = new Function('window', 'document', 'dComponent', 'customElements', 'HTMLElement', 'requestAnimationFrame', dMotionCode);
    motionFn(win, doc, win.dComponent, win.customElements, global.HTMLElement, global.requestAnimationFrame);

    const dMorphClass = win.customElements.get('d-morph');
    const morph = new dMorphClass();
    morph.setAttribute('name', 'reconnect-target');
    morph.mount();
    assert.equal(win.dMotion.get('reconnect-target'), morph);

    morph.destroy();
    assert.equal(win.dMotion.get('reconnect-target'), null);

    morph.connected();
    assert.equal(win.dMotion.get('reconnect-target'), morph);
  });

  it('dMotion resets transition state on setup error', async () => {
    const prevComputed = global.getComputedStyle;
    global.getComputedStyle = () => ({
      position: 'static',
      borderLeftWidth: '0',
      borderTopWidth: '0',
      borderRadius: '0',
      boxShadow: 'none',
      fontSize: '16px',
      fontFamily: 'sans-serif',
      fontWeight: '400',
      fontStyle: 'normal',
      lineHeight: '20px',
      letterSpacing: 'normal',
      textTransform: 'none',
      fontFeatureSettings: 'normal',
      fontVariationSettings: 'normal',
      color: '#000',
      display: 'block'
    });
    try {
      const motionFn = new Function('window', 'document', 'dComponent', 'customElements', 'HTMLElement', 'requestAnimationFrame', dMotionCode);
      motionFn(win, doc, win.dComponent, win.customElements, global.HTMLElement, global.requestAnimationFrame);

      const startMorph = {
        isConnected: true,
        firstElementChild: { style: {} },
        getBoundingClientRect: () => { throw new Error('measurement error'); },
        style: {},
        hide: () => {},
        show: () => {}
      };
      const targetMorph = {
        isConnected: true,
        firstElementChild: { style: {} },
        querySelectorAll: () => [],
        style: {},
        hide: () => {},
        show: () => {}
      };

      win.dMotion.register('src', startMorph);
      win.dMotion.register('dest', targetMorph);

      await assert.rejects(async () => {
        await win.dMotion.transition('src', 'dest');
      }, /measurement error/);

      await assert.rejects(async () => {
        await win.dMotion.transition('src', 'dest');
      }, /measurement error/);
    } finally {
      global.getComputedStyle = prevComputed;
    }
  });

  it('dMotion clip structure sits in a fixed target sized group', async () => {
    const run = await runClipTransition({
      hold: true,
      startRect: expandStartRect,
      targetRect: expandTargetRect,
      startComputed: { borderRadius: '8px', display: 'block' },
      targetComputed: { borderRadius: '24px', boxShadow: '0 2px 8px rgb(0, 0, 0)', display: 'block', backgroundColor: 'rgb(10, 20, 30)' },
      startAttrs: { name: 'src', 'd-visible': '' },
      targetAttrs: { name: 'dest' }
    });
    const { group, clipLayer, shadowEl, surfaceOld, contentWrap, contentNew } = run.parts;
    assert.ok(group, 'group created for expand pair');
    assert.ok(doc.body.children.includes(group), 'group appended to body');
    assert.equal(group.style.position, 'fixed');
    assert.equal(group.style.left, '0px');
    assert.equal(group.style.top, '0px');
    assert.equal(group.style.width, '320px');
    assert.equal(group.style.height, '640px');
    assert.equal(group.anims.length, 0, 'group has no geometry animation');
    assert.ok(shadowEl, 'shadow element created when target shadow is not none');
    assert.equal(shadowEl.hasAttribute('d-morph-shadow'), true);
    assert.equal(shadowEl.style.left, '0px');
    assert.equal(shadowEl.style.top, '0px');
    assert.equal(shadowEl.style.width, '320px');
    assert.equal(shadowEl.style.height, '640px');
    assert.equal(shadowEl.style.boxShadow, '0 2px 8px rgb(0, 0, 0)');
    assert.equal(shadowEl.style.backgroundColor, 'transparent');
    assert.equal(shadowEl.style.transformOrigin, '160px 640px', 'shadow origin is anchor target local 320 times 50 percent and 640 times 100 percent');
    assert.equal(group.children[0], shadowEl);
    assert.equal(group.children[1], clipLayer);
    assert.equal(clipLayer.hasAttribute('d-morph-clip'), true);
    assert.equal(clipLayer.style.left, '0px');
    assert.equal(clipLayer.style.top, '0px');
    assert.equal(clipLayer.style.width, '320px');
    assert.equal(clipLayer.style.height, '640px');
    assert.equal(clipLayer.style.backgroundColor, 'rgb(10, 20, 30)', 'clip layer uses target background when target clip is none');
    assert.equal(clipLayer.children[0], surfaceOld);
    assert.equal(clipLayer.children[1], contentWrap);
    assert.equal(contentWrap.hasAttribute('d-morph-content'), true);
    assert.equal(contentWrap.children[0], contentNew);
    assert.equal(surfaceOld.style.width, '100px');
    assert.equal(surfaceOld.style.height, '40px');
    assert.equal(surfaceOld.style.position, 'absolute');
    assert.equal(surfaceOld.style.left, '110px', 'surface old left is startRel x 110 minus 0');
    assert.equal(surfaceOld.style.top, '600px', 'surface old top is startRel y 600 minus 0');
    assert.equal(surfaceOld.style.display, 'block');
    assert.equal(contentWrap.style.left, '0px');
    assert.equal(contentWrap.style.top, '0px');
    assert.equal(contentWrap.style.width, '320px');
    assert.equal(contentWrap.style.height, '640px');
    assert.equal(contentNew.style.width, '320px');
    assert.equal(contentNew.style.height, '640px');
    assert.equal(contentNew.style.transformOrigin, '50% 100%');
    releaseHeld();
    await run.promise;
    assert.deepEqual(run.hooks, ['before', 'after']);
    assert.equal(doc.body.children.includes(group), false, 'group removed on landing');
  });

  it('dMotion opening clip animations match the expand contract', async () => {
    const run = await runClipTransition({
      startRect: expandStartRect,
      targetRect: expandTargetRect,
      startComputed: { borderRadius: '8px' },
      targetComputed: { borderRadius: '24px', boxShadow: '0 2px 8px rgb(0, 0, 0)' }
    });
    const { clipLayer, shadowEl, surfaceOld, contentWrap, contentNew } = run.parts;
    const clip = clipAnim(clipLayer);
    assert.deepEqual(clip.keyframes, [
      { clipPath: 'inset(600px 110px 0px 110px round 8px)' },
      { clipPath: 'inset(0px 0px 0px 0px round 24px)' }
    ], 'expand clip insets top 600 right 320 minus 210 equals 110 bottom 640 minus 640 equals 0 left 110');
    assertFramework(clip, 600, 'opening clip uses full duration and framework easing');
    const shadow = transformAnim(shadowEl);
    assert.deepEqual(shadow.keyframes, [
      { transform: 'translate(0px, 0px) scale(0.3125, 0.0625)' },
      { transform: 'translate(0px, 0px) scale(1, 1)' }
    ], 'expand shadow scale 100 divided by 320 equals 0 point 3125 and 40 divided by 640 equals 0 point 0625 at tuckVec 0 0');
    assertFramework(shadow, 600, 'opening shadow uses full duration and framework easing');
    assert.equal(transformAnim(surfaceOld), undefined, 'surface old has no transform animation');
    const oldFade = fadeAnim(surfaceOld);
    assert.deepEqual(oldFade.keyframes, [
      { opacity: '1', filter: 'blur(0px)' },
      { opacity: '0', filter: 'blur(8px)' }
    ]);
    assertFramework(oldFade, 600, 'old fade uses full duration and framework easing');
    assert.equal(contentWrap.anims.length, 0, 'expand tuckVec 110 plus 50 minus 160 equals 0 and 600 plus 40 minus 640 equals 0 so tuck is skipped');
    assert.equal(contentNew.style.transformOrigin, '50% 100%');
    const scale = transformAnim(contentNew);
    assert.deepEqual(scale.keyframes, [{ transform: 'scale(0.4)' }, { transform: 'scale(1)' }]);
    assertFramework(scale, 600, 'opening scale uses full duration and framework easing');
    const newFade = fadeAnim(contentNew);
    assert.deepEqual(newFade.keyframes, [
      { opacity: '0', filter: 'blur(8px)' },
      { opacity: '1', filter: 'blur(0px)' }
    ]);
    assertFramework(newFade, 600, 'new fade uses full duration and framework easing');
    assert.ok(run.animations.every((record) => record.options.duration === 600 && record.options.easing === FRAMEWORK_EASE && record.options.fill === 'both'), 'every flight animation uses duration 600 framework easing and fill both');
  });

  it('dMotion closing clip animations match the collapse contract', async () => {
    const run = await runClipTransition({
      startRect: expandTargetRect,
      targetRect: expandStartRect,
      startComputed: { borderRadius: '24px' },
      targetComputed: { borderRadius: '8px' }
    });
    const { group, clipLayer, shadowEl, surfaceOld, contentWrap, contentNew } = run.parts;
    assert.equal(shadowEl, null, 'no shadow element when target shadow is none');
    assert.equal(group.children.length, 1, 'group holds only the clip layer without a shadow');
    const clip = clipAnim(clipLayer);
    assert.deepEqual(clip.keyframes, [
      { clipPath: 'inset(-600px -110px 0px -110px round 24px)' },
      { clipPath: 'inset(0px 0px 0px 0px round 8px)' }
    ], 'collapse clip insets top minus 600 right 100 minus 210 equals minus 110 bottom 40 minus 40 equals 0 left minus 110');
    assertFramework(clip, 600, 'closing clip uses full duration with no duration split');
    assert.equal(surfaceOld.style.left, '-110px');
    assert.equal(surfaceOld.style.top, '-600px');
    assert.equal(transformAnim(surfaceOld), undefined, 'surface old has no transform animation');
    const oldFade = fadeAnim(surfaceOld);
    assert.deepEqual(oldFade.keyframes, [
      { opacity: '1', filter: 'blur(0px)' },
      { opacity: '0', filter: 'blur(8px)' }
    ]);
    assertFramework(oldFade, 600, 'closing old fade uses full duration and framework easing');
    assert.equal(contentWrap.anims.length, 0, 'collapse tuckVec minus 110 plus 160 minus 50 equals 0 and minus 600 plus 640 minus 40 equals 0 so tuck is skipped');
    assert.equal(contentNew.style.transformOrigin, '50% 100%');
    const scale = transformAnim(contentNew);
    assert.deepEqual(scale.keyframes, [{ transform: 'scale(2.5)' }, { transform: 'scale(1)' }]);
    assertFramework(scale, 600, 'closing scale uses full duration and framework easing');
    const newFade = fadeAnim(contentNew);
    assert.deepEqual(newFade.keyframes, [
      { opacity: '0', filter: 'blur(8px)' },
      { opacity: '1', filter: 'blur(0px)' }
    ]);
    assertFramework(newFade, 600, 'closing new fade uses full duration and framework easing');
    assert.ok(run.animations.every((record) => record.options.duration === 600 && record.options.easing === FRAMEWORK_EASE && record.options.fill === 'both'), 'every closing flight animation uses duration 600 framework easing and fill both');
  });

  it('dMotion disjoint equal size clip animates with tuck', async () => {
    const run = await runClipTransition({
      startRect: disjointEqualStartRect,
      targetRect: disjointEqualTargetRect,
      startComputed: { borderRadius: '8px' },
      targetComputed: { borderRadius: '8px' }
    });
    const { clipLayer, shadowEl, surfaceOld, contentWrap, contentNew } = run.parts;
    assert.equal(shadowEl, null, 'no shadow element when target shadow is none');
    const clip = clipAnim(clipLayer);
    assert.deepEqual(clip.keyframes, [
      { clipPath: 'inset(-170px 280px 170px -280px round 8px)' },
      { clipPath: 'inset(0px 0px 0px 0px round 8px)' }
    ], 'disjoint equal clip insets top minus 170 right 100 minus minus 180 equals 280 bottom 40 minus minus 130 equals 170 left minus 280');
    assertFramework(clip, 600, 'equal area clip uses full duration and framework easing');
    assert.equal(surfaceOld.style.left, '-280px');
    assert.equal(surfaceOld.style.top, '-170px');
    assert.equal(transformAnim(surfaceOld), undefined, 'surface old has no transform animation');
    const oldFade = fadeAnim(surfaceOld);
    assert.deepEqual(oldFade.keyframes, [
      { opacity: '1', filter: 'blur(0px)' },
      { opacity: '0', filter: 'blur(8px)' }
    ]);
    assertFramework(oldFade, 600, 'disjoint equal old fade uses full duration and framework easing');
    const tuck = transformAnim(contentWrap);
    assert.deepEqual(tuck.keyframes, [
      { transform: 'translate(-280px, -170px)' },
      { transform: 'translate(0px, 0px)' }
    ], 'disjoint equal tuckVec minus 280 plus 0 minus 0 equals minus 280 and minus 170 plus 0 minus 0 equals minus 170');
    assertFramework(tuck, 600, 'disjoint equal tuck uses full duration and framework easing');
    assert.equal(contentNew.style.transformOrigin, '0% 0%');
    const scale = transformAnim(contentNew);
    assert.deepEqual(scale.keyframes, [{ transform: 'scale(1)' }, { transform: 'scale(1)' }]);
    assertFramework(scale, 600, 'disjoint equal size scale uses derived fit factor 1 from equal ratios 100 divided by 100 and 40 divided by 40');
    const newFade = fadeAnim(contentNew);
    assert.deepEqual(newFade.keyframes, [
      { opacity: '0', filter: 'blur(8px)' },
      { opacity: '1', filter: 'blur(0px)' }
    ]);
    assertFramework(newFade, 600, 'disjoint equal new fade uses full duration and framework easing');
  });

  it('dMotion disjoint unequal tuck follows the center anchor', async () => {
    const run = await runClipTransition({
      startRect: disjointStartRect,
      targetRect: disjointTargetRect,
      startComputed: { borderRadius: '8px' },
      targetComputed: { borderRadius: '24px', boxShadow: '0 4px 12px rgb(0, 0, 0)', clipPath: 'inset(4px 4px 4px 4px)' }
    });
    const { clipLayer, shadowEl, surfaceOld, contentWrap, contentNew } = run.parts;
    assert.equal(clipLayer.style.backgroundColor, 'transparent', 'clip layer background is transparent when target clip is not none');
    assert.ok(shadowEl, 'shadow element created when target shadow is not none');
    assert.equal(shadowEl.style.transformOrigin, '160px 0px', 'shadow origin is anchor target local 320 times 50 percent and 640 times 0 percent');
    const shadow = transformAnim(shadowEl);
    assert.deepEqual(shadow.keyframes, [
      { transform: 'translate(0px, -370px) scale(0.3125, 0.0625)' },
      { transform: 'translate(0px, 0px) scale(1, 1)' }
    ], 'disjoint shadow rides tuckVec 0 minus 370 with scale 100 divided by 320 and 40 divided by 640');
    assertFramework(shadow, 600, 'disjoint shadow uses full duration and framework easing');
    const clip = clipAnim(clipLayer);
    assert.deepEqual(clip.keyframes, [
      { clipPath: 'inset(-370px 110px 970px 110px round 8px)' },
      { clipPath: 'inset(0px 0px 0px 0px round 24px)' }
    ], 'disjoint clip insets top minus 370 right 320 minus 210 equals 110 bottom 640 minus minus 330 equals 970 left 110');
    assertFramework(clip, 600, 'disjoint clip uses full duration and framework easing');
    assert.equal(surfaceOld.style.left, '110px');
    assert.equal(surfaceOld.style.top, '-370px');
    assert.equal(transformAnim(surfaceOld), undefined, 'surface old has no transform animation');
    const oldFade = fadeAnim(surfaceOld);
    assert.deepEqual(oldFade.keyframes, [
      { opacity: '1', filter: 'blur(0px)' },
      { opacity: '0', filter: 'blur(8px)' }
    ]);
    assertFramework(oldFade, 600, 'disjoint old fade uses full duration and framework easing');
    const tuck = transformAnim(contentWrap);
    assert.deepEqual(tuck.keyframes, [
      { transform: 'translate(0px, -370px)' },
      { transform: 'translate(0px, 0px)' }
    ], 'disjoint tuckVec 110 plus 50 minus 160 equals 0 and minus 370 plus 0 minus 0 equals minus 370');
    assertFramework(tuck, 600, 'disjoint tuck uses full duration and framework easing');
    assert.equal(contentNew.style.transformOrigin, '50% 0%');
    const scale = transformAnim(contentNew);
    assert.deepEqual(scale.keyframes, [{ transform: 'scale(0.4)' }, { transform: 'scale(1)' }]);
    assertFramework(scale, 600, 'disjoint unequal scale uses opening factor');
    const newFade = fadeAnim(contentNew);
    assert.deepEqual(newFade.keyframes, [
      { opacity: '0', filter: 'blur(8px)' },
      { opacity: '1', filter: 'blur(0px)' }
    ]);
    assertFramework(newFade, 600, 'disjoint new fade uses full duration and framework easing');
  });

  it('dMotion edge anchored bottom right opening uses derived fit scale', async () => {
    const run = await runClipTransition({
      startRect: edgeStartRect,
      targetRect: edgeTargetRect,
      startComputed: { borderRadius: '8px' },
      targetComputed: { borderRadius: '8px' }
    });
    const { clipLayer, contentWrap, contentNew } = run.parts;
    assert.equal(contentNew.style.transformOrigin, '100% 100%', 'edge opening anchor is bottom right with rights equal at 320 and bottoms equal at 640');
    const clip = clipAnim(clipLayer);
    assert.deepEqual(clip.keyframes, [
      { clipPath: 'inset(600px 0px 0px 220px round 8px)' },
      { clipPath: 'inset(0px 0px 0px 0px round 8px)' }
    ], 'edge opening clip insets top 600 right 320 minus 320 equals 0 bottom 640 minus 640 equals 0 left 220');
    assertFramework(clip, 600, 'edge opening clip uses full duration and framework easing');
    assert.equal(contentWrap.anims.length, 0, 'edge opening tuckVec 220 plus 100 minus 320 equals 0 and 600 plus 40 minus 640 equals 0 so tuck is skipped');
    const scale = transformAnim(contentNew);
    assert.deepEqual(scale.keyframes, [{ transform: 'scale(0.0625)' }, { transform: 'scale(1)' }], 'edge opening scale is min of 100 divided by 320 equals 0 point 3125 and 40 divided by 640 equals 0 point 0625');
    assertFramework(scale, 600, 'edge opening scale uses full duration and framework easing');
    const s0 = 0.0625;
    assert.equal(s0 * edgeTargetRect.height, edgeStartRect.height, 'edge opening fit scaled target height 0 point 0625 times 640 equals start height 40');
    assert.equal(s0 * edgeTargetRect.width, 20, 'edge opening fit scaled target width 0 point 0625 times 320 equals 20');
    assert.ok(s0 * edgeTargetRect.width <= edgeStartRect.width, 'edge opening fit scaled target width 20 is at most start width 100');
  });

  it('dMotion edge anchored bottom right collapsing uses derived fit scale', async () => {
    const run = await runClipTransition({
      startRect: edgeTargetRect,
      targetRect: edgeStartRect,
      startComputed: { borderRadius: '8px' },
      targetComputed: { borderRadius: '8px' }
    });
    const { clipLayer, contentWrap, contentNew } = run.parts;
    assert.equal(contentNew.style.transformOrigin, '100% 100%', 'edge collapsing anchor is bottom right with rights equal at 320 and bottoms equal at 640');
    const clip = clipAnim(clipLayer);
    assert.deepEqual(clip.keyframes, [
      { clipPath: 'inset(-600px 0px 0px -220px round 8px)' },
      { clipPath: 'inset(0px 0px 0px 0px round 8px)' }
    ], 'edge collapsing clip insets top minus 600 right 100 minus 100 equals 0 bottom 40 minus 40 equals 0 left minus 220');
    assertFramework(clip, 600, 'edge collapsing clip uses full duration and framework easing');
    assert.equal(contentWrap.anims.length, 0, 'edge collapsing tuckVec minus 220 plus 320 minus 100 equals 0 and minus 600 plus 640 minus 40 equals 0 so tuck is skipped');
    const scale = transformAnim(contentNew);
    assert.deepEqual(scale.keyframes, [{ transform: 'scale(2.5)' }, { transform: 'scale(1)' }], 'edge collapsing scale is min of max of 320 divided by 100 equals 3 point 2 and 640 divided by 40 equals 16 capped at 2 point 5 equals 2 point 5');
    assertFramework(scale, 600, 'edge collapsing scale uses full duration and framework easing');
    const s0 = 2.5;
    assert.equal(s0 * edgeStartRect.height, 100, 'edge collapsing capped scaled target height 2 point 5 times 40 equals 100');
    assert.ok(s0 * edgeStartRect.height <= edgeTargetRect.height, 'edge collapsing capped scaled target height 100 is at most start height 640');
    assert.equal(s0 * edgeStartRect.width, 250, 'edge collapsing capped scaled target width 2 point 5 times 100 equals 250');
    assert.ok(s0 * edgeStartRect.width > edgeStartRect.width, 'edge collapsing capped scaled target width 250 exceeds target width 100 so entered content overflows the target box');
    assert.ok(s0 * edgeStartRect.width <= edgeTargetRect.width, 'edge collapsing capped scaled target width 250 is at most start width 320');
  });

  it('dMotion anchor invariant holds at both endpoints', async () => {
    const cases = [
      { label: 'expand anchor', startRect: expandStartRect, targetRect: expandTargetRect, origin: '50% 100%' },
      { label: 'disjoint anchor', startRect: disjointStartRect, targetRect: disjointTargetRect, origin: '50% 0%' },
      { label: 'disjoint equal anchor', startRect: disjointEqualStartRect, targetRect: disjointEqualTargetRect, origin: '0% 0%' }
    ];
    for (const entry of cases) {
      const run = await runClipTransition({ startRect: entry.startRect, targetRect: entry.targetRect });
      const { clipLayer, contentWrap, contentNew } = run.parts;
      assert.equal(contentNew.style.transformOrigin, entry.origin, entry.label + ' origin');
      const parts = entry.origin.split(' ');
      const pctX = parseFloat(parts[0]) / 100;
      const pctY = parseFloat(parts[1]) / 100;
      const anchorStartLocal = [entry.startRect.width * pctX, entry.startRect.height * pctY];
      const anchorTargetLocal = [entry.targetRect.width * pctX, entry.targetRect.height * pctY];
      const startRel = [entry.startRect.left - entry.targetRect.left, entry.startRect.top - entry.targetRect.top];
      const insetStart = parseInset(clipAnim(clipLayer).keyframes[0].clipPath);
      assert.deepEqual(insetStart.slice(0, 4), [
        startRel[1],
        entry.targetRect.width - (startRel[0] + entry.startRect.width),
        entry.targetRect.height - (startRel[1] + entry.startRect.height),
        startRel[0]
      ], entry.label + ' clip start insets are top right bottom left from startRel and start size');
      const tuckAnim = transformAnim(contentWrap);
      const tuckStart = tuckAnim ? parseTranslate(tuckAnim.keyframes[0].transform) : [0, 0];
      const tuckEnd = tuckAnim ? parseTranslate(tuckAnim.keyframes[1].transform) : [0, 0];
      const expectedStart = [startRel[0] + anchorStartLocal[0], startRel[1] + anchorStartLocal[1]];
      const expectedEnd = anchorTargetLocal;
      const atStart = [tuckStart[0] + anchorTargetLocal[0], tuckStart[1] + anchorTargetLocal[1]];
      const atEnd = [tuckEnd[0] + anchorTargetLocal[0], tuckEnd[1] + anchorTargetLocal[1]];
      assert.deepEqual(atStart, expectedStart, entry.label + ' anchor at progress zero is wrap translate plus anchor target local in group coords');
      assert.deepEqual(atEnd, expectedEnd, entry.label + ' anchor at progress one is anchor target local in group coords');
    }
  });

  it('dMotion degenerate zero area target lands without clones', async () => {
    const run = await runClipTransition({
      startRect: expandStartRect,
      targetRect: { left: 0, top: 0, width: 0, height: 640 }
    });
    assert.equal(run.parts.clipLayer, undefined, 'no clip layer for zero area target');
    assert.equal(run.parts.shadowEl, undefined, 'no shadow element for zero area target');
    assert.equal(run.animations.length, 0, 'no animations for zero area target');
    assert.deepEqual(run.hooks, ['before', 'after']);
    assert.equal(run.startMorph._hidden, true);
    assert.equal(run.targetMorph._hidden, false);
    assert.equal(doc.body.children.length, 0);
  });

  it('dMotion degenerate zero area start lands without clones', async () => {
    const run = await runClipTransition({
      startRect: { left: 110, top: 600, width: 0, height: 40 },
      targetRect: expandTargetRect
    });
    assert.equal(run.parts.clipLayer, undefined, 'no clip layer for zero area start');
    assert.equal(run.parts.shadowEl, undefined, 'no shadow element for zero area start');
    assert.equal(run.animations.length, 0, 'no animations for zero area start');
    assert.deepEqual(run.hooks, ['before', 'after']);
    assert.equal(run.startMorph._hidden, true);
    assert.equal(run.targetMorph._hidden, false);
    assert.equal(doc.body.children.length, 0);
  });

  it('dMotion transitioning guard ignores a second transition', async () => {
    const run = await runClipTransition({ hold: true, startRect: expandStartRect, targetRect: expandTargetRect });
    assert.deepEqual(run.hooks, ['before']);
    await run.motion.transition('src', 'dest');
    assert.deepEqual(run.hooks, ['before'], 'second transition ignored while first runs');
    assert.equal(run.createdElements.filter((el) => el.hasAttribute('d-morph-clip')).length, 1);
    releaseHeld();
    await run.promise;
    assert.deepEqual(run.hooks, ['before', 'after']);
  });

  it('dMotion cancels press feedback when transition starts', async () => {
    const listeners = {};
    installHarness({ listeners });
    const motion = loadMotion();
    const startMorph = makeMorph({ rect: expandStartRect });
    const targetMorph = makeMorph({ rect: expandTargetRect });
    motion.register('src', startMorph);
    motion.register('dest', targetMorph);
    let pressAnim = null;
    const pressChild = {
      nodeType: 1,
      style: {},
      animate() { pressAnim = { cancelled: false, cancel() { this.cancelled = true; } }; return pressAnim; }
    };
    const trigger = {
      firstElementChild: pressChild,
      style: {},
      getAttribute: (name) => (name === 'd-action' ? 'click' : name === 'd-duration' ? '600' : null)
    };
    listeners.pointerdown({
      pointerType: 'mouse',
      button: 0,
      clientX: 10,
      clientY: 10,
      target: { closest: (selector) => (selector === 'd-morph[d-action]' ? trigger : null) }
    });
    assert.ok(pressAnim, 'press animation started');
    assert.equal(pressAnim.cancelled, false);
    await motion.transition('src', 'dest', trigger);
    assert.equal(pressAnim.cancelled, true, 'press animation cancelled by transition');
  });

  it('dMotion waits for target image decode before creating clip layer', async () => {
    installHarness();
    const motion = loadMotion();
    let resolveDecode;
    const decodePromise = new Promise((resolve) => { resolveDecode = resolve; });
    let decodeCalls = 0;
    const img = { complete: false, naturalWidth: 0, decode() { decodeCalls++; return decodePromise; } };
    const startMorph = makeMorph({ rect: expandStartRect });
    const targetMorph = makeMorph({ rect: expandTargetRect, imgs: [img] });
    const hooks = [];
    motion.listen('src', 'dest', () => hooks.push('before'), 'before');
    motion.listen('src', 'dest', () => hooks.push('after'), 'after');
    motion.register('src', startMorph);
    motion.register('dest', targetMorph);
    const promise = motion.transition('src', 'dest');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(decodeCalls, 1);
    assert.deepEqual(hooks, ['before']);
    assert.equal(clipParts().clipLayer, undefined, 'clip layer waits for decode');
    resolveDecode();
    await promise;
    assert.ok(clipParts().clipLayer, 'clip layer created after decode');
    assert.deepEqual(hooks, ['before', 'after']);
  });

  it('dMotion places group in shared parent with parent relative geometry', async () => {
    const sharedParent = makeEl('div', {
      rect: { left: 50, top: 60, width: 900, height: 900 },
      computed: { position: 'static', borderLeftWidth: '0px', borderTopWidth: '0px' }
    });
    sharedParent.style.position = '';
    const run = await runClipTransition({
      hold: true,
      sharedParent,
      startRect: { left: 160, top: 660, width: 100, height: 40 },
      targetRect: { left: 50, top: 60, width: 320, height: 640 }
    });
    const { group, clipLayer, surfaceOld } = run.parts;
    assert.ok(sharedParent.children.includes(group), 'group appended to shared parent');
    assert.equal(doc.body.children.includes(group), false);
    assert.equal(group.style.position, 'absolute');
    assert.equal(group.style.left, '0px', 'group left is target viewport 50 minus flight offset 50');
    assert.equal(group.style.top, '0px', 'group top is target viewport 60 minus flight offset 60');
    assert.equal(group.style.width, '320px');
    assert.equal(group.style.height, '640px');
    assert.equal(surfaceOld.style.left, '110px', 'surface old left is startRel 160 minus 50');
    assert.equal(surfaceOld.style.top, '600px', 'surface old top is startRel 660 minus 60');
    assert.deepEqual(parseInset(clipAnim(clipLayer).keyframes[0].clipPath).slice(0, 4), [600, 110, 0, 110], 'shared parent clip start insets from startRel 110 600');
    assert.equal(sharedParent.style.position, 'relative');
    releaseHeld();
    await run.promise;
    assert.equal(sharedParent.children.includes(group), false);
    assert.equal(sharedParent.style.position, '');
  });

  it('dMotion shared parent group placement uses flight offsets after hides', async () => {
    const sharedParent = makeEl('div', {
      rect: { left: 30, top: 500, width: 900, height: 900 },
      computed: { position: 'static', borderLeftWidth: '0px', borderTopWidth: '0px' }
    });
    sharedParent.style.position = '';
    const run = await runClipTransition({
      hold: true,
      sharedParent,
      onTargetHide: () => { sharedParent._rect = { ...sharedParent._rect, top: 572 }; },
      startRect: { left: 260, top: 1000, width: 100, height: 40 },
      targetRect: { left: 150, top: 400, width: 320, height: 640 }
    });
    const { group, surfaceOld } = run.parts;
    assert.ok(sharedParent.children.includes(group), 'group appended to shared parent');
    assert.equal(group.style.position, 'absolute');
    assert.equal(group.style.left, '120px', 'group left is target viewport 150 minus flight offset 30');
    assert.equal(group.style.top, '-172px', 'group top is target viewport 400 minus flight offset 572 after parent top moved from 500 to 572 during hides');
    assert.equal(surfaceOld.style.left, '110px', 'surface old left is startRel 260 minus 150 from viewport measurements');
    assert.equal(surfaceOld.style.top, '600px', 'surface old top is startRel 1000 minus 400 from viewport measurements');
    releaseHeld();
    await run.promise;
    assert.equal(sharedParent.children.includes(group), false);
  });

  it('dMotion places group in clip wrapper at start view offsets', async () => {
    const run = await runClipTransition({
      hold: true,
      startRect: expandStartRect,
      targetRect: { left: 20, top: 400, width: 320, height: 640 },
      startComputed: { clipPath: 'inset(12px 12px 12px 12px)' }
    });
    const { group, clipLayer, surfaceOld } = run.parts;
    const wrapper = run.createdElements.find((el) => el.className === 'd-morph-clip-wrapper');
    assert.ok(wrapper, 'clip wrapper created');
    assert.ok(doc.body.children.includes(wrapper), 'clip wrapper appended to body');
    assert.equal(group.parentElement, wrapper);
    assert.equal(wrapper.style.left, '110px');
    assert.equal(wrapper.style.top, '600px');
    assert.equal(wrapper.style.clipPath, 'inset(12px 12px 12px 12px)');
    assert.equal(group.style.position, 'absolute');
    assert.equal(group.style.left, '-90px', 'group left is target viewport 20 minus start view 110 equals minus 90');
    assert.equal(group.style.top, '-200px', 'group top is target viewport 400 minus start view 600 equals minus 200');
    assert.equal(clipLayer.style.left, '0px');
    assert.equal(clipLayer.style.top, '0px');
    assert.equal(surfaceOld.style.left, '90px', 'surface old left is startRel 110 minus 20');
    assert.equal(surfaceOld.style.top, '200px', 'surface old top is startRel 600 minus 400');
    const clip = clipAnim(clipLayer);
    assert.deepEqual(clip.keyframes, [
      { clipPath: 'inset(200px 130px 400px 90px round 0px)' },
      { clipPath: 'inset(0px 0px 0px 0px round 0px)' }
    ], 'clip wrapper clip insets top 200 right 320 minus 190 equals 130 bottom 640 minus 240 equals 400 left 90');
    assertFramework(clip, 600, 'clip wrapper clip uses full duration and framework easing');
    releaseHeld();
    await run.promise;
    assert.equal(doc.body.children.includes(wrapper), false);
    assert.equal(wrapper.removed, true);
  });

  it('dMotion flow animates the real start element', async () => {
    const run = await runClipTransition({
      startRect: expandStartRect,
      targetRect: expandTargetRect,
      startComputed: { position: 'static' },
      targetComputed: { position: 'static' }
    });
    const flow = run.startMorph.anims.find((record) => record.keyframes[0].width !== undefined);
    assert.ok(flow, 'flow animation recorded on start element');
    assert.deepEqual(flow.keyframes, [
      { width: '100px', height: '40px' },
      { width: '320px', height: '640px' }
    ]);
    assert.equal(flow.options.duration, 600);
    assert.equal(flow.options.easing, 'cubic-bezier(0.22, 1, 0.36, 1)');
    assert.equal(flow.options.fill, 'both');
    assert.equal(flow.anim.cancelled, true, 'flow animation cancelled on landing');
    assert.ok(run.startMorph.style._setCalls.some((call) => call.name === 'opacity' && call.value === '0' && call.priority === 'important'));
  });

  it('dMotion copies state and sanitizes clones', async () => {
    const makeControl = () => ({ attrs: {}, setAttribute(name, value) { this.attrs[name] = String(value); } });
    const drawCalls = [];
    const srcCanvas = { width: 64, height: 32, offsetWidth: 64, offsetHeight: 32, getContext: () => null };
    const destCanvas = { width: 0, height: 0, style: {}, getContext: () => ({ drawImage: (...args) => { drawCalls.push(args); } }) };
    const startDestInputs = [{ value: '' }, { checked: false }];
    const targetDestInput = { value: '' };
    const startControls = [makeControl(), makeControl()];
    const targetControls = [makeControl()];
    const nested = [{
      attrs: { 'd-visible': '' },
      setAttribute(name, value) { this.attrs[name] = String(value); },
      removeAttribute(name) { delete this.attrs[name]; }
    }];
    const run = await runClipTransition({
      startRect: expandStartRect,
      targetRect: expandTargetRect,
      startAttrs: { name: 'src', 'd-visible': '' },
      targetAttrs: { name: 'dest', 'd-visible': '' },
      startInputs: [{ type: 'text', value: 'hello' }, { type: 'checkbox', checked: true }],
      startDestInputs,
      startCanvases: [srcCanvas],
      startDestCanvases: [destCanvas],
      startDestControls: startControls,
      startDestNested: nested,
      targetInputs: [{ type: 'text', value: 'world' }],
      targetDestInputs: [targetDestInput],
      targetDestControls: targetControls
    });
    const { surfaceOld, contentNew } = run.parts;
    assert.equal(startDestInputs[0].value, 'hello');
    assert.equal(startDestInputs[1].checked, true);
    assert.equal(targetDestInput.value, 'world');
    assert.equal(destCanvas.width, 64);
    assert.equal(destCanvas.height, 32);
    assert.equal(destCanvas.style.width, '64px');
    assert.equal(destCanvas.style.height, '32px');
    assert.deepEqual(drawCalls, [[srcCanvas, 0, 0]]);
    assert.equal(surfaceOld.hasAttribute('d-morph-proxy'), true);
    assert.equal(surfaceOld.getAttribute('d-visible'), null);
    assert.equal(contentNew.hasAttribute('d-morph-proxy'), true);
    assert.equal(contentNew.getAttribute('d-visible'), null);
    assert.equal(nested[0].attrs['d-morph-proxy'], '');
    assert.equal('d-visible' in nested[0].attrs, false);
    for (const control of [...startControls, ...targetControls]) {
      assert.equal(control.attrs.tabindex, '-1');
      assert.equal(control.attrs.disabled, '');
    }
  });

  it('dMotion restores saved styles and lands hidden start shown target', async () => {
    const run = await runClipTransition({
      startRect: expandStartRect,
      targetRect: expandTargetRect,
      startStyle: { width: '101px', height: '41px', paddingTop: '1px', marginTop: '2px' },
      targetStyle: { width: '202px', height: '642px', paddingTop: '3px', marginTop: '4px' }
    });
    assert.equal(run.startMorph.style.width, '101px');
    assert.equal(run.startMorph.style.height, '41px');
    assert.equal(run.startMorph.style.paddingTop, '1px');
    assert.equal(run.startMorph.style.marginTop, '2px');
    assert.equal(run.targetMorph.style.width, '202px');
    assert.equal(run.targetMorph.style.height, '642px');
    assert.equal(run.targetMorph.style.paddingTop, '3px');
    assert.equal(run.targetMorph.style.marginTop, '4px');
    assert.equal(run.startMorph._hidden, true);
    assert.equal(run.targetMorph._hidden, false);
    assert.deepEqual(run.hooks, ['before', 'after']);
    assert.equal(doc.body.children.length, 0, 'group removed after landing');
  });
});