/*
 * copyright 2019-2026 dstrn
 * licensed under the apache license, version 2.0
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import nodeTest from 'node:test';
import Tester, { getActiveClient, setActiveClient, areTransactionsEnabled } from './Tester.js';
import DiagnosticError from '../diagnostics/DiagnosticError.js';

if (!globalThis.Tester) {
  globalThis.Tester = Tester;
}

export { Tester, getActiveClient, setActiveClient };

/**
 * run a test callback, restoring tester state afterwards and rolling back when transactional
 * @param {Function} fn - test callback receiving the node test context
 * @param {object} [options={}] - options, transaction forces the rollback wrapper
 * @param {object} [t=null] - node test context passed to the callback
 * @returns {Promise<*>} callback result
 */
export async function runInTestContext(fn, options = {}, t = null) {
  const useTx = Boolean(options.transaction || areTransactionsEnabled());

  const run = async () => {
    try {
      if (typeof fn === 'function') {
        const result = fn(t);
        if (result && typeof result.then === 'function') {
          return await result;
        }
        return result;
      }
    } finally {
      Tester.restore();
    }
  };

  if (useTx) {
    const client = await getActiveClient();
    return await client.useTransaction(run);
  }
  return await run();
}

function normalizeTestArgs(name, optionsOrFn, maybeFn) {
  if (typeof name !== 'string' || !name.trim()) {
    throw new DiagnosticError(
      'test requires a descriptive title string as the first argument',
      {
        for: 'testing',
        received: typeof name === 'function' ? 'function' : String(name),
        expected: 'a non empty test title string (example: test("user can log in", fn))',
      }
    );
  }
  const options = typeof optionsOrFn === 'object' && optionsOrFn !== null ? optionsOrFn : {};
  const fn = typeof optionsOrFn === 'function' ? optionsOrFn : maybeFn;
  if (fn !== undefined && fn !== null && typeof fn !== 'function') {
    throw new DiagnosticError(
      'test callback must be a function',
      {
        for: 'testing',
        received: typeof fn,
        expected: 'a test callback function or no callback (example: test("user can log in", fn))',
      }
    );
  }
  if (optionsOrFn !== undefined && optionsOrFn !== null && typeof optionsOrFn !== 'function' && typeof optionsOrFn !== 'object') {
    throw new DiagnosticError(
      'test second argument must be an options object or a callback function',
      {
        for: 'testing',
        received: typeof optionsOrFn,
        expected: 'an options object or a test callback function',
      }
    );
  }
  return { options, fn };
}

/**
 * register a node test that runs inside the test context with tester state restored after
 * @param {string} name - non empty test title
 * @param {object|Function} [optionsOrFn] - node test options or the test callback
 * @param {Function} [maybeFn] - test callback when the second argument held options
 * @returns {Promise|object} node test registration result
 * @throws {DiagnosticError} when the title is missing or empty
 */
export function test(name, optionsOrFn, maybeFn) {
  const { options, fn } = normalizeTestArgs(name, optionsOrFn, maybeFn);
  if (!fn) {
    return nodeTest(name, options);
  }
  return nodeTest(name, options, async (t) => {
    return await runInTestContext(fn, options, t);
  });
}

/** @param {string} name - test title @param {object|Function} [optionsOrFn] - options or callback @param {Function} [maybeFn] - callback when options were given @returns {Promise} node test registration result, runs inside the test context */
test.only = (name, optionsOrFn, maybeFn) => {
  const { options, fn } = normalizeTestArgs(name, optionsOrFn, maybeFn);
  if (!fn) {
    return nodeTest.only(name, options);
  }
  return nodeTest.only(name, options, async (t) => {
    return await runInTestContext(fn, options, t);
  });
};

/** @param {string} name - test title @param {object|Function} [optionsOrFn] - options or callback @param {Function} [maybeFn] - callback when options were given @returns {Promise} node test registration result, test is skipped */
test.skip = (name, optionsOrFn, maybeFn) => {
  const { options, fn } = normalizeTestArgs(name, optionsOrFn, maybeFn);
  return nodeTest.skip(name, options, fn);
};

/** @param {string} name - test title @param {object|Function} [optionsOrFn] - options or callback @param {Function} [maybeFn] - callback when options were given @returns {Promise} node test registration result, test is marked todo */
test.todo = (name, optionsOrFn, maybeFn) => {
  const { options, fn } = normalizeTestArgs(name, optionsOrFn, maybeFn);
  if (!fn) {
    return nodeTest.todo(name, options);
  }
  return nodeTest.todo(name, options, fn);
};

/** @param {string} name - test title @param {object|Function} [optionsOrFn] - options or callback @param {Function} [maybeFn] - callback when options were given @returns {Promise} node test registration result, runs inside a rolled back transaction */
test.transaction = (name, optionsOrFn, maybeFn) => {
  const { options, fn } = normalizeTestArgs(name, optionsOrFn, maybeFn);
  return test(name, { ...options, transaction: true }, fn);
};

export const it = test;
it.only = test.only;
it.skip = test.skip;
it.todo = test.todo;
it.transaction = test.transaction;
export const describe = nodeTest.describe;