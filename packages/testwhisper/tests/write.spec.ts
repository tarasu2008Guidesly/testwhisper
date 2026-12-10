import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { test, expect } from '@playwright/test';
import { fromText } from '../dist/cases/load';
import { cleanReply, completeCases, lintCases, suggestNext, writeCases } from '../dist/cases/write';
import { resolveConfig } from '../dist/config';
import { startFakeAi } from './fake-ai';

const CLI = path.join(__dirname, '../dist/cli.js');
const SNIPPETS = path.join(__dirname, '../../create-testwhisper/templates/shared/.vscode/testcases.code-snippets');
const run = promisify(execFile);
const tempProject = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'write-'));
  fs.writeFileSync(path.join(dir, 'ai.config.json'), JSON.stringify({ baseURL: 'https://shop.example.com', secrets: ['TEST_PASSWORD'] }));
  return dir;
};
const context = () => ({ config: resolveConfig({ baseURL: 'https://shop.example.com', secrets: ['TEST_PASSWORD'] }), projectDir: tempProject() });
const rules = (text: string) => lintCases(text).map(({ line, rule }) => `${line} ${rule}`);

test.describe('test case rules (no AI)', () => {
  test('a good file has no errors or warnings', () => {
    const issues = lintCases(fs.readFileSync(path.join(__dirname, 'case-files/login.md'), 'utf8'));
    expect(issues.filter((issue) => issue.level !== 'tip')).toEqual([]);
  });

  test('each rule points to its line', () => {
    const text = [
      '# Log in', //                               1
      '1. Open /login', //                         2
      '2. Type "hunter2" in Password', //          3 password-in-text (a warning: fine in a negative test)
      '3. Click the blue button', //               4 vague-target
      'Expected: login works fine', //             5 vague-check
      '', //                                       6
      '# Sign up', //                              7 no-steps
      '', //                                       8
      '# Search', //                               9 no-check
      '- Type a product name in Search', //       10 no-test-data
      '- Open /shop, click "Lamps", type "desk" in Search and press Enter', // 11 many-actions
      '# log in @smoke', //                       12 duplicate-title
      'Check that "Hi" appears', //               13
    ].join('\n');
    expect(rules(text)).toEqual([
      '1 no-negative',
      '1 no-boundary',
      '3 password-in-text',
      '4 vague-target',
      '5 vague-check',
      '7 no-steps',
      '9 no-check',
      '10 no-test-data',
      '11 many-actions',
      '12 duplicate-title',
    ]);
  });

  test('quoted text is exact, secrets and front matter are fine', () => {
    const text = ['---', 'baseURL: https://shop.example.com', '---', '# Wrong password @negative', 'Open /login', 'Type the secret TEST_PASSWORD in Password', 'Click "Sign in"', 'Check that "Login works" appears'].join('\n');
    expect(rules(text)).toEqual([]);
    expect(rules('just some notes')).toEqual(['1 no-cases']);
  });
});

test('the reply is cleaned to test cases only', () => {
  expect(cleanReply('<think>hmm</think>Sure! Here they are:\n```markdown\n# A\n1. Open /\n```\nHope it helps')).toBe('# A\n1. Open /\nHope it helps\n');
  expect(cleanReply('No test cases, sorry')).toBe('');
});

test('new test cases from acceptance criteria', async () => {
  const ai = await startFakeAi(['Here you go:\n```md\n# Reset password by email\n1. Open /forgot\n2. Type "sam@example.com" in Email\n3. Click "Send link"\nExpected: "Check your inbox" appears\n\n# Unknown email @negative\n1. Open /forgot\n2. Type "nobody@example.com" in Email\n3. Click "Send link"\nExpected: "No account with this email" appears\n```']);
  try {
    const text = await writeCases(context(), 'Users can reset their password by email.', { count: 2 });
    expect(fromText(text, 'x.md').map((c) => c.title)).toEqual(['Reset password by email', 'Unknown email @negative']);
    const [system, user] = ai.requests[0].messages;
    expect(system.content).toContain('Type the secret TEST_PASSWORD in Password');
    expect(system.content).toContain('https://shop.example.com');
    expect(user.content).toContain('Users can reset their password by email.');
    expect(user.content).toContain('about 2 test cases');
    expect(ai.requests[0].tools).toBeUndefined();
  } finally {
    await ai.stop();
  }
});

