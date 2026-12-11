// @ts-check
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, expect } from 'testwhisper';

// A form on your own computer, so you can try the AI without any website
const FORM = pathToFileURL(path.join(__dirname, '../../examples/practice-form.html')).href;
test.use({ aiOptions: { baseURL: FORM, allowFormSubmit: true } });

test('the AI fills in a form', async ({ page, ai }) => {
  await page.goto(FORM);

  // The AI does the steps...
  await ai(`Type "Sam Lee" in Full Name.
    Choose "City tour" in Trip.
    Tick "I need a guide".
    Click Continue, then check that "Thank you, Sam Lee" appears.`);

  // ...and normal code decides if the result is right
  await expect(page.getByRole('status')).toHaveText('Thank you, Sam Lee! Trip: City tour');
});
