/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import crypto from 'node:crypto';
import Config from '../support/Config.js';
import { projectBasePath } from '../support/BasePath.js';
import RequestContext from '../http/RequestContext.js';
import { redact } from '../support/Redact.js';
import { ensureRequestCold } from '../http/RequestState.js';
import { getActiveApp } from '../support/RuntimeRegistry.js';
import { getAppTrackingMode } from '../support/AppState.js';
import { resolveTrackingMode } from '../support/TrackingMode.js';
import { getLogger } from '../support/LoggerAccess.js';
import MemorySink from './MemorySink.js';
import FileSink from './FileSink.js';
import OtlpSink from './OtlpSink.js';

export default class RequestTracker {
  static #defaultTracker = new RequestTracker(null);

  #sinks;
  #pending;

  static generateId() {
    return crypto.randomUUID();
  }

  static getActive(app = null) {
    const currentApp = app || RequestContext.get()?.app || getActiveApp();
    if (currentApp && currentApp.tracker) return currentApp.tracker;
    return this.#defaultTracker;
  }

  constructor(app = null) {
    this.app = app;
    this.#sinks = new Map();
    this.#pending = new Set();
    if (app && RequestTracker.#defaultTracker?.#sinks?.size > 0) {
      for (const [name, sink] of RequestTracker.#defaultTracker.#sinks) {
        this.#sinks.set(name, sink);
      }
    }
  }

  static getGlobalMode(app = null) {
    const appMode = app ? getAppTrackingMode(app) : null;
    if (appMode) return appMode;
    const currentApp = app || getActiveApp();
    const currentMode = currentApp ? getAppTrackingMode(currentApp) : null;
    if (currentMode) return currentMode;

    const env = Config.get('app.env');
    const debug = Config.get('app.debug');
    const debugEnabled = (env === 'local' || env === 'testing') && debug;
    return resolveTrackingMode(Config.get('tracking'), debugEnabled);
  }

  static init(req, routeOrRes = null, app = null, isError = false, force = false) {
    const reqCold = ensureRequestCold(req);
    if (!reqCold) return null;
    if (reqCold.trackingId && reqCold.trackingStartTime) return reqCold.trackingId;

    let route = null;
    let res = null;
    if (routeOrRes && typeof routeOrRes.set === 'function') {
      res = routeOrRes;
    } else if (routeOrRes && typeof routeOrRes.setHeader === 'function') {
      res = routeOrRes;
    } else {
      route = routeOrRes;
    }
    if (!res && req.res) res = req.res;

    const mode = this.getGlobalMode(app || req.app);
    const routeTracks = Boolean(route && (route.track === true || route.track === 'all' || (isError && route.track === 'errors')));
    const enabled = force || routeTracks ||
      (mode === 'all') ||
      (isError && mode === 'errors');

    if (!reqCold.trackingStartTime && (enabled || mode === 'errors' || (route && route.track === 'errors'))) {
      reqCold.trackingStartTime = process.hrtime.bigint();
      reqCold.trackingStartEpoch = Date.now();
      reqCold.trackingQueries = [];
      reqCold.trackingJobs = [];
    }

    if (!enabled) return null;
    if (reqCold.trackingId) return reqCold.trackingId;

    const incomingId = req.headers?.['x-request-id'] || req.headers?.['X-Request-Id'];
    const trackingId = incomingId || this.generateId();
    reqCold.trackingId = trackingId;
    if (!reqCold.trackingJobs) reqCold.trackingJobs = [];

    if (res) {
      if (!res.headersSent) {
        if (typeof res.set === 'function') {
          res.set('X-Request-Id', trackingId);
        } else if (typeof res.setHeader === 'function') {
          res.setHeader('X-Request-Id', trackingId);
        }
      }
    }

    return trackingId;
  }

