/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { PassThrough, Readable } from 'stream';
import Request from '../http/Request.js';
import Response from '../http/Response.js';
import Config from '../support/Config.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { isAllowedSocketOrigin } from '../support/InternalHelpers.js';
import { readHeaders, readContentType, resolveRedirectHost } from './TransportCommon.js';
import { getAppPipeline } from '../support/AppState.js';
import { getTransportState } from '../support/RuntimeState.js';
import {
  registerNativeContextProto,
  ensureCtxState,
  getCtxState,
  isCtxAborted as ctxIsAborted
} from '../http/HttpState.js';

import { getResponseCold, isResponseSent, hasResponsePendingAction } from '../http/ResponseState.js';

class NativeRequestContext {
  static {
    registerNativeContextProto(this.prototype, (ctx) => ctx.#markAborted());
  }

  constructor(nativeReq, nativeRes, method, url, path, localPort = null) {
    this.nativeReq = nativeReq;
    this.nativeRes = nativeRes;
    this.method = method;
    this.url = url;
    this.path = path;
    this.originalUrl = url;
    this.ip = null;
    this.headers = null;
    this.localPort = localPort;
  }

  #markAborted() {
    const st = ensureCtxState(this);
    st.aborted = true;
    st.bodyDone = true;
    const stream = st.stream;
    if (stream && !stream.destroyed) {
      stream.destroy(new Error('request aborted'));
    }
    if (typeof st.bodyPromiseDone === 'function') {
      st.bodyPromiseDone();
    }
  }

  static initBody(ctx, streamHeaders, isMultipart, bodyChunks, bodyStream, bodyPromise, bodyPromiseDone) {
    const st = ensureCtxState(ctx);
    st.streamHeaders = streamHeaders;
    st.bodyDone = false;
    st.oversize = false;
    st.promise = bodyPromise;
    st.bodyPromiseDone = bodyPromiseDone;
    if (isMultipart) {
      st.stream = bodyStream;
    } else {
      st.chunks = bodyChunks;
    }
  }

  static markOverSize(ctx) {
    const st = ensureCtxState(ctx);
    st.oversize = true;
    st.bodyDone = true;
    if (st.chunks) {
      st.chunks.length = 0;
      st.chunks = null;
    }
  }

  static markBodyDone(ctx) {
    ensureCtxState(ctx).bodyDone = true;
  }

  static getActiveStream(ctx) {
    return getCtxState(ctx)?.stream ?? null;
  }

  static isAborted(ctx) {
    return ctxIsAborted(ctx);
  }

  static createNonMultipartStream(ctx, bodyChunks, streamHeaders, maxSize) {
    return () => {
      const st = getCtxState(ctx);
      if (st?.stream) return st.stream;
      if (st?.bodyDone) {
        const overSize = st.oversize;
        const chunks = st.chunks;
        // cache the joined body on the context state so repeat stream requests do not re-concat on every call
        if (!st.fullBody) {
          st.fullBody = overSize || !chunks ? Buffer.alloc(0) : (chunks.length === 1 ? chunks[0] : Buffer.concat(chunks));
        }
        const fullBody = st.fullBody;
        const stream = Readable.from([fullBody]);
        stream.headers = streamHeaders;
        if (overSize || st.aborted) {
          stream.on('error', () => { });
          stream.destroy(overSize ? NativeTransport.createBodyTooLargeError('exceeded limit', maxSize, false) : new Error('request aborted'));
        }
        return stream;
      }
      const liveStream = new PassThrough({ highWaterMark: 64 * 1024 });
      liveStream.on('error', () => { });
      liveStream.headers = streamHeaders;
      for (let i = 0; i < bodyChunks.length; i++) {
        liveStream.push(bodyChunks[i]);
      }
      ensureCtxState(ctx).stream = liveStream;
      return liveStream;
    };
  }

  static createAbortHandler(ctx) {
    return () => ctx.#markAborted();
  }
}

export default class NativeTransport {
  #onRequest;
  #pipeline;
  #app;
  #transport;
  #uncaughtHandler;
  #closed;
  #listenGeneration;
  #localPort;

  constructor(transport) {
    this.#transport = transport;
    this.#app = getTransportState(transport).app;
    this.#pipeline = getAppPipeline(this.#app);
    this.#onRequest = this.#handleIncomingRequest.bind(this);
    this.#uncaughtHandler = null;
    this.#closed = false;
    this.#listenGeneration = 0;
    this.#localPort = null;
  }

