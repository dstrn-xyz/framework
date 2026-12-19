/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 */

import { createStateAccessors } from '../support/StateRecord.js';

export const SYM_SCHEDULER_STATE = Symbol('schedulerState');

const schedulerStateAccessors = createStateAccessors(SYM_SCHEDULER_STATE);

export function registerSchedulerState(scheduler, state) {
  return schedulerStateAccessors.register(scheduler, state);
}

export function getSchedulerState(scheduler) {
  return schedulerStateAccessors.get(scheduler);
}
