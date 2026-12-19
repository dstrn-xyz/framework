/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import RateLimiter from '../core/http/RateLimiter.js';
import Request from '../core/http/Request.js';
import { createMockRes } from './_mocks.js';
import { reqBridge } from './_internals.js';

function createMockReq(opts = {}) {
  const req = new Request({
    method: opts.method || 'GET',
    url: opts.url || opts.path || '/',
    headers: opts.headers || {}
  }, null);
  if (opts.ip !== undefined) reqBridge.setIp(req, opts.ip);
  return req;
}

describe('RateLimiter', () => {
  let limiter;

  afterEach(() => {
    if (limiter) limiter.destroy();
  });

  it('allows requests under the limit', () => {
    limiter = new RateLimiter({ max: 3, windowMs: 60000 });
    const mw = limiter.middleware();
    const req = createMockReq();
    const res = createMockRes();

    let nextCount = 0;
    const next = () => { nextCount++; };

    mw(req, res, next);
    mw(req, res, next);
    mw(req, res, next);

    assert.equal(nextCount, 3);
  });

  it('blocks requests over the limit with 429', () => {
    limiter = new RateLimiter({ max: 2, windowMs: 60000 });
    const mw = limiter.middleware();
    const req = createMockReq();
    const res = createMockRes();

    let nextCount = 0;
    const next = () => { nextCount++; };

    mw(req, res, next);
    mw(req, res, next);
    mw(req, res, next);

    assert.equal(nextCount, 2);
    assert.equal(res._state.statusCode, 429);
    assert.ok(res._state.body.error);
  });

  it('sets Retry-After header on block', () => {
    limiter = new RateLimiter({ max: 1, windowMs: 60000 });
    const mw = limiter.middleware();
    const req = createMockReq();
    const res = createMockRes();

    mw(req, res, () => {});
    mw(req, res, () => {});

    assert.ok(res._state.headers['Retry-After']);
    assert.ok(res._state.headers['X-RateLimit-Limit']);
  });

  it('uses custom error message', () => {
    limiter = new RateLimiter({ max: 1, windowMs: 60000, message: 'slow down' });
    const mw = limiter.middleware();
    const req = createMockReq();
    const res = createMockRes();

    mw(req, res, () => {});
    mw(req, res, () => {});

    assert.equal(res._state.body.error, 'slow down');
  });

  it('uses custom key generator', () => {
    limiter = new RateLimiter({ max: 1, windowMs: 60000, keyGenerator: (req) => req.headers['x-api-key'] || 'default' });
    const mw = limiter.middleware();

    const req1 = createMockReq({ headers: { 'x-api-key': 'key-a' } });
    const req2 = createMockReq({ headers: { 'x-api-key': 'key-b' } });
    const res1 = createMockRes();
    const res2 = createMockRes();

    let count = 0;
    const next = () => { count++; };

    mw(req1, res1, next);
    mw(req2, res2, next);

    assert.equal(count, 2);
  });

  it('destroy clears hits and interval', () => {
    limiter = new RateLimiter({ max: 10 });
    const mw = limiter.middleware();
    const req = createMockReq();
    const res = createMockRes();

    mw(req, res, () => {});
    assert.equal(limiter.hits.size, 1);

    limiter.destroy();
    assert.equal(limiter.hits.size, 0);
    limiter = null;
  });

  it('handles concurrent requests atomically and enforces max limit', async () => {
    limiter = new RateLimiter({ max: 5, windowMs: 60000 });
    const mw = limiter.middleware();
    let allowedCount = 0;
    let blockedCount = 0;

    const dispatch = async () => {
      const req = createMockReq({ ip: '192.168.1.1' });
      const res = createMockRes();
      let proceeded = false;
      const next = () => { proceeded = true; };
      mw(req, res, next);
      if (proceeded) allowedCount++;
      else if (res._state.statusCode === 429) blockedCount++;
    };

    await Promise.all(Array.from({ length: 20 }, () => dispatch()));

    assert.equal(allowedCount, 5);
    assert.equal(blockedCount, 15);
  });

  it('configures hits cache max size with resilient default', () => {
    limiter = new RateLimiter();
    assert.equal(limiter.hits.maxSize, 100000);
    assert.equal(limiter.maxEntries, 100000);
    limiter.destroy();

    limiter = new RateLimiter({ maxEntries: 20000 });
    assert.equal(limiter.hits.maxSize, 20000);
    assert.equal(limiter.maxEntries, 20000);
    limiter.destroy();
    limiter = null;
  });

  it('handles array-valued x-forwarded-for header without throwing', () => {
    limiter = new RateLimiter({ max: 5, trustedProxies: ['127.0.0.1'] });
    const mw = limiter.middleware();
    const req = createMockReq({ ip: '127.0.0.1', headers: { 'x-forwarded-for': ['203.0.113.1', '198.51.100.1'] } });
    const res = createMockRes();
    let called = false;
    mw(req, res, () => { called = true; });
    assert.equal(called, true);
  });

  it('handles response without set method when rate limited', () => {
    limiter = new RateLimiter({ max: 1, windowMs: 60000 });
    const mw = limiter.middleware();
    const req = createMockReq({ ip: '10.0.0.1' });
    let aborted = false;
    const socketRes = { abort: () => { aborted = true; } };
    mw(req, socketRes, () => {});
    mw(req, socketRes, () => {});
    assert.equal(aborted, true);
  });

  it('sets headers using setHeader on responses without set method', () => {
    limiter = new RateLimiter({ max: 1, windowMs: 60000 });
    const mw = limiter.middleware();
    const req = createMockReq({ ip: '10.0.0.1' });
    const headers = {};
    const nodeRes = {
      setHeader: (k, v) => { headers[k] = v; },
      abort: () => {}
    };
    mw(req, nodeRes, () => {});
    mw(req, nodeRes, () => {});
    assert.equal(headers['X-RateLimit-Limit'], 1);
    assert.equal(headers['X-RateLimit-Remaining'], 0);
    assert.ok(headers['Retry-After']);
  });

  it('normalizes ipv4 mapped ipv6 addresses when checking trusted proxies', () => {
    limiter = new RateLimiter({ max: 2, trustedProxies: ['127.0.0.1'] });
    const mw = limiter.middleware();
    const req1 = createMockReq({ ip: '::ffff:127.0.0.1', headers: { 'x-forwarded-for': '203.0.113.5' } });
    const req2 = createMockReq({ ip: '::ffff:127.0.0.1', headers: { 'x-forwarded-for': '203.0.113.6' } });
    const res = createMockRes();
    let count = 0;
    mw(req1, res, () => { count++; });
    mw(req2, res, () => { count++; });
    assert.equal(count, 2);
  });

  it('normalizes ipv6 casing and zero compression into matching hit buckets', () => {
    limiter = new RateLimiter({ max: 2 });
    const mw = limiter.middleware();
    const req1 = createMockReq({ ip: '2001:0DB8:0000:0000:0000:0000:0000:0001' });
    const req2 = createMockReq({ ip: '2001:db8::1' });
    const req3 = createMockReq({ ip: '2001:db8:0:0:0:0:0:1' });
    const res1 = createMockRes();
    const res2 = createMockRes();
    const res3 = createMockRes();

    let allowed = 0;
    const next = () => { allowed++; };
    mw(req1, res1, next);
    mw(req2, res2, next);
    mw(req3, res3, next);

    assert.equal(allowed, 2);
    assert.equal(res3._state.statusCode, 429);
  });

  it('unblocks client after windowMs expires and resets hit count', async () => {
    limiter = new RateLimiter({ max: 1, windowMs: 25 });
    const mw = limiter.middleware();
    const req = createMockReq({ ip: '198.51.100.22' });
    const res1 = createMockRes();
    const res2 = createMockRes();
    const res3 = createMockRes();

    let allowedCount = 0;
    const next = () => { allowedCount++; };

    mw(req, res1, next);
    assert.equal(allowedCount, 1);

    mw(req, res2, next);
    assert.equal(allowedCount, 1);
    assert.equal(res2._state.statusCode, 429);

    await new Promise(r => setTimeout(r, 35));

    mw(req, res3, next);
    assert.equal(allowedCount, 2);
    assert.notEqual(res3._state.statusCode, 429);
  });

  it('omits rate limit headers on successful requests by default', () => {
    limiter = new RateLimiter({ max: 5, windowMs: 60000 });
    const mw = limiter.middleware();
    const req = createMockReq({ ip: '10.0.0.5' });
    const headers = {};
    const res = {
      set: (k, v) => { headers[k] = v; },
      setHeader: (k, v) => { headers[k] = v; },
      abort: () => {}
    };
    mw(req, res, () => {});
    assert.equal(headers['X-RateLimit-Limit'], undefined);
    assert.equal(headers['X-RateLimit-Remaining'], undefined);
  });

  it('sends rate limit headers on non exceeded requests when headers option is true', () => {
    limiter = new RateLimiter({ max: 5, windowMs: 60000, headers: true });
    const mw = limiter.middleware();
    const req = createMockReq({ ip: '10.0.0.6' });
    const headers = {};
    const res = {
      set: (k, v) => { headers[k] = v; },
      setHeader: (k, v) => { headers[k] = v; },
      abort: () => {}
    };
    mw(req, res, () => {});
    assert.equal(headers['X-RateLimit-Limit'], 5);
    assert.equal(headers['X-RateLimit-Remaining'], 4);
  });

  it('sends Retry-After header as string when rate limit is exceeded', () => {
    limiter = new RateLimiter({ max: 1, windowMs: 60000 });
    const mw = limiter.middleware();
    const req = createMockReq({ ip: '10.0.0.7' });
    const headers = {};
    const res = {
      set: (k, v) => { headers[k] = v; },
      setHeader: (k, v) => { headers[k] = v; },
      abort: () => {}
    };
    mw(req, res, () => {});
    mw(req, res, () => {});
    assert.equal(typeof headers['Retry-After'], 'string');
  });

  it('normalizes bracketed ipv4 mapped ipv6 addresses with ports', () => {
    limiter = new RateLimiter({ max: 2, windowMs: 60000 });
    const mw = limiter.middleware();
    const req1 = createMockReq({ ip: '[::ffff:192.168.1.50]:8080' });
    const req2 = createMockReq({ ip: '[::ffff:192.168.1.50]:9090' });
    const req3 = createMockReq({ ip: '[::ffff:192.168.1.50]:9999' });
    const res = createMockRes();

    let count = 0;
    const next = () => { count++; };

    mw(req1, res, next);
    mw(req2, res, next);
    mw(req3, res, next);

    assert.equal(count, 2);
    assert.equal(res._state.statusCode, 429);
  });

  it('rejects zero max instead of silently defaulting', () => {
    assert.throws(() => new RateLimiter({ max: 0 }), /max must be a positive number/);
  });

  it('rejects negative max', () => {
    assert.throws(() => new RateLimiter({ max: -5 }), /positive number/);
  });

  it('rejects zero windowMs', () => {
    assert.throws(() => new RateLimiter({ windowMs: 0 }), /windowMs must be a positive number/);
  });

  it('rejects non finite maxEntries', () => {
    assert.throws(() => new RateLimiter({ maxEntries: Infinity }), /positive number/);
  });

  it('accepts finite numeric strings from env sourced config', () => {
    const limiter = new RateLimiter({ windowMs: '60000', max: '60', maxEntries: '1000' });
    assert.equal(limiter.windowMs, 60000);
    assert.equal(limiter.max, 60);
    assert.equal(limiter.maxEntries, 1000);
  });

  it('rejects non numeric strings', () => {
    assert.throws(() => new RateLimiter({ max: 'sixty' }), /max must be a positive number/);
  });
});