  #removeUncaughtHandler() {
    if (!this.#uncaughtHandler) return;
    process.removeListener('uncaughtException', this.#uncaughtHandler);
    this.#uncaughtHandler = null;
  }

  static createBodyTooLargeError(received, maxSize, isMultipart) {
    return new DiagnosticError('request body too large', {
      status: 413,
      for: 'body',
      received,
      expected: `at most ${maxSize} bytes`,
      tip: isMultipart ? 'raise app.maxUploadSize in config/app.js' : 'raise app.maxBodySize in config/app.js'
    });
  }

  async listen(port, host = null) {
    const app = this.#app;
    // a reused instance drops the previous listen handler and bumps the generation so stale redirect callbacks cannot resurrect state
    this.#removeUncaughtHandler();
    this.#closed = false;
    this.#localPort = null;
    const generation = ++this.#listenGeneration;
    const uncaughtHandler = (err) => {
      const message = err && err.message ? err.message : String(err);
      if (app.logger) {
        app.logger.error('[transport] uncaught: ' + message);
      }
      if (typeof app.close === 'function') {
        app.close().finally(() => process.exit(1));
      } else {
        process.exit(1);
      }
    };
    this.#uncaughtHandler = uncaughtHandler;
    process.prependListener('uncaughtException', uncaughtHandler);

    const transportState = getTransportState(this.#transport);
    const native = transportState.nativeModule;
    const hasTls = Boolean(transportState.tlsOptions);
    let nativeApp;
    try {
      nativeApp = this.#createNativeApp(native, hasTls);
    } catch (err) {
      this.#removeUncaughtHandler();
      throw err;
    }
    transportState.nativeApp = nativeApp;

    try {
      this.#attachRequestHandler(nativeApp);
      this.#bootWebsockets(nativeApp, native);
    } catch (err) {
      this.#removeUncaughtHandler();
      try { if (typeof nativeApp.close === 'function') nativeApp.close(); } catch { }
      throw err;
    }

    const usClose = native.us_listen_socket_close || native.default?.us_listen_socket_close;
    const closeAsyncFn = nativeApp.closeAsync ? nativeApp.closeAsync.bind(nativeApp) : null;

    const warnClose = (message) => {
      try { this.#app?.logger?.warn?.(message); } catch { }
    };
    const syncCloseNative = (token) => {
      try {
        if (typeof nativeApp.close === 'function') nativeApp.close();
        else if (usClose && token) usClose(token);
      } catch (err) {
        warnClose(`[transport] native synchronous close failed: ${err?.message || err}`);
      }
    };

    return new Promise((resolve, reject) => {
      const onListen = (token) => {
        if (!token) {
          this.#removeUncaughtHandler();
          syncCloseNative(null);
          return reject(new DiagnosticError(`native transport failed to listen on port ${port}`, {
            tip: `check if port ${port} is already in use by another process`
          }));
        }

        transportState.nativeToken = token;
        let closed = false;
        const close = () => {
          if (closed) return Promise.resolve();
          closed = true;
          this.#closed = true;
          this.#removeUncaughtHandler();
          transportState.nativeToken = null;
          transportState.nativeApp = null;
          if (transportState.redirectApp) {
            try {
              if (typeof transportState.redirectApp.close === 'function') {
                transportState.redirectApp.close();
              } else if (usClose && transportState.redirectToken) {
                usClose(transportState.redirectToken);
              }
            } catch (err) {
              warnClose(`[transport] native redirect close failed: ${err?.message || err}`);
            }
            transportState.redirectApp = null;
            transportState.redirectToken = null;
          }
          if (closeAsyncFn) {
            return new Promise((resolveClose) => {
              let settled = false;
              const finish = (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                if (err) {
                  warnClose(`[transport] native closeAsync reported an error: ${err?.message || err}; falling back to synchronous close`);
                  syncCloseNative(token);
                }
                resolveClose();
              };
              const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                warnClose('[transport] native close timed out; falling back to synchronous close');
                syncCloseNative(token);
                resolveClose();
              }, 2000);
              try {
                closeAsyncFn((err) => finish(err || null));
              } catch (err) {
                warnClose(`[transport] native closeAsync threw: ${err?.message || err}; falling back to synchronous close`);
                finish(null);
                syncCloseNative(token);
              }
            });
          }
          syncCloseNative(token);
          return Promise.resolve();
        };
        this.#app.registerCleanup(close);
        let actualPort;
        try {
          actualPort = port === 0 && native.us_socket_local_port ? native.us_socket_local_port(token) : port;
          this.#localPort = actualPort;
          if (hasTls && transportState.tlsOptions?.redirect) {
            this.#startNativeRedirect(native, actualPort, generation);
          }
        } catch (err) {
          closed = true;
          this.#removeUncaughtHandler();
          syncCloseNative(token);
          return reject(err);
        }
        resolve({
          listen: () => { },
          close,
          address: () => ({ port: actualPort }),
          nativeToken: token,
          nativeApp
        });
      };

      try {
        if (host) {
          nativeApp.listen(host, port, onListen);
        } else {
          nativeApp.listen(port, onListen);
        }
      } catch (err) {
        this.#removeUncaughtHandler();
        reject(err);
      }
    });
  }

  #createNativeApp(native, hasTls) {
    const tlsOptions = getTransportState(this.#transport).tlsOptions;
    if (hasTls) {
      const SSLAppConstructor = native.SSLApp || native.default?.SSLApp;
      if (!SSLAppConstructor) {
        throw new DiagnosticError('native ssl app constructor not found in dfws binary', {
          for: 'transport',
          expected: 'SSLApp export on native dfws module',
          tip: 'check dfws installation or rebuild native binaries'
        });
      }

      try {
        const nativeApp = SSLAppConstructor({
          key_file_name: tlsOptions.primary.key,
          cert_file_name: tlsOptions.primary.cert,
          ...(tlsOptions.primary.ca ? { ca_file_name: tlsOptions.primary.ca } : {})
        });

        const additionals = Array.isArray(tlsOptions.additional) ? tlsOptions.additional : [];
        for (const additional of additionals) {
          nativeApp.addServerName(additional.domain, {
            key_file_name: additional.key,
            cert_file_name: additional.cert,
            ...(additional.ca ? { ca_file_name: additional.ca } : {})
          });
        }
        return nativeApp;
      } catch (err) {
        throw new DiagnosticError(`native ssl initialization failed: ${err?.message || err}`, {
          for: 'transport',
          expected: 'valid ssl certificates and keys',
          tip: 'verify that key and cert file paths exist and are valid pem files'
        });
      }
    }

    const AppConstructor = native.App || native.default?.App;
    if (!AppConstructor) {
      throw new DiagnosticError('native app constructor not found in dfws binary', {
        for: 'transport',
        expected: 'App export on native dfws module',
        tip: 'check dfws installation or rebuild native binaries'
      });
    }
    return AppConstructor();
  }

  #attachRequestHandler(nativeApp) {
    nativeApp.any('/*', this.#onRequest);
  }

  #handleIncomingRequest(nativeRes, nativeReq, methodArg, rawUrlArg, queryArg) {
    const method = methodArg || (nativeReq && typeof nativeReq.getMethod === 'function' ? nativeReq.getMethod().toUpperCase() : 'GET');
    const rawUrl = rawUrlArg !== undefined ? rawUrlArg : (nativeReq && typeof nativeReq.getUrl === 'function' ? nativeReq.getUrl() : '/');
    const query = queryArg !== undefined ? queryArg : (nativeReq && typeof nativeReq.getQuery === 'function' ? nativeReq.getQuery() : '');
    // one trailing slash is stripped here for path matching while url keeps its original form
    let url = rawUrl;
    let path = rawUrl;
    if (query) {
      const qi = rawUrlArg === undefined ? rawUrl.indexOf('?') : -1;
      const pathOnly = qi === -1 ? rawUrl : rawUrl.slice(0, qi);
      url = `${pathOnly}?${query}`;
      path = pathOnly.length > 1 && pathOnly.charCodeAt(pathOnly.length - 1) === 47 ? pathOnly.slice(0, -1) : pathOnly;
    } else if (rawUrl.length > 1 && rawUrl.charCodeAt(rawUrl.length - 1) === 47) {
      path = rawUrl.slice(0, -1);
    }

    let ctx = null;
    let req = null;
    let res = null;
    let abortedAttached = false;
    try {
      ctx = new NativeRequestContext(nativeReq, nativeRes, method, url, path, this.#localPort);
      // get and head bodies stay unattached because header probes or eager setup on every get measured slower than the parity they bought, see the perf section in the fix brief
      const hasBody = method !== 'GET' && method !== 'HEAD';
      if (hasBody) {
        abortedAttached = true;
        nativeRes.onAborted(NativeRequestContext.createAbortHandler(ctx));
        this.#setupBodyHandling(ctx, nativeRes, nativeReq);
      }

      req = new Request(ctx, this.#app);
      res = new Response(nativeRes, this.#app, req);

      const result = this.#pipeline.dispatch(req, res);
      if (result && typeof result.then === 'function') {
        if (!abortedAttached && !getResponseCold(res)?.streaming) {
          abortedAttached = true;
          nativeRes.onAborted(NativeRequestContext.createAbortHandler(ctx));
        }
        void req.headers;
        result.catch((err) => {
          this.#handleRequestError(err, req, res, nativeRes);
        });
      } else if (!isResponseSent(res)) {
        if (!abortedAttached) {
          abortedAttached = true;
          nativeRes.onAborted(NativeRequestContext.createAbortHandler(ctx));
        }
        if (hasResponsePendingAction(res)) {
          void req.headers;
        }
      }
    } catch (err) {
      if (res && req && !isResponseSent(res)) {
        if (!abortedAttached && ctx) {
          try { nativeRes.onAborted(NativeRequestContext.createAbortHandler(ctx)); } catch { }
        }
        try { void req.headers; } catch { }
      }
      this.#handleRequestError(err, req, res, nativeRes);
    }
  }

  #handleRequestError(err, req, res, nativeRes) {
    if (req && res) {
      try {
        this.#app.errorHandler.handle(err, req, res);
        return;
      } catch { }
      let sent = false;
      try { sent = isResponseSent(res); } catch { }
      if (sent) return;
    }
    // pre dispatch failures have no response object so the native socket is closed directly
    try { nativeRes.close(); } catch { }
  }

  #setupBodyHandling(ctx, nativeRes, nativeReq) {
    const contentType = readContentType(nativeReq);
    const isMultipart = (contentType || '').split(';')[0].trim().toLowerCase() === 'multipart/form-data';
    const maxSize = isMultipart ? Request.maxUploadSize : Request.maxBodySize;
    const streamHeaders = { 'content-type': (contentType || '').replace(/\s*;\s*/g, '; ') };

    let bodyPromiseDone;
    const bodyPromise = new Promise((resolve) => { bodyPromiseDone = resolve; });

    let bodyChunks = null;
    let bodyStream = null;

    if (isMultipart) {
      bodyStream = new PassThrough({ highWaterMark: 64 * 1024 });
      bodyStream.on('error', () => { });
      bodyStream.headers = streamHeaders;
      ctx.createReadableStream = () => bodyStream;
    } else {
      bodyChunks = [];
      ctx.createReadableStream = NativeRequestContext.createNonMultipartStream(ctx, bodyChunks, streamHeaders, maxSize);
    }

    NativeRequestContext.initBody(ctx, streamHeaders, isMultipart, bodyChunks, bodyStream, bodyPromise, bodyPromiseDone);
    this.#attachDataHandler(ctx, nativeRes, bodyChunks, bodyStream, bodyPromiseDone, maxSize, isMultipart);
  }

  #attachDataHandler(ctx, nativeRes, bodyChunks, bodyStream, bodyPromiseDone, maxSize, isMultipart) {
    let bodySize = 0;
    let oversize = false;
    nativeRes.onData((chunk, isLast) => {
      if (oversize) return;
      if (NativeRequestContext.isAborted(ctx)) return;
      let copy;
      // buffer chunks are already owned copies so they are reused without a second copy
      if (Buffer.isBuffer(chunk)) {
        copy = chunk;
      } else if (chunk instanceof ArrayBuffer) {
        copy = Buffer.from(new Uint8Array(chunk));
      } else if (chunk && typeof chunk === 'object' && chunk.byteLength !== undefined) {
        copy = Buffer.from(new Uint8Array(chunk.buffer || chunk, chunk.byteOffset || 0, chunk.byteLength));
      } else {
        copy = Buffer.from(chunk);
      }
      bodySize += copy.byteLength;
      if (bodySize > maxSize) {
        oversize = true;
        NativeRequestContext.markOverSize(ctx);
        const activeStream = bodyStream || NativeRequestContext.getActiveStream(ctx);
        if (activeStream && !activeStream.destroyed) {
          activeStream.destroy(NativeTransport.createBodyTooLargeError(`${bodySize} bytes`, maxSize, isMultipart));
        }
        bodyPromiseDone();
        // the socket is not killed here because the response layer sends the 413 with connection close after the parse rejection surfaces
        return;
      }
      if (isMultipart) {
        bodyStream.push(copy);
        if (isLast) {
          NativeRequestContext.markBodyDone(ctx);
          bodyStream.push(null);
          bodyPromiseDone();
        }
        return;
      }
      bodyChunks.push(copy);
      const liveStream = NativeRequestContext.getActiveStream(ctx);
      if (liveStream && !liveStream.destroyed) {
        liveStream.push(copy);
      }
      if (isLast) {
        NativeRequestContext.markBodyDone(ctx);
        if (liveStream && !liveStream.destroyed) liveStream.push(null);
        bodyPromiseDone();
      }
    });
  }

