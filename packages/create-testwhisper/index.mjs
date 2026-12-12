#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { addGitignore, addScripts, addWorkflow, aiConfig, envFile, gitignore, packageJson, readme, workflow } from './lib/files.mjs';
import { PROVIDERS } from './lib/providers.mjs';
import { askToCount, UPDATES_URL } from './lib/count.mjs';
import { COMING_SOON, STACKS, VOTE_URL } from './lib/stacks.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(fs.readFileSync(path.join(HERE, 'package.json'), 'utf8')).version;
const WINDOWS = process.platform === 'win32';

const HELP = `npm init testwhisper@latest [folder] [-- options]

  --stack <name>      ${Object.keys(STACKS).join(', ')}
  --url <address>     Website under test
  --provider <name>   ${Object.keys(PROVIDERS).join(', ')}
  --model <name>      AI model
  --api-url <address> Address of the AI service (only for provider "custom")
  --test-site         The AI may send forms on this website
  --no-ci             Do not add GitHub Actions
  --no-install        Only create the files
  --no-open           Do not open the new project in VS Code at the end
  --yes               Ask nothing: use the options above and the defaults

Add testwhisper to a project you already have (your files are not changed):
  npm init testwhisper@latest -- --add            in the project's folder
  --folder <name>     The new folder for testwhisper (default: ai-tests)
  --dry-run           Only show what would be added
`;

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  allowNegative: true,
  options: {
    stack: { type: 'string' }, url: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' }, 'api-url': { type: 'string' },
    'test-site': { type: 'boolean' }, ci: { type: 'boolean' }, add: { type: 'boolean' }, folder: { type: 'string' }, 'dry-run': { type: 'boolean' }, open: { type: 'boolean', default: true }, install: { type: 'boolean', default: true }, yes: { type: 'boolean', short: 'y' }, help: { type: 'boolean', short: 'h' },
  },
});

// ---------------------------------------------------------------- questions

let muted = false;
const output = new Writable({ write: (chunk, _encoding, done) => (muted ? done() : process.stdout.write(chunk, done)) });
const prompt = flags.yes ? null : createInterface({ input: process.stdin, output, terminal: process.stdin.isTTY });

async function ask(question, fallback = '') {
  if (!prompt) return fallback;
  return (await prompt.question(`${question}${fallback ? ` (${fallback})` : ''}: `)).trim() || fallback;
}

// The key is not shown while typing
async function askSecret(question) {
  if (!prompt) return '';
  process.stdout.write(`${question}: `);
  muted = true;
  const answer = (await prompt.question('')).trim();
  muted = false;
  process.stdout.write('\n');
  return answer;
}

async function yesNo(question, fallback) {
  const answer = (await ask(`${question} [y/n]`, fallback ? 'y' : 'n')).toLowerCase();
  return answer.startsWith('y');
}

async function choose(question, options, given, fallback, note = '') {
  const ids = Object.keys(options);
  if (given) {
    if (!ids.includes(given)) stop(`"${given}" is not an option. Use one of: ${ids.join(', ')}${note ? `\n   ${note}` : ''}`);
    return given;
  }
  if (!prompt) return fallback;
  console.log(`\n${question}`);
  ids.forEach((id, index) => console.log(`  ${index + 1}. ${options[id].title}`));
  if (note) console.log(`     ${note}`);
  for (;;) {
    const id = ids[Number(await ask('Number', String(ids.indexOf(fallback) + 1))) - 1];
    if (id) return id;
    console.log(`Type a number from 1 to ${ids.length}.`);
  }
}

