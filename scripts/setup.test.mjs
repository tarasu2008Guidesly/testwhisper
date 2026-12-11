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
    for (const line of ['.env', '.auth/', 'node_modules/', 'reports/']) assert.ok(read('.gitignore').split('\n').includes(line), line);
    assert.equal(JSON.parse(read('package.json')).testwhisper.stack, stack);
    assert.match(read(`ai.config.${STACKS[stack].config}`), /https:\/\/staging\.example\.com/);
    assert.match(read('.env'), /^GROQ_API_KEY=$/m);
    const workflow = read('.github/workflows/tests.yml');
    assert.match(workflow, /secrets\.GROQ_API_KEY/);
    // The fixes found at night come back as a pull request, and the generated code runs on every push
    assert.match(workflow, /gh pr create/);
    assert.match(workflow, /\.testwhisper\/\n\s+generated\//);
    assert.match(workflow, /--project=generated --pass-with-no-tests/);
    assert.match(workflow, /pull-requests: write/);
    // The examples in one folder, and the practice case points at the form there
    assert.ok(fs.existsSync(path.join(dir, 'examples/practice-form.html')));
    assert.match(read('tests/cases/practice.md'), /baseURL: examples\/practice-form\.html/);
    assert.match(read(`tests/ai/practice.spec.${STACKS[stack].config}`), /examples\/practice-form\.html/);
    for (const ext of ['md', 'txt', 'feature', 'csv', 'xlsx', 'json']) {
      assert.ok(fs.readdirSync(path.join(dir, 'examples/test-case-formats')).some((file) => file.endsWith(`.${ext}`)), ext);
    }
    // The test cases, the notes and one guide: HELP.md. No README.md in every folder
    for (const file of ['tests/cases/practice.md', 'tests/cases/my-first.md', 'knowledge/app-notes.md', 'generated/.gitkeep', 'HELP.md', 'README.md', '.vscode/settings.json', '.vscode/testcases.code-snippets']) {
      assert.ok(fs.existsSync(path.join(dir, file)), file);
    }
    const readmes = fs.readdirSync(dir, { recursive: true }).map(String).filter((file) => /readme\.md$/i.test(file));
    assert.deepEqual(readmes, ['README.md']);
    assert.ok(!fs.existsSync(path.join(dir, 'practice')) && !fs.existsSync(path.join(dir, 'tests/cases/_examples')));
    assert.match(read('HELP.md'), /## Project folders/);
    // Every result goes to reports/
    assert.match(read(`playwright.config.${STACKS[stack].config}`), /outputDir: 'reports\/test-results'/);
    assert.match(read(`playwright.config.${STACKS[stack].config}`), /outputFolder: 'reports\/playwright-report'/);
    assert.equal(JSON.parse(read('package.json')).scripts.report, 'npx playwright show-report reports/playwright-report');
    assert.match(workflow, /path: \|\n\s+reports\//);
    assert.match(workflow, /cat reports\/test-results\/testwhisper-review\.md/);
    assert.ok(fs.existsSync(path.join(dir, `tests/ai/cases.spec.${STACKS[stack].config}`)));
    const scripts = JSON.parse(read('package.json')).scripts;
    for (const name of ['test:cases', 'test:generated', 'lint:cases', 'review', 'help', 'fix', 'reports']) assert.ok(scripts[name], name);
    assert.match(read(`playwright.config.${STACKS[stack].config}`), /testwhisper\/reporter/);
    assert.match(read(`ai.config.${STACKS[stack].config}`), /knowledge:/);
  });
}

test('other languages cannot be chosen, and are not announced for now', () => {
  const result = setup(path.join(temp(), 'x'), '--yes', '--no-install', '--stack', 'selenium-java');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Use one of: playwright-ts, playwright-js/);
  assert.doesNotMatch(result.stderr + result.stdout, /Coming soon/);
});

test('a second setup in a testwhisper project stops, instead of putting a copy inside it', () => {
  const dir = path.join(temp(), 'tests');
  assert.equal(setup(dir, '--yes', '--no-install', '--url', 'staging.example.com').status, 0);
  const before = fs.readdirSync(dir).sort();
  for (const again of [setup(dir, '--yes', '--no-install'), spawnSync('node', [SETUP, '--add', '--yes', '--no-install', '--url', 'staging.example.com'], { cwd: dir, encoding: 'utf8' })]) {
    assert.equal(again.status, 1);
    assert.match(again.stderr + again.stdout, /already a testwhisper project/);
    assert.match(again.stderr + again.stdout, /npm i -D testwhisper@latest/);
  }
  assert.deepEqual(fs.readdirSync(dir).sort(), before);
  assert.ok(!fs.existsSync(path.join(dir, 'ai-tests')));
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

/** A project someone already has, in git, with their own config, tests and scripts */
function existingProject({ type, testDir = "  testDir: './tests',\n" } = {}) {
  const dir = path.join(temp(), 'shop');
  fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
  const files = {
    'package.json': JSON.stringify({ name: 'shop', ...(type ? { type } : {}), scripts: { test: 'playwright test', 'tw:help': 'echo mine' }, devDependencies: { '@playwright/test': '^1.63.0', typescript: '^5.6.0' } }, null, 4) + '\n',
    'playwright.config.ts': `import { defineConfig } from '@playwright/test';\nexport default defineConfig({\n${testDir}});\n`,
    'tsconfig.json': '{}\n',
    '.gitignore': 'node_modules/\n',
    'README.md': '# Shop\n',
    'tests/home.spec.ts': "import { test } from '@playwright/test';\ntest('mine', () => {});\n",
  };
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, file), text);
  const git = (...args) => spawnSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b.c', ...args], { cwd: dir, encoding: 'utf8' });
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'mine');
  return { dir, files, git };
}
const add = (dir, ...args) => spawnSync('node', [SETUP, '--add', '--yes', '--no-install', '--url', 'staging.example.com', '--provider', 'groq', ...args], { cwd: dir, encoding: 'utf8' });

