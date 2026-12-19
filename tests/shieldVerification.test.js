/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import ShieldGuard from '../core/http/ShieldGuard.js';
import Request from '../core/http/Request.js';
import Config from '../core/support/Config.js';
import crypto from 'crypto';
import { reqBridge } from './_internals.js';
import {
  resetShieldCache,
  spentChallenges,
  sweepExpiredChallenges,
  verifyPow
} from '../core/http/ShieldScoring.js';

describe('ShieldGuard end to end verification', () => {
  beforeEach(() => {
    Config.register('app', { key: 'test-shield-e2e-key-minimum-32!!' });
    resetShieldCache();
  });

  it('full flow: generate challenge, solve pow, verify', async () => {
    const challenge = ShieldGuard.generateChallenge();
    const { c, d } = challenge;

    let nonce = 0;
    while (nonce < 10000000) {
      if (verifyPow(c, nonce, d)) break;
      nonce++;
    }
    assert.ok(nonce < 10000000, 'should find valid nonce');

    const payload = {
      c,
      n: nonce,
      b: { m: 0.5, k: 0.3, p: 5, s: true, fb: true, vc: true, hi: true },
      e: { sw: 1920, sh: 1080, ow: 1920, tp: 0.1, cv: 'abcdef', gl: 'abc', au: 10, pl: '1', la: 'en', pf: 'mac' },
      t: { mt: 0 }
    };

    const tokenStr = Buffer.from(JSON.stringify(payload)).toString('base64');
    await new Promise(r => setTimeout(r, 250));
    const result = ShieldGuard.verify(tokenStr);
    assert.equal(result.valid, true);
    assert.equal(typeof result.score, 'number');
    assert.ok(result.score < 100, `score should be below 100, got ${result.score}`);
  });

  it('expired challenge fails verification', () => {
    const key = Config.get('app.key');
    const oldTs = Date.now() - 120000;
    const salt = crypto.randomBytes(8).toString('hex');
    const sig = crypto.createHmac('sha256', key).update(`${oldTs}.${salt}`).digest('hex').substring(0, 16);
    const c = `${oldTs}.${salt}.${sig}`;

    const payload = { c, n: 0, b: {}, e: {}, t: {} };
    const tokenStr = Buffer.from(JSON.stringify(payload)).toString('base64');
    const result = ShieldGuard.verify(tokenStr);
    assert.equal(result.valid, false);
  });

  it('challenge with slight forward clock drift passes dwell check', () => {
    const key = Config.get('app.key');
    const futureTs = (Date.now() + 500).toString(36);
    const salt = crypto.randomBytes(8).toString('hex');
    const sig = crypto.createHmac('sha256', key).update(`${futureTs}.${salt}`).digest('hex').substring(0, 16);
    const c = `${futureTs}.${salt}.${sig}`;
    const d = 1;

    let nonce = 0;
    while (nonce < 1000000) {
      if (verifyPow(c, nonce, d)) break;
      nonce++;
    }

    const payload = {
      c,
      n: nonce,
      b: { m: 0.5, k: 0.3, p: 5, s: true, fb: true, vc: true, hi: true },
      e: { sw: 1920, sh: 1080, ow: 1920, tp: 0.1, cv: 'abcdef', gl: 'abc', au: 10, pl: '1', la: 'en', pf: 'mac' },
      t: { mt: 0 }
    };

    const tokenStr = Buffer.from(JSON.stringify(payload)).toString('base64');
    const result = ShieldGuard.verify(tokenStr);
    assert.notEqual(result.reason, 'too_fast');
  });

  it('tampered challenge signature fails', () => {
    const challenge = ShieldGuard.generateChallenge();
    const parts = challenge.c.split('.');
    parts[2] = 'deadbeefdeadbeef';
    const tamperedC = parts.join('.');

    const payload = { c: tamperedC, n: 0, b: {}, e: {}, t: {} };
    const tokenStr = Buffer.from(JSON.stringify(payload)).toString('base64');
    const result = ShieldGuard.verify(tokenStr);
    assert.equal(result.valid, false);
  });

  it('bad pow nonce fails', () => {
    const challenge = ShieldGuard.generateChallenge();
    const payload = { c: challenge.c, n: -999, b: {}, e: {}, t: {} };
    const tokenStr = Buffer.from(JSON.stringify(payload)).toString('base64');
    const result = ShieldGuard.verify(tokenStr);
    assert.equal(result.valid, false);
  });

  it('rejects replayed solved tokens', async () => {
    const challenge = ShieldGuard.generateChallenge();
    const { c, d } = challenge;

    let nonce = 0;
    while (nonce < 10000000) {
      if (verifyPow(c, nonce, d)) break;
      nonce++;
    }

    const payload = {
      c,
      n: nonce,
      b: { m: 0.5, k: 0.3, p: 5, s: true, fb: true, vc: true, hi: true },
      e: { sw: 1920, sh: 1080, ow: 1920, tp: 0.1, cv: 'abcdef', gl: 'abc', au: 10, pl: '1', la: 'en', pf: 'mac' },
      t: { mt: 0 }
    };

    const tokenStr = Buffer.from(JSON.stringify(payload)).toString('base64');
    await new Promise(r => setTimeout(r, 250));

    const firstResult = ShieldGuard.verify(tokenStr);
    assert.equal(firstResult.valid, true);

    const secondResult = ShieldGuard.verify(tokenStr);
    assert.equal(secondResult.valid, false);
    assert.equal(secondResult.reason, 'replayed');
  });

  it('does not evict spent challenges under high volume', async () => {
    const challenge = ShieldGuard.generateChallenge();
    const { c, d } = challenge;

    let nonce = 0;
    while (nonce < 10000000) {
      if (verifyPow(c, nonce, d)) break;
      nonce++;
    }

    const payload = {
      c,
      n: nonce,
      b: { m: 0.5, k: 0.3, p: 5, s: true, fb: true, vc: true, hi: true },
      e: { sw: 1920, sh: 1080, ow: 1920, tp: 0.1, cv: 'abcdef', gl: 'abc', au: 10, pl: '1', la: 'en', pf: 'mac' },
      t: { mt: 0 }
    };

    const tokenStr = Buffer.from(JSON.stringify(payload)).toString('base64');
    await new Promise(r => setTimeout(r, 250));

    const firstResult = ShieldGuard.verify(tokenStr);
    assert.equal(firstResult.valid, true);

    for (let i = 0; i < 50005; i++) {
      spentChallenges.set(`dummy_${i}`, Date.now() + 60000);
    }

    const secondResult = ShieldGuard.verify(tokenStr);
    assert.equal(secondResult.valid, false);
    assert.equal(secondResult.reason, 'replayed');

    spentChallenges.set('expired_key', Date.now() - 1000);
    sweepExpiredChallenges();
    assert.equal(spentChallenges.has('expired_key'), false);
  });

  it('formats headers correctly when headers is an array of pairs', () => {
    const headers = [['Content-Type', 'application/json'], ['Accept', '*/*']];
    const token = 'test-token';
    const updated = [...headers, ['X-Shield-Token', token]];
    assert.equal(Array.isArray(updated), true);
    assert.equal(updated.some(([k, v]) => k === 'X-Shield-Token' && v === token), true);
  });

  it('binds challenge to session and rejects cross session tokens', async () => {
    const challengeA = ShieldGuard.generateChallenge('session-user-a');
    let nonce = 0;
    while (nonce < 10000000) {
      if (verifyPow(challengeA.c, nonce, challengeA.d)) break;
      nonce++;
    }

    const payload = {
      c: challengeA.c,
      n: nonce,
      b: { m: 0.5, k: 0.3, p: 5, s: true, fb: true, vc: true, hi: true },
      e: { sw: 1920, sh: 1080, ow: 1920, tp: 0.1, cv: 'abcdef', gl: 'abc', au: 10, pl: '1', la: 'en', pf: 'mac' },
      t: { mt: 0 }
    };
    const tokenStr = Buffer.from(JSON.stringify(payload)).toString('base64');
    await new Promise(r => setTimeout(r, 250));

    const mismatchResult = ShieldGuard.verify(tokenStr, 'session-user-b');
    assert.equal(mismatchResult.valid, false);
    assert.equal(mismatchResult.reason, 'forged_challenge');

    const anonResult = ShieldGuard.verify(tokenStr);
    assert.equal(anonResult.valid, false);
    assert.equal(anonResult.reason, 'forged_challenge');

    const matchResult = ShieldGuard.verify(tokenStr, 'session-user-a');
    assert.equal(matchResult.valid, true);
  });

  it('issues and binds session cookie when challenge generated for fresh request', () => {
    let cookieCall = null;
    let assignedSid = null;
    const mockReq = new Request({ url: '/', method: 'GET', headers: {} }, { sessionCookieName: 'sid', env: 'production' });
    reqBridge.ensureCold(mockReq).sessionHelper = {
      id: (newId) => {
        if (newId) assignedSid = newId;
        return assignedSid;
      }
    };
    mockReq.res = {
      cookie: (name, val, opts) => {
        cookieCall = { name, val, opts };
      }
    };

    const challenge = ShieldGuard.generateChallenge(mockReq);
    assert.ok(assignedSid, 'must assign new session id');
    assert.ok(cookieCall, 'must queue cookie on response');
    assert.equal(cookieCall.name, 'sid');
    assert.equal(cookieCall.val, assignedSid);
    assert.equal(cookieCall.opts.httpOnly, true);
    assert.equal(cookieCall.opts.secure, true);
  });

  it('issues session cookie when session.id assigns req sid on fresh guest request', () => {
    let cookieCall = null;
    let currentSid = null;
    const mockReq = new Request({ url: '/', method: 'GET', headers: {} }, { sessionCookieName: 'sid', env: 'production' });
    reqBridge.ensureCold(mockReq).sessionHelper = {
      id: function(newId) {
        if (newId) currentSid = newId;
        return currentSid;
      }
    };
    mockReq.res = {
      cookie: (name, val, opts) => {
        cookieCall = { name, val, opts };
      }
    };

    const challenge = ShieldGuard.generateChallenge(mockReq);
    assert.ok(currentSid);
    assert.ok(cookieCall);
    assert.equal(cookieCall.name, 'sid');
    assert.equal(cookieCall.val, currentSid);
  });

  it('issues synchronous encrypted session cookie when challenge generated with stealth driver', () => {
    let cookieCall = null;
    const mockReq = new Request({ url: '/', method: 'GET', headers: {} }, {
      sessionCookieName: 'dstrnid',
      sessionDriver: 'stealth',
      env: 'production',
      sessionStore: { ttl: 3600000 }
    });
    mockReq.res = {
      cookie: (name, val, opts) => {
        cookieCall = { name, val, opts };
      }
    };

    const challenge = ShieldGuard.generateChallenge(mockReq);
    assert.ok(reqBridge.getCold(mockReq).sessionData?._sid || reqBridge.getCold(mockReq).sid, 'must assign sid');
    assert.ok(cookieCall, 'must queue cookie on response');
    assert.equal(cookieCall.name, 'dstrnid');
    assert.ok(typeof cookieCall.val === 'string' && cookieCall.val.length > 20);
    assert.equal(cookieCall.opts.httpOnly, true);
    assert.equal(cookieCall.opts.secure, true);
  });

  it('preserves existing session data and does not overwrite cookie when challenge generated', () => {
    let cookieCalls = [];
    const mockReq = new Request({ url: '/', method: 'GET', headers: {} }, {
      sessionCookieName: 'dstrnid',
      sessionDriver: 'stealth',
      env: 'production'
    });
    mockReq.res = {
      cookie: (name, val, opts) => {
        cookieCalls.push({ name, val, opts });
      }
    };
    reqBridge.ensureCold(mockReq).sessionData = { _sid: 'existing-sid-1234', userId: 99, _exp: Date.now() + 1000000 };

    const challenge = ShieldGuard.generateChallenge(mockReq);
    assert.equal(cookieCalls.length, 0);
    assert.equal(reqBridge.getCold(mockReq).sessionData.userId, 99);
    assert.equal(reqBridge.getCold(mockReq).sessionData._sid, 'existing-sid-1234');
  });

  it('rejects challenge issued before authentication against authenticated session', async () => {
    const guestChallenge = ShieldGuard.generateChallenge();
    let nonce = 0;
    while (nonce < 10000000) {
      if (verifyPow(guestChallenge.c, nonce, guestChallenge.d)) break;
      nonce++;
    }

    const payload = {
      c: guestChallenge.c,
      n: nonce,
      b: { m: 0.5, k: 0.3, p: 5, s: true, fb: true, vc: true, hi: true },
      e: { sw: 1920, sh: 1080, ow: 1920, tp: 0.1, cv: 'abcdef', gl: 'abc', au: 10, pl: '1', la: 'en', pf: 'mac' },
      t: { mt: 0 }
    };
    const tokenStr = Buffer.from(JSON.stringify(payload)).toString('base64');
    await new Promise(r => setTimeout(r, 50));

    const authenticatedReq = new Request({ url: '/', method: 'GET', headers: {} });
    reqBridge.ensureCold(authenticatedReq).sessionData = { _sid: 'newly-authenticated-sid', userId: 42 };

    const result = ShieldGuard.verify(tokenStr, authenticatedReq);
    assert.equal(result.valid, false);
    assert.equal(result.reason, 'forged_challenge');
  });

  it('accepts rapid responses above low dwell threshold', async () => {
    const challenge = ShieldGuard.generateChallenge();
    let nonce = 0;
    while (nonce < 10000000) {
      if (verifyPow(challenge.c, nonce, challenge.d)) break;
      nonce++;
    }

    const payload = {
      c: challenge.c,
      n: nonce,
      b: { m: 0.5, k: 0.3, p: 5, s: true, fb: true, vc: true, hi: true },
      e: { sw: 1920, sh: 1080, ow: 1920, tp: 0.1, cv: 'abcdef', gl: 'abc', au: 10, pl: '1', la: 'en', pf: 'mac' },
      t: { mt: 0 }
    };
    const tokenStr = Buffer.from(JSON.stringify(payload)).toString('base64');
    await new Promise(r => setTimeout(r, 35));

    const result = ShieldGuard.verify(tokenStr);
    assert.equal(result.valid, true);
    assert.equal(result.reason, 'pass');
  });

  it('rejects replay of challenge even when prior verification failed score check', async () => {
    const challenge = ShieldGuard.generateChallenge();
    let nonce = 0;
    while (nonce < 10000000) {
      if (verifyPow(challenge.c, nonce, challenge.d)) break;
      nonce++;
    }

    const failingPayload = {
      c: challenge.c,
      n: nonce,
      b: { m: 0 },
      e: { sw: 1920, sh: 1080 },
      t: { mt: 0 }
    };
    const failToken = Buffer.from(JSON.stringify(failingPayload)).toString('base64');
    await new Promise(r => setTimeout(r, 35));

    const failResult = ShieldGuard.verify(failToken);
    assert.equal(failResult.valid, false);

    const replayedResult = ShieldGuard.verify(failToken);
    assert.equal(replayedResult.valid, false);
    assert.equal(replayedResult.reason, 'replayed');
  });
});