  #startNativeRedirect(native, httpsPort, generation = -1) {
    const AppConstructor = native.App || native.default?.App;
    if (!AppConstructor) return;

    const redirectApp = AppConstructor();
    const usClose = native.us_listen_socket_close || native.default?.us_listen_socket_close;
    const portSuffix = httpsPort !== 443 ? ':' + httpsPort : '';

    redirectApp.any('/*', (res, req) => {
      try {
        const host = resolveRedirectHost(req.getHeader('host'), Config.get('app.url'));
        const rawUrl = req.getUrl();
        const query = typeof req.getQuery === 'function' ? req.getQuery() : '';
        const rawCombined = query ? `${rawUrl}?${query}` : rawUrl;
        const url = rawCombined.replace(/[\r\n]/g, '');
        res.writeStatus('301 Moved Permanently');
        res.writeHeader('location', 'https://' + host + portSuffix + url);
        res.end('');
      } catch {
        try {
          res.writeStatus('400 Bad Request');
          res.end('');
        } catch { }
      }
    });

    redirectApp.listen(80, (token) => {
      if (this.#closed || generation !== this.#listenGeneration) {
        // the main server closed or a newer listen superseded this one so a late redirect listener is shut down instead of leaked
        if (typeof redirectApp.close === 'function') {
          try { redirectApp.close(); } catch { }
        } else if (token && usClose) {
          try { usClose(token); } catch { }
        }
        return;
      }
      if (token) {
        const transportState = getTransportState(this.#transport);
        transportState.redirectToken = token;
        transportState.redirectApp = redirectApp;
        this.#app.registerCleanup(() => {
          const stateNow = getTransportState(this.#transport);
          // the wrapper close path nulls redirect state first so this cleanup must not close the same app twice
          if (!stateNow || stateNow.redirectApp !== redirectApp) return;
          stateNow.redirectApp = null;
          stateNow.redirectToken = null;
          if (typeof redirectApp.close === 'function') {
            try { redirectApp.close(); } catch { }
          } else if (usClose) {
            try { usClose(token); } catch { }
          }
        });
      } else {
        try { this.#app?.logger?.warn?.('[tls] native redirect server failed to listen on port 80'); } catch { }
        if (typeof redirectApp.close === 'function') {
          try { redirectApp.close(); } catch { }
        }
      }
    });
  }

