// @ts-check
import { test, expect } from 'testwhisper';

// Change this into a test for your own website
test('the home page shows content', async ({ page, ai }) => {
  await page.goto('/');
  await ai('Read the page and check that it shows real content, not an error message.');
  await expect(page.locator('body')).not.toBeEmpty();
});

// More you can do:
//   const { price } = await ai.extract('the total price', { price: 'number' });   read a value, then expect(price).toBe(20)
//   const names = await ai.observe('buttons that save something');                list matching buttons and links
//   test('...', async ({ page, healClick }) => { await healClick(page.getByRole('link', { name: 'Pricing' })); });
//                                                                                 click, and let the AI help if it was renamed