  static capture(reqOrErr = null, resOrStatus = null, err = null, explicitStatus = null) {
    let request = null;
    let response = null;
    let activeInputErr = null;
    let statusOverride = null;

    if (reqOrErr && typeof reqOrErr === 'object' && (reqOrErr.headers || reqOrErr.method || reqOrErr.url)) {
      request = reqOrErr;
      response = resOrStatus && typeof resOrStatus === 'object' && (typeof resOrStatus.statusCode === 'number' || typeof resOrStatus.setHeader === 'function')
        ? resOrStatus
        : request.res || null;
      activeInputErr = err;
      statusOverride = explicitStatus;
    } else {
      request = RequestContext.get();
      response = request?.res || null;
      if (reqOrErr instanceof Error) {
        activeInputErr = reqOrErr;
        statusOverride = typeof resOrStatus === 'number' ? resOrStatus : null;
      } else if (typeof reqOrErr === 'number') {
        statusOverride = reqOrErr;
      } else if (reqOrErr && typeof reqOrErr === 'object') {
        if (reqOrErr.message) activeInputErr = reqOrErr;
        if (typeof reqOrErr.status === 'number') statusOverride = reqOrErr.status;
      }
    }
    const reqCold = ensureRequestCold(request);
    if (!reqCold) return null;
    if (!response && request.res) response = request.res;

    if (!reqCold.trackingId || !reqCold.trackingStartTime) {
      this.init(request, response, request.app, false, true);
    }

    const start = reqCold.trackingStartTime || process.hrtime.bigint();
    const durationMs = Number(process.hrtime.bigint() - start) / 1e6;
    const startEpoch = reqCold.trackingStartEpoch || Math.floor(Date.now() - durationMs);
    const endEpoch = startEpoch + Math.round(durationMs);

    const headers = request.headers && typeof request.headers === 'object' ? redact(request.headers) : {};
    for (const k of Object.keys(headers)) {
      if (/cookie|auth/i.test(k)) headers[k] = '[REDACTED]';
    }

    const user = request.user ? redact(request.user) : null;
    const body = request.body ? redact(request.body) : null;
    const query = request.query ? redact(request.query) : null;

    const activeErr = activeInputErr || reqCold.trackingError;
    const errorDetails = activeErr ? {
      message: activeErr.message || String(activeErr),
      status: activeErr.status || activeErr.statusCode || 500,
      stack: activeErr.stack || null
    } : null;

    const resolvedStatus = statusOverride || explicitStatus ||
      (response && typeof response.statusCode === 'number' && response.statusCode !== 200 ? response.statusCode : null) ||
      (activeErr ? (activeErr.status || activeErr.statusCode || 500) : (response?.statusCode || 200));

    const jobs = reqCold.trackingJobs
      ? reqCold.trackingJobs.map((j) => ({
        name: j.name || j.job || '',
        payload: j.payload ? redact(j.payload) : {},
        options: j.options || {},
        trackingId: j.trackingId || null,
        dispatchedAt: j.dispatchedAt || null
      }))
      : [];

    return {
      id: reqCold.trackingId,
      method: request.method || 'GET',
      path: request.path || '/',
      url: request.url || '/',
      route: request.routeName || null,
      ip: request.ip || null,
      headers,
      query,
      body,
      user,
      // bind params are dropped because positional values cannot be redacted by key name and file sinks persist this snapshot
      queries: reqCold.trackingQueries ? reqCold.trackingQueries.map(q => {
        const entry = { sql: q.sql };
        const ms = q.ms ?? q.durationMs;
        if (ms !== undefined) entry.ms = ms;
        return entry;
      }) : [],
      jobs,
      startTimeMs: startEpoch,
      endTimeMs: endEpoch,
      timestamp: endEpoch,
      durationMs: Math.round(durationMs * 100) / 100,
      statusCode: resolvedStatus,
      error: errorDetails
    };
  }

