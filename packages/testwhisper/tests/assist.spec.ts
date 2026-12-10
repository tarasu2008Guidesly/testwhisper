import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { test, expect } from '@playwright/test';
import { capturePages, finishLine, quickCase, quickSuggest, quickTitle, readVocabulary, writeSteps, type Vocabulary } from '../dist/cases/assist';
import { resolveConfig } from '../dist/config';
import { startFakeAi } from './fake-ai';

const CLI = path.join(__dirname, '../dist/cli.js');
const run = promisify(execFile);

/** A project with one test case file and one saved step, like after a first run */
function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'assist-'));
  fs.writeFileSync(path.join(dir, 'ai.config.json'), JSON.stringify({ baseURL: 'https://shop.example.com', secrets: ['TEST_PASSWORD'] }));
  fs.mkdirSync(path.join(dir, 'tests/cases'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tests/cases/login.md'), '# Log in\n1. Open /login\n2. Type "demo" in Username\n3. Type the secret TEST_PASSWORD in Password\n4. Click "Sign in"\nExpected: "Welcome, demo" appears\n');
  fs.mkdirSync(path.join(dir, '.testwhisper'));
  fs.writeFileSync(
    path.join(dir, '.testwhisper/search-abc.json'),
    JSON.stringify({ instruction: 'Search', steps: [{ tool: 'clickElement', args: { label: 'Search' }, target: { role: 'button', name: 'Search' } }, { tool: 'typeText', args: { field: 'Search', text: 'x' }, target: { label: 'Search products' } }] }),
  );
  return dir;
}
const context = (dir: string) => ({ config: resolveConfig({ baseURL: 'https://shop.example.com', secrets: ['TEST_PASSWORD'] }), projectDir: dir });

test('the real names come from the test cases and from steps that passed', () => {
  const vocabulary = readVocabulary(project());
  expect(vocabulary.pages).toContain('/login');
  expect(vocabulary.buttons).toEqual(expect.arrayContaining(['Search', 'Sign in']));
  expect(vocabulary.fields).toEqual(expect.arrayContaining(['Search products', 'Username', 'Password']));
  expect(vocabulary.texts).toContain('Welcome, demo');
});

test.describe('instant suggestions, with no AI', () => {
  const vocabulary: Vocabulary = { pages: ['/login', '/cart'], buttons: ['Sign in', 'Search'], links: ['Help'], fields: ['Email', 'Password'], dropdowns: ['Country'], checks: ['I agree'], texts: ['Welcome, Sam'], titles: ['Log in with a locked account'] };
  const at = (lines: string[]) => quickSuggest(lines.join('\n'), lines.length, vocabulary);

  test('the first step opens a page', () => {
    expect(at(['# Log in', ''])).toBe('1. Open /login');
    expect(at(['# Log in', '1. Open /c'])).toBe('1. Open /cart');
  });
  test('Click becomes a real button, Type a real field with test data, a password a secret', () => {
    expect(at(['# Log in', '1. Open /login', '2. Click'])).toBe('2. Click "Sign in"');
    expect(at(['# Log in', '1. Open /login', '2. Click "Se'])).toBe('2. Click "Search"');
    expect(at(['# Log in', '1. Open /login', '2. Type'])).toBe('2. Type "sam.lee@example.com" in Email');
    expect(at(['# Log in', '1. Open /login', '2. Type "sam@x.com" in Email', '3. Type'])).toBe('3. Type the secret TEST_PASSWORD in Password');
    expect(at(['# Log in', '1. Open /login', '2. Type "a" in P'])).toBe('2. Type "a" in Password');
  });
  test('Choose uses a dropdown, Tick a checkbox: never a text field', () => {
    expect(at(['# Sign up', '1. Open /signup', '2. Choose'])).toBe('2. Choose "option" in Country');
    expect(at(['# Sign up', '1. Open /signup', '2. Tick'])).toBe('2. Tick "I agree"');
  });
  test('after typing comes the button, after the button the check', () => {
    expect(at(['# Log in', '1. Open /login', '2. Type "a" in Email', ''])).toBe('3. Click "Sign in"');
    expect(at(['# Log in', '1. Open /login', '2. Click "Sign in"', ''])).toBe('Expected: "Welcome, Sam" appears');
  });
  test('a title gets its usual ending, or the title already written that starts the same', () => {
    expect(at(['# Book a boat trip'])).toBe('# Book a boat trip with valid details');
    expect(at(['# Search for shoes'])).toBe('');
    expect(at(['# Search shoes'])).toBe('# Search shoes and see the results');
    expect(at(['## Log in with a l'])).toBe('## Log in with a locked account');
    expect(quickTitle('# Delete a booking')).toBe('# Delete a booking and check it is gone');
    expect(quickTitle('# Book a trip with no name')).toBe('');
  });
  test('a whole test case at once: the page, its fields with test data, its button, the result', () => {
    expect(quickCase('Log in', vocabulary)).toEqual(['1. Open /login', '2. Type "sam.lee@example.com" in Email', '3. Type the secret TEST_PASSWORD in Password', '4. Click "Sign in"', 'Expected: a success message appears']);
    // The button that finishes the form, not the first one; a message field gets a sentence
    expect(quickCase('Book a boat trip', { ...vocabulary, pages: ['practice/form.html'], buttons: ['More', 'Continue'], fields: ['Message'] })).toEqual(['1. Open practice/form.html', '2. Type "This is a test message" in Message', '3. Click "Continue"', 'Expected: a success message appears']);
    // Wrong input: the first field is left empty and an error is expected
    expect(quickCase('Log in with an empty email', vocabulary)).toEqual(['1. Open /login', '2. Type the secret TEST_PASSWORD in Password', '3. Click "Sign in"', 'Expected: an error message appears']);
  });
  test('nothing for short titles, words it does not know, or outside a test case', () => {
    expect(at(['# Lo'])).toBe('');
    expect(at(['# Checkout'])).toBe('');
    expect(at(['# Log in', '1. Scroll'])).toBe('');
    expect(at(['no heading', 'Click'])).toBe('');
  });
});

test('the AI finishes a half-typed title or step, with the real names', async () => {
  const dir = project();
  const ai = await startFakeAi(['Load the home page and check the logo is visible', '2. Click "Sign in" on the top bar', 'Something else entirely']);
  try {
    expect(await finishLine(context(dir), '# Load the home page', 1)).toBe('# Load the home page and check the logo is visible');
    expect(ai.requests[0].messages[1].content).toContain('Buttons:');
    expect(ai.requests[0].messages[1].content).toContain('"Sign in"');
    expect(await finishLine(context(dir), '# Log in\n1. Open /login\n2. Click "Sign in"', 3)).toBe('2. Click "Sign in" on the top bar');
    // A reply that does not start with what was typed is not used
    expect(await finishLine(context(dir), '# Load the home page', 1)).toBe('');
  } finally {
    await ai.stop();
  }
});

test('a title alone gets all its steps, numbered, in the style of the file', async () => {
  const dir = project();
  const ai = await startFakeAi(['1. Open /login\n2. Type "demo" in Username\n3. Type "wrong" in Password\nClick "Sign in"\nExpected: "Wrong password" appears']);
  try {
    const text = fs.readFileSync(path.join(dir, 'tests/cases/login.md'), 'utf8') + '\n# Log in with a wrong password\n';
    const line = text.split('\n').indexOf('# Log in with a wrong password') + 1;
    expect(await writeSteps(context(dir), text, line)).toEqual(['1. Open /login', '2. Type "demo" in Username', '3. Type "wrong" in Password', '4. Click "Sign in"', 'Expected: "Wrong password" appears']);
    const prompt = ai.requests[0].messages[1].content;
    expect(prompt).toContain('# Log in\n1. Open /login'); // the other test case as an example
    expect(prompt).toContain('Fields to type in:');
    // A test case that has steps is left alone
    expect(await writeSteps(context(dir), text, 1)).toEqual([]);
  } finally {
    await ai.stop();
  }
});

test('the cases command: next --quick answers instantly, steps --write fills the file', async () => {
  const dir = project();
  const quick = execFile('node', [CLI, 'cases', 'next', '--stdin', '--json', '--quick', '--line', '3'], { cwd: dir });
  quick.stdin!.end('# Search\n1. Open /\n2. Click');
  const out = await new Promise<string>((resolve) => {
    let text = '';
    quick.stdout!.on('data', (chunk) => (text += chunk));
    quick.on('close', () => resolve(text));
  });
  expect(JSON.parse(out)).toEqual({ line: 3, text: '2. Click "Search"', source: 'quick' });

  // steps --quick: a whole test case at once, with no AI
  const instant = execFile('node', [CLI, 'cases', 'steps', '--stdin', '--json', '--quick', '--line', '2'], { cwd: dir });
  instant.stdin!.end('# Search shoes\r\n\r\n');
  const outSteps = await new Promise<string>((resolve) => {
    let text = '';
    instant.stdout!.on('data', (chunk) => (text += chunk));
    instant.on('close', () => resolve(text));
  });
  const answer = JSON.parse(outSteps);
  expect(answer.source).toBe('quick');
  expect(answer.steps[0]).toBe('1. Open /login');
  expect(answer.steps.at(-1)).toBe('Expected: a success message appears');

  const ai = await startFakeAi(['1. Open /cart\nExpected: "Your cart is empty" appears']);
  try {
    const file = path.join(dir, 'tests/cases/cart.md');
    fs.writeFileSync(file, '# Empty cart\n\n# Other\n1. Open /\n');
    await run('node', [CLI, 'cases', 'steps', 'tests/cases/cart.md', '--line', '1', '--write'], { cwd: dir });
    expect(fs.readFileSync(file, 'utf8')).toBe('# Empty cart\n1. Open /cart\nExpected: "Your cart is empty" appears\n\n# Other\n1. Open /\n');
  } finally {
    await ai.stop();
  }
});

test('page: learns the names of a page once, and suggestions use them', async () => {
  const dir = project();
  const form = path.join(__dirname, '../practice/form.html');
  const config = resolveConfig({ baseURL: pathToFileURL(form).href });
  const pages = await capturePages({ config, projectDir: dir }, [pathToFileURL(form).href]);
  const found = pages['form.html'];
  expect(found.buttons).toContain('Continue');
  expect(found.fields).toContain('Full Name');
  expect(found.fields).not.toContain('Expert');
  expect(found.dropdowns).toEqual(['Trip']);
  expect(found.checks).toEqual(expect.arrayContaining(['Expert', 'I need a guide']));
  // A file of the project works by its path too, even when baseURL is a website
  fs.copyFileSync(form, path.join(dir, 'form.html'));
  const web = await capturePages({ config: resolveConfig({ baseURL: 'https://shop.example.com' }), projectDir: dir }, ['form.html']);
  expect(web['form.html'].buttons).toContain('Continue');
  expect(readVocabulary(dir).buttons).toContain('Continue');
});