async function askAddress(question, given, fallback) {
  for (;;) {
    let address = given ?? (await ask(question, fallback));
    if (!/^\w+:\/\//.test(address)) address = `${/^(localhost|127\.)/.test(address) ? 'http' : 'https'}://${address}`;
    if (URL.canParse(address)) return address;
    if (given || !prompt) stop(`"${address}" is not a web address.`);
    console.log('Type a web address, for example https://staging.example.com');
  }
}

function stop(message) {
  console.error(`\n❌ ${message}`);
  process.exit(1);
}

// ---------------------------------------------------------------- commands

// Commands are fixed texts from lib/stacks.mjs, never user input
function run(command, cwd) {
  console.log(`\n> ${command}`);
  return spawnSync(command, { cwd, shell: true, stdio: 'inherit' }).status === 0;
}
const exists = (command, args = '--version') => spawnSync(`${command} ${args}`, { shell: true, stdio: 'ignore' }).status === 0;

async function ollamaModels() {
  try {
    const host = process.env.OLLAMA_HOST || '127.0.0.1:11434';
    const response = await fetch(`${/^http/.test(host) ? host : `http://${host}`}/api/tags`.replace('0.0.0.0', '127.0.0.1'), { signal: AbortSignal.timeout(3000) });
    return (await response.json()).models ?? [];
  } catch {
    return null;
  }
}

// Where Ollama is put when it was just installed, before this terminal knows its folder
const OLLAMA_PLACES = [
  WINDOWS && path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Ollama', 'ollama.exe'),
  process.platform === 'darwin' && '/Applications/Ollama.app/Contents/Resources/ollama',
  '/usr/local/bin/ollama',
  '/opt/homebrew/bin/ollama',
].filter(Boolean);

/** The Ollama program, or null if it is not installed */
function ollamaProgram() {
  if (exists('ollama')) return 'ollama';
  return OLLAMA_PLACES.find((place) => fs.existsSync(place)) ?? null;
}

/** The command that installs Ollama on this computer, or null if it must be done by hand */
function ollamaInstallCommand() {
  if (WINDOWS) return exists('winget') ? 'winget install --id Ollama.Ollama --exact --accept-source-agreements --accept-package-agreements' : null;
  if (process.platform === 'darwin') return exists('brew') ? 'brew install ollama' : null;
  return exists('curl') ? 'curl -fsSL https://ollama.com/install.sh | sh' : null;
}

/** Ollama answers within a few seconds of starting */
async function waitForOllama(seconds) {
  for (let i = 0; i < seconds; i++) {
    const models = await ollamaModels();
    if (models) return models;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return null;
}

let ollamaExe = 'ollama';
let ollamaSkipped = false;

/**
 * Before choosing a model: Ollama must be installed and running.
 * Returns the AI to use: 'ollama', or a cloud AI if the person chose one instead.
 */
async function makeSureOllama() {
  if (!prompt || (await ollamaModels())) return 'ollama';
  let program = ollamaProgram();
  if (!program) {
    const command = ollamaInstallCommand();
    console.log('\nOllama, the free AI that runs on your computer, is not installed yet.');
    const options = {
      install: { title: command ? `Install Ollama now (recommended)   runs: ${command}` : 'Install Ollama myself now from https://ollama.com/download, then come back' },
      cloud: { title: 'Use a cloud AI instead            Groq has a free plan' },
      later: { title: 'Skip: I will install Ollama later' },
    };
    const choice = await choose('What would you like to do?', options, undefined, 'install');
    if (choice === 'cloud') {
      const cloud = Object.fromEntries(Object.entries(PROVIDERS).filter(([id]) => id !== 'ollama'));
      return choose('Which AI?', cloud, undefined, 'groq');
    }
    if (choice === 'later') {
      ollamaSkipped = true;
      console.log('OK. Install it from https://ollama.com/download, then run: npm run doctor');
      return 'ollama';
    }
    if (command) {
      if (run(command, process.cwd())) program = ollamaProgram();
    } else {
      await ask('Press Enter when Ollama is installed');
      program = ollamaProgram();
    }
    if (!program) {
      ollamaSkipped = true;
      console.log('Ollama was not installed. Install it from https://ollama.com/download, then run: npm run doctor');
      return 'ollama';
    }
    const version = spawnSync(program, ['--version'], { encoding: 'utf8' }).stdout?.match(/\d+\.\d+[.\d]*/)?.[0];
    console.log(`✅ Ollama ${version ?? ''} is installed.`.replace('  ', ' '));
  }
  ollamaExe = program;
  // Installed but not running: start it in the background, it keeps running after the setup
  console.log('Starting Ollama…');
  spawn(program, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true }).on('error', () => {}).unref();
  if (!(await waitForOllama(20))) {
    ollamaSkipped = true;
    console.log('Ollama did not start. Open the Ollama app, then run: npm run doctor');
  }
  return 'ollama';
}

async function prepareOllama() {
  const models = await ollamaModels();
  // Only models that can use tools and are big enough (3B or more) to use them reliably
  return models?.filter((model) => (model.capabilities?.includes('tools') ?? true) && !(parseFloat(model.details?.parameter_size) < 3)).map((model) => model.name) ?? null;
}

// Models that work well with the browser tools, smallest first
const OLLAMA_SUGGESTED = [
  { name: 'llama3.2:3b', title: 'Llama 3.2, 3B', size: '2 GB', note: 'small and fast, good for most computers (recommended)' },
  { name: 'qwen3:8b', title: 'Qwen 3, 8B', size: '5 GB', note: 'more accurate, needs about 8 GB of free memory' },
];

async function chooseModel(provider) {
  if (flags.model) return flags.model;
  const { model } = PROVIDERS[provider];
  if (provider !== 'ollama') {
    const answer = await ask('AI model', model);
    if (!answer) stop(`Provider "${provider}" needs a model: --model <name>`);
    return answer;
  }
  const installed = await prepareOllama();
  if (!prompt) return installed?.[0] ?? model;

  // Numbered list: models on this computer first, then good models to download, then "other"
  const options = [
    ...(installed ?? []).map((name) => ({ name, label: `${name.padEnd(13)} already on this computer` })),
    ...OLLAMA_SUGGESTED.filter((m) => !installed?.includes(m.name)).map((m) => ({ name: m.name, label: `${m.name.padEnd(13)} ${m.title.padEnd(14)} download ${m.size.padEnd(5)} ${m.note}` })),
    { name: '', label: 'Another model (type its name)' },
  ];
  console.log('\nWhich AI model?');
  options.forEach((option, index) => console.log(`  ${index + 1}. ${option.label}`));
  const fallback = options.findIndex((option) => option.name === model) + 1 || 1;
  for (;;) {
    const choice = options[Number(await ask('Number', String(fallback))) - 1];
    if (!choice) {
      console.log(`Type a number from 1 to ${options.length}.`);
      continue;
    }
    const name = choice.name || (await ask('Model name, for example mistral:7b'));
    const size = parseFloat(name.match(/:(\d+(?:\.\d+)?)b\b/i)?.[1] ?? '');
    if (name && !(size < 3)) return name;
    if (name) console.log(`⚠️ ${name} is too small: models under 3B often fail to use the browser tools.`);
    if (name && (await yesNo('Use it anyway?', false))) return name;
  }
}

// ---------------------------------------------------------------- project

function copyTemplate(from, to) {
  fs.cpSync(path.join(HERE, 'templates', from), to, { recursive: true });
}

/** While testwhisper is developed, the new project uses the engine from this computer instead of npm. */
function engineVersion(dir) {
  const local = path.join(HERE, '..', 'testwhisper');
  if (!fs.existsSync(path.join(local, 'dist', 'cli.js')) || !fs.existsSync(path.join(local, 'src'))) return `^${VERSION}`;
  fs.mkdirSync(path.join(dir, 'local-engine'), { recursive: true });
  const packed = spawnSync(`npm pack --silent --pack-destination "${path.join(dir, 'local-engine')}"`, { cwd: local, shell: true, encoding: 'utf8' });
  if (packed.status !== 0) stop(`Could not pack the local engine:\n${packed.stderr}`);
  console.log('ℹ️ Development mode: using the testwhisper engine from this computer.');
  return `file:local-engine/${packed.stdout.trim().split('\n').at(-1)}`;
}

function writeProject(dir, answers) {
  const { stack: id, provider, ci, key } = answers;
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  copyTemplate('shared', dir);
  copyTemplate(id, dir);
  const name = path.basename(dir).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[._-]+/, '') || 'ui-tests';
  write('.gitignore', gitignore);
  write('package.json', packageJson(name, id, engineVersion(dir)));
  const config = aiConfig(answers);
  write(config.name, config.text);
  write('.env', envFile(provider, key));
  write('.env.example', envFile(provider));
  write('README.md', readme(name, id, provider));
  if (ci) write('.github/workflows/tests.yml', workflow(id, provider, answers.model));
}

/** The questions about the website and the AI, the same for a new project and an existing one */
async function askAi() {
  const baseURL = await askAddress('\nAddress of the website you want to test', flags.url, 'http://localhost:3000');
  // On a live site, submitting a form can create a real account, order or email. On a test site it is what tests do.
  const looksLikeTest = /^https?:\/\/(localhost|127\.|\[::1\]|[^/]*\b(test|testing|staging|stage|stg|dev|qa|uat|sandbox|preview|demo)\b)/i.test(baseURL);
  const testSite =
    flags['test-site'] ??
    (await yesNo(`May the AI press Submit, Save or Send on this site? Yes for a test or staging site, no for a live site (it could create real orders or emails)`, looksLikeTest));
  let provider = await choose('Which AI?', PROVIDERS, flags.provider, 'ollama');
  if (provider === 'ollama') provider = await makeSureOllama();
  const apiURL = provider === 'custom' ? await askAddress('Address of the AI service, for example http://localhost:1234/v1', flags['api-url'], '') : '';
  const model = await chooseModel(provider);
  const { keyName, keyPage } = PROVIDERS[provider];
  const key = keyName && !process.env[keyName] ? await askSecret(`Paste your key (${keyPage || 'if it needs one'}), or press Enter to add it to .env later`) : '';
  const ci = flags.ci ?? (await yesNo('Add GitHub Actions?', true));
  return { baseURL, testSite, provider, apiURL, model, key, ci };
}

async function main() {
  if (flags.help) return console.log(HELP);
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 18)) stop(`Node.js ${process.versions.node} is too old. Install version 22.18 or newer from https://nodejs.org`);

  console.log(`\ntestwhisper ${VERSION}: UI tests in plain English\n`);
  // An existing project: add testwhisper to it, in its own folder, without changing your files
  if (flags.add) return addToProject(path.resolve(positionals[0] ?? '.'));
  const dir = path.resolve(positionals[0] ?? (await ask('Folder for the new project', 'ui-tests')));
  const present = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name !== '.git') : [];
  if (present.length) {
    if (testwhisperProject(dir)) alreadySetUp(dir);
    if (fs.existsSync(path.join(dir, 'package.json')) && prompt && (await yesNo(`${dir} already has a project. Add testwhisper to it, in its own folder, without changing your files?`, true))) return addToProject(dir);
    stop(`The folder ${dir} is not empty. Choose a new folder, so nothing is overwritten.\n   To add testwhisper to the project in it: npm init testwhisper@latest -- --add`);
  }

  const stack = await choose('Which tool and language?', STACKS, flags.stack, 'playwright-ts', COMING_SOON.length ? `Coming soon: ${COMING_SOON.join(', ')}` : '');
  const { baseURL, testSite, provider, apiURL, model, key, ci } = await askAi();

  fs.mkdirSync(dir, { recursive: true });
  writeProject(dir, { stack, baseURL, testSite, provider, apiURL, model, key, ci });
  console.log(`\n✅ Project created in ${dir}`);

  let ready = false;
  if (flags.install) {
    // Before npm install, so the check for secrets is added to git
    if (exists('git') && spawnSync('git', ['rev-parse', '--git-dir'], { cwd: dir, stdio: 'ignore' }).status !== 0) spawnSync('git', ['init', '--quiet'], { cwd: dir });
    ready = install(dir, stack);
    if (provider === 'ollama' && !ollamaSkipped && (await ollamaModels())?.every((m) => m.name !== model && m.name !== `${model}:latest`)) {
      // The name goes to the program directly, not through a shell
      if (await yesNo(`\nDownload the AI model ${model} now? (large: 1 to 6 GB)`, true)) spawnSync(ollamaExe, ['pull', model], { stdio: 'inherit' });
    }
    if (fs.existsSync(path.join(dir, 'node_modules'))) ready = run('npx testwhisper doctor', dir) && ready;
  }
  const opened = await openInEditor(dir);
  await askToCount({ yesNo, interactive: Boolean(prompt && process.stdin.isTTY), version: VERSION, kind: 'new' });
  prompt?.close();
  nextSteps(dir, stack, ready, opened);
}

