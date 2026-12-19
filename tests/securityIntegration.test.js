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

const setupEnv = () => {
    global.__DF_DEBUG__ = true;
    const win = {
    location: (() => {
      let currentHref = 'http://localhost/';
      return {
        get href() { return currentHref; },
        set href(val) {
          try {
            currentHref = new URL(val, 'http://localhost/').href;
          } catch (e) {
            currentHref = val;
          }
        },
        get origin() { return new URL(currentHref).origin; },
        get pathname() { return new URL(currentHref).pathname; }
      };
    })(),
    addEventListener: (type, cb) => {
      win._listeners = win._listeners || {};
      win._listeners[type] = win._listeners[type] || [];
      win._listeners[type].push(cb);
    },
    setTimeout: global.setTimeout,
    requestAnimationFrame: (cb) => setTimeout(() => cb(Date.now()), 0),
    fetch: async (url, opts) => {
      win.lastFetch = { url, opts };
      if (typeof win.customFetchHandler === 'function') {
        return win.customFetchHandler(url, opts);
      }
      const token = win.nextToken || 'new-token';
      return {
        ok: true,
        text: async () => `<html><head><meta name="csrf-token" content="${token}"></head><body><main></main></body></html>`,
        headers: { get: () => null }
      };
    },
    DOMParser: class {
      parseFromString(str, type) {
        const tokenMatch = str.match(/content="(.*?)"/);
        const token = tokenMatch ? tokenMatch[1] : 'error-token';
        return {
          querySelector: (s) => {
            if (s === 'meta[name="csrf-token"]') return { content: token, getAttribute: (n) => n === 'content' ? token : null };
            return null;
          }
        };
      }
    },
    customElements: { define: () => {}, get: () => null },
    MutationObserver: class { observe() {} disconnect() {} }
  };

  const csrfMetaObj = {
    content: 'old-token',
    getAttribute: (n) => n === 'content' ? csrfMetaObj.content : null,
    setAttribute: (n, v) => { if (n === 'content') csrfMetaObj.content = v; }
  };

  const doc = {
    csrfMeta: csrfMetaObj,
    documentElement: { appendChild: () => {}, addEventListener: () => {} },
    body: { appendChild: () => {}, contains: () => true },
    head: { appendChild: (el) => { doc.headElements.push(el); } },
    headElements: [],
    createElement: (tag) => ({
      tagName: tag.toUpperCase(),
      classList: { add: () => {}, remove: () => {} },
      appendChild: (el) => el,
      addEventListener: () => {},
      importNode: (n) => ({ ...n }),
      cloneNode: (deep) => ({ tagName: tag.toUpperCase(), content: win.lastClonedToken || 'new-token', getAttribute: (n) => n === 'content' ? (win.lastClonedToken || 'new-token') : null })
    }),
    querySelector: (s) => {
      if (s === 'meta[name="csrf-token"]') return doc.csrfMeta;
      if (s === 'main') return { innerHTML: '', appendChild: () => {}, querySelectorAll: () => [] };
      return null;
    },
    querySelectorAll: () => [],
    addEventListener: (type, cb) => {
       doc._listeners = doc._listeners || {};
       doc._listeners[type] = doc._listeners[type] || [];
       doc._listeners[type].push(cb);
    },
    dispatchEvent: (e) => {
       doc._listeners?.[e.type]?.forEach(cb => cb(e));
       return true;
    }
  };

  global.window = win;
  global.document = doc;
  global.WebSocket = class { constructor() { setTimeout(() => this.onopen?.(), 0); } readyState = 1; send() {} };
  global.DOMParser = win.DOMParser;
  global.MutationObserver = win.MutationObserver;
  global.customElements = win.customElements;
  global.Event = class { constructor(type) { this.type = type; } };
  global.HTMLElement = class {};

  return win;
};

