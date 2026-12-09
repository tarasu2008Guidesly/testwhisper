import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test, expect, type Page } from '@playwright/test';
import { findCaseFiles, loadCases, type TestCase } from '../dist/cases/load';
import { exactText, openTarget, runCase } from '../dist/cases/runner';
import { locatorCode } from '../dist/cases/codegen';
import { findHeal, readHeals, writeHeals } from '../dist/heals';
import { notesFor } from '../dist/knowledge';
import { resolveConfig } from '../dist/config';
import TestwhisperReporter from '../dist/reporter';
import { startFakeAi, type FakeReply } from './fake-ai';

const FILES = path.join(__dirname, 'case-files');
const PRACTICE = path.join(__dirname, '../practice/form.html');
const casesIn = (name: string) => loadCases(path.join(FILES, name)).map(({ title, steps }) => ({ title, steps }));

test.describe('every test case format', () => {
  test('finds the files and skips README and _ files', () => {
    fs.writeFileSync(path.join(FILES, 'README.md'), '# Not a test');
    try {
      expect(findCaseFiles(FILES).map((f) => path.basename(f)).sort()).toEqual(['cart.feature', 'jira-export.csv', 'login.md', 'smoke.txt', 'testrail.tsv', 'xray.xlsx', 'zephyr.json']);
    } finally {
      fs.rmSync(path.join(FILES, 'README.md'));
    }
  });

  test('markdown: headings, numbered steps, Expected and settings', () => {
    const [first, second] = loadCases(path.join(FILES, 'login.md'));
    expect(first.title).toBe('Log in with a good password');
    expect(first.steps).toEqual(['Open /login', 'Type "demo" in Username', 'Type the secret TEST_PASSWORD in Password', 'Click "Sign in"', 'Check that "Welcome, demo" appears']);
    expect(first.settings).toEqual({ baseURL: 'https://shop.example.com', allowFormSubmit: true });
    expect(second.title).toBe('Wrong password shows an error @negative');
  });

  test('text: "Test case:" and "TC-02:" start a test', () => {
    expect(casesIn('smoke.txt')).toEqual([
      { title: 'Home page opens', steps: ['Open the home page', 'Check that "Shop" appears'] },
      { title: 'Search finds a product', steps: ['Open the home page', 'Type "lamp" in Search and press Enter', 'Check that "Desk lamp" is shown'] },
    ]);
  });

  test('Gherkin: Background, tags and Scenario Outline', () => {
    const cases = casesIn('cart.feature');
    expect(cases.map((c) => c.title)).toEqual(['Add one item @cart', 'Add 2 items @cart', 'Add 3 items @cart']);
    expect(cases[2].steps).toEqual(['I open /shop', 'I set the quantity to 3', 'I click "Add to cart"', 'Then the cart shows "3 items"']);
  });

  test('Jira CSV, TestRail TSV, Xray Excel and Zephyr JSON: one row per step', () => {
    expect(casesIn('jira-export.csv')[1]).toEqual({ title: '[QA-2] Change name', steps: ['Open /account', 'Type "Sam" in Name', 'Click Save', 'Check that "Saved" appears'] });
    expect(casesIn('testrail.tsv')).toEqual([{ title: '[TC-9] Help page', steps: ['Open /help', 'Click "Contact"', 'Check that "Email us" appears'] }]);
    expect(casesIn('xray.xlsx')).toEqual([
      { title: '[TC-1] Contact form', steps: ['Open /contact', 'Type "Sam" in Name', 'Click Send', 'Check that "Thanks, Sam" appears'] },
      { title: '[TC-2] Empty form', steps: ['Open /contact', 'Click Send', 'Check that "Name is required" appears'] },
    ]);
    expect(casesIn('zephyr.json')).toEqual([{ title: '[Z-1] Footer links @smoke', steps: ['Open /', 'Click "About"', 'Check that "About us" appears'] }]);
  });

  test('a table without a steps column says what is missing', () => {
    const file = test.info().outputPath('bad.csv');
    fs.writeFileSync(file, 'Name,Owner\nLogin,Sam\n');
    expect(() => loadCases(file)).toThrow(/Steps/);
  });
});

test('which lines need no AI', () => {
  expect(openTarget('Open /login', 'https://shop.example.com/app')).toBe('https://shop.example.com/login');
  expect(openTarget('Given I am on the home page', 'https://shop.example.com/')).toBe('https://shop.example.com/');
  expect(openTarget('Open the Orders menu', 'https://shop.example.com/')).toBeNull();
  expect(exactText('Check that "Welcome" appears')).toBe('Welcome');
  expect(exactText('Then the cart shows "1 item"')).toBe('1 item');
  expect(exactText('Click "Save"')).toBeNull();
  expect(exactText('Check that "A" and "B" appear')).toBeNull();
});

