/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import DiagnosticError from '../diagnostics/DiagnosticError.js';
import app from './app.js';
import Route from './Route.js';
import { makeFacadeProxy, SYM_FACADE_MISS } from '../support/RuntimeRegistry.js';

let _activeSocketFake = null;
let _SocketFakeClass = null;
let _activeSocketRouter = null;

/**
 * register the socket fake class activated by Socket.fake in tests
 * @param {Function} socketFakeClass - socket fake class, required argument stored for later activation
 */
export function registerSocketFake(socketFakeClass) {
  _SocketFakeClass = socketFakeClass;
}

/** @returns {object|null} the active socket fake, null when none is active */
export function getActiveSocketFake() {
  return _activeSocketFake;
}

function _resolveSocketRouter() {
  return _activeSocketRouter || app('socketRouter') || Route.router?.app?.socketRouter || null;
}

function _resolveSocketTarget(prop) {
  if (_activeSocketFake && prop in _activeSocketFake) return _activeSocketFake;
  return _resolveSocketRouter();
}

/**
 * socket facade over the active app socket router, with a router property and fake, restore and assert shortcuts in tests
 * every other property delegates bound to the socket router instance
 */
export const Socket = makeFacadeProxy({
  resolve: _resolveSocketTarget,
  fakeSlot: {
    activate: () => {
      if (!_SocketFakeClass) {
        throw new DiagnosticError(
          'Socket.fake() is only available in test environments',
          {
            for: 'testing',
            received: 'no registered SocketFake class',
            expected: 'run inside dframework test harness or import dframework/testing',
          }
        );
      }
      _activeSocketFake = new _SocketFakeClass(() => {
        _activeSocketFake = null;
      });
      return _activeSocketFake;
    },
    restore: () => {
      const fake = _activeSocketFake;
      _activeSocketFake = null;
      return fake;
    }
  },
  specialGet: (prop) => {
    if (prop === 'router') {
      return _resolveSocketRouter();
    }
    if (typeof prop === 'string' && prop.startsWith('assert')) {
      throw new DiagnosticError(
        `Socket.${prop}() cannot be called on the facade`,
        {
          for: 'testing',
          received: 'direct assertion call on Socket facade',
          expected: 'use Tester.assertBroadcast() or client.assertBroadcast() in your test',
        }
      );
    }
    return SYM_FACADE_MISS;
  },
  specialHas: (prop) => prop === 'router',
  onMissing: (prop) => {
    if (prop === 'then' || typeof prop === 'symbol') {
      return undefined;
    }
    throw new DiagnosticError(
      `Socket.${String(prop)} called before app initialization`,
      {
        for: 'context',
        received: 'no SocketRouter attached',
        expected: 'a running app instance with the socket router initialized',
      }
    );
  },
  setProp: (target, prop, value) => {
    if (prop === 'router') {
      _activeSocketRouter = value || null;
      return true;
    }
    const currentRouter = _resolveSocketRouter();
    if (currentRouter) {
      currentRouter[prop] = value;
      return true;
    }
    target[prop] = value;
    return true;
  },
  deleteProp: (target, prop) => {
    if (prop === 'router') {
      _activeSocketRouter = null;
      return true;
    }
    const currentRouter = _resolveSocketRouter();
    if (currentRouter) {
      return delete currentRouter[prop];
    }
    return delete target[prop];
  }
});

export default Socket;