test('a reply without test cases is an error, not an empty file', async () => {
  const ai = await startFakeAi(['I cannot help with that.']);
  try {
    await expect(writeCases(context(), 'Anything')).rejects.toThrow(/did not write any test case/);
  } finally {
    await ai.stop();
  }
});

test('complete: fills empty cases in place, adds only new ones, never changes existing steps', async () => {
  const file = ['# Log in', '1. Open /login', 'Check that "Welcome" appears', '', '# Empty password shows an error', '', '# Log out', '1. Click "Log out"', 'Check that "Bye" appears', ''].join('\n');
  const reply = [
    '# Empty password shows an error @negative', // same title with a tag: fills the empty case
    '1. Open /login',
    '2. Click "Sign in"',
    'Expected: "Password is required" appears',
    '# log in', // already there: dropped
    '1. Open /login',
    '# Password with 64 characters @boundary',
    '1. Open /login',
    '2. Type "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" in Password',
    'Check that "Welcome" appears',
  ].join('\n');
  const ai = await startFakeAi([reply]);
  try {
    const result = await completeCases(context(), file);
    expect(result.filled).toEqual(['Empty password shows an error']);
    expect(result.added).toEqual(['Password with 64 characters @boundary']);
    const lines = result.text.split('\n');
    expect(lines.slice(0, 9)).toEqual(['# Log in', '1. Open /login', 'Check that "Welcome" appears', '', '# Empty password shows an error', '1. Open /login', '2. Click "Sign in"', 'Check that "Password is required" appears', '']);
    expect(result.text).toContain('# Log out\n1. Click "Log out"\nCheck that "Bye" appears\n');
    expect(result.text).toContain('<!-- Suggested by testwhisper: review it, then delete this line -->\n# Password with 64 characters @boundary\n1. Open /login');
    expect(fromText(result.text, 'x.md').map((c) => c.title)).toEqual(['Log in', 'Empty password shows an error', 'Log out', 'Password with 64 characters @boundary']);
    expect(ai.requests[0].messages[1].content).toContain('"Empty password shows an error"');
  } finally {
    await ai.stop();
  }
});

test('next line: keeps the numbering, and suggests nothing when the reply is not a step', async () => {
  const text = ['# Log out', '1. Open /account', '2. Click "Log out"', '', '# Other'].join('\n');
  const ai = await startFakeAi(['1. Check that "You are logged out" appears', '3. Click "Yes"', '# A new test']);
  try {
    expect(await suggestNext(context(), text, 4)).toBe('Check that "You are logged out" appears');
    expect(await suggestNext(context(), text, 4)).toBe('3. Click "Yes"');
    expect(await suggestNext(context(), text, 4)).toBe('');
    expect(ai.requests[0].messages[1].content).toContain('2. Click "Log out"');
    expect(ai.requests[0].messages[1].content).not.toContain('# Other');
    expect(await suggestNext(context(), 'no heading yet', 1)).toBe('');
  } finally {
    await ai.stop();
  }
});

