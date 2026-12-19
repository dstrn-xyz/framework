/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import app from './app.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import Mailer from '../mail/Mailer.js';
import { getActiveApp, getBoundMethod, makeFacadeProxy, SYM_FACADE_MISS } from '../support/RuntimeRegistry.js';

let _activeMailFake = null;
let _MailFakeClass = null;
let _fallbackMailer = null;

function resolveMailer() {
  const appInstance = app() || getActiveApp();
  if (appInstance?.mail) return appInstance.mail;
  if (!_fallbackMailer) {
    _fallbackMailer = new Mailer(appInstance || null);
  }
  return _fallbackMailer;
}

/**
 * register the mail fake class activated by Mail.fake in tests
 * @param {Function} mailFakeClass - mail fake class, required argument stored for later activation
 */
export function registerMailFake(mailFakeClass) {
  _MailFakeClass = mailFakeClass;
}

/** @returns {object|null} the active mail fake, null when none is active */
export function getActiveMailFake() {
  return _activeMailFake;
}

function _resolveMailTarget(prop) {
  if (_activeMailFake && prop in _activeMailFake) return _activeMailFake;
  return resolveMailer();
}

/**
 * mailer facade over the active app mailer, with fake, restore and assert shortcuts in tests
 * every other property delegates bound to the mailer instance
 * set and delete stay on the facade target as before so writes never mutate the mailer
 */
export const Mail = makeFacadeProxy({
  resolve: _resolveMailTarget,
  delegateSet: false,
  delegateDelete: false,
  fakeSlot: {
    activate: () => {
      if (!_MailFakeClass) {
        throw new DiagnosticError(
          'Mail.fake() is only available in test environments',
          {
            for: 'testing',
            received: 'no registered MailFake class',
            expected: 'run inside dframework test harness or import dframework/testing'
          }
        );
      }
      _activeMailFake = new _MailFakeClass(() => {
        _activeMailFake = null;
      });
      return _activeMailFake;
    },
    restore: () => {
      const fake = _activeMailFake;
      _activeMailFake = null;
      _fallbackMailer = null;
      return fake;
    }
  },
  specialGet: (prop) => {
    if (prop === 'assertSent' || prop === 'assertQueued' || prop === 'assertNothingSent' || prop === 'assertSentCount') {
      if (!_activeMailFake) {
        throw new DiagnosticError(
          `Cannot call Mail.${prop}() before Mail.fake()`,
          {
            for: 'mail.assert',
            received: 'no active MailFake',
            expected: 'call Mail.fake() before asserting',
            tip: 'invoke Mail.fake() in your test before running mail code'
          }
        );
      }
      return getBoundMethod(_activeMailFake, prop, _activeMailFake[prop]);
    }
    if ((prop === 'then' || typeof prop === 'symbol') && !app() && !getActiveApp()) {
      return undefined;
    }
    return SYM_FACADE_MISS;
  },
});

export default Mail;
