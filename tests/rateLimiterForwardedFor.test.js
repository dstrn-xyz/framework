/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import RateLimiter from '../core/http/RateLimiter.js';
import Request from '../core/http/Request.js';
import { reqBridge } from './_internals.js';

function buildReq(headers = {}, ip = '10.0.0.1') {
  const req = new Request({ method: 'GET', url: '/', headers }, null);
  reqBridge.setIp(req, ip);
  return req;
}

describe('RateLimiter x forwarded for parsing', () => {
  let limiter;

  afterEach(() => {
    if (limiter) limiter.destroy();
  });

  it('ignores x-forwarded-for if socket ip is not in trusted proxies', () => {
    limiter = new RateLimiter({
      max: 1,
      windowMs: 60000,
      trustedProxies: ['10.0.0.1'],
    });
    const generate = limiter.keyGenerator;

    const untrustedPeer = buildReq({ 'x-forwarded-for': '1.1.1.1, 10.0.0.1' }, '198.51.100.2');
    assert.equal(generate(untrustedPeer), '198.51.100.2');
  });

  it('uses rightmost non trusted ip ignoring leading spoofed entries', () => {
    limiter = new RateLimiter({
      max: 1,
      windowMs: 60000,
      trustedProxies: ['10.0.0.1'],
    });
    const generate = limiter.keyGenerator;

    const spoofed = buildReq({ 'x-forwarded-for': '9.9.9.9, 8.8.8.8, 10.0.0.1' });
    assert.equal(generate(spoofed), '8.8.8.8');
  });

  it('leftmost ip is ignored even when spoofed to an untrusted value', () => {
    limiter = new RateLimiter({
      max: 1,
      windowMs: 60000,
      trustedProxies: ['10.0.0.1'],
    });
    const generate = limiter.keyGenerator;

    const spoofed = buildReq({ 'x-forwarded-for': '1.1.1.1, 203.0.113.7, 10.0.0.1' });
    assert.equal(generate(spoofed), '203.0.113.7');
  });

  it('falls back to req ip when every hop is trusted', () => {
    limiter = new RateLimiter({
      max: 1,
      windowMs: 60000,
      trustedProxies: ['10.0.0.1', '10.0.0.2'],
    });
    const generate = limiter.keyGenerator;

    const allTrusted = buildReq({ 'x-forwarded-for': '10.0.0.2, 10.0.0.1' }, '10.0.0.1');
    assert.equal(generate(allTrusted), '10.0.0.1');
  });

  it('returns req ip when no trusted proxies configured', () => {
    limiter = new RateLimiter({ max: 1, windowMs: 60000 });
    const generate = limiter.keyGenerator;

    const req = buildReq({ 'x-forwarded-for': '9.9.9.9' }, '127.0.0.1');
    assert.equal(generate(req), '127.0.0.1');
  });

  it('returns req ip when xff header absent', () => {
    limiter = new RateLimiter({
      max: 1,
      windowMs: 60000,
      trustedProxies: ['10.0.0.1'],
    });
    const generate = limiter.keyGenerator;

    const noXff = buildReq({}, '127.0.0.1');
    assert.equal(generate(noXff), '127.0.0.1');
  });

  it('spoofed leftmost entry does not collide with real rightmost client bucket', () => {
    limiter = new RateLimiter({
      max: 1,
      windowMs: 60000,
      trustedProxies: ['10.0.0.1'],
    });
    const mw = limiter.middleware();
    const next = () => {};

    const attacker = buildReq({ 'x-forwarded-for': '203.0.113.99, 10.0.0.1' });
    const victim = buildReq({ 'x-forwarded-for': '198.51.100.42, 10.0.0.1' });

    mw(attacker, { set() {}, status() { return { json() {} }; } }, next);
    mw(victim, { set() {}, status() { return { json() {} }; } }, next);

    assert.equal(limiter.hits.size, 2);
  });

  it('uses req._getHeader without materializing req.headers when available', async () => {
    limiter = new RateLimiter({
      max: 1,
      windowMs: 60000,
      trustedProxies: ['10.0.0.1'],
    });
    let headersAccessed = false;
    const req = new Request({
      method: 'POST',
      url: '/submit',
      socket: { remoteAddress: '10.0.0.1' },
      headers: {
        'x-forwarded-for': '203.0.113.55, 10.0.0.1',
        'x-csrf-token': 'valid-token',
        'x-shield-token': ''
      }
    });
    Object.defineProperty(req, 'headers', {
      get() {
        headersAccessed = true;
        throw new Error('req.headers getter should not be accessed');
      }
    });
    req.verifyCsrfToken = (token) => token === 'valid-token';

    assert.equal(limiter.keyGenerator(req), '203.0.113.55');
    const { verifyCsrfOrAbort } = await import('../core/http/RouteRuntime.js');
    assert.equal(verifyCsrfOrAbort(req, {}, {}, '/submit'), false);
    assert.equal(headersAccessed, false);
  });
});