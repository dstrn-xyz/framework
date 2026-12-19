import { test, describe, Tester } from 'dframework/testing';

describe('{title}', () => {
  test('returns successful response', async () => {
    const res = await Tester.get('/');
    res.assertStatus(200);
  });
});
