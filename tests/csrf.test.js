/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import Config from '../core/support/Config.js';
import Request from '../core/http/Request.js';
import { reqBridge } from './_internals.js';

function signToken(secret, ts) {
  const key = Config.get('app.key');
  const hmac = crypto.createHmac('sha256', key)
    .update('csrf:' + secret + ':' + ts)
    .digest('hex')
    .substring(0, 32);
  return ts + '.' + hmac;
}

function signedCsrfCookie(secret) {
  const key = Config.get('app.key');
  const expiresAt = Date.now() + 7 * 24 * 60 * 60 * 1000;
  const sig = crypto.createHmac('sha256', key)
    .update(`v1.${expiresAt}.${secret}`)
    .digest('hex');
  return `v1.${expiresAt}.${secret}.${sig}`;
}

describe('csrf hmac tokens', () => {
  let req;

  beforeEach(() => {
    Config.register('app', { key: 'csrf-test-key-minimum-32-chars!!' });
    req = new Request();
  });

  it('csrfToken returns a string with dot separator', () => {
    const token = req.csrfToken();
    assert.equal(typeof token, 'string');
    assert.ok(token.includes('.'));
  });

  it('verifyCsrfToken validates a fresh token', () => {
    const token = req.csrfToken();
    assert.equal(req.verifyCsrfToken(token), true);
  });

  it('verifyCsrfToken rejects empty string', () => {
    assert.equal(req.verifyCsrfToken(''), false);
  });

  it('verifyCsrfToken rejects null', () => {
    assert.equal(req.verifyCsrfToken(null), false);
  });

  it('verifyCsrfToken rejects number', () => {
    assert.equal(req.verifyCsrfToken(12345), false);
  });

  it('verifyCsrfToken rejects token without dot', () => {
    assert.equal(req.verifyCsrfToken('nodothere'), false);
  });

  it('verifyCsrfToken rejects tampered hmac', () => {
    const token = req.csrfToken();
    const [ts] = token.split('.');
    assert.equal(req.verifyCsrfToken(ts + '.aaaa' + 'bbbb'.repeat(7)), false);
  });

  it('verifyCsrfToken rejects expired token', () => {
    const secret = 'test-csrf-secret';
    reqBridge.setCookies(req, { '__Host-_csrf': signedCsrfCookie(secret) });
    const oldTs = (Date.now() - 7 * 60 * 60 * 1000).toString(36);
    assert.equal(req.verifyCsrfToken(signToken(secret, oldTs)), false);
  });

  it('verifyCsrfToken accepts token within 6 hour window', () => {
    const secret = 'test-csrf-secret';
    reqBridge.setCookies(req, { '__Host-_csrf': signedCsrfCookie(secret) });
    const recentTs = (Date.now() - 5 * 60 * 60 * 1000).toString(36);
    assert.equal(req.verifyCsrfToken(signToken(secret, recentTs)), true);
  });

  it('verifyCsrfToken tolerates clock drift within 60 seconds', () => {
    const secret = 'test-csrf-secret';
    reqBridge.setCookies(req, { '__Host-_csrf': signedCsrfCookie(secret) });
    const driftTs = (Date.now() + 30 * 1000).toString(36);
    assert.equal(req.verifyCsrfToken(signToken(secret, driftTs)), true);

    const farFutureTs = (Date.now() + 90 * 1000).toString(36);
    assert.equal(req.verifyCsrfToken(signToken(secret, farFutureTs)), false);
  });

  it('legacy unsigned secret cookie is rejected and rotates on next mint', () => {
    const secret = 'legacy-secret';
    reqBridge.setCookies(req, { _csrf: secret });
    const freshTs = Date.now().toString(36);
    assert.equal(req.verifyCsrfToken(signToken(secret, freshTs)), false);

    const cookieCalls = [];
    const fresh = new Request();
    reqBridge.setCookies(fresh, { _csrf: secret });
    fresh.res = { cookie: (name, val) => cookieCalls.push({ name, val }) };
    const token = fresh.csrfToken();
    assert.ok(token);
    assert.equal(cookieCalls.length, 1);
    assert.equal(cookieCalls[0].name, '__Host-_csrf');

    const healed = new Request();
    reqBridge.setCookies(healed, { [cookieCalls[0].name]: cookieCalls[0].val });
    assert.equal(healed.verifyCsrfToken(token), true);
  });

  it('rotateCsrfToken returns a valid token and invalidates previous token', () => {
    const oldToken = req.csrfToken();
    assert.equal(req.verifyCsrfToken(oldToken), true);
    const newToken = req.rotateCsrfToken();
    assert.notEqual(oldToken, newToken);
    assert.equal(req.verifyCsrfToken(newToken), true);
    assert.equal(req.verifyCsrfToken(oldToken), false);
  });

  it('rotateCsrfToken attaches header to response', () => {
    const headers = {};
    req.res = {
      setHeader: (k, v) => { headers[k] = v; },
      cookie: () => { }
    };
    const newToken = req.rotateCsrfToken();
    assert.equal(headers['X-CSRF-TOKEN'], newToken);
  });

  it('sets __Host-_csrf signed cookie on response when res is available', () => {
    let cookieCalls = [];
    req.res = {
      cookie: (name, val, opts) => {
        cookieCalls.push({ name, val, opts });
      }
    };
    const token = req.csrfToken();
    assert.ok(token);
    assert.equal(cookieCalls.length, 1);
    assert.equal(cookieCalls[0].name, '__Host-_csrf');
    assert.match(cookieCalls[0].val, /^v1\.\d+\.[0-9a-f]+\.[0-9a-f]{64}$/);
    assert.equal(cookieCalls[0].opts.httpOnly, true);
    assert.equal(cookieCalls[0].opts.sameSite, 'Lax');
  });

  it('rejects token when submitted against request with different secret', () => {
    const token = req.csrfToken();
    const otherReq = new Request();
    reqBridge.setCookies(otherReq, { '__Host-_csrf': signedCsrfCookie('completelydifferentsecret1234') });
    assert.equal(otherReq.verifyCsrfToken(token), false);
  });

  it('two tokens generated at same time are both valid', () => {
    const t1 = req.csrfToken();
    const t2 = req.csrfToken();
    assert.equal(req.verifyCsrfToken(t1), true);
    assert.equal(req.verifyCsrfToken(t2), true);
  });

  it('returns empty string without app key', () => {
    Config.register('app', {});
    assert.equal(req.csrfToken(), '');
  });

  it('verifyCsrfToken returns false without app key', () => {
    Config.register('app', {});
    assert.equal(req.verifyCsrfToken('anything.here'), false);
  });
});
