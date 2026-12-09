import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AiStep } from './agent';

/**
 * Steps of instructions that passed, saved as readable files in .testwhisper/. Commit them to git.
 * Repeating them needs no AI: it is fast, free, and the same every time.
 */
export type SavedStep = Pick<AiStep, 'tool' | 'args' | 'target'>;

// Only looking around. Not needed when the steps are already known.
const LOOKING = ['getPageElements'];
// The AI judged the text itself, so repeating the steps would not check anything
const NEEDS_AI = ['readPageText'];

function fileFor(dir: string, instruction: string, baseURL: string) {
  const hash = createHash('sha256').update(`${baseURL}\n${instruction.trim()}`).digest('hex').slice(0, 10);
  const words = instruction.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  return path.join(dir, `${words || 'steps'}-${hash}.json`);
}

export function readSavedSteps(dir: string, instruction: string, baseURL: string): SavedStep[] {
  const file = fileFor(dir, instruction, baseURL);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).steps : [];
}

export function saveSteps(dir: string, instruction: string, baseURL: string, steps: AiStep[]) {
  const file = fileFor(dir, instruction, baseURL);
  if (steps.some((step) => NEEDS_AI.includes(step.tool))) return fs.rmSync(file, { force: true });
  const useful = steps.filter((step) => step.result.startsWith('SUCCESS') && !LOOKING.includes(step.tool)).map(({ tool, args, target }) => ({ tool, args, ...(target && { target }) }));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ instruction: instruction.trim(), steps: useful }, null, 2)}\n`);
}
