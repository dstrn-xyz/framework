/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import RequestContext from '../http/RequestContext.js';
import Hash from '../support/Hash.js';
import { LocaleManager } from '../support/Locale.js';
import { getSocketState } from '../support/RuntimeState.js';

const WS_OPEN = 1;
const WS_BACKPRESSURE_THRESHOLD = 1024 * 1024;
// native send statuses are BACKPRESSURE 0 SUCCESS 1 DROPPED 2 while the ws library returns undefined
const WS_SEND_DROPPED = 2;

export default class SocketResponse {
  #ws;
  #payload;
  #app;
  #buildDebug;
  #renderData;
  #errors;
  #cookies;

  constructor(ws, payload, app, buildDebug) {
    this.#ws = ws;
    this.#payload = payload;
    this.#app = app;
    this.#buildDebug = buildDebug;
    this.#renderData = null;
    this.#errors = null;
    this.#cookies = [];
    this.code = 200;
    this.aborted = false;
  }

  status(c) {
    this.code = c;
    return this;
  }

  withData(extra) {
    this.#renderData = { ...(this.#renderData || {}), ...extra };
    return this;
  }

  withErrors(errs) {
    this.#errors = errs;
    return this;
  }

  cookie(name, value, options) {
    const trimmedName = typeof name === 'string' ? name.trim() : name;
    if (trimmedName === (this.#app?.sessionCookieName || 'sid') || trimmedName === '_csrf' || trimmedName === '__Host-_csrf') {
      if (typeof this.#app?.logger?.debug === 'function') {
        this.#app.logger.debug(`[socket] dropping sensitive cookie over websocket channel: ${name}`);
      }
      return this;
    }
    this.#cookies.push({ name, value, options });
    return this;
  }

  #getDebug() {
    return typeof this.#buildDebug === 'function' ? this.#buildDebug() : null;
  }

  static safeSend(ws, payload, app) {
    if (ws.readyState !== WS_OPEN) return false;
    const closeOverloaded = () => {
      try {
        if (typeof ws.end === 'function') ws.end(1008, 'backpressure limit exceeded');
        else if (typeof ws.close === 'function') ws.close(1008, 'backpressure limit exceeded');
        else if (typeof ws.terminate === 'function') ws.terminate();
      } catch {}
    };
    const buffered = typeof ws.getBufferedAmount === 'function' ? ws.getBufferedAmount() : ws.bufferedAmount;
    if (typeof buffered === 'number' && buffered > WS_BACKPRESSURE_THRESHOLD) {
      if (app?.logger) app.logger.warn(`[socket] dropping message to overloaded client (buffered=${buffered})`);
      closeOverloaded();
      return false;
    }
    try {
      const result = ws.send(payload);
      if (result === WS_SEND_DROPPED) {
        if (app?.logger) app.logger.warn('[socket] dropping message to overloaded client (dropped by transport)');
        closeOverloaded();
        return false;
      }
      return true;
    } catch (e) {
      if (app?.logger) app.logger.debug(`[socket] send failed: ${e.message}`);
      return false;
    }
  }

  send(html) {
    if (this.aborted) return;
    this.aborted = true;
    const msg = {
      event: 'd-wire:render',
      handlerEvent: this.#payload.event,
      target: this.#payload.target || 'body',
      html
    };
    if (this.#cookies.length > 0) msg.cookies = this.#cookies;
    const dbg = this.#getDebug();
    if (dbg) msg._debugbar = dbg;
    SocketResponse.safeSend(this.#ws, JSON.stringify(msg), this.#app);
  }

  async render(viewName, data = {}) {
    if (this.aborted) return;
    this.aborted = true;
    const req = RequestContext.get() || getSocketState(this.#ws)?.req;
    if (req && !req.locale) {
      req.locale = LocaleManager.detect(req.headers, req.cookies);
    }
    const finalData = { ...(this.#renderData || {}), ...data };
    if (!finalData.user && req?.user) finalData.user = req.user;
    if (this.#errors) finalData.errors = this.#errors;

    try {
      const html = await this.#app.views.render(viewName, finalData, req);
      let payloadHash = 0;
      if (html) payloadHash = Hash.cyrb53(html);
      if (this.#payload.data && this.#payload.data.__wire_hash === payloadHash) {
        if (this.#cookies.length > 0) {
          const msg = {
            event: 'd-wire:cookies',
            handlerEvent: this.#payload.event,
            cookies: this.#cookies
          };
          const dbg = this.#getDebug();
          if (dbg) msg._debugbar = dbg;
          SocketResponse.safeSend(this.#ws, JSON.stringify(msg), this.#app);
          this.#cookies = [];
        }
        return;
      }

      const msg = {
        event: 'd-wire:render',
        handlerEvent: this.#payload.event,
        target: this.#payload.target || 'body',
        html
      };
      if (this.#cookies.length > 0) msg.cookies = this.#cookies;
      const dbg = this.#getDebug();
      if (dbg) msg._debugbar = dbg;
      SocketResponse.safeSend(this.#ws, JSON.stringify(msg), this.#app);
    } catch (err) {
      if (this.#app.errorHandler) {
        this.#app.errorHandler.formatAndLog(err, '[socket] template rendering failed:');
      } else if (this.#app.logger) {
        this.#app.logger.error(`[socket] template rendering failed: ${err.stack || err.message}`);
      }
      SocketResponse.safeSend(this.#ws, JSON.stringify({ event: 'error', message: 'template rendering failed' }), this.#app);
    }
  }

  json(data) {
    if (this.aborted) return;
    this.aborted = true;
    let payload = data;
    if (this.#errors && data && typeof data === 'object') {
      payload = Array.isArray(data) ? [...data] : { ...data, errors: this.#errors };
    }
    const msg = { event: 'd-wire:json', handlerEvent: this.#payload.event, code: this.code || 200, data: payload };
    if (this.#cookies.length > 0) msg.cookies = this.#cookies;
    const dbg = this.#getDebug();
    if (dbg) msg._debugbar = dbg;
    SocketResponse.safeSend(this.#ws, JSON.stringify(msg), this.#app);
  }

  redirect(url) {
    if (this.aborted) return;
    this.aborted = true;
    const msg = { event: 'redirect', url };
    if (this.#cookies.length > 0) msg.cookies = this.#cookies;
    SocketResponse.safeSend(this.#ws, JSON.stringify(msg), this.#app);
  }

  abort(code = 500, message = null) {
    const messages = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 429: 'Too Many Requests', 500: 'Internal Server Error' };
    this.status(code).json({ error: message || messages[code] || 'Error' });
  }
}