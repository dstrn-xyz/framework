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

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const shieldCode = fs.readFileSync(path.join(__dirname, '../core/js/shield.js'), 'utf8');

describe('frontend shield security client', () => {
  let teardownDom;

  beforeEach(() => {
    teardownDom = setupDomEnvironment();
    globalThis.screen = { width: 1920, height: 1080, colorDepth: 24 };
    globalThis.window.screen = globalThis.screen;
    globalThis.window.navigator = globalThis.navigator;
    globalThis.window.crypto = globalThis.crypto;
  });

  afterEach(() => {
    if (teardownDom) teardownDom();
    delete globalThis.screen;
  });

  it('injects shield token on mutating fetch requests', async () => {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'shield-challenge');
    meta.setAttribute('content', 'test-challenge');
    meta.setAttribute('data-d', '1');
    document.head.appendChild(meta);

    let recordedInit = null;
    globalThis.window.fetch = async (input, init) => {
      recordedInit = init;
      return {
        status: 200,
        clone: () => ({ json: async () => ({}) })
      };
    };

    new Function(shieldCode)();

    await globalThis.window.fetch('/api/users', {
      method: 'POST',
      body: JSON.stringify({ name: 'satou' })
    });

    assert.ok(recordedInit);
    assert.ok(recordedInit.headers);
    assert.ok(recordedInit.headers['X-Shield-Token']);
  });

  it('intercepts form submission and appends shield hidden input', async () => {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'shield-challenge');
    meta.setAttribute('content', 'test-challenge');
    meta.setAttribute('data-d', '1');
    document.head.appendChild(meta);

    new Function(shieldCode)();

    const form = document.createElement('form');
    form.action = '/submit';
    form.method = 'POST';
    document.body.appendChild(form);

    let submitted = false;
    form.submit = () => { submitted = true; };

    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    await new Promise(r => setTimeout(r, 50));

    const shieldInput = form.querySelector('input[name="_shield"]');
    assert.ok(shieldInput);
    assert.ok(shieldInput.value);
  });

  it('does not inject shield hidden input for GET form submissions', async () => {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'shield-challenge');
    meta.setAttribute('content', 'test-challenge');
    meta.setAttribute('data-d', '1');
    document.head.appendChild(meta);

    new Function(shieldCode)();

    const form = document.createElement('form');
    form.action = '/search';
    form.method = 'GET';
    document.body.appendChild(form);

    const ev = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(ev);

    assert.equal(ev.defaultPrevented, false);
    const shieldInput = form.querySelector('input[name="_shield"]');
    assert.equal(shieldInput, null);
  });

  it('does not inject shield hidden input for dialog form submissions', async () => {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'shield-challenge');
    meta.setAttribute('content', 'test-challenge');
    meta.setAttribute('data-d', '1');
    document.head.appendChild(meta);

    new Function(shieldCode)();

    const form = document.createElement('form');
    form.setAttribute('method', 'dialog');
    document.body.appendChild(form);

    const ev = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(ev);

    assert.equal(ev.defaultPrevented, false);
    const shieldInput = form.querySelector('input[name="_shield"]');
    assert.equal(shieldInput, null);
  });

  it('handles forms with submit named inputs without throwing TypeError', async () => {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'shield-challenge');
    meta.setAttribute('content', 'test-challenge');
    meta.setAttribute('data-d', '1');
    document.head.appendChild(meta);

    new Function(shieldCode)();

    const form = document.createElement('form');
    form.action = '/submit';
    form.method = 'POST';

    const submitBtn = document.createElement('button');
    submitBtn.name = 'submit';
    form.appendChild(submitBtn);
    form.submit = submitBtn;

    document.body.appendChild(form);

    let submittedPrototype = false;
    globalThis.HTMLFormElement = function () { };
    globalThis.HTMLFormElement.prototype = Object.create(Object.getPrototypeOf(form));
    globalThis.HTMLFormElement.prototype.submit = function () {
      submittedPrototype = true;
    };
    Object.setPrototypeOf(form, globalThis.HTMLFormElement.prototype);

    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    await new Promise(r => setTimeout(r, 50));

    const shieldInput = form.querySelector('input[name="_shield"]');
    assert.ok(shieldInput);
    assert.ok(shieldInput.value);
    assert.equal(submittedPrototype, true);
  });

  it('handles forms with method named inputs without throwing TypeError', async () => {
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'shield-challenge');
    meta.setAttribute('content', 'test-challenge');
    meta.setAttribute('data-d', '1');
    document.head.appendChild(meta);

    new Function(shieldCode)();

    const form = document.createElement('form');
    form.action = '/checkout';

    const methodInput = document.createElement('input');
    methodInput.name = 'method';
    methodInput.value = 'credit_card';
    form.appendChild(methodInput);
    form.method = methodInput;

    document.body.appendChild(form);

    const ev = new Event('submit', { bubbles: true, cancelable: true });
    assert.doesNotThrow(() => form.dispatchEvent(ev));
    assert.equal(ev.defaultPrevented, false);
  });

  it('computes proof of work with window requestIdleCallback without throwing type error', async () => {
    let idleCalled = false;
    globalThis.window.requestIdleCallback = (cb, opts) => {
      idleCalled = true;
      if (opts !== undefined && (typeof opts !== 'object' || opts === null)) {
        throw new TypeError("Failed to execute 'requestIdleCallback' on 'Window': The provided value is not of type 'IdleRequestOptions'.");
      }
      return setTimeout(cb, 0);
    };

    const meta = document.createElement('meta');
    meta.setAttribute('name', 'shield-challenge');
    meta.setAttribute('content', 'test-challenge');
    meta.setAttribute('data-d', '6');
    document.head.appendChild(meta);

    new Function(shieldCode)();

    await new Promise(r => setTimeout(r, 100));
    assert.ok(idleCalled);
  });

  it('does not attach shield token on cross origin fetch requests', async () => {
    globalThis.window.location = { origin: 'http://localhost' };
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'shield-challenge');
    meta.setAttribute('content', 'test-challenge');
    meta.setAttribute('data-d', '1');
    document.head.appendChild(meta);

    let recordedInit = null;
    globalThis.window.fetch = async (input, init) => {
      recordedInit = init;
      return { status: 200, clone: () => ({ json: async () => ({}) }) };
    };

    new Function(shieldCode)();

    await globalThis.window.fetch('https://external.example.com/api', {
      method: 'POST',
      body: JSON.stringify({ data: 1 })
    });

    assert.ok(recordedInit);
    assert.equal(recordedInit.headers?.['X-Shield-Token'], undefined);
  });

  it('does not attach shield token on cross origin fetch using URL object input', async () => {
    globalThis.window.location = { origin: 'http://localhost' };
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'shield-challenge');
    meta.setAttribute('content', 'test-challenge');
    meta.setAttribute('data-d', '1');
    document.head.appendChild(meta);

    let recordedInit = null;
    globalThis.window.fetch = async (input, init) => {
      recordedInit = init;
      return { status: 200, clone: () => ({ json: async () => ({}) }) };
    };

    new Function(shieldCode)();

    await globalThis.window.fetch(new URL('https://external.example.com/api'), {
      method: 'POST',
      body: JSON.stringify({ data: 1 })
    });

    assert.ok(recordedInit);
    assert.equal(recordedInit.headers?.['X-Shield-Token'], undefined);
  });

  it('does not append shield hidden input on cross origin form submission', async () => {
    globalThis.window.location = { origin: 'http://localhost' };
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'shield-challenge');
    meta.setAttribute('content', 'test-challenge');
    meta.setAttribute('data-d', '1');
    document.head.appendChild(meta);

    new Function(shieldCode)();

    const form = document.createElement('form');
    form.action = 'https://external.example.com/login';
    form.method = 'POST';
    document.body.appendChild(form);

    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

    await new Promise(r => setTimeout(r, 50));

    const shieldInput = form.querySelector('input[name="_shield"]');
    assert.equal(shieldInput, null);
  });

  it('submits form via requestSubmit with submitter preserved', async () => {
    globalThis.window.location = { origin: 'http://localhost' };
    const meta = document.createElement('meta');
    meta.setAttribute('name', 'shield-challenge');
    meta.setAttribute('content', 'test-challenge');
    meta.setAttribute('data-d', '1');
    document.head.appendChild(meta);

    new Function(shieldCode)();

    const form = document.createElement('form');
    form.action = '/save';
    form.method = 'POST';
    const button = document.createElement('button');
    button.name = 'action';
    button.value = 'publish';
    form.appendChild(button);
    document.body.appendChild(form);

    let submittedWith = null;
    form.requestSubmit = (submitter) => {
      submittedWith = submitter;
    };

    const submitEvent = new Event('submit', { bubbles: true, cancelable: true });
    Object.defineProperty(submitEvent, 'submitter', { value: button });
    form.dispatchEvent(submitEvent);

    await new Promise(r => setTimeout(r, 50));

    assert.equal(submittedWith, button);
    const shieldInput = form.querySelector('input[name="_shield"]');
    assert.ok(shieldInput);
  });
});