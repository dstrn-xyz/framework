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
        location: { href: 'http://localhost/', origin: 'http://localhost', pathname: '/' },
        addEventListener: (type, cb) => {
            win._listeners = win._listeners || {};
            win._listeners[type] = win._listeners[type] || [];
            win._listeners[type].push(cb);
        },
        setTimeout: global.setTimeout,
        setInterval: global.setInterval,
        clearTimeout: global.clearTimeout,
        clearInterval: global.clearInterval,
        fetch: async () => ({ ok: true, status: 200, text: async () => '', json: async () => ({}) }),
        DOMParser: class { parseFromString(html) { return { body: { firstChild: { tagName: 'DIV', innerHTML: html } }, querySelector: () => null, querySelectorAll: () => [] }; } },
        MutationObserver: class { observe() {} disconnect() {} },
        customElements: { define: () => {}, get: () => null },
        sentEvents: [],
        dSPA: {}
    };

    Object.defineProperty(win.dSPA, 'initializeWireEvents', { value: () => {}, writable: false });
    Object.defineProperty(win.dSPA, 'initializeLiveModels', { value: () => {}, writable: true });

    const doc = {
        body: { contains: () => true, appendChild: () => {}, querySelectorAll: () => [] },
        createElement: (tag) => ({ tagName: tag.toUpperCase(), classList: { add: () => {}, remove: () => {} }, dataset: {}, addEventListener: () => {}, style: {}, appendChild: () => {} }),
        querySelector: (s) => (win.elements && win.elements[s]) || null,
        querySelectorAll: (s) => (win.allElements && win.allElements[s]) || [],
        addEventListener: (type, cb) => {
            doc._listeners = doc._listeners || {};
            doc._listeners[type] = doc._listeners[type] || [];
            doc._listeners[type].push(cb);
        },
        dispatchEvent: (e) => {
            doc._listeners?.[e.type]?.forEach(cb => cb(e));
            return true;
        },
        importNode: (n) => n,
        contains: () => true
    };

    global.window = win;
    global.document = doc;
    global.WebSocket = class { 
        constructor() { this._readyState = 1; win.lastWS = this; } 
        set onopen(cb) { this._onopen = cb; if (cb) cb(); }
        get onopen() { return this._onopen; }
        get readyState() { return 1; }
        send(data) { win.sentEvents.push(JSON.parse(data)); } 
    };
    global.WebSocket.OPEN = 1;
    global.DOMParser = win.DOMParser;
    global.MutationObserver = win.MutationObserver;
    global.customElements = win.customElements;
    global.Event = class { constructor(type) { this.type = type; } };
    global.HTMLElement = class {};

    return win;
};

