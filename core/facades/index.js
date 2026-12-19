/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Auth from './Auth.js';
import DB from './DB.js';
import Job, { registerJobFake, getActiveJobFake } from './Job.js';
import Log from './Log.js';
import Route from './Route.js';
import Session from './Session.js';
import Socket, { registerSocketFake, getActiveSocketFake } from './Socket.js';
import Tracker from './Tracker.js';
import Mail, { registerMailFake, getActiveMailFake } from './Mail.js';
import Config from '../support/Config.js';
import Storage from '../storage/Storage.js';
import app from './app.js';

/**
 * register the fake classes used by the Job, Socket and Mail facades in tests
 * @param {Function} jobFakeClass - job fake class
 * @param {Function} socketFakeClass - socket fake class
 * @param {Function} [mailFakeClass=null] - mail fake class, skipped when omitted
 */
export function registerFakes(jobFakeClass, socketFakeClass, mailFakeClass = null) {
  registerJobFake(jobFakeClass);
  registerSocketFake(socketFakeClass);
  if (mailFakeClass) {
    registerMailFake(mailFakeClass);
  }
}

export {
  Auth,
  DB,
  Job,
  Log,
  Route,
  Session,
  Socket,
  Tracker,
  Mail,
  Config,
  Storage,
  app,
  registerMailFake,
  getActiveJobFake,
  getActiveSocketFake,
  getActiveMailFake
};

export default {
  Auth,
  DB,
  Job,
  Log,
  Route,
  Session,
  Socket,
  Tracker,
  Mail,
  Config,
  Storage,
  app,
  registerFakes,
  registerMailFake,
  getActiveJobFake,
  getActiveSocketFake,
  getActiveMailFake
};