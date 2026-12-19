/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import querystring from 'querystring';
import crypto from 'crypto';
import Session from '../session/Session.js';
import Config from '../support/Config.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { compileTrustPredicate, populateMultipart, csrfSignature, generateCsrfToken } from '../support/InternalHelpers.js';
import { readHeaders } from '../transports/TransportCommon.js';
import { lazyImport } from '../support/Lazy.js';
import { buildCookieOptions } from '../support/CookieOptions.js';
import RequestTracker from '../diagnostics/RequestTracker.js';
import {
  SYM_CTX_MARKER,
  getCtxState,
  isCtxAborted,
  isCtxOversize
} from './HttpState.js';
import {
  SYM_REQUEST_STATE,
  createRequestCold,
  getRequestHeader,
  getRequestCookie,
  decodeCookieValue,
  MAX_COOKIE_KEY_LENGTH
} from './RequestState.js';
const CSRF_WINDOW_MS = 6 * 60 * 60 * 1000;
const CSRF_DRIFT_WINDOW_MS = 60 * 1000;
const CSRF_SECRET_TTL_MS = 7 * 24 * 60 * 60 * 1000;
let MAX_BODY_SIZE = (parseInt(Config.get('app.maxBodySize')) || 1) * 1024 * 1024;
let MAX_UPLOAD_SIZE = (parseInt(Config.get('app.maxUploadSize')) || 50) * 1024 * 1024;

const resolvedPromise = Promise.resolve();
const emptyParams = Object.freeze({});

export default class Request {
  /**
   * set the process wide body and upload size limits, in megabytes
   * @param {object} [options={}] - options with maxBodySize and maxUploadSize in mb, config values when omitted
   */
  static configureLimits(options = {}) {
    MAX_BODY_SIZE = (parseInt(options.maxBodySize ?? Config.get('app.maxBodySize')) || 1) * 1024 * 1024;
    MAX_UPLOAD_SIZE = (parseInt(options.maxUploadSize ?? Config.get('app.maxUploadSize')) || 50) * 1024 * 1024;
  }

  /** @returns {number} current request body size limit in bytes */
  static get maxBodySize() {
    return MAX_BODY_SIZE;
  }

  /** @returns {number} current upload size limit in bytes */
  static get maxUploadSize() {
    return MAX_UPLOAD_SIZE;
  }

  #state;

  get [SYM_REQUEST_STATE]() {
    return #state in this ? this.#state : undefined;
  }

  set [SYM_REQUEST_STATE](value) {
    this.#state = value;
  }

  /**
   * wrap a raw transport request bound to an app instance
   * @param {object} rawReq - raw request from the transport layer
   * @param {object} app - app instance handling the request
   */
  constructor(rawReq, app) {
    const st = {
      app,
      res: undefined,
      transport: null,
      native: false,
      headers: null,
      ip: null,
      csrf: true,
      log: false,
      cold: null
    };
    this[SYM_REQUEST_STATE] = st;
    this.method = '';
    this.url = '';
    this.path = '';
    this.originalUrl = '';
    this.params = emptyParams;
    this.routeName = undefined;

    if (!rawReq) {
      return;
    }

    if (rawReq[SYM_CTX_MARKER]) {
      st.transport = rawReq;
      st.native = true;
      this.method = rawReq.method || '';
      this.url = rawReq.url || '';
      this.path = rawReq.path || '';
      this.originalUrl = rawReq.originalUrl || this.url;
    } else {
      st.transport = rawReq;
      st.native = false;
      this.method = rawReq.method || '';
      this.url = rawReq.url || '';
      const qIdx = this.url.indexOf('?');
      const rawPath = rawReq.path || (qIdx === -1 ? this.url : this.url.slice(0, qIdx));
      this.path = rawPath.length > 1 && rawPath.charCodeAt(rawPath.length - 1) === 47 ? rawPath.slice(0, -1) : rawPath;
      this.originalUrl = this.url;
      if (rawReq.headers) st.headers = rawReq.headers;
      if (rawReq.user !== undefined) this.user = rawReq.user;
    }
  }

