import { test, describe, Tester } from 'dframework/testing';

describe('{title}', (): void => {
  test('returns successful response', async (): Promise<void> => {
    const res = await Tester.get('/');
    res.assertStatus(200);
  });
});
