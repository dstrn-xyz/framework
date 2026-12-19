/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import assert from 'node:assert/strict';
import { parseHtml } from './SimulatedDom.js';
import TestClient from './TestClient.js';

export default class BrowserClient {
  #initialized;

  /**
   * create a simulated browser over an app and its test client
   * @param {object} app - app instance under test
   * @param {object} [options={}] - cookies (map or object), headers, user and guard for the inner client
   */
  constructor(app, options = {}) {
    this.app = app;
    this.options = options;
    this.client = new TestClient(app);
    if (options.cookies) {
      if (options.cookies instanceof Map) {
        for (const [k, v] of options.cookies) {
          this.client.cookies.set(k, v);
        }
      } else if (typeof options.cookies === 'object') {
        this.client.withCookies(options.cookies);
      }
    }
    if (options.headers && typeof options.headers === 'object') {
      this.client.withHeaders(options.headers);
    }
    if (options.user) {
      this.client.actingAs(options.user, options.guard || null);
    }
    this.currentUrl = '/';
    this.currentPath = '/';
    this.currentResponse = null;
    this.doc = null;
    this.#initialized = false;
  }

  /**
   * boot the app once
   * @returns {Promise<BrowserClient>} this instance, immediate after the first call
   */
  async init() {
    if (this.#initialized) return this;
    this.#initialized = true;

    await this.app.boot();
    return this;
  }

  /** @returns {Promise<void>} delegated to the inner test client */
  migrate() {
    return this.client.migrate();
  }

  /** @returns {Promise<void>} delegated to the inner test client */
  rollback() {
    return this.client.rollback();
  }

  /**
   * @param {string|string[]} [seederName=null] - seeder name or names
   * @returns {Promise<void>} delegated to the inner test client
   */
  seed(seederName = null) {
    return this.client.seed(seederName);
  }

  /**
   * @param {Function} fn - callback receiving the transaction handle
   * @returns {Promise<*>} delegated to the inner test client
   */
  useTransaction(fn) {
    return this.client.useTransaction(fn);
  }

  /** @param {string} table - table name @param {object} [match] - column equality conditions @returns {Promise<DatabaseAssertions>} delegated to the inner test client */
  assertDatabaseHas(table, match) {
    return this.client.assertDatabaseHas(table, match);
  }

  /** @param {string} table - table name @param {object} [match] - column equality conditions @returns {Promise<DatabaseAssertions>} delegated to the inner test client */
  assertDatabaseMissing(table, match) {
    return this.client.assertDatabaseMissing(table, match);
  }

  /** @param {string} table - table name @param {number} expected - expected record count @returns {Promise<DatabaseAssertions>} delegated to the inner test client */
  assertDatabaseCount(table, expected) {
    return this.client.assertDatabaseCount(table, expected);
  }

  /**
   * authenticate subsequent browser requests as a user on a guard
   * @param {*} user - user or user id to act as
   * @param {string} [guard=null] - guard name
   * @returns {BrowserClient} this instance for chaining
   */
  actingAs(user, guard = null) {
    this.client.actingAs(user, guard);
    return this;
  }

  /**
   * visit a uri, following up to five redirects and parsing the final page
   * @param {string} uri - uri to visit
   * @returns {Promise<BrowserClient>} this instance with current response and document set
   */
  async visit(uri) {
    await this.init();
    let currentUri = uri;
    let hops = 0;
    while (hops < 5) {
      this.currentUrl = currentUri;
      const qIdx = currentUri.indexOf('?');
      this.currentPath = qIdx === -1 ? currentUri : currentUri.slice(0, qIdx);

      const res = await this.client.get(currentUri);
      this.currentResponse = res;
      this.doc = parseHtml(res.text());

      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        const nextUrl = res.header('location');
        if (nextUrl) {
          currentUri = nextUrl;
          hops++;
          continue;
        }
      }
      break;
    }
    return this;
  }

