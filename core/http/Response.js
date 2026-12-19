/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import http from 'http';
import zlib from 'zlib';
import RequestContext from './RequestContext.js';
import RequestTracker from '../diagnostics/RequestTracker.js';
import Config from '../support/Config.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { isLocalOrLanOrigin } from '../support/InternalHelpers.js';
import { redact } from '../support/Redact.js';
import { tryFlushSyncView } from '../views/ViewRuntime.js';
import { isAppDebugEnabled, getAppBaseHeaders, getAppBaseHtmlHeaders } from '../support/AppState.js';
import { getRequestCold, ensureRequestCold, getRequestHeader, getRequestTransport, isRequestNative, cleanupRequestTempFiles, awaitFlash } from './RequestState.js';
import {
  SYM_RESPONSE_STATE,
  createResponseCold,
  RESPONSE_BASE_HEADERS,
  SYM_MARK_SENT,
  SYM_FLUSH_PENDING,
  acceptsGzipEncoding
} from './ResponseState.js';
import {
  SYM_CTX_MARKER,
  getCtxState,
  isCtxAbortedOrOversize,
  markCtxAborted
} from './HttpState.js';

const resolvedPromise = Promise.resolve();

const COMPRESSIBLE = new Set([
  'text/html', 'application/json', 'text/css', 'application/javascript',
  'image/svg+xml', 'application/xml', 'text/plain'
]);

const JSON_CT = 'application/json';
const HTML_CT = 'text/html; charset=utf-8';
const NODE_JSON_HEADERS = Object.freeze({ 'Content-Type': JSON_CT });
const SKIP_VIEW_KEYS = new Set(['Config', 'escapeHtml', 'escapeJs', 'route', 't', 'config', 'csrf']);
const CANONICAL_HEADERS = {
  'content-type': 'Content-Type',
  'content-length': 'Content-Length',
  'content-encoding': 'Content-Encoding',
  'set-cookie': 'Set-Cookie',
  'cache-control': 'Cache-Control',
  'location': 'Location',
  'vary': 'Vary',
  'etag': 'ETag'
};

export default class Response {
  #state;

  get [SYM_RESPONSE_STATE]() {
    return #state in this ? this.#state : undefined;
  }

  set [SYM_RESPONSE_STATE](value) {
    this.#state = value;
  }

  /**
   * @param {http.ServerResponse} rawRes - http response
   * @param {App} app - the application instance
   * @param {Request} [req] - request instance
   */
  constructor(rawRes, app, req) {
    const st = {
      app,
      req: req || undefined,
      raw: null,
      native: false,
      headers: null,
      sent: false,
      completed: false,
      inDispatch: false,
      isJson: false,
      headersDirty: false,
      pendingContentType: null,
      debugEnabled: isAppDebugEnabled(app),
      cold: null
    };
    this[SYM_RESPONSE_STATE] = st;
    this.statusCode = 200;
    if (req) req.res = this;

    if (!rawRes) return;
    if (typeof rawRes.writeStatus === 'function') {
      st.raw = rawRes;
      st.native = true;
    } else if (typeof rawRes.writeHead === 'function') {
      st.raw = rawRes;
    }
  }

  /** @returns {object|undefined} app instance bound when the response was constructed */
  get app() { return this.#state.app; }

  /** bound once so embedded transports can pair an existing response with a request */
  get req() { return this.#state.req; }

  /**
   * bind the paired request once, later assignments throw
   * @param {object} value - request to pair with this response
   * @throws {DiagnosticError} when a request is already bound
   */
  set req(value) {
    const st = this.#state;
    if (st.req !== undefined) throw DiagnosticError.readonly('response', 'req');
    st.req = value;
  }

  [SYM_MARK_SENT]() {
    this.#markSent();
  }

  [SYM_FLUSH_PENDING]() {
    return this.#flushPending();
  }

  #cold() {
    return this.#state.cold ??= createResponseCold();
  }

  static #nativeStatusStr(code) {
    const phrase = http.STATUS_CODES[code];
    if (phrase) return code + ' ' + phrase;
    if (code >= 100 && code < 600) return code + ' ' + Response.#statusPhrase(code);
    return String(code);
  }