describe('security integration', () => {
  let win;

  beforeEach(async () => {
    win = setupEnv();
    const fn = new Function('window', 'document', 'WebSocket', 'DOMParser', 'MutationObserver', 'customElements', 'Event', 'HTMLElement', dstrnCode);
    fn(win, global.document, global.WebSocket, global.DOMParser, global.MutationObserver, global.customElements, global.Event, global.HTMLElement);
    global.document.dispatchEvent(new global.Event('DOMContentLoaded'));
    await new Promise(r => setTimeout(r, 10));
  });

  afterEach(() => {
    if (win.Socket && win.Socket.heartbeat) {
      clearInterval(win.Socket.heartbeat);
    }
  });

  it('updates csrf token meta tag on navigation', async () => {
    win.nextToken = 'new-token-123';
    await win.dSPA.navigate('/page2');
    assert.strictEqual(global.document.csrfMeta.content, 'new-token-123');
  });

  it('rotates csrf token in subsequent fetch headers', async () => {
    win.nextToken = 'token-2';
    await win.dSPA.navigate('/page2');
    assert.strictEqual(global.document.csrfMeta.content, 'token-2');

    win.nextToken = 'token-3';
    await win.dSPA.navigate('/page3');
    assert.strictEqual(win.lastFetch.opts.headers['X-CSRF-TOKEN'], 'token-2');
    assert.strictEqual(global.document.csrfMeta.content, 'token-3');
  });

  it('injects csrf token when fetch input is a URL instance', async () => {
    const urlObj = new URL('http://localhost/api/submit');
    await win.fetch(urlObj, { method: 'POST' });
    assert.ok(win.lastFetch);
    assert.strictEqual(win.lastFetch.opts.headers['X-CSRF-TOKEN'], 'old-token');
  });

  it('handles array headers and injects csrf token for post requests', async () => {
    await win.fetch('/api/submit', {
      method: 'POST',
      headers: [['Accept', 'application/json']]
    });
    assert.ok(win.lastFetch);
    const headers = win.lastFetch.opts.headers;
    assert.ok(headers.find(h => h[0] === 'X-CSRF-TOKEN' && h[1] === 'old-token'));
    assert.ok(headers.find(h => h[0] === 'Accept' && h[1] === 'application/json'));
  });

  it('does not update csrf meta tag on cross origin responses', async () => {
    win.customFetchHandler = async () => ({
      ok: true,
      url: 'https://external.example.com/callback',
      headers: { get: (name) => name === 'x-csrf-token' ? 'attacker-token' : null },
      text: async () => ''
    });
    await win.fetch('https://external.example.com/callback');
    assert.strictEqual(global.document.csrfMeta.content, 'old-token');
  });

  it('does not send csrf token to prefix colliding cross origin targets', async () => {
    await win.fetch('http://localhost.attacker.com/api', { method: 'POST' });
    assert.ok(win.lastFetch);
    const headers = win.lastFetch.opts.headers || {};
    assert.strictEqual(headers['X-CSRF-TOKEN'], undefined);
  });

  it('preserves existing csrf token when header is passed in mixed case', async () => {
    await win.fetch('/api/submit', {
      method: 'POST',
      headers: { 'X-Csrf-Token': 'custom-token' }
    });
    assert.ok(win.lastFetch);
    const headers = win.lastFetch.opts.headers;
    assert.strictEqual(headers['X-Csrf-Token'], 'custom-token');
    assert.strictEqual(headers['X-CSRF-TOKEN'], undefined);
  });

  it('injects csrf token when input is a Request instance', async () => {
    const fakeRequest = {
      url: 'http://localhost/api/submit',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    };
    await win.fetch(fakeRequest);
    assert.ok(win.lastFetch);
    const headers = win.lastFetch.opts.headers;
    assert.strictEqual(headers['Content-Type'], 'application/json');
    assert.strictEqual(headers['X-CSRF-TOKEN'], 'old-token');
  });

  it('synchronizes csrf token to input elements in the DOM upon rotation', async () => {
    const inputs = [{ value: 'old-token' }, { value: 'old-token' }];
    global.document.querySelectorAll = (sel) => {
      if (sel === 'input[name="_csrf"]') return inputs;
      return [];
    };
    win.nextToken = 'rotated-token';
    await win.dSPA.navigate('/page2');
    assert.strictEqual(inputs[0].value, 'rotated-token');
    assert.strictEqual(inputs[1].value, 'rotated-token');
  });

  it('does not leak csrf token when scope fetch input is a cross origin URL instance', async () => {
    const scope = win.dSPA.createScope('test-scope');
    const crossOriginUrl = new URL('https://attacker.example.com/api/steal');
    await scope.fetch(crossOriginUrl, { method: 'POST' });
    assert.ok(win.lastFetch);
    const headers = win.lastFetch.opts.headers || {};
    assert.strictEqual(headers['X-CSRF-TOKEN'], undefined);
  });

  it('preserves request headers and injects csrf token in scope fetch with Request instance', async () => {
    const scope = win.dSPA.createScope('test-scope');
    const fakeRequest = {
      url: 'http://localhost/api/scoped-submit',
      method: 'POST',
      headers: { 'Authorization': 'Bearer secret-token' }
    };
    await scope.fetch(fakeRequest);
    assert.ok(win.lastFetch);
    const headers = win.lastFetch.opts.headers;
    assert.strictEqual(headers['Authorization'], 'Bearer secret-token');
    assert.strictEqual(headers['X-CSRF-TOKEN'], 'old-token');
  });
});