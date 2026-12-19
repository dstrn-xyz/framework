/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import RequestTracker from '../core/diagnostics/RequestTracker.js';
import App from '../core/App.js';
import Request from '../core/http/Request.js';
import Response from '../core/http/Response.js';
import RouteCompiler from '../core/http/RouteCompiler.js';
import Config from '../core/support/Config.js';
import Logger from '../core/diagnostics/Logger.js';
import ErrorHandler from '../core/diagnostics/ErrorHandler.js';
import Router, { Route } from '../core/http/Router.js';
import Queue from '../core/queue/Queue.js';
import RequestContext from '../core/http/RequestContext.js';
import { appBridge, reqBridge, routerBridge } from './_internals.js';

describe('request tracker', () => {
  beforeEach(() => {
    Config.register('app', {
      env: 'testing',
      debug: false,
      tracking: false
    });
  });

  it('generates valid v4 uuid', () => {
    const id1 = RequestTracker.generateId();
    const id2 = RequestTracker.generateId();
    assert.match(id1, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.notEqual(id1, id2);
  });

  it('initializes tracking and exposes trackingId on request and header on response', () => {
    const res = {
      headers: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; }
    };
    const req = new Request({ url: '/', method: 'GET', headers: {} }, null);
    req.res = res;
    const route = { track: true };

    const id = RequestTracker.init(req, route, null);
    assert.ok(id);
    assert.equal(reqBridge.getCold(req).trackingId, id);
    assert.equal(res.headers['x-request-id'], id);
  });

  it('preserves incoming x request id if provided', () => {
    const res = {
      headers: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; }
    };
    const req = new Request({ url: '/', method: 'GET', headers: { 'x-request-id': 'custom-req-id-123' } }, null);
    req.res = res;
    const route = { track: true };

    const id = RequestTracker.init(req, route, null);
    assert.equal(id, 'custom-req-id-123');
    assert.equal(res.headers['x-request-id'], 'custom-req-id-123');
  });

  it('handles tracking errors mode only on error', async () => {
    Config.register('app', { env: 'testing', debug: false });
    Config.register('tracking', { mode: 'errors' });
    const app = new App({ enableWatcher: false, enableQueue: false });
    try {
      const normalRes = {
        headers: {},
        setHeader(k, v) { this.headers[k.toLowerCase()] = v; }
      };
      const normalReq = new Request({ url: '/', method: 'GET', headers: {} }, app);
      normalReq.res = normalRes;
      const normalId = RequestTracker.init(normalReq, null, app, false);
      assert.equal(normalId, null);
      assert.equal(reqBridge.getCold(normalReq).trackingId, null);
      assert.ok(reqBridge.getCold(normalReq).trackingStartTime);
      assert.deepEqual(reqBridge.getCold(normalReq).trackingQueries, []);

      const errRes = {
        headers: {},
        setHeader(k, v) { this.headers[k.toLowerCase()] = v; }
      };
      const errReq = new Request({ url: '/', method: 'GET', headers: {} }, app);
      errReq.res = errRes;
      const errId = RequestTracker.init(errReq, null, app, true);
      assert.ok(errId);
      assert.equal(reqBridge.getCold(errReq).trackingId, errId);
      assert.equal(errRes.headers['x-request-id'], errId);
    } finally {
      await app.close();
      Config.register('tracking', {});
    }
  });

  it('handles route track errors modifier only on error', () => {
    const route = { track: 'errors' };

    const normalRes = {
      headers: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; }
    };
    const normalReq = new Request({ url: '/', method: 'GET', headers: {} }, null);
    normalReq.res = normalRes;
    const normalId = RequestTracker.init(normalReq, route, null, false);
    assert.equal(normalId, null);
    assert.equal(reqBridge.getCold(normalReq).trackingId, null);

    const errRes = {
      headers: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; }
    };
    const errReq = new Request({ url: '/', method: 'GET', headers: {} }, null);
    errReq.res = errRes;
    const errId = RequestTracker.init(errReq, route, null, true);
    assert.ok(errId);
    assert.equal(reqBridge.getCold(errReq).trackingId, errId);
    assert.equal(errRes.headers['x-request-id'], errId);
  });

  it('captures full request snapshot', () => {
    const res = {
      statusCode: 201,
      headers: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; }
    };
    const req = new Request({
      method: 'POST',
      url: '/test?q=1',
      path: '/test',
      headers: { 'user-agent': 'test' },
      socket: { remoteAddress: '127.0.0.1' }
    }, null);
    req.body = { name: 'alice' };
    req.params = { id: '9' };
    req.res = res;
    const route = { track: true };

    RequestTracker.init(req, route, null);
    reqBridge.getCold(req).trackingQueries.push({ sql: 'select * from users where id = ?', params: [9], ms: 1.2 });

    const snapshot = RequestTracker.capture(req, res);
    assert.equal(snapshot.id, reqBridge.getCold(req).trackingId);
    assert.equal(snapshot.method, 'POST');
    assert.equal(snapshot.path, '/test');
    assert.deepEqual(snapshot.query, { q: '1' });
    assert.deepEqual(snapshot.body, { name: 'alice' });
    assert.equal(snapshot.statusCode, 201);
    assert.equal(snapshot.queries.length, 1);
    assert.equal(snapshot.queries[0].sql, 'select * from users where id = ?');
  });

  it('records tracking id in logger output and persisted file without duplicates', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-track-log-'));
    try {
      const logger = new Logger({ env: 'production', level: 'info', basePath: tmpDir });
      logger.route('GET', '/users', null, 15, 'track-test-uuid');
      await logger.close();

      const logFiles = fs.readdirSync(tmpDir).filter(f => f.endsWith('.log'));
      assert.equal(logFiles.length, 1);
      const filePath = path.join(tmpDir, logFiles[0]);
      const content = fs.readFileSync(filePath, 'utf8');
      assert.ok(content.includes('[track-test-uuid]'));
      const occurrences = (content.match(/\[track-test-uuid\]/g) || []).length;
      assert.equal(occurrences, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('includes tracking id in error view data and json error payload', async () => {
    let capturedViewData = null;
    const fakeApp = new App({ enableWatcher: false, enableQueue: false });
    try {
      appBridge.setViews(fakeApp, {
        renderSync: (target, data) => {
          capturedViewData = data;
          return '<html>error</html>';
        }
      });
      const handler = new ErrorHandler(fakeApp);

      const htmlReq = new Request({ method: 'GET', url: '/fail', path: '/fail', headers: { accept: 'text/html' } }, fakeApp);
      reqBridge.ensureCold(htmlReq).trackingId = 'err-tracking-uuid-456';
      const htmlRes = { statusCode: 200, headers: {}, writeHead() {}, end() {} };
      handler.renderError(500, new Error('boom'), htmlRes, htmlReq);
      assert.equal(capturedViewData.requestId, 'err-tracking-uuid-456');

      const jsonReq = new Request({ method: 'GET', url: '/fail', path: '/fail', headers: { accept: 'application/json' } }, fakeApp);
      reqBridge.ensureCold(jsonReq).trackingId = 'err-tracking-uuid-456';
      let jsonBody = '';
      const jsonRes = { statusCode: 200, headers: {}, writeHead() {}, end(b) { jsonBody = b; } };
      handler.renderError(500, new Error('boom'), jsonRes, jsonReq);
      assert.equal(JSON.parse(jsonBody).id, 'err-tracking-uuid-456');
    } finally {
      await fakeApp.close();
    }
  });

  it('executes tracked route on router', () => {
    const router = new Router();
    router.get('/tracked', (req, res) => res.json({ ok: true })).track();
    const route = routerBridge.getRoutes(router).find(r => r.pathPattern === '/tracked');
    assert.equal(route.track, true);
  });

  it('records dispatched background jobs in request snapshot', () => {
    const q = new Queue();
    q.maxWorkers = 0;
    const req = new Request({
      method: 'POST',
      url: '/orders',
      path: '/orders',
      headers: { 'x-request-id': 'order-req-123' }
    }, null);
    RequestTracker.init(req, { track: true }, null);
    RequestContext.run(req, () => {
      q.dispatch('ProcessOrderJob', { orderId: 42 });
    });
    const snapshot = RequestTracker.capture(req);
    assert.equal(snapshot.id, 'order-req-123');
    assert.ok(Array.isArray(snapshot.jobs));
    assert.equal(snapshot.jobs.length, 1);
    assert.equal(snapshot.jobs[0].name, 'ProcessOrderJob');
    assert.equal(snapshot.jobs[0].trackingId, 'order-req-123');
    assert.ok(snapshot.jobs[0].dispatchedAt > 0);
  });

  it('captures a sync compiled tracked route through a registered sink', async () => {
    const app = new App({ enableWatcher: false, enableQueue: false, env: 'testing' });
    const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfw-tracked-sync-'));
    const captured = [];
    try {
      app.tracker.sink('audit-sync-tracked', (snapshot) => { captured.push(snapshot); });

      const compiler = new RouteCompiler({
        dcPath: workdir,
        rcPath: path.join(workdir, 'routes'),
        appKey: '0123456789abcdef0123456789abcdef',
        logger: { debug() {}, info() {}, warn() {}, error() {}, route() {} }
      });
      const route = new Route({
        method: 'GET',
        path: '/tracked-sync',
        pathPattern: '/tracked-sync',
        handler: (req, res) => res.json({ ok: true }),
        name: 'trackedSync',
        track: true
      });
      const compiled = await compiler.compile([route]);
      const fn = compiled.get('GET:/tracked-sync');
      assert.equal(fn.isAsync, false);

      const req = new Request({ method: 'GET', url: '/tracked-sync', path: '/tracked-sync', headers: {} }, app);
      const headers = {};
      let body = null;
      const rawRes = {
        statusCode: 200,
        headersSent: false,
        writableEnded: false,
        setHeader(k, v) { headers[String(k).toLowerCase()] = v; },
        getHeader(k) { return headers[String(k).toLowerCase()]; },
        writeHead(code, hdrs) {
          this.statusCode = code;
          if (hdrs) {
            for (const [k, v] of Object.entries(hdrs)) headers[String(k).toLowerCase()] = v;
          }
        },
        end(chunk) {
          this.headersSent = true;
          this.writableEnded = true;
          if (chunk !== undefined && chunk !== null && chunk !== '') {
            const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
            try { body = JSON.parse(text); } catch { body = text; }
          }
        }
      };
      const res = new Response(rawRes, app, req);
      await fn(req, res, app, null);

      assert.deepEqual(body, { ok: true });
      assert.ok(headers['x-request-id']);
      assert.equal(captured.length, 1);
      assert.equal(captured[0].id, headers['x-request-id']);
      assert.equal(captured[0].method, 'GET');
      assert.equal(captured[0].path, '/tracked-sync');
      assert.equal(captured[0].route, 'trackedSync');
      assert.equal(captured[0].statusCode, 200);
    } finally {
      app.tracker.removeSink('audit-sync-tracked');
      fs.rmSync(workdir, { recursive: true, force: true });
      await app.close();
    }
  });
});