test.describe('the cases command', () => {
  test('lint: exit code 1 only for errors, or warnings with --strict', async () => {
    const dir = tempProject();
    fs.mkdirSync(path.join(dir, 'tests/cases/_examples'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tests/cases/ok.md'), '# Search @negative\nOpen /\nType "lamp" in Search\nCheck that "Desk lamp" appears\n');
    fs.writeFileSync(path.join(dir, 'tests/cases/_examples/bad.md'), '# Skipped\n');
    const ok = await run('node', [CLI, 'cases', 'lint'], { cwd: dir });
    expect(ok.stdout).toContain('1 file(s): 0 error(s), 0 warning(s)');

    fs.writeFileSync(path.join(dir, 'tests/cases/weak.md'), '# Weak @negative\nOpen /\nClick "Go"\n');
    expect((await run('node', [CLI, 'cases', 'lint'], { cwd: dir })).stdout).toContain('0 error(s), 1 warning(s)');
    await expect(run('node', [CLI, 'cases', 'lint', '--strict'], { cwd: dir })).rejects.toMatchObject({ code: 1 });
    fs.writeFileSync(path.join(dir, 'tests/cases/broken.md'), '# No steps\n');
    await expect(run('node', [CLI, 'cases', 'lint'], { cwd: dir })).rejects.toMatchObject({ code: 1 });
  });

  test('next reads unsaved text from stdin and answers in JSON, for editors', async () => {
    const dir = tempProject();
    const ai = await startFakeAi(['2. Click "Sign in"']);
    try {
      const child = execFile('node', [CLI, 'cases', 'next', '--stdin', '--line', '3', '--json'], { cwd: dir });
      child.stdin!.end('# Log in\n1. Open /login\n\n');
      const stdout = await new Promise<string>((resolve, reject) => {
        let out = '';
        child.stdout!.on('data', (chunk) => (out += chunk));
        child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`exit ${code}`))));
      });
      expect(JSON.parse(stdout)).toEqual({ line: 3, text: '2. Click "Sign in"', source: 'ai' });
      expect(ai.requests[0].messages[1].content).toContain('1. Open /login');
    } finally {
      await ai.stop();
    }
  });

  test('new writes the file and never overwrites one', async () => {
    const dir = tempProject();
    fs.writeFileSync(path.join(dir, 'ticket.txt'), 'AC1: A user can add a lamp to the cart.');
    const ai = await startFakeAi(['# Add a lamp\n1. Open /shop\n2. Click "Add to cart"\nExpected: "1 item" appears']);
    try {
      const { stdout } = await run('node', [CLI, 'cases', 'new', 'cart', '--from', 'ticket.txt'], { cwd: dir, env: { ...process.env } });
      expect(stdout).toContain(path.join('tests', 'cases', 'cart.md'));
      const written = fs.readFileSync(path.join(dir, 'tests/cases/cart.md'), 'utf8');
      expect(written).toContain('# Add a lamp');
      expect(fromText(written, 'cart.md')[0].steps).toEqual(['Open /shop', 'Click "Add to cart"', 'Check that "1 item" appears']);
      await expect(run('node', [CLI, 'cases', 'new', 'cart', '--ac', 'x'], { cwd: dir })).rejects.toMatchObject({ stderr: expect.stringContaining('already exists') });
    } finally {
      await ai.stop();
    }
  });
});

test('the VS Code shortcuts make test cases that pass the rules', () => {
  // Comments are allowed in VS Code settings files
  const snippets = JSON.parse(fs.readFileSync(SNIPPETS, 'utf8').replace(/^\s*\/\/.*$/gm, ''));
  const expand = (body: string | string[]) =>
    [body]
      .flat()
      .join('\n')
      .replace(/\$\{\d+\|([^,|]+)[^}]*\}/g, '$1')
      .replace(/\$\{\d+:([^}]*)\}/g, '$1')
      .replace(/\$\d+/g, '');
  const cases = Object.values<any>(snippets).filter((snippet) => snippet.prefix.startsWith('tc'));
  expect(cases.length).toBe(3);
  for (const snippet of cases) expect(lintCases(expand(snippet.body)).filter((issue) => issue.level !== 'tip')).toEqual([]);
  // A step shortcut on its own line is a valid step
  for (const prefix of ['click', 'type', 'secret', 'choose', 'check', 'exp']) {
    const snippet = Object.values<any>(snippets).find((s) => s.prefix === prefix);
    const text = `# Shortcut ${prefix}\nOpen /\n${expand(snippet.body)}\nCheck that "Done" appears`;
    expect(lintCases(text).filter((issue) => issue.level !== 'tip'), prefix).toEqual([]);
  }
});
