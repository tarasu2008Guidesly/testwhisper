import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { loadCases } from '../dist/cases/load';
import { runCase } from '../dist/cases/runner';
import { adviceFor, applyChange, closestName, likeness, planFor, replaceName, runFix } from '../dist/fix';
import { indexHtml, readRuns, recordRun } from '../dist/reports-index';
import TestwhisperReporter from '../dist/reporter';
import { startFakeAi } from './fake-ai';

const PRACTICE = path.join(__dirname, '../practice/form.html');
const quiet = async <T>(run: () => Promise<T> | T): Promise<T> => {
  const log = console.log;
  console.log = () => {};
  try {
    return await run();
  } finally {
    console.log = log;
  }
};

test('a name is matched only when one name on the page is clearly the same thing', () => {
  expect(likeness('Sign in', 'sign in')).toBe(1);
  expect(closestName('Sign in', ['Home', 'Sign in to your account', 'Contact'])?.name).toBe('Sign in to your account');
  expect(closestName('Add to cart', ['Add to basket', 'Checkout', 'Home'])?.name).toBe('Add to basket');
  // "Continue" and "Contact" are not the same button: nothing is changed
  expect(closestName('Continue', ['Contact', 'Home', 'About Us'])).toBeNull();
  // Two names equally close: a person chooses
  expect(closestName('Save', ['Save draft', 'Save and close'])).toBeNull();
  expect(replaceName('Click "Sign in"', 'Sign in', 'Log in')).toBe('Click "Log in"');
  expect(replaceName('Click the Sign in button', 'Sign in', 'Log in now')).toBe('Click the "Log in now" button');
});

test('checks are never changed: a failed check goes to the bug report', () => {
  const base = { page: '/', file: 'tests/cases/a.md', test: 'Case', steps: [], expected: [], count: 1, tests: ['Case'], elements: ['Welcome to Key Dives Islamorada', 'Home'] };
  const bug = planFor({ ...base, kind: 'possible-bug', step: 'Check that "Welcome" appears', reason: 'The text "Welcome" is not on the page.' } as any);
  expect(bug.change).toBeUndefined();
  expect(bug.todo?.kind).toBe('bug');
  // A check with no exact text: the hint says which text to name
  const vague = planFor({ ...base, kind: 'possible-bug', step: 'Check that the page shows real content', reason: 'not sure' } as any);
  expect(vague.change).toBeUndefined();
  expect(vague.todo?.hint).toContain('Check that "Welcome to Key Dives Islamorada" appears');
  // No clear match: the names on the page are listed for the person
  const unclear = planFor({ ...base, kind: 'needs-update', step: 'Click "Continue"', reason: 'not found', elements: ['Contact', 'Home'] } as any);
  expect(unclear.change).toBeUndefined();
  expect(unclear.todo?.hint).toContain('"Contact"');
  expect(adviceFor({ test: 't', file: 'a.spec.ts', line: 3, status: 'timedOut', error: 'Test timeout of 600000ms exceeded.' }).hint).toContain('--retry-gpu');
});

test('a fix changes the step only in its own test case, never a check, and keeps a backup', () => {
  const dir = test.info().outputPath('p');
  fs.mkdirSync(path.join(dir, 'tests/cases'), { recursive: true });
  const file = path.join(dir, 'tests/cases/a.md');
  const text = ['# First', '1. Open /', '2. Click "Sign in"', '3. Check that "Sign in" appears', '', '# Second', '- Click "Sign in"', ''].join('\r\n');
  fs.writeFileSync(file, text);
  const ok = applyChange(dir, { file: 'tests/cases/a.md', test: 'First', from: 'Click "Sign in"', to: 'Click "Log in"', why: '' }, path.join(dir, 'backup'));
  expect(ok).toBe(true);
  const after = fs.readFileSync(file, 'utf8');
  expect(after).toBe(['# First', '1. Open /', '2. Click "Log in"', '3. Check that "Sign in" appears', '', '# Second', '- Click "Sign in"', ''].join('\r\n'));
  expect(fs.readFileSync(path.join(dir, 'backup/tests/cases/a.md'), 'utf8')).toBe(text);
  // A step not in the file as written is left alone
  expect(applyChange(dir, { file: 'tests/cases/a.md', test: 'First', from: 'Click "Nope"', to: 'x', why: '' }, path.join(dir, 'backup'))).toBe(false);
});

