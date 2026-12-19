/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Request from '../core/http/Request.js';
import { reqBridge } from './_internals.js';

describe('Request input and all helpers', () => {
  it('merges inputs with priority params > body > query', () => {
    const rawReq = {
      method: 'POST',
      url: '/test?page=1&type=filter',
      headers: { host: 'localhost' }
    };
    const req = new Request(rawReq, false);
    reqBridge.setQuery(req, { page: '1', filter: 'active', duplicate: 'query' });
    req.body = { title: 'post', duplicate: 'body', overrideMe: 'body' };
    req.params = { id: '42', duplicate: 'param' };

    const all = req.all();
    assert.equal(all.id, '42');
    assert.equal(all.title, 'post');
    assert.equal(all.filter, 'active');
    assert.equal(all.page, '1');
    assert.equal(all.duplicate, 'param');
  });

  it('input resolves with precedence params > body > query', () => {
    const rawReq = {
      method: 'POST',
      url: '/test',
      headers: { host: 'localhost' }
    };
    const req = new Request(rawReq, false);
    reqBridge.setQuery(req, { a: 'q_a', b: 'q_b', c: 'q_c' });
    req.body = { b: 'b_b', c: 'b_c' };
    req.params = { c: 'p_c' };

    assert.equal(req.input('c'), 'p_c');
    assert.equal(req.input('b'), 'b_b');
    assert.equal(req.input('a'), 'q_a');
    assert.equal(req.input('missing', 'fallback'), 'fallback');
    assert.equal(req.input('missing'), null);
  });

  it('input without arguments returns all inputs', () => {
    const rawReq = {
      method: 'GET',
      url: '/test',
      headers: { host: 'localhost' }
    };
    const req = new Request(rawReq, false);
    reqBridge.setQuery(req, { sort: 'desc' });
    req.body = { count: 10 };
    req.params = { id: '1' };

    const all = req.input();
    assert.deepEqual(all, { sort: 'desc', count: 10, id: '1' });
  });

  it('detects req.input and req.all with whitespace in route compiler', async () => {
    const os = await import('node:os');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'df-rc-input-'));
    try {
      const { default: RouteCompiler } = await import('../core/http/RouteCompiler.js');
      const { Route } = await import('../core/http/Router.js');
      const compiler = new RouteCompiler({ basePath: tmpBase, appKey: 'request-input-test' });
      const mockRoute = new Route({
        method: 'POST',
        pathPattern: '/test-input',
        handler: [async function handler(req) {
          return req.input ('name');
        }],
        csrf: false,
        shield: false
      });

      const compiledMap = await compiler.compile([mockRoute]);
      const compiled = compiledMap.get('POST:/test-input');
      assert.ok(compiled.toString().includes('ensureBodyParsed'));
    } finally {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it('updates body and upload limits via configureLimits', async () => {
    const { Readable } = await import('node:stream');
    Request.configureLimits({ maxBodySize: 2, maxUploadSize: 10 });
    try {
      const largeJson = Buffer.from('{"a":"' + 'x'.repeat(2 * 1024 * 1024 + 100) + '"}');
      const rawReq = Object.assign(Readable.from([largeJson]), {
        method: 'POST',
        url: '/test',
        headers: { 'content-type': 'application/json' }
      });
      const req = new Request(rawReq, {});
      await assert.rejects(
        async () => req.json(),
        (err) => err.expected === 'at most 2097152 bytes' && err.status === 413
      );

      assert.equal(Request.maxBodySize, 2 * 1024 * 1024);
      assert.equal(Request.maxUploadSize, 10 * 1024 * 1024);
    } finally {
      Request.configureLimits();
    }
  });

  it('safely ignores prototype and constructor properties in multipart fields', async () => {
    const { populateMultipart } = await import('../core/support/InternalHelpers.js');
    const target = {};
    const fields = JSON.parse('{"__proto__":["polluted"],"constructor":["bad"],"title":["safe_title"]}');
    populateMultipart(target, fields, null);

    assert.equal(target.body.title, 'safe_title');
    assert.equal(Object.prototype.polluted, undefined);
    assert.equal(target.body.constructor, Object);
  });

  it('rejects malformed JSON body with status 400 diagnostic error', async () => {
    const rawReq = {
      method: 'POST',
      url: '/json-endpoint',
      headers: { 'content-type': 'application/json' },
      on: (event, handler) => {
        if (event === 'data') handler(Buffer.from('{ invalid json '));
        if (event === 'end') handler();
        return rawReq;
      }
    };
    const req = new Request(rawReq, false);
    await assert.rejects(
      async () => req.json(),
      (err) => {
        assert.equal(err.status, 400);
        assert.equal(err.isDiagnostic, true);
        return true;
      }
    );
  });
});
