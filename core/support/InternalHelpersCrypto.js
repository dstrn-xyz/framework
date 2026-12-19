/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import crypto from 'node:crypto';
import Config from './Config.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';

/**
 * resolve the application signing key, failing closed when no key is configured
 * @returns {string}
 * @throws {DiagnosticError} when app.key is not configured
 */
export function getAppKey() {
  const key = Config.get('app.key');
  if (!key) {
    throw new DiagnosticError(
      'APP_KEY is not configured',
      {
        for: 'app.key',
        received: key,
        expected: 'a non empty string in app.key (set via APP_KEY env var)',
        tip: 'run "dstrn key:generate" and copy APP_KEY into your .env file'
      }
    );
  }
  return key;
}

export function hashContent(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function signContent(content, key) {
  return crypto.createHmac('sha256', key).update(content).digest('hex');
}

export function csrfSignature(key, secret, ts) {
  return crypto.createHmac('sha256', key)
    .update('csrf:' + secret + ':' + ts)
    .digest('hex')
    .substring(0, 32);
}

export function generateCsrfToken(key, secret) {
  if (!key) return '';
  const ts = Date.now().toString(36);
  return `${ts}.${csrfSignature(key, secret, ts)}`;
}
