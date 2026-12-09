import { test, expect } from '@playwright/test';
import { HomePage } from '../../pages/HomePage';

// A normal test, without AI
test('the home page opens', async ({ page }) => {
  const home = new HomePage(page);
  await home.open();
  expect(await home.title).not.toBe('');
});
