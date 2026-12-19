/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import crypto from 'node:crypto';
import { getLogger } from '../support/LoggerAccess.js';

export default class OtlpSink {
  static #HEX_32_REGEX = /^[0-9a-f]{32}$/i;
  static #HEX_16_REGEX = /^[0-9a-f]{16}$/i;

  static #formatTraceId(id) {
    if (!id) return crypto.randomBytes(16).toString('hex');
    const clean = String(id).replace(/-/g, '').toLowerCase();
    if (OtlpSink.#HEX_32_REGEX.test(clean)) return clean;
    return crypto.createHash('md5').update(String(id)).digest('hex');
  }

  static #formatSpanId(id) {
    if (!id) return crypto.randomBytes(8).toString('hex');
    const clean = String(id).replace(/-/g, '').toLowerCase();
    if (clean.length >= 16 && OtlpSink.#HEX_16_REGEX.test(clean.slice(0, 16))) {
      return clean.slice(0, 16);
    }
    return crypto.createHash('md5').update(String(id)).digest('hex').slice(0, 16);
  }
  #batch;
  #timer;
  #pending;

  constructor(options = {}) {
    this.endpoint = options.endpoint || process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://localhost:4318/v1/traces';
    this.headers = options.headers || {};
    this.serviceName = options.serviceName || process.env.OTEL_SERVICE_NAME || 'dframework-app';
    this.format = options.format || 'otlp';
    this.timeout = options.timeout || 5000;
    this.logger = options.logger || getLogger();
    this.batchSize = Number.isInteger(options.batchSize) ? options.batchSize : 50;
    this.flushInterval = Number.isInteger(options.flushInterval) ? options.flushInterval : 5000;
    this.#batch = [];
    this.#timer = null;
    this.#pending = new Set();
  }

  #buildSpan(snapshot) {
    const traceId = OtlpSink.#formatTraceId(snapshot.id);
    const spanId = OtlpSink.#formatSpanId(snapshot.id);
    const durationMs = snapshot.durationMs || 0;
    const startMs = snapshot.startTimeMs || (Date.now() - durationMs);
    const endMs = snapshot.endTimeMs || (startMs + durationMs);
    const startNano = String(BigInt(Math.max(0, Math.floor(startMs))) * 1000000n);
    const endNano = String(BigInt(Math.max(0, Math.floor(endMs))) * 1000000n);

    const attributes = [
      { key: 'http.request.method', value: { stringValue: snapshot.method || 'GET' } },
      { key: 'url.path', value: { stringValue: snapshot.path || '/' } },
      { key: 'http.response.status_code', value: { intValue: snapshot.statusCode || 200 } },
      { key: 'dframework.tracking.id', value: { stringValue: snapshot.id || '' } }
    ];

    if (snapshot.route) {
      attributes.push({ key: 'http.route', value: { stringValue: snapshot.route } });
    }
    if (snapshot.ip) {
      attributes.push({ key: 'client.address', value: { stringValue: snapshot.ip } });
    }

    const events = [];
    if (Array.isArray(snapshot.queries)) {
      for (const q of snapshot.queries) {
        const queryText = q.sql || q.query || '';
        events.push({
          name: 'db.query',
          timeUnixNano: endNano,
          attributes: [
            { key: 'db.statement', value: { stringValue: queryText } },
            { key: 'db.duration_ms', value: { doubleValue: Number(q.ms ?? q.durationMs ?? q.duration ?? 0) } }
          ]
        });
      }
    }

    if (Array.isArray(snapshot.jobs)) {
      for (const j of snapshot.jobs) {
        const jobName = j.name || j.job || '';
        const jobNano = j.dispatchedAt
          ? String(BigInt(Math.max(0, Math.floor(j.dispatchedAt))) * 1000000n)
          : endNano;
        events.push({
          name: 'job.dispatch',
          timeUnixNano: jobNano,
          attributes: [
            { key: 'job.name', value: { stringValue: jobName } }
          ]
        });
      }
    }

    if (snapshot.error) {
      events.push({
        name: 'exception',
        timeUnixNano: endNano,
        attributes: [
          { key: 'exception.message', value: { stringValue: snapshot.error.message || 'error' } }
        ]
      });
    }

    const isError = Boolean(
      (snapshot.statusCode && snapshot.statusCode >= 500) ||
      (snapshot.error && (snapshot.error.status >= 500 || snapshot.error.statusCode >= 500))
    );

    return {
      traceId,
      spanId,
      name: `${snapshot.method || 'GET'} ${snapshot.route || snapshot.path || '/'}`,
      kind: 2,
      startTimeUnixNano: startNano,
      endTimeUnixNano: endNano,
      attributes,
      events,
      status: {
        code: isError ? 2 : 1,
        message: snapshot.error?.message || ''
      }
    };
  }

  #buildOtlpPayload(snapshotOrList) {
    const snapshots = Array.isArray(snapshotOrList) ? snapshotOrList : [snapshotOrList];
    const spans = snapshots.map((s) => this.#buildSpan(s));

    return {
      resourceSpans: [
        {
          resource: {
            attributes: [
              { key: 'service.name', value: { stringValue: this.serviceName } },
              { key: 'telemetry.sdk.name', value: { stringValue: 'dframework' } },
              { key: 'telemetry.sdk.language', value: { stringValue: 'nodejs' } }
            ]
          },
          scopeSpans: [
            {
              scope: { name: 'dframework.request.tracker' },
              spans
            }
          ]
        }
      ]
    };
  }

  #send(payload) {
    const body = JSON.stringify(payload);
    const headers = {
      'content-type': 'application/json',
      ...this.headers
    };

    let signal = undefined;
    if (this.timeout > 0 && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      signal = AbortSignal.timeout(this.timeout);
    }

    const promise = fetch(this.endpoint, {
      method: 'POST',
      headers,
      body,
      signal
    }).then((res) => {
      if (!res.ok) {
        throw new Error(`collector returned http ${res.status}`);
      }
      return res;
    }).catch((err) => {
      if (this.logger?.debug) {
        this.logger.debug(`[tracking] otlp export failed: ${err.message}`);
      }
    }).finally(() => {
      this.#pending.delete(promise);
    });

    this.#pending.add(promise);
    return promise;
  }

  flush() {
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    if (this.#batch.length === 0) return Promise.resolve();

    const items = this.#batch.splice(0);
    const payload = this.format === 'json'
      ? items
      : this.#buildOtlpPayload(items);

    return this.#send(payload);
  }

  handle(snapshot) {
    if (!snapshot) return;

    if (this.batchSize <= 1) {
      const payload = this.format === 'json'
        ? snapshot
        : this.#buildOtlpPayload(snapshot);
      return this.#send(payload);
    }

    this.#batch.push(snapshot);
    if (this.#batch.length >= this.batchSize) {
      return this.flush();
    }

    if (!this.#timer) {
      this.#timer = setTimeout(() => this.flush(), this.flushInterval);
      if (typeof this.#timer.unref === 'function') {
        this.#timer.unref();
      }
    }
  }

  async drain() {
    await this.flush();
    if (this.#pending.size > 0) {
      await Promise.all([...this.#pending]);
    }
  }

  close() {
    if (this.#timer) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    return this.drain();
  }
}
