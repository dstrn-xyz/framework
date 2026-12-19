/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getActiveApp, getActiveLogger } from './RuntimeRegistry.js';
import { isAppDebugEnabled } from './AppState.js';
import { isCodeFile, stripCodeExtension } from './InternalHelpersFs.js';

const configs = Object.create(null);
const NOT_FOUND = Symbol('configNotFound');
const getCache = new Map();

// seen is a traversal cycle guard for this call only, not stored state
function deepFreeze(obj, seen = new WeakSet()) {
  if (obj === null || typeof obj !== 'object' || seen.has(obj)) return obj;
  seen.add(obj);
  if (!Object.isFrozen(obj)) Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (val !== null && typeof val === 'object') {
      deepFreeze(val, seen);
    }
  }
  return obj;
}

/**
 * register a configuration namespace
 * @param {string} name - namespace key (e.g. 'app')
 * @param {object} config - configuration object
 */
function register(name, config) {
  const activeApp = getActiveApp();
  if (Object.hasOwn(configs, name) && activeApp && isAppDebugEnabled(activeApp)) {
    const logger = getActiveLogger() || console;
    logger.warn(`[config] overwriting configuration namespace '${name}'`);
  }
  configs[name] = deepFreeze(config);
  // every cached path may point into the replaced namespace so the whole cache goes
  getCache.clear();
}

/**
 * get a config value using dot notation
 * @param {string} key - dot separated path (e.g. 'database.host')
 * @param {*} [fallback=null] - returned if the key does not exist
 * @returns {*} the config value or fallback
 */
function resolvePath(key) {
  const firstDot = key.indexOf('.');
  if (firstDot === -1) {
    if (!Object.hasOwn(configs, key)) return NOT_FOUND;
    const value = configs[key];
    return value !== undefined ? value : NOT_FOUND;
  }

  const file = key.slice(0, firstDot);
  if (!Object.hasOwn(configs, file)) return NOT_FOUND;
  let value = configs[file];
  let start = firstDot + 1;

  while (true) {
    const dot = key.indexOf('.', start);
    const part = dot === -1 ? key.slice(start) : key.slice(start, dot);
    if (!value || !Object.prototype.hasOwnProperty.call(value, part)) return NOT_FOUND;
    value = value[part];
    if (dot === -1) break;
    start = dot + 1;
  }

  return value !== undefined ? value : NOT_FOUND;
}

function get(key, fallback = null) {
  if (typeof key !== 'string') return fallback;
  // configs are deep frozen at registration so a resolved reference stays valid until the next register or clear
  let value = getCache.get(key);
  if (value === undefined) {
    value = resolvePath(key);
    getCache.set(key, value);
  }
  return value === NOT_FOUND ? fallback : value;
}

/**
 * resolve the first defined value among dot notation keys
 * @param {...string} keys - candidate keys in priority order
 * @returns {*} first resolved value, or null when no key resolves
 */
function resolveFirst(...keys) {
  for (const key of keys) {
    if (typeof key !== 'string') continue;
    const value = get(key, NOT_FOUND);
    if (value !== NOT_FOUND) return value;
  }
  return null;
}

/**
 * check whether a dot noted config path is registered
 * @param {string} key - dot separated path (e.g. 'database.host')
 * @returns {boolean} true if the path resolves to an existing property
 */
function has(key) {
  if (typeof key !== 'string') return false;
  return resolvePath(key) !== NOT_FOUND;
}

/**
 * remove every registered configuration namespace
 */
function clear() {
  for (const key of Object.keys(configs)) {
    delete configs[key];
  }
  getCache.clear();
}

/**
 * load every .js config file in a directory as a namespace named by its filename
 * @param {string} configDir - directory to scan
 * @param {object} [logger=null] - optional logger receiving one error line per failed file
 * @returns {Promise<void>} resolves when the directory is loaded, missing directory is a no-op
 */
async function loadDirectory(configDir, logger = null) {
  if (!fs.existsSync(configDir)) return;
  const files = await fs.promises.readdir(configDir);
  const failures = [];
  for (const file of files) {
    if (!isCodeFile(file) || file.startsWith('.')) continue;
    const configName = stripCodeExtension(file);
    const configPath = path.join(configDir, file);
    try {
      const { default: configModule } = await import(pathToFileURL(configPath).href);
      if (configModule === undefined) throw new Error('missing default export');
      register(configName, configModule);
    } catch (e) {
      if (logger) {
        logger.error(`failed to load config/${file}: ${e.message}`);
      } else {
        failures.push(`${file}: ${e.message}`);
      }
    }
  }
  // without a logger there is nowhere to report to, so failures surface as one aggregated throw instead of vanishing
  if (failures.length > 0) {
    throw new Error(`failed to load config files: ${failures.join('; ')}`);
  }
}

export default { register, get, has, clear, loadDirectory, resolveFirst };