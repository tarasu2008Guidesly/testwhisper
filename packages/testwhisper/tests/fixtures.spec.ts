import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, expect } from '../dist/index';
import { startFakeAi } from './fake-ai';

// What users really write: the fixtures of the package
const FORM = pathToFileURL(path.join(__dirname, '../practice/form.html')).href;
test.use({ aiOptions: { baseURL: FORM, allowFormSubmit: true } });
test.beforeEach(({ page }) => page.goto(FORM));

test('ai does the steps, and ai.extract reads a value', async ({ page, ai }) => {
  let fake = await startFakeAi([['typeText', { field: 'Full Name', text: 'Sam' }], ['clickElement', { label: 'Continue' }], ['finish', { passed: true, summary: 'ok' }]]);
  await ai('Fill in the form');
  await fake.stop();
  await expect(page.getByRole('status')).toContainText('Thank you, Sam');
  fake = await startFakeAi(['{"name":"Sam"}']);
  expect(await ai.extract('who is thanked', { name: 'string' })).toEqual({ name: 'Sam' });
  await fake.stop();
});

test('a failed instruction fails the test', async ({ ai }) => {
  const fake = await startFakeAi([['readPageText'], ['finish', { passed: false, summary: 'The price is wrong' }]]);
  await expect(ai('Check the price')).rejects.toThrow('The price is wrong');
  await fake.stop();
});

test('healClick clicks the renamed button and reports it', async ({ page, healClick }, testInfo) => {
  await page.getByLabel('Full Name').fill('Ana');
  const fake = await startFakeAi(['2']);
  await healClick(page.getByRole('button', { name: 'Next' }), { timeout: 300 });
  expect(fake.requests[0].messages[0].content).toContain('2. Continue');
  await fake.stop();
  await expect(page.getByRole('status')).toContainText('Thank you, Ana');
  expect(testInfo.annotations.map((a) => a.type)).toContain('healed');
});

test('healClick keeps the original error when nothing matches or the AI is down', async ({ page, healClick }) => {
  const lost = page.getByRole('button', { name: 'Next' });
  const fake = await startFakeAi(['0']);
  await expect(healClick(lost, { timeout: 300 })).rejects.toThrow(/Timeout/);
  await fake.stop();
  await expect(healClick(lost, { timeout: 300 })).rejects.toThrow(/Timeout/);
});