test('--add: puts testwhisper in its own folder and changes none of your files', () => {
  const { dir, files, git } = existingProject();
  const result = add(dir);
  assert.equal(result.status, 0, result.stderr);
  for (const [file, text] of Object.entries(files)) {
    if (file !== 'package.json' && file !== '.gitignore') assert.equal(fs.readFileSync(path.join(dir, file), 'utf8'), text, file);
  }
  // package.json: only added. Your scripts, versions and 4-space format are kept.
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.equal(pkg.scripts.test, 'playwright test');
  assert.equal(pkg.scripts['tw:help'], 'echo mine');
  assert.match(pkg.scripts['tw:cases'], /-c ai-tests/);
  assert.equal(pkg.devDependencies['@playwright/test'], '^1.63.0');
  assert.ok(pkg.devDependencies.testwhisper);
  assert.match(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'), /^ {4}"name"/m);
  // .gitignore: your lines first, then the added ones
  const ignore = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
  assert.ok(ignore.startsWith('node_modules/\n'));
  for (const line of ['.env.*', '.auth/', 'ai-tests/reports/']) assert.ok(ignore.split('\n').includes(line), line);
  // Everything else is new, in ai-tests/ and one new workflow file
  const changed = git('status', '--porcelain').stdout.split('\n').filter(Boolean).map((line) => line.slice(3)).sort();
  assert.deepEqual(changed, ['.github/', '.gitignore', 'ai-tests/', 'package.json']);
  for (const file of ['ai-tests/playwright.config.ts', 'ai-tests/ai.config.ts', 'ai-tests/HELP.md', 'ai-tests/tests/cases/practice.md', 'ai-tests/tests/ai/cases.spec.ts', '.github/workflows/testwhisper.yml']) {
    assert.ok(fs.existsSync(path.join(dir, file)), file);
  }
  // Your own page objects and normal tests are yours: no samples are added
  assert.ok(!fs.existsSync(path.join(dir, 'ai-tests/pages')) && !fs.existsSync(path.join(dir, 'ai-tests/tests/ui')));
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'ai-tests/playwright.config.ts'), 'utf8'), /name: 'ui'/);
  assert.match(fs.readFileSync(path.join(dir, 'ai-tests/HELP.md'), 'utf8'), /npm run tw:cases/);
  assert.match(fs.readFileSync(path.join(dir, '.github/workflows/testwhisper.yml'), 'utf8'), /working-directory: ai-tests/);
});

test('--add --dry-run: shows the plan and writes nothing', () => {
  const { dir, git } = existingProject();
  const result = add(dir, '--dry-run');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /The plan/);
  assert.match(result.stdout, /kept yours: tw:help/);
  assert.equal(git('status', '--porcelain').stdout, '');
});

test('--add: says what to paste when your config would also run ai-tests/, and uses import.meta in ES modules', () => {
  const { dir } = existingProject({ type: 'module', testDir: '' });
  const result = add(dir);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /testIgnore: \['ai-tests\/\*\*'\]/);
  assert.equal(fs.readFileSync(path.join(dir, 'playwright.config.ts'), 'utf8').includes('testIgnore'), false);
  assert.match(fs.readFileSync(path.join(dir, 'ai-tests/tests/ai/cases.spec.ts'), 'utf8'), /import\.meta\.dirname/);
});

test('--add: stops when your tracked files have changes, or ai-tests/ exists', () => {
  const first = existingProject();
  fs.appendFileSync(path.join(first.dir, 'README.md'), 'not committed\n');
  const changed = add(first.dir);
  assert.notEqual(changed.status, 0);
  assert.match(changed.stderr, /Nothing was changed/);
  assert.ok(!fs.existsSync(path.join(first.dir, 'ai-tests')));

  const second = existingProject();
  fs.mkdirSync(path.join(second.dir, 'ai-tests'));
  fs.writeFileSync(path.join(second.dir, 'ai-tests/mine.txt'), 'mine');
  const taken = add(second.dir);
  assert.notEqual(taken.status, 0);
  assert.match(taken.stderr, /--folder/);
});
