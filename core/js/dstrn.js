/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

(function () {
  const win = window;
  win.dSPA = win.dSPA || {};
  if (typeof win.dSPA.cleanupDeep === 'function') return;

  const cleanedErrors = new WeakSet();
  const nodeScopes = new WeakMap();
  const executedScripts = new WeakSet();
  const navClassCache = new WeakMap();
  const wireLastHash = new WeakMap();
  const autoPausedMedia = new WeakSet();
  const pendingModuleScopes = new Map();
  let routerLoaded = false;

  if (typeof win.addEventListener === 'function') {
    win.addEventListener('d-spa:claim-scope', (e) => {
      const detail = e?.detail;
      if (!detail || typeof detail.token !== 'string') return;
      if (pendingModuleScopes.has(detail.token)) {
        detail.scope = pendingModuleScopes.get(detail.token);
        pendingModuleScopes.delete(detail.token);
      }
    });
  }

  function escapeSelector(value) {
    if (win.dComponent && typeof win.dComponent.escapeSelector === 'function') {
      return win.dComponent.escapeSelector(value);
    }
    return String(value ?? '').replace(/["\\]/g, '\\$&');
  }

  function isSafeHref(href) {
    if (win.dComponent && typeof win.dComponent.isSafeHref === 'function') {
      return win.dComponent.isSafeHref(href);
    }
    const clean = String(href || '').trim();
    if (!clean) return false;
    const normalized = clean.replace(/[\u0000-\u001f\u007f-\u009f\s]/g, '');
    return !/^(javascript|data|vbscript):/i.test(normalized);
  }

  // select dirtiness compares live selectedness against the baseline set, single-select baselines at the last default-selected option or at the first enabled option only for display size one because larger listboxes auto-select nothing and disabled options never auto-select
  function selectIsDirty(options, multiple, size) {
    if (!options || !options.length) return false;
    const optionIsDisabled = (option) => {
      if (option.disabled) return true;
      for (let p = option.parentNode || option.parentElement; p; p = p.parentNode || p.parentElement) {
        if (p.tagName === 'OPTGROUP' && p.disabled) return true;
        if (p.tagName === 'SELECT') break;
      }
      return false;
    };
    let lastDefaultIndex = -1;
    for (let i = 0; i < options.length; i++) {
      if (options[i].defaultSelected) lastDefaultIndex = i;
    }
    const displaySize = size || 1;
    let baselineIndex = -1;
    if (!multiple && lastDefaultIndex !== -1) baselineIndex = lastDefaultIndex;
    else if (!multiple && displaySize === 1) {
      for (let i = 0; i < options.length; i++) {
        if (!optionIsDisabled(options[i])) { baselineIndex = i; break; }
      }
    }
    for (let i = 0; i < options.length; i++) {
      const baseline = multiple ? Boolean(options[i].defaultSelected) : i === baselineIndex;
      if (Boolean(options[i].selected) !== baseline) return true;
    }
    return false;
  }

  const internalBundleRegex = /(?:^|\/|\b)(?:dstrn|debugbar|utils)(?:\.hot)?(?:\.bundle)?\.js(?::|\?|\b)/;
  const internalSkipStackFns = [
    'executeInlineScript',
    'executeExternalScript',
    'executeScripts',
    'doSwap',
    'fetchAndNavigate',
    'runNavigation',
    'new Function',
    'Function.apply',
    'Function.call',
    'cleanRuntimeStack',
    'cleanStack',
    'cleanNativeStack',
    'win.console'
  ];

  function cleanRuntimeStack(err) {
    if (!err || !err.stack) return err;
    if (cleanedErrors.has(err)) return err;
    const lines = String(err.stack).split('\n');
    const filtered = lines.filter((l, i) => {
      if (i === 0) return true;
      if (internalBundleRegex.test(l)) return false;
      return !internalSkipStackFns.some(s => l.includes(s));
    });
    try {
      err.stack = filtered.join('\n');
      cleanedErrors.add(err);
    } catch { }
    return err;
  }

  window.addEventListener('error', e => {
    if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__ && e.error) {
      cleanRuntimeStack(e.error);
      if (typeof win.dispatchEvent === 'function') {
        win.dispatchEvent(new CustomEvent('d-debugbar:error', { detail: { err: e.error, context: 'dSPA:error' } }));
      }
    }
  });
  window.addEventListener('unhandledrejection', e => {
    if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__ && e.reason) {
      cleanRuntimeStack(e.reason);
      if (typeof win.dispatchEvent === 'function') {
        win.dispatchEvent(new CustomEvent('d-debugbar:error', { detail: { err: e.reason, context: 'dSPA:rejection' } }));
      }
    }
  });

  const isSameOriginUrl = (url) => {
    if (!url) return true;
    try {
      const loc = win.location;
      if (!loc || !loc.origin) return true;
      return new URL(url, loc.href).origin === loc.origin;
    } catch {
      return false;
    }
  };

  const nativeFetch = win.fetch;
  win.fetch = function (input, init = {}) {
    const method = (init.method || (input && typeof input === 'object' && input.method) || 'GET').toUpperCase();
    let urlStr = '';
    if (typeof input === 'string') {
      urlStr = input;
    } else if (typeof URL !== 'undefined' && input instanceof URL) {
      urlStr = input.href;
    } else if (input && typeof input.url === 'string') {
      urlStr = input.url;
    }
    const isSameOrigin = isSameOriginUrl(urlStr);

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && isSameOrigin) {
      if (!init.headers && input && typeof input === 'object' && input.headers) {
        if (typeof Headers !== 'undefined' && input.headers instanceof Headers) {
          init.headers = new Headers(input.headers);
        } else if (Array.isArray(input.headers)) {
          init.headers = input.headers.slice();
        } else if (typeof input.headers === 'object') {
          init.headers = { ...input.headers };
        }
      }
      init.headers = init.headers || {};
      const headers = init.headers;
      let hasCSRF = false;
      if (typeof Headers !== 'undefined' && headers instanceof Headers) {
        hasCSRF = headers.has('X-CSRF-TOKEN') || headers.has('x-csrf-token');
      } else if (Array.isArray(headers)) {
        hasCSRF = headers.some(e => Array.isArray(e) && typeof e[0] === 'string' && e[0].toLowerCase() === 'x-csrf-token');
      } else if (headers && typeof headers === 'object') {
        hasCSRF = Object.keys(headers).some(k => k.toLowerCase() === 'x-csrf-token');
      }

      if (!hasCSRF) {
        const csrfMeta = document.querySelector('meta[name="csrf-token"]');
        if (csrfMeta && csrfMeta.content) {
          if (typeof Headers !== 'undefined' && headers instanceof Headers) {
            headers.set('X-CSRF-TOKEN', csrfMeta.content);
          } else if (Array.isArray(headers)) {
            headers.push(['X-CSRF-TOKEN', csrfMeta.content]);
          } else {
            headers['X-CSRF-TOKEN'] = csrfMeta.content;
          }
        }
      }
    }
    const fetchPromise = nativeFetch.call(win, input, init);
    if (fetchPromise && typeof fetchPromise.then === 'function') {
      return fetchPromise.then(res => {
        try {
          const resUrl = res.url || urlStr;
          const resSameOrigin = isSameOriginUrl(resUrl);
          const newCsrf = resSameOrigin && res.headers && typeof res.headers.get === 'function' ? res.headers.get('x-csrf-token') : null;
          if (newCsrf) {
            const csrfMeta = document.querySelector('meta[name="csrf-token"]');
            if (csrfMeta) csrfMeta.content = newCsrf;
            const csrfInputs = document.querySelectorAll('input[name="_csrf"]');
            for (let i = 0; i < csrfInputs.length; i++) {
              csrfInputs[i].value = newCsrf;
            }
          }
        } catch { }
        return res;
      });
    }
    return fetchPromise;
  };

  const scopes = new Map();
  let scopeIdCounter = 0;
  const trackedRoots = new Set();

  const nativeSetTimeout = typeof win.setTimeout === 'function' ? win.setTimeout.bind(win) : null;
  const nativeClearTimeout = typeof win.clearTimeout === 'function' ? win.clearTimeout.bind(win) : null;
  const nativeSetInterval = typeof win.setInterval === 'function' ? win.setInterval.bind(win) : null;
  const nativeClearInterval = typeof win.clearInterval === 'function' ? win.clearInterval.bind(win) : null;
  const nativeRAF = typeof win.requestAnimationFrame === 'function' ? win.requestAnimationFrame.bind(win) : null;
  const nativeCAF = typeof win.cancelAnimationFrame === 'function' ? win.cancelAnimationFrame.bind(win) : null;

  function createScope(name = 'anonymous') {
    const id = ++scopeIdCounter;
    const controller = new AbortController();
    const scope = {
      id,
      name,
      age: 0,
      aborted: false,
      targetNode: null,
      createdAt: Date.now(),
      intervals: new Set(),
      timeouts: new Set(),
      rafs: new Set(),
      listeners: [],
      socketEvents: new Set(),
      domListeners: [],
      setTimeout(fn, ms, ...args) {
        if (scope.aborted || !nativeSetTimeout) return;
        const t = nativeSetTimeout(() => {
          if (scope.aborted) return;
          scope.timeouts.delete(t);
          if (typeof fn === 'function') {
            fn(...args);
          } else {
            console.error('[spa] string based timeouts are disabled for strict CSP compliance');
          }
        }, ms);
        scope.timeouts.add(t);
        return t;
      },
      setInterval(fn, ms, ...args) {
        if (scope.aborted || !nativeSetInterval) return;
        const t = nativeSetInterval(() => {
          if (scope.aborted) return;
          if (typeof fn === 'function') {
            fn(...args);
          } else {
            console.error('[spa] string based intervals are disabled for strict CSP compliance');
          }
        }, ms);
        scope.intervals.add(t);
        return t;
      },
      clearTimeout(id) {
        if (nativeClearTimeout) nativeClearTimeout(id);
        scope.timeouts.delete(id);
      },
      clearInterval(id) {
        if (nativeClearInterval) nativeClearInterval(id);
        scope.intervals.delete(id);
      },
      requestAnimationFrame(fn) {
        if (scope.aborted || !nativeRAF) return;
        const r = nativeRAF((t) => {
          if (scope.aborted) return;
          scope.rafs.delete(r);
          fn(t);
        });
        scope.rafs.add(r);
        return r;
      },
      cancelAnimationFrame(id) {
        if (nativeCAF) nativeCAF(id);
        scope.rafs.delete(id);
      },
      fetch(input, init = {}) {
        if (scope.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));

        let signal = controller.signal;
        if (init.signal) {
          if (typeof AbortSignal.any === 'function') {
            signal = AbortSignal.any([init.signal, controller.signal]);
          } else if (init.signal.aborted || controller.signal.aborted) {
            signal = init.signal.aborted ? init.signal : controller.signal;
          } else {
            const combined = new AbortController();
            init.signal.addEventListener('abort', () => combined.abort(), { once: true });
            controller.signal.addEventListener('abort', () => combined.abort(), { once: true });
            signal = combined.signal;
          }
        }

        const promise = win.fetch(input, { ...init, signal });
        return promise.then(res => {
          if (scope.aborted) throw new DOMException("Aborted", "AbortError");
          return res;
        });
      },
      listen(target, type, handler, opts) {
        if (scope.aborted || !target) return () => { };
        let off;
        if (typeof target.addEventListener === 'function') {
          target.addEventListener(type, handler, opts);
          off = () => {
            if (target && typeof target.removeEventListener === 'function') target.removeEventListener(type, handler, opts);
          };
        } else if (typeof target.on === 'function') {
          const unsub = target.on(type, handler);
          off = () => {
            if (typeof unsub === 'function') unsub();
            else if (typeof target.off === 'function') target.off(type, handler);
          };
        } else {
          return () => { };
        }
        let domEntry = null;
        if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) {
          domEntry = { target, type };
          scope.domListeners.push(domEntry);
        }
        const wrappedOff = () => {
          off();
          const lIdx = scope.listeners.indexOf(wrappedOff);
          if (lIdx >= 0) scope.listeners.splice(lIdx, 1);
          if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__ && domEntry) {
            const idx = scope.domListeners.indexOf(domEntry);
            if (idx >= 0) scope.domListeners.splice(idx, 1);
          }
        };
        wrappedOff.target = target;
        wrappedOff.type = type;
        wrappedOff.handler = handler;
        scope.listeners.push(wrappedOff);
        return wrappedOff;
      },
      listenAll(targets, type, handler, opts) {
        if (!targets) return () => { };
        const offs = [];
        (Array.isArray(targets) ? targets : Array.from(targets)).forEach(t => {
          const off = scope.listen(t, type, handler, opts);
          if (off) offs.push(off);
        });
        return () => offs.forEach(fn => fn && fn());
      },
      unlisten(target, type, handler, opts) {
        if (!target) return;
        if (typeof target.removeEventListener === 'function') {
          target.removeEventListener(type, handler, opts);
        } else if (typeof target.off === 'function') {
          target.off(type, handler);
        }
        for (let i = scope.listeners.length - 1; i >= 0; i--) {
          const l = scope.listeners[i];
          if (l.target === target && l.type === type && l.handler === handler) {
            scope.listeners.splice(i, 1);
            break;
          }
        }
      },
      unlistenAll(targets, type, handler, opts) {
        if (!targets) return;
        (Array.isArray(targets) ? targets : Array.from(targets)).forEach(t => scope.unlisten(t, type, handler, opts));
      },
      nextFrame() {
        if (scope.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
        return new Promise(r => scope.requestAnimationFrame(() => scope.requestAnimationFrame(r)));
      },
      sleep(ms) {
        if (scope.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
        return new Promise(r => scope.setTimeout(r, ms));
      },
      clearAll() {
        scope.aborted = true;
        scope.timeouts.forEach(t => nativeClearTimeout && nativeClearTimeout(t));
        scope.intervals.forEach(t => nativeClearInterval && nativeClearInterval(t));
        if (nativeCAF) scope.rafs.forEach(t => nativeCAF(t));
        controller.abort();
        while (scope.listeners.length > 0) {
          const off = scope.listeners.pop();
          if (typeof off === 'function') off();
        }

        scopes.delete(id);
        for (const [token, pendingScope] of pendingModuleScopes) {
          if (pendingScope === scope) pendingModuleScopes.delete(token);
        }
        scope.timeouts.clear();
        scope.intervals.clear();
        scope.rafs.clear();
        scope.listeners.length = 0;
        if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) {
          scope.socketEvents.clear();
          scope.domListeners.length = 0;
          console.log(`[spa] scope ${id} (${name}) cleared`);
        }
      }
    };
    scope.Socket = new Proxy(win.Socket || {}, {
      get(target, prop) {
        if (prop === 'on') {
          return (event, callback) => {
            if (scope.aborted || !win.Socket || typeof win.Socket.on !== 'function') return () => { };
            win.Socket.on(event, callback);
            if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) scope.socketEvents.add(event);
            const off = () => {
              if (win.Socket && typeof win.Socket.off === 'function') {
                win.Socket.off(event, callback);
              }
              const lIdx = scope.listeners.indexOf(off);
              if (lIdx >= 0) scope.listeners.splice(lIdx, 1);
              if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) {
                if (!win.Socket?.events?.[event] || win.Socket.events[event].length === 0) {
                  scope.socketEvents.delete(event);
                }
              }
            };
            off.event = event;
            off.callback = callback;
            scope.listeners.push(off);
            return off;
          };
        }
        if (prop === 'off') {
          return (event, callback) => {
            if (win.Socket && typeof win.Socket.off === 'function') {
              win.Socket.off(event, callback);
            }
            for (let i = scope.listeners.length - 1; i >= 0; i--) {
              const l = scope.listeners[i];
              if (l.event === event && (!callback || l.callback === callback)) {
                scope.listeners.splice(i, 1);
              }
            }
            if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__ && (!callback || !win.Socket?.events?.[event] || win.Socket.events[event].length === 0)) {
              scope.socketEvents.delete(event);
            }
          };
        }
        const actualTarget = win.Socket || target;
        const val = Reflect.get(actualTarget, prop);
        return typeof val === 'function' ? val.bind(actualTarget) : val;
      }
    });
    scopes.set(id, scope);
    if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.log(`[spa] scope ${id} (${name}) created`);
    return scope;
  }

  function findNearestScopeContainer(el, rootNode) {
    if (!el || el === document.body || el === document.documentElement) return document.body;
    let cur = el.tagName === 'SCRIPT' ? el.parentElement : el;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      if (typeof cur.hasAttribute === 'function' && (cur.hasAttribute('data-scope') || cur.hasAttribute('d-spa-container') || cur.hasAttribute('d-spa-target'))) {
        return cur;
      }
      const existingScope = nodeScopes.get(cur);
      if (existingScope && !existingScope.aborted) {
        return cur;
      }
      if (cur.id && cur.id !== 'd-debugbar' && cur.id !== 'd-debugbar-overlay' && cur.id !== 'd-debugbar-payload' && cur.id !== 'd-view-maps') {
        return cur;
      }
      if (rootNode && cur === rootNode && rootNode !== document.body && rootNode !== document.documentElement) {
        return cur;
      }
      cur = cur.parentElement;
    }
    if (rootNode && rootNode !== document.body && rootNode !== document.documentElement && rootNode.tagName !== 'SCRIPT') {
      return rootNode;
    }
    return document.body;
  }

  function getOrCreateScope(targetNode, originUrl) {
    // fragments never enter trackedRoots and cleanupDeep skips non elements so a fragment scope could never be cleared and leaks in the scopes map
    const isTopLevel = !targetNode || targetNode.nodeType === 11 || targetNode === document.body || targetNode === document.documentElement;
    if (isTopLevel) return initialScope;
    const existingScope = nodeScopes.get(targetNode);
    if (existingScope && !existingScope.aborted) {
      return existingScope;
    }
    const scopeName = (typeof targetNode.getAttribute === 'function' ? targetNode.getAttribute('data-scope') : null) || (targetNode.id ? ('#' + targetNode.id) : (originUrl || 'inline-execution'));
    const scope = createScope(scopeName);
    nodeScopes.set(targetNode, scope);
    scope.targetNode = targetNode;
    if (targetNode.nodeType === 1) trackedRoots.add(targetNode);
    return scope;
  }

  if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__ && typeof win.addEventListener === 'function') {
    win.addEventListener('d-spa:inspect-scopes', (e) => {
      const detail = e?.detail;
      if (!detail || typeof detail !== 'object') return;
      detail.scopes = Array.from(scopes.values()).map((s) => {
        let node = s.targetNode || null;
        if (s.isInitial) {
          node = document.body || node;
        } else if (node && node.tagName === 'SCRIPT') {
          node = (node.parentElement && node.parentElement !== document.body && node.parentElement !== document.documentElement) ? node.parentElement : document.body;
        }
        const inDoc = node && (typeof document.contains === 'function' ? document.contains(node) : (node.isConnected ?? true));
        if (!node || !inDoc) {
          if (document.body && nodeScopes.get(document.body) === s) {
            node = document.body;
          } else if (s.name && s.name.startsWith('#') && document.querySelector) {
            node = document.querySelector(s.name);
          } else if (document.querySelectorAll) {
            const all = document.querySelectorAll('*');
            for (let i = 0; i < all.length; i++) {
              if (nodeScopes.get(all[i]) === s) {
                node = all[i];
                break;
              }
            }
          }
        }
        return {
          id: s.id,
          name: s.name || 'anonymous',
          isInitial: Boolean(s.isInitial || s.name === 'initial' || s.id === 1),
          aborted: Boolean(s.aborted),
          age: s.age || 0,
          created: s.createdAt || Date.now(),
          node,
          timeouts: s.timeouts ? s.timeouts.size : 0,
          intervals: s.intervals ? s.intervals.size : 0,
          rafs: s.rafs ? s.rafs.size : 0,
          listeners: s.listeners ? s.listeners.length : 0,
          socketEvents: s.socketEvents ? Array.from(s.socketEvents) : [],
          domListeners: s.domListeners ? s.domListeners.slice() : []
        };
      });
    });
    win.addEventListener('d-spa:terminate-scope', (e) => {
      const sid = e?.detail?.id;
      const targetScope = scopes.get(sid);
      if (targetScope && !targetScope.aborted && !targetScope.isInitial && targetScope.name !== 'initial') {
        targetScope.clearAll();
        if (e.detail) e.detail.terminated = true;
      }
    });
  }

  const initialScope = createScope('initial');
  initialScope.isInitial = true;

  if (nativeSetTimeout) {
    win.setTimeout = function (fn, ms, ...args) {
      if (typeof document !== 'undefined' && document.currentScript) {
        const container = findNearestScopeContainer(document.currentScript);
        const scope = getOrCreateScope(container);
        if (scope) return scope.setTimeout(fn, ms, ...args);
      }
      return initialScope.setTimeout(fn, ms, ...args);
    };
  }

  if (nativeClearTimeout) {
    win.clearTimeout = function (id) {
      if (nativeClearTimeout) nativeClearTimeout(id);
      for (const s of scopes.values()) {
        if (s.timeouts.has(id)) {
          s.timeouts.delete(id);
          break;
        }
      }
    };
  }

  if (nativeSetInterval) {
    win.setInterval = function (fn, ms, ...args) {
      if (typeof document !== 'undefined' && document.currentScript) {
        const container = findNearestScopeContainer(document.currentScript);
        const scope = getOrCreateScope(container);
        if (scope) return scope.setInterval(fn, ms, ...args);
      }
      return initialScope.setInterval(fn, ms, ...args);
    };
  }

  if (nativeClearInterval) {
    win.clearInterval = function (id) {
      if (nativeClearInterval) nativeClearInterval(id);
      for (const s of scopes.values()) {
        if (s.intervals.has(id)) {
          s.intervals.delete(id);
          break;
        }
      }
    };
  }

  if (nativeRAF) {
    win.requestAnimationFrame = function (fn) {
      if (typeof document !== 'undefined' && document.currentScript) {
        const container = findNearestScopeContainer(document.currentScript);
        const scope = getOrCreateScope(container);
        if (scope) return scope.requestAnimationFrame(fn);
      }
      return initialScope.requestAnimationFrame(fn);
    };
  }

  if (nativeCAF) {
    win.cancelAnimationFrame = function (id) {
      if (nativeCAF) nativeCAF(id);
      for (const s of scopes.values()) {
        if (s.rafs.has(id)) {
          s.rafs.delete(id);
          break;
        }
      }
    };
  }

  const isWithinNode = (container, target) => {
    if (!container || !target) return false;
    if (container === target) return true;
    if (typeof container.contains === 'function') return container.contains(target);
    let cur = target.parentNode;
    while (cur) {
      if (cur === container) return true;
      cur = cur.parentNode;
    }
    return false;
  };

  // subscriptions are per connection so handlers register once per node while subscribe emits on every initialize
  const liveListeningNodes = new WeakSet();

  // tracked scopes rooted inside a removed node are disposed here or their listeners would outlive the dom they bound to
  win.dSPA.cleanupDeep = function (node) {
    if (!node || node.nodeType !== 1) return;
    const isKept = (el) => (el.hasAttribute('d-spa-keep') && el.getAttribute('d-spa-keep') !== 'false') || el.id === 'd-debugbar' || el.id === 'd-debugbar-overlay';
    const targets = new Set();
    const directScope = nodeScopes.get(node);
    if (directScope && !isKept(node)) {
      targets.add(directScope);
      trackedRoots.delete(node);
    }
    for (const root of Array.from(trackedRoots)) {
      const rootScope = nodeScopes.get(root);
      if (root !== node && rootScope && !isKept(root) && isWithinNode(node, root)) {
        targets.add(rootScope);
        trackedRoots.delete(root);
      }
    }
    targets.forEach(s => {
      if (!s.aborted) s.clearAll();
    });
    if (win.Socket && typeof win.Socket.emit === 'function') {
      const removedLiveNodes = [];
      if (node.hasAttribute('d-live') || node.hasAttribute('d-live-model')) {
        removedLiveNodes.push(node);
      }
      if (typeof node.querySelectorAll === 'function') {
        node.querySelectorAll('[d-live],[d-live-model]').forEach(n => removedLiveNodes.push(n));
      }
      removedLiveNodes.forEach(n => {
        const model = n.getAttribute('d-live') || n.getAttribute('d-live-model');
        if (model) {
          let table = model;
          if (table[0] === table[0].toUpperCase()) {
            table = table.toLowerCase();
            if (!table.endsWith('s')) table += 's';
          }
          const safeModel = escapeSelector(model);
          const remaining = Array.from(document.querySelectorAll(`[d-live="${safeModel}"],[d-live-model="${safeModel}"]`))
            .filter(el => el !== node && !node.contains(el));
          if (remaining.length === 0) {
            liveListeningNodes.delete(n);
            win.Socket.emit('live:unsubscribe', { table });
            if (win.Socket.events && win.Socket.events[`live:${table}`]) {
              delete win.Socket.events[`live:${table}`];
            }
          }
        }
      });
    }
    if (typeof customElements !== 'undefined') {
      const overlayTags = ['d-combobox', 'd-context-menu', 'd-popover', 'd-tooltip', 'd-menubar', 'd-navmenu', 'd-hamburger'];
      for (const tag of overlayTags) {
        customElements.get?.(tag)?.closeAll?.();
      }
    }
  };

  const lifecycleObserver = new MutationObserver((mutations) => {
    if (trackedRoots.size === 0) return;
    let hasRemovals = false;
    for (let i = 0; i < mutations.length; i++) {
      if (mutations[i].removedNodes.length > 0) {
        hasRemovals = true;
        break;
      }
    }
    if (!hasRemovals) return;

    for (const root of trackedRoots) {
      const isConnected = root.isConnected !== undefined ? root.isConnected : (typeof document.contains === 'function' ? document.contains(root) : true);
      if (!isConnected) {
        win.dSPA.cleanupDeep(root);
        trackedRoots.delete(root);
      }
    }
  });
  lifecycleObserver.observe(document.documentElement, { childList: true, subtree: true });

  win.dSPA.transitions = win.dSPA.transitions || {};

  function upgradeCustomElements(node) {
      if (node.nodeType !== 1 || typeof customElements === 'undefined' || typeof customElements.upgrade !== 'function') return;
      if (customElements.get(node.tagName.toLowerCase())) {
        customElements.upgrade(node);
      }
      if (!node.children || node.children.length === 0) return;
      node.querySelectorAll('*').forEach(el => {
        if (customElements.get(el.tagName.toLowerCase())) {
          customElements.upgrade(el);
        }
      });
    }

    const ILLEGAL_TAG_NAME = /[A-Za-z0-9]*[A-Za-z][:<>\s]/;

    function safeImport(node) {
      if (!node) return null;
      if (containsIllegalNode(node)) {
        if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.error('[spa] skip node with illegal tag name');
        return null;
      }
      try {
        const clone = document.importNode(node, true);
        upgradeCustomElements(clone);
        return clone;
      } catch (err) {
        cleanRuntimeStack(err);
        if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.error(err);
        return null;
      }
    }

    function containsIllegalNode(node) {
      if (!node || node.nodeType !== 1) return false;
      if (node.tagName && ILLEGAL_TAG_NAME.test(node.tagName)) return true;
      if (typeof node.getElementsByTagName === 'function') {
        const elements = node.getElementsByTagName('*');
        for (let i = 0; i < elements.length; i++) {
          if (elements[i].tagName && ILLEGAL_TAG_NAME.test(elements[i].tagName)) return true;
        }
        return false;
      }
      if (node.children && node.children.length) {
        for (let i = 0; i < node.children.length; i++) {
          if (containsIllegalNode(node.children[i])) return true;
        }
      }
      return false;
    }

    function morph(oldNode, newNode, snapshots = new Map()) {
      if (oldNode.nodeType === 1 && ((oldNode.hasAttribute('d-spa-keep') && oldNode.getAttribute('d-spa-keep') !== 'false') || oldNode.id === 'd-debugbar' || oldNode.id === 'd-debugbar-overlay')) {
        return oldNode;
      }
      if (oldNode.nodeType !== newNode.nodeType) {
        const clone = safeImport(newNode);
        if (!clone) return null;
        oldNode.replaceWith(clone);
        if (win.dSPA && typeof win.dSPA.executeScripts === 'function' && (clone.nodeType === 1 || clone.nodeType === 11)) {
          win.dSPA.executeScripts(clone, win.location.href, false);
        }
        return clone;
      }
      if (oldNode.nodeType === 3 || oldNode.nodeType === 8) {
        if (oldNode.nodeValue !== newNode.nodeValue) {
          oldNode.nodeValue = newNode.nodeValue;
        }
        return oldNode;
      }
      let allApplied = true;
      if (oldNode.nodeType === 1) {
        if (oldNode.tagName === 'SCRIPT') {
          let changed = oldNode.textContent !== newNode.textContent || oldNode.attributes.length !== newNode.attributes.length;
          if (!changed) {
            for (let i = 0; i < oldNode.attributes.length; i++) {
              const attr = oldNode.attributes[i];
              if (newNode.getAttribute(attr.name) !== attr.value) {
                changed = true;
                break;
              }
            }
          }
          if (changed) {
            const clone = safeImport(newNode);
            if (clone) {
              oldNode.replaceWith(clone);
              if (win.dSPA && typeof win.dSPA.executeScripts === 'function' && (clone.nodeType === 1 || clone.nodeType === 11)) {
                win.dSPA.executeScripts(clone, win.location.href, false);
              }
              return clone;
            }
            return null;
          }
          return oldNode;
        }
        if (oldNode.tagName !== newNode.tagName) {
          const clone = safeImport(newNode);
          if (clone) {
            oldNode.replaceWith(clone);
            if (win.dSPA && typeof win.dSPA.cleanupDeep === 'function') {
              win.dSPA.cleanupDeep(oldNode);
            }
            if (win.dSPA && typeof win.dSPA.executeScripts === 'function' && (clone.nodeType === 1 || clone.nodeType === 11)) {
              win.dSPA.executeScripts(clone, win.location.href, false);
            }
            return clone;
          }
          return null;
        }
        if (customElements.get(oldNode.tagName.toLowerCase())) {
          const isLiveComponent = typeof win.dComponent === 'function' && oldNode instanceof win.dComponent && oldNode.isMounted;
          const ownsTemplate = isLiveComponent && typeof oldNode.template === 'function';
          if (!isLiveComponent || ownsTemplate) {
            const clone = safeImport(newNode);
            if (clone) {
              oldNode.replaceWith(clone);
              if (win.dSPA && typeof win.dSPA.cleanupDeep === 'function') {
                win.dSPA.cleanupDeep(oldNode);
              }
              if (win.dSPA && typeof win.dSPA.executeScripts === 'function' && (clone.nodeType === 1 || clone.nodeType === 11)) {
                win.dSPA.executeScripts(clone, win.location.href, false);
              }
              return clone;
            }
            return null;
          }
          // template owners replaced authored children with their own rendered structure at mount so pairing rendered nodes against fresh authored markup corrupts the tree and they must remount to recapture, live components without template keep identity and internal state and fall through so attribute sync and server-rendered children morph in place
          for (let i = oldNode.attributes.length - 1; i >= 0; i--) {
            const attrName = oldNode.attributes[i].name;
            if (!newNode.hasAttribute(attrName)) oldNode.removeAttribute(attrName);
          }
          for (let i = 0; i < newNode.attributes.length; i++) {
            const attrName = newNode.attributes[i].name;
            const attrVal = newNode.attributes[i].value;
            if (oldNode.getAttribute(attrName) !== attrVal) oldNode.setAttribute(attrName, attrVal);
          }
        }
        const tag = oldNode.tagName;
        // focused or user-dirtied form controls keep their current value during morph so in-progress input is never clobbered by a background update, dirtiness is snapshotted on first consult in this pass before any sync mutates live state so value sync cannot pollute later option guards
        const activeElement = document.activeElement || null;
        const snapshotField = (node) => {
          let snap = snapshots.get(node);
          if (snap) return snap;
          snap = { valueDirty: false, checkedDirty: false, selectDirty: false };
          if (node.tagName === 'SELECT') snap.selectDirty = selectIsDirty(node.options, node.multiple, node.size);
          else if (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') {
            snap.valueDirty = 'defaultValue' in node && node.value !== node.defaultValue;
            if (node.tagName === 'INPUT') snap.checkedDirty = 'defaultChecked' in node && node.checked !== node.defaultChecked;
          }
          snapshots.set(node, snap);
          return snap;
        };
        const findSelectOwner = (node) => {
          for (let p = node.parentNode; p; p = p.parentNode) {
            if (p.tagName === 'SELECT') return p;
          }
          return null;
        };
        const fieldSnap = snapshotField(oldNode);
        const selectOwner = tag === 'OPTION' ? findSelectOwner(oldNode) : null;
        const guardOptionSelected = tag === 'OPTION' && selectOwner !== null && (selectOwner === activeElement || snapshotField(selectOwner).selectDirty);
        const isCheckedDirty = fieldSnap.checkedDirty;
        const isFormField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
        const isDirtyField = isFormField && (tag === 'SELECT' ? fieldSnap.selectDirty : fieldSnap.valueDirty);
        const guardFieldValue = oldNode === activeElement || isDirtyField;
        const guardEditableChildren = (oldNode.isContentEditable === true || (typeof oldNode.getAttribute === 'function' && oldNode.getAttribute('contenteditable') !== null && oldNode.getAttribute('contenteditable') !== 'false')) && activeElement && (activeElement === oldNode || (typeof oldNode.contains === 'function' && oldNode.contains(activeElement)));
        const oldAttrs = oldNode.attributes;
        const newAttrs = newNode.attributes;
        for (let i = oldAttrs.length - 1; i >= 0; i--) {
          const attrName = oldAttrs[i].name;
          if (!newNode.hasAttribute(attrName)) {
            if (guardFieldValue && attrName === 'value') continue;
            if ((oldNode === activeElement || isCheckedDirty) && attrName === 'checked') continue;
            if (guardOptionSelected && attrName === 'selected') continue;
            oldNode.removeAttribute(attrName);
          }
        }
        for (let i = 0; i < newAttrs.length; i++) {
          const attrName = newAttrs[i].name;
          const attrVal = newAttrs[i].value;
          if (guardFieldValue && (attrName === 'value' || attrName === 'checked' || attrName === 'selected')) continue;
          if (isCheckedDirty && attrName === 'checked') continue;
          if (guardOptionSelected && attrName === 'selected') continue;
          if (oldNode.getAttribute(attrName) !== attrVal) {
            oldNode.setAttribute(attrName, attrVal);
          }
        }
        if (tag === 'INPUT' || tag === 'TEXTAREA') {
          if (!guardFieldValue && oldNode.value !== newNode.value) {
            oldNode.value = newNode.value;
          }
          if (tag === 'INPUT' && oldNode !== activeElement && !isCheckedDirty && oldNode.checked !== newNode.checked) {
            oldNode.checked = newNode.checked;
          }
        } else if (tag === 'OPTION') {
          if (!guardOptionSelected && oldNode.selected !== newNode.selected) {
            oldNode.selected = newNode.selected;
          }
        } else if (tag === 'SELECT') {
          // multiple selects sync through option selectedness below, assigning value would truncate the set to the first match
          if (!guardFieldValue && !oldNode.multiple && oldNode.value !== newNode.value) {
            oldNode.value = newNode.value;
          }
        }
        if (guardEditableChildren) {
          // focused editable state was captured before attribute sync so an incoming falsified contenteditable cannot defeat the guard, morph resumes once focus leaves
          return null;
        }
        let oldChild = oldNode.firstChild;
        let newChild = newNode.firstChild;
        let oldIdMap = null;
        while (oldChild || newChild) {
          if (oldChild && newChild) {
            const nextOld = oldChild.nextSibling;
            const nextNew = newChild.nextSibling;
            if (oldChild.nodeType === 1 && newChild.nodeType === 1) {
              if (oldChild.tagName !== newChild.tagName) {
                const clone = safeImport(newChild);
                if (clone) {
                  oldChild.replaceWith(clone);
                  if (win.dSPA && typeof win.dSPA.cleanupDeep === 'function') {
                    win.dSPA.cleanupDeep(oldChild);
                  }
                  if (win.dSPA && typeof win.dSPA.executeScripts === 'function' && (clone.nodeType === 1 || clone.nodeType === 11)) {
                    win.dSPA.executeScripts(clone, win.location.href, false);
                  }
                } else {
                  allApplied = false;
                }
                oldChild = nextOld;
                newChild = nextNew;
                continue;
              }
              if (oldChild.id !== newChild.id && newChild.id) {
                if (!oldIdMap) {
                  oldIdMap = new Map();
                  for (let c = oldNode.firstChild; c; c = c.nextSibling) {
                    if (c.nodeType === 1 && c.id) oldIdMap.set(c.id, c);
                  }
                }
                const matchedOld = oldIdMap.get(newChild.id);
                if (matchedOld && matchedOld.parentNode === oldNode) {
                  oldIdMap.delete(newChild.id);
                  oldNode.insertBefore(matchedOld, oldChild);
                  if (morph(matchedOld, newChild, snapshots) === null) allApplied = false;
                  newChild = nextNew;
                  continue;
                }
              }
            }
            if (morph(oldChild, newChild, snapshots) === null) allApplied = false;
            oldChild = nextOld;
            newChild = nextNew;
          } else if (newChild) {
            const nextNew = newChild.nextSibling;
            const clone = safeImport(newChild);
            if (clone) {
              oldNode.appendChild(clone);
              if (win.dSPA && typeof win.dSPA.executeScripts === 'function' && (clone.nodeType === 1 || clone.nodeType === 11)) {
                win.dSPA.executeScripts(clone, win.location.href, false);
              }
            } else {
              allApplied = false;
            }
            newChild = nextNew;
          } else if (oldChild) {
            const nextOld = oldChild.nextSibling;
            const isKept = oldChild.nodeType === 1 && ((oldChild.hasAttribute('d-spa-keep') && oldChild.getAttribute('d-spa-keep') !== 'false') || oldChild.id === 'd-debugbar' || oldChild.id === 'd-debugbar-overlay');
            if (isKept) {
              oldChild = nextOld;
              continue;
            }
            if (oldIdMap && oldChild.id) oldIdMap.delete(oldChild.id);
            if (win.dSPA && typeof win.dSPA.cleanupDeep === 'function') {
              win.dSPA.cleanupDeep(oldChild);
            }
            oldChild.remove();
            oldChild = nextOld;
          }
        }
      }
      return allApplied ? oldNode : null;
    }

    const DEFAULT_MODE = 'inner';
    const DEFAULT_CANDIDATE_TARGETS = ['#spa-container', 'main', 'body'];
    let currentSwap = 0;

    function getDefaultTargets() {
      const custom = win.dSPA?.targets;
      if (custom) return parseList(custom, DEFAULT_CANDIDATE_TARGETS);
      return DEFAULT_CANDIDATE_TARGETS;
    }

    function resolveTargets(targetList, doc = null) {
      if (!Array.isArray(targetList)) targetList = [targetList];
      if (targetList.length <= 1) return targetList;
      const matched = targetList.find(sel => document.querySelector(sel) && (!doc || doc.querySelector(sel)));
      if (matched) return [matched];
      return targetList;
    }

    function getKeepElements(container) {
      if (!container || typeof container.querySelectorAll !== 'function') return [];
      const kept = [];
      const nodes = container.querySelectorAll('[d-spa-keep], #d-debugbar, #d-debugbar-overlay, #d-debugbar-payload, #d-view-maps');
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        if (!el.hasAttribute('d-spa-keep') || el.getAttribute('d-spa-keep') !== 'false') {
          kept.push(el);
        }
      }
      return kept;
    }

    async function executeExternalScript(script, absolute, el, scope) {
      const rawType = (typeof script.getAttribute === 'function' ? script.getAttribute('type') || '' : script.type || '').toLowerCase();
      const isJsScript = !rawType || rawType === 'text/javascript' || rawType === 'application/javascript' || rawType === 'module' || rawType === 'text/dspa';
      if (!isJsScript) {
        if (script !== el && typeof script.remove === 'function') script.remove();
        return;
      }

      if (new URL(absolute, win.location.href).origin === win.location.origin && rawType !== 'module') {
        const res = await win.fetch(absolute, { credentials: 'same-origin' });
        if (res.ok) {
          const code = await res.text();
          const scriptProxy = {
            src: absolute,
            textContent: code,
            getAttribute: (n) => n === 'src' ? absolute : (typeof script.getAttribute === 'function' ? script.getAttribute(n) : null),
            hasAttribute: (n) => n === 'src' ? true : (typeof script.hasAttribute === 'function' ? script.hasAttribute(n) : false),
            attributes: [
              ...Array.from(script.attributes || []),
              { name: 'src', value: absolute }
            ]
          };
          executeInlineScript(scriptProxy, absolute, el, scope);
          if (script !== el && typeof script.remove === 'function') script.remove();
          return;
        }
      }

      const s = document.createElement('script');
      Array.from(script.attributes || []).forEach(attr => {
        if (attr.name !== 'src' && attr.name !== 'type') s.setAttribute(attr.name, attr.value);
      });
      if (rawType === 'module') s.setAttribute('type', 'module');
      if (!s.nonce) {
        const pageNonce = document.querySelector('meta[property="csp-nonce"]')?.content || document.querySelector('meta[name="csp-nonce"]')?.content;
        if (pageNonce) s.setAttribute('nonce', pageNonce);
      }
      s.src = absolute;
      try {
        await new Promise((resolve, reject) => {
          s.onload = () => resolve();
          s.onerror = () => reject(new Error(`Failed to load script ${absolute}`));
          document.body.appendChild(s);
        });
      } finally {
        if (typeof s.remove === 'function') s.remove();
        if (script !== el && typeof script.remove === 'function') script.remove();
      }
    }

    function executeInlineScript(script, sourceURL, el, scope) {
      const rawType = (typeof script.getAttribute === 'function' ? script.getAttribute('type') || '' : script.type || '').toLowerCase();
      const isJsScript = !rawType || rawType === 'text/javascript' || rawType === 'application/javascript' || rawType === 'module' || rawType === 'text/dspa';
      if (!isJsScript) {
        if (script !== el && typeof script.remove === 'function') script.remove();
        return;
      }
      const isModule = rawType === 'module';
      const getAttr = (n) => typeof script.getAttribute === 'function' ? script.getAttribute(n) : (script.attributes?.find?.(a => a.name === n)?.value || script[n] || null);
      const viewAttr = getAttr('data-view') || getAttr('data-source-file');
      const lineAttr = parseInt(getAttr('data-source-line') || '1', 10);
      const origin = (win.location && win.location.origin) ? win.location.origin : '';
      let resolvedSourceURL = sourceURL;
      if (viewAttr) {
        const cleanView = viewAttr.replace(/^\/+/, '').replace(/\.d$/, '') + '.d';
        resolvedSourceURL = origin ? `${origin}/views/${cleanView}` : `/views/${cleanView}`;
      } else if (!resolvedSourceURL || !resolvedSourceURL.includes('/')) {
        const pagePath = (win.location && win.location.pathname) ? win.location.pathname : '';
        resolvedSourceURL = origin ? `${origin}${pagePath}#inline` : `${pagePath}#inline`;
      }

      const rawContent = (script.textContent || '').replace(/^\n+/, '').replace(/\n*\/\/# sourceURL=[^\n]+$/, '');
      const pad = lineAttr > 1 ? '\n'.repeat(lineAttr - 1) : '';

      if (isModule) {
        const s = document.createElement('script');
        Array.from(script.attributes || []).forEach(attr => { if (attr.name !== 'type') s.setAttribute(attr.name, attr.value); });
        if (!s.nonce) {
          const pageNonce = document.querySelector('meta[property="csp-nonce"]')?.content || document.querySelector('meta[name="csp-nonce"]')?.content;
          if (pageNonce) s.setAttribute('nonce', pageNonce);
        }
        s.setAttribute('type', 'module');
        const wantsScope = typeof script.hasAttribute === 'function' && script.hasAttribute('d-spa-scope');
        if (wantsScope) {
          const scopeToken = Math.random().toString(36).substring(2, 10);
          pendingModuleScopes.set(scopeToken, scope);
          if (typeof s.addEventListener === 'function') {
            s.addEventListener('error', () => pendingModuleScopes.delete(scopeToken), { once: true });
          }
          const preamble = `const _claim=new CustomEvent('d-spa:claim-scope',{detail:{token:'${scopeToken}',scope:null}});window.dispatchEvent(_claim);const dSPA_SCOPE=_claim.detail.scope;const {setTimeout,setInterval,clearTimeout,clearInterval,requestAnimationFrame,cancelAnimationFrame,fetch,listen,listenAll,unlisten,unlistenAll,nextFrame,sleep,Socket}=dSPA_SCOPE;`;
          const modPad = lineAttr > 2 ? '\n'.repeat(lineAttr - 2) : '';
          s.textContent = `${preamble}\n${modPad}${rawContent}\n//# sourceURL=${resolvedSourceURL}`;
        } else {
          s.textContent = `${pad}${rawContent}\n//# sourceURL=${resolvedSourceURL}`;
        }
        document.body.appendChild(s);
        if (typeof s.remove === 'function') s.remove();
        if (script !== el && typeof script.remove === 'function') script.remove();
        return;
      }

      const scopedArgs = [
        'dSPA_SCOPE',
        'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval',
        'requestAnimationFrame', 'cancelAnimationFrame', 'fetch',
        'listen', 'listenAll', 'unlisten', 'unlistenAll',
        'nextFrame', 'sleep', 'Socket', 'dSPA'
      ];
      const argVals = [
        scope,
        scope.setTimeout, scope.setInterval, scope.clearTimeout, scope.clearInterval,
        scope.requestAnimationFrame, scope.cancelAnimationFrame, scope.fetch,
        scope.listen, scope.listenAll, scope.unlisten, scope.unlistenAll,
        scope.nextFrame, scope.sleep, scope.Socket, win.dSPA
      ];

      try {
        const fn = new Function(...scopedArgs, `${pad}${rawContent}\n//# sourceURL=${resolvedSourceURL}`);
        fn.apply(win, argVals);
      } catch (err) {
        cleanRuntimeStack(err);
        if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.error(err);
      }
      if (script !== el && typeof script.remove === 'function') script.remove();
    }

    async function executeScripts(el, originUrl) {
      if (!el) return;
      const rawScripts = el.tagName === 'SCRIPT' ? [el] : Array.from(el.querySelectorAll('script'));
      const hasExecutableScript = rawScripts.some((s) => {
        if (typeof s.hasAttribute === 'function' && s.hasAttribute('d-spa-ignore')) return false;
        if (executedScripts.has(s)) return false;
        try {
          const rawType = String((typeof s.getAttribute === 'function' ? s.getAttribute('type') : null) || '').toLowerCase();
          return !rawType || rawType === 'text/javascript' || rawType === 'application/javascript' || rawType === 'module' || rawType === 'text/dspa';
        } catch {
          return true;
        }
      });
      // script bearing inserts pre-create explicit container scopes so each boundary keeps its own cleanup lifetime, script free inserts mint none
      if (hasExecutableScript && el.tagName !== 'SCRIPT') {
        const rootContainer = findNearestScopeContainer(el, el);
        if (rootContainer && rootContainer !== document.body && rootContainer !== document.documentElement) {
          getOrCreateScope(rootContainer, originUrl);
        }
        if (typeof el.querySelectorAll === 'function') {
          const nested = el.querySelectorAll('[data-scope], [d-spa-container], [d-spa-target]');
          if (nested && nested.length) {
            nested.forEach(child => {
              if (child !== document.body && child !== document.documentElement) {
                getOrCreateScope(child, originUrl);
              }
            });
          }
        }
      }
      for (const s of rawScripts) {
        if (typeof s.hasAttribute === 'function' && s.hasAttribute('d-spa-ignore')) continue;
        if (executedScripts.has(s)) continue;
        executedScripts.add(s);

        const descriptor = {
          src: (typeof s.getAttribute === 'function' ? s.getAttribute('src') : null) || s.src,
          type: (typeof s.getAttribute === 'function' ? s.getAttribute('type') : null) || s.type || '',
          textContent: s.textContent,
          attributes: Array.from(s.attributes || []).map(a => ({ name: a.name, value: a.value })),
          hasAttribute: (n) => typeof s.hasAttribute === 'function' ? s.hasAttribute(n) : false,
          getAttribute: (n) => typeof s.getAttribute === 'function' ? s.getAttribute(n) : null
        };

        const targetContainer = findNearestScopeContainer(s, el);

        if (s !== el && typeof s.remove === 'function') s.remove();

        try {
          const rawType = String(descriptor.getAttribute('type') || '').toLowerCase();
          const isJsScript = !rawType || rawType === 'text/javascript' || rawType === 'application/javascript' || rawType === 'module' || rawType === 'text/dspa';
          // scopes follow executable scripts only so script free morph inserts mint no scopes that later replacements immediately clear
          const scope = isJsScript ? getOrCreateScope(targetContainer, originUrl) : initialScope;
          if (descriptor.src) {
            const baseUrl = new URL(originUrl || win.location.href, win.location.href);
            const absolute = new URL(descriptor.src, baseUrl).toString();
            await executeExternalScript(descriptor, absolute, targetContainer, scope);
          } else {
            const randomId = Math.random().toString(36).substring(2, 10);
            executeInlineScript(descriptor, randomId, targetContainer, scope);
          }
        } catch (err) {
          cleanRuntimeStack(err);
          if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.error(err);
        }
      }
    }

    function parseList(v, fallback = null) {
      if (!v) return fallback;
      if (Array.isArray(v)) return v;
      return v.split(',').map(s => s.trim()).filter(Boolean);
    }

    function mapSrcToDest(srcs, dests) {
      const pairs = [];
      if (srcs.length === dests.length) {
        for (let i = 0; i < srcs.length; i++) pairs.push({ src: srcs[i], dest: dests[i] });
      } else {
        for (let s of srcs) pairs.push({ src: s, dest: dests[0] });
      }
      return pairs;
    }

    function getTransitionDuration(el) {
      if (!el || typeof win.getComputedStyle !== 'function') return 0;
      const style = win.getComputedStyle(el);
      if (!style) return 0;
      const durations = (style.transitionDuration || '0s').split(',');
      const delays = (style.transitionDelay || '0s').split(',');
      let max = 0;
      for (let i = 0; i < durations.length; i++) {
        const d = durations[i].trim();
        const delStr = (delays[i] || '0s').trim();
        const dur = (parseFloat(d) || 0) * (d.includes('ms') ? 1 : 1000);
        const del = (parseFloat(delStr) || 0) * (delStr.includes('ms') ? 1 : 1000);
        max = Math.max(max, dur + del);
      }
      return isFinite(max) ? max : 0;
    }

    function waitTransition(el) {
      if (!el) return Promise.resolve();
      const t = getTransitionDuration(el);
      if (t <= 0 || t > 1000) return Promise.resolve();
      return new Promise(resolve => {
        const timer = win.setTimeout(resolve, t + 50);
        const onEnd = () => { win.clearTimeout(timer); resolve(); };
        el.addEventListener('transitionend', onEnd, { once: true });
        el.addEventListener('transitioncancel', onEnd, { once: true });
      });
    }

    function normalizeNavPath(p) {
      if (!p) return '/';
      try {
        if (p.includes('://') || p.startsWith('//')) {
          p = new URL(p, win.location.href).pathname;
        }
      } catch (e) { }
      p = p.split('?')[0].split('#')[0].trim();
      if (!p.startsWith('/')) p = '/' + p;
      p = p.replace(/\/+/g, '/');
      if (p.length > 1 && p.endsWith('/')) {
        p = p.slice(0, -1);
      }
      return p || '/';
    }

    function updateNavActive(forcedPath) {
      const currentPath = normalizeNavPath(forcedPath || win.location.pathname);
      const nodes = document.querySelectorAll('[d-nav-active]');
      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        const rawUrl = el.getAttribute('d-nav-url') || el.getAttribute('href');
        if (!rawUrl) continue;
        let classes = navClassCache.get(el);
        if (!classes) {
          classes = el.getAttribute('d-nav-active').split(/\s+/).filter(Boolean);
          navClassCache.set(el, classes);
        }
        const targetPath = normalizeNavPath(rawUrl);
        const exact = el.hasAttribute('d-nav-exact');
        const match = exact
          ? currentPath === targetPath
          : (targetPath === '/' ? currentPath === '/' : (currentPath === targetPath || currentPath.startsWith(targetPath + '/')));
        if (match) el.classList.add(...classes);
        else el.classList.remove(...classes);
      }
    }

    function hasTransitionHooks(t) {
      if (!t || typeof t !== 'object') return false;
      return typeof t.beforeSwap === 'function'
        || typeof t.beforeSwapTarget === 'function'
        || typeof t.afterSwap === 'function'
        || typeof t.afterSwapTarget === 'function';
    }

    const savedScrollPositions = new Map();

    function scrollKeyFor(url) {
      return normalizeUrlPath(url || win.location.href);
    }

    function scrollOverflowAllows(el, axis) {
      if (!el || el.nodeType !== 1 || typeof win.getComputedStyle !== 'function') return false;
      let style = null;
      try {
        style = win.getComputedStyle(el);
      } catch (e) {
        return false;
      }
      if (!style) return false;
      const overflow = axis === 'y' ? style.overflowY : style.overflowX;
      if (overflow !== 'auto' && overflow !== 'scroll' && overflow !== 'overlay') return false;
      return axis === 'y'
        ? (el.scrollHeight || 0) > (el.clientHeight || 0)
        : (el.scrollWidth || 0) > (el.clientWidth || 0);
    }

    function eachScrollChain(dest, cb) {
      let el = null;
      try {
        el = document.querySelector(dest);
      } catch (e) {
        return;
      }
      while (el && el.nodeType === 1) {
        cb(el);
        if (el === document.body) break;
        el = el.parentElement || el.parentNode;
      }
    }

    function scrollContainerKey(el) {
      if (el.id) return `id:${el.id}`;
      // a container outlives the swap that replaces its children so its structural path is the only identity left when it has no id
      const parts = [];
      let node = el;
      while (node && node !== document.body && node.parentElement) {
        const siblings = node.parentElement.children || [];
        let index = 0;
        for (let i = 0; i < siblings.length; i++) {
          if (siblings[i] === node) { index = i; break; }
        }
        parts.unshift(`${node.tagName ? node.tagName.toLowerCase() : 'node'}:${index}`);
        node = node.parentElement;
      }
      return `path:${parts.join('>')}`;
    }

    function resolveScrollContainer(key) {
      if (key.indexOf('id:') === 0) {
        const id = key.slice(3);
        if (typeof document.getElementById === 'function') return document.getElementById(id);
        try {
          return document.querySelector(`[id="${escapeSelector(id)}"]`);
        } catch (e) {
          return null;
        }
      }
      if (key.indexOf('path:') !== 0) return null;
      const parts = key.slice(5).split('>').filter(Boolean);
      let node = document.body;
      for (let i = 0; i < parts.length; i++) {
        const sep = parts[i].lastIndexOf(':');
        const tag = parts[i].slice(0, sep);
        const index = parseInt(parts[i].slice(sep + 1), 10);
        const next = ((node && node.children) || [])[index];
        if (!next) return null;
        if (tag && next.tagName && next.tagName.toLowerCase() !== tag) return null;
        node = next;
      }
      return node;
    }

    function applyScrollPosition(el, top, left) {
      if (!el || (top === undefined && left === undefined)) return;
      // css scroll-behavior smooth animates programmatic scrolls so swaps force instant
      if (typeof el.scrollTo === 'function') {
        el.scrollTo({
          top: top === undefined ? el.scrollTop : top,
          left: left === undefined ? el.scrollLeft : left,
          behavior: 'instant'
        });
        return;
      }
      if (top !== undefined) el.scrollTop = top;
      if (left !== undefined) el.scrollLeft = left;
    }

    function captureScrollPositions(dests) {
      const snapshot = {
        x: typeof win.scrollX === 'number' ? win.scrollX : 0,
        y: typeof win.scrollY === 'number' ? win.scrollY : 0,
        containers: []
      };
      for (let i = 0; i < dests.length; i++) {
        eachScrollChain(dests[i], el => {
          const entry = { key: scrollContainerKey(el) };
          if (scrollOverflowAllows(el, 'y')) entry.top = el.scrollTop || 0;
          if (scrollOverflowAllows(el, 'x')) entry.left = el.scrollLeft || 0;
          if (entry.top !== undefined || entry.left !== undefined) snapshot.containers.push(entry);
        });
      }
      return snapshot;
    }

    function resetScrollChain(dests) {
      if (typeof win.scrollTo === 'function') win.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      for (let i = 0; i < dests.length; i++) {
        eachScrollChain(dests[i], el => {
          applyScrollPosition(
            el,
            scrollOverflowAllows(el, 'y') ? 0 : undefined,
            scrollOverflowAllows(el, 'x') ? 0 : undefined
          );
        });
      }
    }

    function applyScrollPositions(dests, snapshot) {
      if (!snapshot) {
        resetScrollChain(dests);
        return;
      }
      if (typeof win.scrollTo === 'function') win.scrollTo({ top: snapshot.y || 0, left: snapshot.x || 0, behavior: 'instant' });
      const containers = snapshot.containers || [];
      for (let i = 0; i < containers.length; i++) {
        const el = resolveScrollContainer(containers[i].key);
        if (!el) continue;
        applyScrollPosition(el, containers[i].top, containers[i].left);
      }
    }

    async function doSwap(doc, url, opts = {}) {
      const start = Date.now();
      const isolated = Boolean(opts.raw || opts.isolated);
      const swapId = isolated ? null : ++currentSwap;

      const shouldResolveTargets = opts.resolveTargets !== undefined ? Boolean(opts.resolveTargets) : (opts.targets == null);
      const rawTargets = parseList(opts.targets, getDefaultTargets());
      const resolvedTargets = shouldResolveTargets ? resolveTargets(rawTargets, doc) : rawTargets;
      const rawSrcTargets = parseList(opts.srcTargets, rawTargets);
      const resolvedSrcTargets = shouldResolveTargets && rawSrcTargets.length === rawTargets.length && resolvedTargets.length === 1
        ? [rawSrcTargets[rawTargets.indexOf(resolvedTargets[0])]]
        : (shouldResolveTargets ? resolveTargets(rawSrcTargets, doc) : rawSrcTargets);

      const mode = opts.mode || DEFAULT_MODE;
      const selectors = mapSrcToDest(resolvedSrcTargets, resolvedTargets);
      const scrollDests = selectors.map(({ dest }) => dest);

      if (!opts.raw) {
        savedScrollPositions.set(scrollKeyFor(opts.scrollOutKey || win.location.href), captureScrollPositions(scrollDests));
      }

      if (!opts.raw) {
        const title = doc.querySelector('title');
        if (title) document.title = title.innerText;

        ['csrf-token', 'shield-challenge'].forEach(name => {
          const oldM = document.querySelector(`meta[name="${name}"]`);
          const newM = doc.querySelector(`meta[name="${name}"]`);
          if (oldM && newM) {
            oldM.content = newM.content;
            if (newM.attributes) {
              Array.from(newM.attributes).forEach(attr => {
                if (attr.name.startsWith('data-')) oldM.setAttribute(attr.name, attr.value);
              });
            }
          } else if (!oldM && newM) {
            document.head.appendChild(newM.cloneNode(true));
          } else if (oldM && !newM) {
            oldM.remove();
          }
          if (name === 'csrf-token' && newM && newM.content) {
            const csrfInputs = document.querySelectorAll('input[name="_csrf"]');
            for (let i = 0; i < csrfInputs.length; i++) {
              csrfInputs[i].value = newM.content;
            }
          }
        });
      }

      const hooks = opts.raw ? {} : (opts.transitions || win.dSPA.transitions || {});
      const preHooked = Array.isArray(opts.preHookedTargets) ? new Set(opts.preHookedTargets) : null;
      const hookSelectors = preHooked
        ? selectors.filter(({ dest }) => !preHooked.has(dest))
        : selectors;

      if (!opts.raw && !opts.skipBeforeSwap && hookSelectors.length > 0) {
        if (typeof hooks.beforeSwapTarget === 'function') {
          await Promise.all(hookSelectors.map(({ dest }) => {
            const node = document.querySelector(dest);
            return node ? hooks.beforeSwapTarget(node, { url, link: opts.link, dest, mode }) : null;
          }));
        }
        if (typeof hooks.beforeSwap === 'function') {
          const rootDest = hookSelectors[0]?.dest;
          const rootNode = document.querySelector(rootDest);
          if (rootNode) await hooks.beforeSwap(rootNode, { url, link: opts.link, targets: hookSelectors.map(s => s.dest), mode });
        }
      }

      if (!opts.raw && !opts.skipWaitTransition && hookSelectors.length > 0 && !hasTransitionHooks(opts.transitions) && !hasTransitionHooks(win.dSPA.transitions)) {
        await Promise.all(hookSelectors.map(({ dest }) => {
          const node = document.querySelector(dest);
          return node ? waitTransition(node) : null;
        }));
      }

      if (!isolated && swapId !== currentSwap) return;

      const swappedResults = [];

      for (const { src, dest } of selectors) {
        if (!isolated && swapId !== currentSwap) return;
        const oldNode = document.querySelector(dest);
        const newNode = doc.querySelector(src);
        if (!oldNode || !newNode) continue;

        const imported = safeImport(newNode);
        if (!imported) {
          if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.error('[spa] swap aborted: cannot import target node');
          continue;
        }

        const isBodySwap = oldNode === document.body || dest === 'body';
        const keptElements = isBodySwap ? getKeepElements(oldNode) : [];

        if (mode !== 'append' && mode !== 'prepend') {
          win.dSPA.cleanupDeep(oldNode);
        }

        let activeNode = oldNode;
        if (mode === 'outer') {
          oldNode.replaceWith(imported);
          activeNode = imported;
        } else if (mode === 'append') {
          oldNode.appendChild(imported);
          activeNode = imported;
        } else if (mode === 'prepend') {
          oldNode.insertBefore(imported, oldNode.firstChild);
          activeNode = imported;
        } else {
          oldNode.replaceChildren();
          if (imported.tagName !== 'SCRIPT') {
            while (imported.firstChild) oldNode.appendChild(imported.firstChild);
          }
        }

        if (keptElements.length > 0) {
          keptElements.forEach(k => {
            if (!document.body.contains(k)) document.body.appendChild(k);
          });
        }

        await executeScripts(activeNode, url);

        initInsertedNode(activeNode);

        swappedResults.push({ activeNode, dest, src });
      }

      if (!isolated && swapId !== currentSwap) return;

      if (!opts.raw && !opts.preserveScroll) {
        let scrolled = false;
        try {
          const parsedUrl = new URL(url, win.location.href);
          if (parsedUrl.hash) {
            scrolled = scrollToHash(parsedUrl, false, false);
          }
        } catch (e) { }
        if (!scrolled) {
          if (opts.restoreScroll) applyScrollPositions(scrollDests, opts.restoreScroll);
          else resetScrollChain(scrollDests);
        }
      }

      if (!opts.raw && typeof hooks.afterSwapTarget === 'function') {
        await Promise.all(swappedResults.map(({ activeNode, dest, src }) => {
          return hooks.afterSwapTarget(activeNode, { url, link: opts.link, dest, src, mode });
        }));
      }

      if (!opts.raw && typeof hooks.afterSwap === 'function' && swappedResults.length > 0) {
        await hooks.afterSwap(swappedResults[0].activeNode, { url, link: opts.link, targets: resolvedTargets, mode });
      }

      if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) {
        scopes.forEach(s => {
          if (s.aborted) return;
          s.age++;
          if (s.name !== 'initial' && s.age > 5) {
            if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.warn(`[spa] potential leak: scope ${s.id} (${s.name}) has survived ${s.age} navigations`);
          }
          const isNodeConnected = s.targetNode && (s.targetNode.isConnected !== undefined ? s.targetNode.isConnected : (typeof document.contains === 'function' ? document.contains(s.targetNode) : true));
          if (s.name !== 'initial' && (!isNodeConnected || nodeScopes.get(s.targetNode) !== s)) {
            if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.warn(`[spa] orphan scope: scope ${s.id} (${s.name}) is no longer linked to any DOM node`);
          }
        });

        if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.log(`[spa] swap complete in ${Date.now() - start}ms\nactive scopes: ${scopes.size}`);
      }

      if (!opts.raw) {
        try {
          const p = new URL(url, win.location.href).pathname;
          updateNavActive(p);
        } catch (e) {
          updateNavActive();
        }

        try {
          win.dispatchEvent(new CustomEvent('dspa:navigated', { detail: { url } }));
        } catch (e) { }
      }
    }

    let currentNavId = 0;
    let currentNavAbort = null;
    let inFlightNav = null;

    function normalizeUrlPath(url) {
      if (!url) return '';
      try {
        const base = (win.location && win.location.href) ? win.location.href : 'http://localhost';
        const u = new URL(url, base);
        const cleanPath = u.pathname.replace(/\/+$/, '') || '/';
        return `${u.origin}${cleanPath}${u.search}`;
      } catch (e) {
        return String(url).split('#')[0].replace(/\/$/, '');
      }
    }

    function pushHistoryState(url) {
      win.history.pushState({ dspa: true, url, path: url }, '', url);
      lastDspaPath = new URL(url, win.location.href).href;
    }

    function scrollToHash(targetUrl, addToHistory = true, smooth = true) {
      if (!targetUrl || !targetUrl.hash) return false;
      const hashVal = targetUrl.hash.slice(1);
      let hashTarget = null;
      try {
        hashTarget = document.querySelector(targetUrl.hash);
      } catch (e) { }
      if (!hashTarget) {
        try {
          const safeId = escapeSelector(hashVal);
          hashTarget = document.querySelector(`[id="${safeId}"], [name="${safeId}"]`);
        } catch (e) { }
      }
      let scrolled = false;
      if (hashTarget && typeof hashTarget.scrollIntoView === 'function') {
        if (smooth) hashTarget.scrollIntoView({ behavior: 'smooth' });
        else hashTarget.scrollIntoView();
        scrolled = true;
      }
      if (addToHistory && typeof win.history?.pushState === 'function') {
        try {
          pushHistoryState(targetUrl.href);
        } catch (e) { }
      }
      return scrolled;
    }

    async function fetchAndNavigate(url, opts = {}) {
      const { addToHistory = true } = opts;
      let targetUrl;
      try {
        targetUrl = new URL(url, win.location.href);
      } catch (e) {
        win.location.href = url;
        return;
      }

      const normalizedTarget = normalizeUrlPath(targetUrl.href);
      const isSamePage = normalizedTarget === normalizeUrlPath(win.location.href);

      if (!opts.isPopState && isSamePage) {
        if (targetUrl.hash) {
          scrollToHash(targetUrl, addToHistory);
        }
        return;
      }

      if (!opts.isPopState && inFlightNav && inFlightNav.url === normalizedTarget) {
        return inFlightNav.promise;
      }

      if (currentNavAbort) {
        currentNavAbort.abort();
        currentNavAbort = null;
      }

      const navId = ++currentNavId;
      ++currentSwap;
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      currentNavAbort = controller;

      const navPromise = runNavigation(url, opts, navId, controller, normalizedTarget, addToHistory);
      inFlightNav = { url: normalizedTarget, promise: navPromise };
      return navPromise;
    }

    async function runNavigation(url, opts, navId, controller, normalizedTarget, addToHistory) {
      try {
        if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.log(`[spa] loading: ${url}`);
        const shouldResolveTargets = opts.resolveTargets !== undefined ? Boolean(opts.resolveTargets) : (opts.targets == null);
        const rawTargets = parseList(opts.targets, getDefaultTargets());
        const rawSrcTargets = parseList(opts.srcTargets, rawTargets);
        const hookTargets = shouldResolveTargets ? resolveTargets(rawTargets) : rawTargets;

        const headers = { 'X-Requested-With': 'dSPAHttpRequest' };
        const csrfMeta = document.querySelector('meta[name="csrf-token"]');
        if (csrfMeta) headers['X-CSRF-TOKEN'] = csrfMeta.content;

        const fetchOpts = { headers, credentials: 'same-origin' };
        if (controller) fetchOpts.signal = controller.signal;
        const fetchPromise = win.fetch(url, fetchOpts);

        const hooks = opts.transitions || win.dSPA.transitions || {};
        const skipWaitTransition = opts.skipWaitTransition !== undefined
          ? opts.skipWaitTransition
          : (hasTransitionHooks(opts.transitions) || hasTransitionHooks(win.dSPA.transitions));

        const transitionPromises = [];
        if (typeof hooks.beforeSwapTarget === 'function') {
          transitionPromises.push(Promise.all(hookTargets.map(dest => {
            const node = document.querySelector(dest);
            return node ? hooks.beforeSwapTarget(node, { url, link: opts.link, dest, mode: opts.mode || DEFAULT_MODE }) : null;
          })));
        }
        if (typeof hooks.beforeSwap === 'function') {
          const rootNode = document.querySelector(hookTargets[0]);
          if (rootNode) transitionPromises.push(hooks.beforeSwap(rootNode, { url, link: opts.link, targets: hookTargets, mode: opts.mode || DEFAULT_MODE }));
        }
        if (!skipWaitTransition) {
          transitionPromises.push(Promise.all(hookTargets.map(dest => {
            const node = document.querySelector(dest);
            return node ? waitTransition(node) : null;
          })));
        }

        const [res] = await Promise.all([fetchPromise, Promise.all(transitionPromises)]);
        if (navId !== currentNavId) return;

        if (res.headers && typeof res.headers.get === 'function' && res.headers.get('X-Redirect-Force')) {
          const data = await res.json();
          if (navId !== currentNavId) return;
          if (data.redirect) { win.location.href = data.redirect; return; }
        }

        if (!res.ok) {
          if (res.status >= 500) {
            const html = await res.text();
            if (navId !== currentNavId) return;
            if (typeof win.dSPA?.onServerError === 'function' && win.dSPA.onServerError(html, url, opts)) {
              return;
            }
            pushHistoryState(url);
            // last resort server error page replacement tears down the document without SPA cleanup so scopes and listeners are orphaned by design
            win.document.open();
            win.document.write(html);
            win.document.close();
            return;
          }
          if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.warn(`[spa] fetch failed: ${res.status}`);
          throw new Error(`fetch failed: ${res.status}`);
        }

        const html = await res.text();
        if (navId !== currentNavId) return;

        const doc = new DOMParser().parseFromString(html, 'text/html');
        if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.log('[spa] fetch done');

        const finalUrl = res.url || url;
        await doSwap(doc, finalUrl, Object.assign({}, opts, {
          targets: rawTargets,
          srcTargets: rawSrcTargets,
          resolveTargets: shouldResolveTargets,
          preHookedTargets: hookTargets
        }));
        if (navId !== currentNavId) return;

        if (addToHistory) {
          try {
            pushHistoryState(finalUrl);
          } catch (e) {
            win.location.href = finalUrl;
          }
        }
      } catch (err) {
        if (navId !== currentNavId || (err && (err.name === 'AbortError' || err.message === 'The user aborted a request.'))) {
          return;
        }
        cleanRuntimeStack(err);
        if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.error(err);
        win.location.href = url;
      } finally {
        if (navId === currentNavId) {
          inFlightNav = null;
          currentNavAbort = null;
        }
      }
    }

    const handledLinkEvents = typeof WeakSet !== 'undefined' ? new WeakSet() : null;

    function handleLinkClick(el, e, { requireDLinkAttr = false } = {}) {
      if (e) {
        if (e.defaultPrevented) return;
        if (handledLinkEvents) {
          if (handledLinkEvents.has(e)) return;
          handledLinkEvents.add(e);
        }
      }
      const href = el.getAttribute('href') || (typeof el.href === 'string' ? el.href : '');
      const trimmedHref = href.trim();
      const isAnchor = el.tagName === 'A';
      if (trimmedHref && !isSafeHref(trimmedHref)) {
        e?.preventDefault?.();
        return;
      }
      if (requireDLinkAttr && !el.hasAttribute('d-link')) return;
      if (!isSafeHref(trimmedHref)) {
        e?.preventDefault?.();
        return;
      }
      if (e?.metaKey || e?.ctrlKey || e?.shiftKey || e?.altKey) {
        if (!isAnchor && (e.metaKey || e.ctrlKey) && typeof win.open === 'function') {
          win.open(href, '_blank', 'noopener');
        }
        return;
      }
      if (el.getAttribute('target') === '_blank') {
        if (!isAnchor && typeof win.open === 'function') {
          win.open(href, '_blank', 'noopener');
        }
        return;
      }
      if (trimmedHref.startsWith('#')) {
        if (!isAnchor) {
          try {
            const hashUrl = new URL(href, win.location.href);
            if (!scrollToHash(hashUrl, true)) win.location.hash = trimmedHref;
          } catch {
            win.location.hash = trimmedHref;
          }
        }
        return;
      }
      if (/^(mailto|tel):/i.test(trimmedHref)) {
        if (!isAnchor) win.location.href = href;
        return;
      }
      if (el.fullReload === true || el.hasAttribute('d-full-reload')) {
        if (!isAnchor) win.location.href = href;
        return;
      }

      try {
        const url = new URL(href, win.location.href);
        if (url.origin !== win.location.origin) {
          if (!isAnchor) win.location.href = href;
          return;
        }

        if (url.hash && normalizeUrlPath(url.href) === normalizeUrlPath(win.location.href)) {
          e?.preventDefault?.();
          scrollToHash(url, true);
          return;
        }
      } catch (err) {
        if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.warn('[spa] invalid URL in link', href);
        return;
      }

      e?.preventDefault?.();
      const targetAttr = el.getAttribute('target') || el.target || '';
      const srcAttr = el.getAttribute('src') || el.src || '';
      const modeAttr = el.getAttribute('mode') || el.mode || '';
      const preserveScroll = el.preserveScroll === true || el.hasAttribute('preserve-scroll');
      const hasTargetAttr = Boolean(targetAttr.trim());
      const targets = hasTargetAttr ? parseList(targetAttr) : getDefaultTargets();
      const srcTargets = parseList(srcAttr || null, targets);
      fetchAndNavigate(href, {
        link: el,
        targets,
        srcTargets,
        resolveTargets: !hasTargetAttr,
        mode: modeAttr || DEFAULT_MODE,
        preserveScroll
      }).catch(() => (win.location.href = href));
    }

    win.dSPA.debug = typeof __DF_DEBUG__ !== 'undefined' ? __DF_DEBUG__ : false;
    win.dSPA.navigate = function (url, opts = {}) { return fetchAndNavigate(url, Object.assign({ addToHistory: true }, opts)); };
    win.dSPA.executeScripts = executeScripts;
    win.dSPA.swap = doSwap;
    win.dSPA.createScope = createScope;
    win.dSPA.getDefaultTargets = getDefaultTargets;
    win.dSPA.pushHistory = pushHistoryState;
    win.dSPA.markSubmitSuccess = () => { lastSubmitSuccess = Date.now(); };
    win.dSPA.follow = handleLinkClick;

    document.addEventListener('click', (e) => {
      const link = e.target?.closest?.('a, d-link');
      if (link) handleLinkClick(link, e, { requireDLinkAttr: link.tagName === 'A' });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' || e.keyCode === 8) {
        const target = e.target;
        const tagName = target.tagName;

        const isTextInput = (tagName === 'INPUT' && !['radio', 'checkbox', 'submit', 'button', 'reset', 'file', 'image'].includes(target.type)) || tagName === 'TEXTAREA';
        const isEditable = isTextInput || target.isContentEditable;
        const isDisabled = target.readOnly || target.disabled;

        if (!isEditable || isDisabled) {
          e.preventDefault();
        }
      }
    });

    let lastDspaPath = win.location.href;
    win.addEventListener('popstate', () => {
      const cur = win.location.href;
      const state = (typeof win.history?.state === 'object' && win.history.state) || {};
      const prev = lastDspaPath || null;
      lastDspaPath = cur;
      if (typeof win.history?.replaceState === 'function') {
        try { win.history.replaceState(Object.assign({}, state, { path: cur }), '', cur); } catch (e) { }
      }
      if (prev && normalizeUrlPath(cur) === normalizeUrlPath(prev)) {
        try {
          const u = new URL(cur, win.location.href);
          if (u.hash) scrollToHash(u, false);
        } catch (e) { }
        return;
      }
      const restoreScroll = savedScrollPositions.get(scrollKeyFor(cur)) || null;
      fetchAndNavigate(cur, { addToHistory: false, isPopState: true, scrollOutKey: prev, restoreScroll }).catch(() => win.location.reload());
    });

    function calcWireHash(html) {
      let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
      for (let i = 0, ch; i < html.length; i++) {
        ch = html.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 2654435761);
        h2 = Math.imul(h2 ^ ch, 1597334677);
      }
      h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
      h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
      return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
    }

    function resolveWireNode(parsedDoc, targetNode, selector) {
      const newNode = parsedDoc.querySelector(selector);
      if (newNode) return newNode;
      const first = parsedDoc.body.firstElementChild;
      if (parsedDoc.body.children.length === 1 && first.tagName === targetNode.tagName && (!first.id || first.id === targetNode.id)) {
        return first;
      }
      return null;
    }

    function initInsertedNode(node) {
      if (!node) return;
      if (win.dComponent && typeof win.dComponent.sanitizeLinks === 'function') {
        win.dComponent.sanitizeLinks(node);
      }
      if (win.dSPA && typeof win.dSPA.initializeWireEvents === 'function') {
        win.dSPA.initializeWireEvents(node);
      }
      if (win.dSPA && typeof win.dSPA.initializeLiveModels === 'function') {
        win.dSPA.initializeLiveModels(node);
      }
      if (win.dSPA && typeof win.dSPA.initPerformanceOptimizer === 'function') {
        win.dSPA.initPerformanceOptimizer(node);
      }
    }

    function renderWireTarget(target, html) {
      const targetNode = document.querySelector(target);
      if (!targetNode) return;
      const payloadHash = calcWireHash(html);
      if (wireLastHash.get(targetNode) === payloadHash) return;

      const parsedDoc = new DOMParser().parseFromString(html, 'text/html');
      const newNode = resolveWireNode(parsedDoc, targetNode, target);
      if (!newNode) {
        if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.error('[spa] target element not found in rendered output:', target);
        return;
      }
      const appliedNode = morph(targetNode, newNode);
      const liveNode = appliedNode || targetNode;
      if (appliedNode) wireLastHash.set(liveNode, payloadHash);
      initInsertedNode(liveNode);
    }

    function applySocketCookies(cookies) {
      if (!Array.isArray(cookies)) return;
      cookies.forEach(c => {
        let cookieStr = c.name + '=' + encodeURIComponent(c.value);
        if (!c.options) {
          document.cookie = cookieStr;
          return;
        }
        if (c.options.expires) cookieStr += '; expires=' + new Date(c.options.expires).toUTCString();
        if (c.options.path) cookieStr += '; path=' + c.options.path;
        if (c.options.domain) cookieStr += '; domain=' + c.options.domain;
        if (c.options.sameSite) cookieStr += '; samesite=' + c.options.sameSite;
        if (c.options.secure) cookieStr += '; secure';
        document.cookie = cookieStr;
      });
    }

    let socketQueue = [];
    const SOCKET_QUEUE_MAX = 100;
    let socketConnecting = null;
    let socketReconnectTimer = null;
    let socketReconnectDelay = 500;

    function scheduleSocketReconnect(url = '/ws') {
      if (socketReconnectTimer) return;
      socketReconnectTimer = setTimeout(() => {
        socketReconnectTimer = null;
        socketReconnectDelay = Math.min(socketReconnectDelay * 1.5, 5000);
        win.Socket.connect(url).catch(() => { });
      }, socketReconnectDelay);
    }

    win.Socket = {
      ws: null,
      events: {},

      connect(url = '/ws') {
        if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
          return socketConnecting || Promise.resolve();
        }

        const loc = win.location;
        const wsUri = (loc.protocol === 'https:' ? 'wss:' : 'ws:') + '//' + loc.host + url;
        try {
          this.ws = new WebSocket(wsUri);
        } catch (err) {
          scheduleSocketReconnect(url);
          return Promise.reject(err);
        }

        this.ws.onmessage = (e) => {
          try {
            const data = JSON.parse(e.data);
            if (data.cookies) applySocketCookies(data.cookies);
            if (data.event === 'redirect') win.location.href = data.url;
            else if (data.event === 'error') {
              if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.error('[socket] error:', data.message);
            }
            else if (data.event === 'd-wire:render') {
              renderWireTarget(data.target, data.html);
            }
            else if (data.event === 'd-sync:state') {
              const targetNode = document.querySelector(data.target);
              if (targetNode && typeof targetNode.setState === 'function') {
                targetNode.setState(data.state);
              }
            }
            else if (data.handlerEvent && this.events[data.handlerEvent]) {
              this.events[data.handlerEvent].forEach(cb => cb(data));
            } else if (data.event && this.events[data.event]) {
              this.events[data.event].forEach(cb => cb(data.data));
            }
          } catch (err) { }
        };

        socketConnecting = new Promise((resolve, reject) => {
          this.ws.onopen = () => {
            socketReconnectDelay = 500;
            socketConnecting = null;
            if (socketQueue.length > 0) {
              const pending = socketQueue.slice();
              socketQueue.length = 0;
              pending.forEach(item => this.emit(item.event, item.data, item.target));
            }
            if (win.dSPA && typeof win.dSPA.initializeLiveModels === 'function') {
              win.dSPA.initializeLiveModels();
            }
            resolve();
          };
          this.ws.onclose = () => {
            socketConnecting = null;
            scheduleSocketReconnect(url);
          };
          this.ws.onerror = (err) => {
            socketConnecting = null;
            reject(err);
          };
        });

        return socketConnecting;
      },

      emit(event, data = {}, target = null) {
        const isOpen = this.ws && this.ws.readyState === 1;
        if (!isOpen) {
          const queued = socketQueue.find(item => item.event === event && item.target === target);
          if (queued) {
            queued.data = data;
          } else {
            socketQueue.push({ event, data, target });
            while (socketQueue.length > SOCKET_QUEUE_MAX) socketQueue.shift();
          }
          if (!this.ws || this.ws.readyState >= 2) {
            this.connect().catch(() => { });
          }
          return;
        }
        const payload = { event, data };
        if (target) payload.target = target;
        this.ws.send(JSON.stringify(payload));
      },

      on(event, callback) {
        if (!this.events[event]) this.events[event] = [];
        this.events[event].push(callback);
        if (typeof document !== 'undefined' && document.currentScript) {
          const container = findNearestScopeContainer(document.currentScript);
          const scope = getOrCreateScope(container);
          if (scope && scope.name !== 'initial') {
            if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) scope.socketEvents.add(event);
            const off = () => {
              win.Socket.off(event, callback);
              const lIdx = scope.listeners.indexOf(off);
              if (lIdx >= 0) scope.listeners.splice(lIdx, 1);
              if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) {
                if (!win.Socket?.events?.[event] || win.Socket.events[event].length === 0) {
                  scope.socketEvents.delete(event);
                }
              }
            };
            scope.listeners.push(off);
            return off;
          }
        }
        return () => win.Socket.off(event, callback);
      },

      off(event, callback) {
        if (!this.events[event]) return;
        if (!callback) {
          delete this.events[event];
          return;
        }
        this.events[event] = this.events[event].filter(cb => cb !== callback);
        if (this.events[event].length === 0) delete this.events[event];
      }
    };

    /** d-wire DOM Event Interceptors */
    const liveDebounceMap = new Map();
    let lastSubmitSuccess = 0;

    win.dSPA.initializeLiveModels = function (root = document) {
      if (!win.Socket.ws) return;

      if (root === document) {
        win.Socket.emit('live:unsubscribe', {});
      }

      const liveNodes = Array.from(root.querySelectorAll('[d-live],[d-live-model]'));
      if (root !== document && typeof root.matches === 'function' && root.matches('[d-live],[d-live-model]')) liveNodes.unshift(root);
      liveNodes.forEach(node => {
        const model = node.getAttribute('d-live') || node.getAttribute('d-live-model');

        let table = model;
        if (table[0] === table[0].toUpperCase()) {
          table = table.toLowerCase();
          if (!table.endsWith('s')) table += 's';
        }

        let filter = null;
        const filterAttr = node.getAttribute('d-live-filter');
        if (filterAttr) {
          filter = {};
          filterAttr.split(',').forEach(pair => {
            const [col, ...rest] = pair.split(':');
            if (col && rest.length) filter[col.trim()] = rest.join(':').trim();
          });
        }

        win.Socket.emit('live:subscribe', { table, filter });

        if (liveListeningNodes.has(node)) return;
        liveListeningNodes.add(node);

        const safeModel = escapeSelector(model);
        const liveSelector = `[d-live="${safeModel}"],[d-live-model="${safeModel}"]`;

        win.Socket.on(`live:${table}`, async () => {
          if (document.querySelectorAll(liveSelector).length === 0) return;

          if (Date.now() - lastSubmitSuccess < 250) {
            if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.log(`[d-live] suppressing update for ${table} (recent form submission)`);
            return;
          }

          if (liveDebounceMap.has(table)) clearTimeout(liveDebounceMap.get(table));

          const timeout = setTimeout(async () => {
            liveDebounceMap.delete(table);
            if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.log(`[d-live] surgical update for ${table}`);
            try {
              const res = await win.fetch(win.location.href, { headers: { 'X-Requested-With': 'dSPAHttpRequest' } });
              if (!res.ok) return;
              const html = await res.text();
              const doc = new DOMParser().parseFromString(html, 'text/html');
              const newNodes = doc.querySelectorAll(liveSelector);
              if (newNodes.length > 0) {
                const currentNodes = document.querySelectorAll(liveSelector);
                const newKeyMap = new Map();
                newNodes.forEach(node => {
                  const key = node.id || (typeof node.getAttribute === 'function' ? (node.getAttribute('d-live-key') || node.getAttribute('data-key') || node.getAttribute('data-id')) : null);
                  if (key) newKeyMap.set(key, node);
                });
                currentNodes.forEach((oldNode, index) => {
                  const key = oldNode.id || (typeof oldNode.getAttribute === 'function' ? (oldNode.getAttribute('d-live-key') || oldNode.getAttribute('data-key') || oldNode.getAttribute('data-id')) : null);
                  const newNode = (key && newKeyMap.get(key)) || newNodes[index];
                  if (!newNode) return;
                  const liveNode = morph(oldNode, newNode) || oldNode;
                  initInsertedNode(liveNode);
                });
              }
            } catch (err) { }
          }, 100);

          liveDebounceMap.set(table, timeout);
        });
      });
    };

    function parseWireData(str) {
      if (!str) return {};
      str = str.trim();
      if (str.startsWith('{')) {
        try { return JSON.parse(str); } catch (e) { }
      }
      const data = {};
      let current = '', inQuote = null;
      const pairs = [];
      for (let i = 0; i < str.length; i++) {
        const char = str[i];
        if ((char === "'" || char === '"') && str[i - 1] !== '\\') {
          if (!inQuote) inQuote = char;
          else if (inQuote === char) inQuote = null;
          else current += char;
        } else if (char === ',' && !inQuote) {
          pairs.push(current);
          current = '';
        } else {
          current += char;
        }
      }
      pairs.push(current);
      pairs.forEach(pair => {
        const idx = pair.indexOf(':');
        if (idx === -1) return;
        const key = pair.slice(0, idx).trim();
        let val = pair.slice(idx + 1).trim();
        if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
          val = val.slice(1, -1).replace(/\\'/g, "'").replace(/\\"/g, '"');
        } else if (val === 'true') val = true;
        else if (val === 'false') val = false;
        else if (val === 'null') val = null;
        else if (!isNaN(val) && val !== '') val = Number(val);
        data[key] = val;
      });
      return data;
    }

    function emitWireEvent(node) {
      const eventName = node.getAttribute('d-wire');
      const target = node.getAttribute('d-target') || 'body';
      let data = {};
      if (node.tagName === 'FORM') {
        data = Object.fromEntries(new FormData(node).entries());
      } else {
        const form = node.closest('form');
        if (form) data = Object.fromEntries(new FormData(form).entries());
        if (node.value !== undefined) data.value = node.value;
        Array.from(node.attributes)
          .filter(a => a.name.startsWith('d-data-'))
          .forEach(a => data[a.name.replace('d-data-', '')] = a.value);
      }

      const wireData = node.getAttribute('d-wire-data');
      if (wireData) {
        data = { ...data, ...parseWireData(wireData) };
      }

      const targetNode = document.querySelector(target);
      const cachedHash = targetNode ? wireLastHash.get(targetNode) : undefined;
      if (cachedHash !== undefined) {
        data.__wire_hash = cachedHash;
      }

      win.Socket.emit(eventName, data, target);
    }

    win.dSPA.initializeWireEvents = function (root = document) {
      const wireNodes = Array.from(root.querySelectorAll('[d-wire]'));
      if (root !== document && typeof root.matches === 'function' && root.matches('[d-wire]')) wireNodes.unshift(root);
      wireNodes.forEach(node => {
        const trigger = node.getAttribute('d-trigger');
        if (trigger === 'load' && !node.dataset.wireLoaded) {
          node.dataset.wireLoaded = 'true';
          emitWireEvent(node);
        } else if (trigger && trigger.startsWith('poll-')) {
          if (node.dataset.wirePolling) return;
          node.dataset.wirePolling = 'true';
          const ms = parseInt(trigger.replace('poll-', ''), 10) || 5000;
          const pollId = setInterval(() => {
            if (!document.body.contains(node)) {
              clearInterval(pollId);
              return;
            }
            emitWireEvent(node);
          }, ms);
        }
      });
    };

    document.addEventListener('click', (e) => {
      const wireNode = e.target.closest('[d-wire]');
      if (!wireNode) return;
      const trigger = wireNode.getAttribute('d-trigger') || (wireNode.tagName === 'BUTTON' || wireNode.tagName === 'A' ? 'click' : '');
      if (trigger !== 'click') return;
      e.preventDefault();
      emitWireEvent(wireNode);
    });

    document.addEventListener('submit', (e) => {
      const wireNode = e.target.closest('form[d-wire]');
      if (!wireNode) return;
      e.preventDefault();
      emitWireEvent(wireNode);
    });

    document.addEventListener('keyup', (e) => {
      const wireNode = e.target.closest('[d-wire]');
      if (!wireNode) return;
      const trigger = wireNode.getAttribute('d-trigger');
      if (!trigger || !trigger.startsWith('keyup')) return;
      if (trigger === 'keyup.enter' && e.key !== 'Enter') return;
      emitWireEvent(wireNode);
    });

    document.addEventListener('change', (e) => {
      const wireNode = e.target.closest('[d-wire]');
      if (!wireNode) return;
      const trigger = wireNode.getAttribute('d-trigger') || (wireNode.tagName === 'SELECT' || wireNode.tagName === 'INPUT' ? 'change' : '');
      if (trigger !== 'change') return;
      emitWireEvent(wireNode);
    });

    let perfObserver = null;
    const observedElements = new WeakSet();

    function pauseMediaAndSvgs(target) {
      const svgs = target.tagName && target.tagName.toLowerCase() === 'svg' ? [target] : target.querySelectorAll('svg');
      svgs.forEach(svg => {
        if (typeof svg.pauseAnimations === 'function') svg.pauseAnimations();
      });
      const media = target.matches && target.matches('video, audio') ? [target] : target.querySelectorAll('video, audio');
      media.forEach(m => {
        if (!m.paused && typeof m.pause === 'function') {
          autoPausedMedia.add(m);
          m.pause();
        }
      });
    }

    function resumeMediaAndSvgs(target) {
      const svgs = target.tagName && target.tagName.toLowerCase() === 'svg' ? [target] : target.querySelectorAll('svg');
      svgs.forEach(svg => {
        if (typeof svg.unpauseAnimations === 'function') svg.unpauseAnimations();
      });
      const media = target.matches && target.matches('video, audio') ? [target] : target.querySelectorAll('video, audio');
      media.forEach(m => {
        if (autoPausedMedia.has(m) && typeof m.play === 'function') {
          autoPausedMedia.delete(m);
          m.play().catch(() => { });
        }
      });
    }

    function handleIntersectionEntry(entry) {
      const target = entry.target;
      if (!target || target.hasAttribute('d-no-optimize')) return;

      const isPaused = !entry.isIntersecting;
      if (isPaused) {
        target.setAttribute('d-paused', '');
        target.dispatchEvent(new CustomEvent('d-pause'));
        pauseMediaAndSvgs(target);
      } else {
        target.removeAttribute('d-paused');
        target.dispatchEvent(new CustomEvent('d-resume'));
        resumeMediaAndSvgs(target);
      }
    }

    function observeTargetNode(node) {
      if (!node || observedElements.has(node)) return;
      if (node.tagName === 'CANVAS' || node.tagName === 'D-DRAWER' || node.querySelector?.('canvas, d-drawer')) return;
      if (node.hasAttribute('d-no-optimize')) return;
      if (node.closest && node.closest('[d-no-optimize]')) return;
      observedElements.add(node);
      perfObserver.observe(node);
    }

    function observeSvgAnimations(root) {
      const anims = root.querySelectorAll('svg animate, svg animateMotion, svg animateTransform');
      anims.forEach(anim => {
        const svg = anim.closest('svg');
        if (svg) observeTargetNode(svg);
      });
    }

    function observeExplicitNodes(root) {
      root.querySelectorAll('[d-pause-offscreen]').forEach(observeTargetNode);
    }

    function observeSections(root) {
      if (root.matches && root.matches('header, section, article, main, footer, aside, .section-frame, [d-section], [data-section]')) {
        observeTargetNode(root);
      }
      const sections = root.querySelectorAll('header, section, article, main, footer, aside, .section-frame, [d-section], [data-section]');
      sections.forEach(observeTargetNode);
    }

    function initPerformanceOptimizer(root = document) {
      if (typeof IntersectionObserver === 'undefined') return;

      if (!perfObserver) {
        perfObserver = new IntersectionObserver((entries) => {
          entries.forEach(handleIntersectionEntry);
        }, { rootMargin: '120px' });
      }

      const runObserve = () => {
        observeSections(root);
        observeSvgAnimations(root);
        observeExplicitNodes(root);
      };

      runObserve();

      if (typeof window === 'undefined' || root !== document) return;

      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', runObserve, { once: true });
      }
      window.addEventListener('load', runObserve, { once: true });
    }

  win.dSPA.initPerformanceOptimizer = initPerformanceOptimizer;

  document.addEventListener("DOMContentLoaded", async () => {
    if (routerLoaded) return;
    routerLoaded = true;

    lastDspaPath = win.location.href;
    updateNavActive();
    win.dSPA.initPerformanceOptimizer();
    win.dSPA.initializeWireEvents();
    win.dSPA.initializeLiveModels();

    if (document.body) initialScope.targetNode = document.body;

    const defaultTargets = getDefaultTargets();
    for (const sel of defaultTargets) {
      if (sel === 'body' || sel === 'html') continue;
      const container = document.querySelector(sel);
      if (container && !nodeScopes.has(container) && container !== document.body && container !== document.documentElement) {
        const scope = createScope(container.id ? ('#' + container.id) : sel);
        nodeScopes.set(container, scope);
        scope.targetNode = container;
        trackedRoots.add(container);
      }
    }

    document.querySelectorAll('[data-scope], [d-spa-container], [d-spa-target]').forEach(container => {
      if (!nodeScopes.has(container) && container !== document.body && container !== document.documentElement) {
        const name = container.getAttribute('data-scope') || (container.id ? '#' + container.id : container.tagName.toLowerCase());
        const scope = createScope(name);
        nodeScopes.set(container, scope);
        scope.targetNode = container;
        trackedRoots.add(container);
      }
    });

    document.querySelectorAll('script').forEach(s => {
      if (s.type === 'text/dspa') return;
      executedScripts.add(s);
      const keep = (s.hasAttribute('d-spa-keep') && s.getAttribute('d-spa-keep') !== 'false') || s.dataset.dspaClean === 'false';
      if (!keep) s.remove();
    });

    try {
      await win.Socket.connect();
    } catch (e) {
      if (typeof __DF_DEBUG__ !== 'undefined' && __DF_DEBUG__) console.warn('[spa] could not connect websocket for d-wire');
    }

    win.dSPA.initializeWireEvents(document);

    document.querySelectorAll('script[type="text/dspa"], script[data-scope], script[d-spa-scope]').forEach(s => {
      executeScripts(s, win.location.href);
    });
  });
})();