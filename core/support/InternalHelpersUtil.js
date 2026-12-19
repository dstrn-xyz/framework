/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import path from 'node:path';

/**
 * sort array elements naturally by embedded numbers
 * @param {string} a - first string
 * @param {string} b - second string
 * @returns {number} sort comparison result
 */
export function naturalSort(a, b) {
  const an = a.match(/\d+/g) || [];
  const bn = b.match(/\d+/g) || [];
  const minLen = Math.min(an.length, bn.length);
  for (let i = 0; i < minLen; i++) {
    const diff = parseInt(an[i], 10) - parseInt(bn[i], 10);
    if (diff) return diff;
  }
  if (an.length !== bn.length) return an.length - bn.length;
  return a.localeCompare(b);
}

/**
 * resolve caller file and line callsite for debugging
 * @returns {string|null} callsite formatted as file:line
 */
export function getCallerCallSite() {
  const orig = Error.prepareStackTrace;
  const origLimit = Error.stackTraceLimit;
  try {
    Error.stackTraceLimit = 8;
    Error.prepareStackTrace = (_, stack) => stack;
    const err = new Error();
    const frames = err.stack;
    if (Array.isArray(frames)) {
      for (let i = 0; i < frames.length; i++) {
        const file = frames[i].getFileName();
        if (!file) continue;
        if (file.startsWith('node:') || file.includes('internal/') || file.includes('node_modules') || file.includes('/core/') || file.includes('\\core\\')) continue;
        const line = frames[i].getLineNumber();
        const cleanFile = file
          .replace(/\.[a-f0-9]{32,64}\.hot\.[a-z]+$/i, '.js')
          .replace(/\.hot\.[a-z]+$/i, '.js')
          .replace(/\?.*$/, '');
        return `${path.basename(cleanFile)}:${line}`;
      }
    }
  } catch {
    return null;
  } finally {
    Error.prepareStackTrace = orig;
    Error.stackTraceLimit = origLimit;
  }
  return null;
}

/**
 * safely decode uri component without throwing URIError
 * @param {string} value
 * @returns {string}
 */
export function safeDecodeURI(value) {
  if (value === undefined || value === null) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * calculate levenshtein edit distance between two strings
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ai = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ai === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[n];
}

/**
 * clone rows preserving query metadata properties
 * @param {Array<object>|object} rows - result rows or result header
 * @returns {Array<object>|object} cloned rows or original result
 */
function deepCloneRow(row) {
  try {
    return structuredClone(row);
  } catch {
    return { ...row };
  }
}

export function cloneRows(rows) {
  if (!Array.isArray(rows)) {
    return rows && typeof rows === 'object' ? deepCloneRow(rows) : rows;
  }
  const len = rows.length;
  const out = new Array(len);
  for (let i = 0; i < len; i++) {
    const r = rows[i];
    out[i] = r && typeof r === 'object' && !Array.isArray(r) ? deepCloneRow(r) : r;
  }
  if (rows.insertId !== undefined) out.insertId = rows.insertId;
  if (rows.affectedRows !== undefined) out.affectedRows = rows.affectedRows;
  if (rows.changedRows !== undefined) out.changedRows = rows.changedRows;
  return out;
}

export function parseDate(input) {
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
}

export function normalizeDotName(name) {
  if (typeof name !== 'string') return name;
  return (name.includes('/') || name.includes('\\'))
    ? name.replace(/[/\\]+/g, '.')
    : name;
}
