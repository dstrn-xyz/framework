/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import AssetCompiler from '../core/views/AssetCompiler.js';
import Config from '../core/support/Config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const utilsPath = path.join(__dirname, '../core/js/utils.js');
const utilsCode = fs.readFileSync(utilsPath, 'utf8');

const mockWindow = () => {
  const listeners = new Map();
  const storage = new Map();
  
  global.window = {
    dUtils: {},
    addEventListener: (type, cb) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(cb);
    },
    dispatchEvent: (event) => {
      const type = typeof event === 'string' ? event : event.type;
      if (listeners.has(type)) listeners.get(type).forEach(cb => cb(event));
    },
    setTimeout: global.setTimeout,
    clearTimeout: global.clearTimeout,
    requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 0),
    localStorage: {
      getItem: (key) => storage.get(key) || null,
      setItem: (key, val) => storage.set(key, val),
      removeItem: (key) => storage.delete(key),
      clear: () => storage.clear(),
    },
    navigator: {
      clipboard: {
        writeText: async (text) => { window.clipboardText = text; }
      }
    },
    location: { href: 'http://localhost/' }
  };
  global.document = {
    documentElement: { lang: 'en' },
    body: {
      appendChild: (el) => { el.parentNode = global.document.body; return el; },
      prepend: (el) => { el.parentNode = global.document.body; return el; },
      contains: () => true,
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: (tag) => {
      const el = {
        tagName: tag.toUpperCase(),
        classes: new Set(),
        style: {},
        attrs: {},
        children: [],
        addEventListener: () => {},
        removeEventListener: () => {},
        appendChild: function(child) { this.children.push(child); child.parentNode = this; },
        insertBefore: function(child) { this.children.unshift(child); child.parentNode = this; },
        setAttribute: function(n, v) { this.attrs[n] = v; },
        getAttribute: function(n) { return this.attrs[n]; },
        hasAttribute: function(n) { return n in this.attrs; },
        insertAdjacentElement: function(pos, adj) { this.adjacent = adj; }
      };
      el.classList = {
        add: (...cs) => cs.forEach(c => el.classes.add(c)),
        remove: (...cs) => cs.forEach(c => el.classes.delete(c)),
        contains: (c) => el.classes.has(c),
        toggle: (c, force) => {
          if (force === true) { el.classes.add(c); return true; }
          if (force === false) { el.classes.delete(c); return false; }
          if (el.classes.has(c)) { el.classes.delete(c); return false; }
          el.classes.add(c);
          return true;
        }
      };
      return el;
    },
    addEventListener: (type, cb) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(cb);
    }
  };
  global.HTMLElement = class {};
  global.Event = class { constructor(type) { this.type = type; } };
  global.requestAnimationFrame = global.window.requestAnimationFrame;
  global.localStorage = global.window.localStorage;
  global.Intl = {
    DateTimeFormat: function() {
      return {
        resolvedOptions: () => ({ timeZone: 'UTC' }),
        format: (date) => date.toISOString()
      };
    }
  };
};

mockWindow();

(function() {
  const scriptContent = utilsCode + '\nexport const dUtils = window.dUtils;';
})();

const runUtils = () => {
  const fn = new Function('window', 'document', 'navigator', 'localStorage', 'requestAnimationFrame', 'Intl', 'Event', 'HTMLElement', utilsCode);
  fn(global.window, global.document, global.window.navigator, global.window.localStorage, global.window.requestAnimationFrame, global.Intl, global.Event, global.HTMLElement);
};

runUtils();

const u = global.window.dUtils;

