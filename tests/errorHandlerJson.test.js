/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ErrorHandler from '../core/diagnostics/ErrorHandler.js';
import { createMockReq, createMockRes } from './_mocks.js';

function jsonBody(res) {
  return JSON.parse(res._state.body);
}

describe('ErrorHandler json response formatting', () => {
  const fakeApp = {
    logger: {
      colors: { red: '', reset: '', yellow: '', blue: '', content_d: '' },
      error: () => { },
      debug: () => { }
    }
  };

  it('renders json error when request accepts application/json', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();

    eh.handle(new Error('validation failed'), req, res);

    assert.equal(res.statusCode, 500);
    assert.equal(res._headers['Content-Type'], 'application/json');
    assert.equal(jsonBody(res).error, 'Internal Server Error');
    assert.equal(jsonBody(res).status, 500);
  });

  it('renders json 404 error on json request', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json, text/plain' } });
    const res = createMockRes();

    const notFoundErr = new Error('Resource not found');
    notFoundErr.status = 404;
    eh.handle(notFoundErr, req, res);

    assert.equal(res.statusCode, 404);
    assert.equal(jsonBody(res).error, 'Resource not found');
    assert.equal(jsonBody(res).status, 404);
  });

  it('renders html error page for standard html requests', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'text/html,application/xhtml+xml' } });
    const res = createMockRes();

    eh.handle(new Error('server crash'), req, res);

    assert.equal(res.statusCode, 500);
    assert.equal(res._headers['Content-Type'], 'text/html');
    assert.ok(typeof res._body === 'string');
    assert.ok(res._body.includes('500'));
  });

  it('strips absolute file paths from 4xx messages outside debug mode', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    const err = new Error('view /Users/secret/project/views/missing.d not found');
    err.status = 404;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 404);
    assert.ok(!jsonBody(res).error.includes('/Users/secret'));
    assert.ok(jsonBody(res).error.includes('[path]'));
    assert.ok(jsonBody(res).error.includes('not found'));
  });

  it('strips the configured base path from 4xx messages outside debug mode', async () => {
    const appWithBase = {
      basePath: '/secret/project',
      logger: fakeApp.logger
    };
    const eh = new ErrorHandler(appWithBase);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    const err = new Error('config missing under /secret/project/config');
    err.status = 403;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 403);
    assert.ok(!jsonBody(res).error.includes('/secret/project'));
  });

  it('strips extensionless absolute paths and windows paths outside debug mode', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    const err = new Error('config missing under /var/www/secrets/config/database and C:\\Users\\secret\\app\\file.js');
    err.status = 403;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 403);
    assert.ok(!jsonBody(res).error.includes('/var/www/secrets'));
    assert.ok(!jsonBody(res).error.includes('C:\\Users\\secret'));
    assert.ok(jsonBody(res).error.includes('[path]'));
  });

  it('strips assignment style and relative file paths outside debug mode', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    const err = new Error('failed to load file=/srv/data/secret.txt and template storage/framework/views/missing.d');
    err.status = 403;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 403);
    assert.ok(!jsonBody(res).error.includes('/srv/data'));
    assert.ok(!jsonBody(res).error.includes('storage/framework/views'));
    assert.ok(jsonBody(res).error.includes('[path]'));
  });

  it('strips container style roots and extensionless relative project paths outside debug mode', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    const err = new Error('failed under /app/storage/secret and template storage/framework/secret');
    err.status = 403;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 403);
    assert.ok(!jsonBody(res).error.includes('/app/storage'));
    assert.ok(!jsonBody(res).error.includes('storage/framework/secret'));
    assert.ok(jsonBody(res).error.includes('[path]'));
  });

  it('consumes the rest of a configured base path instead of leaving a suffix', async () => {
    const appWithBase = {
      basePath: '/secret/project',
      logger: fakeApp.logger
    };
    const eh = new ErrorHandler(appWithBase);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    const err = new Error('config missing under /secret/project/config/database.js');
    err.status = 403;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 403);
    assert.ok(!jsonBody(res).error.includes('secret'));
    assert.ok(!jsonBody(res).error.includes('database.js'));
    assert.ok(jsonBody(res).error.includes('[path]'));
  });

  it('preserves three segment route like paths in 4xx messages', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    const err = new Error('no route matched /api/v1/users');
    err.status = 404;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 404);
    assert.ok(jsonBody(res).error.includes('/api/v1/users'));
  });

  it('preserves short route like paths in 4xx messages', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    const err = new Error('no user at /users/42');
    err.status = 404;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 404);
    assert.ok(jsonBody(res).error.includes('/users/42'));
  });

  it('preserves deep api route paths in 4xx messages', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    const err = new Error('no route matched /api/v1/users/42/posts');
    err.status = 404;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 404);
    assert.ok(jsonBody(res).error.includes('/api/v1/users/42/posts'));
  });

  it('strips absolute paths containing spaces outside debug mode', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    const err = new Error('failed under /Users/secret user/My Project/config/database.js not found');
    err.status = 403;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 403);
    assert.ok(!jsonBody(res).error.includes('/Users/secret'));
    assert.ok(!jsonBody(res).error.includes('My Project'));
    assert.ok(jsonBody(res).error.includes('[path]'));
    assert.ok(jsonBody(res).error.includes('not found'));
  });

  it('strips quoted and windows paths containing spaces outside debug mode', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    const err = new Error("open '/var/www/my app/config/db.js' failed and C:\\Users\\John Smith\\secret\\file.js also failed");
    err.status = 403;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 403);
    assert.ok(!jsonBody(res).error.includes('/var/www'));
    assert.ok(!jsonBody(res).error.includes('my app'));
    assert.ok(!jsonBody(res).error.includes('John Smith'));
    assert.ok(!jsonBody(res).error.includes('C:'));
    assert.ok(jsonBody(res).error.includes('failed'));
  });

  it('preserves urls in 4xx messages outside debug mode', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    const err = new Error('upstream https://example.com/a/b.js failed');
    err.status = 403;
    eh.handle(err, req, res);

    assert.equal(res.statusCode, 403);
    assert.ok(jsonBody(res).error.includes('https://example.com/a/b.js'));
  });

  it('strips file urls outside debug mode while preserving web urls', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    const err = new Error('failed to open file:///Users/secret/data.txt from https://example.com/a/b.js');
    err.status = 403;
    eh.handle(err, req, res);

    assert.ok(!jsonBody(res).error.includes('/Users/secret'));
    assert.ok(!jsonBody(res).error.includes('file://'));
    assert.ok(jsonBody(res).error.includes('https://example.com/a/b.js'));
  });

  it('preserves single segment route paths matching filesystem root words', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'application/json' } });
    const res = createMockRes();
    const err = new Error('no route at /app');
    err.status = 404;
    eh.handle(err, req, res);

    assert.ok(jsonBody(res).error.includes('/app'));
  });

  it('passes the original error to custom error views outside debug mode', async () => {
    let captured = null;
    const appWithViews = {
      logger: fakeApp.logger,
      views: {
        renderSync: () => null,
        render: async (target, data) => { captured = data; return 'custom error page'; }
      }
    };
    const eh = new ErrorHandler(appWithViews);
    await eh.boot();

    const req = createMockReq({ headers: { accept: 'text/html' } });
    const res = createMockRes();
    const err = new Error('failed under /Users/secret/project/config');
    err.status = 403;
    err.for = 'some.target';
    await eh.renderError(403, err, res, req);

    assert.ok(captured);
    assert.equal(captured.error, err);
    assert.equal(captured.error.for, 'some.target');
    assert.ok(!captured.message.includes('/Users/secret'));
    assert.ok(captured.message.includes('[path]'));
  });

  it('renders html error page for dspa requests without forcing json', async () => {
    const eh = new ErrorHandler(fakeApp);
    await eh.boot();

    const req = createMockReq({ headers: { 'x-requested-with': 'dSPAHttpRequest', accept: '*/*' } });
    const res = createMockRes();

    eh.handle(new Error('server crash'), req, res);

    assert.equal(res.statusCode, 500);
    assert.equal(res._headers['Content-Type'], 'text/html');
    assert.ok(typeof res._body === 'string');
    assert.ok(res._body.includes('500'));
  });
});