function install(dir, id) {
  const commands = ['npm install --no-fund --no-audit', ...STACKS[id].install];
  for (const command of commands) {
    if (!run(command, dir)) {
      console.log(`\n⚠️ This command did not work: ${command}. Fix the problem, then run it again in ${dir}`);
      return false;
    }
  }
  return true;
}

/**
 * Run from the terminal of VS Code (or Cursor, Windsurf) with no folder open, the new project is not in the
 * Explorer. Offer to open it in the same window, with its README, so the next steps are on screen.
 */
async function openInEditor(dir) {
  if (!prompt || !flags.open || process.env.TERM_PROGRAM !== 'vscode' || dir.includes('"')) return false;
  const app = process.env.VSCODE_GIT_ASKPASS_NODE ?? process.env.VSCODE_IPC_HOOK_CLI ?? '';
  const [editor, name] = /cursor/i.test(app) ? ['cursor', 'Cursor'] : /windsurf/i.test(app) ? ['windsurf', 'Windsurf'] : ['code', 'VS Code'];
  if (!exists(editor)) {
    console.log(`\nTo see the project in ${name}: File > Open Folder > ${dir}`);
    return false;
  }
  console.log(`\n📂 Opening the project in this ${name} window…`);
  // -r: in this window. The README opens too, so the next steps are on screen.
  const opened = spawnSync(`${editor} -r "${dir}" "${path.join(dir, 'README.md')}"`, { shell: true, stdio: 'ignore' }).status === 0;
  if (!opened) console.log(`Could not open it. In ${name}: File > Open Folder > ${dir}`);
  return opened;
}

