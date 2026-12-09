#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { aiConfig, envFile, gitignore, packageJson, readme, workflow } from './lib/files.mjs';
import { PROVIDERS } from './lib/providers.mjs';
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
  --yes               Ask nothing: use the options above and the defaults
`;

const { values: flags, positionals } = parseArgs({
  allowPositionals: true,
  allowNegative: true,
  options: {
    stack: { type: 'string' }, url: { type: 'string' }, provider: { type: 'string' }, model: { type: 'string' }, 'api-url': { type: 'string' },
    'test-site': { type: 'boolean' }, ci: { type: 'boolean' }, install: { type: 'boolean', default: true }, yes: { type: 'boolean', short: 'y' }, help: { type: 'boolean', short: 'h' },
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

async function prepareOllama() {
  let models = await ollamaModels();
  if (!models && prompt && !exists('ollama')) {
    if (WINDOWS && (await yesNo('Ollama is not installed. Install it now?', true))) run('winget install --id Ollama.Ollama --exact --accept-source-agreements --accept-package-agreements', process.cwd());
    else console.log('Install Ollama from https://ollama.com/download');
    models = await ollamaModels();
  }
  // Only models that can use tools and are big enough (3B or more) to use them reliably
  return models?.filter((model) => (model.capabilities?.includes('tools') ?? true) && !(parseFloat(model.details?.parameter_size) < 3)).map((model) => model.name) ?? null;
}

// Models that work well with the browser tools, smallest first
const OLLAMA_SUGGESTED = [
  { name: 'llama3.2:3b', note: 'small and fast (2 GB), good for most computers' },
  { name: 'qwen3:8b', note: 'more accurate (5 GB), needs about 8 GB of free memory' },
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
    ...(installed ?? []).map((name) => ({ name, label: `${name}   (on this computer)` })),
    ...OLLAMA_SUGGESTED.filter((m) => !installed?.includes(m.name)).map((m) => ({ name: m.name, label: `${m.name}   download: ${m.note}` })),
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
  copyTemplate('practice', path.join(dir, 'practice'));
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

async function main() {
  if (flags.help) return console.log(HELP);
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 18)) stop(`Node.js ${process.versions.node} is too old. Install version 22.18 or newer from https://nodejs.org`);

  console.log(`\ntestwhisper ${VERSION}: UI tests in plain English\n`);
  const dir = path.resolve(positionals[0] ?? (await ask('Folder for the new project', 'ui-tests')));
  const present = fs.existsSync(dir) ? fs.readdirSync(dir).filter((name) => name !== '.git') : [];
  if (present.length) stop(`The folder ${dir} is not empty. Choose a new folder, so nothing is overwritten.`);

  const stack = await choose('Which tool and language?', STACKS, flags.stack, 'playwright-ts', `Coming soon: ${COMING_SOON.join(', ')}`);

  const baseURL = await askAddress('\nAddress of the website you want to test', flags.url, 'http://localhost:3000');
  const testSite = flags['test-site'] ?? (await yesNo('Is it a test site, where the AI may send forms?', false));
  const provider = await choose('Which AI?', PROVIDERS, flags.provider, 'ollama');
  const apiURL = provider === 'custom' ? await askAddress('Address of the AI service, for example http://localhost:1234/v1', flags['api-url'], '') : '';
  const model = await chooseModel(provider);
  const { keyName, keyPage } = PROVIDERS[provider];
  const key = keyName && !process.env[keyName] ? await askSecret(`Paste your key (${keyPage || 'if it needs one'}), or press Enter to add it to .env later`) : '';
  const ci = flags.ci ?? (await yesNo('Add GitHub Actions?', true));

  fs.mkdirSync(dir, { recursive: true });
  writeProject(dir, { stack, baseURL, testSite, provider, apiURL, model, key, ci });
  console.log(`\n✅ Project created in ${dir}`);

  let ready = false;
  if (flags.install) {
    // Before npm install, so the check for secrets is added to git
    if (exists('git') && spawnSync('git', ['rev-parse', '--git-dir'], { cwd: dir, stdio: 'ignore' }).status !== 0) spawnSync('git', ['init', '--quiet'], { cwd: dir });
    ready = install(dir, stack);
    if (provider === 'ollama' && (await ollamaModels())?.every((m) => m.name !== model && m.name !== `${model}:latest`)) {
      // The name goes to the program directly, not through a shell
      if (await yesNo(`\nDownload the AI model ${model} now? (large: 1 to 6 GB)`, true)) spawnSync('ollama', ['pull', model], { stdio: 'inherit' });
    }
    if (fs.existsSync(path.join(dir, 'node_modules'))) ready = run('npx testwhisper doctor', dir) && ready;
  }
  prompt?.close();
  nextSteps(dir, stack, ready);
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

function nextSteps(dir, id, ready) {
  const stack = STACKS[id];
  const folder = path.relative(process.cwd(), dir) || '.';
  const steps = [`cd ${/\s/.test(folder) ? `"${folder}"` : folder}`, ...(flags.install ? [] : ['npm install', ...stack.install])];
  console.log(`\n${ready ? '🚀 Ready!' : flags.install ? 'Almost ready. Fix the points above first.' : 'Next:'} Try the practice test:\n`);
  for (const step of [...steps, stack.practice]) console.log(`  ${step}`);
  console.log(`\nThen write your own test cases in plain English in tests/cases/ and run: npm run test:cases`);
  console.log(`Not sure how? Open HELP.md or run: npm run help`);
  if (VOTE_URL) console.log(`\nNeed ${COMING_SOON.join(', ')}? Tell us which one: ${VOTE_URL}`);
}

main().catch((error) => stop(error.message));