  static #createBuiltinSink(type, options = {}) {
    if (type === 'memory') return new MemorySink(options);
    if (type === 'file') return new FileSink(options);
    if (type === 'otlp' || type === 'http') return new OtlpSink(options);
    return null;
  }

  static sink(name, handlerOrConfig = null) {
    return this.getActive().sink(name, handlerOrConfig);
  }

  static getSink(name) {
    return this.getActive().getSink(name);
  }

  static removeSink(name) {
    return this.getActive().removeSink(name);
  }

  static clearSinks() {
    const active = this.getActive();
    if (this.#defaultTracker && active !== this.#defaultTracker) {
      this.#defaultTracker.clearSinks();
    }
    return active.clearSinks();
  }

  static hasSinks(app = null) {
    return this.getActive(app).hasSinks();
  }

  static export(snapshot) {
    return this.getActive().export(snapshot);
  }

  static complete(req, res = null, err = null, explicitStatus = null) {
    const currentApp = req?.app || (RequestContext.get())?.app || getActiveApp();
    const tracker = currentApp?.tracker || this.#defaultTracker;
    return tracker.complete(req, res, err, explicitStatus);
  }

  static drain(timeout = 5000) {
    return this.getActive().drain(timeout);
  }

  static initSinksFromConfig(config, basePath = projectBasePath()) {
    return this.getActive().initSinksFromConfig(config, basePath);
  }

  sink(name, handlerOrConfig = null) {
    if (!name) return null;

    if (handlerOrConfig === null || handlerOrConfig === undefined) {
      const builtin = RequestTracker.#createBuiltinSink(name, {});
      if (builtin) {
        this.#sinks.set(name, builtin);
        return builtin;
      }
      return null;
    }

    if (typeof handlerOrConfig === 'function') {
      const instance = { handle: handlerOrConfig };
      this.#sinks.set(name, instance);
      return instance;
    }

    if (handlerOrConfig && typeof handlerOrConfig.handle === 'function') {
      this.#sinks.set(name, handlerOrConfig);
      return handlerOrConfig;
    }

    if (handlerOrConfig && typeof handlerOrConfig === 'object') {
      const type = handlerOrConfig.type || name;
      const builtin = RequestTracker.#createBuiltinSink(type, handlerOrConfig);
      if (builtin) {
        this.#sinks.set(name, builtin);
        return builtin;
      }
    }

    return null;
  }

  getSink(name) {
    return this.#sinks.get(name) || null;
  }

  removeSink(name) {
    const sink = this.#sinks.get(name);
    if (sink && typeof sink.close === 'function') {
      try { sink.close(); } catch {}
    }
    this.#sinks.delete(name);
    return this;
  }

  clearSinks() {
    const promises = [];
    for (const [, sink] of this.#sinks) {
      if (typeof sink.close === 'function') {
        try {
          const res = sink.close();
          if (res && typeof res.then === 'function') promises.push(res);
        } catch {}
      }
    }
    this.#sinks.clear();
    if (this.app && RequestTracker.#defaultTracker && RequestTracker.#defaultTracker !== this) {
      RequestTracker.#defaultTracker.#sinks.clear();
    }
    if (promises.length > 0) return Promise.all(promises).then(() => this);
    return Promise.resolve(this);
  }

  hasSinks() {
    return this.#sinks.size > 0;
  }

  capture(req = null, res = null, err = null, explicitStatus = null) {
    return RequestTracker.capture(req, res, err, explicitStatus);
  }

  export(snapshot) {
    if (!snapshot || this.#sinks.size === 0) return;

    for (const [name, sink] of this.#sinks) {
      try {
        const result = sink.handle(snapshot);
        if (result && typeof result.then === 'function') {
          const promise = result.catch((err) => {
            const logger = getLogger();
            if (logger.debug) logger.debug(`[tracking] sink error (${name}): ${err.message}`);
          }).finally(() => {
            this.#pending.delete(promise);
          });
          this.#pending.add(promise);
        }
      } catch (err) {
        const logger = getLogger();
        if (logger.debug) logger.debug(`[tracking] sink error (${name}): ${err.message}`);
      }
    }
  }

  complete(req, res = null, err = null, explicitStatus = null) {
    if (!this.hasSinks()) return null;
    const reqCold = ensureRequestCold(req);
    if (!reqCold) return null;

    const mode = RequestTracker.getGlobalMode(req.app || this.app);
    const activeErr = err || reqCold.trackingError;
    const status = explicitStatus || res?.statusCode || (activeErr ? 500 : 200);
    const isError = Boolean(activeErr) || status >= 400;

    if (reqCold.trackingCompleted) {
      if (!isError || reqCold.trackingErrorCompleted) return null;
    }

    if (!reqCold.trackingId && (!isError || mode === 'off')) {
      return null;
    }

    reqCold.trackingCompleted = true;
    if (isError) reqCold.trackingErrorCompleted = true;

    const snapshot = this.capture(req, res, activeErr, explicitStatus);
    this.export(snapshot);
    return snapshot;
  }

  async drain(timeout = 5000) {
    const makeTimeout = () => new Promise((resolve) => {
      const t = setTimeout(resolve, timeout);
      if (t?.unref) t.unref();
    });

    if (this.#pending.size > 0) {
      await Promise.race([
        Promise.all([...this.#pending]),
        makeTimeout()
      ]);
    }

    for (const [, sink] of this.#sinks) {
      if (typeof sink.drain === 'function') {
        try {
          await Promise.race([
            sink.drain(),
            makeTimeout()
          ]);
        } catch {}
      }
    }
  }

  initSinksFromConfig(config, basePath = projectBasePath()) {
    if (!config) return;
    if (typeof config === 'object' && !Array.isArray(config)) {
      for (const [name, opts] of Object.entries(config)) {
        if (opts === false || opts?.enabled === false) continue;
        const options = typeof opts === 'object' ? { basePath, ...opts } : { basePath };
        this.sink(name, options);
      }
      return;
    }
    if (Array.isArray(config)) {
      for (const entry of config) {
        if (typeof entry === 'string') {
          this.sink(entry, { basePath });
        } else if (entry && entry.name) {
          this.sink(entry.name, { basePath, ...entry });
        }
      }
    }
  }
}
