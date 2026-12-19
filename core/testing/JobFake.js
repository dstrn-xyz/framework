/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import assert from 'node:assert/strict';

function assertFilterTypes(jobName, callback) {
  if (jobName !== null && typeof jobName !== 'string') {
    throw new TypeError(`unsupported job name type for JobFake: expected string or null, received ${jobName === null ? 'null' : typeof jobName}`);
  }
  if (callback !== null && typeof callback !== 'function') {
    throw new TypeError(`unsupported predicate type for JobFake: expected function or null, received ${callback === null ? 'null' : typeof callback}`);
  }
}

export default class JobFake {
  #dispatched;
  #onRestore;

  /**
   * @param {Function} [onRestore=null] - callback invoked by restore to clear the active fake
   */
  constructor(onRestore = null) {
    this.#dispatched = [];
    this.#onRestore = onRestore;
  }

  /** @returns {Array<object>} copy of every dispatched job record */
  get jobs() {
    return [...this.#dispatched];
  }

  /**
   * record a dispatched job instead of running it
   * @param {string} jobName - job name
   * @param {object} [payload={}] - job payload
   * @param {object} [options={}] - dispatch options
   * @returns {Promise<boolean>} resolves true
   */
  async dispatch(jobName, payload = {}, options = {}) {
    const record = {
      job: jobName,
      payload,
      options,
      timestamp: Date.now()
    };
    this.#dispatched.push(record);
    return true;
  }

  /**
   * filter dispatched records by job name and a predicate over payload and options
   * @param {string} [jobName=null] - job name filter
   * @param {Function} [callback=null] - predicate receiving payload and options
   * @returns {Array<object>} matching dispatched records
   */
  dispatched(jobName = null, callback = null) {
    assertFilterTypes(jobName, callback);
    return this.#dispatched.filter((item) => {
      if (jobName && item.job !== jobName) return false;
      if (callback) {
        return Boolean(callback(item.payload, item.options));
      }
      return true;
    });
  }

  /**
   * assert a job was dispatched, or exactly callback times when callback is a number
   * @param {string} jobName - job name
   * @param {Function|number} [callback=null] - predicate over payload and options, or an expected count
   * @returns {boolean} true on success
   * @throws {AssertionError} when the job was not dispatched as expected
   */
  assertDispatched(jobName, callback = null) {
    if (typeof callback === 'number') {
      return this.assertDispatchedTimes(jobName, callback);
    }
    const matches = this.dispatched(jobName, callback);
    if (matches.length > 0) return true;
    assert.fail(`expected job [${jobName}] to be dispatched`);
  }

  /**
   * assert a job was never dispatched matching the predicate
   * @param {string} jobName - job name
   * @param {Function} [callback=null] - predicate over payload and options
   * @returns {boolean} true on success
   * @throws {AssertionError} when a matching dispatch exists
   */
  assertNotDispatched(jobName, callback = null) {
    const matches = this.dispatched(jobName, callback);
    if (matches.length === 0) return true;
    assert.fail(`expected job [${jobName}] not to be dispatched`);
  }

  /**
   * assert a job was dispatched exactly count times
   * @param {string} jobName - job name
   * @param {number} count - expected dispatch count
   * @returns {boolean} true on success
   * @throws {AssertionError} when the count differs
   */
  assertDispatchedTimes(jobName, count) {
    if (typeof count !== 'number') {
      throw new TypeError(`unsupported count type for JobFake.assertDispatchedTimes: expected number, received ${typeof count}`);
    }
    const matches = this.dispatched(jobName);
    if (matches.length === count) return true;
    assert.fail(`expected job [${jobName}] to be dispatched ${count} times but was dispatched ${matches.length} times`);
  }

  /**
   * assert no job was dispatched
   * @returns {boolean} true on success
   * @throws {AssertionError} when any job was dispatched
   */
  assertNothingDispatched() {
    if (this.#dispatched.length === 0) return true;
    assert.fail(`expected no jobs to be dispatched but ${this.#dispatched.length} were dispatched`);
  }

  /** @returns {JobFake} this instance for chaining */
  reset() {
    this.#dispatched = [];
    return this;
  }

  /** @returns {JobFake} this instance for chaining */
  restore() {
    if (typeof this.#onRestore === 'function') {
      this.#onRestore();
    }
    return this;
  }
}