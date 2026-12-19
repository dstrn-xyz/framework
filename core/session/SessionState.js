/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { createStateAccessors, installState } from '../support/StateRecord.js';

/* session instances carry their owning request in one
symbol record installed by the Session constructor. cookie option
building lives in Session.js */
const SYM_SESSION_STATE = Symbol('sessionState');

export function registerSessionRequest(session, req) {
  if (session && typeof session === 'object') {
    return installState(session, SYM_SESSION_STATE, { req });
  }
  return null;
}

const sessionStateAccessors = createStateAccessors(SYM_SESSION_STATE);

export function getSessionRequest(session) {
  return sessionStateAccessors.get(session)?.req;
}