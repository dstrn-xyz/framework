/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import fs from 'fs';
import path from 'path';
import { getLoadedEnvKeys } from './RuntimeRegistry.js';

const env = Object.create(null);
const loadedKeys = getLoadedEnvKeys();

/**
 * parse a value as a boolean
 * @param {*} value - value to parse, strings are matched case-insensitively against true/false spellings
 * @param {boolean} [fallback=false] - returned for empty or unrecognized input
 * @returns {boolean} the parsed boolean or fallback
 */
function parseBoolean(value, fallback = false) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') return true;
    if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') return false;
    return fallback;
  }
  return Boolean(value);
}

function parsePrimitive(val) {
  if (typeof val !== 'string') return val;
  if (val.length <= 5) {
    const lower = val.toLowerCase();
    if (lower === 'true') return true;
    if (lower === 'false') return false;
    if (lower === 'null') return null;
  }
  // digit strings with a leading zero stay strings so codes like 00123 survive intact
  if (/^-?\d+$/.test(val) && !/^-?0\d+$/.test(val)) {
    const num = parseInt(val, 10);
    if (Number.isSafeInteger(num)) {
      return num;
    }
  }
  return val;
}

const KNOWN_ENVS = new Set(['local', 'production', 'testing']);
let envNameWarned = false;

/**
 * resolve an environment name with the same rule the app boot uses
 * unknown or missing names become production, unknown names warn once
 * @param {*} raw - candidate environment name
 * @returns {string} resolved environment name
 */
function resolveEnvName(raw) {
  if (KNOWN_ENVS.has(raw)) return raw;
  if (raw !== undefined && raw !== null && raw !== '' && !envNameWarned) {
    envNameWarned = true;
    console.warn(`[env] unknown environment "${raw}", treating as production`);
  }
  return 'production';
}

/**
 * resolve the env file for a project base path from APP_ENV
 * testing loads .env.testing and ignores .env completely, every other value loads .env
 * @param {string} basePath - project base path
 * @returns {string} resolved env file path
 */
function resolveEnvFile(basePath) {
  return path.join(basePath, process.env.APP_ENV === 'testing' ? '.env.testing' : '.env');
}

/**
 * list keys currently loaded from env files
 * @returns {string[]} copy of the loaded key names
 */
function loadedEnvKeys() {
  return [...loadedKeys];
}

/** 
 * load .env file
 * @param {string} envFile - path to .env file
 */
function load(envFile = '.env') {
  if (!fs.existsSync(envFile)) {
    return;
  }

  const content = fs.readFileSync(envFile, 'utf8');
  const lines = content.replace(/\r/g, '').split('\n');
  const entryRe = /^\s*(?:export\s+)?([\w_]+)\s*=(.*)$/;

  const quotedValue = (value, quote) => {
    const closeIdx = value.lastIndexOf(quote);
    if (closeIdx <= 0) return null;
    const rest = value.slice(closeIdx + 1).trim();
    if (rest !== '' && !rest.startsWith('#')) return null;
    return value.slice(1, closeIdx);
  };

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(entryRe);
    if (!match) continue;

    const key = match[1];
    let rawVal = match[2];
    let value = rawVal.trim();

    if (value.startsWith('"') && quotedValue(value, '"') === null) {
      // a double quoted value may span lines, scan ahead until the closing quote
      // gives up at the next entry shaped line so following keys are never swallowed
      let combined = value;
      let end = i;
      while (end + 1 < lines.length && !entryRe.test(lines[end + 1])) {
        end++;
        combined += `\n${lines[end]}`;
        if (quotedValue(combined, '"') !== null) break;
      }
      if (quotedValue(combined, '"') !== null) {
        value = combined;
        i = end;
      }
    }

    if (value.startsWith('"')) {
      const unquoted = quotedValue(value, '"');
      if (unquoted !== null) {
        value = unquoted.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\t/g, '\t');
      }
    } else if (value.startsWith("'")) {
      const unquoted = quotedValue(value, "'");
      if (unquoted !== null) {
        value = unquoted;
      }
    } else {
      const hashMatch = rawVal.match(/\s+#/);
      if (hashMatch) {
        rawVal = rawVal.slice(0, hashMatch.index);
      }
      value = parsePrimitive(rawVal.trim());
    }

    const isHostVar = Object.prototype.hasOwnProperty.call(process.env, key) && !loadedKeys.has(key);
    if (isHostVar) {
      env[key] = parsePrimitive(process.env[key]);
    } else {
      process.env[key] = value === null ? '' : String(value);
      env[key] = value;
      loadedKeys.add(key);
    }
  }
}

/**
 * reload .env file, dropping every key the previous load set
 * @param {string} [envFile=.env] - path to .env file
 */
function reload(envFile = '.env') {
  // a fresh load earns a fresh warning so warn-once never latches across reloads
  envNameWarned = false;
  for (const key of loadedKeys) {
    delete process.env[key];
  }
  loadedKeys.clear();
  Object.keys(env).forEach(key => delete env[key]);
  load(envFile);
}

/**
 * get environment variable with optional fallback
 * note: Env.value() should always be used over process.env directly
 * @param {string} key - env variable name (e.g. 'DB_HOST')
 * @param {*} [fallback=null] - returned if the key is not set
 * @returns {string|number|boolean|null} parsed env value
 */
function value(key, fallback = null) {
  if (Object.hasOwn(env, key)) return env[key];
  if (Object.hasOwn(process.env, key) && process.env[key] !== undefined) {
    return parsePrimitive(process.env[key]);
  }
  return fallback;
}

export { resolveEnvName, resolveEnvFile, loadedEnvKeys };
export default { value, reload, load, parseBoolean, resolveEnvName, resolveEnvFile, loadedEnvKeys };