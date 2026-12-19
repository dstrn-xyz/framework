import { test, describe, Tester } from 'dframework/testing';

describe('{title}', (): void => {
  test('visits home page', async (): Promise<void> => {
    const page = await Tester.browse('/');
    page.assertSee('dframework');
  });
});
