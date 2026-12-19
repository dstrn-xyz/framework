/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { test, describe, it, beforeEach, afterEach } from '../core/testing/index.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Tracker, Job } from '../core/support/Helpers.js';
import RequestTracker from '../core/diagnostics/RequestTracker.js';
import MemorySink from '../core/diagnostics/MemorySink.js';
import FileSink from '../core/diagnostics/FileSink.js';
import OtlpSink from '../core/diagnostics/OtlpSink.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import RequestContext from '../core/http/RequestContext.js';
import Config from '../core/support/Config.js';
import App from '../core/App.js';
import { resolveTrackingMode } from '../core/support/InternalHelpers.js';
import { reqBridge } from './_internals.js';

async function captureOtlpPayload(sink, snapshot) {
  const origFetch = globalThis.fetch;
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = JSON.parse(init.body);
    return { ok: true, status: 200 };
  };
  try {
    sink.handle(snapshot);
    await sink.flush();
    return captured;
  } finally {
    globalThis.fetch = origFetch;
  }
}

describe('export sinks', () => {
  let tmpDir;

  beforeEach(() => {
    RequestTracker.clearSinks();
    Job.restore();
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-sink-test-'));
  });

  afterEach(async () => {
    RequestTracker.clearSinks();
    Job.restore();
    if (tmpDir && fs.existsSync(tmpDir)) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {}
    }
  });

  it('manages in-memory sink snapshots and buffer limits', () => {
    const sink = new MemorySink({ maxEntries: 2 });

    sink.handle({ id: 'req-1', durationMs: 12 });
    sink.handle({ id: 'req-2', durationMs: 25 });
    assert.equal(sink.snapshots.length, 2);
    assert.equal(sink.latest().id, 'req-2');

    sink.handle({ id: 'req-3', durationMs: 40 });
    assert.equal(sink.snapshots.length, 2);
    assert.equal(sink.snapshots[0].id, 'req-2');
    assert.equal(sink.snapshots[1].id, 'req-3');

    const filtered = sink.find((s) => s.durationMs > 30);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0].id, 'req-3');

    sink.clear();
    assert.equal(sink.snapshots.length, 0);
  });

  it('streams snapshots to ndjson storage files', async () => {
    const targetFile = path.join(tmpDir, 'deep', 'storage', 'requests.ndjson');
    const sink = new FileSink({ path: targetFile });

    sink.handle({ id: 'snap-1', path: '/api/v1/users', statusCode: 200 });
    sink.handle({ id: 'snap-2', path: '/api/v1/orders', statusCode: 201 });
    await sink.drain();
    await sink.close();

    assert.ok(fs.existsSync(targetFile));
    const content = fs.readFileSync(targetFile, 'utf8').trim().split('\n');
    assert.equal(content.length, 2);

    const first = JSON.parse(content[0]);
    assert.equal(first.id, 'snap-1');
    assert.equal(first.path, '/api/v1/users');

    const second = JSON.parse(content[1]);
    assert.equal(second.id, 'snap-2');
    assert.equal(second.statusCode, 201);
  });

  it('constructs opentelemetry otlp trace payloads with query and job events', async () => {
    const sink = new OtlpSink({
      serviceName: 'checkout-service',
      endpoint: 'http://127.0.0.1:4318/v1/traces'
    });

    const snapshot = {
      id: '550e8400-e29b-41d4-a716-446655440000',
      method: 'POST',
      path: '/api/checkout',
      route: 'checkout.store',
      statusCode: 200,
      durationMs: 45.2,
      startTimeMs: 1700000000000,
      endTimeMs: 1700000000045,
      ip: '127.0.0.1',
      queries: [
        { sql: 'SELECT * FROM carts WHERE id = ?', ms: 2.1 }
      ],
      jobs: [
        { name: 'ChargeCardJob' }
      ]
    };

    const payload = await captureOtlpPayload(sink, snapshot);
    assert.ok(payload.resourceSpans);
    assert.equal(payload.resourceSpans.length, 1);

    const resource = payload.resourceSpans[0].resource;
    const serviceAttr = resource.attributes.find((a) => a.key === 'service.name');
    assert.equal(serviceAttr.value.stringValue, 'checkout-service');

    const span = payload.resourceSpans[0].scopeSpans[0].spans[0];
    assert.equal(span.name, 'POST checkout.store');
    assert.equal(span.status.code, 1);
    assert.equal(span.startTimeUnixNano, '1700000000000000000');
    assert.equal(span.endTimeUnixNano, '1700000000045000000');

    const eventNames = span.events.map((e) => e.name);
    assert.ok(eventNames.includes('db.query'));
    assert.ok(eventNames.includes('job.dispatch'));
    const queryEvent = span.events.find((e) => e.name === 'db.query');
    const durAttr = queryEvent.attributes.find((a) => a.key === 'db.duration_ms');
    assert.equal(durAttr.value.doubleValue, 2.1);
  });

  it('marks otlp status as error when status code is 500 or server error exists', async () => {
    const sink = new OtlpSink();
    const snapshot = {
      id: 'err-test-id',
      method: 'GET',
      path: '/failing',
      statusCode: 500,
      error: { message: 'database unavailable' }
    };

    const payload = await captureOtlpPayload(sink, snapshot);
    const span = payload.resourceSpans[0].scopeSpans[0].spans[0];
    assert.equal(span.status.code, 2);
    assert.equal(span.status.message, 'database unavailable');

    const excEvent = span.events.find((e) => e.name === 'exception');
    assert.ok(excEvent);
    assert.equal(excEvent.attributes[0].value.stringValue, 'database unavailable');
  });

  it('marks otlp status as ok for 404 and 422 client errors', async () => {
    const sink = new OtlpSink();
    const notFound = {
      id: 'not-found-id',
      method: 'GET',
      path: '/missing',
      statusCode: 404,
      error: { message: 'Not Found', status: 404 }
    };
    const notFoundPayload = await captureOtlpPayload(sink, notFound);
    const notFoundSpan = notFoundPayload.resourceSpans[0].scopeSpans[0].spans[0];
    assert.equal(notFoundSpan.status.code, 1);

    const validation = {
      id: 'validation-id',
      method: 'POST',
      path: '/submit',
      statusCode: 422,
      error: { message: 'validation failed', status: 422 }
    };
    const validationPayload = await captureOtlpPayload(sink, validation);
    const validationSpan = validationPayload.resourceSpans[0].scopeSpans[0].spans[0];
    assert.equal(validationSpan.status.code, 1);
  });

  it('registers and manages sinks on Tracker facade', () => {
    const memSink = Tracker.sink('memory');
    assert.ok(memSink instanceof MemorySink);
    assert.equal(Tracker.getSink('memory'), memSink);

    let customReceived = null;
    Tracker.sink('custom', (snap) => {
      customReceived = snap;
    });

    Tracker.export({ id: 'test-direct-export' });

    assert.equal(memSink.snapshots.length, 1);
    assert.equal(memSink.snapshots[0].id, 'test-direct-export');
    assert.ok(customReceived);
    assert.equal(customReceived.id, 'test-direct-export');

    Tracker.removeSink('custom');
    assert.equal(Tracker.getSink('custom'), null);

    Tracker.clearSinks();
    assert.equal(Tracker.hasSinks(), false);
  });

  it('dispatches to sinks automatically on request completion', async () => {
    const memSink = Tracker.sink('memory');

    const syntheticReq = {
      method: 'GET',
      path: '/test/route',
      headers: { host: 'localhost' }
    };
    const req = new Request(syntheticReq, null);
    RequestTracker.init(req, { track: true }, null);

    reqBridge.ensureCold(req).trackingQueries.push({ sql: 'SELECT 1', durationMs: 0.5 });

    const rawRes = {
      setHeader() {},
      writeHead() {},
      end(chunk, cb) { if (cb) cb(); },
      headersSent: false
    };
    const res = new Response(rawRes, null, req);

    res.send('ok');

    assert.equal(memSink.snapshots.length, 1);
    const snapshot = memSink.snapshots[0];
    assert.equal(snapshot.id, req.trackingId);
    assert.equal(snapshot.path, '/test/route');
    assert.equal(snapshot.queries.length, 1);
  });

  it('exports immediately upon manual Tracker.capture()', () => {
    const memSink = Tracker.sink('memory');

    const syntheticReq = {
      method: 'POST',
      path: '/capture-now',
      headers: { 'content-type': 'application/json' }
    };
    const req = new Request(syntheticReq, null);
    RequestTracker.init(req, { track: true }, null);

    let snapshot;
    RequestContext.run(req, () => {
      snapshot = Tracker.capture();
    });
    assert.equal(memSink.snapshots.length, 1);
    assert.equal(memSink.snapshots[0].id, snapshot.id);
  });

  it('resolves request from RequestContext when Tracker.capture() called with zero args', () => {
    const memSink = Tracker.sink('memory');

    const syntheticReq = {
      method: 'GET',
      path: '/context-capture',
      headers: { host: 'localhost' }
    };
    const req = new Request(syntheticReq, null);
    RequestTracker.init(req, { track: true }, null);

    RequestContext.run(req, () => {
      const snapshot = Tracker.capture();
      assert.ok(snapshot);
      assert.equal(snapshot.path, '/context-capture');
      assert.equal(memSink.snapshots.length, 1);
    });
  });

  it('forwards error instance and status override when Tracker.capture() is called with arguments', () => {
    const memSink = Tracker.sink('memory');

    const syntheticReq = {
      method: 'POST',
      path: '/context-error-capture',
      headers: { host: 'localhost' }
    };
    const req = new Request(syntheticReq, null);
    RequestTracker.init(req, { track: true }, null);

    const testErr = new Error('payment gateway timeout');
    RequestContext.run(req, () => {
      const snapshot = Tracker.capture(testErr, 504);
      assert.ok(snapshot);
      assert.equal(snapshot.error.message, 'payment gateway timeout');
      assert.equal(snapshot.statusCode, 504);
      assert.equal(memSink.snapshots.length, 1);
      assert.equal(memSink.snapshots[0].statusCode, 504);
      assert.equal(memSink.snapshots[0].error.message, 'payment gateway timeout');
    });
  });

  it('prevents duplicate export when Tracker.capture() precedes response completion', () => {
    const memSink = Tracker.sink('memory');

    const syntheticReq = {
      method: 'GET',
      path: '/no-duplicate',
      headers: { host: 'localhost' }
    };
    const req = new Request(syntheticReq, null);
    RequestTracker.init(req, { track: true }, null);

    RequestContext.run(req, () => {
      Tracker.capture();

      const rawRes = {
        setHeader() {},
        writeHead() {},
        end(chunk, cb) { if (cb) cb(); },
        headersSent: false
      };
      const res = new Response(rawRes, null, req);
      res.send('ok');
    });

    assert.equal(memSink.snapshots.length, 1);
  });

  it('allows error export after manual Tracker.capture() when downstream error occurs', () => {
    const memSink = Tracker.sink('memory');

    const syntheticReq = {
      method: 'POST',
      path: '/checkout',
      headers: { host: 'localhost' }
    };
    const req = new Request(syntheticReq, null);
    RequestTracker.init(req, { track: true }, null);

    RequestContext.run(req, () => {
      Tracker.capture();
      assert.equal(memSink.snapshots.length, 1);

      const rawRes = {
        statusCode: 500,
        setHeader() {},
        writeHead() {},
        end(chunk, cb) { if (cb) cb(); },
        headersSent: false
      };
      const fatalErr = new Error('database deadlock');
      RequestTracker.complete(req, rawRes, fatalErr, 500);
    });

    assert.equal(memSink.snapshots.length, 2);
    assert.equal(memSink.snapshots[1].statusCode, 500);
    assert.equal(memSink.snapshots[1].error.message, 'database deadlock');
  });

  it('prevents duplicate export when Tracker.capture() is called before complete', () => {
    const memSink = Tracker.sink('memory');

    const syntheticReq = {
      method: 'POST',
      path: '/failing-once',
      headers: { host: 'localhost' }
    };
    const req = new Request(syntheticReq, null);
    RequestTracker.init(req, { track: true }, null);
    const err = new Error('explicit error');
    reqBridge.ensureCold(req).trackingError = err;

    RequestContext.run(req, () => {
      Tracker.capture();
      assert.equal(memSink.snapshots.length, 1);

      const rawRes = {
        statusCode: 500,
        setHeader() {},
        writeHead() {},
        end(chunk, cb) { if (cb) cb(); },
        headersSent: false
      };
      RequestTracker.complete(req, rawRes, err, 500);
    });

    assert.equal(memSink.snapshots.length, 1);
  });

  it('does not export 200 responses when mode is errors', async () => {
    const memSink = Tracker.sink('memory');
    Config.register('app', { tracking: 'errors' });
    const mockApp = new App({ enableWatcher: false, enableQueue: false });
    try {
      const syntheticReq = {
        method: 'GET',
        path: '/success-only',
        headers: { host: 'localhost' }
      };
      const req = new Request(syntheticReq, mockApp);
      RequestTracker.init(req, null, mockApp);

      const rawRes = {
        setHeader() {},
        writeHead() {},
        end(chunk, cb) { if (cb) cb(); },
        headersSent: false
      };
      const res = new Response(rawRes, mockApp, req);
      res.send('ok');

      assert.equal(memSink.snapshots.length, 0);
    } finally {
      await mockApp.close();
      Config.register('app', {});
    }
  });

  it('does not export error responses when mode is explicitly off', async () => {
    const memSink = Tracker.sink('memory');
    Config.register('app', { tracking: 'off' });
    const mockApp = new App({ enableWatcher: false, enableQueue: false });
    try {
      const syntheticReq = {
        method: 'GET',
        path: '/failing-off',
        headers: { host: 'localhost' }
      };
      const req = new Request(syntheticReq, mockApp);
      RequestTracker.init(req, null, mockApp);

      assert.equal(reqBridge.getCold(req)?.trackingQueries ?? null, null);
      assert.equal(reqBridge.getCold(req)?.trackingJobs ?? null, null);

      const rawRes = {
        statusCode: 500,
        setHeader() {},
        writeHead() {},
        end(chunk, cb) { if (cb) cb(); },
        headersSent: false
      };
      RequestTracker.complete(req, rawRes, new Error('boom'), 500);

      assert.equal(memSink.snapshots.length, 0);
    } finally {
      await mockApp.close();
      Config.register('app', {});
    }
  });

  it('captures background jobs dispatched during tracked request and redacts payload', async () => {
    const memSink = Tracker.sink('memory');
    Job.fake();

    const syntheticReq = {
      method: 'POST',
      path: '/dispatch-job',
      headers: {}
    };
    const req = new Request(syntheticReq, null);
    RequestTracker.init(req, { track: true }, null);

    let snapshot;
    await RequestContext.run(req, async () => {
      await Job.dispatch('SendInvoiceJob', { invoiceId: 999, password: 'plain', token: 'secret123' });
      await Job.dispatch('AuditLogJob', { action: 'invoice_created' });
      snapshot = Tracker.capture();
    });

    assert.equal(snapshot.jobs.length, 2);
    assert.equal(snapshot.jobs[0].name, 'SendInvoiceJob');
    assert.equal(snapshot.jobs[0].payload.invoiceId, 999);
    assert.equal(snapshot.jobs[0].payload.password, '[REDACTED]');
    assert.equal(snapshot.jobs[0].payload.token, '[REDACTED]');
    assert.equal(snapshot.jobs[1].name, 'AuditLogJob');
  });

  it('isolates sink errors without crashing export pipeline', () => {
    const received = [];

    RequestTracker.sink('failing-sync', () => {
      throw new Error('sync failure in sink');
    });

    RequestTracker.sink('failing-async', async () => {
      throw new Error('async failure in sink');
    });

    RequestTracker.sink('healthy', (snap) => {
      received.push(snap.id);
    });

    assert.doesNotThrow(() => {
      RequestTracker.export({ id: 'isolated-export' });
    });

    assert.equal(received.length, 1);
    assert.equal(received[0], 'isolated-export');
  });

  it('initializes sinks from configuration object', () => {
    const config = {
      memory: { maxEntries: 50 },
      file: { enabled: true, path: path.join(tmpDir, 'conf.ndjson') },
      disabledSink: { enabled: false }
    };

    RequestTracker.initSinksFromConfig(config, tmpDir);

    assert.ok(RequestTracker.getSink('memory') instanceof MemorySink);
    assert.ok(RequestTracker.getSink('file') instanceof FileSink);
    assert.equal(RequestTracker.getSink('disabledSink'), null);
  });

  it('guarantees valid 32-hex traceId and 16-hex spanId for arbitrary non hex correlation ids', async () => {
    const sink = new OtlpSink();
    const payload = await captureOtlpPayload(sink, { id: 'non-hex-custom-correlation-id-999' });
    const span = payload.resourceSpans[0].scopeSpans[0].spans[0];

    assert.match(span.traceId, /^[0-9a-f]{32}$/);
    assert.match(span.spanId, /^[0-9a-f]{16}$/);
  });

  it('inherits pre-boot default tracker sinks onto new app instance', () => {
    RequestTracker.sink('memory');
    assert.ok(RequestTracker.hasSinks());

    const appTracker = new RequestTracker({});
    assert.ok(appTracker.hasSinks());
    assert.ok(appTracker.getSink('memory') instanceof MemorySink);
  });

  it('activates telemetry lazily when Tracker.capture() called on untracked request', async () => {
    const memSink = Tracker.sink('memory');
    Job.fake();

    const syntheticReq = {
      method: 'GET',
      path: '/lazy-capture',
      headers: {}
    };
    const req = new Request(syntheticReq, null);
    assert.equal(reqBridge.getCold(req)?.trackingQueries ?? null, null);
    assert.equal(reqBridge.getCold(req)?.trackingJobs ?? null, null);

    await RequestContext.run(req, async () => {
      Tracker.capture();
      assert.ok(reqBridge.getCold(req).trackingStartTime);
      assert.ok(Array.isArray(reqBridge.getCold(req).trackingQueries));
      assert.ok(Array.isArray(reqBridge.getCold(req).trackingJobs));

      reqBridge.getCold(req).trackingQueries.push({ sql: 'SELECT * FROM users', ms: 1.2 });
      await Job.dispatch('DeferredNoticeJob', { id: 7 });

      const rawRes = {
        statusCode: 500,
        setHeader() {},
        writeHead() {},
        end(chunk, cb) { if (cb) cb(); },
        headersSent: false
      };
      RequestTracker.complete(req, rawRes, new Error('subsequent failure'), 500);
    });

    assert.equal(memSink.snapshots.length, 2);
    const errorSnapshot = memSink.snapshots[1];
    assert.equal(errorSnapshot.statusCode, 500);
    assert.equal(errorSnapshot.queries.length, 1);
    assert.equal(errorSnapshot.jobs.length, 1);
    assert.equal(errorSnapshot.jobs[0].name, 'DeferredNoticeJob');
  });

  it('defaults tracking mode to off in production when config object omits mode', () => {
    const prodMode = resolveTrackingMode({ sinks: { file: { path: 'test.ndjson' } } }, false);
    assert.equal(prodMode, 'off');

    const debugMode = resolveTrackingMode({ sinks: { file: { path: 'test.ndjson' } } }, true);
    assert.equal(debugMode, 'all');

    const explicitMode = resolveTrackingMode({ mode: 'all', sinks: {} }, false);
    assert.equal(explicitMode, 'all');
  });

  it('resolves tracking configuration from dedicated config/tracking.js', () => {
    Config.register('tracking', { mode: 'all', sinks: { memory: { maxEntries: 25 } } });
    const mode = RequestTracker.getGlobalMode();
    assert.equal(mode, 'all');
  });

  it('clears default tracker sinks on clearSinks avoiding closed sink reuse', async () => {
    RequestTracker.sink('file', { path: path.join(tmpDir, 'first.ndjson') });
    const appTracker = new RequestTracker({});
    assert.ok(appTracker.hasSinks());

    await appTracker.clearSinks();
    assert.equal(appTracker.hasSinks(), false);
    assert.equal(RequestTracker.hasSinks(), false);

    const nextTracker = new RequestTracker({});
    assert.equal(nextTracker.hasSinks(), false);
  });

  it('logs debug message when otlp exporter receives non 2xx http response', async () => {
    const debugLogs = [];
    const mockLogger = {
      debug(msg) {
        debugLogs.push(msg);
      }
    };
    const sink = new OtlpSink({
      endpoint: 'http://127.0.0.1:4318/v1/traces',
      logger: mockLogger,
      batchSize: 1
    });

    const origFetch = globalThis.fetch;
    globalThis.fetch = async () => ({
      ok: false,
      status: 400
    });

    try {
      await sink.handle({ id: 'bad-request-snap', statusCode: 200 });
      await sink.drain();
      assert.ok(debugLogs.some((l) => l.includes('collector returned http 400')));
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('nullifies tracker instance on app close', async () => {
    const App = (await import('../core/App.js')).default;
    const app = new App({ basePath: tmpDir, enableQueue: false, enableWatcher: false });
    assert.ok(app.tracker);

    await app.close();
    assert.equal(app.tracker, null);
  });
});