  /**
   * set an element value and fire input and change events on it
   * @param {string} selector - css selector for the element
   * @param {string} text - value to set
   * @returns {BrowserClient} this instance for chaining
   * @throws {AssertionError} when no page was visited or the element is missing
   */
  type(selector, text) {
    assert.ok(this.doc, 'cannot type without visiting a page first; call await browser.visit(url)');
    const el = this.doc.querySelector(selector);
    assert.ok(el, `element matching selector "${selector}" not found`);
    el.value = String(text ?? '');
    el.dispatchEvent({ type: 'input', target: el });
    el.dispatchEvent({ type: 'change', target: el });
    return this;
  }

  /**
   * select option values on a select element and fire a change event
   * @param {string} selector - css selector for the select element
   * @param {string|string[]} value - option value or values to select
   * @returns {BrowserClient} this instance for chaining
   * @throws {AssertionError} when no page was visited or the element is missing
   */
  select(selector, value) {
    assert.ok(this.doc, 'cannot select without visiting a page first');
    const el = this.doc.querySelector(selector);
    assert.ok(el, `select element matching selector "${selector}" not found`);
    const values = Array.isArray(value) ? value.map(String) : [String(value ?? '')];
    el.value = values[0] || '';
    const options = el.querySelectorAll('option');
    for (const opt of options) {
      opt.selected = values.includes(opt.value);
    }
    el.dispatchEvent({ type: 'change', target: el });
    return this;
  }

  /**
   * check a checkbox element and fire a change event
   * @param {string} selector - css selector for the checkbox
   * @returns {BrowserClient} this instance for chaining
   * @throws {AssertionError} when no page was visited or the element is missing
   */
  check(selector) {
    assert.ok(this.doc, 'cannot check element without visiting a page first');
    const el = this.doc.querySelector(selector);
    assert.ok(el, `checkbox element matching selector "${selector}" not found`);
    el.checked = true;
    el.setAttribute('checked', '');
    el.dispatchEvent({ type: 'change', target: el });
    return this;
  }

  /**
   * uncheck a checkbox element and fire a change event
   * @param {string} selector - css selector for the checkbox
   * @returns {BrowserClient} this instance for chaining
   * @throws {AssertionError} when no page was visited or the element is missing
   */
  uncheck(selector) {
    assert.ok(this.doc, 'cannot uncheck element without visiting a page first');
    const el = this.doc.querySelector(selector);
    assert.ok(el, `checkbox element matching selector "${selector}" not found`);
    el.checked = false;
    el.removeAttribute('checked');
    el.dispatchEvent({ type: 'change', target: el });
    return this;
  }

  #appendFormData(data, name, val) {
    const isArrayNotation = name.endsWith('[]');
    const key = isArrayNotation ? name.slice(0, -2) : name;

    if (isArrayNotation) {
      if (!Array.isArray(data[name])) data[name] = [];
      if (!Array.isArray(data[key])) data[key] = data[name];
      if (Array.isArray(val)) {
        data[key].push(...val);
      } else {
        data[key].push(val);
      }
      return;
    }

    if (Object.hasOwn(data, name)) {
      if (!Array.isArray(data[name])) {
        data[name] = [data[name]];
      }
      if (Array.isArray(val)) {
        data[name].push(...val);
      } else {
        data[name].push(val);
      }
      return;
    }