function nextSteps(dir, id, ready, opened = false) {
  const stack = STACKS[id];
  const folder = path.relative(process.cwd(), dir) || '.';
  const steps = [...(opened ? [] : [`cd ${/\s/.test(folder) ? `"${folder}"` : folder}`]), ...(flags.install ? [] : ['npm install', ...stack.install])];
  if (opened) console.log(`\nIn the project's terminal (Terminal > New Terminal):`);
  console.log(`\n${ready ? '🚀 Ready!' : flags.install ? 'Almost ready. Fix the points above first.' : 'Next:'} Try the practice test:\n`);
  for (const step of [...steps, stack.practice]) console.log(`  ${step}`);
  console.log(`\nThen write your own test cases in plain English in tests/cases/ and run: npm run test:cases`);
  console.log(`Not sure how? Open HELP.md or run: npm run help`);
  if (VOTE_URL && COMING_SOON.length) console.log(`\nNeed ${COMING_SOON.join(', ')}? Tell us which one: ${VOTE_URL}`);
  console.log(`\n📬 News and new features, by email (free, leave any time): ${UPDATES_URL}`);
}


// ---------------------------------------------------------------- add to an existing project

/** A folder that already has testwhisper: setting it up again would put a second copy inside it */
function testwhisperProject(dir) {
  if (['ai.config.ts', 'ai.config.js', 'ai.config.mjs'].some((file) => fs.existsSync(path.join(dir, file)))) return true;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return 'testwhisper' in pkg || 'testwhisper' in { ...pkg.dependencies, ...pkg.devDependencies };
  } catch {
    return false;
  }
}

