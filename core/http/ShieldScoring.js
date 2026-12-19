/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import crypto from 'crypto';
import Config from '../support/Config.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';

let cachedKey = null;
export const spentChallenges = new Map();
let cleanupInterval = null;

export function resetShieldCache() {
  cachedKey = null;
  spentChallenges.clear();
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
  }
}

export function sweepExpiredChallenges() {
  const now = Date.now();
  for (const [c, expiry] of spentChallenges.entries()) {
    if (expiry <= now) {
      spentChallenges.delete(c);
    }
  }
}

export function ensureSweepInterval() {
  if (!cleanupInterval) {
    cleanupInterval = setInterval(sweepExpiredChallenges, 60000);
    if (cleanupInterval.unref) cleanupInterval.unref();
  }
}

function getShieldKey() {
  const key = Config.get('app.key');
  if (!key) {
    throw new DiagnosticError(
      'APP_KEY is not configured',
      {
        for: 'app.key',
        received: Config.get('app.key'),
        expected: 'a non empty string in app.key (set via APP_KEY env var)',
        tip: 'run "dstrn key:generate" and copy APP_KEY into your .env file'
      }
    );
  }
  return key;
}

export function signChallenge(payload, sid = '') {
  if (!cachedKey) cachedKey = getShieldKey();
  const binding = sid ? `shield:${sid}:${payload}` : `shield:${payload}`;
  return crypto.createHmac('sha256', cachedKey)
    .update(binding)
    .digest('hex')
    .substring(0, 32);
}

export function verifyPow(challenge, nonce, difficulty) {
  const hash = crypto.createHash('sha256')
    .update(`${challenge}:${nonce}`)
    .digest('hex');
  return hash.startsWith('0'.repeat(difficulty));
}

export function scoreEnvironment(e) {
  if (!e || typeof e !== 'object') return 50;
  let score = 0;

  if (e.wd) score += 50;
  if (e.ph || e.nm) score += 50;

  if (typeof e.cv !== 'string' || e.cv.length < 4) score += 20;

  if (typeof e.gl !== 'string' || e.gl.length < 3) score += 15;
  else {
    const gl = e.gl.toLowerCase();
    if (gl.includes('swiftshader') || gl === 'mesa' || gl === 'llvmpipe') score += 15;
  }

  if (typeof e.au !== 'number' || e.au === 0) score += 10;

  if (typeof e.sw !== 'number' || e.sw <= 0 ||
    typeof e.sh !== 'number' || e.sh <= 0 ||
    typeof e.ow !== 'number' || e.ow <= 0) {
    score += 15;
  }

  if (typeof e.tp === 'number' && e.tp > 0 && e.tp < 0.005) score += 10;

  const navFields = ['pl', 'la', 'pf'];
  let navMissing = 0;
  for (const f of navFields) {
    if (typeof e[f] !== 'string' || e[f].length === 0) navMissing++;
  }
  if (navMissing >= 2) score += 10;

  if (!e.cr) score += 5;

  if (typeof e.np !== 'number') score += 3;
  else if (e.np === 0 && typeof e.mt !== 'number') score += 3;

  return score;
}

export function scoreBehavior(b, env) {
  if (!b || typeof b !== 'object') return 25;
  let score = 0;
  const hasTouch = !!(b.tc || (env && env.mt > 0));

  if (typeof b.p !== 'number' || b.p < 1) {
    if (!hasTouch) score += 15;
    else score += 5;
  }

  if (!hasTouch) {
    if (typeof b.m !== 'number' || b.m < 0.05) score += 10;
  }

  const hasInputs = b.hi !== false;
  if (hasInputs && typeof b.k === 'number' && b.k > 0 && b.k < 0.03) {
    score += 10;
  }

  if (!b.s) score += 3;

  if (hasTouch) score -= 15;
  if (b.fb) score -= 5;
  if (b.vc) score -= 5;
  if (typeof b.m === 'number' && b.m > 0.3) score -= 10;

  return score;
}

export function scoreSignals(env, behavior) {
  const score = scoreEnvironment(env) + scoreBehavior(behavior, env);
  return Math.min(100, Math.max(0, score));
}
