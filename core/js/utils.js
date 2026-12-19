/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

(function () {
  const bundleRegex = /(?:^|\/|\b)(?:dstrn|debugbar|utils)(?:\.hot)?(?:\.bundle)?\.js(?::|\?|\b)/;
  const internalFnRegex = /(?:^|\s)at (?:async )?(?:cleanStack|cleanRuntimeStack|cleanNativeStack|select|selectAll|listen|listenAll|unlisten|unlistenAll|hasClass|addClass|removeClass|toggleClass|distance|formatDate|localizeDate)\s*[\(<]/;
  const cleanedErrors = new WeakSet();

  const cleanStack = (err) => {
    if (!err || !err.stack) return err;
    if (cleanedErrors.has(err)) return err;
    const lines = String(err.stack).split('\n');
    const filtered = lines.filter((l, i) => {
      if (i === 0) return true;
      if (bundleRegex.test(l)) return false;
      if (internalFnRegex.test(l) && l.includes('<anonymous>')) return false;
      return true;
    });
    try {
      err.stack = filtered.join('\n');
      cleanedErrors.add(err);
    } catch { }
    return err;
  };

  // styling
  const nextFrame = () => {
    return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  };
  // listeners
  const listen = (target, event, callback, ...options) => {
    if (!target || typeof target.addEventListener !== 'function') {
      if (typeof window !== 'undefined' && window.__DF_DEBUG__) {
        const err = new Error('listen: target is not a valid EventTarget');
        cleanStack(err);
        console.warn(err.message, '\n', err.stack);
      }
      return () => { };
    }
    target.addEventListener(event, callback, ...options);
    return () => target.removeEventListener(event, callback, ...options);
  };
  const listenAll = (targets, event, callback, ...options) => {
    if (!targets || typeof targets.forEach !== 'function') {
      if (typeof window !== 'undefined' && window.__DF_DEBUG__) {
        const err = new Error('listenAll: targets must be an iterable list of elements');
        cleanStack(err);
        console.warn(err.message, '\n', err.stack);
      }
      return () => { };
    }
    const offs = [];
    targets.forEach(target => offs.push(listen(target, event, callback, ...options)));
    return () => offs.forEach(off => off && off());
  };
  const unlisten = (target, event, callback, ...options) => {
    if (!target || typeof target.removeEventListener !== 'function') {
      if (typeof window !== 'undefined' && window.__DF_DEBUG__) {
        const err = new Error('unlisten: target is not a valid EventTarget');
        cleanStack(err);
        console.warn(err.message, '\n', err.stack);
      }
      return;
    }
    return target.removeEventListener(event, callback, ...options);
  };
  const unlistenAll = (targets, event, callback, ...options) => {
    if (!targets || typeof targets.forEach !== 'function') {
      if (typeof window !== 'undefined' && window.__DF_DEBUG__) {
        const err = new Error('unlistenAll: targets must be an iterable list of elements');
        cleanStack(err);
        console.warn(err.message, '\n', err.stack);
      }
      return;
    }
    targets.forEach(target => unlisten(target, event, callback, ...options));
  };
  // query selector
  const select = (selector, scope = document) => {
    try {
      return scope.querySelector ? scope.querySelector(selector) : null;
    } catch (e) {
      throw cleanStack(e);
    }
  };
  const selectAll = (selector, scope = document) => {
    try {
      return scope.querySelectorAll ? Array.from(scope.querySelectorAll(selector)) : [];
    } catch (e) {
      throw cleanStack(e);
    }
  };
  // handle classes
  const classTokens = (className) => {
    const items = Array.isArray(className) ? className : typeof className === 'string' ? [className] : [];
    const seen = new Set();
    const tokens = [];
    for (const item of items) {
      if (typeof item !== 'string') continue;
      for (const token of item.split(/\s+/)) {
        if (!token || seen.has(token)) continue;
        seen.add(token);
        tokens.push(token);
      }
    }
    return tokens;
  };
  const hasClass = (className, element) => {
    const tokens = classTokens(className);
    if (!element || tokens.length === 0) {
      if (typeof window !== 'undefined' && window.__DF_DEBUG__) {
        const err = new Error(`hasClass: expected className and DOM element, got "${className}", ${element}`);
        cleanStack(err);
        console.warn(err.message, '\n', err.stack);
      }
      return false;
    }
    try {
      return tokens.every(token => element.classList.contains(token));
    } catch (e) {
      throw cleanStack(e);
    }
  };
  const addClass = (className, element) => {
    const tokens = classTokens(className);
    if (!element || tokens.length === 0) {
      if (typeof window !== 'undefined' && window.__DF_DEBUG__) {
        const err = new Error(`addClass: expected className and DOM element, got "${className}", ${element}`);
        cleanStack(err);
        console.warn(err.message, '\n', err.stack);
      }
      return;
    }
    element.classList.add(...tokens);
  };
  const removeClass = (className, element) => {
    const tokens = classTokens(className);
    if (!element || tokens.length === 0) {
      if (typeof window !== 'undefined' && window.__DF_DEBUG__) {
        const err = new Error(`removeClass: expected className and DOM element, got "${className}", ${element}`);
        cleanStack(err);
        console.warn(err.message, '\n', err.stack);
      }
      return;
    }
    element.classList.remove(...tokens);
  };
  const toggleClass = (className, element, state) => {
    const tokens = classTokens(className);
    if (!element || tokens.length === 0) {
      if (typeof window !== 'undefined' && window.__DF_DEBUG__) {
        const err = new Error(`toggleClass: expected className and DOM element, got "${className}", ${element}`);
        cleanStack(err);
        console.warn(err.message, '\n', err.stack);
      }
      return;
    }
    for (const token of tokens) {
      element.classList.toggle(token, state);
    }
  };
  // loops
  const asyncForEach = async (array, callback) => {
    for (let index = 0; index < array.length; index++) {
      await callback(array[index], index, array);
    }
  };
  // array/string management
  const move = (input, from, to) => {
    if (typeof input === 'string') {
      const arr = input.split('');
      arr.splice(to, 0, arr.splice(from, 1)[0]);
      return arr.join('');
    }
    input.splice(to, 0, input.splice(from, 1)[0]);
    return input;
  };
  const remove = (input, index) => {
    if (typeof input === 'string') {
      return input.slice(0, index) + input.slice(index + 1);
    }
    input.splice(index, 1);
    return input;
  };
  const replace = (input, index, newItem) => {
    if (typeof input === 'string') {
      return input.slice(0, index) + newItem + input.slice(index + 1);
    }
    input.splice(index, 1, newItem);
    return input;
  };
  const limit = (input, limit) => {
    if (typeof input === 'string') {
      return input.slice(0, limit);
    }
    return input.slice(0, limit);
  };
  const uniquify = (input) => {
    if (typeof input === 'string') {
      return [...new Set(input.split(''))].join('');
    }
    return [...new Set(input)];
  };
  // __BEGIN_GENERATED_UTILS__
  // escaping
  const RE_HTML_SPECIAL = /[&<>"']/;
  const escapeHtml = (value) => {
    if (value == null) return '';
    if (typeof value === 'number') return '' + value;
    if (typeof value === 'boolean') return value ? 'true' : 'false';

    const str = typeof value === 'string' ? value : String(value);
    if (!RE_HTML_SPECIAL.test(str)) return str;
    let last = 0;
    let out = '';

    for (let i = 0; i < str.length; i++) {
      let escaped;

      switch (str.charCodeAt(i)) {
        case 34: escaped = '&quot;'; break;
        case 38: escaped = '&amp;'; break;
        case 39: escaped = '&#039;'; break;
        case 60: escaped = '&lt;'; break;
        case 62: escaped = '&gt;'; break;
        default: continue;
      }

      if (last !== i) out += str.slice(last, i);
      out += escaped;
      last = i + 1;
    }

    return last === 0 ? str : out + str.slice(last);
  };
  const RE_JS_SPECIAL = /[\\'"\`$\n\r\t\b\f\0/\u2028\u2029]/;
  const escapeJs = (value) => {
    if (value == null) return '';

    const str = String(value);
    if (!RE_JS_SPECIAL.test(str)) return str;
    let last = 0;
    let out = '';

    for (let i = 0; i < str.length; i++) {
      let escaped;

      switch (str.charCodeAt(i)) {
        case 92: escaped = '\\\\'; break;
        case 39: escaped = "\\'"; break;
        case 34: escaped = '\\"'; break;
        case 96: escaped = '\\`'; break;
        case 36: escaped = '\\$'; break;
        case 10: escaped = '\\n'; break;
        case 13: escaped = '\\r'; break;
        case 9: escaped = '\\t'; break;
        case 8: escaped = '\\b'; break;
        case 12: escaped = '\\f'; break;
        case 0: escaped = '\\x00'; break;
        case 47: escaped = '\\/'; break;
        case 0x2028: escaped = '\\u2028'; break;
        case 0x2029: escaped = '\\u2029'; break;
        default: continue;
      }

      if (last !== i) out += str.slice(last, i);
      out += escaped;
      last = i + 1;
    }

    return last === 0 ? str : out + str.slice(last);
  };
  // safeUrl only validates the scheme and relies on surrounding escaped output for quoting, attr output is already escaped so emit it through raw output syntax
  function safeUrl(value) {
    const clean = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
    const normalized = clean.replace(/[\u0000-\u001f\u007f-\u009f\s]/g, '');
    return /^(javascript|data|vbscript):/i.test(normalized) ? '#' : clean;
  }
  function attr(value) {
    return escapeHtml(String(value ?? ''))
      .replace(/ /g, '&#32;')
      .replace(/`/g, '&#96;')
      .replace(/=/g, '&#61;')
      .replace(/\t/g, '&#9;')
      .replace(/\n/g, '&#10;')
      .replace(/\r/g, '&#13;')
      .replace(/\f/g, '&#12;');
  }
  // type checks
  const isUndefined = (value) => {
    return typeof value === 'undefined';
  };
  const isNull = (value) => {
    return value === null;
  };
  const isBoolean = (value) => {
    return typeof value === 'boolean' && value !== null;
  };
  const isNumber = (value) => {
    return typeof value === 'number' && !isNaN(value);
  };
  const isInteger = (value) => {
    return Number.isInteger(value);
  };
  const isString = (value) => {
    return typeof value === 'string' && value !== null;
  };
  const isEmpty = (value) => {
    if (typeof value === 'undefined' || value === null) return true;
    if (typeof value === 'string') return value === '';
    if (Array.isArray(value)) return value.length === 0;
    if (typeof value === 'object' && value.constructor === Object) return Object.keys(value).length === 0;
    return false;
  };
  const isFunction = (value) => {
    return typeof value === 'function' && value !== null;
  };
  const isArray = (value) => {
    return Array.isArray(value) && value !== null;
  };
  const isObject = (value) => {
    return (
      typeof value === 'object' &&
      value !== null &&
      value.constructor &&
      value.constructor === Object
    );
  };
  const hasValue = (value) => {
    return !isEmpty(value) && !isNull(value) && !isUndefined(value);
  };
  // __END_GENERATED_UTILS__
  // extra
  const random = (min, max) => {
    return Math.floor(Math.random() * (max - min + 1)) + min;
  };
  const Storage = {
    get: (key, defaultValue = null) => {
      try {
        const value = localStorage.getItem(key);
        return value ? JSON.parse(value) : defaultValue;
      } catch (e) {
        return defaultValue;
      }
    },
    set: (key, value) => {
      try {
        localStorage.setItem(key, JSON.stringify(value));
      } catch (e) {
        throw cleanStack(e);
      }
    },
    remove: (key) => {
      try {
        localStorage.removeItem(key);
      } catch (e) {
        throw cleanStack(e);
      }
    },
    clear: () => {
      try {
        localStorage.clear();
      } catch (e) {
        throw cleanStack(e);
      }
    },
  };
  const sleep = (milliseconds) => {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
  };
  const clipboard = (text) => {
    navigator.clipboard.writeText(text);
  };
  const uniqueId = (length = 8) => {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let result = '';
    for (let i = 0; i < length; i++) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return result + '-' + Date.now().toString(36);
  };
  const distance = (a, b) => {
    const dl = (s1, s2) => {
      const dp = Array(s2.length + 1).fill(null).map(() => Array(s1.length + 1).fill(0));

      for (let i = 0; i <= s1.length; i++) dp[0][i] = i;
      for (let j = 0; j <= s2.length; j++) dp[j][0] = j;

      for (let j = 1; j <= s2.length; j++) {
        for (let i = 1; i <= s1.length; i++) {
          if (s1[i - 1] === s2[j - 1]) {
            dp[j][i] = dp[j - 1][i - 1];
          } else {
            dp[j][i] = Math.min(dp[j - 1][i - 1], dp[j][i - 1], dp[j - 1][i]) + 1;
          }
        }
      }
      return dp[s2.length][s1.length];
    }

    const dj = (arr1, arr2) => {
      const set1 = new Set(arr1.map(JSON.stringify));
      const set2 = new Set(arr2.map(JSON.stringify));

      const intersection = new Set([...set1].filter(x => set2.has(x))).size;
      const union = set1.size + set2.size - intersection;

      return union === 0 ? 0 : 1 - intersection / union;
    }

    const dobj = (obj1, obj2) => {
      if (obj1 === obj2) return true;
      if (!obj1 || !obj2 || typeof obj1 !== 'object' || typeof obj2 !== 'object') return false;

      const keys1 = Object.keys(obj1);
      const keys2 = Object.keys(obj2);

      if (keys1.length !== keys2.length) return false;

      for (let key of keys1) {
        if (!keys2.includes(key)) return false;

        const val1 = obj1[key];
        const val2 = obj2[key];
        const areObjects = typeof val1 === 'object' && typeof val2 === 'object' && val1 !== null && val2 !== null;

        if (areObjects) {
          if (!dobj(val1, val2)) return false;
        } else if (val1 !== val2) {
          return false;
        }
      }

      return true;
    }

    if (typeof a === "string" && typeof b === "string") {
      return dl(a, b) / Math.max(a.length, b.length);
    } else if (Array.isArray(a) && Array.isArray(b)) {
      return dj(a, b);
    } else if (typeof a === 'object' && typeof b === 'object' && a !== null && b !== null) {
      return dobj(a, b) ? 0 : 1;
    } else {
      const err = new Error("inputs must be either two strings, two arrays, or two objects");
      throw cleanStack(err);
    }
  }

  const formatTime = (s) => {
    if (isNaN(s) || !isFinite(s) || s < 0) return '00:00';
    const m = Math.floor(s / 60);
    const sec = Math.floor(s % 60);
    return `${m < 10 ? '0' : ''}${m}:${sec < 10 ? '0' : ''}${sec}`;
  };

  const parseDate = (input) => {
    if (input === null || input === undefined) return null;
    if (input instanceof Date) return isNaN(input.getTime()) ? null : input;
    if (typeof input === 'string') {
      const s = input.trim();
      if (s === '') return null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        const d = new Date(s + 'T00:00:00.000Z');
        return isNaN(d.getTime()) ? null : d;
      }
      const match = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?(\.\d+)?$/);
      if (match) {
        const sec = match[3] ? `:${match[3]}` : ':00';
        const ms = match[4] || '';
        const d = new Date(`${match[1]}T${match[2]}${sec}${ms}Z`);
        return isNaN(d.getTime()) ? null : d;
      }
    }
    const d = new Date(input);
    return isNaN(d.getTime()) ? null : d;
  };

  const formatDate = (input, includeTime = true) => {
    const date = parseDate(input);

    if (!date) {
      const err = new Error(`invalid date input: ${input}`);
      throw cleanStack(err);
    }

    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');

    if (!includeTime) {
      return `${year}-${month}-${day}`;
    }

    const hours = String(date.getUTCHours()).padStart(2, '0');
    const minutes = String(date.getUTCMinutes()).padStart(2, '0');
    const seconds = String(date.getUTCSeconds()).padStart(2, '0');

    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
  };

  const localizeDate = (input, includeTime = true, locale = null, timezone = null) => {
    const date = parseDate(input);

    if (!date) {
      const err = new Error(`invalid date input: ${input}`);
      throw cleanStack(err);
    }

    const targetLocale = locale || (typeof document !== 'undefined' && document.documentElement.lang) || (typeof navigator !== 'undefined' ? navigator.language : null) || 'en';
    const targetTimezone = timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

    const options = {
      timeZone: targetTimezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    };

    if (includeTime) {
      options.hour = '2-digit';
      options.minute = '2-digit';
      options.second = '2-digit';
      options.hour12 = false;
    }

    const formatted = new Intl.DateTimeFormat(targetLocale, options).format(date);
    return formatted.replace(/,\s*/, ' ').replace(/\//g, '-');
  };

  const notify = (content, timer = null, setupFn = null) => {
    if (typeof timer === 'function') {
      setupFn = timer;
      timer = null;
    }
    let container = select('d-notification-container');
    const notification = document.createElement("d-notification");
    if (typeof content === 'string') {
      if (content.includes('<') && content.includes('>')) {
        notification.replaceChildren(createFragment(content));
      } else {
        notification.textContent = content;
      }
    } else if (content instanceof Node) {
      notification.replaceChildren(content);
    }
    if (timer && timer > 0) notification.timer = timer;
    if (!container) {
      container = document.createElement('d-notification-container');
      document.body.appendChild(container);
    }
    container.prepend(notification);

    if (typeof setupFn === 'function') setupFn(notification);

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (typeof notification.open === 'function') notification.open();
      });
    });
    return notification;
  };

  const modal = (content, setupFn = null) => {
    const modalEl = document.createElement("d-modal");
    if (typeof content === 'string') {
      if (content.includes('<') && content.includes('>')) {
        modalEl.replaceChildren(createFragment(content));
      } else {
        modalEl.textContent = content;
      }
    } else if (content instanceof Node) {
      modalEl.replaceChildren(content);
    }
    document.body.appendChild(modalEl);
    if (typeof modalEl.mountSync === "function") modalEl.mountSync();
    const onClose = (e) => {
      if (e && e.target !== modalEl) return;
      modalEl.removeEventListener("close", onClose);
      if (typeof modalEl.destroy === 'function') modalEl.destroy();
    };
    modalEl.addEventListener("close", onClose);

    if (typeof setupFn === 'function') setupFn(modalEl);

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (typeof modalEl.open === 'function') modalEl.open();
      });
    });
    return modalEl;
  };

  const sheet = (content, setupFn = null) => {
    const sheetEl = document.createElement("d-sheet");
    if (typeof content === 'string') {
      if (content.includes('<') && content.includes('>')) {
        sheetEl.replaceChildren(createFragment(content));
      } else {
        sheetEl.textContent = content;
      }
    } else if (content instanceof Node) {
      sheetEl.replaceChildren(content);
    }
    document.body.appendChild(sheetEl);
    if (typeof sheetEl.mountSync === "function") sheetEl.mountSync();
    const onClose = (e) => {
      if (e && e.target !== sheetEl) return;
      sheetEl.removeEventListener("close", onClose);
      if (typeof sheetEl.destroy === 'function') sheetEl.destroy();
    };
    sheetEl.addEventListener("close", onClose);

    if (typeof setupFn === 'function') setupFn(sheetEl);

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (typeof sheetEl.open === 'function') sheetEl.open();
      });
    });
    return sheetEl;
  };

  const createFragment = (html) => {
    if (typeof window !== 'undefined' && window.dComponent && typeof window.dComponent.fragment === 'function') {
      return window.dComponent.fragment(html);
    }
    const tmpl = document.createElement('template');
    tmpl.innerHTML = html;
    return tmpl.content.cloneNode(true);
  };

  const appendMany = (container, ...nodes) => {
    if (typeof window !== 'undefined' && window.dComponent && typeof window.dComponent.appendMany === 'function') {
      return window.dComponent.appendMany(container, ...nodes);
    }
    if (!container) return;
    const frag = document.createDocumentFragment();
    const flat = nodes.flat(Infinity).filter(Boolean);
    for (const node of flat) {
      if (typeof node === 'string') {
        frag.appendChild(createFragment(node));
      } else if (node instanceof Node) {
        frag.appendChild(node);
      }
    }
    container.appendChild(frag);
  };

  let lastHapticTime = 0;
  let lastHapticType = null;
  const HAPTIC_COOLDOWN_MS = 80;

  const isHighPriorityHaptic = (type) => {
    return type === 'error' || type === 'warning' || type === 'success' ||
      type === 'impact' || type === 'heavy' || type === 'medium' || type === 'rigid' || type === 'soft' ||
      type === 'vibrate' || typeof type === 'number';
  };

  const haptic = (type = 'selection', target = null, extraTarget = null) => {
    if (typeof window === 'undefined' || !window.dNative || !window.dNative.haptics) return;

    const now = Date.now();
    const elapsed = now - lastHapticTime;
    if (elapsed < HAPTIC_COOLDOWN_MS) {
      if (!isHighPriorityHaptic(type) || isHighPriorityHaptic(lastHapticType)) {
        return;
      }
    }

    let targetEl = target;
    let duration = typeof type === 'number' ? type : 40;
    if (type === 'vibrate' && typeof target === 'number') {
      duration = target;
      targetEl = extraTarget;
    }

    if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest('[haptic="false"]')) {
      lastHapticTime = now;
      lastHapticType = 'optout';
      return;
    }

    lastHapticTime = now;
    lastHapticType = type;

    let res = null;
    try {
      if (type === 'selection') res = window.dNative.haptics.selection();
      else if (type === 'success' || type === 'warning' || type === 'error') res = window.dNative.haptics.notification(type);
      else if (type === 'vibrate' || typeof type === 'number') res = window.dNative.haptics.vibrate(duration);
      else res = window.dNative.haptics.impact(type === 'impact' ? 'medium' : type);
    } catch {}

    if (res && typeof res.catch === 'function') {
      res.catch(() => {});
    }
  };

  listen(document, "DOMContentLoaded", () => {
    selectAll(".preload").forEach(el => {
      removeClass("preload", el);
    });
  });

  window.dUtils = window.dUtils || {};
  Object.assign(window.dUtils, {
    listen,
    listenAll,
    unlisten,
    unlistenAll,
    select,
    selectAll,
    hasClass,
    addClass,
    removeClass,
    toggleClass,
    asyncForEach,
    move,
    remove,
    replace,
    limit,
    uniquify,
    escapeHtml,
    escapeJs,
    isUndefined,
    isNull,
    isBoolean,
    isNumber,
    isInteger,
    isString,
    isEmpty,
    isFunction,
    isArray,
    isObject,
    hasValue,
    random,
    Storage,
    sleep,
    clipboard,
    uniqueId,
    distance,
    formatTime,
    formatDate,
    localizeDate,
    notify,
    modal,
    sheet,
    nextFrame,
    createFragment,
    appendMany,
    haptic,
  });
  Object.assign(window, window.dUtils);
})();