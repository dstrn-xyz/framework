/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import { parentPort } from 'worker_threads';
import DiagnosticError from '../diagnostics/DiagnosticError.js';
import { resolveJobDispatchOptions } from '../queue/DispatchContext.js';
import app from './app.js';
import { makeFacadeProxy, SYM_FACADE_MISS } from '../support/RuntimeRegistry.js';
import { getRequestCold } from '../http/RequestState.js';

let _activeJobFake = null;
let _JobFakeClass = null;

/**
 * register the job fake class activated by Job.fake in tests
 * @param {Function} jobFakeClass - job fake class, required argument stored for later activation
 */
export function registerJobFake(jobFakeClass) {
  _JobFakeClass = jobFakeClass;
}

/** @returns {object|null} the active job fake, null when none is active */
export function getActiveJobFake() {
  return _activeJobFake;
}

function _dispatch(jobName, payload = {}, options = {}) {
  if (_activeJobFake) {
    const { options: mergedOptions, trackingId, req } = resolveJobDispatchOptions(options);
    const trackingJobs = req ? getRequestCold(req)?.trackingJobs : null;
    if (trackingJobs) {
      trackingJobs.push({
        name: jobName,
        payload,
        options: mergedOptions || options,
        trackingId,
        dispatchedAt: Date.now()
      });
    }
    return _activeJobFake.dispatch(jobName, payload, mergedOptions || options);
  }
  const q = app('queue');
  if (q) {
    return q.dispatch(jobName, payload, options);
  }
  if (parentPort) {
    const { options: merged } = resolveJobDispatchOptions(options);
    parentPort.postMessage({ __dfw_job: true, action: 'dispatch', jobName, payload, options: merged });
    return true;
  }
  throw new DiagnosticError(
    'Job facade used before app initialization',
    {
      for: 'context',
      received: 'no app.queue available',
      expected: 'a running app instance with the queue initialized',
    }
  );
}

function _resolveJobTarget(prop) {
  if (_activeJobFake && prop in _activeJobFake) return _activeJobFake;
  return app('queue') || null;
}

/**
 * job dispatch facade over the active app queue, with fake, restore and assert shortcuts in tests
 * every other property delegates bound to the app queue instance
 */
export const Job = makeFacadeProxy({
  resolve: _resolveJobTarget,
  fakeSlot: {
    activate: () => {
      if (!_JobFakeClass) {
        throw new DiagnosticError(
          'Job.fake() is only available in test environments',
          {
            for: 'testing',
            received: 'no registered JobFake class',
            expected: 'run inside dframework test harness or import dframework/testing',
          }
        );
      }
      _activeJobFake = new _JobFakeClass(() => {
        _activeJobFake = null;
      });
      return _activeJobFake;
    },
    restore: () => {
      const fake = _activeJobFake;
      _activeJobFake = null;
      return fake;
    }
  },
  specialGet: (prop) => {
    if (prop === 'dispatch') {
      return _dispatch;
    }
    if (typeof prop === 'string' && prop.startsWith('assert')) {
      throw new DiagnosticError(
        `Job.${prop}() cannot be called on the facade`,
        {
          for: 'testing',
          received: 'direct assertion call on Job facade',
          expected: 'use Tester.assertDispatched() or client.assertDispatched() in your test',
        }
      );
    }
    return SYM_FACADE_MISS;
  },
  specialHas: (prop) => prop === 'dispatch',
  setProp: (target, prop, value) => {
    const q = app('queue');
    if (q) {
      q[prop] = value;
      return true;
    }
    target[prop] = value;
    return true;
  },
  deleteProp: (target, prop) => {
    const q = app('queue');
    if (q) {
      return delete q[prop];
    }
    return delete target[prop];
  },
  onMissing: (prop) => {
    if (prop === 'then' || typeof prop === 'symbol') {
      return undefined;
    }
    throw new DiagnosticError(
      'Job facade used before app initialization',
      {
        for: 'context',
        received: 'no app.queue available',
        expected: 'a running app instance with the queue initialized',
      }
    );
  }
});

export default Job;