  #bootWebsockets(nativeApp, native) {
    const socketRouter = this.#app.socketRouter;
    const app = this.#app;
    socketRouter.attachServer(nativeApp);

    nativeApp.ws('/ws', {
      compression: native.SHARED_COMPRESSOR || 0,
      maxPayloadLength: (parseInt(Config.get('socket.maxPayload')) || 1) * 1024 * 1024,
      maxBackpressure: 1024 * 1024,
      idleTimeout: 120,

      upgrade: (nativeRes, nativeReq, context) => {
        const rawUrl = nativeReq.getUrl();
        const query = typeof nativeReq.getQuery === 'function' ? nativeReq.getQuery() : '';
        const url = query ? `${rawUrl}?${query}` : rawUrl;
        const headers = readHeaders(nativeReq);

        const origin = headers['origin'];
        // origin is rejected before the upgrade so a blocked origin never becomes a live socket
        if (!isAllowedSocketOrigin(origin, app)) {
          nativeRes.close();
          return;
        }

        let ip = '';
        try {
          const addr = nativeRes.getRemoteAddressAsText();
          if (addr) ip = Buffer.from(addr).toString();
        } catch { }

        nativeRes.upgrade(
          { url, headers, ip },
          nativeReq.getHeader('sec-websocket-key'),
          nativeReq.getHeader('sec-websocket-protocol'),
          nativeReq.getHeader('sec-websocket-extensions'),
          context
        );
      },

      open: (ws) => {
        const data = ws.getUserData();
        const mockRawReq = { method: 'GET', url: data.url, headers: data.headers, ip: data.ip };
        ws.readyState = 1;
        socketRouter.handleConnection(ws, mockRawReq);
      },

      message: (ws, message) => {
        socketRouter.handleMessage(ws, message);
      },

      close: (ws) => {
        ws.readyState = 3;
        socketRouter.handleClose(ws);
      }
    });
  }
}