test('generated code uses the most stable locator', () => {
  expect(locatorCode({ testId: 'save', role: 'button', name: 'Save' }, {})).toBe('page.getByTestId("save")');
  expect(locatorCode({ role: 'button', name: 'Save' }, {})).toBe('page.getByRole("button", { name: "Save", exact: true })');
  expect(locatorCode({ role: 'textbox', label: 'Email' }, {})).toBe('page.getByLabel("Email", { exact: true })');
  expect(locatorCode({ role: 'textbox', label: 'Email *' }, {})).toBe('page.getByLabel("Email")');
  expect(locatorCode(undefined, { label: 'Email' })).toBe('page.getByLabel("Email")');
});

/** A small project: the practice form and one test case file */
function project(caseText: string) {
  const dir = test.info().outputPath('project');
  fs.mkdirSync(path.join(dir, 'tests/cases'), { recursive: true });
  fs.copyFileSync(PRACTICE, path.join(dir, 'form.html'));
  const file = path.join(dir, 'tests/cases/booking.md');
  fs.writeFileSync(file, caseText);
  return { dir, file, cases: loadCases(file) };
}

const BOOKING = `---
baseURL: form.html
allowFormSubmit: true
---
# Book a tour
Open the form
Type "Sam Lee" in Full Name
Click Continue
Check that "Thank you, Sam Lee" appears
`;

async function runWithAi(page: Page, dir: string, testCase: TestCase, replies: FakeReply[], aiOptions = {}) {
  const ai = await startFakeAi(replies);
  const info = test.info();
  const before = info.annotations.length;
  try {
    await runCase(page, info, testCase, {
      projectDir: dir,
      casesDir: path.join(dir, 'tests/cases'),
      stateDir: path.join(dir, '.testwhisper'),
      aiOptions: { apiURL: ai.url, ...aiOptions },
      step: (_title, run) => run(),
    });
    return { requests: ai.requests, annotations: info.annotations.splice(before) };
  } catch (error) {
    info.annotations.splice(before);
    throw Object.assign(error as Error, { requests: ai.requests });
  } finally {
    await ai.stop();
  }
}

const DONE: FakeReply = ['finish', { passed: true, summary: 'done' }];
const AI_DOWN: FakeReply = { status: 500, body: { error: 'down' } };

test('a test case runs, writes Playwright code, and then runs without AI', async ({ page }) => {
  const { dir, cases } = project(BOOKING);
  const first = await runWithAi(page, dir, cases[0], [['typeText', { field: 'Full Name', text: 'Sam Lee' }], DONE, ['clickElement', { label: 'Continue' }], DONE]);
  // Only the two middle lines needed the AI: "Open" and the exact check are done directly
  expect(first.requests).toHaveLength(4);

  const generated = path.join(dir, 'generated/booking/book-a-tour.spec.ts');
  const code = fs.readFileSync(generated, 'utf8');
  expect(code).toContain('await page.getByLabel("Full Name").fill("Sam Lee");');
  expect(code).toContain('await page.getByRole("button", { name: "Continue", exact: true }).click();');
  expect(code).toContain('await expect(page.getByText("Thank you, Sam Lee").first()).toBeVisible();');

  // The generated code really works
  const body = code.slice(code.indexOf('async ({ page }) => {') + 21, code.lastIndexOf('});'));
  await page.goto('about:blank');
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
  await new AsyncFunction('page', 'expect', 'path', 'pathToFileURL', '__dirname', body)(page, expect, path, pathToFileURL, path.dirname(generated));
  // No path of this computer is written in the code
  expect(code).not.toContain('file://');

  // The second run needs no AI at all, even with the AI down
  await page.goto('about:blank');
  const second = await runWithAi(page, dir, cases[0], [AI_DOWN]);
  expect(second.requests).toHaveLength(0);
});

test('a renamed button is fixed once, then other tests reuse the fix without AI', async ({ page }) => {
  const { dir, cases } = project(BOOKING);
  const second: TestCase = { ...cases[0], title: 'Book for a friend', steps: ['Open the form', 'Type "Ana Diaz" in Full Name', 'Click Continue'] };
  const ask = (name: string): FakeReply[] => [['typeText', { field: 'Full Name', text: name }], DONE, ['clickElement', { label: 'Continue' }], DONE];
  await runWithAi(page, dir, cases[0], ask('Sam Lee'));
  await page.goto('about:blank');
  await runWithAi(page, dir, second, ask('Ana Diaz'));

  // The developers rename the button
  const form = path.join(dir, 'form.html');
  fs.writeFileSync(form, fs.readFileSync(form, 'utf8').replace('<button>Continue</button>', '<button>Next step</button>'));
  await page.goto('about:blank');
  const healed = await runWithAi(page, dir, cases[0], [['clickElement', { label: 'Next step' }], DONE]);
  expect(healed.annotations.map((a) => a.type)).toContain('testwhisper-heal');
  const [heal] = readHeals(path.join(dir, '.testwhisper'));
  expect(heal).toMatchObject({ tool: 'clickElement', from: { label: 'Continue' }, status: 'new' });
  expect(heal.to.label).toBe('Next step');
  expect(fs.readFileSync(path.join(dir, 'generated/booking/book-a-tour.spec.ts'), 'utf8')).toContain('name: "Next step"');

  // The other test has the same broken step: it uses the known fix, with the AI down
  await page.goto('about:blank');
  const reuse = await runWithAi(page, dir, second, [AI_DOWN]);
  expect(reuse.requests).toHaveLength(0);
  await expect(page.getByRole('status')).toContainText('Thank you, Ana Diaz');
  expect(readHeals(path.join(dir, '.testwhisper'))[0].used).toBe(1);

  // A rejected fix is not used again: the AI is asked instead
  writeHeals(path.join(dir, '.testwhisper'), readHeals(path.join(dir, '.testwhisper')).map((h) => ({ ...h, status: 'rejected' as const })));
  expect(findHeal(path.join(dir, '.testwhisper'), `file://${form}`, 'clickElement', { label: 'Continue' })).toBeUndefined();
});

