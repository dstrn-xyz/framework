/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import net from 'net';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import LruMap from '../support/LruMap.js';
import { abort } from '../support/Helpers.js';
import app from '../facades/app.js';
import { getRequestHeader } from './RequestState.js';

function normalizeIp(ip) {
  if (typeof ip !== 'string') return ip;
  let str = ip.trim().toLowerCase();
  const bracketMatch = str.match(/^\[([a-f0-9:.]+)\](?::\d+)?$/);
  if (bracketMatch) {
    str = bracketMatch[1];
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(str)) {
    str = str.replace(/:\d+$/, '');
  }
  if (str.startsWith('::ffff:')) {
    const v4 = str.slice(7);
    if (net.isIPv4(v4)) return v4;
  }
  if (!net.isIPv6(str)) return str;
  const parts = str.split('::');
  let hextets = [];
  if (parts.length === 2) {
    const left = parts[0] ? parts[0].split(':') : [];
    const right = parts[1] ? parts[1].split(':') : [];
    const missing = 8 - (left.length + right.length);
    hextets = [...left, ...Array(missing).fill('0'), ...right];
  } else if (parts.length === 1) {
    hextets = str.split(':');
  }
  const nums = hextets.map(h => parseInt(h, 16) || 0);
  let bestStart = -1, bestLen = 0, curStart = -1, curLen = 0;
  for (let i = 0; i < 8; i++) {
    if (nums[i] === 0) {
      if (curStart === -1) curStart = i;
      curLen++;
      if (curLen > bestLen) {
        bestLen = curLen;
        bestStart = curStart;
      }
    } else {
      curStart = -1;
      curLen = 0;
    }
  }
  if (bestLen < 2) {
    return nums.map(n => n.toString(16)).join(':');
  }
  const left = nums.slice(0, bestStart).map(n => n.toString(16)).join(':');
  const right = nums.slice(bestStart + bestLen).map(n => n.toString(16)).join(':');
  return `${left}::${right}`;
}

export default class RateLimiter {
  #cleanupInterval;

  /**
   * @param {object} [options]
   * @param {number} [options.windowMs=60000] - time window in ms
   * @param {number} [options.max=60] - max requests per window
   * @param {string} [options.message='Too many requests'] - error message
   * @param {Function} [options.keyGenerator] - function(req) returning a string key, defaults to client ip
   * @param {string[]} [options.trustedProxies] - array of trusted proxy ip addresses for x-forwarded-for validation
   * @param {number} [options.maxEntries=100000] maximum distinct keys tracked before lru eviction
   */
  constructor(options = {}) {
    const coerce = (value) => (typeof value === 'string' && value.trim() !== '' ? Number(value) : value);
    const windowMs = coerce(options.windowMs ?? 60 * 1000);
    const max = coerce(options.max ?? 60);
    const maxEntries = coerce(options.maxEntries ?? 100000);
    for (const [name, value] of [['windowMs', windowMs], ['max', max], ['maxEntries', maxEntries]]) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new DiagnosticError(
          `rate limiter ${name} must be a positive number`,
          {
            for: name,
            received: String(value),
            expected: 'a positive finite number',
            tip: `pass a positive ${name} when constructing RateLimiter`
          }
        );
      }
    }
    this.windowMs = windowMs;
    this.max = max;
    this.message = options.message || 'Too many requests';
    this.trustedProxies = (options.trustedProxies || []).map(normalizeIp);
    this.maxEntries = maxEntries;
    this.headers = Boolean(options.headers);

    this.keyGenerator = options.keyGenerator || ((req) => {
      const socketIp = normalizeIp(req.ip || 'unknown');
      if (this.trustedProxies.length > 0 && this.trustedProxies.includes(socketIp)) {
        const rawForwarded = getRequestHeader(req, 'x-forwarded-for');
        const forwardedFor = Array.isArray(rawForwarded) ? rawForwarded.join(', ') : rawForwarded;
        if (typeof forwardedFor === 'string' && forwardedFor) {
          const ips = forwardedFor.split(',').map(ip => normalizeIp(ip.trim())).filter(Boolean);
          for (let i = ips.length - 1; i >= 0; i--) {
            if (!this.trustedProxies.includes(ips[i])) {
              return ips[i];
            }
          }
        }
      }
      return socketIp;
    });

    this.hits = new LruMap(this.maxEntries);
    this.#cleanupInterval = setInterval(() => this.#cleanup(), this.windowMs);
    if (this.#cleanupInterval.unref) this.#cleanupInterval.unref();

    const currentApp = app();
    if (currentApp && typeof currentApp.registerCleanup === 'function') {
      currentApp.registerCleanup(() => this.destroy());
    }
  }

  /**
   * returns a middleware function
   * @returns {Function} middleware (req, res, next)
   */
  middleware() {
    return (req, res, next) => {
      const key = this.keyGenerator(req);
      const now = Date.now();
      let record = this.hits.get(key);

      if (!record) {
        record = { count: 0, start: now };
        this.hits.set(key, record);
      }

      if (now - record.start > this.windowMs) {
        record.count = 0;
        record.start = now;
      }

      if (record.count >= this.max) {
        const retryAfter = Math.max(1, Math.ceil((record.start + this.windowMs - now) / 1000));
        const retryStr = String(retryAfter);
        if (typeof res.set === 'function') {
          res.set('Retry-After', retryStr);
          res.set('X-RateLimit-Limit', this.max);
          res.set('X-RateLimit-Remaining', 0);
        } else if (typeof res.setHeader === 'function') {
          res.setHeader('Retry-After', retryStr);
          res.setHeader('X-RateLimit-Limit', this.max);
          res.setHeader('X-RateLimit-Remaining', 0);
        }
        if (typeof res.abort === 'function') {
          return res.abort(429, this.message);
        }
        return abort(429, this.message);
      }

      record.count++;
      if (this.headers) {
        const remaining = Math.max(0, this.max - record.count);
        if (typeof res.set === 'function') {
          res.set('X-RateLimit-Limit', this.max);
          res.set('X-RateLimit-Remaining', remaining);
        } else if (typeof res.setHeader === 'function') {
          res.setHeader('X-RateLimit-Limit', this.max);
          res.setHeader('X-RateLimit-Remaining', remaining);
        }
      }
      return next();
    };
  }

  #cleanup() {
    const now = Date.now();
    for (const [key, record] of this.hits.entries()) {
      if (now - record.start > this.windowMs) {
        this.hits.delete(key);
      }
    }
  }

  /** stop the cleanup interval and clear all tracking data */
  destroy() {
    clearInterval(this.#cleanupInterval);
    this.hits.clear();
  }
}