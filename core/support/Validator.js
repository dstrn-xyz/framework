/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Env from './Env.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { isEmpty, isString, isNumber, isInteger, isBoolean } from './Helpers.js';
import { readFileHead, UPLOAD_HEAD_BYTES } from './InternalHelpersHttp.js';
import { canonicalExtension, extensionForMime, mimeForExtension } from './MimeTypes.js';

// sentinel fallback for Env.parseBoolean so unrecognized text stays
// distinguishable from a parsed false (passing undefined would trigger
// the fallback default parameter instead)
export const UNRECOGNIZED_BOOLEAN = Symbol('unrecognizedBoolean');

const SNIFFABLE_TOKENS = new Set(['png', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'tiff', 'avif', 'svg', 'pdf', 'html', 'xml', 'mp4', 'mp3', 'wav', 'heic', 'rar', 'webm', 'zip']);

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'mif2', 'msf1']);

function sniffHeadType(head) {
  if (!head || head.length === 0) return 'unknown';
  const startsWith = (sig, offset = 0) => sig.every((b, i) => head[offset + i] === b);
  const asciiAt = (offset, len) => head.subarray(offset, offset + len).toString('latin1');
  if (head.length >= 8 && startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png';
  if (head.length >= 3 && startsWith([0xff, 0xd8, 0xff])) return 'jpeg';
  if (head.length >= 6 && (asciiAt(0, 6) === 'GIF87a' || asciiAt(0, 6) === 'GIF89a')) return 'gif';
  if (head.length >= 12 && asciiAt(0, 4) === 'RIFF' && asciiAt(8, 4) === 'WEBP') return 'webp';
  if (head.length >= 12 && (asciiAt(0, 4) === 'RIFF' || asciiAt(0, 4) === 'RIFX') && asciiAt(8, 4) === 'WAVE') return 'wav';
  if (head.length >= 3 && asciiAt(0, 3) === 'ID3') return 'mp3';
  if (head.length >= 4 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0 && ((head[1] >> 3) & 0x3) !== 1 && ((head[1] >> 1) & 0x3) !== 0 && ((head[2] >> 4) & 0xf) !== 0xf && ((head[2] >> 2) & 0x3) !== 3) return 'mp3';
  if (head.length >= 7 && asciiAt(0, 4) === 'Rar!' && head[4] === 0x1a && head[5] === 0x07 && (head[6] === 0x00 || head[6] === 0x01)) return 'rar';
  if (head.length >= 2 && asciiAt(0, 2) === 'BM') return 'bmp';
  if (head.length >= 4 && startsWith([0x00, 0x00, 0x01, 0x00])) return 'ico';
  if (head.length >= 4 && (startsWith([0x49, 0x49, 0x2a, 0x00]) || startsWith([0x4d, 0x4d, 0x00, 0x2a]))) return 'tiff';
  if (head.length >= 5 && asciiAt(0, 5) === '%PDF-') return 'pdf';
  if (head.length >= 4 && startsWith([0x50, 0x4b]) && startsWith([0x03, 0x04], 2)) return 'zip';
  if (head.length >= 4 && startsWith([0x50, 0x4b]) && (startsWith([0x05, 0x06], 2) || startsWith([0x07, 0x08], 2))) return 'zip';
  if (head.length >= 8 && startsWith([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) return 'ole';
  if (head.length >= 12 && asciiAt(4, 4) === 'ftyp') {
    const brand = asciiAt(8, 4);
    if (brand === 'avif' || brand === 'avis') return 'avif';
    if (HEIC_BRANDS.has(brand)) return 'heic';
    return 'mp4';
  }
  if (head.length >= 4 && startsWith([0x1a, 0x45, 0xdf, 0xa3])) return 'webm';
  let text = head.toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const trimmed = text.replace(/^\s+/, '');
  if (trimmed.startsWith('<')) {
    let rest = trimmed;
    if (rest.startsWith('<?xml')) {
      const end = rest.indexOf('?>');
      rest = end >= 0 ? rest.slice(end + 2).replace(/^\s+/, '') : '';
    }
    let stripping = true;
    while (stripping) {
      if (rest.startsWith('<!--')) {
        const end = rest.indexOf('-->');
        if (end < 0) { rest = ''; break; }
        rest = rest.slice(end + 3).replace(/^\s+/, '');
        continue;
      }
      if (/^<!doctype[^>]*>/i.test(rest)) {
        rest = rest.replace(/^<!doctype[^>]*>/i, '').replace(/^\s+/, '');
        continue;
      }
      stripping = false;
    }
    if (/^<svg(?=[\s/>])/i.test(rest)) return 'svg';
    if (trimmed.startsWith('<?xml')) return 'xml';
    return 'html';
  }
  for (let i = 0; i < head.length; i++) {
    const b = head[i];
    if (b === 0 || b < 9 || (b > 13 && b < 32) || b === 127) return 'unknown';
  }
  return 'txt';
}

function headBytesOf(file) {
  if (!file || typeof file !== 'object') return null;
  if (Buffer.isBuffer(file)) return file.subarray(0, UPLOAD_HEAD_BYTES);
  if (file instanceof Uint8Array) return Buffer.from(file.slice(0, UPLOAD_HEAD_BYTES));
  if (Buffer.isBuffer(file.sniffedHead)) return file.sniffedHead;
  if (file.sniffedHead instanceof Uint8Array) return Buffer.from(file.sniffedHead.slice(0, UPLOAD_HEAD_BYTES));
  for (const key of ['buffer', 'data', 'content', 'head', 'bytes']) {
    const value = file[key];
    if (Buffer.isBuffer(value)) return value.subarray(0, UPLOAD_HEAD_BYTES);
    if (value instanceof Uint8Array) return Buffer.from(value.slice(0, UPLOAD_HEAD_BYTES));
    if (typeof value === 'string' && value.length > 0) return Buffer.from(value.slice(0, UPLOAD_HEAD_BYTES), 'utf8');
  }
  if (typeof file.path === 'string' && file.path) return readFileHead(file.path);
  return null;
}

/**
 * validate data against rules with optional custom messages
 * @param {object|Request} dataOrReq - key/value pairs to validate or request object with body and files
 * @param {object} rules - field rules as pipe-separated strings (e.g. 'required|email|min:3')
 * @param {object} [messages={}] - custom messages keyed by 'field.rule', 'rule', or 'field'
 * @returns {{passes: Function, fails: Function, errors: Function, first: Function, all: Function}}
 */
export function validate(dataOrReq, rules, messages = {}) {
  let data = dataOrReq;
  let files = {};

  if (dataOrReq && typeof dataOrReq === 'object' && 'body' in dataOrReq) {
    data = dataOrReq.body || {};
    files = dataOrReq.files || {};
  }

  const errors = {};

  const parseSize = (sizeStr) => {
    const match = String(sizeStr).match(/^(\d+(?:\.\d+)?)(kb|mb|gb)?$/i);
    if (!match) return parseInt(sizeStr);
    const value = parseFloat(match[1]);
    const unit = (match[2] || '').toLowerCase();
    if (unit === 'kb') return value * 1024;
    if (unit === 'mb') return value * 1024 * 1024;
    if (unit === 'gb') return value * 1024 * 1024 * 1024;
    return value;
  };

  const getFileList = (field) => {
    const val = files[field];
    if (Array.isArray(val)) return val;
    if (val && typeof val === 'object') return [val];
    return [];
  };

  const validators = {
    required: (value) => !isEmpty(value),
    string: (value) => isString(value),
    number: (value) => {
      if (isNumber(value)) return true;
      if (isString(value) && value.trim() !== '') return !isNaN(Number(value));
      return false;
    },
    integer: (value) => {
      if (isInteger(value)) return true;
      if (isString(value) && value.trim() !== '') {
        const n = Number(value);
        return Number.isInteger(n);
      }
      return false;
    },
    boolean: (value) => {
      if (isBoolean(value)) return true;
      if (isString(value)) {
        return Env.parseBoolean(value, UNRECOGNIZED_BOOLEAN) !== UNRECOGNIZED_BOOLEAN;
      }
      if (typeof value === 'number') return value === 1 || value === 0;
      return false;
    },
    array: (value) => Array.isArray(value),
    email: (value) => {
      if (!isString(value)) return false;
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
    },
    min: (value, param, field) => {
      if (Array.isArray(value)) return value.length >= parseInt(param);
      if (isNumber(value)) return value >= parseFloat(param);
      if (isString(value)) {
        const fieldRules = rules[field] ? rules[field].split('|').map(r => r.split(':')[0]) : [];
        const hasNumberRule = fieldRules.includes('number') || fieldRules.includes('integer');
        if (hasNumberRule) {
          return Number(value) >= parseFloat(param);
        }
        return value.length >= parseInt(param);
      }
      return false;
    },
    max: (value, param, field) => {
      if (Array.isArray(value)) return value.length <= parseInt(param);
      if (isNumber(value)) return value <= parseFloat(param);
      if (isString(value)) {
        const fieldRules = rules[field] ? rules[field].split('|').map(r => r.split(':')[0]) : [];
        const hasNumberRule = fieldRules.includes('number') || fieldRules.includes('integer');
        if (hasNumberRule) {
          return Number(value) <= parseFloat(param);
        }
        return value.length <= parseInt(param);
      }
      return false;
    },
    in: (value, param) => param.split(',').map(s => s.trim()).includes(String(value)),
    not_in: (value, param) => !param.split(',').map(s => s.trim()).includes(String(value)),
    nullable: (_) => true,
    file: (_, __, field) => getFileList(field).length > 0,
    file_required: (_, __, field) => getFileList(field).length > 0,
    file_size: (_, param, field) => {
      const fileList = getFileList(field);
      if (fileList.length === 0) return true;
      const maxSize = parseSize(param);
      return fileList.every(f => f.size <= maxSize);
    },
    file_min_size: (_, param, field) => {
      const fileList = getFileList(field);
      if (fileList.length === 0) return true;
      const minSize = parseSize(param);
      return fileList.every(f => f.size >= minSize);
    },
    file_mimes: (_, param, field) => {
      const fileList = getFileList(field);
      if (fileList.length === 0) return true;
      const allowedTokens = new Set();
      const allowedMimes = new Set();
      for (const raw of String(param || '').split(',')) {
        const entry = raw.trim().toLowerCase();
        if (!entry) continue;
        allowedMimes.add(entry);
        if (entry.includes('/')) {
          const token = extensionForMime(entry);
          if (token) allowedTokens.add(token);
        } else {
          allowedTokens.add(canonicalExtension(entry));
          const mappedMime = mimeForExtension(entry);
          if (mappedMime) allowedMimes.add(mappedMime);
        }
      }
      const sniffRequired = [...allowedTokens].some(t => SNIFFABLE_TOKENS.has(t));
      return fileList.every(f => {
        const filename = typeof f?.originalFilename === 'string' ? f.originalFilename
          : (typeof f?.filename === 'string' ? f.filename : '');
        let ext = null;
        if (filename) {
          const base = filename.split(/[\\/]/).pop() || '';
          const dot = base.lastIndexOf('.');
          if (dot <= 0 || dot === base.length - 1) return false;
          ext = base.slice(dot + 1).toLowerCase();
          if (!allowedTokens.has(canonicalExtension(ext)) && !allowedMimes.has(ext)) return false;
        }
        const rawType = f?.headers?.['content-type'] ?? f?.headers?.['Content-Type'] ?? f?.contentType ?? f?.mimetype ?? '';
        const mime = String(rawType).split(';')[0].trim().toLowerCase();
        const hasMime = mime !== '' && mime !== 'application/octet-stream' && mime !== 'binary/octet-stream';
        const extToken = ext ? canonicalExtension(ext) : null;
        const strictMime = extToken ? SNIFFABLE_TOKENS.has(extToken) : sniffRequired;
        // unmapped declared types pass when the extension is not sniffable
        if (hasMime && (strictMime || extensionForMime(mime)) && !allowedMimes.has(mime) && !allowedTokens.has(extensionForMime(mime) || '')) return false;
        const head = headBytesOf(f);
        const sniffToken = head ? sniffHeadType(head) : null;
        // when no head bytes are reachable only strict declared agreement can pass
        if (head && strictMime) {
          const sniffMatches = extToken ? sniffToken === extToken : allowedTokens.has(sniffToken);
          if (!sniffMatches) return false;
        }
        if (!ext && !hasMime) {
          if (!head || !allowedTokens.has(sniffToken)) return false;
        }
        return true;
      });
    },
    file_max_count: (_, param, field) => {
      const fileList = getFileList(field);
      if (fileList.length === 0) return true;
      return fileList.length <= parseInt(param);
    },
    file_min_count: (_, param, field) => {
      const fileList = getFileList(field);
      return fileList.length >= parseInt(param);
    },
  };

  const msgObj = messages && typeof messages === 'object' ? messages : {};

  const formatMessage = (template, field, ruleName, ruleParam) => {
    let result = String(template);
    result = result.replace(/:attribute|:field/g, () => field);
    if (ruleParam !== undefined && ruleParam !== null) {
      result = result.replace(/:param/g, () => ruleParam);
      result = result.replaceAll(`:${ruleName}`, () => ruleParam);
    }
    return result;
  };

  const addError = (field, ruleName, ruleParam) => {
    const customKey = `${field}.${ruleName}`;
    const template = (Object.hasOwn(msgObj, customKey) ? msgObj[customKey] : null) ??
      (Object.hasOwn(msgObj, ruleName) ? msgObj[ruleName] : null) ??
      (Object.hasOwn(msgObj, field) ? msgObj[field] : null);
    let message;
    if (template) {
      message = formatMessage(template, field, ruleName, ruleParam);
    } else if (ruleName.startsWith('file_')) {
      const friendlyName = ruleName.replace('file_', '').replace('_', ' ');
      message = ruleParam
        ? `${field} ${friendlyName} validation failed (${ruleParam})`
        : `${field} ${friendlyName} validation failed`;
    } else {
      message = `${field} failed validation for ${ruleName}`;
    }
    if (!Object.hasOwn(errors, field)) errors[field] = [];
    errors[field].push(message);
  };

  Object.entries(rules).forEach(([field, ruleStr]) => {
    const value = data[field];
    const ruleList = ruleStr.split('|');

    if (ruleList.includes('nullable') && isEmpty(value)) return;

    for (const rule of ruleList) {
      let [ruleName, ruleParam] = rule.split(':');

      if (ruleName === 'nullable') continue;

      const validatorFn = validators[ruleName];
      if (!validatorFn) {
        const known = Object.keys(validators).join(', ');
        throw new DiagnosticError(
          `validator not implemented`,
          {
            for: 'ruleName',
            received: ruleName,
            expected: `one of: ${known}`,
            tip: `add a "${ruleName}" entry to validators{} or check the rule spelling in your validation rules string`
          }
        );
      }

      const valid = ruleParam ? validatorFn(value, ruleParam, field) : validatorFn(value, null, field);
      if (!valid) {
        addError(field, ruleName, ruleParam);
      }
    }
  });

  return {
    passes: () => Object.keys(errors).length === 0,
    fails: () => Object.keys(errors).length > 0,
    errors: () => errors,
    first: (field) => (Object.hasOwn(errors, field) ? (errors[field]?.[0] ?? null) : null),
    all: () => errors
  };
}
