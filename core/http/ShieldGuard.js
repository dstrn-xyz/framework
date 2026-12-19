/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import crypto from 'crypto';
import Hash from '../support/Hash.js';
import Config from '../support/Config.js';
import app from '../facades/app.js';
import { getRequestCold, ensureRequestCold } from './RequestState.js';
import { buildSessionCookieOptions } from '../session/Session.js';
import {
  spentChallenges,
  ensureSweepInterval,
  signChallenge,
  verifyPow,
  scoreSignals
} from './ShieldScoring.js';

export default class ShieldGuard {
  static #DEFAULT_DIFFICULTY = 4;
  static #TOKEN_TTL_MS = 10 * 60 * 1000;
  static #MIN_DWELL_MS = 20;
  static #DEFAULT_THRESHOLD = 70;

  static #decryptStealthSessionId(raw) {
    try {
      const appKey = Config.get('app.key');
      if (!appKey) return '';
      const key = Hash.encryptionKey(appKey);
      const decrypted = Hash.decrypt(raw, key);
      if (!decrypted) return '';
      const data = JSON.parse(decrypted);
      return data?._sid || '';
    } catch {
      return '';
    }
  }

  static #extractSessionId(session) {
    if (!session) return '';
    if (typeof session === 'string') return session;
    const reqCold = getRequestCold(session);
    if (reqCold?.sessionData?._sid) return reqCold.sessionData._sid;
    if (reqCold?.shieldSid) return reqCold.shieldSid;
    if (reqCold?.sid && typeof reqCold.sid === 'string' && reqCold.sid.length <= 32) return reqCold.sid;

    if (session.session) {
      const sessId = typeof session.session.id === 'function' ? session.session.id() : session.session.id;
      if (typeof sessId === 'string' && sessId.length <= 32) return sessId;
    }

    const isStealth = session.app?.sessionDriver === 'stealth' || Config.get('session.driver') === 'stealth';
    const cookieName = session.app?.sessionCookieName || Config.get('session.cookie', 'sid');

    const raw = session?.cookies?.[cookieName] ?? reqCold?.sid;

    if (raw && typeof raw === 'string') {
      if (isStealth || raw.includes(':') || raw.length > 32) {
        const decryptedSid = ShieldGuard.#decryptStealthSessionId(raw);
        if (decryptedSid) return decryptedSid;
      } else {
        return raw;
      }
    }

    if (session.session && typeof session.session.id === 'function') {
      const id = session.session.id();
      if (id) return id;
    }

    return '';
  }

  static #warnShield(msg) {
    try {
      app('logger')?.warn(`[shield] ${msg}`);
    } catch { }
  }

  /**
   * issue a proof of work challenge for the client to solve
   * returns an object the server hands to the view/template and the client reads via window.__shieldChallenge
   * the client wraps the solved challenge into a token before submitting
   * @param {object|string} [session=null] - optional session identifier or request context
   * @returns {{ c: string, d: number }} challenge string and difficulty
   */
  static generateChallenge(session = null) {
    const difficulty = parseInt(Config.resolveFirst('app.shield_difficulty', 'app.shield.difficulty')) || ShieldGuard.#DEFAULT_DIFFICULTY;
    const salt = Hash.random(12);
    const ts = Date.now().toString(36);
    let sid = ShieldGuard.#extractSessionId(session);
    const hadSid = Boolean(sid);
    if (!sid && session && typeof session === 'object') {
      const reqCold = ensureRequestCold(session);
      const cookieName = session.app?.sessionCookieName || Config.get('session.cookie', 'sid');
      const isStealth = session.app?.sessionDriver === 'stealth' || Config.get('session.driver') === 'stealth';
      const newSid = Hash.random(16);
      if (session.session && typeof session.session.id === 'function') {
        session.session.id(newSid);
        sid = newSid;
      } else {
        if (reqCold) reqCold.shieldSid = newSid;
        sid = newSid;
      }
      if (!hadSid && session.res && typeof session.res.cookie === 'function') {
        const secure = session.app?.env !== 'local';
        const cookieOpts = buildSessionCookieOptions(session.session)
          || { httpOnly: true, secure, sameSite: 'Lax', path: '/' };
        if (isStealth) {
          const ttl = session.app?.sessionStore?.ttl || 3600000;
          const exp = Date.now() + ttl;
          const payload = { _sid: newSid, _exp: exp };
          if (reqCold) reqCold.sessionData = payload;
          try {
            const appKey = Config.get('app.key');
            if (appKey) {
              const encKey = Hash.encryptionKey(appKey);
              const encrypted = Hash.encrypt(JSON.stringify(payload), encKey);
              if (reqCold) reqCold.sid = encrypted;
              session.res.cookie(cookieName, encrypted, cookieOpts);
            }
          } catch {}
        } else {
          session.res.cookie(cookieName, newSid, cookieOpts);
        }
      }
    }
    const raw = ts + '.' + salt;
    const sig = signChallenge(raw, sid);
    const c = raw + '.' + sig;
    return { c, d: difficulty };
  }

  /**
   * verify a token submitted by the client
   * the token must be base64 encoded JSON produced by the client implementation in js/shield.js
   * the payload shape is { c, n, b, e, t } where:
   *   c is the challenge string issued by generateChallenge
   *   n is the nonce solving the proof of work
   *   b is the behavior signal object
   *   e is the environment signal object
   *   t is an opaque client tag (currently not read after validation, retained for forward compatibility)
   * @param {string} token - base64 encoded JSON token
   * @param {object} [req=null] - request context for debug logging
   * @returns {{ valid: boolean, score: number, reason: string }}
   */
  static verify(token, req = null) {
    const debug = Config.get('app.debug');
    const threshold = parseInt(Config.resolveFirst('app.shield_threshold', 'app.shield.threshold')) || ShieldGuard.#DEFAULT_THRESHOLD;

    if (!token || typeof token !== 'string') {
      if (debug && req) ShieldGuard.#warnShield('token missing or invalid type');
      return { valid: false, score: 100, reason: 'missing' };
    }

    if (token.length > 8192) {
      if (debug && req) ShieldGuard.#warnShield('token exceeds maximum length');
      return { valid: false, score: 100, reason: 'malformed' };
    }

    try {
      const raw = Buffer.from(token, 'base64').toString('utf8');
      const data = JSON.parse(raw);

      if (!data.c || typeof data.n !== 'number') {
        if (debug) ShieldGuard.#warnShield('token payload missing required fields');
        return { valid: false, score: 100, reason: 'malformed' };
      }

      const cParts = data.c.split('.');
      if (cParts.length !== 3) {
        if (debug) ShieldGuard.#warnShield('challenge format invalid');
        return { valid: false, score: 100, reason: 'bad_challenge' };
      }

      const [tsStr, salt, sig] = cParts;
      const challengeBody = tsStr + '.' + salt;
      const sid = ShieldGuard.#extractSessionId(req);
      const expectedSig = signChallenge(challengeBody, sid);

      const sigBuf = Buffer.from(sig, 'hex');
      const expBuf = Buffer.from(expectedSig, 'hex');
      const sigValid = sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf);

      if (!sigValid) {
        if (debug) ShieldGuard.#warnShield('challenge signature mismatch (not issued by this server)');
        return { valid: false, score: 100, reason: 'forged_challenge' };
      }

      const challengeTime = parseInt(tsStr, 36);
      if (isNaN(challengeTime)) {
        if (debug) ShieldGuard.#warnShield('challenge timestamp unreadable');
        return { valid: false, score: 100, reason: 'bad_timestamp' };
      }

      let age = Date.now() - challengeTime;
      if (age < 0 && age >= -5000) age = ShieldGuard.#MIN_DWELL_MS;
      if (age < 0 || age < ShieldGuard.#MIN_DWELL_MS) {
        if (debug) ShieldGuard.#warnShield(`dwell too short: ${age}ms`);
        return { valid: false, score: 100, reason: 'too_fast' };
      }
      if (age > ShieldGuard.#TOKEN_TTL_MS) {
        if (debug) ShieldGuard.#warnShield(`token expired: ${age}ms`);
        return { valid: false, score: 100, reason: 'expired' };
      }

      const difficulty = parseInt(Config.resolveFirst('app.shield_difficulty', 'app.shield.difficulty')) || ShieldGuard.#DEFAULT_DIFFICULTY;
      if (!verifyPow(data.c, data.n, difficulty)) {
        if (debug) ShieldGuard.#warnShield('POW solution invalid');
        return { valid: false, score: 100, reason: 'bad_pow' };
      }

      const expiry = spentChallenges.get(data.c);
      if (expiry !== undefined) {
        if (expiry > Date.now()) {
          if (debug) ShieldGuard.#warnShield('challenge solution already spent (replay detected)');
          return { valid: false, score: 100, reason: 'replayed' };
        }
        spentChallenges.delete(data.c);
      }

      spentChallenges.set(data.c, challengeTime + ShieldGuard.#TOKEN_TTL_MS);
      ensureSweepInterval();

      const score = scoreSignals(data.e, data.b);
      const valid = score < threshold;
      if (debug) {
        if (!valid) ShieldGuard.#warnShield(`score ${score} exceeds threshold ${threshold}`);
        else ShieldGuard.#warnShield(`verification: score=${score} | valid=${valid} | reason=${valid ? 'pass' : 'score'}`);
      }
      return { valid, score, reason: valid ? 'pass' : 'score' };
    } catch (e) {
      if (debug) ShieldGuard.#warnShield(`parse error: ${e.message}`);
      return { valid: false, score: 100, reason: 'parse_error' };
    }
  }
}