  #cold() {
    return this.#state.cold ??= createRequestCold();
  }

  static #decodeBody(data, contentType) {
    if (contentType === 'application/json') {
      try {
        return JSON.parse(data || '{}');
      } catch {
        throw new DiagnosticError('malformed JSON in request body', {
          status: 400,
          for: 'body',
          received: typeof data === 'string' ? data.slice(0, 100) : String(data),
          expected: 'valid JSON string',
          tip: 'ensure request body is formatted as valid JSON'
        });
      }
    }
    if (contentType === 'application/x-www-form-urlencoded') {
      return querystring.parse(data);
    }
    return data;
  }

  static #createBodyTooLargeError(received, expected) {
    return new DiagnosticError('request body too large', {
      status: 413,
      for: 'body',
      received: typeof received === 'number' ? `${received} bytes` : `${received}`,
      expected: `at most ${expected} bytes`,
      tip: 'lower the body size in the client or raise app.maxBodySize/app.maxUploadSize in config/app.js'
    });
  }

  static #readonlyError(prop) {
    return DiagnosticError.readonly('request', prop);
  }

  static #normalizeMultipartHeaders(rawReq) {
    if (rawReq?.headers?.['content-type']) {
      rawReq.headers['content-type'] = rawReq.headers['content-type'].replace(/\s*;\s*/g, '; ');
    }
  }

  #parseCookies() {
    const cookieHeader = getRequestHeader(this, 'cookie') || '';
    const cookies = {};
    if (!cookieHeader) return cookies;
    cookieHeader.split(';').forEach(c => {
      const [k, ...v] = c.trim().split('=');
      if (!k || k.length > MAX_COOKIE_KEY_LENGTH) return;
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') return;
      const raw = (v || []).join('=') || '';
      const val = decodeCookieValue(raw);
      if (val !== undefined && !Object.hasOwn(cookies, k)) {
        cookies[k] = val;
      }
    });
    return cookies;
  }

  async #parseNativeMultipart(maxSize) {
    const transport = this.#state.transport;
    if (isCtxOversize(transport)) {
      this.body = {};
      this.files = undefined;
      return Promise.reject(Request.#createBodyTooLargeError(maxSize, maxSize));
    }
    const nodeReq = this.createReadableStream();
    if (!nodeReq) {
      this.body = {};
      this.files = undefined;
      return resolvedPromise;
    }
    Request.#normalizeMultipartHeaders(nodeReq);
    const multiparty = await lazyImport('multiparty');
    const form = new multiparty.Form({ maxFilesSize: maxSize });
    return new Promise((resolve, reject) => {
      form.parse(nodeReq, (err, fields, files) => {
        if (!err) {
          populateMultipart(this, fields, files);
          return resolve();
        }
        this.body = {};
        this.files = undefined;
        if (isCtxOversize(transport) || (err.message && err.message.includes('request body too large'))) {
          return reject(Request.#createBodyTooLargeError(maxSize, maxSize));
        }
        if (isCtxAborted(transport)) {
          return reject(Request.#createBodyTooLargeError(maxSize, maxSize));
        }
        reject(err);
      });
    });
  }

  #parseNativeBuffer(maxSize, contentType) {
    const transport = this.#state.transport;
    const promise = getCtxState(transport)?.promise || resolvedPromise;
    return promise.then(() => {
      if (isCtxOversize(transport)) {
        this.body = {};
        throw Request.#createBodyTooLargeError(maxSize, maxSize);
      }
      if (isCtxAborted(transport)) {
        this.body = {};
        throw Request.#createBodyTooLargeError(maxSize, maxSize);
      }
      const ctxState = getCtxState(transport);
      const chunks = ctxState?.chunks || [];
      const totalSize = chunks.reduce((acc, c) => acc + c.length, 0);
      if (totalSize > maxSize) {
        this.body = {};
        throw Request.#createBodyTooLargeError(totalSize, maxSize);
      }
      const data = (chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)).toString();
      this.body = Request.#decodeBody(data, contentType);
    }).catch(err => {
      this.body = {};
      this.files = undefined;
      throw err;
    });
  }

  async #parseNodeMultipart(rawReq, maxSize) {
    Request.#normalizeMultipartHeaders(rawReq);
    const multiparty = await lazyImport('multiparty');
    const form = new multiparty.Form({ maxFilesSize: maxSize });
    return new Promise((resolve, reject) => {
      form.parse(rawReq, (err, fields, files) => {
        if (err) {
          this.body = {};
          this.files = undefined;
          if (err.status === 413 || err.statusCode === 413 || (err.message && err.message.includes('maxFilesSize'))) {
            return reject(Request.#createBodyTooLargeError(maxSize, maxSize));
          }
          return reject(err);
        }
        populateMultipart(this, fields, files);
        resolve();
      });
    });
  }

  #parseNodeBuffer(rawReq, maxSize, contentType) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let size = 0;
      rawReq.on('data', chunk => {
        size += chunk.length;
        if (size > maxSize) {
          // pause instead of destroying the socket so the 413 response can be flushed with connection close
          if (typeof rawReq.pause === 'function') rawReq.pause();
          try { this.res?.set?.('Connection', 'close'); } catch { }
          return reject(Request.#createBodyTooLargeError(maxSize, maxSize));
        }
        chunks.push(chunk);
      });
      rawReq.on('end', () => {
        try {
          const data = (chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)).toString();
          this.body = Request.#decodeBody(data, contentType);
          resolve();
        } catch (err) {
          reject(err);
        }
      });
      rawReq.on('error', reject);
    });
  }

  #ensureBodyParsed() {
    const cold = this.#cold();
    if (cold.parseBodyPromise) return cold.parseBodyPromise;

    const method = (this.method || '').toUpperCase();
    if (method === 'GET' || method === 'HEAD') {
      this.body = {};
      cold.parseBodyPromise = resolvedPromise;
      return cold.parseBodyPromise;
    }

    const rawContentType = getRequestHeader(this, 'content-type') || '';
    const contentType = rawContentType.split(';')[0].trim().toLowerCase();
    const isMultipart = contentType === 'multipart/form-data';
    const maxSize = isMultipart ? MAX_UPLOAD_SIZE : MAX_BODY_SIZE;

    const transport = this.#state.transport;
    if (this.#state.native && transport) {
      cold.parseBodyPromise = isMultipart
        ? this.#parseNativeMultipart(maxSize)
        : this.#parseNativeBuffer(maxSize, contentType);
      return cold.parseBodyPromise;
    }

    const rawReq = transport ? (transport.req || transport) : null;
    if (!rawReq) {
      this.body = {};
      cold.parseBodyPromise = resolvedPromise;
      return cold.parseBodyPromise;
    }

    cold.parseBodyPromise = isMultipart
      ? this.#parseNodeMultipart(rawReq, maxSize)
      : this.#parseNodeBuffer(rawReq, maxSize, contentType);
    return cold.parseBodyPromise;
  }

  #getCsrfCookieOptions() {
    return buildCookieOptions(this, undefined, { httpOnly: true });
  }

  #getCsrfCookieName(options) {
    const pathOk = !options.path || options.path === '/';
    return options.secure === true && pathOk && !options.domain ? '__Host-_csrf' : '_csrf';
  }

  static #csrfSecretSignature(key, secret, expiresAt) {
    return crypto.createHmac('sha256', String(key)).update(`v1.${expiresAt}.${secret}`).digest('hex');
  }

  static #parseSignedCsrfSecret(key, raw) {
    if (!key || typeof raw !== 'string') return null;
    const parts = raw.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1' || !parts[2]) return null;
    const expiresAt = Number(parts[1]);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
    const expected = Request.#csrfSecretSignature(key, parts[2], parts[1]);
    if (parts[3].length !== expected.length) return null;
    try {
      if (!crypto.timingSafeEqual(Buffer.from(parts[3]), Buffer.from(expected))) return null;
    } catch {
      return null;
    }
    return parts[2];
  }

  #getCsrfSecret(rotate = false) {
    const cold = this.#cold();
    if (!rotate && cold.csrfSecret) return cold.csrfSecret;
    const options = this.#getCsrfCookieOptions();
    const name = this.#getCsrfCookieName(options);
    const key = Config.get('app.key');
    let secret = null;
    if (!rotate && key) {
      secret = Request.#parseSignedCsrfSecret(key, getRequestCookie(this, name));
    }
    if (!secret) {
      secret = crypto.randomBytes(16).toString('hex');
      if (this.res && typeof this.res.cookie === 'function') {
        const expiresAt = Date.now() + CSRF_SECRET_TTL_MS;
        this.res.cookie(name, key ? `v1.${expiresAt}.${secret}.${Request.#csrfSecretSignature(key, secret, expiresAt)}` : secret, options);
      }
    }
    cold.csrfSecret = secret;
    return secret;
  }

  /**
   * parsed request headers (lazy resolved from transport)
   * @type {object}
   */
  get headers() {
    const st = this.#state;
    if (st.headers !== null) return st.headers;
    const transport = st.transport;
    if (st.native && transport) {
      const pre = transport.headers;
      if (pre !== null && pre !== undefined) {
        st.headers = pre;
        return pre;
      }
      const headers = readHeaders(transport.nativeReq);
      transport.headers = headers;
      st.headers = headers;
      return headers;
    }
    const rawReq = transport ? (transport.req || transport) : null;
    if (rawReq && rawReq.headers) {
      st.headers = rawReq.headers;
      return rawReq.headers;
    }
    st.headers = {};
    return st.headers;
  }

  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, headers is read only
   */
  set headers(_) { throw Request.#readonlyError('headers'); }

  /**
   * client ip address (lazy resolved from transport)
   * @type {string}
   */
  get ip() {
    const st = this.#state;
    if (st.ip !== null) return st.ip;

    const transport = st.transport;
    let socketIp = '';
    if (st.native && transport) {
      if (transport.ip) {
        socketIp = transport.ip;
      } else if (transport.nativeRes && !isCtxAborted(transport)) {
        try {
          const addrBuf = transport.nativeRes.getRemoteAddressAsText();
          if (addrBuf) {
            socketIp = Buffer.from(addrBuf).toString();
            transport.ip = socketIp;
          }
        } catch { }
      }
    } else {
      const rawReq = transport ? (transport.req || transport) : null;
      if (rawReq) {
        socketIp = rawReq.ip || (rawReq.socket && rawReq.socket.remoteAddress) || '';
      }
    }

    const trustProxy = Config.get('app.trustProxy') ?? this.app?.config?.app?.trustProxy;
    if (!trustProxy || trustProxy === '0' || trustProxy === 'false') {
      st.ip = socketIp;
      return socketIp;
    }

    const xff = this.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      const ips = xff.split(',').map(s => s.trim()).filter(Boolean);
      if (ips.length > 0) {
        if (typeof trustProxy === 'number' && trustProxy > 0) {
          const idx = Math.max(0, ips.length - trustProxy);
          st.ip = ips[idx];
          return st.ip;
        }
        const isTrusted = compileTrustPredicate(trustProxy);
        if (isTrusted) {
          const chain = [...ips, socketIp].filter(Boolean);
          let clientIp = chain[0];
          for (let i = chain.length - 1; i >= 0; i--) {
            const current = chain[i];
            if (!isTrusted(current, chain.length - 1 - i)) {
              clientIp = current;
              break;
            }
          }
          st.ip = clientIp;
          return clientIp;
        }
      }
    }

    const xRealIp = this.headers['x-real-ip'];
    if (typeof xRealIp === 'string' && xRealIp.trim() && typeof trustProxy !== 'number') {
      const isTrusted = compileTrustPredicate(trustProxy);
      if (isTrusted && socketIp && isTrusted(socketIp, 0)) {
        st.ip = xRealIp.trim();
        return st.ip;
      }
    }

    st.ip = socketIp;
    return socketIp;
  }

  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, ip is read only
   */
  set ip(_) { throw Request.#readonlyError('ip'); }

  /**
   * get a readable stream of the incoming request body
   * @returns {import('stream').Readable|null} readable stream
   */
  createReadableStream() {
    const transport = this.#state.transport;
    if (this.#state.native && transport) {
      if (typeof transport.createReadableStream === 'function') {
        return transport.createReadableStream();
      }
      const bodyStream = getCtxState(transport)?.stream;
      if (bodyStream) {
        return bodyStream;
      }
    }
    const rawReq = transport ? (transport.req || transport) : null;
    if (rawReq) return rawReq;
    return null;
  }

  /**
   * get merged input data from query, body, and route params
   * @returns {object} merged input key value pairs
   */
  all() {
    const q = this.query && typeof this.query === 'object' ? this.query : {};
    const b = this.body && typeof this.body === 'object' ? this.body : {};
    const p = this.params && typeof this.params === 'object' ? this.params : {};
    return { ...q, ...b, ...p };
  }

  /**
   * retrieve input value by key with optional fallback
   * @param {string} [key] - input key name
   * @param {*} [fallback=null] - default value when key is missing
   * @returns {*} resolved input value
   */
  input(key, fallback = null) {
    if (key === undefined || key === null) return this.all();
    if (this.params && Object.hasOwn(this.params, key)) {
      return this.params[key];
    }
    if (this.body && typeof this.body === 'object' && Object.hasOwn(this.body, key)) {
      return this.body[key];
    }
    if (this.query && typeof this.query === 'object' && Object.hasOwn(this.query, key)) {
      return this.query[key];
    }
    return fallback;
  }

  /**
   * retrieve an uploaded file instance by input key
   * @param {string} key - file input name
   * @returns {object|null} file object or null
   */
  file(key) {
    if (!this.files || !key) return null;
    const files = this.files[key];
    if (!files) return null;
    return Array.isArray(files) ? (files[0] || null) : files;
  }

  /**
   * determine if an uploaded file exists for the given key
   * @param {string} key - file input name
   * @returns {boolean} true if file exists
   */
  hasFile(key) {
    return this.file(key) !== null;
  }

  /**
   * generate a new csrf token bound to the client secret cookie
   * @returns {string} token string in timestamp and hmac format
   */
  csrfToken() {
    const key = Config.get('app.key');
    const secret = this.#getCsrfSecret();
    return generateCsrfToken(key, secret);
  }

  /**
   * verify a csrf token against the app key secret cookie and expiry window
   * @param {string} token token to verify
   * @returns {boolean} true if valid and within the csrf window
   */
  verifyCsrfToken(token) {
    if (!token || typeof token !== 'string') return false;
    const key = Config.get('app.key');
    if (!key) return false;
    const dotIdx = token.indexOf('.');
    if (dotIdx === -1) return false;
    const ts = token.substring(0, dotIdx);
    const submittedHmac = token.substring(dotIdx + 1);
    const timestamp = parseInt(ts, 36);
    if (isNaN(timestamp)) return false;
    const age = Date.now() - timestamp;
    if (age < -CSRF_DRIFT_WINDOW_MS || age > CSRF_WINDOW_MS) return false;
    let secret = this.#state.cold?.csrfSecret || null;
    if (!secret) {
      const options = this.#getCsrfCookieOptions();
      secret = Request.#parseSignedCsrfSecret(key, getRequestCookie(this, this.#getCsrfCookieName(options)));
    }
    if (!secret || typeof secret !== 'string') return false;
    const expected = csrfSignature(key, secret, ts);
    if (submittedHmac.length !== expected.length) return false;
    try {
      // string length equality does not guarantee byte length equality in buffers
      return crypto.timingSafeEqual(Buffer.from(submittedHmac), Buffer.from(expected));
    } catch {
      return false;
    }
  }

  /**
   * rotate the csrf secret and return a fresh token invalidating previous tokens
   * @returns {string} new csrf token
   */
  rotateCsrfToken() {
    this.#getCsrfSecret(true);
    const token = this.csrfToken();
    if (this.res) {
      if (typeof this.res.set === 'function') {
        this.res.set('X-CSRF-TOKEN', token);
      } else if (typeof this.res.setHeader === 'function') {
        this.res.setHeader('X-CSRF-TOKEN', token);
      }
    }
    return token;
  }

  /**
   * true when the user agent identifies as a native app client
   * @type {boolean}
   */
  get isNative() {
    const cold = this.#cold();
    if (cold.isNative !== undefined) return cold.isNative;
    const ua = getRequestHeader(this, 'user-agent') || '';
    cold.isNative = ua.indexOf('dstrn-native/') !== -1;
    return cold.isNative;
  }

  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, isNative is read only
   */
  set isNative(_) { throw Request.#readonlyError('isNative'); }

  /** true when the request originates from the spa router */
  get isSPA() {
    return getRequestHeader(this, 'x-requested-with') === 'dSPAHttpRequest';
  }

  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, isSPA is read only
   */
  set isSPA(_) { throw Request.#readonlyError('isSPA'); }

  /**
   * true when the request is ajax or expects a json response
   * @type {boolean}
   */
  get isAjax() {
    const cold = this.#cold();
    if (cold.isAjax !== undefined) return cold.isAjax;
    const xrw = getRequestHeader(this, 'x-requested-with');
    const accept = getRequestHeader(this, 'accept');
    cold.isAjax = Boolean(
      xrw === 'XMLHttpRequest'
      || xrw === 'dSPAHttpRequest'
      || (accept && accept.includes('application/json'))
    );
    return cold.isAjax;
  }

  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, isAjax is read only
   */
  set isAjax(_) { throw Request.#readonlyError('isAjax'); }

  /**
   * parsed query string parameters
   * @type {object}
   */
  get query() {
    const cold = this.#cold();
    if (cold.query !== undefined) return cold.query;
    const qIdx = this.url.indexOf('?');
    cold.query = qIdx === -1 ? {} : { ...querystring.parse(this.url.slice(qIdx + 1)) };
    return cold.query;
  }

  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, query is read only
   */
  set query(_) { throw Request.#readonlyError('query'); }

  /**
   * parsed cookie key/value pairs
   * @type {object}
   */
  get cookies() {
    const cold = this.#cold();
    if (cold.cookies !== undefined) return cold.cookies;
    cold.cookies = this.#parseCookies();
    return cold.cookies;
  }

  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, cookies is read only
   */
  set cookies(_) { throw Request.#readonlyError('cookies'); }

  /**
   * current page number from query string (defaults to 1)
   * @type {number}
   */
  get page() {
    const cold = this.#cold();
    if (cold.page !== undefined) return cold.page;
    cold.page = parseInt(this.query.page || '1');
    if (isNaN(cold.page) || cold.page < 1) cold.page = 1;
    return cold.page;
  }

  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, page is read only
   */
  set page(_) { throw Request.#readonlyError('page'); }

  /** socket info object with remoteAddress */
  get socket() {
    if (this.#state.native) {
      return { remoteAddress: this.ip, localPort: this.#state.transport?.localPort ?? null };
    }
    const transport = this.#state.transport;
    const rawReq = transport ? (transport.req || transport) : null;
    return rawReq ? rawReq.socket : {};
  }

  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, socket is read only
   */
  set socket(_) { throw Request.#readonlyError('socket'); }

  /** the application instance handling this request */
  get app() {
    return this.#state.app;
  }

  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, app is read only
   */
  set app(_) { throw Request.#readonlyError('app'); }

  /** the response paired with this request, bound once when the response is constructed */
  get res() {
    return this.#state.res;
  }

  /**
   * pair the response with this request once, later assignments throw
   * @param {object} value - response to pair with this request
   * @throws {DiagnosticError} when a response is already paired
   */
  set res(value) {
    const st = this.#state;
    if (st.res !== undefined) throw Request.#readonlyError('res');
    st.res = value;
  }

  /**
   * request tracking correlation identifier
   * @type {string|null}
   */
  get trackingId() {
    const cold = this.#state.cold;
    if (cold?.trackingId) return cold.trackingId;
    if (this.isJob) return null;
    return RequestTracker.init(this, this.res, this.app, false, true);
  }

  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, trackingId is read only
   */
  set trackingId(_) { throw Request.#readonlyError('trackingId'); }

  /**
   * ensure the request body has been parsed from the transport
   * @returns {Promise<void>} resolves when body and files are populated
   */
  ensureBodyParsed() {
    return this.#ensureBodyParsed();
  }

  /**
   * parse and return the request body as json
   * @returns {Promise<object>} parsed body
   */
  async json() {
    await this.#ensureBodyParsed();
    return this.body;
  }

  /**
   * parse and return the request body as form data
   * @returns {Promise<object>} parsed body
   */
  async form() {
    await this.#ensureBodyParsed();
    return this.body;
  }

  /**
   * session helper with get, put, forget, flash, and regeneration methods
   * @type {Session}
   */
  get session() {
    const cold = this.#cold();
    if (cold.sessionHelper) return cold.sessionHelper;
    cold.sessionHelper = new Session(this);
    return cold.sessionHelper;
  }

  /**
   * @param {*} _ - value being assigned, always rejected
   * @throws {DiagnosticError} always, session is read only
   */
  set session(_) { throw Request.#readonlyError('session'); }

  /**
   * flush dirty session data to the store when the request mutated it
   * @returns {Promise<void>} resolves after the flush, immediate when nothing is dirty
   */
  async flushSession() {
    const cold = this.#state.cold;
    if (!cold?.sessionDirty || !cold.sessionData) return;
    await this.session.flushDirty();
  }

  /**
   * read a single request header by name (case insensitive)
   * @param {string} name - header name
   * @returns {string|undefined} header value
   */
  header(name) {
    if (!name || typeof name !== 'string') return undefined;
    const key = name.toLowerCase();
    if (key === 'referrer') {
      return getRequestHeader(this, 'referer') || getRequestHeader(this, 'referrer');
    }
    return getRequestHeader(this, key);
  }
}

Request.prototype.body = undefined;
Request.prototype.user = undefined;
Request.prototype.locale = undefined;
Request.prototype.flash = undefined;
Request.prototype.previousUrl = undefined;
Request.prototype.files = undefined;