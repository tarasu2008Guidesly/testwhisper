import fs from 'node:fs';
import { findConfigFile, loadConfig, type ResolvedConfig } from './config';
import { checkSecrets } from './guard';
import { askModel, GPU_FILE, ollamaUrl, readCpuNotes, writeCpuNotes } from './llm';

/** Checks everything a test needs, and says how to fix what is missing. */
export async function runDoctor(dir: string, flags: string[] = []): Promise<number> {
  let problems = 0;
  const ok = (text: string) => console.log(`✅ ${text}`);
  const bad = (text: string, fix: string) => {
    problems++;
    console.log(`❌ ${text}\n   → ${fix}`);
  };

  const version = process.versions.node.split('.').map(Number);
  if (version[0] > 22 || (version[0] === 22 && version[1] >= 18)) ok(`Node.js ${process.versions.node}`);
  else bad(`Node.js ${process.versions.node} is too old`, 'Install Node.js 22.18 or newer from https://nodejs.org');

  checkPlaywright(dir, ok, bad);

  let config: ResolvedConfig | undefined;
  try {
    if (!findConfigFile(dir)) throw new Error('No ai.config file in this folder');
    config = loadConfig(dir);
    ok(`Settings: ${config.baseURL}, ${config.provider}, ${config.model}`);
  } catch (error) {
    bad((error as Error).message, 'Run this in your project folder, and check your ai.config file');
  }

  if (config) await checkModel(config, ok, bad);
  if (config) await checkKnowledge(dir, config, ok, bad);

  const secrets = checkSecrets(dir);
  if (secrets.secretFiles.length || secrets.keys.length) bad('Secrets could end up in git', 'Run: npx testwhisper guard --fix');
  else ok('No secrets in git');

  console.log(problems ? `\n${problems} problem(s) to fix.` : '\nEverything is ready. 🚀');
  return problems ? 1 : 0;
}

type Report = (text: string) => void;
type Problem = (text: string, fix: string) => void;

function checkPlaywright(dir: string, ok: Report, bad: Problem) {
  try {
    const { chromium } = require(require.resolve('@playwright/test', { paths: [dir] }));
    if (fs.existsSync(chromium.executablePath())) ok('Playwright and its browser');
    else bad('The Playwright browser is missing', 'Run: npx playwright install chromium');
  } catch {
    bad('Playwright is not installed', 'Run: npm install');
  }
}

async function checkModel(config: ResolvedConfig, ok: Report, bad: Problem) {
  if (config.provider === 'ollama') {
    let models: { name: string; capabilities?: string[]; details?: { parameter_size?: string } }[];
    try {
      models = (await (await fetch(`${ollamaUrl()}/api/tags`, { signal: AbortSignal.timeout(5000) })).json()).models ?? [];
      ok('Ollama is running');
    } catch {
      return bad('Ollama is not running', 'Open the Ollama app, or install it from https://ollama.com/download');
    }
    const wanted = config.model.includes(':') ? config.model : `${config.model}:latest`;
    const model = models.find((m) => m.name === wanted) as { name: string; capabilities?: string[]; details?: { parameter_size?: string } } | undefined;
    if (!model) return bad(`The model ${config.model} is not downloaded`, `Run: ollama pull ${config.model}`);
    if (model.capabilities && !model.capabilities.includes('tools')) {
      return bad(`${config.model} cannot use tools`, 'Choose a model with the "tools" label on https://ollama.com/search?c=tools');
    }
    const notes = readCpuNotes();
    const note = notes[config.model];
    if (note && process.argv.includes('--retry-gpu')) {
      delete notes[config.model];
      writeCpuNotes(notes);
      ok(`${config.model} will try the graphics card again on the next run`);
    } else if (note) {
      ok(`${config.model} runs on the CPU on this computer: it crashed on the graphics card on ${note.date} (${note.reason})`);
      console.log(`   → After updating Ollama or the graphics driver, try the graphics card again: npx testwhisper doctor --retry-gpu  (saved in ${GPU_FILE})`);
    }
    const size = parseFloat(model.details?.parameter_size ?? '');
    if (size && size < 3) {
      return bad(`${config.model} is too small to use the browser tools reliably`, `Use llama3.2:3b or bigger in ai.config. Run: ollama pull llama3.2:3b`);
    }
  }
  console.log('⏳ Asking the AI to use a tool (the first time can take a minute)...');
  const start = Date.now();
  try {
    const reply = await askModel(config, [{ role: 'user', content: 'Click the Save button.' }], {
      clickElement: { description: 'Clicks a button by its text', input: { label: 'string' }, run: async () => {} },
    });
    const seconds = ((Date.now() - start) / 1000).toFixed(1);
    if (reply.toolCalls[0]?.name === 'clickElement') ok(`The AI answered and used a tool (${seconds}s)`);
    else bad('The AI answered, but did not use the tool', 'Use a stronger model in ai.config, for example llama3.2:3b (or qwen3:8b if the computer has 8 GB of free memory)');
  } catch (error) {
    bad('The AI did not work', (error as Error).message);
  }
}

async function checkKnowledge(dir: string, config: ResolvedConfig, ok: Report, bad: Problem) {
  const folder = require('node:path').resolve(dir, config.knowledge.folder);
  if (!fs.existsSync(folder)) return ok(`No ${config.knowledge.folder}/ folder: the AI works without notes`);
  const notes = fs.readdirSync(folder, { recursive: true }).filter((f) => /\.(md|txt)$/i.test(String(f)) && !/readme/i.test(String(f))).length;
  if (config.knowledge.search !== 'ollama') return ok(`Notes for the AI: ${notes} file(s) in ${config.knowledge.folder}/, found by keywords`);
  try {
    const tags = await (await fetch(`${ollamaUrl()}/api/tags`, { signal: AbortSignal.timeout(5000) })).json();
    const name = config.knowledge.embeddingModel;
    const wanted = name.includes(':') ? name : `${name}:latest`;
    if ((tags.models ?? []).some((m: { name: string }) => m.name === wanted)) ok(`Notes for the AI: ${notes} file(s), found by meaning with ${name}`);
    else bad(`The embedding model ${name} is not downloaded`, `Run: ollama pull ${name}  (or set knowledge.search to 'keywords' in ai.config)`);
  } catch {
    bad('Notes search by meaning needs Ollama, and it is not running', "Open Ollama, or set knowledge: { search: 'keywords' } in ai.config");
  }
}
