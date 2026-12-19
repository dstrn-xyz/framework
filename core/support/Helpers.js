/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'path';
import fs from 'fs/promises';
import fsSync from 'fs';
import RequestContext from '../http/RequestContext.js';
import Config from './Config.js';
import Env from './Env.js';
import { projectBasePath } from './BasePath.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import Locale from './Locale.js';
import LruMap from './LruMap.js';
import Auth from '../facades/Auth.js';
import Session from '../facades/Session.js';
import DB from '../facades/DB.js';
import Job from '../facades/Job.js';
import Route from '../facades/Route.js';
import Socket from '../facades/Socket.js';
import Log from '../facades/Log.js';
import Tracker from '../facades/Tracker.js';
import Mail from '../facades/Mail.js';
import app from '../facades/app.js';
import { escapeHtml, escapeJs } from './Escape.js';

export { escapeHtml, escapeJs };
import { parseDate } from './InternalHelpers.js';
import { getActiveApp, registerTranslationCacheClearer } from './RuntimeRegistry.js';
import { validate, UNRECOGNIZED_BOOLEAN } from './Validator.js';

export { validate };

// translation cache bounded because locale values come from request headers and cookies
const translationCache = new LruMap(500);
const langFileWatchers = new Map(); // { langPath: watcher }
let translationCleanupRegistered = false; // prevent duplicate cleanup registration
const routePatternCache = new LruMap(500);

// type checks
/** @param {*} value @returns {boolean} true if undefined */
export const isUndefined = (value) => typeof value === 'undefined';
/** @param {*} value @returns {boolean} true if null */
export const isNull = (value) => value === null;
/** @param {*} value @returns {boolean} true if boolean */
export const isBoolean = (value) => typeof value === 'boolean';
/** @param {*} value @returns {boolean} true if a valid number (not NaN) */
export const isNumber = (value) => typeof value === 'number' && !isNaN(value);
/** @param {*} value @returns {boolean} true if integer */
export const isInteger = (value) => Number.isInteger(value);
/** @param {*} value @returns {boolean} true if string */
export const isString = (value) => typeof value === 'string';
/** @type {(value: *) => boolean} true if array */
export const isArray = Array.isArray;
/** @param {*} value @returns {boolean} true if plain object */
export const isObject = (value) =>
  value !== null && typeof value === 'object' && value.constructor === Object;
/** @param {*} value @returns {boolean} true if callable */
export const isFunction = (value) => typeof value === 'function';

// value checks
/**
 * check if a value is empty (null, undefined, empty string, empty array, empty object)
 * @param {*} value
 * @returns {boolean}
 */
export const isEmpty = (value) => {
  if (isUndefined(value) || isNull(value)) return true;
  if (isString(value) || isArray(value)) return value.length === 0;
  if (isObject(value)) return Object.keys(value).length === 0;
  return false;
};

// string and array utilities
/**
 * move an element within a string or array
 * @param {string|Array} input
 * @param {number} from - source index
 * @param {number} to - destination index
 * @returns {string|Array}
 */
export const move = (input, from, to) => {
  if (isString(input)) {
    const len = input.length;
    if (from < 0 || from >= len || to < 0 || to >= len) return input;
    const arr = [...input];
    arr.splice(to, 0, arr.splice(from, 1)[0]);
    return arr.join('');
  }
  if (isArray(input)) {
    const len = input.length;
    if (from < 0 || from >= len || to < 0 || to >= len) return [...input];
    const copy = [...input];
    copy.splice(to, 0, copy.splice(from, 1)[0]);
    return copy;
  }
  return input;
};

/**
 * remove an element at index from a string or array
 * @param {string|Array} input
 * @param {number} index
 * @returns {string|Array}
 */
export const remove = (input, index) => {
  if (isString(input)) {
    const idx = index < 0 ? input.length + index : index;
    if (idx < 0 || idx >= input.length) return input;
    return input.slice(0, idx) + input.slice(idx + 1);
  }
  if (isArray(input)) {
    const copy = [...input];
    copy.splice(index, 1);
    return copy;
  }
  return input;
};

/**
 * replace an element at index in a string or array
 * @param {string|Array} input
 * @param {number} index
 * @param {*} newItem
 * @returns {string|Array}
 */