describe('frontend utils', () => {
  it('type checks work correctly', () => {
    assert.equal(u.isString('hello'), true);
    assert.equal(u.isNumber(42), true);
    assert.equal(u.isBoolean(true), true);
    assert.equal(u.isArray([]), true);
    assert.equal(u.isObject({}), true);
    assert.equal(u.isUndefined(undefined), true);
    assert.equal(u.isNull(null), true);
    assert.equal(u.isEmpty(''), true);
    assert.equal(u.isEmpty([]), true);
    assert.equal(u.isEmpty(null), true);
    assert.equal(u.isEmpty(undefined), true);
    assert.equal(u.isEmpty({}), true);
    assert.equal(u.isEmpty({ a: 1 }), false);
    assert.equal(u.isEmpty([1]), false);
    assert.equal(u.isEmpty('a'), false);
  });

  it('array and string manipulation', () => {
    assert.equal(u.move('abc', 0, 1), 'bac');
    assert.deepEqual(u.move([1, 2, 3], 0, 1), [2, 1, 3]);
    assert.equal(u.limit('hello', 3), 'hel');
    assert.equal(u.uniquify('aabbcc'), 'abc');
  });

  it('dom helpers: addClass, removeClass, toggleClass', () => {
    const el = global.document.createElement('div');
    u.addClass('foo', el);
    assert.equal(el.classList.contains('foo'), true);
    u.removeClass('foo', el);
    assert.equal(el.classList.contains('foo'), false);
    u.toggleClass('bar', el);
    assert.equal(el.classList.contains('bar'), true);
  });

  it('handles null element or missing class name in dom helpers without throwing', () => {
    assert.doesNotThrow(() => {
      u.addClass('foo', null);
      u.addClass(null, global.document.createElement('div'));
      u.removeClass('foo', null);
      u.removeClass(null, global.document.createElement('div'));
      u.toggleClass('foo', null);
      u.toggleClass(null, global.document.createElement('div'));
    });
    assert.equal(u.hasClass('foo', null), false);
    assert.equal(u.hasClass(null, global.document.createElement('div')), false);
  });

  it('dom helpers add and remove space-separated and array classes', () => {
    const el = global.document.createElement('div');
    u.addClass('one two', el);
    assert.equal(el.classList.contains('one'), true);
    assert.equal(el.classList.contains('two'), true);
    u.removeClass('one two', el);
    assert.equal(el.classList.contains('one'), false);
    assert.equal(el.classList.contains('two'), false);

    u.addClass(['three', 'four'], el);
    assert.equal(el.classList.contains('three'), true);
    assert.equal(el.classList.contains('four'), true);

    u.addClass(['five six', 'seven'], el);
    assert.equal(el.classList.contains('five'), true);
    assert.equal(el.classList.contains('six'), true);
    assert.equal(el.classList.contains('seven'), true);

    u.removeClass(['three four'], el);
    assert.equal(el.classList.contains('three'), false);
    assert.equal(el.classList.contains('four'), false);
    assert.equal(el.classList.contains('five'), true);

    u.removeClass(['five', 'six seven'], el);
    assert.equal(el.classList.contains('five'), false);
    assert.equal(el.classList.contains('six'), false);
    assert.equal(el.classList.contains('seven'), false);
  });

  it('dom helpers toggle multi classes with explicit state and independently without state', () => {
    const el = global.document.createElement('div');
    u.toggleClass('on-a on-b', el, true);
    assert.equal(el.classList.contains('on-a'), true);
    assert.equal(el.classList.contains('on-b'), true);
    u.toggleClass(['on-a', 'on-b'], el, true);
    assert.equal(el.classList.contains('on-a'), true);
    assert.equal(el.classList.contains('on-b'), true);
    u.toggleClass('on-a on-b', el, false);
    assert.equal(el.classList.contains('on-a'), false);
    assert.equal(el.classList.contains('on-b'), false);
    u.toggleClass(['on-a', 'on-b'], el, false);
    assert.equal(el.classList.contains('on-a'), false);
    assert.equal(el.classList.contains('on-b'), false);

    u.addClass('mix-a', el);
    u.toggleClass(['mix-a', 'mix-b'], el);
    assert.equal(el.classList.contains('mix-a'), false);
    assert.equal(el.classList.contains('mix-b'), true);
    u.toggleClass('mix-a mix-b', el);
    assert.equal(el.classList.contains('mix-a'), true);
    assert.equal(el.classList.contains('mix-b'), false);
  });

  it('dom helpers hasClass requires every token for multi values', () => {
    const el = global.document.createElement('div');
    u.addClass('has-a has-b', el);
    assert.equal(u.hasClass('has-a', el), true);
    assert.equal(u.hasClass('has-a has-b', el), true);
    assert.equal(u.hasClass(['has-a', 'has-b'], el), true);
    assert.equal(u.hasClass('has-a missing', el), false);
    assert.equal(u.hasClass(['has-a', 'missing'], el), false);
    assert.equal(u.hasClass('missing has-b', el), false);
  });

  it('dom helpers handle empty duplicate and invalid tokens without throwing', () => {
    const el = global.document.createElement('div');
    assert.doesNotThrow(() => {
      u.addClass('dup-a  dup-a dup-b', el);
      u.addClass('', el);
      u.addClass([], el);
      u.addClass([null, 42, 'array-valid'], el);
      u.addClass(42, el);
      u.removeClass('  ', el);
      u.toggleClass('', el);
      u.toggleClass([], el, true);
      u.toggleClass(null, el);
    });
    assert.equal(el.classList.contains('dup-a'), true);
    assert.equal(el.classList.contains('dup-b'), true);
    assert.equal(el.classList.contains('array-valid'), true);
    assert.equal(u.hasClass('', el), false);
    assert.equal(u.hasClass([], el), false);
    assert.equal(u.hasClass([null], el), false);
    assert.equal(u.hasClass('dup-a dup-a dup-b', el), true);
  });

  it('Storage helper', () => {
    u.Storage.set('test', { a: 1 });
    assert.deepEqual(u.Storage.get('test'), { a: 1 });
    u.Storage.remove('test');
    assert.equal(u.Storage.get('test'), null);
  });

  it('random integer generation', () => {
    const val = u.random(10, 20);
    assert.ok(val >= 10 && val <= 20);
  });

  it('date formatting', () => {
    const d = new Date('2024-01-01T12:00:00Z');
    const formatted = u.formatDate(d);
    assert.match(formatted, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.match(u.formatDate(d, false), /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(u.formatTime(65), '01:05');
    assert.equal(u.formatTime(-5), '00:00');
    assert.ok(u.localizeDate(d).includes('2024'));
    assert.throws(() => u.formatDate(null), /invalid date input: null/);
  });

  it('uniqueId generation', () => {
    const id1 = u.uniqueId();
    const id2 = u.uniqueId();
    assert.notEqual(id1, id2);
    assert.equal(typeof id1, 'string');
  });

  it('distance compares nested objects correctly', () => {
    const o1 = { a: 1, nested: { b: 2, c: 'text' } };
    const o2 = { a: 1, nested: { b: 2, c: 'text' } };
    const o3 = { a: 1, nested: { b: 2, c: 'different' } };
    assert.equal(u.distance(o1, o2), 0);
    assert.equal(u.distance(o1, o3), 1);
  });

  it('cleanStack strips internal framework bundles and functions', () => {
    let thrownError = null;
    const fakeScope = {
      querySelector: () => {
        const err = new Error("Failed to execute 'querySelector' on 'Document': '#' is not a valid selector.");
        err.stack = `Error: Failed to execute 'querySelector' on 'Document': '#' is not a valid selector.\n    at eval (docs.js:12:35)\n    at select (http://localhost:8250/js/dstrn.js:10546:12)\n    at listen (dstrn.js:100:1)\n    at async dstrn.js:862:25\n    at debugbar.js:503:15`;
        throw err;
      }
    };
    try {
      u.select('#', fakeScope);
    } catch (e) {
      thrownError = e;
    }
    assert.ok(thrownError);
    assert.ok(thrownError.stack.includes('docs.js:12:35'));
    assert.ok(!thrownError.stack.includes('dstrn.js'));
    assert.ok(!thrownError.stack.includes('debugbar.js'));
    assert.ok(!thrownError.stack.includes('listen'));
  });

  it('cleanStack preserves user application functions with similar names', () => {
    let thrownError = null;
    const fakeScope = {
      querySelector: () => {
        const err = new Error("Failed to execute 'querySelector' on 'Document': '#' is not a valid selector.");
        err.stack = `Error: Failed to execute 'querySelector' on 'Document': '#' is not a valid selector.\n    at selectTab (tabs.js:10:5)\n    at select (tabs.js:20:3)\n    at listen (events.js:15:3)\n    at onSelect (dropdown.js:25:3)\n    at calculateDistance (geo.js:80:12)\n    at distance (geo.js:90:5)\n    at formatDate (time.js:4:1)\n    at select (http://localhost:8250/js/dstrn.js:10546:12)`;
        throw err;
      }
    };
    try {
      u.select('#', fakeScope);
    } catch (e) {
      thrownError = e;
    }
    assert.ok(thrownError);
    assert.ok(thrownError.stack.includes('selectTab (tabs.js:10:5)'));
    assert.ok(thrownError.stack.includes('select (tabs.js:20:3)'));
    assert.ok(thrownError.stack.includes('listen (events.js:15:3)'));
    assert.ok(thrownError.stack.includes('onSelect (dropdown.js:25:3)'));
    assert.ok(thrownError.stack.includes('calculateDistance (geo.js:80:12)'));
    assert.ok(thrownError.stack.includes('distance (geo.js:90:5)'));
    assert.ok(thrownError.stack.includes('formatDate (time.js:4:1)'));
    assert.ok(!thrownError.stack.includes('dstrn.js'));
  });

  it('avoids re cleaning an error that was already cleaned', () => {
    let thrownError = null;
    const fakeScope = {
      querySelector: () => {
        const err = new Error("selector failed");
        err.stack = `Error: selector failed\n    at eval (app.js:10:1)\n    at select (http://localhost:8250/js/dstrn.js:10:1)`;
        throw err;
      }
    };
    try {
      u.select('#invalid', fakeScope);
    } catch (e) {
      thrownError = e;
    }
    assert.ok(thrownError);
    assert.ok(!thrownError.stack.includes('dstrn.js'));

    const originalCleanStack = thrownError.stack;
    thrownError.stack = 'pre-cleaned stack string';
    try {
      u.select('#invalid', {
        querySelector: () => { throw thrownError; }
      });
    } catch (e) {
      assert.strictEqual(e.stack, 'pre-cleaned stack string');
    }
  });

  it('integer and number checks match server semantics', () => {
    assert.equal(u.isInteger(1.5), false);
    assert.equal(u.isInteger(2), true);
    assert.equal(u.isInteger(Infinity), false);
    assert.equal(u.isNumber(NaN), false);
    assert.equal(u.escapeHtml('<b>&"x"</b>'), '&lt;b&gt;&amp;&quot;x&quot;&lt;/b&gt;');
    assert.equal(u.escapeHtml(42), '42');
  });

  it('bundled utils section is generated from server escape and type check sources', async () => {
    Config.register('app', { env: 'local', debug: false });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-utils-bundle-'));
    try {
      const result = await AssetCompiler.compileJs(tmpDir);
      assert.equal(result.success, true, result.error?.message ? String(result.error.message) : '');
      const bundle = fs.readFileSync(path.join(tmpDir, 'storage', 'framework', 'public', 'js', 'dstrn.js'), 'utf8');
      assert.doesNotThrow(() => new Function(bundle));
      assert.ok(bundle.includes('escape string for safe usage in javascript string literals'));
      assert.ok(bundle.includes('RE_HTML_SPECIAL'));
      assert.ok(bundle.includes('Number.isInteger'));
      assert.ok(!bundle.includes('value === Number(value)'));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
