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
import { reqBridge } from './_internals.js';
import {
  resetShieldCache,
  signChallenge,
  verifyPow,
  scoreEnvironment,
  scoreBehavior
} from '../core/http/ShieldScoring.js';

describe('ShieldGuard', () => {
  beforeEach(() => {
    Config.register('app', { key: 'test-shield-secret-key' });
    resetShieldCache();
  });

  describe('generateChallenge', () => {
    it('returns object with c and d', () => {
      const challenge = ShieldGuard.generateChallenge();
      assert.equal(typeof challenge.c, 'string');
      assert.equal(typeof challenge.d, 'number');
      assert.equal(challenge.d, 4);
    });

    it('challenge string contains dot separators', () => {
      const challenge = ShieldGuard.generateChallenge();
      const parts = challenge.c.split('.');
      assert.equal(parts.length, 3);
    });

    it('two challenges are unique', () => {
      const c1 = ShieldGuard.generateChallenge();
      const c2 = ShieldGuard.generateChallenge();
      assert.notEqual(c1.c, c2.c);
    });

    it('uses session cookie options from session instance when request context is provided', () => {
      Config.register('session', { secure: true, same_site: 'Strict', path: '/test' });
      let cookieOpts = null;
      const fakeReq = new Request({ url: '/', method: 'GET', headers: {} });
      fakeReq.res = {
        cookie: (name, val, opts) => { cookieOpts = opts; }
      };
      ShieldGuard.generateChallenge(fakeReq);
      assert.ok(cookieOpts);
      assert.equal(cookieOpts.sameSite, 'Strict');
      assert.equal(cookieOpts.path, '/test');
      assert.equal(cookieOpts.secure, true);
    });
  });

  describe('signChallenge', () => {
    it('is deterministic', () => {
      const sig1 = signChallenge('payload');
      const sig2 = signChallenge('payload');
      assert.equal(sig1, sig2);
    });

    it('different payloads produce different signatures', () => {
      const sig1 = signChallenge('payload-a');
      const sig2 = signChallenge('payload-b');
      assert.notEqual(sig1, sig2);
    });

    it('returns hex string', () => {
      const sig = signChallenge('test');
      assert.ok(/^[0-9a-f]+$/.test(sig));
      assert.equal(sig.length, 32);
    });
  });

  describe('verifyPow', () => {
    it('valid nonce passes', () => {
      const challenge = 'test-challenge';
      let nonce = 0;
      while (nonce < 1000000) {
        const valid = verifyPow(challenge, nonce, 2);
        if (valid) break;
        nonce++;
      }
      assert.ok(nonce < 1000000, 'should find a valid nonce');
      assert.equal(verifyPow(challenge, nonce, 2), true);
    });

    it('invalid nonce fails', () => {
      assert.equal(verifyPow('challenge', -1, 4), false);
    });
  });

  describe('scoreBehavior', () => {
    it('null returns baseline penalty', () => {
      assert.equal(scoreBehavior(null, null), 25);
    });

    it('undefined returns baseline penalty', () => {
      assert.equal(scoreBehavior(undefined, null), 25);
    });

    it('full human like data scores low', () => {
      const score = scoreBehavior({
        m: 0.5,
        k: 0.3,
        p: 5,
        s: true,
        fb: true,
        vc: true,
        hi: true
      }, { mt: 0 });
      assert.ok(score < 20, `expected low score, got ${score}`);
    });

    it('missing fields score high', () => {
      const score = scoreBehavior({}, null);
      assert.ok(score === 28, `expected high score, got ${score}`);
    });
  });

  describe('scoreEnvironment', () => {
    it('null returns high penalty', () => {
      assert.equal(scoreEnvironment(null), 50);
    });

    it('webdriver detection adds 50', () => {
      const score = scoreEnvironment({ wd: true, sw: 1000, sh: 1000, ow: 1000, tp: 0.1, cv: 'abcd', gl: 'abc', au: 10, pl: '1', la: 'en', pf: 'mac' });
      assert.ok(score >= 50);
    });
  });

  describe('verify', () => {
    it('rejects tokens with null environment and behavior signals', async () => {
      const challenge = ShieldGuard.generateChallenge();
      let nonce = 0;
      while (!verifyPow(challenge.c, nonce, challenge.d)) {
        nonce++;
      }
      const raw = JSON.stringify({
        c: challenge.c,
        n: nonce,
        s: signChallenge(challenge.c),
        e: null,
        b: null
      });
      const token = Buffer.from(raw).toString('base64');
      await new Promise(r => setTimeout(r, 25));
      const result = ShieldGuard.verify(token);
      assert.equal(result.valid, false);
      assert.equal(result.score, 75);
      assert.equal(result.reason, 'score');
    });
    it('missing token returns invalid', () => {
      const result = ShieldGuard.verify('');
      assert.equal(result.valid, false);
      assert.equal(result.score, 100);
    });

    it('null token returns invalid', () => {
      const result = ShieldGuard.verify(null);
      assert.equal(result.valid, false);
    });

    it('malformed base64 returns invalid', () => {
      const result = ShieldGuard.verify('not-valid-base64!!!');
      assert.equal(result.valid, false);
    });

    it('non string token returns invalid', () => {
      const result = ShieldGuard.verify(12345);
      assert.equal(result.valid, false);
    });

    it('token exceeding maximum length returns invalid', () => {
      const longToken = 'a'.repeat(8193);
      const result = ShieldGuard.verify(longToken);
      assert.equal(result.valid, false);
      assert.equal(result.reason, 'malformed');
    });
  });
});