function alreadySetUp(dir) {
  stop(`${dir} is already a testwhisper project, so nothing was added.
   To get the newest version:  npm i -D testwhisper@latest
   To check that it works:     npx testwhisper doctor
   For a separate new project, choose an empty folder:  npm init testwhisper@latest my-new-tests`);
}

const PLAYWRIGHT_CONFIGS = ['playwright.config.ts', 'playwright.config.js', 'playwright.config.mjs', 'playwright.config.cjs', 'playwright.config.mts', 'playwright.config.cts'];

/**
 * Adds testwhisper to a project that already exists, without changing its files:
 * everything new goes in its own folder (ai-tests), with its own Playwright config.
 * package.json and .gitignore only get lines added. Nothing is written before the plan is accepted.
 */
async function addToProject(root) {
  const packageFile = path.join(root, 'package.json');
  if (!fs.existsSync(packageFile)) stop(`${root} has no package.json. Run this in your project's folder, or create a new project: npm init testwhisper@latest`);
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
  } catch (error) {
    stop(`package.json could not be read: ${error.message}`);
  }
  if (testwhisperProject(root)) alreadySetUp(root);
  const folder = flags.folder ?? 'ai-tests';
  if (!/^[\w.-]+$/.test(folder)) stop(`"${folder}" is not a folder name. Use letters, numbers, - or _.`);
  const sub = path.join(root, folder);
  if (fs.existsSync(sub) && fs.readdirSync(sub).length) stop(`${folder}/ already exists in this project. Choose another name: --folder <name>`);

  // Undo must be possible: with git, everything can be taken back
  const insideGit = exists('git') && spawnSync('git', ['rev-parse', '--git-dir'], { cwd: root, stdio: 'ignore' }).status === 0;
  if (insideGit) {
    const changes = spawnSync('git', ['status', '--porcelain', '--untracked-files=no'], { cwd: root, encoding: 'utf8' }).stdout.trim();
    if (changes && !flags['dry-run']) {
      console.log('⚠️ This project has changes that are not committed. Commit them first, so you can undo what is added with git.');
      if (!prompt || !(await yesNo('Continue anyway?', false))) stop('Nothing was changed. Commit your work, then run this again.');
    }
  } else console.log('ℹ️ This folder is not in git. Make a copy first if you want to be able to undo.');

  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const typescript = ['tsconfig.json', 'playwright.config.ts'].some((file) => fs.existsSync(path.join(root, file))) || 'typescript' in deps;
  const stack = flags.stack ?? (typescript ? 'playwright-ts' : 'playwright-js');
  if (!STACKS[stack]) stop(`"${stack}" is not an option. Use one of: ${Object.keys(STACKS).join(', ')}`);
  const esm = pkg.type === 'module';
  const ext = STACKS[stack].config;
  console.log(`Found a ${typescript ? 'TypeScript' : 'JavaScript'} project${deps['@playwright/test'] ? ` with Playwright ${deps['@playwright/test']}` : ''}.`);

  const answers = flags['dry-run'] ? { baseURL: flags.url ?? 'http://localhost:3000', testSite: !!flags['test-site'], provider: flags.provider ?? 'ollama', apiURL: '', model: flags.model ?? PROVIDERS[flags.provider ?? 'ollama'].model, key: '', ci: flags.ci ?? true } : await askAi();
  const { provider, ci } = answers;

  // ---- The plan: what is created, what gets lines added, what you paste yourself
  const scripts = addScripts(folder);
  const newScripts = Object.fromEntries(Object.entries(scripts).filter(([name]) => !(name in (pkg.scripts ?? {}))));
  const takenScripts = Object.keys(scripts).filter((name) => !(name in newScripts));
  const newDeps = { testwhisper: `^${VERSION}`, ...(deps['@playwright/test'] ? {} : STACKS[stack].dependencies) };
  delete newDeps.typescript;
  if (!typescript) delete newDeps['@types/node'];
  const gitignoreFile = path.join(root, '.gitignore');
  const ignored = fs.existsSync(gitignoreFile) ? fs.readFileSync(gitignoreFile, 'utf8').split(/\r?\n/).map((line) => line.trim()) : [];
  const ignoreLines = addGitignore(folder).trim().split('\n').filter((line) => line && !line.startsWith('#') && !ignored.includes(line));
  const workflowFile = path.join(root, '.github', 'workflows', 'testwhisper.yml');
  const addWorkflowFile = ci && !fs.existsSync(workflowFile);

  // Your Playwright config: never changed. If its tests folder includes ai-tests/, you add one line.
  const rootConfig = PLAYWRIGHT_CONFIGS.find((file) => fs.existsSync(path.join(root, file)));
  const manual = [];
  if (rootConfig) {
    const text = fs.readFileSync(path.join(root, rootConfig), 'utf8');
    const testDir = text.match(/testDir\s*:\s*['"`]([^'"`]+)['"`]/)?.[1];
    const covers = !testDir || ['.', './', ''].includes(testDir.trim());
    if (covers && !new RegExp(`testIgnore[^\\n]*${folder}`).test(text)) {
      manual.push(`Your ${rootConfig} looks for tests in the whole project, so it would also run ${folder}/.\n     Add this line inside defineConfig({ ... }):   testIgnore: ['${folder}/**'],`);
    }
  }

  console.log(`\nThe plan. Your files are not changed:\n`);
  console.log(`  ➕ New folder ${folder}/ with its own Playwright config, ai.config.${ext}, HELP.md, test cases, notes and examples`);
  console.log(`  ✏️  package.json: add ${Object.keys(newDeps).join(', ')}${Object.keys(newScripts).length ? ` and the scripts ${Object.keys(newScripts).join(', ')}` : ''}`);
  if (takenScripts.length) console.log(`     (kept yours: ${takenScripts.join(', ')})`);
  if (deps['@playwright/test']) console.log(`     (your Playwright version ${deps['@playwright/test']} is kept)`);
  if (ignoreLines.length) console.log(`  ✏️  .gitignore: add ${ignoreLines.join('  ')}`);
  if (addWorkflowFile) console.log(`  ➕ .github/workflows/testwhisper.yml (a new file next to your own CI)`);
  else if (ci) console.log(`  ⏭️  .github/workflows/testwhisper.yml already exists: kept`);
  console.log(`  ⏭️  Not touched: your Playwright config, tsconfig, README, pages, tests and CI files`);
  for (const line of manual) console.log(`  ✋ You add: ${line}`);

  if (flags['dry-run']) {
    console.log('\nDry run: nothing was written.');
    return prompt?.close();
  }
  if (prompt && !(await yesNo('\nAdd it?', true))) {
    prompt.close();
    return console.log('Nothing was changed.');
  }

  // ---- Do it
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(sub, file)), { recursive: true });
    fs.writeFileSync(path.join(sub, file), text);
  };
  // If anything goes wrong while the new folder is made, it is removed and your files were never touched
  try {
  copyTemplate('shared', sub);
  copyTemplate(stack, sub);
  // Your project has its own page objects and normal tests: the samples are left out
  for (const own of ['pages', 'tests/ui', 'tsconfig.json']) fs.rmSync(path.join(sub, own), { recursive: true, force: true });
  const configFile = path.join(sub, `playwright.config.${ext}`);
  fs.writeFileSync(configFile, fs.readFileSync(configFile, 'utf8').replace(/ *\/\/ Normal tests: fast, run in parallel\r?\n *\{ name: 'ui'[^\n]*\n/, ''));
  // In an ES module project, __dirname does not exist
  if (esm) {
    for (const file of fs.readdirSync(path.join(sub, 'tests', 'ai'))) {
      const full = path.join(sub, 'tests', 'ai', file);
      if (/\.(ts|js)$/.test(file)) fs.writeFileSync(full, fs.readFileSync(full, 'utf8').replaceAll('__dirname', 'import.meta.dirname'));
    }
  }
  // The help files talk about "npm run tw:…", the commands added to your package.json
  const addedNote = `> testwhisper was added to an existing project, in this folder (\`${folder}/\`). Run the commands from your project's main folder. Your own tests, page objects and Playwright config are where they were.\n\n`;
  for (const file of fs.readdirSync(sub, { recursive: true }).map(String).filter((name) => name.endsWith('.md'))) {
    const full = path.join(sub, file);
    let text = fs.readFileSync(full, 'utf8')
      .replace(/^\|[^\n]*npm run test:ui[^\n]*\n/gm, '')
      .replace(/npm run test:(\w+)/g, 'npm run tw:$1')
      .replace(/npm run (review|help|doctor|reports|report|guard|fix)\b/g, 'npm run tw:$1')
      .replace(/npx testwhisper (review|doctor|help|reports|fix)\b/g, 'npm run tw:$1')
      .replace(/npx playwright test --project=ai -g/g, `npx playwright test -c ${folder} --project=ai -g`)
      .replace(/npx playwright test --project=ai --grep/g, `npx playwright test -c ${folder} --project=ai --grep`);
    if (file === 'HELP.md') text = text.replace(/\r?\n---\r?\n/, `\n${addedNote}---\n`);
    fs.writeFileSync(full, text);
  }
  const config = aiConfig({ ...answers, stack });
  write(config.name, config.text);
  write('.env', envFile(provider, answers.key));
  write('.env.example', envFile(provider));
  const engine = engineVersion(sub);
  if (engine.startsWith('file:')) newDeps.testwhisper = engine.replace('file:', `file:${folder}/`);
  } catch (error) {
    fs.rmSync(sub, { recursive: true, force: true });
    stop(`Nothing was changed: ${error.message}`);
  }

  pkg.devDependencies = Object.fromEntries(Object.entries({ ...pkg.devDependencies, ...newDeps }).sort());
  pkg.scripts = { ...pkg.scripts, ...newScripts };
  const indent = fs.readFileSync(packageFile, 'utf8').match(/^[ \t]+/m)?.[0] ?? '  ';
  fs.writeFileSync(packageFile, `${JSON.stringify(pkg, null, indent)}\n`);
  if (ignoreLines.length) {
    const before = fs.existsSync(gitignoreFile) ? fs.readFileSync(gitignoreFile, 'utf8') : '';
    fs.writeFileSync(gitignoreFile, `${before}${before && !before.endsWith('\n') ? '\n' : ''}\n# testwhisper\n${ignoreLines.join('\n')}\n`);
  }
  if (addWorkflowFile) {
    fs.mkdirSync(path.dirname(workflowFile), { recursive: true });
    fs.writeFileSync(workflowFile, addWorkflow(stack, provider, answers.model, folder));
  }
  console.log(`\n✅ testwhisper added in ${folder}/`);

  let ready = false;
  if (flags.install) {
    ready = run('npm install', root) && run(STACKS[stack].install.at(-1), root);
    if (provider === 'ollama' && !ollamaSkipped && (await ollamaModels())?.every((m) => m.name !== answers.model && m.name !== `${answers.model}:latest`)) {
      if (await yesNo(`\nDownload the AI model ${answers.model} now? (large: 1 to 6 GB)`, true)) spawnSync(ollamaExe, ['pull', answers.model], { stdio: 'inherit' });
    }
    if (ready) ready = run('npm run tw:doctor', root);
  }
  await askToCount({ yesNo, interactive: Boolean(prompt && process.stdin.isTTY), version: VERSION, kind: 'add' });
  prompt?.close();
  console.log(`\n${ready ? '🚀 Ready!' : flags.install ? 'Almost ready. Fix the points above first.' : 'Next: npm install'}`);
  for (const line of manual) console.log(`\n✋ Still to do: ${line}`);
  console.log(`\nTry the practice test cases:  npm run tw:cases -- --grep @practice`);
  console.log(`Then add your own test cases in ${folder}/tests/cases/ and run: npm run tw:cases`);
  console.log(`Help: ${folder}/HELP.md, or npm run tw:help.`);
  console.log(`To undo: delete the ${folder} folder${addWorkflowFile ? ' and .github/workflows/testwhisper.yml' : ''}, then run: git checkout package.json package-lock.json .gitignore`);
  console.log(`\n📬 News and new features, by email (free, leave any time): ${UPDATES_URL}`);
}

main().catch((error) => stop(error.message));
