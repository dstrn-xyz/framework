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
import { setupDomEnvironment } from './_dom.js';
import { escapeHtml as serverEscapeHtml, escapeJs as serverEscapeJs } from '../core/support/Escape.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const utilsCode = fs.readFileSync(path.join(__dirname, '../core/js/utils.js'), 'utf8');

describe('frontend client utility library', () => {
  let teardownDom;

  beforeEach(() => {
    teardownDom = setupDomEnvironment();
    new Function(utilsCode)();
  });

  afterEach(() => {
    if (teardownDom) teardownDom();
  });

  it('generates unique ids with uniqueId()', () => {
    assert.ok(window.uniqueId);
    const id1 = window.uniqueId();
    const id2 = window.uniqueId();
    assert.notEqual(id1, id2);
    assert.equal(typeof id1, 'string');
  });

  it('manages event subscriptions with listen and cleanup function', () => {
    const el = document.createElement('button');
    let clicks = 0;
    const unbind = window.listen(el, 'click', () => { clicks++; });

    el.click();
    assert.equal(clicks, 1);

    unbind();
    el.click();
    assert.equal(clicks, 1);
  });

  it('manipulates classes with addClass, removeClass, hasClass, and toggleClass', () => {
    const el = document.createElement('div');
    assert.equal(window.hasClass('active', el), false);

    window.addClass('active', el);
    assert.equal(window.hasClass('active', el), true);

    window.toggleClass('active', el, false);
    assert.equal(window.hasClass('active', el), false);

    window.toggleClass('active', el, true);
    assert.equal(window.hasClass('active', el), true);

    window.removeClass('active', el);
    assert.equal(window.hasClass('active', el), false);
  });

  it('manipulates multiple classes with space separated and array values', () => {
    const el = document.createElement('div');
    window.addClass('smoke-a smoke-b', el);
    assert.equal(window.hasClass('smoke-a smoke-b', el), true);
    assert.equal(window.hasClass(['smoke-a', 'smoke-b'], el), true);
    assert.equal(window.hasClass('smoke-a missing', el), false);

    window.addClass(['smoke-c', 'smoke-d'], el);
    assert.equal(window.hasClass(['smoke-a', 'smoke-b', 'smoke-c', 'smoke-d'], el), true);

    window.toggleClass(['smoke-a', 'smoke-b'], el, false);
    assert.equal(window.hasClass('smoke-a', el), false);
    assert.equal(window.hasClass('smoke-c smoke-d', el), true);

    window.removeClass('smoke-c smoke-d', el);
    assert.equal(window.hasClass(['smoke-c', 'smoke-d'], el), false);

    window.toggleClass('smoke-a smoke-c', el);
    assert.equal(window.hasClass(['smoke-a', 'smoke-c'], el), true);
    assert.equal(window.hasClass('smoke-b', el), false);
    assert.equal(window.hasClass('smoke-d', el), false);
  });

  it('escapes html and javascript strings safely', () => {
    const safeHtml = window.escapeHtml('<script>alert("xss")</script>');
    assert.ok(!safeHtml.includes('<script>'));
    assert.ok(safeHtml.includes('&lt;script&gt;'));

    const safeJs = window.escapeJs('hello "world"');
    assert.ok(safeJs.includes('\\"'));
  });

  it('matches server escape implementations on a shared corpus', () => {
    const corpus = [
      'plain text 123', '<div class="x">a & b\'s</div>', 'quotes "single\' backtick ` dollar ${x}',
      'slash / back\\slash', 'line\nbreak\ttab', ' sep', 'null', '', 42, 0, true, false, null, undefined
    ];
    for (const value of corpus) {
      assert.equal(window.escapeHtml(value), serverEscapeHtml(value), `escapeHtml mismatch for ${String(value)}`);
      assert.equal(window.escapeJs(value), serverEscapeJs(value), `escapeJs mismatch for ${String(value)}`);
    }
  });

  it('provides reliable type checking utilities', () => {
    assert.equal(window.isString('test'), true);
    assert.equal(window.isString(123), false);
    assert.equal(window.isNumber(42), true);
    assert.equal(window.isArray([1, 2]), true);
    assert.equal(window.isObject({ a: 1 }), true);
    assert.equal(window.isEmpty(''), true);
    assert.equal(window.isEmpty('not empty'), false);
  });
});