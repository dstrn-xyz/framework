/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

const RE_HTML_SPECIAL = /[&<>"']/;

export function escapeHtml(value) {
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
}

const RE_JS_SPECIAL = /[\\'"\`$\n\r\t\b\f\0/\u2028\u2029]/;

/**
 * escape string for safe usage in javascript string literals and template strings
 * @param {*} value
 * @returns {string}
 */
export function escapeJs(value) {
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
}

// safeUrl only validates the scheme and relies on surrounding escaped output for quoting, attr output is already escaped so emit it through raw output syntax
export function safeUrl(value) {
  const clean = String(value ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  const normalized = clean.replace(/[\u0000-\u001f\u007f-\u009f\s]/g, '');
  return /^(javascript|data|vbscript):/i.test(normalized) ? '#' : clean;
}

export function attr(value) {
  return escapeHtml(String(value ?? ''))
    .replace(/ /g, '&#32;')
    .replace(/`/g, '&#96;')
    .replace(/=/g, '&#61;')
    .replace(/\t/g, '&#9;')
    .replace(/\n/g, '&#10;')
    .replace(/\r/g, '&#13;')
    .replace(/\f/g, '&#12;');
}