test('fix: a renamed button is found on the page, the step fixed, and the run listed on the reports page', async ({ page }) => {
  const dir = test.info().outputPath('project');
  fs.mkdirSync(path.join(dir, 'tests/cases'), { recursive: true });
  fs.copyFileSync(PRACTICE, path.join(dir, 'form.html'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"p"}');
  for (const name of ['@playwright/test', 'testwhisper']) {
    fs.mkdirSync(path.join(dir, 'node_modules', name), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', name, 'package.json'), '{}');
  }
  const caseFile = path.join(dir, 'tests/cases/booking.md');
  fs.writeFileSync(caseFile, '---\nbaseURL: form.html\n---\n# Book a tour\nOpen the form\nClick "Continue to booking"\nCheck that "Thank you" appears\n');

  // The step fails: the button is called "Continue" now, and the AI gives up
  const ai = await startFakeAi([['finish', { passed: false, summary: 'There is no "Continue to booking" button' }]]);
  const info = test.info();
  const before = info.annotations.length;
  const error = await runCase(page, info, loadCases(caseFile)[0], {
    projectDir: dir,
    casesDir: path.join(dir, 'tests/cases'),
    stateDir: path.join(dir, '.testwhisper'),
    aiOptions: { apiURL: ai.url },
    step: <T>(_title: string, run: () => Promise<T>) => run(),
  }).then(() => null, (e: Error) => e);
  await ai.stop();
  expect(error?.message).toContain('Test needs an update');
  const annotations = info.annotations.splice(before);
  const problem = JSON.parse(annotations.find((a) => a.type === 'testwhisper-problem')!.description!);
  expect(problem.elements).toContain('Continue');

  // The reporter writes the run file and adds the run to reports/index.html
  const reporter = new TestwhisperReporter();
  reporter.onBegin({ configFile: path.join(dir, 'playwright.config.ts'), rootDir: dir, projects: [], reporter: [['html', { outputFolder: 'reports/playwright-report' }]] } as any);
  reporter.onTestEnd({ titlePath: () => ['', 'ai', 'booking.md', 'Book a tour'], retries: 0, annotations: [], location: { file: path.join(dir, 'tests/ai/cases.spec.ts'), line: 8 } } as any, { retry: 0, status: 'failed', annotations } as any);
  reporter.onTestEnd({ titlePath: () => ['', 'ui', 'home'], retries: 0, annotations: [], location: { file: path.join(dir, 'tests/ui/home.spec.ts'), line: 4 } } as any, { retry: 0, status: 'timedOut', annotations: [], errors: [{ message: 'Test timeout of 30000ms exceeded.' }] } as any);
  await quiet(() => reporter.onEnd());
  const run = JSON.parse(fs.readFileSync(path.join(dir, 'test-results/testwhisper-run.json'), 'utf8'));
  expect(run.counts).toEqual({ passed: 0, failed: 2, flaky: 0, skipped: 0 });
  expect(run.otherFailures[0]).toMatchObject({ file: 'tests/ui/home.spec.ts', status: 'timedOut' });

  // One round from the last results: the step is fixed, the check is not touched
  const code = await quiet(() => runFix(dir, ['--last', '--rounds', '1']));
  expect(code).toBe(1);
  const fixed = fs.readFileSync(caseFile, 'utf8');
  expect(fixed).toContain('Click "Continue"\n');
  expect(fixed).toContain('Check that "Thank you" appears');
  expect(fs.readdirSync(path.join(dir, 'reports/fix-backups'))).toHaveLength(1);
  const log = fs.readFileSync(path.join(dir, 'reports/testwhisper-fix.md'), 'utf8');
  expect(log).toContain('now: Click "Continue"');
  expect(log).toContain('--retry-gpu');

  // Both runs are on the reports page, newest first, with links that exist
  const runs = readRuns(dir);
  expect(runs.map((r) => r.kind)).toEqual(['fix', 'tests']);
  expect(runs[1].links.map((l) => l.label).slice(0, 2)).toEqual(['Playwright report', 'Review (what failed and why)']);
  expect(runs[1].links.map((l) => l.label)).not.toContain('Bugs for Jira');
  const html = fs.readFileSync(path.join(dir, 'reports/index.html'), 'utf8');
  expect(html).toContain('href="../test-results/testwhisper-review.md"');
  expect(html).toContain('href="playwright-report/index.html"');
  expect(html).toContain('Auto-fix');
  // Older projects do not ignore reports/: the folder ignores itself
  expect(fs.readFileSync(path.join(dir, 'reports/.gitignore'), 'utf8')).toContain('*');
});

test('the reports page escapes names and keeps the last 100 runs', () => {
  const dir = test.info().outputPath('r');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 105; i++) recordRun(dir, { kind: 'security', when: new Date().toISOString(), status: 'passed', command: 'secure', summary: `${i}`, links: [] });
  expect(readRuns(dir)).toHaveLength(100);
  const html = indexHtml([{ kind: 'tests', when: new Date().toISOString(), status: 'failed', command: '<script>x</script>', summary: 'a & b', links: [{ label: 'R', file: 'a b/index.html' }] }], 'p');
  expect(html).not.toContain('<script>x');
  expect(html).toContain('a &amp; b');
  expect(html).toContain('href="a%20b/index.html"');
  expect(html).toContain('Not run yet');
});
