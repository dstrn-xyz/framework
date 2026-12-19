import { test, describe, assert } from 'dframework/testing';

describe('{title}', () => {
  test('asserts basic math', () => {
    assert.equal(1 + 1, 2);
  });
});
