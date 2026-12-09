import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { PROVIDERS } from '../packages/create-testwhisper/lib/providers.mjs';
import { STACKS } from '../packages/create-testwhisper/lib/stacks.mjs';
import { checkText, isPrivateFile } from './check-release.mjs';

const require = createRequire(import.meta.url);
const SETUP = path.join(import.meta.dirname, '../packages/create-testwhisper/index.mjs');
const setup = (...args) => spawnSync('node', [SETUP, ...args], { encoding: 'utf8' });
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'setup-'));

test('the setup and the engine know the same AI services', () => {
  const engine = require('../packages/testwhisper/dist/providers.js').PROVIDERS;
  const pick = (list) => Object.fromEntries(Object.entries(list).map(([id, { keyName, model, keyPage }]) => [id, { keyName, model, keyPage }]));
  assert.deepEqual(pick(PROVIDERS), pick(engine));
});

for (const stack of Object.keys(STACKS)) {
  test(`${stack}: creates a complete and safe project`, () => {
    const dir = path.join(temp(), 'My Project');
    const result = setup(dir, '--yes', '--no-install', '--stack', stack, '--url', 'staging.example.com', '--provider', 'groq');
    assert.equal(result.status, 0, result.stderr);
    const read = (file) => fs.readFileSync(path.join(dir, file), 'utf8');
    for (const line of ['.env', '.auth/', 'node_modules/']) assert.ok(read('.gitignore').split('\n').includes(line), line);
    assert.equal(JSON.parse(read('package.json')).testwhisper.stack, stack);
    assert.match(read(`ai.config.${STACKS[stack].config}`), /https:\/\/staging\.example\.com/);
    assert.match(read('.env'), /^GROQ_API_KEY=$/m);
    assert.match(read('.github/workflows/tests.yml'), /secrets\.GROQ_API_KEY/);
    assert.ok(fs.existsSync(path.join(dir, 'practice/form.html')));
  });
}

test('other languages are announced, but cannot be chosen', () => {
  const result = setup(path.join(temp(), 'x'), '--yes', '--no-install', '--stack', 'selenium-java');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Coming soon: Java, Python, C#, Cypress, Go/);
});

test('never writes into a folder that has files', () => {
  const dir = temp();
  fs.writeFileSync(path.join(dir, 'mine.txt'), 'x');
  const result = setup(dir, '--yes', '--no-install');
  assert.equal(result.status, 1);
  assert.deepEqual(fs.readdirSync(dir), ['mine.txt']);
});

test('the release check finds files of the private version', () => {
  for (const file of ['templates/selenium-java/pom.xml', 'templates/a/Ai.java', 'dist/remote.js', 'dist/cypress.d.ts', 'templates/go/go.mod.txt', 'a/Ai.cs', 'a/x.py']) assert.ok(isPrivateFile(file), file);
  for (const file of ['dist/index.js', 'templates/playwright-ts/tests/ai/practice.spec.ts', 'README.md']) assert.ok(!isPrivateFile(file), file);
});

test('the release check finds personal details', () => {
  const bad = [`key = "gsk_${'a'.repeat(30)}"`, 'mail me@somewhere.com', 'https://github.com/someone/repo', 'C:\\Users\\Someone\\Desktop', 'https://www.my-real-site.com', 'made by Jane'];
  for (const line of bad) assert.ok(checkText(line, ['jane']).length, line);
  for (const line of ['https://staging.example.com/login', 'sam@example.com', 'http://localhost:3000']) assert.deepEqual(checkText(line, ['jane']), [], line);
});