export const replace = (input, index, newItem) => {
  if (isString(input)) {
    const idx = index < 0 ? input.length + index : index;
    if (idx < 0 || idx >= input.length) return input;
    return input.slice(0, idx) + newItem + input.slice(idx + 1);
  }
  if (isArray(input)) {
    const copy = [...input];
    copy.splice(index, 1, newItem);
    return copy;
  }
  return input;
};

/**
 * truncate a string or array to maxLength
 * @param {string|Array} input
 * @param {number} maxLength
 * @returns {string|Array}
 */
export const limit = (input, maxLength) => {
  if (isString(input) || isArray(input)) return input.slice(0, maxLength);
  return input;
};

/**
 * remove duplicates from a string (chars) or array
 * @param {string|Array} input
 * @returns {string|Array}
 */
export const uniquify = (input) => {
  if (isString(input)) return [...new Set([...input])].join('');
  if (isArray(input)) return [...new Set(input)];
  return input;
};

// random and helpers
/**
 * generate random integer [min;max]
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export const random = (min, max) =>
  Math.floor(Math.random() * (max - min + 1)) + min;

/** @returns {string} current time as iso string */
export const now = () => new Date().toISOString();

const _cleanStack = (err, callerFn) => {
  if (typeof Error.captureStackTrace === 'function' && callerFn) {
    Error.captureStackTrace(err, callerFn);
  }
  return err;
};

/**
 * format a seconds count as mm:ss
 * @param {number} s - seconds, negative or non finite input renders as 00:00
 * @returns {string} zero-padded minutes and seconds
 */
