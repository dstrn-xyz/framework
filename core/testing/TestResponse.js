/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import assert from 'node:assert/strict';

function containsSubset(actual, expected) {
  if (expected === null || expected === undefined) {
    return actual === expected;
  }
  if (typeof expected !== 'object') {
    return actual === expected;
  }
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return false;
    return expected.every(expItem => actual.some(actItem => containsSubset(actItem, expItem)));
  }
  if (typeof actual !== 'object' || actual === null) return false;

  for (const k of Object.keys(expected)) {
    if (!Object.hasOwn(actual, k)) return false;
    if (!containsSubset(actual[k], expected[k])) return false;
  }
  return true;
}

export default class TestResponse {
  /**
   * @param {object} res - captured response with statusCode and headers
   * @param {Buffer|string} rawBody - captured response body
   * @param {object} [client=null] - test client that produced this response
   */
  constructor(res, rawBody, client = null) {
    this.res = res;
    this.rawBody = rawBody;
    this.client = client;
    this.statusCode = res.statusCode || 200;
    this.headers = res.headers || {};
  }

  /** @returns {number} http status code of the captured response */
  get status() {
    return this.statusCode;
  }

  /** @returns {string} response body decoded as utf8 text */
  text() {
    return Buffer.isBuffer(this.rawBody) ? this.rawBody.toString('utf8') : String(this.rawBody ?? '');
  }

  /**
   * parse the response body as json
   * @returns {*} parsed json value
   * @throws {AssertionError} when the body is not valid json
   */
  json() {
    const raw = this.text();
    try {
      return JSON.parse(raw);
    } catch (err) {
      throw new assert.AssertionError({
        message: `expected response to be valid JSON, received: ${raw.slice(0, 100)}`,
        actual: raw,
        expected: 'valid JSON string'
      });
    }
  }

  /**
   * get a response header case-insensitively
   * @param {string} name - header name
   * @returns {string|Array|undefined} header value, undefined when absent
   */
  header(name) {
    const target = name.toLowerCase();
    for (const k of Object.keys(this.headers)) {
      if (k.toLowerCase() === target) {
        return this.headers[k];
      }
    }
    return undefined;
  }

  /**
   * assert the status code matches
   * @param {number} expectedCode - expected http status code
   * @returns {TestResponse} this instance for chaining
   * @throws {AssertionError} when the status code differs
   */
  assertStatus(expectedCode) {
    assert.strictEqual(
      this.statusCode,
      expectedCode,
      `expected HTTP status ${expectedCode}, received ${this.statusCode}. response body: ${this.text().slice(0, 200)}`
    );
    return this;
  }

  /** @returns {TestResponse} this instance, throws AssertionError unless the status is 200 */
  assertOk() {
    return this.assertStatus(200);
  }

  /** @returns {TestResponse} this instance, throws AssertionError unless the status is 201 */
  assertCreated() {
    return this.assertStatus(201);
  }

  /** @returns {TestResponse} this instance, throws AssertionError unless the status is 404 */
  assertNotFound() {
    return this.assertStatus(404);
  }

  /** @returns {TestResponse} this instance, throws AssertionError unless the status is 403 */
  assertForbidden() {
    return this.assertStatus(403);
  }

  /** @returns {TestResponse} this instance, throws AssertionError unless the status is 401 */
  assertUnauthorized() {
    return this.assertStatus(401);
  }

  /**
   * assert the response is a redirect, optionally to an exact location
   * @param {string} [expectedUri=null] - expected location header value
   * @returns {TestResponse} this instance for chaining
   * @throws {AssertionError} when not a redirect or the location differs
   */
  assertRedirect(expectedUri = null) {
    const isRedirect = [301, 302, 303, 307, 308].includes(this.statusCode);
    assert.ok(
      isRedirect,
      `expected redirect status (301, 302, 303, 307, 308), received ${this.statusCode}`
    );

    if (expectedUri !== null) {
      const location = this.header('location');
      assert.ok(location, 'expected response to have a Location header');
      assert.strictEqual(
        location,
        expectedUri,
        `expected redirect to "${expectedUri}", received "${location}"`
      );
    }
    return this;
  }

  /**
   * assert the json body contains the expected subset recursively
   * @param {*} expected - expected subset of the parsed json
   * @returns {TestResponse} this instance for chaining
   * @throws {AssertionError} when the subset is not contained
   */
  assertJson(expected) {
    const actual = this.json();
    assert.ok(
      containsSubset(actual, expected),
      `expected response JSON to contain subset: ${JSON.stringify(expected)}, received: ${JSON.stringify(actual)}`
    );
    return this;
  }

  /**
   * assert the json body has none of the given top-level keys
   * @param {string|string[]} keys - key or keys that must be absent
   * @returns {TestResponse} this instance for chaining
   * @throws {AssertionError} when a key is present
   */
  assertJsonMissing(keys) {
    const actual = this.json();
    const keyList = Array.isArray(keys) ? keys : [keys];
    for (const key of keyList) {
      assert.ok(
        !Object.hasOwn(actual, key),
        `expected JSON to not contain key "${key}", but key was present with value: ${JSON.stringify(actual[key])}`
      );
    }
    return this;
  }

  /**
   * assert the response body contains text
   * @param {string} text - substring expected in the body
   * @returns {TestResponse} this instance for chaining
   * @throws {AssertionError} when the text is missing
   */
  assertSee(text) {
    const bodyText = this.text();
    assert.ok(
      bodyText.includes(text),
      `expected response body to contain "${text}", but was missing. body: ${bodyText.slice(0, 200)}`
    );
    return this;
  }

  /**
   * assert the response body does not contain text
   * @param {string} text - substring expected to be absent
   * @returns {TestResponse} this instance for chaining
   * @throws {AssertionError} when the text is present
   */
  assertDontSee(text) {
    const bodyText = this.text();
    assert.ok(
      !bodyText.includes(text),
      `expected response body to not contain "${text}", but text was found`
    );
    return this;
  }

  /**
   * assert a header exists, optionally with an exact value
   * @param {string} name - header name, matched case-insensitively
   * @param {string} [expectedValue=null] - expected header value
   * @returns {TestResponse} this instance for chaining
   * @throws {AssertionError} when the header is missing or differs
   */
  assertHeader(name, expectedValue = null) {
    const actual = this.header(name);
    assert.ok(
      actual !== undefined,
      `expected response to have header "${name}"`
    );
    if (expectedValue !== null) {
      assert.strictEqual(
        actual,
        expectedValue,
        `expected header "${name}" to be "${expectedValue}", received "${actual}"`
      );
    }
    return this;
  }
}