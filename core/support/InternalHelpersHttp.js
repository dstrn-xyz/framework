/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { closeSync, existsSync, openSync, readSync, unlinkSync } from 'node:fs';
import Config from './Config.js';
import { retainUploadedFile } from './RuntimeState.js';

export const UPLOAD_HEAD_BYTES = 4096;

export function readFileHead(filePath) {
  if (typeof filePath !== 'string' || !filePath) return null;
  let fd;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(UPLOAD_HEAD_BYTES);
    const read = readSync(fd, buf, 0, UPLOAD_HEAD_BYTES, 0);
    return buf.subarray(0, read);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { }
    }
  }
}

/**
 * determine whether an origin or url belongs to localhost or a private lan network
 * @param {string} origin - origin or url string
 * @returns {boolean}
 */
export function isLocalOrLanOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  try {
    const parsed = new URL(origin);
    const hostname = parsed.hostname.toLowerCase();

    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]') {
      return true;
    }
    if (hostname.endsWith('.local')) {
      return true;
    }
    if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) {
      return true;
    }
    if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) {
      return true;
    }
    if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(hostname)) {
      return true;
    }
    const match172 = hostname.match(/^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
    if (match172) {
      const octet = parseInt(match172[1], 10);
      if (octet >= 16 && octet <= 31) return true;
    }
    if (hostname.startsWith('fe80:') || hostname.startsWith('[fe80:')) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * test if ip is private or loopback
 * @param {string} ip - ip address string
 * @returns {boolean}
 */
function isPrivateOrLoopbackIp(ip) {
  if (!ip) return false;
  const clean = ip.replace(/^::ffff:/i, '');
  if (clean === '::1' || clean === '127.0.0.1' || clean === 'localhost') return true;
  if (/^127\./.test(clean)) return true;
  if (/^10\./.test(clean)) return true;
  if (/^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(clean)) return true;
  if (/^192\.168\./.test(clean)) return true;
  if (/^169\.254\./.test(clean)) return true;
  if (/^fc00:/i.test(clean) || /^fd[0-9a-f]{2}:/i.test(clean)) return true;
  if (/^fe80:/i.test(clean)) return true;
  return false;
}

/**
 * convert ipv4 string to 32 bit unsigned integer
 * @param {string} ip - ipv4 string
 * @returns {number|null}
 */
function ipToInt(ip) {
  const parts = ip.replace(/^::ffff:/i, '').split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (let i = 0; i < 4; i++) {
    const part = parts[i];
    if (!/^\d{1,3}$/.test(part)) return null;
    const p = parseInt(part, 10);
    if (p > 255) return null;
    num = (num << 8) + p;
  }
  return num >>> 0;
}

/**
 * compile cidr mask into matcher predicate
 * @param {string} cidr - cidr string like 10.0.0.0/8
 * @returns {function(string): boolean}
 */
function compileCidr(cidr) {
  const [range, bitsStr] = cidr.split('/');
  const bits = parseInt(bitsStr, 10);
  if (isNaN(bits) || bits < 0 || bits > 32) return () => false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  const ipNum = ipToInt(range);
  if (ipNum === null) return () => false;
  const targetNet = (ipNum & mask) >>> 0;
  return (ip) => {
    const n = ipToInt(ip);
    if (n === null) return false;
    return ((n & mask) >>> 0) === targetNet;
  };
}

const _trustPredicateCache = new Map();

/**
 * compile trust proxy configuration into predicate function
 * @param {boolean|string|string[]|number|Function} trustProxy
 * @returns {Function|null}
 */
export function compileTrustPredicate(trustProxy) {
  if (!trustProxy) return () => false;
  if (typeof trustProxy === 'function') return trustProxy;
  if (typeof trustProxy === 'number') return null;
  if (trustProxy === true || trustProxy === 'true') {
    return isPrivateOrLoopbackIp;
  }

  const cacheKey = Array.isArray(trustProxy) ? trustProxy.join(',') : String(trustProxy);
  let cached = _trustPredicateCache.get(cacheKey);
  if (cached) return cached;

  const trustedList = Array.isArray(trustProxy)
    ? trustProxy
    : (typeof trustProxy === 'string' ? trustProxy.split(',').map(s => s.trim()).filter(Boolean) : []);

  const exactSet = new Set();
  const predicates = [];
  for (const item of trustedList) {
    if (item === 'loopback' || item === 'private') {
      predicates.push(isPrivateOrLoopbackIp);
    } else if (item.includes('/')) {
      predicates.push(compileCidr(item));
    } else {
      exactSet.add(item.replace(/^::ffff:/i, ''));
    }
  }

  cached = (ip) => {
    const clean = ip.replace(/^::ffff:/i, '');
    if (exactSet.has(clean) || exactSet.has(ip)) return true;
    for (const p of predicates) {
      if (p(clean)) return true;
    }
    return false;
  };

  _trustPredicateCache.set(cacheKey, cached);
  return cached;
}

/**
 * validate websocket origin against allowed origins and app configuration
 * @param {string} origin - request origin header
 * @param {object} [app] - application instance
 * @returns {boolean}
 */
export function isAllowedSocketOrigin(origin, app) {
  if (!origin) return true;
  const appUrl = Config.get('app.url');
  let isMatch = false;
  if (appUrl) {
    try {
      const originUrl = new URL(origin);
      const appUrlObj = new URL(appUrl);
      if (originUrl.origin === appUrlObj.origin) {
        isMatch = true;
      } else {
        const isLoopback = (host) => host === 'localhost' || host === '127.0.0.1' || host === '::1';
        const hostnameMatches = originUrl.hostname === appUrlObj.hostname || (isLoopback(originUrl.hostname) && isLoopback(appUrlObj.hostname));
        if (hostnameMatches) {
          const configuredPort = String(Config.get('app.port', 8250));
          const originPort = originUrl.port || (originUrl.protocol === 'https:' ? '443' : '80');
          const appPort = appUrlObj.port || (appUrlObj.protocol === 'https:' ? '443' : '80');
          if (originPort === appPort || (originUrl.port === configuredPort && !appUrlObj.port)) {
            isMatch = true;
          }
        }
      }
    } catch { }
    if (!isMatch) {
      isMatch = origin === (appUrl.endsWith('/') ? appUrl.slice(0, -1) : appUrl);
    }
  }

  if (!isMatch) {
    const isLocal = isLocalOrLanOrigin(origin);
    const env = app?.env || Config.get('app.env');
    if (!(env === 'local' && isLocal)) {
      if (!appUrl && env !== 'local') {
        if (app?.logger) app.logger.warn(`[socket] APP_URL is unset in production; blocked websocket connection from origin: ${origin}`);
      } else if (app?.logger) {
        app.logger.warn(`[socket] cswsh attempt blocked from origin: ${origin}`);
      }
      return false;
    }
  }
  return true;
}

function _normalizeUploadedFile(file) {
  if (!file || typeof file !== 'object') return null;
  if (file.size === 0 && (!file.originalFilename || file.originalFilename === '')) {
    try {
      if (file.path && existsSync(file.path)) unlinkSync(file.path);
    } catch { }
    return null;
  }
  file.retain = function () { retainUploadedFile(this); return this; };
  if (Object.isExtensible(file) && !Object.hasOwn(file, 'sniffedHead')) {
    Object.defineProperty(file, 'sniffedHead', { value: readFileHead(file.path), enumerable: false, configurable: true });
  }
  return file;
}

/**
 * populate multipart body and files on request target
 * @param {object} target - request object
 * @param {object} fields - form fields
 * @param {object} files - uploaded files
 */
export function populateMultipart(target, fields, files) {
  target.body = {};
  for (const key in fields) {
    if (!Object.hasOwn(fields, key) || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    target.body[key] = fields[key].length === 1 ? fields[key][0] : fields[key];
  }
  if (!files) {
    target.files = undefined;
    return;
  }
  const cleaned = {};
  for (const key of Object.keys(files)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const fieldFiles = files[key];
    const isArr = Array.isArray(fieldFiles);
    const list = isArr ? fieldFiles : [fieldFiles];
    const validFiles = list.map(_normalizeUploadedFile).filter(Boolean);
    if (validFiles.length > 0) {
      cleaned[key] = isArr ? validFiles : validFiles[0];
    }
  }
  target.files = Object.keys(cleaned).length > 0 ? cleaned : undefined;
}