    data[name] = val;
  }

  #collectFormData(formEl) {
    const data = {};
    const inputs = formEl.querySelectorAll(
      'input, select, textarea, d-text-input, d-combobox, d-checkbox, d-radiobutton, d-toggle, d-slider, d-otp, d-image-input, d-file-input, d-datepicker, d-color-picker, d-key, d-questionnaire'
    );
    for (const input of inputs) {
      if (input.disabled || input.hasAttribute('disabled')) continue;
      const name = input.name || input.getAttribute('name');
      if (!name) continue;
      const type = input.type || input.getAttribute('type') || '';
      if (type === 'button' || type === 'reset' || type === 'submit') continue;

      if (input.tagName === 'D-TOGGLE') {
        if (input.checked) {
          this.#appendFormData(data, name, input.value || 'on');
        } else if (input.value !== undefined && input.value !== '' && input.value !== 'on') {
          this.#appendFormData(data, name, String(input.value));
        } else if (!input.hasAttribute('value') || input.value === '') {
          this.#appendFormData(data, name, '0');
        }
        continue;
      }

      if (input.tagName === 'D-SLIDER') {
        const val = (input.value !== undefined && input.value !== '')
          ? String(input.value)
          : (input.hasAttribute('value') ? (input.getAttribute('value') ?? '') : '0.5');
        this.#appendFormData(data, name, val);
        continue;
      }

      const isCheckboxOrRadio = type === 'checkbox' || type === 'radio' ||
        input.tagName === 'D-CHECKBOX' || input.tagName === 'D-RADIOBUTTON';
      if (isCheckboxOrRadio) {
        if (input.checked) {
          this.#appendFormData(data, name, input.value || 'on');
        }
        continue;
      }

      if (input.tagName === 'SELECT') {
        const isMultiple = input.multiple;
        const options = input.querySelectorAll('option');
        if (isMultiple) {
          const selected = options.filter(opt => opt.selected && !opt.disabled);
          const values = selected.map(opt => opt.value);
          this.#appendFormData(data, name, values);
          continue;
        }
        const selected = options.find(opt => opt.selected && !opt.disabled)
          || options.find(opt => !opt.disabled);
        const val = selected ? selected.value : (input.value ?? '');
        this.#appendFormData(data, name, val);
        continue;
      }

      if (input.tagName === 'D-KEY' || input.tagName === 'D-DATEPICKER') {
        const val = input.value ?? '';
        if (val !== '') this.#appendFormData(data, name, val);
        continue;
      }

      if (input.tagName === 'D-COLOR-PICKER') {
        this.#appendFormData(data, name, input.value || '#d3ac5f');
        continue;
      }

      if (input.tagName === 'D-QUESTIONNAIRE') {
        this.#appendFormData(data, name, input.value || '{}');
        continue;
      }

      this.#appendFormData(data, name, input.value ?? '');
    }
    return data;
  }

  /**
   * click an element, submitting its form or following its link when applicable
   * @param {string} selector - css selector for the element to click
   * @returns {Promise<BrowserClient>} this instance after navigation or submission
   * @throws {AssertionError} when no page was visited or the element is missing
   */
  async click(selector) {
    assert.ok(this.doc, 'cannot click element without visiting a page first');
    const el = this.doc.querySelector(selector);
    assert.ok(el, `clickable element matching selector "${selector}" not found`);

    el.dispatchEvent({ type: 'click', target: el });

    const form = el.closest('form, d-form');
    const submitBtn = el.closest('button, input');
    if (form && submitBtn && submitBtn.type === 'submit') {
      const formData = this.#collectFormData(form);
      const action = form.action || form.getAttribute('action') || this.currentPath;
      const method = (form.method || form.getAttribute('method') || 'POST').toUpperCase();

      const res = await this.client.dispatch(method, action, formData);
      this.currentResponse = res;

      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        const nextUrl = res.header('location') || '/';
        return this.visit(nextUrl);
      }

      this.currentUrl = action;
      this.currentPath = action.split('?')[0];
      this.doc = parseHtml(res.text());
      return this;
    }

    const link = el.closest('a, d-link');
    if (link) {
      const href = link.href || link.getAttribute('href');
      if (href) {
        return this.visit(href);
      }
    }

    return this;
  }

  /**
   * assert the current path without query string
   * @param {string} expectedPath - expected path
   * @returns {BrowserClient} this instance for chaining
   * @throws {AssertionError} when the path differs
   */
  assertPath(expectedPath) {
    assert.strictEqual(
      this.currentPath,
      expectedPath,
      `expected browser path to be "${expectedPath}", current path is "${this.currentPath}"`
    );
    return this;
  }

  /**
   * assert the page text contains a substring
   * @param {string} text - substring expected on the page
   * @returns {BrowserClient} this instance for chaining
   * @throws {AssertionError} when the text is missing
   */
  assertSee(text) {
    const bodyText = this.doc ? this.doc.textContent : (this.currentResponse ? this.currentResponse.text() : '');
    assert.ok(
      bodyText.includes(text),
      `expected page to contain text "${text}", but text was not found`
    );
    return this;
  }

  /**
   * assert the page text does not contain a substring
   * @param {string} text - substring expected to be absent
   * @returns {BrowserClient} this instance for chaining
   * @throws {AssertionError} when the text is present
   */
  assertDontSee(text) {
    const bodyText = this.doc ? this.doc.textContent : (this.currentResponse ? this.currentResponse.text() : '');
    assert.ok(
      !bodyText.includes(text),
      `expected page to not contain text "${text}", but text was present`
    );
    return this;
  }

  /**
   * assert an element matching the selector exists on the page
   * @param {string} selector - css selector
   * @returns {BrowserClient} this instance for chaining
   * @throws {AssertionError} when no page was visited or no element matches
   */
  assertElement(selector) {
    assert.ok(this.doc, 'cannot assert element without visiting a page first');
    const el = this.doc.querySelector(selector);
    assert.ok(
      el !== null,
      `expected page to contain element matching selector "${selector}", but none was found`
    );
    return this;
  }

  /**
   * assert no element matching the selector exists on the page
   * @param {string} selector - css selector
   * @returns {BrowserClient} this instance for chaining
   * @throws {AssertionError} when no page was visited or an element matches
   */
  assertMissing(selector) {
    assert.ok(this.doc, 'cannot assert missing element without visiting a page first');
    const el = this.doc.querySelector(selector);
    assert.strictEqual(
      el,
      null,
      `expected page to not contain element matching selector "${selector}", but element was found`
    );
    return this;
  }

  /**
   * assert an element value equals the expected string
   * @param {string} selector - css selector
   * @param {*} expected - expected value, compared as a string
   * @returns {BrowserClient} this instance for chaining
   * @throws {AssertionError} when no page was visited, the element is missing, or the value differs
   */
  assertValue(selector, expected) {
    assert.ok(this.doc, 'cannot assert value without visiting a page first');
    const el = this.doc.querySelector(selector);
    assert.ok(el, `element matching selector "${selector}" not found`);
    assert.strictEqual(
      el.value,
      String(expected ?? ''),
      `expected element "${selector}" value to be "${expected}", received "${el.value}"`
    );
    return this;
  }

  /**
   * assert an element is checked
   * @param {string} selector - css selector
   * @returns {BrowserClient} this instance for chaining
   * @throws {AssertionError} when no page was visited, the element is missing, or it is unchecked
   */
  assertChecked(selector) {
    assert.ok(this.doc, 'cannot assert checked without visiting a page first');
    const el = this.doc.querySelector(selector);
    assert.ok(el, `element matching selector "${selector}" not found`);
    assert.strictEqual(
      el.checked,
      true,
      `expected element "${selector}" to be checked`
    );
    return this;
  }

  /**
   * assert an element is not checked
   * @param {string} selector - css selector
   * @returns {BrowserClient} this instance for chaining
   * @throws {AssertionError} when no page was visited, the element is missing, or it is checked
   */
  assertNotChecked(selector) {
    assert.ok(this.doc, 'cannot assert not checked without visiting a page first');
    const el = this.doc.querySelector(selector);
    assert.ok(el, `element matching selector "${selector}" not found`);
    assert.strictEqual(
      el.checked,
      false,
      `expected element "${selector}" to not be checked`
    );
    return this;
  }
}