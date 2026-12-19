/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import Config from '../support/Config.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';

const MISSING = Symbol('queueConfigMissing');

/**
 * resolve one queue setting across the dual config namespaces
 * queue.<key> wins, app.queue.<key> is the legacy alias, neither defined yields the fallback
 * @param {string} key - setting name without namespace prefix
 * @param {*} [fallback=null] - returned when neither namespace defines the setting
 * @returns {*} resolved setting value
 */
export function resolveQueueConfig(key, fallback = null) {
  // an empty string usually means an unset env var leaked into config, so it falls through like a missing key (numeric 0 stays honored)
  const primary = Config.get(`queue.${key}`, MISSING);
  if (primary !== MISSING && primary !== '') return primary;
  const alias = Config.get(`app.queue.${key}`, MISSING);
  return alias === MISSING || alias === '' ? fallback : alias;
}

function toFiniteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    return Number.isFinite(num) ? num : NaN;
  }
  return NaN;
}

/**
 * parse a queue numeric setting that must be positive
 * @param {*} value - candidate value from options or config
 * @param {number} fallback - returned unless value is a finite number above zero
 * @returns {number} parsed integer or fallback
 */
export function positiveInt(value, fallback) {
  const num = toFiniteNumber(value);
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback;
}

/**
 * parse a queue numeric setting that may be zero
 * maxWorkers of 0 pauses dispatch: no workers spawn and queued work waits until capacity returns or the driver closes
 * @param {*} value - candidate value from options or config
 * @param {number} fallback - returned unless value is a finite number at or above zero
 * @returns {number} parsed integer or fallback
 */
export function nonNegativeInt(value, fallback) {
  const num = toFiniteNumber(value);
  return Number.isFinite(num) && num >= 0 ? Math.floor(num) : fallback;
}

const MAX_DELAY_MS = 2147483647;

/**
 * convert a delay in seconds to milliseconds with the scheduler ceiling applied
 * @param {*} delay - delay in seconds, undefined and null mean no delay
 * @returns {number} delay in milliseconds
 * @throws {DiagnosticError} when the delay is negative, not finite, or past the ceiling setTimeout can represent
 */
export function delayToMs(delay) {
  if (delay === undefined || delay === null) return 0;
  const seconds = Number(delay);
  const ms = Math.round(seconds * 1000);
  if (!Number.isFinite(seconds) || seconds < 0 || ms > MAX_DELAY_MS) {
    throw new DiagnosticError(
      `queue delay must be between 0 and ${Math.floor(MAX_DELAY_MS / 1000)} seconds`,
      {
        for: 'delay',
        received: String(delay),
        expected: `finite number of seconds between 0 and ${Math.floor(MAX_DELAY_MS / 1000)}`,
        tip: 'schedule far future work with the scheduler or an external cron instead'
      }
    );
  }
  return ms;
}