export const formatTime = (s) => {
  if (isNaN(s) || !isFinite(s) || s < 0) return '00:00';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m < 10 ? '0' : ''}${m}:${sec < 10 ? '0' : ''}${sec}`;
};

/**
 * format a date in utc as yyyy-mm-dd with an optional time part
 * @param {Date|string|number} input - date to format
 * @param {boolean} [includeTime=true] - append the utc time of day
 * @returns {string} formatted date
 * @throws {Error} when input is not a parseable date
 */
export const formatDate = (input, includeTime = true) => {
  const date = parseDate(input);

  if (!date) {
    const err = new Error(`invalid date input: ${input}`);
    throw _cleanStack(err, formatDate);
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

/**
 * format a date for a locale and timezone, dashes replacing separators
 * @param {Date|string|number} input - date to format
 * @param {boolean} [includeTime=true] - include the time of day
 * @param {string} [locale=null] - locale tag, current locale then en when omitted
 * @param {string} [timezone=null] - iana timezone, system timezone when omitted
 * @returns {string} localized formatted date
 * @throws {Error} when input is not a parseable date
 */
export const localizeDate = (input, includeTime = true, locale = null, timezone = null) => {
  const date = parseDate(input);

  if (!date) {
    const err = new Error(`invalid date input: ${input}`);
    throw _cleanStack(err, localizeDate);
  }

  const targetLocale = locale || (typeof Locale?.get === 'function' ? Locale.get() : null) || 'en';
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

/**
 * get flashed old input
 * @param {string} key 
 * @param {*} [fallback=''] 
 * @returns {*}
 */
export const old = (key, fallback = '') => {
  const req = RequestContext.get();
  if (req && req.flash && req.flash._old) {
    return get(req.flash._old, key, fallback);
  }
  return fallback;
};

/**
 * find the first array element matching a callback
 * @param {Array} arr
 * @param {Function} callback - test function
 * @returns {*} matching element or undefined
 */
export const arrayFirst = (arr, callback) => {
  if (!isArray(arr)) return undefined;
  return arr.find(callback);
};

/**
 * find the last array element matching a callback
 * @param {Array} arr
 * @param {Function} callback - test function
 * @returns {*} matching element or undefined
 */
export const arrayLast = (arr, callback) => {
  if (!isArray(arr)) return undefined;
  return arr.findLast ? arr.findLast(callback) : [...arr].reverse().find(callback);
};

/**
 * extract a single key from each object in an array
 * @param {object[]} arr
 * @param {string} key
 * @returns {Array}
 */
export const pluck = (arr, key) => {
  if (!isArray(arr)) return [];
  return arr.map((item) => (item !== null && typeof item === 'object' ? item[key] : undefined));
};

/**
 * deep merge arrays or objects
 * @param {...(object|Array)} args
 * @returns {object|Array}
 */
export const merge = (...args) => {
  if (args.length === 0) return {};
  return args.reduce((acc, val) => {
    if (val == null) return acc;
    if (acc == null) return val;
    if (Array.isArray(acc) && Array.isArray(val)) {
      return acc.concat(val);
    }
    if (isObject(acc) && isObject(val)) {
      const result = { ...acc };
      for (const key of Object.keys(val)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        if (key in acc) {
          result[key] = merge(acc[key], val[key]);
        } else {
          result[key] = val[key];
        }
      }
      return result;
    }
    return val;
  });
};

/**
 * generate an asset url
 * @param {string} path - relative path
 * @returns {string}
 */
export const asset = (path) => '/' + path.replace(/^\/+/, '');

/**
 * generate an empty 1x1 image
 * @returns {string}
 */
export const emptyImage = () => 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';

/**
 * generate an storage url
 * @param {string} path - relative path
 * @returns {string}
 */
export const storage = (path) => {
  if (path == null) return '';
  return '/storage/' + String(path).replace(/^\/+/, '');
};

/**
 * generate a url with parameter substitution
 * @param {string} path - url pattern with :param placeholders
 * @param {object} [params={}] - key/value pairs for substitution
 * @returns {string}
 */
export const url = (path, params = {}) => {
  if (typeof path !== 'string') return '/';
  const keys = Object.keys(params || {}).filter(Boolean).sort((a, b) => b.length - a.length);
  let u = path;
  if (keys.length > 0) {
    const pattern = keys.map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    u = u.replace(new RegExp(`:(${pattern})(?![A-Za-z0-9_$])`, 'g'), (match, key) => encodeURIComponent(params[key]));
  }
  return '/' + u.replace(/^\/+/, '');
};

/**
 * resolve and call a method on the current request context's response
 * @private
 */
const _res = (method, ...args) => {
  const res = RequestContext.get()?.res;
  if (!res) {
    throw new DiagnosticError(
      `response helper used outside of request context`,
      {
        for: 'context',
        received: 'no active request',
        expected: 'a request context with a response object',
        tip: `${method}() can only be called from within a route handler or middleware while processing a request`
      }
    );
  }
  return res[method](...args);
};

/**
 * render a view through the response of the current request context
 * @param {string} view - view name
 * @param {object} [data] - view data
 * @returns {*} result of the response render call
 */
export const render = (view, data) => _res('render', view, data);
/**
 * send a json response through the current request context response
 * @param {*} data - payload to serialize as json
 * @returns {*} result of the response json call
 */
export const json = (data) => _res('json', data);
/**
 * redirect through the current request context response
 * @param {string} url - target url
 * @param {number} [code] - status code
 * @param {boolean} [force] - force flag forwarded to the response
 * @returns {*} result of the response redirect call
 */
export const redirect = (url, code, force) => _res('redirect', url, code, force);
/**
 * redirect back through the current request context response
 * @param {string} [fallback] - url used when no referer exists
 * @param {number} [code] - status code
 * @param {boolean} [force] - force flag forwarded to the response
 * @returns {*} result of the response back call
 */
export const back = (fallback, code, force) => _res('back', fallback, code, force);
/**
 * abort the current request with a status through the response
 * @param {number} [code] - status code
 * @param {string} [message] - error message
 * @returns {*} result of the response abort call
 */
export const abort = (code, message) => _res('abort', code, message);
/**
 * set the status code through the current request context response
 * @param {number} code - status code
 * @returns {*} result of the response status call
 */
export const status = (code) => _res('status', code);
/**
 * set a cookie through the current request context response
 * @param {string} name - cookie name
 * @param {string} value - cookie value
 * @param {object} [options] - cookie options
 * @returns {*} result of the response cookie call
 */
export const cookie = (name, value, options) => _res('cookie', name, value, options);
/**
 * stream a response through the current request context response
 * @param {Function} writer - writer callback receiving the stream writer
 * @returns {*} result of the response stream call
 */
export const stream = (writer) => _res('stream', writer);

/**
 * generate a url from a named route
 * @param {string} name - route name
 * @param {object} [params={}] - key/value pairs for :param substitution
 * @returns {string}
 */
function _routeHelper(name, params = {}) {
  const r = Route.router;
  if (!r) {
    throw new DiagnosticError(
      `route() called before app initialization`,
      {
        for: 'context',
        received: 'no router attached',
        expected: 'a running app instance with the router attached',
      }
    );
  }
  return r.url(name, params);
}

export const route = new Proxy(_routeHelper, {
  get(target, prop) {
    if (prop === 'router') return Route.router;
    return target[prop];
  },
  set(target, prop, value) {
    if (prop === 'router') {
      Route.router = value;
      return true;
    }
    target[prop] = value;
    return true;
  },
  deleteProperty(target, prop) {
    if (prop === 'router') {
      Route.router = null;
      return true;
    }
    return delete target[prop];
  },
  has(target, prop) {
    if (prop === 'router') return true;
    return prop in target;
  }
});

/**
 * check if the current route matches a name or pattern
 * @param {string} name - route name or wildcard pattern (e.g. 'admin.*')
 * @param {object} [params={}] - optional key/value pairs that must all match req.params
 * @returns {boolean}
 */
export const routeIs = (name, params = {}) => {
  if (typeof name !== 'string') return false;
  const req = RequestContext.get();
  const routeName = req?.routeName;
  if (!routeName) return false;

  const matchesParams = () => {
    if (!params || Object.keys(params).length === 0) return true;
    const routeParams = req.params || {};
    return Object.keys(params).every((key) => String(routeParams[key]) === String(params[key]));
  };

  if (name === routeName) {
    return matchesParams();
  }

  if (name.includes('*')) {
    let pattern = routePatternCache.get(name);
    if (!pattern) {
      try {
        const escaped = name.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
        pattern = new RegExp('^' + escaped + '$');
        routePatternCache.set(name, pattern);
      } catch (e) {
        return false;
      }
    }
    return pattern.test(routeName) && matchesParams();
  }
  return false;
};

export {
  app,
  Session,
  Auth,
  DB,
  Tracker,
  Job,
  Route,
  Socket,
  Log,
  Mail
};

// deep object helpers
/**
 * internal helper to traverse an object/array by path
 * @private
 * @param {object|Array} obj 
 * @param {string} path 
 * @returns {{parent: *, key: string, found: boolean, value: *}}
 */
function _traverse(obj, path) {
  if (!obj || (typeof obj !== 'object' && !isArray(obj)) || !path) {
    return { parent: null, key: '', found: false, value: undefined };
  }

  const keys = path.split('.');
  let current = obj;
  let parent = null;
  let lastKey = '';

  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return { parent: null, key: '', found: false, value: undefined };
    }
    const isTraversable = current !== null && typeof current === 'object';
    const hasKey = isTraversable && (Object.hasOwn(current, key) || (key in current && !(key in Object.prototype)));
    if (hasKey) {
      parent = current;
      lastKey = key;
      current = current[key];
    } else {
      return { parent: null, key: '', found: false, value: undefined };
    }
  }

  return { parent, key: lastKey, found: true, value: current };
}

/**
 * get a nested value using dot notation
 * @param {object} obj - source object
 * @param {string} path - dot-separated key path
 * @param {*} [defaultValue] - returned if path not found
 * @returns {*}
 */
export function get(obj, path, defaultValue = undefined) {
  const { found, value } = _traverse(obj, path);
  if (!path && obj !== null && typeof obj === 'object') return obj;
  return found ? value : defaultValue;
}

/**
 * set a nested value using dot notation, creates intermediate objects as needed
 * @param {object} obj - target object
 * @param {string} path - dot separated key path
 * @param {*} value - value to set
 * @returns {object} the modified object
 */
export function set(obj, path, value) {
  if (!obj || typeof obj !== 'object') return obj;
  if (!path) return obj;

  const keys = path.split('.');
  let current = obj;

  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return obj;
    }
    if (index === keys.length - 1) {
      current[key] = value;
    } else {
      if (!(key in current) || (current[key] === null || typeof current[key] !== 'object')) {
        current[key] = {};
      }
      current = current[key];
    }
  }

  return obj;
}

/**
 * check if a nested path exists
 * @param {object} obj - source object
 * @param {string} path - dot separated key path
 * @returns {boolean}
 */
export function has(obj, path) {
  return _traverse(obj, path).found;
}

/**
 * delete a nested property by dot notation
 * @param {object} obj - target object
 * @param {string} path - dot separated key path
 * @returns {object} the modified object
 */
export function forget(obj, path) {
  const { parent, key, found } = _traverse(obj, path);
  if (found && parent) {
    if (isArray(parent)) parent.splice(parseInt(key), 1);
    else delete parent[key];
  }
  return obj;
}


/**
 * render html ruby tag for japanese furigana
 * @param {string} baseOrText - base text (kanji) or annotated text e.g. "日本[にほん]"
 * @param {string} [reading] - furigana reading text
 * @returns {string}
 */
export function ruby(baseOrText, reading) {
  if (baseOrText === undefined || baseOrText === null) return '';
  const escaped = escapeHtml(String(baseOrText));
  if (reading !== undefined && reading !== null) {
    return `<ruby>${escaped}<rt>${escapeHtml(String(reading))}</rt></ruby>`;
  }
  if (!escaped.includes('[') || !escaped.includes(']')) return escaped;
  return escaped.replace(/([^\s\[\]]+)\[([^\[\]]+)\]/g, (match, base, rt) => {
    return `<ruby>${base}<rt>${rt}</rt></ruby>`;
  });
}

function _parseTArgs(reqOrKey, keyOrParams, paramsOrFallback, fallbackStr) {
  let req;
  let key;
  let extraArgs;

  if (typeof reqOrKey === 'string') {
    req = RequestContext.get() || null;
    key = reqOrKey;
    extraArgs = [keyOrParams, paramsOrFallback, fallbackStr];
  } else {
    req = reqOrKey || RequestContext.get() || null;
    key = typeof keyOrParams === 'string' ? keyOrParams : '';
    extraArgs = [paramsOrFallback, fallbackStr];
  }

  let paramObj = null;
  let fallbackVal = null;
  for (const arg of extraArgs) {
    if (typeof arg === 'object' && arg !== null) {
      paramObj = arg;
    } else if (typeof arg === 'string') {
      fallbackVal = arg;
    }
  }
  return { req, key, paramObj, fallbackVal };
}

function _formatTranslatedString(raw, paramObj, escapeRaw = false) {
  if (typeof raw !== 'string') return raw;
  // dictionary values are trusted markup from lang files, fallback and key values are untrusted data and escaped as plain text
  let result = escapeRaw ? escapeHtml(raw) : raw;
  if (!escapeRaw && result.includes('[') && result.includes(']')) {
    result = ruby(result);
  }
  if (!paramObj) return result;
  return result.replace(/:([a-zA-Z0-9_]+)/g, (match, pName) => {
    if (Object.prototype.hasOwnProperty.call(paramObj, pName)) {
      const val = paramObj[pName];
      return val !== undefined && val !== null ? escapeHtml(String(val)) : match;
    }
    return match;
  });
}

function _setupLangFileWatcher(langPath, candCacheKey, cacheKey) {
  if (Config.get('app.env') !== 'local' || langFileWatchers.has(langPath)) return;
  const watcher = fsSync.watch(langPath, () => {
    translationCache.delete(candCacheKey);
    translationCache.delete(cacheKey);
  });
  watcher.on('error', () => { });
  if (typeof watcher.unref === 'function') watcher.unref();
  langFileWatchers.set(langPath, watcher);

  const activeApp = getActiveApp();
  if (activeApp && typeof activeApp.registerCleanup === 'function' && !translationCleanupRegistered) {
    activeApp.registerCleanup(cleanupTranslationWatchers);
    translationCleanupRegistered = true;
  }
}

async function _loadTranslationDictionary(locale, fileName, cacheKey) {
  const candidates = [locale];
  if (locale.includes('-')) {
    const base = locale.split('-')[0];
    if (!candidates.includes(base)) candidates.push(base);
  }
  const defaultLocale = Config.get('app.locale') || 'en';
  if (!candidates.includes(defaultLocale)) candidates.push(defaultLocale);

  const langRoot = Config.get('app.langPath') || path.join(projectBasePath(), 'lang');

  for (const cand of candidates) {
    if (!/^[a-zA-Z0-9_-]+$/.test(cand)) continue;
    const candCacheKey = `${cand}:${fileName}`;
    if (translationCache.has(candCacheKey)) {
      const dict = translationCache.get(candCacheKey);
      translationCache.set(cacheKey, dict);
      return dict;
    }
    const langPath = path.join(langRoot, cand, `${fileName}.json`);
    if (!path.resolve(langPath).startsWith(path.resolve(langRoot) + path.sep)) continue;
    try {
      await fs.access(langPath);
      const file = await fs.readFile(langPath, 'utf8');
      const dict = JSON.parse(file);
      translationCache.set(candCacheKey, dict);
      translationCache.set(cacheKey, dict);
      _setupLangFileWatcher(langPath, candCacheKey, cacheKey);
      return dict;
    } catch {
      continue;
    }
  }
  translationCache.set(cacheKey, null);
  return null;
}

// synchronous dictionary load mirrors the async loader so the sync translation path pays one disk read per locale and file
function _loadTranslationDictionarySync(locale, fileName, cacheKey) {
  const candidates = [locale];
  if (locale.includes('-')) {
    const base = locale.split('-')[0];
    if (!candidates.includes(base)) candidates.push(base);
  }
  const defaultLocale = Config.get('app.locale') || 'en';
  if (!candidates.includes(defaultLocale)) candidates.push(defaultLocale);

  const langRoot = Config.get('app.langPath') || path.join(projectBasePath(), 'lang');

  for (const cand of candidates) {
    if (!/^[a-zA-Z0-9_-]+$/.test(cand)) continue;
    const candCacheKey = `${cand}:${fileName}`;
    if (translationCache.has(candCacheKey)) {
      const dict = translationCache.get(candCacheKey);
      translationCache.set(cacheKey, dict);
      return dict;
    }
    const langPath = path.join(langRoot, cand, `${fileName}.json`);
    if (!path.resolve(langPath).startsWith(path.resolve(langRoot) + path.sep)) continue;
    try {
      const file = fsSync.readFileSync(langPath, 'utf8');
      const dict = JSON.parse(file);
      translationCache.set(candCacheKey, dict);
      translationCache.set(cacheKey, dict);
      _setupLangFileWatcher(langPath, candCacheKey, cacheKey);
      return dict;
    } catch {
      continue;
    }
  }
  translationCache.set(cacheKey, null);
  return null;
}

function _lookupDictionaryKey(dict, parts) {
  if (!dict || !parts.length) return undefined;
  let cur = dict;
  for (const p of parts) {
    if (cur && Object.prototype.hasOwnProperty.call(cur, p)) {
      cur = cur[p];
    } else {
      return undefined;
    }
  }
  return cur;
}

/**
 * translate a key using locale files, supporting :name parameter interpolation and inline furigana
 * @param {object|string} reqOrKey - request carrying locale context, or the dot notation translation key
 * @param {string|object} keyOrParams - translation key when a request was passed, interpolation parameters or fallback string otherwise
 * @param {object|string} [paramsOrFallback] - interpolation parameters, or the fallback string when keyOrParams held parameters
 * @param {string} [fallbackStr] - returned if key not found
 * @returns {Promise<string>} translated string, the fallback or key itself when missing
 */
export async function t(reqOrKey, keyOrParams, paramsOrFallback, fallbackStr) {
  const { req, key, paramObj, fallbackVal } = _parseTArgs(reqOrKey, keyOrParams, paramsOrFallback, fallbackStr);
  if (!key || typeof key !== 'string') return escapeHtml(fallbackVal || '');

  const [fileName, ...rest] = key.split('.');
  if (!fileName || !/^[a-zA-Z0-9_-]+$/.test(fileName)) return escapeHtml(fallbackVal || key);

  const locale = req?.locale || (req ? Locale.detect(req.headers, req.cookies) : (Config.get('app.locale') || 'en'));
  const cacheKey = `${locale}:${fileName}`;

  let dict = translationCache.has(cacheKey)
    ? translationCache.get(cacheKey)
    : await _loadTranslationDictionary(locale, fileName, cacheKey);

  const foundVal = _lookupDictionaryKey(dict, rest);
  if (foundVal !== undefined) return _formatTranslatedString(foundVal, paramObj);
  return _formatTranslatedString(fallbackVal || key, paramObj, true);
}

export const SYM_TRANSLATE_SYNC = Symbol('translateSync');

/**
 * synchronous translation path with the same arguments and escaping contract as t, reachable only through the symbol key above and `@t` compiles to it internally
 * @param {object|string} reqOrKey - request carrying locale context, or the dot notation translation key
 * @param {string|object} keyOrParams - translation key when a request was passed, interpolation parameters or fallback string otherwise
 * @param {object|string} [paramsOrFallback] - interpolation parameters, or the fallback string when keyOrParams held parameters
 * @param {string} [fallbackStr] - returned if key not found
 * @returns {string} translated string, the fallback or key itself when missing
 */
function translateSync(reqOrKey, keyOrParams, paramsOrFallback, fallbackStr) {
  const { req, key, paramObj, fallbackVal } = _parseTArgs(reqOrKey, keyOrParams, paramsOrFallback, fallbackStr);
  if (!key || typeof key !== 'string') return escapeHtml(fallbackVal || '');

  const [fileName, ...rest] = key.split('.');
  if (!fileName || !/^[a-zA-Z0-9_-]+$/.test(fileName)) return escapeHtml(fallbackVal || key);

  const locale = req?.locale || (req ? Locale.detect(req.headers, req.cookies) : (Config.get('app.locale') || 'en'));
  const cacheKey = `${locale}:${fileName}`;

  const dict = translationCache.has(cacheKey)
    ? translationCache.get(cacheKey)
    : _loadTranslationDictionarySync(locale, fileName, cacheKey);

  const foundVal = _lookupDictionaryKey(dict, rest);
  if (foundVal !== undefined) return _formatTranslatedString(foundVal, paramObj);
  return _formatTranslatedString(fallbackVal || key, paramObj, true);
}

function clearTranslationCache() {
  translationCache.clear();
}

registerTranslationCacheClearer(clearTranslationCache);

/**
 * clean up translation file watchers
 * @returns {Promise<void>}
 */
export async function cleanupTranslationWatchers() {
  for (const watcher of langFileWatchers.values()) {
    try {
      watcher.close();
    } catch { }
  }
  langFileWatchers.clear();
  translationCache.clear();
  translationCleanupRegistered = false;
}

/**
 * sanitize and cast data based on field definitions
 * @param {object} data - raw input data
 * @param {object[]} fields - field definitions with name and type
 * @returns {object} sanitized and cast data
 */
export function sanitizeBody(data, fields) {
  const result = {};
  if (!data || !fields) return result;

  fields.forEach((field) => {
    const value = data[field.name];
    if (isUndefined(value) || isNull(value)) return;

    switch (field.type) {
      case 'number':
        if (isNumber(value)) result[field.name] = value;
        else if (isString(value) && value.trim() !== '') {
          const n = parseFloat(value);
          if (!isNaN(n)) result[field.name] = n;
        }
        break;
      case 'integer':
        if (isInteger(value)) result[field.name] = value;
        else if (isString(value) && value.trim() !== '') {
          const n = parseInt(value, 10);
          if (!isNaN(n)) result[field.name] = n;
        }
        break;
      case 'boolean':
        if (isBoolean(value)) result[field.name] = value;
        else if (isString(value)) {
          const parsed = Env.parseBoolean(value, UNRECOGNIZED_BOOLEAN);
          if (parsed !== UNRECOGNIZED_BOOLEAN) result[field.name] = parsed;
        } else if (typeof value === 'number') {
          result[field.name] = value !== 0;
        }
        break;
      case 'array':
        if (isArray(value)) result[field.name] = value;
        else if (isString(value)) {
          try {
            const parsed = JSON.parse(value);
            if (isArray(parsed)) result[field.name] = parsed;
            else result[field.name] = value.split(',').map(s => s.trim());
          } catch (e) {
            result[field.name] = value.split(',').map(s => s.trim());
          }
        }
        break;
      case 'json':
        if (isString(value)) {
          try { result[field.name] = JSON.parse(value); } catch (e) { result[field.name] = value; }
        } else result[field.name] = value;
        break;
      default:
        result[field.name] = value;
    }
  });

  return result;
}

export default {
  escapeHtml,
  escapeJs,
  now,
  formatTime,
  formatDate,
  localizeDate,
  isEmpty,
  isString,
  isArray,
  isObject,
  isNumber,
  isInteger,
  isBoolean,
  isUndefined,
  isNull,
  isFunction,
  move,
  remove,
  replace,
  limit,
  uniquify,
  random,
  old,
  arrayFirst,
  arrayLast,
  pluck,
  merge,
  asset,
  emptyImage,
  storage,
  url,
  render,
  json,
  redirect,
  back,
  abort,
  status,
  cookie,
  stream,
  cleanupTranslationWatchers,
  route,
  routeIs,
  get,
  set,
  has,
  forget,
  validate,
  sanitizeBody,
  t,
  [SYM_TRANSLATE_SYNC]: translateSync,
  ruby,
  Locale,
  Session,
  Auth,
  DB,
  Job,
  Route,
  Socket,
  Log,
  Tracker,
  Mail,
  app
};