test('failures say if it is a bug, a change, a guardrail or the AI', async ({ page }) => {
  const kind = async (text: string, replies: FakeReply[]) => {
    const { dir, cases } = project(`---\nbaseURL: form.html\n---\n# Case\n${text}\n`);
    await page.goto('about:blank');
    const error = await runWithAi(page, dir, cases[0], replies).then(() => null, (e: Error) => e);
    return error?.message.split('\n')[0];
  };
  expect(await kind('Open the form\nCheck that "Welcome back" appears', [])).toBe('🐞 Possible bug');
  expect(await kind('Open https://evil.example.com', [])).toBe('🛡️ Blocked by a guardrail');
  // The file does not allow sending forms
  expect(await kind('Open the form\nClick Continue', [['clickElement', { label: 'Continue' }]])).toBe('🛡️ Blocked by a guardrail');
  expect(await kind('Open the form\nClick the Orders tab', [['finish', { passed: false, summary: 'There is no Orders tab' }]])).toBe('🔧 Test needs an update');
  expect(await kind('Open the form\nVerify the price is shown', [['finish', { passed: false, summary: 'No price' }]])).toBe('🐞 Possible bug');
  expect(await kind('Open the form\nType "Sam" in Full Name', [AI_DOWN])).toBe('🤖 AI problem');
});

test('a stronger model takes over the same conversation when the first one gives up', async ({ page }) => {
  const { dir, cases } = project(BOOKING);
  const run = await runWithAi(page, dir, { ...cases[0], steps: ['Open the form', 'Type "Sam Lee" in Full Name'] }, [
    ['finish', { passed: false, summary: 'I cannot find it' }],
    ['typeText', { field: 'Full Name', text: 'Sam Lee' }],
    DONE,
  ], { fallbackModel: { model: 'big-model' } });
  expect(run.requests.map((r) => r.model)).toEqual(['llama3.2:3b', 'big-model', 'big-model']);
  // The stronger model sees what was tried before
  expect(JSON.stringify(run.requests[1].messages)).toContain('I cannot find it');
  await expect(page.getByLabel('Full Name')).toHaveValue('Sam Lee');
});

test('notes in the knowledge folder are given to the AI (RAG)', async ({ page }) => {
  const { dir, cases } = project(BOOKING);
  fs.mkdirSync(path.join(dir, 'knowledge'));
  fs.writeFileSync(path.join(dir, 'knowledge/app.md'), '# Our app\n\nThe Full Name field must be first name and last name.\n\nPayments use the Stripe test card.\n');
  fs.writeFileSync(path.join(dir, 'knowledge/README.md'), 'Full Name: this file is skipped');
  const config = resolveConfig({ baseURL: 'https://shop.example.com' });
  const notes = await notesFor('Type "Sam Lee" in Full Name', dir, config, path.join(dir, '.testwhisper'));
  expect(notes).toContain('first name and last name');
  expect(notes).not.toContain('skipped');
  expect(notes).not.toContain('Stripe');

  const run = await runWithAi(page, dir, cases[0], [['typeText', { field: 'Full Name', text: 'Sam Lee' }], DONE, ['clickElement', { label: 'Continue' }], DONE]);
  expect(run.requests[0].messages[0].content).toContain('first name and last name');
});

test('the reporter groups 3 failures from one cause into one line', () => {
  const dir = test.info().outputPath('report');
  const reporter = new TestwhisperReporter();
  reporter.onBegin({ configFile: path.join(dir, 'playwright.config.ts'), rootDir: dir, projects: [] } as any);
  const problem = { kind: 'needs-update', step: 'Click Continue', page: '/form', reason: 'No Continue button', file: 'tests/cases/a.md', test: 'x' };
  for (const name of ['one', 'two', 'three']) {
    reporter.onTestEnd(
      { titlePath: () => ['', 'ai', name], retries: 0, annotations: [{ type: 'testwhisper-problem', description: JSON.stringify(problem) }] } as any,
      { retry: 0, status: 'failed', annotations: [] } as any,
    );
  }
  const log = console.log;
  console.log = () => {};
  try {
    reporter.onEnd();
  } finally {
    console.log = log;
  }
  const review = fs.readFileSync(path.join(dir, 'test-results/testwhisper-review.md'), 'utf8');
  expect(review).toContain('**Click Continue** on `/form` (3 failures)');
  expect(review).toContain('Tests: one; two; three');
});
