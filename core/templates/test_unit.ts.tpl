import { test, describe, assert } from 'dframework/testing';

describe('{title}', (): void => {
  test('asserts basic math', (): void => {
    assert.equal(1 + 1, 2);
  });
});
