import fs from 'node:fs';
import path from 'node:path';

/**
 * Layer 5 of healing: fixes the AI found, shared by all tests.
 * When 80 tests fail on "Click Log in", the first one finds "Sign in" and the other 79 use that fix without AI.
 * QA can accept or reject each fix with: npx testwhisper review
 */
export type Heal = {
  /** Page path where the step failed, for example /login */
  page: string;
  tool: string;
  /** What the step looked for before, and what works now */
  from: Record<string, unknown>;
  to: Record<string, unknown>;
  status: 'new' | 'accepted' | 'rejected';
  date: string;
  /** How many steps used this fix */
  used: number;
};

const FILE = 'heals.json';
const fileIn = (dir: string) => path.join(dir, FILE);

export function readHeals(dir: string): Heal[] {
  try {
    return JSON.parse(fs.readFileSync(fileIn(dir), 'utf8'));
  } catch {
    return [];
  }
}

export function writeHeals(dir: string, heals: Heal[]) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(fileIn(dir), `${JSON.stringify(heals, null, 2)}\n`);
}

/** Only what identifies the element: the name the step used, not the hidden saved locators */
const visible = (args: Record<string, unknown>) => Object.fromEntries(Object.entries(args).filter(([key]) => !key.startsWith('_')));
const same = (a: Record<string, unknown>, b: Record<string, unknown>) => JSON.stringify(visible(a)) === JSON.stringify(visible(b));
export const pagePath = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
};

export function findHeal(dir: string, url: string, tool: string, args: Record<string, unknown>): Heal | undefined {
  return readHeals(dir).find((heal) => heal.status !== 'rejected' && heal.page === pagePath(url) && heal.tool === tool && same(heal.from, args));
}

export function addHeal(dir: string, heal: Omit<Heal, 'status' | 'date' | 'used'>): Heal {
  const heals = readHeals(dir);
  const existing = heals.find((h) => h.page === heal.page && h.tool === heal.tool && same(h.from, heal.from));
  if (existing) return existing;
  const added: Heal = { ...heal, from: visible(heal.from), status: 'new', date: new Date().toISOString().slice(0, 10), used: 0 };
  writeHeals(dir, [...heals, added]);
  return added;
}

export function countUse(dir: string, heal: Heal) {
  const heals = readHeals(dir);
  const match = heals.find((h) => h.page === heal.page && h.tool === heal.tool && same(h.from, heal.from));
  if (match) {
    match.used++;
    writeHeals(dir, heals);
  }
}

export const describeArgs = (args: Record<string, unknown>) =>
  Object.values(visible(args))
    .map((value) => JSON.stringify(value))
    .join(', ');

/** A fix written as a sentence, so the AI can also learn from it as a note */
export const healNote = (heal: Heal) => `On page ${heal.page}, ${heal.tool}(${describeArgs(heal.from)}) no longer works: use ${heal.tool}(${describeArgs(heal.to)}) instead.`;
