import { test, describe, Tester } from 'dframework/testing';

describe('{title}', () => {
  test('visits home page', async () => {
    const page = await Tester.browse('/');
    page.assertSee('dframework');
  });
});