  static #statusPhrase(code) {
    if (code >= 100 && code < 200) return 'Informational';
    if (code >= 200 && code < 300) return 'OK';
    if (code >= 300 && code < 400) return 'Redirect';
    if (code >= 400 && code < 500) return 'Client Error';
    if (code >= 500 && code < 600) return 'Server Error';
    return '';
  }

  static #stripCrlf(v) {
    if (v === undefined || v === null) return '';
    const s = typeof v === 'string' ? v : String(v);
    if (s.indexOf('\r') === -1 && s.indexOf('\n') === -1) return s;
    return s.replace(/[\r\n]/g, '');
  }

  static #hasHeader(headers, name) {
    if (!headers) return false;
    if (name in headers) return true;
    const target = name.toLowerCase();
    if (target in headers) return true;
    const canonical = CANONICAL_HEADERS[target];
    if (canonical && canonical in headers) return true;
    for (const k in headers) {
      if (k.toLowerCase() === target) return true;
    }
    return false;
  }

  #ensureHeaders() {
    if (this.#state.headers === null) {
      const baseHeaders = getAppBaseHeaders(this.#state.app);
      this.#state.headers = Object.assign({}, baseHeaders || RESPONSE_BASE_HEADERS);
      if (this.#state.pendingContentType !== null) {
        this.#state.headers['Content-Type'] = this.#state.pendingContentType;
        this.#state.pendingContentType = null;
      }
    }
    return this.#state.headers;
  }

  // the native transport writes content-length itself from the body so a manual header would duplicate it
  #stripContentLength(headers) {
    if ('Content-Length' in headers || 'content-length' in headers) {
      for (const key of Object.keys(headers)) {
        if (key.length === 14 && key.toLowerCase() === 'content-length') delete headers[key];
      }
    }
  }

  #withContentLength(headers, len) {
    // a manually set length is recomputed from the actual body on node, matching the native transport which strips it
    // an empty body keeps an explicitly set length, which is how a Head response advertises its would be length
    if ((len === 0 || len === '0') && ('Content-Length' in headers || 'content-length' in headers)) return headers;
    if (Object.isFrozen(headers)) {
      const copy = { ...headers };
      this.#stripContentLength(copy);
      copy['Content-Length'] = len;
      return copy;
    }
    this.#stripContentLength(headers);
    headers['Content-Length'] = len;
    return headers;
  }

  // one transport and state lookup per send: 1 when aborted, 2 when oversize, 0 otherwise
  #sendBlockState() {
    const req = this.#state.req;
    if (!req) return 0;
    const ctx = getRequestTransport(req);
    if (!ctx || !ctx[SYM_CTX_MARKER]) return 0;
    const st = getCtxState(ctx);
    if (!st) return 0;
    if (st.aborted) return 1;
    if (st.oversize) return 2;
    return 0;
  }

  static #withConnectionClose(headers) {
    if (typeof headers === 'string') {
      return { 'Content-Type': headers, Connection: 'close' };
    }
    if (Array.isArray(headers)) {
      return [...headers, 'Connection', 'close'];
    }
    if (!headers || typeof headers !== 'object') {
      return { Connection: 'close' };
    }
    const keys = Object.keys(headers);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase() === 'connection') return headers;
    }
    return { ...headers, Connection: 'close' };
  }

  #buildDebugPayload() {
    const req = this.#state.req;
    const d = getRequestCold(req)?.debug ?? null;
    if (!d || this.#state.app.env !== 'local') return null;
    const elapsed = Number(process.hrtime.bigint() - d.startTime) / 1e6;

    const safeHeaders = { ...req.headers };
    delete safeHeaders['cookie'];
    delete safeHeaders['authorization'];
    delete safeHeaders['x-api-key'];

    try {
      const safe = redact({
        time: Math.round(elapsed * 100) / 100,
        routerTime: d.routerTime ? Math.round(d.routerTime * 100) / 100 : null,
        queries: d.queries,
        logs: d.logs,
        viewData: d.viewData,
        advisor: d.advisor || [],
        reqHeaders: safeHeaders
      }, new WeakSet(), 0, { safeRead: true });
      return JSON.stringify(safe, (key, value) => typeof value === 'bigint' ? value.toString() : value);
    } catch {
      return null;
    }
  }

  static #sanitizeViewData(data) {
    const clean = {};
    const seen = new Set();

    const sanitizeVal = (val, depth = 0) => {
      if (val === null || val === undefined) return val;
      if (typeof val === 'bigint') return val.toString();
      if (typeof val === 'function') return undefined;
      if (typeof val !== 'object') return val;
      if (val instanceof Date) return val.toISOString();
      if (seen.has(val) || depth >= 3) return '[circular]';
      seen.add(val);
      let out;
      if (Array.isArray(val)) {
        out = val.slice(0, 50).map(item => sanitizeVal(item, depth + 1));
      } else {
        out = {};
        const keys = Object.keys(val);
        for (let i = 0; i < Math.min(keys.length, 50); i++) {
          const k = keys[i];
          if (k.startsWith('_')) continue;
          const result = sanitizeVal(val[k], depth + 1);
          if (result !== undefined) out[k] = result;
        }
      }
      seen.delete(val);
      return out;
    };

    for (const key of Object.keys(data)) {
      if (SKIP_VIEW_KEYS.has(key) || typeof data[key] === 'function') continue;
      clean[key] = sanitizeVal(data[key], 0);
    }
    return clean;
  }

  #fireComplete() {
    if (this.#state.completed) return;
    this.#state.completed = true;
    const req = this.#state.req;
    if (req) {
      if (req.files) {
        cleanupRequestTempFiles(req);
      }
      const reqCold = getRequestCold(req);
      if (reqCold) {
        if (reqCold.queryBatcher) {
          reqCold.queryBatcher.close();
        }
        if ((reqCold.trackingId || reqCold.trackingStartTime) && RequestTracker.hasSinks(req.app)) {
          RequestTracker.complete(req, this);
        }
      }
    }
    const cold = this.#state.cold;
    if (cold?.onComplete) {
      const cb = cold.onComplete;
      cold.onComplete = null;
      cb();
    }
  }

  #markSent() {
    this.#state.sent = true;
    this.#fireComplete();
  }

  #lowSend(body, headers) {
    const raw = this.#state.raw;
    if (!raw || this.#state.sent) return false;
    const cold = this.#state.cold;
    if (cold && !cold.writableReady) return false;
    const sendState = this.#sendBlockState();
    if (sendState === 1) {
      this.#cold().writableReady = false;
      this.#markSent();
      return false;
    }
    // oversize bodies stay sendable so the 413 reaches the wire and the connection closes after the flush
    if (sendState === 2) {
      headers = Response.#withConnectionClose(headers);
    }

    const statusStr = this.statusCode === 200 ? '' : Response.#nativeStatusStr(this.statusCode);
    const block = (this.#state.native && headers && typeof headers === 'object')
      ? Response.#composeNativeHeaders(headers)
      : null;
    if (block !== null) {
      // one composed block send replaces the addon per-header object loop
      raw.send(statusStr, block, body);
      this.#markSent();
      return true;
    }
    raw.send(statusStr, headers, body);
    this.#markSent();
    return true;
  }

  static #composeNativeHeaders(headers) {
    const lines = [];
    for (const key of Object.keys(headers)) {
      if (!key || key.indexOf('\r') !== -1 || key.indexOf('\n') !== -1) return null;
      const values = Array.isArray(headers[key]) ? headers[key] : [headers[key]];
      for (const item of values) {
        const type = typeof item;
        if (type !== 'string' && type !== 'number' && type !== 'bigint') return null;
        const text = type === 'string' ? item : String(item);
        if (text.indexOf('\r') !== -1 || text.indexOf('\n') !== -1) return null;
        lines.push(`${key}: ${text}`);
      }
    }
    return lines.length ? lines.join('\r\n') : null;
  }

  async #renderView() {
    const cold = this.#state.cold;
    if (!cold?.renderView || this.#state.sent) return;

    try {
      const data = cold.renderData || {};
      const debugState = getRequestCold(this.#state.req)?.debug ?? null;

      if (debugState && this.#state.app.env === 'local' && cold.renderData) {
        debugState.viewData = Response.#sanitizeViewData(cold.renderData);
      }

      await RequestContext.run(this.#state.req, async () => {
        let html;
        try {
          html = await this.#state.app.views.render(cold.renderView, data, this.#state.req);
        } catch (err) {
          this.#state.app.errorHandler.handle(err, this.#state.req, this);
          return;
        }

        this.send(html);
      });

      cold.renderView = null;
      cold.renderData = null;
      cold.renderDataOwned = false;
    } catch (err) {
      if (cold.renderStack && err.stack) {
        const lines = cold.renderStack.split('\n');
        const stackOnly = lines.filter(l => l.trim().startsWith('at ')).join('\n');
        if (stackOnly) err.stack += '\n' + stackOnly;
      }
      this.#state.app.errorHandler.handle(err, this.#state.req, this);
    }
  }

  #flushSyncView() {
    const cold = this.#state.cold;
    if (!cold?.renderView) return false;
    const views = this.#state.app?.views;
    // bypass sync cache in local mode so modified templates recompile on next request
    const isLocal = (this.#state.app?.env || views?.env || 'production') === 'local';
    try {
      const result = tryFlushSyncView(views, cold.renderView, cold.renderData || {}, this.#state.req, isLocal);
      if (result.cacheMiss) cold.coldViewRender = true;
      const html = result.html;
      if (typeof html !== 'string') return false;
      cold.renderView = null;
      cold.renderData = null;
      cold.renderDataOwned = false;
      this.send(html);
      return true;
    } catch (err) {
      if (!this.#state.app?.errorHandler) throw err;
      this.#state.app.errorHandler.handle(err, this.#state.req, this);
      return true;
    }
  }

  async #flushRedirect() {
    const cold = this.#state.cold;
    if (this.#state.sent || !cold?.pendingRedirect) return;
    const pending = cold.pendingRedirect;
    cold.pendingRedirect = null;
    const { url, code } = pending;

    if (this.#state.req?.isAjax && cold.errors) {
      return this.status(422).json({ errors: cold.errors });
    }

    await awaitFlash(this.#state.req);

    if (url) {
      return this.status(code).set('Location', url).send('');
    }
  }

  #flushPending() {
    const cold = this.#state.cold;
    if (!cold) return;
    if (cold.pendingAbortAjax !== null && !this.#state.sent) {
      const p = cold.pendingAbortAjax;
      cold.pendingAbortAjax = null;
      this.json(p);
    }
    if (cold.pendingRedirect !== null && !this.#state.sent) {
      return this.#flushRedirect();
    }
    if (!cold.renderScheduled || this.#state.sent || !cold.renderView) return;
    if (cold.renderHandle) {
      clearImmediate(cold.renderHandle);
      cold.renderHandle = null;
    }
    cold.renderScheduled = false;
    if (this.#flushSyncView()) return;
    return this.#renderView();
  }

  #streamNative(writer, headers) {
    const cold = this.#cold();
    const nativeRes = this.#state.raw;
    const ctx = getRequestTransport(this.#state.req) ?? null;
    const hasNativeCtx = Boolean(ctx && ctx[SYM_CTX_MARKER]);

    let aborted = false;
    let ended = false;
    let writable = true;
    let drainResolve = null;
    let pendingWrites = [];
    let closeRequested = false;
    let writeFailed = false;

    const flushPendingWrites = (val) => {
      const pending = pendingWrites;
      pendingWrites = [];
      const drain = drainResolve;
      drainResolve = null;
      if (drain) drain(val);
      for (let i = 0; i < pending.length; i++) {
        pending[i].resolve(val);
      }
    };

    const onAbort = () => {
      if (aborted) return;
      aborted = true;
      if (hasNativeCtx) {
        markCtxAborted(ctx);
      }
      flushPendingWrites(false);
      maybeFinishClose();
    };

    if (hasNativeCtx && isCtxAbortedOrOversize(ctx)) {
      aborted = true;
    }

    if (!aborted) {
      nativeRes.cork(() => {
        if (this.statusCode !== 200) nativeRes.writeStatus(Response.#nativeStatusStr(this.statusCode));
        const keys = Object.keys(headers);
        for (let i = 0, len = keys.length; i < len; i++) {
          const rawKey = keys[i];
          const key = Response.#stripCrlf(rawKey);
          const value = headers[rawKey];
          // streaming responses are chunked on the native transport
          if (rawKey.length === 14 && rawKey.toLowerCase() === 'content-length') continue;
          if (Array.isArray(value)) {
            for (let j = 0, jLen = value.length; j < jLen; j++) {
              nativeRes.writeHeader(key, Response.#stripCrlf(value[j]));
            }
          } else {
            nativeRes.writeHeader(key, Response.#stripCrlf(value));
          }
        }
      });
    }

    const finishClose = () => {
      if (ended) return;
      ended = true;
      flushPendingWrites(false);
      if (!aborted || writeFailed) {
        try { nativeRes.end(); } catch { }
      }
      cold.streaming = false;
      this.#markSent();
    };

    const maybeFinishClose = () => {
      if (closeRequested && !drainResolve && pendingWrites.length === 0) finishClose();
    };

    const pumpPendingWrites = () => {
      while (writable && pendingWrites.length > 0 && !aborted && !ended) {
        const item = pendingWrites.shift();
        let ok;
        try {
          ok = nativeRes.write(item.buf);
        } catch {
          item.resolve(false);
          aborted = true;
          writeFailed = true;
          flushPendingWrites(false);
          maybeFinishClose();
          return;
        }
        if (ok) {
          item.resolve(true);
          continue;
        }
        writable = false;
        drainResolve = item.resolve;
        nativeRes.onWritable(onNativeWritable);
      }
      maybeFinishClose();
    };

    const onNativeWritable = () => {
      if (aborted || ended) return false;
      writable = true;
      const drain = drainResolve;
      drainResolve = null;
      if (drain) drain(true);
      pumpPendingWrites();
      return false;
    };

    const write = (chunk) => {
      if (aborted || ended || closeRequested) return Promise.resolve(false);
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      return new Promise((resolve) => {
        pendingWrites.push({ buf, resolve });
        pumpPendingWrites();
      });
    };

    const close = () => {
      if (ended || closeRequested) return;
      closeRequested = true;
      maybeFinishClose();
    };

    if (!aborted && typeof nativeRes.onAborted === 'function') {
      nativeRes.onAborted(onAbort);
    }

    Promise.resolve().then(() => writer(write, close)).then(() => {
      close();
    }).catch((err) => {
      if (ended) return;
      ended = true;
      flushPendingWrites(false);
      if (!aborted || writeFailed) {
        try { nativeRes.end(); } catch { }
      }
      cold.streaming = false;
      this.#markSent();
      if (this.#state.app?.logger) this.#state.app.logger.error('[stream] writer failed: ' + (err?.message || err));
    });
  }

  #streamNode(writer, headers) {
    const cold = this.#cold();
    const raw = this.#state.raw;
    let aborted = false;
    let ended = false;
    let drainResolvers = [];
    let drainListening = false;

    const flushDrains = (val) => {
      const resolvers = drainResolvers;
      drainResolvers = [];
      for (let i = 0; i < resolvers.length; i++) {
        resolvers[i](val);
      }
    };

    const onFinishOrClose = () => {
      if (aborted) return;
      aborted = true;
      flushDrains(false);
    };

    if (raw.destroyed || raw.writableEnded) {
      aborted = true;
      this.#markSent();
      return;
    }
    if (typeof raw.once === 'function') {
      raw.once('close', onFinishOrClose);
      raw.once('error', onFinishOrClose);
    }

    raw.writeHead(this.statusCode, headers);

    const onDrain = () => {
      drainListening = false;
      flushDrains(true);
    };

    const write = (chunk) => {
      if (aborted || ended) return Promise.resolve(false);
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const ok = raw.write(buf);
      if (ok) return resolvedPromise;
      return new Promise((resolve) => {
        drainResolvers.push(resolve);
        if (!drainListening) {
          drainListening = true;
          raw.once('drain', onDrain);
        }
      });
    };

    const close = () => {
      if (ended) return;
      ended = true;
      flushDrains(false);
      try { raw.end(); } catch { }
      cold.streaming = false;
      this.#markSent();
    };

    Promise.resolve().then(() => writer(write, close)).then(() => {
      close();
    }).catch((err) => {
      if (ended) return;
      ended = true;
      flushDrains(false);
      try { raw.end(); } catch { }
      cold.streaming = false;
      this.#markSent();
      if (this.#state.app?.logger) this.#state.app.logger.error('[stream] writer failed: ' + (err?.message || err));
    });
  }

  /** true when headers have been written to the transport */
  get headersSent() { return this.#state.sent; }
  /** true when the response transport has ended */
  get writableEnded() { return this.#state.sent; }
  /** true when the response is sending html */
  get isHtml() {
    if (this.#state.isJson) return false;
    const h = this.#state.headers;
    const ct = h ? (h['Content-Type'] || h['content-type']) : null;
    if (ct) return typeof ct === 'string' && ct.startsWith('text/html');
    return !h;
  }

  /**
   * abort the request with an error status code
   * @param {number} [code=500] - http status code
   * @param {string|null} [message=null] - custom error message
   * @returns {Response} this
   */
  abort(code = 500, message = null) {
    if (this.#state.sent) return this;
    const cold = this.#cold();

    this.statusCode = code;
    const errMsg = message || http.STATUS_CODES[this.statusCode] || 'Error';

    if (this.#state.req?.isAjax) {
      cold.pendingAbortAjax = { error: errMsg };
      if (cold.errors) cold.pendingAbortAjax.errors = cold.errors;
      queueMicrotask(() => {
        if (cold.pendingAbortAjax !== null && !this.#state.sent) {
          const p = cold.pendingAbortAjax;
          cold.pendingAbortAjax = null;
          this.json(p);
        }
      });
      return this;
    }

    if (!cold.abortScheduled) {
      cold.abortScheduled = true;
      if (isRequestNative(this.#state.req)) {
        void this.#state.req.headers;
      }
      setImmediate(() => {
        if (this.#state.sent) return;
        this.#state.app.errorHandler.renderError(this.statusCode, new Error(errMsg), this);
      });
    }
    return this;
  }

  /**
   * set the http status code
   * @param {number} code - http status code
   * @returns {Response} this
   */
  status(code) {
    if (!this.#state.sent) this.statusCode = code;
    return this;
  }

  /**
   * set the content type header
   * @param {string} contentType - mime type string
   * @returns {Response} this
   */
  type(contentType) {
    this.set('Content-Type', contentType);
    return this;
  }

  /**
   * set a response header
   * @param {string} k - header name
   * @param {string} v - header value
   * @returns {Response} this
   */
  set(k, v) {
    if (
      k === 'Content-Type' &&
      typeof v === 'string' &&
      this.#state.headers === null &&
      v.indexOf('\r') === -1 &&
      v.indexOf('\n') === -1
    ) {
      this.#state.pendingContentType = v;
      return this;
    }
    const headers = this.#ensureHeaders();
    const cleanK = Response.#stripCrlf(k);
    const lowerK = cleanK.toLowerCase();
    if (lowerK !== 'content-type') this.#state.headersDirty = true;
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === lowerK && key !== cleanK) {
        delete headers[key];
      }
    }
    if (v === undefined || v === null) {
      delete headers[cleanK];
      return this;
    }
    if (Array.isArray(v)) {
      headers[cleanK] = v.map(Response.#stripCrlf);
    } else {
      headers[cleanK] = Response.#stripCrlf(v);
    }
    return this;
  }

  /**
   * set a cookie on the response
   * @param {string} name - cookie name
   * @param {string} value - cookie value
   * @param {object} [options={}] - cookie options (httpOnly, secure, path, expires, domain, sameSite)
   * @returns {Response} this
   */
  cookie(name, value, options = {}) {
    if (!/^[a-zA-Z0-9!#$%&'*+.^_`|~-]+$/.test(name)) {
      throw new DiagnosticError(
        'invalid cookie name',
        {
          for: 'name',
          received: name,
          expected: 'RFC 6265 token characters only (alphanumeric and !#$%&\'*+.^_`|~-)',
          tip: 'avoid spaces, semicolons, commas, quotes, or control characters in cookie names'
        }
      );
    }
    const headers = this.#ensureHeaders();
    this.#state.headersDirty = true;
    const cleanName = Response.#stripCrlf(name);
    const strVal = (value === null || value === undefined) ? '' : String(value);
    const cleanVal = Response.#stripCrlf(strVal);
    if (cleanVal.length > 16384) {
      throw new DiagnosticError(
        'cookie value exceeds maximum size of 16384 characters',
        {
          for: 'value',
          received: `${cleanVal.length} characters`,
          expected: 'string of at most 16384 characters',
          tip: 'keep session or state payloads compact; store large payloads server side instead of in cookies'
        }
      );
    }

    if (options.domain !== undefined && options.domain !== null && options.domain !== '') {
      if (typeof options.domain !== 'string' || /[\r\n]/.test(options.domain) || !/^[a-zA-Z0-9.-]+$/.test(options.domain)) {
        throw new DiagnosticError(
          'invalid cookie domain',
          {
            for: 'domain',
            received: options.domain,
            expected: '/^[a-zA-Z0-9.-]+$/ with no CR/LF characters',
            tip: 'use a hostname like "example.com" or leave domain undefined'
          }
        );
      }
    }

    if (options.path !== undefined && options.path !== null && options.path !== '') {
      if (typeof options.path !== 'string' || options.path.includes(';')) {
        throw new DiagnosticError(
          'invalid cookie path',
          {
            for: 'path',
            received: options.path,
            expected: 'a valid path string without semicolons',
            tip: 'use a path like "/" or "/app" or leave path undefined'
          }
        );
      }
    }

    const encoded = cleanVal.includes(';') || cleanVal.includes(',') || cleanVal.includes(' ') || cleanVal.includes('"') || cleanVal.includes('\\')
      ? encodeURIComponent(cleanVal)
      : cleanVal;
    const parts = [`${cleanName}=${encoded}`];
    if (options.httpOnly) parts.push('HttpOnly');
    if (options.secure) parts.push('Secure');
    parts.push(options.path ? `Path=${Response.#stripCrlf(options.path)}` : 'Path=/');
    if (options.expires) parts.push(`Expires=${new Date(options.expires).toUTCString()}`);
    if (options.maxAge !== undefined && options.maxAge !== null && typeof options.maxAge !== 'boolean' && options.maxAge !== '') {
      const sec = Math.floor(Number(options.maxAge));
      if (Number.isFinite(sec)) parts.push(`Max-Age=${sec}`);
    }
    if (options.domain) parts.push(`Domain=${Response.#stripCrlf(options.domain)}`);
    if (typeof options.sameSite === 'boolean') {
      if (options.sameSite) parts.push('SameSite=Strict');
    } else if (options.sameSite) {
      const sameSiteKey = String(options.sameSite).trim().toLowerCase();
      const sameSiteValue = { lax: 'Lax', strict: 'Strict', none: 'None' }[sameSiteKey];
      if (!sameSiteValue) {
        throw new DiagnosticError(
          'invalid cookie sameSite',
          {
            for: 'sameSite',
            received: options.sameSite,
            expected: 'one of Lax, Strict, None, true, or false',
            tip: 'pass a recognised SameSite value like "Lax" and leave the rest of the cookie string to the framework'
          }
        );
      }
      parts.push(`SameSite=${sameSiteValue}`);
    }
    if (options.priority) {
      const priorityKey = String(options.priority).trim().toLowerCase();
      const priorityValue = { low: 'Low', medium: 'Medium', high: 'High' }[priorityKey];
      if (!priorityValue) {
        throw new DiagnosticError(
          'invalid cookie priority',
          {
            for: 'priority',
            received: options.priority,
            expected: 'one of Low, Medium, High',
            tip: 'pass a recognised Priority value like "Medium"'
          }
        );
      }
      parts.push(`Priority=${priorityValue}`);
    }
    const str = parts.join('; ');

    let existingKey = headers['Set-Cookie'] !== undefined ? 'Set-Cookie' : (headers['set-cookie'] !== undefined ? 'set-cookie' : null);
    if (!existingKey) {
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === 'set-cookie') {
          existingKey = k;
          break;
        }
      }
    }
    if (!existingKey) existingKey = 'Set-Cookie';

    const existing = headers[existingKey];
    if (Array.isArray(existing)) {
      const idx = existing.findIndex(c => c.startsWith(`${cleanName}=`));
      if (idx !== -1) {
        const updated = existing.slice();
        updated[idx] = str;
        headers[existingKey] = updated;
      } else {
        headers[existingKey] = [...existing, str];
      }
    } else if (existing) {
      if (existing.startsWith(`${cleanName}=`)) {
        headers[existingKey] = [str];
      } else {
        headers[existingKey] = [existing, str];
      }
    } else {
      headers[existingKey] = [str];
    }
    return this;
  }

  /**
   * send a response body (string, buffer, or object)
   * automatically detects and serializes objects as json
   * @param {string|Buffer|Uint8Array|object} body - response payload
   * @returns {Response} this
   */
  send(body) {
    if (this.#state.sent) return this;

    if (typeof body !== 'string' && !Buffer.isBuffer(body) && !(body instanceof Uint8Array)) {
      if (body === undefined || body === null) {
        body = '';
      } else if (typeof body === 'object') {
        return this.json(body);
      } else {
        body = String(body);
      }
    }

    const resHeaders = this.#state.headers;
    const hasExplicitHeaders = resHeaders !== null;
    const contentType = this.#state.pendingContentType ?? (hasExplicitHeaders ? (resHeaders['Content-Type'] || resHeaders['content-type'] || HTML_CT) : HTML_CT);

    if (typeof body === 'string' && contentType.indexOf('text/html') !== -1 && this.#state.debugEnabled) {
      const reqCold = getRequestCold(this.#state.req) ?? null;
      const payload = this.#buildDebugPayload();
      if (payload) {
        const safePayload = payload.replace(/<\//g, '<\\/');
        let tag = `<script type="application/json" id="d-debugbar-payload" d-spa-keep data-dspa-clean="false">${safePayload}</script>`;

        if (reqCold?.debug?.renderedViews && this.#state.app.views) {
          const maps = {};
          for (const vn of reqCold.debug.renderedViews) {
            const cached = this.#state.app.views.compiledCache.get(vn);
            if (cached?.lineMap) maps[vn] = { map: cached.lineMap };
          }
          if (Object.keys(maps).length > 0) {
            tag += `\n<script type="application/json" id="d-view-maps" d-spa-keep data-dspa-clean="false">${JSON.stringify(maps).replace(/<\//g, '<\\/')}</script>`;
          }
        }

        const idx = body.lastIndexOf('</body>');
        if (idx !== -1) {
          body = body.slice(0, idx) + tag + body.slice(idx);
        } else {
          body += tag;
        }
      }
    }

    const rawRes = this.#state.raw;
    const isNative = this.#state.native;

    if (this.#state.req?.method === 'HEAD') {
      const headers = this.#ensureHeaders();
      if (!headers['Content-Type']) headers['Content-Type'] = contentType;
      if (isNative) {
        this.#stripContentLength(headers);
        this.#lowSend('', headers);
        return this;
      }
      if (this.statusCode !== 204 && this.statusCode !== 304 && !headers['Content-Length'] && !headers['content-length']) {
        headers['Content-Length'] = String(Buffer.isBuffer(body) ? body.length : Buffer.byteLength(body));
      }
      if (rawRes.destroyed || rawRes.writableEnded) {
        this.#markSent();
        return this;
      }
      rawRes.writeHead(this.statusCode, headers);
      rawRes.end();
      this.#markSent();
      return this;
    }

    const isCompressible = typeof body === 'string' && body.length > 1400 && this.statusCode !== 204 && this.statusCode !== 304 && (
      !hasExplicitHeaders || COMPRESSIBLE.has(contentType.indexOf(';') !== -1 ? contentType.slice(0, contentType.indexOf(';')).trim() : contentType)
    );
    if (isCompressible) {
      const accept = this.#state.req ? getRequestHeader(this.#state.req, 'accept-encoding') : undefined;
      if (acceptsGzipEncoding(accept)) {
        const headers = this.#ensureHeaders();
        if (!Response.#hasHeader(headers, 'content-type')) headers['Content-Type'] = contentType;
        let varyKey = headers['Vary'] !== undefined ? 'Vary' : (headers['vary'] !== undefined ? 'vary' : null);
        if (!varyKey) {
          for (const k of Object.keys(headers)) {
            if (k.toLowerCase() === 'vary') {
              varyKey = k;
              break;
            }
          }
        }
        if (!varyKey) varyKey = 'Vary';

        const existingVary = headers[varyKey];
        if (!existingVary || (Array.isArray(existingVary) && existingVary.length === 0)) {
          headers[varyKey] = 'Accept-Encoding';
        } else {
          const valStr = Array.isArray(existingVary) ? existingVary.join(', ') : String(existingVary);
          if (valStr !== '*') {
            if (!/\baccept-encoding\b/i.test(valStr)) {
              headers[varyKey] = valStr ? `${valStr}, Accept-Encoding` : 'Accept-Encoding';
            } else if (Array.isArray(existingVary)) {
              headers[varyKey] = valStr;
            }
          }
        }
        if (isNative) {
          const buf = Buffer.from(body);
          zlib.gzip(buf, (err, compressed) => {
            if (!err) {
              this.#stripContentLength(headers);
              headers['Content-Encoding'] = 'gzip';
              this.#lowSend(compressed, headers);
            } else {
              this.#stripContentLength(headers);
              this.#lowSend(body, headers);
            }
          });
          return this;
        }
        zlib.gzip(Buffer.from(body), (err, compressed) => {
          if (rawRes.destroyed || rawRes.writableEnded) {
            this.#markSent();
            return;
          }
          if (!err) {
            delete headers['Content-Length'];
            delete headers['content-length'];
            headers['Content-Length'] = String(compressed.length);
            headers['Content-Encoding'] = 'gzip';
            rawRes.writeHead(this.statusCode, headers);
            rawRes.end(compressed);
          } else {
            rawRes.writeHead(this.statusCode, headers);
            rawRes.end(body);
          }
          this.#markSent();
        });
        return this;
      }
    }

    if (isNative) {
      if (
        !hasExplicitHeaders &&
        !(this.#state.debugEnabled && getRequestCold(this.#state.req)?.debug)
      ) {
        this.#lowSend(body, contentType);
        return this;
      }
      const headers = this.#ensureHeaders();
      if (
        !this.#state.headersDirty &&
        !(this.#state.debugEnabled && getRequestCold(this.#state.req)?.debug)
      ) {
        this.#lowSend(body, headers['Content-Type'] || headers['content-type'] || contentType);
        return this;
      }
      if (!Response.#hasHeader(headers, 'content-type')) headers['Content-Type'] = contentType;
      this.#stripContentLength(headers);
      this.#lowSend(body, headers);
      return this;
    }

    let headers;
    const baseHtmlHeaders = getAppBaseHtmlHeaders(this.#state.app);
    if (!hasExplicitHeaders && this.#state.pendingContentType === null && baseHtmlHeaders) {
      headers = baseHtmlHeaders;
    } else {
      headers = this.#ensureHeaders();
      if (!Response.#hasHeader(headers, 'content-type')) headers['Content-Type'] = contentType;
    }
    return this.#sendHttp(body, headers);
  }

  #sendHttp(body, headers) {
    const rawRes = this.#state.raw;
    if (this.statusCode !== 204 && this.statusCode !== 304 && (typeof body === 'string' || Buffer.isBuffer(body))) {
      headers = this.#withContentLength(headers, String(Buffer.isBuffer(body) ? body.length : Buffer.byteLength(body)));
    }
    if (rawRes.destroyed || rawRes.writableEnded) {
      this.#markSent();
      return this;
    }
    rawRes.writeHead(this.statusCode, headers);
    rawRes.end(body);
    this.#markSent();
    return this;
  }

  /**
   * send a json response with the correct content type header
   * @param {object} obj - the object to serialize
   * @returns {Response} this
   */
  json(obj) {
    if (this.#state.sent) return this;
    this.#state.isJson = true;

    let targetObj = obj;
    const req = this.#state.req;
    const reqCold = getRequestCold(req);
    const errors = this.#state.cold?.errors;
    const hasDebug = Boolean(reqCold?.debug) && this.#state.debugEnabled;
    if ((errors || hasDebug) && obj && typeof obj === 'object' && !Array.isArray(obj)) {
      targetObj = { ...obj };
      if (errors) targetObj.errors = errors;
      if (hasDebug) {
        const payload = this.#buildDebugPayload();
        if (payload) targetObj._debugbar = JSON.parse(payload);
      }
    }

    const str = JSON.stringify(targetObj);
    if (req?.method === 'HEAD') {
      return this.type(JSON_CT).send(str);
    }

    const resHeaders = this.#state.headers;
    if (this.#state.native) {
      if (resHeaders === null) {
        this.#lowSend(str, this.#state.pendingContentType || JSON_CT);
        return this;
      }
      if (!Response.#hasHeader(resHeaders, 'content-type')) resHeaders['Content-Type'] = JSON_CT;
      if (!this.#state.headersDirty) {
        this.#lowSend(str, resHeaders['Content-Type'] || resHeaders['content-type'] || JSON_CT);
        return this;
      }
      this.#stripContentLength(resHeaders);
      this.#lowSend(str, resHeaders);
      return this;
    }

    return this.#sendJsonHttp(str, resHeaders);
  }

  #sendJsonHttp(str, resHeaders) {
    const rawRes = this.#state.raw;
    let headers = this.#state.pendingContentType !== null ? this.#ensureHeaders() : (resHeaders !== null ? resHeaders : NODE_JSON_HEADERS);
    if (headers !== NODE_JSON_HEADERS && !Response.#hasHeader(headers, 'content-type')) {
      headers['Content-Type'] = JSON_CT;
    }
    if (this.statusCode !== 204 && this.statusCode !== 304) {
      headers = this.#withContentLength(headers, String(Buffer.byteLength(str)));
    }
    if (rawRes.destroyed || rawRes.writableEnded) {
      this.#markSent();
      return this;
    }
    rawRes.writeHead(this.statusCode, headers);
    rawRes.end(str);
    this.#markSent();
    return this;
  }

  /**
   * stream a response body in chunks with backpressure support
   * the writer receives (write, close) where write(chunk) returns a promise
   * that resolves when the transport is ready for more data. close() ends
   * the response.
   * @param {function} writer - async (write, close) => void
   * @returns {Response} this
   */
  stream(writer) {
    if (this.#state.sent) return this;
    const cold = this.#cold();
    const headers = this.#ensureHeaders();
    const rawRes = this.#state.raw;
    const isNative = this.#state.native;

    if (this.#state.req?.method === 'HEAD') {
      if (isNative) {
        this.#stripContentLength(headers);
        this.#lowSend('', headers);
        return this;
      }
      if (!rawRes.destroyed && !rawRes.writableEnded) {
        rawRes.writeHead(this.statusCode, headers);
        rawRes.end();
      }
      this.#markSent();
      return this;
    }

    cold.streaming = true;
    this.#state.sent = true;

    if (isNative) {
      this.#streamNative(writer, headers);
    } else {
      this.#streamNode(writer, headers);
    }

    return this;
  }

  /**
   * redirect to a url with the given status code
   * validates the url to prevent open redirect attacks
   * @param {string} url - target url
   * @param {number} [code=302] - http status code
   * @param {boolean} [force=false] - force client side redirect even for spa requests
   * @returns {Response} this
   */
  redirect(url, code = 302, force = false) {
    if (this.#state.sent) return this;
    const cold = this.#cold();
    cold.redirected = true;
    if (typeof code === 'boolean') {
      force = code;
      code = 302;
    }

    if (!url || typeof url !== 'string' || !url.trim()) {
      throw new DiagnosticError(
        'invalid redirect url, url must be a non empty string',
        {
          for: 'url',
          received: url,
          expected: 'an absolute path (/path) or a same origin absolute url (https://example.com)',
          tip: 'pass a destination path like /dashboard or redirect back with back()'
        }
      );
    }

    const cleanUrl = Response.#stripCrlf(url).trim();
    if (/^[/\\]{2}/.test(cleanUrl)) {
      throw new DiagnosticError(
        'invalid redirect url, protocol relative urls are not allowed',
        {
          for: 'url',
          received: url,
          expected: 'an absolute path (/path) or a same origin absolute url (https://example.com)',
          tip: 'protocol relative urls (//example.com) can route to arbitrary hosts and are blocked'
        }
      );
    }

    if (/[\u0000-\u001f\u007f]/.test(url)) {
      throw new DiagnosticError(
        'invalid redirect url, control characters are not allowed',
        {
          for: 'url',
          received: url,
          expected: 'an absolute path (/path) or a same origin absolute url (https://example.com)',
          tip: 'strip tabs and other control characters before passing a user supplied target to redirect()'
        }
      );
    }

    if (!cleanUrl.startsWith('/')) {
      try {
        const urlObj = new URL(cleanUrl);
        const appUrl = new URL(Config.get('app.url') || 'http://localhost');

        const isLocalHost = this.#state.app?.env === 'local' && isLocalOrLanOrigin(cleanUrl);
        if (!isLocalHost && urlObj.origin !== appUrl.origin) {
          throw new DiagnosticError(
            'invalid redirect url, cross origin redirects are not allowed',
            {
              for: 'url',
              received: url,
              expected: `an origin matching APP_URL (${appUrl.origin})`,
              tip: 'set APP_URL in .env to the allowed origin, or use a same origin path like /dashboard'
            }
          );
        }
      } catch (err) {
        if (err.isDiagnostic) throw err;
        throw new DiagnosticError(
          'invalid redirect url, failed to parse',
          {
            for: 'url',
            received: url,
            expected: 'a valid absolute or path only URL',
            tip: 'use new URL() parseable forms like https://example.com/path or /path'
          }
        );
      }
    }

    const targetUrl = cleanUrl;
    const isSPA = this.#state.req?.headers && this.#state.req.headers['x-requested-with'] === 'dSPAHttpRequest';
    if (isSPA && force) {
      this.set('X-Redirect-Force', 'true');
      return this.json({ redirect: targetUrl, force: true });
    }

    if (this.#state.req?.isAjax && cold.errors) {
      return this.status(422).json({ errors: cold.errors });
    }

    cold.pendingRedirect = { url: targetUrl, code, force };
    queueMicrotask(() => {
      if (cold.pendingRedirect !== null && !this.#state.sent) {
        this.#flushRedirect();
      }
    });
    return this;
  }

  /**
   * redirect to the previous url or a fallback
   * @param {string} [fallback='/'] - fallback url when no previous url
   * @param {number} [code=302] - http status code
   * @param {boolean} [force=false] - force client side redirect even for spa requests
   * @returns {Response} this
   */
  back(fallback = '/', code = 302, force = false) {
    if (typeof code === 'boolean') {
      force = code;
      code = 302;
    }
    const req = this.#state.req;
    let referer = req?.headers?.referer;
    if (referer) {
      try {
        const parsed = new URL(referer, 'http://localhost');
        const reqHost = req?.headers?.host;
        if (!reqHost || parsed.host === reqHost) {
          referer = parsed.pathname + (parsed.search || '');
        } else {
          referer = null;
        }
      } catch {
        referer = null;
      }
    }
    const sessionData = getRequestCold(req)?.sessionData ?? null;
    const prevFromSession = sessionData?._previous;
    let url = req?.previousUrl || prevFromSession || referer || fallback;

    const currentUrl = req?.originalUrl || req?.url;
    if (url === currentUrl) {
      url = fallback;
    }

    return this.redirect(url, code, force);
  }

  /**
   * schedule a view render for the next tick
   * @param {string} viewName - name of the view template
   * @param {object} [data={}] - data to pass to the view
   * @returns {Response} this
   */
  render(viewName, data = {}) {
    const cold = this.#cold();
    cold.renderView = viewName;
    if (cold.renderData) {
      if (!cold.renderDataOwned) {
        cold.renderData = { ...cold.renderData, ...data };
        cold.renderDataOwned = true;
      } else {
        Object.assign(cold.renderData, data);
      }
    } else {
      cold.renderData = data;
      cold.renderDataOwned = false;
    }
    cold.renderStack = this.#state.debugEnabled ? new Error().stack : undefined;

    if (!cold.renderScheduled) {
      cold.renderScheduled = true;
      if (!this.#state.inDispatch) {
        cold.renderHandle = setImmediate(() => this.#renderView());
      }
    }

    return this;
  }

  /**
   * attach validation errors to the response and flash them to the session
   * @param {object} errorsObj - key/value error pairs
   * @returns {Response} this
   */
  withErrors(errorsObj) {
    const cold = this.#cold();
    cold.errors = errorsObj;
    const req = this.#state.req;
    if (req?.session && typeof req.session.flash === 'function') {
      const reqCold = ensureRequestCold(req);
      reqCold.flashPromise = (reqCold.flashPromise || Promise.resolve())
        .then(() => req.session.flash('errors', errorsObj))
        .catch(() => { });
    }
    if (cold.renderData) {
      if (!cold.renderDataOwned) {
        cold.renderData = { ...cold.renderData };
        cold.renderDataOwned = true;
      }
      cold.renderData.errors = errorsObj;
    }
    if (cold.pendingAbortAjax && typeof cold.pendingAbortAjax === 'object') {
      cold.pendingAbortAjax.errors = errorsObj;
    }
    if (cold.pendingRedirect && this.#state.req?.isAjax) {
      cold.pendingRedirect = null;
      this.status(422).json({ errors: errorsObj });
    }
    return this;
  }

  /**
   * flash old input data to the session for form repopulation
   * @param {object} [data={}] - input key/value pairs
   * @returns {Response} this
   */
  withInput(data = {}) {
    const req = this.#state.req;
    if (req?.session && typeof req.session.flash === 'function') {
      const reqCold = ensureRequestCold(req);
      reqCold.flashPromise = (reqCold.flashPromise || Promise.resolve())
        .then(() => req.session.flash('_old', data))
        .catch(() => { });
    }
    return this;
  }

  /**
   * flash an arbitrary key/value pair to the session
   * @param {string} key - flash key
   * @param {*} value - flash value
   * @returns {Response} this
   */
  with(key, value) {
    const req = this.#state.req;
    if (req?.session && typeof req.session.flash === 'function') {
      const reqCold = ensureRequestCold(req);
      reqCold.flashPromise = (reqCold.flashPromise || Promise.resolve())
        .then(() => req.session.flash(key, value))
        .catch(() => { });
    }
    return this;
  }

  /**
   * merge extra data into the render data
   * @param {object} extraData - additional view data
   * @returns {Response} this
   */
  withData(extraData) {
    const cold = this.#cold();
    if (!cold.renderData) {
      cold.renderData = { ...extraData };
      cold.renderDataOwned = true;
      return this;
    }
    if (!cold.renderDataOwned) {
      cold.renderData = { ...cold.renderData, ...extraData };
      cold.renderDataOwned = true;
      return this;
    }
    Object.assign(cold.renderData, extraData);
    return this;
  }
}