describe('reactivity (d-wire & d-live)', () => {
    let win;

    beforeEach(() => {
        win = setupEnv();
        const fn = new Function('window', 'document', 'WebSocket', 'DOMParser', 'MutationObserver', 'customElements', 'Event', 'HTMLElement', dstrnCode);
        fn(win, global.document, global.WebSocket, global.DOMParser, global.MutationObserver, global.customElements, global.Event, global.HTMLElement);
        global.document.dispatchEvent(new global.Event('DOMContentLoaded'));
    });

    afterEach(() => {
        delete global.window;
        delete global.document;
        delete global.WebSocket;
        delete global.DOMParser;
        delete global.MutationObserver;
        delete global.customElements;
    });

    it('Socket.emit buffers messages while socket is connecting and flushes on open', async () => {
        const sent = [];
        let createdWs = null;
        class MockWebSocket {
            static CONNECTING = 0;
            static OPEN = 1;
            constructor() {
                this.readyState = 0;
                this.onopen = null;
                this.onclose = null;
                this.onerror = null;
                this.onmessage = null;
                createdWs = this;
            }
            send(data) { sent.push(JSON.parse(data)); }
            close() { this.readyState = 3; }
        }
        const testWin = setupEnv();
        const fn = new Function('window', 'document', 'WebSocket', 'DOMParser', 'MutationObserver', 'customElements', 'Event', 'HTMLElement', dstrnCode);
        fn(testWin, global.document, MockWebSocket, global.DOMParser, global.MutationObserver, global.customElements, global.Event, global.HTMLElement);

        const connectPromise = testWin.Socket.connect();
        testWin.Socket.emit('custom:event', { foo: 'bar' });
        assert.equal(sent.length, 0);

        createdWs.readyState = 1;
        createdWs.onopen();
        await connectPromise;

        const flushed = sent.find(e => e.event === 'custom:event');
        assert.ok(flushed, 'queued event should flush on open');
        assert.deepEqual(flushed.data, { foo: 'bar' });
        testWin.Socket.ws = null;
    });

    it('d-live resubscribes after websocket reconnect without duplicating handlers', async () => {
        const sent = [];
        const sockets = [];
        class MockWebSocket {
            static CONNECTING = 0;
            static OPEN = 1;
            constructor() {
                this.readyState = 0;
                this.onopen = null;
                this.onclose = null;
                this.onerror = null;
                this.onmessage = null;
                sockets.push(this);
            }
            send(data) { sent.push(JSON.parse(data)); }
            close() { this.readyState = 3; }
        }
        const node = {
            tagName: 'DIV',
            getAttribute: (n) => (n === 'd-live' ? 'User' : null),
            hasAttribute: (n) => n === 'd-live',
            dataset: {},
            querySelectorAll: () => []
        };
        const testWin = setupEnv();
        testWin.allElements = { '[d-live],[d-live-model]': [node] };
        const fn = new Function('window', 'document', 'WebSocket', 'DOMParser', 'MutationObserver', 'customElements', 'Event', 'HTMLElement', dstrnCode);
        fn(testWin, global.document, MockWebSocket, global.DOMParser, global.MutationObserver, global.customElements, global.Event, global.HTMLElement);

        const subscribes = () => sent.filter(e => e.event === 'live:subscribe');

        const firstConnect = testWin.Socket.connect();
        sockets[0].readyState = 1;
        sockets[0].onopen();
        await firstConnect;

        assert.equal(subscribes().length, 1);
        assert.deepEqual(subscribes()[0].data, { table: 'users', filter: null });
        assert.equal(testWin.Socket.events['live:users'].length, 1);

        const realSetTimeout = global.setTimeout;
        global.setTimeout = () => 0;
        sockets[0].readyState = 3;
        sockets[0].onclose();
        global.setTimeout = realSetTimeout;
        testWin.Socket.ws = null;

        const secondConnect = testWin.Socket.connect();
        sockets[1].readyState = 1;
        sockets[1].onopen();
        await secondConnect;

        assert.equal(subscribes().length, 2);
        assert.equal(testWin.Socket.events['live:users'].length, 1);
    });

    it('Socket.off removes specific callback and deletes empty event keys', () => {
        const fn1 = () => {};
        const fn2 = () => {};
        win.Socket.on('test:event', fn1);
        win.Socket.on('test:event', fn2);
        assert.equal(win.Socket.events['test:event'].length, 2);

        win.Socket.off('test:event', fn1);
        assert.equal(win.Socket.events['test:event'].length, 1);
        assert.equal(win.Socket.events['test:event'][0], fn2);

        win.Socket.off('test:event', fn2);
        assert.equal(win.Socket.events['test:event'], undefined);
    });

    it('Socket.off removes all callbacks for an event when callback argument is omitted', () => {
        win.Socket.on('test:all', () => {});
        win.Socket.on('test:all', () => {});
        assert.equal(win.Socket.events['test:all'].length, 2);

        win.Socket.off('test:all');
        assert.equal(win.Socket.events['test:all'], undefined);
    });

    it('Socket.off handles non existent events gracefully', () => {
        assert.doesNotThrow(() => {
            win.Socket.off('nonexistent:event');
            win.Socket.off('nonexistent:event', () => {});
        });
    });

    it('attaches multiple scripts inside a container to the container scope without creating orphan scopes', async () => {
        const container = {
            id: 'spa-container',
            tagName: 'DIV',
            nodeType: 1,
            parentElement: global.document.body,
            querySelectorAll: () => []
        };
        const s1 = {
            tagName: 'SCRIPT',
            nodeType: 1,
            parentElement: container,
            textContent: 'Socket.on("artist:update", () => {});',
            getAttribute: () => null,
            hasAttribute: () => false,
            remove: () => {}
        };
        const s2 = {
            tagName: 'SCRIPT',
            nodeType: 1,
            parentElement: container,
            textContent: 'Socket.on("artist:delete", () => {});',
            getAttribute: () => null,
            hasAttribute: () => false,
            remove: () => {}
        };

        const inspectScopes = () => {
            const detail = {};
            (win._listeners['d-spa:inspect-scopes'] || []).forEach(fn => fn({ detail }));
            return detail.scopes || [];
        };

        const initialCount = inspectScopes().length;
        await win.dSPA.executeScripts(s1, 'http://localhost/artists');
        await win.dSPA.executeScripts(s2, 'http://localhost/artists');

        const scopesAfter = inspectScopes();
        assert.equal(scopesAfter.length, initialCount + 1);
        const containerScope = scopesAfter.find(s => s.node === container || s.name === '#spa-container');
        assert.ok(containerScope);
        assert.equal(containerScope.name, '#spa-container');
        assert.equal(containerScope.socketEvents.length, 2);
        assert.ok(containerScope.socketEvents.includes('artist:update'));
        assert.ok(containerScope.socketEvents.includes('artist:delete'));
    });

    it('creates distinct nested scopes for 3 nested levels and isolates timers to the innermost scope', async () => {
        const scriptInsideInner = {
            tagName: 'SCRIPT',
            nodeType: 1,
            textContent: 'const timerId = setInterval(() => {}, 500);',
            getAttribute: () => null,
            hasAttribute: () => false,
            remove: () => {}
        };
        const inner = {
            id: 'widget',
            tagName: 'DIV',
            nodeType: 1,
            getAttribute: (n) => n === 'data-scope' ? 'widget-scope' : null,
            hasAttribute: (n) => n === 'data-scope',
            querySelectorAll: (sel) => {
                if (sel === 'script') return [scriptInsideInner];
                return [];
            }
        };
        const middle = {
            id: 'sub-panel',
            tagName: 'DIV',
            nodeType: 1,
            getAttribute: (n) => n === 'data-scope' ? 'panel' : null,
            hasAttribute: (n) => n === 'data-scope',
            querySelectorAll: (sel) => {
                if (sel === 'script') return [scriptInsideInner];
                if (sel && sel.includes('data-scope')) return [inner];
                return [];
            }
        };
        const outer = {
            id: 'spa-container',
            tagName: 'DIV',
            nodeType: 1,
            parentElement: global.document.body,
            getAttribute: (n) => n === 'data-scope' ? 'main' : null,
            hasAttribute: (n) => n === 'data-scope',
            querySelectorAll: (sel) => {
                if (sel === 'script') return [scriptInsideInner];
                if (sel && sel.includes('data-scope')) return [middle, inner];
                return [];
            }
        };
        middle.parentElement = outer;
        inner.parentElement = middle;
        scriptInsideInner.parentElement = inner;

        await win.dSPA.executeScripts(outer, 'http://localhost/main');

        const inspectScopes = () => {
            const detail = {};
            (win._listeners['d-spa:inspect-scopes'] || []).forEach(fn => fn({ detail }));
            return detail.scopes || [];
        };
        const findScope = (node, name) => inspectScopes().find(s => s.node === node || s.name === name);

        const outerScope = findScope(outer, '#outer');
        const middleScope = findScope(middle, '#middle');
        const innerScope = findScope(inner, '#inner');

        assert.ok(outerScope, 'outer scope must exist');
        assert.ok(middleScope, 'middle scope must exist');
        assert.ok(innerScope, 'inner scope must exist');
        assert.notEqual(outerScope.id, middleScope.id);
        assert.notEqual(middleScope.id, innerScope.id);

        assert.equal(innerScope.intervals, 1);
        assert.equal(middleScope.intervals, 0);
        assert.equal(outerScope.intervals, 0);

        win.dSPA.cleanupDeep(inner);
        assert.equal(findScope(inner, '#inner'), undefined);
        assert.equal(findScope(middle, '#middle').aborted, false);
        assert.equal(findScope(outer, '#outer').aborted, false);
        win.dSPA.cleanupDeep(outer);
    });

    it('automatically scopes window.setInterval calls during initial page parse via document.currentScript', () => {
        const tabContent = {
            id: 'tabContent',
            tagName: 'DIV',
            nodeType: 1,
            parentElement: global.document.body,
            getAttribute: () => null,
            hasAttribute: () => false,
            querySelectorAll: () => []
        };
        const nativeScript = {
            tagName: 'SCRIPT',
            nodeType: 1,
            parentElement: tabContent,
            getAttribute: () => null,
            hasAttribute: () => false
        };

        global.document.currentScript = nativeScript;
        win.setInterval(() => {}, 500);
        global.document.currentScript = null;

        const inspectScopes = () => {
            const detail = {};
            (win._listeners['d-spa:inspect-scopes'] || []).forEach(fn => fn({ detail }));
            return detail.scopes || [];
        };
        const tabScope = inspectScopes().find(s => s.node === tabContent || s.name === '#tabContent');
        assert.ok(tabScope, 'tabContent scope must be created on first page load');
        assert.equal(tabScope.name, '#tabContent');
        assert.equal(tabScope.intervals, 1);

        win.dSPA.cleanupDeep(tabContent);
        const tabScopeAfter = inspectScopes().find(s => s.id === tabScope.id);
        assert.equal(tabScopeAfter, undefined);
    });
});

