import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import type { Problem } from './cases/runner';
import { directAction } from './cases/direct';
import { isCheck } from './cases/words';
import { recordRun, type RunEntry } from './reports-index';

/**
 * npx testwhisper fix [playwright options]
 *
 * Runs the tests, reads what failed (the reporter's testwhisper-run.json, not the terminal text),
 * fixes what is safe to fix, and runs only the failed tests again, up to 3 rounds.
 *
 *   Fixed by itself   a step that names something no longer on the page, when one name on the page is clearly
 *                     the same thing ('Click "Sign in"' → 'Click "Log in"'). The old file is kept in a backup.
 *                     Missing packages: npm install.
 *   Never changed     a check ("Check that…", "Expected:"). A failed check may be a real bug: changing it would hide it.
 *                     It goes to the bug report instead.
 *   Left to you       steps with no clear match (with the names that ARE on the page), blocked steps, AI problems, timeouts.
 */

type Found = Problem & { count: number; tests: string[] };
type Run = {
  finished: string;
  rootDir: string;
  counts: { passed: number; failed: number; flaky: number; skipped: number };
  problems: Found[];
  otherFailures: { test: string; file: string; line: number; status: string; error: string }[];
};
export type Change = { file: string; test: string; from: string; to: string; why: string };
export type Todo = { kind: 'bug' | 'step' | 'check' | 'blocked' | 'ai' | 'timeout' | 'other'; text: string; hint?: string };

const TEXT_FILES = ['.md', '.txt', '.feature'];
const HELP = `testwhisper fix [options] [playwright options]

Runs your tests, fixes what is safe to fix, and runs the failed tests again (up to 3 rounds).
Checks are never changed: a failed check may be a real bug.

  --last        Do not run first: start from the last run's results
  --ask         Ask before each change
  --dry-run     Show what would change, change nothing
  --rounds <n>  Rounds of fix and run again (default 3)

Examples:
  npx testwhisper fix --project=ai          the test cases
  npx testwhisper fix --last                fix the run you just did
`;

// ---------------------------------------------------------------- matching a step to the page

const normal = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]++;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

/** How alike two names are, from 0 to 1 */
export function likeness(a: string, b: string): number {
  const x = normal(a);
  const y = normal(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  // "Sign in" and "Sign in to your account": the same button with more words
  if (short.length >= 3 && new RegExp(`(^| )${short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`).test(long) && long.split(' ').length <= short.split(' ').length + 3) return 0.85;
  const words = (s: string) => new Set(s.split(' '));
  const [wx, wy] = [words(x), words(y)];
  const shared = [...wx].filter((w) => wy.has(w)).length / new Set([...wx, ...wy]).size;
  return Math.max(1 - distance(x, y) / Math.max(x.length, y.length), shared * 0.9);
}

/** The one name on the page that is clearly the same thing, or null when none is, or two are equally close */
export function closestName(name: string, names: string[]): { name: string; score: number } | null {
  const ranked = [...new Set(names)]
    .filter((candidate) => normal(candidate) !== normal(name))
    .map((candidate) => ({ name: candidate, score: likeness(name, candidate) }))
    .sort((a, b) => b.score - a.score);
  const [best, second] = ranked;
  if (!best || best.score < 0.6) return null;
  if (second && best.score - second.score < 0.1) return null;
  return best;
}

/** Names on the page that look most like the one in the step, for a person to choose from */
export function nearNames(name: string, names: string[], count = 5): string[] {
  return [...new Set(names)]
    .map((candidate) => ({ candidate, score: likeness(name, candidate) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, count)
    .map((x) => x.candidate);
}

/** The name a step acts on: 'Click "Sign in"' → Sign in */
function stepTarget(step: string): string | null {
  const action = directAction(step);
  if (!action) return null;
  const args = action.args as Record<string, string | boolean>;
  const target = args.label ?? args.field ?? args.dropdown;
  return typeof target === 'string' ? target : null;
}

/** What to do about one problem: a change that is safe to make, or something for a person */
export function planFor(problem: Found): { change?: Change; todo?: Todo } {
  const where = `${problem.file} › ${problem.test}`;
  if (problem.kind === 'possible-bug' || isCheck(problem.step)) {
    const exact = /"[^"]+"|“[^”]+”/.test(problem.step);
    if (!exact && problem.elements?.length) {
      const headings = problem.elements.filter((name) => name.split(' ').length >= 2).slice(0, 3);
      return { todo: { kind: 'check', text: `${where}: the check "${problem.step}" failed. It says no exact text, so the AI had to judge it.`, hint: `Name the text to look for, for example: Check that "${headings[0] ?? problem.elements[0]}" appears` } };
    }
    return { todo: { kind: 'bug', text: `${where}: "${problem.step}" — ${problem.reason.split('\n')[0]}`, hint: 'Possible bug: check the application. The bug report is ready for Jira. The check was not changed.' } };
  }
  if (problem.kind === 'blocked') return { todo: { kind: 'blocked', text: `${where}: "${problem.step}" — ${problem.reason.split('\n')[0]}`, hint: 'Allowed in ai.config or the file settings, only if it is safe (a test site).' } };
  if (problem.kind === 'ai-problem') return { todo: { kind: 'ai', text: `${where}: ${problem.reason.split('\n')[0]}`, hint: 'Run: npx testwhisper doctor' } };

  // needs-update: the step names something the page no longer has
  const target = stepTarget(problem.step);
  const names = problem.elements ?? [];
  if (target && names.length) {
    const match = closestName(target, names);
    if (match && TEXT_FILES.includes(path.extname(problem.file).toLowerCase()) && !problem.row) {
      const to = replaceName(problem.step, target, match.name);
      if (to) return { change: { file: problem.file, test: problem.test, from: problem.step, to, why: `"${target}" is not on the page; "${match.name}" is (${Math.round(match.score * 100)}% alike)` } };
    }
    const near = nearNames(target, names);
    return { todo: { kind: 'step', text: `${where}: "${problem.step}" — "${target}" is not on the page.`, hint: near.length ? `On the page now: ${near.map((n) => `"${n}"`).join(', ')}` : undefined } };
  }
  return { todo: { kind: 'step', text: `${where}: "${problem.step}" — ${problem.reason.split('\n')[0]}`, hint: names.length ? `On the page now: ${names.slice(0, 8).map((n) => `"${n}"`).join(', ')}` : undefined } };
}

/** The step with one name swapped, keeping the quotes the person used */
export function replaceName(step: string, from: string, to: string): string | null {
  for (const [open, close] of [['"', '"'], ['“', '”']]) {
    const quoted = `${open}${from}${close}`;
    if (step.includes(quoted)) return step.replace(quoted, `${open}${to}${close}`);
  }
  const at = step.indexOf(from);
  if (at < 0) return null;
  // An unquoted name becomes quoted: the new name may have more words
  return `${step.slice(0, at)}"${to}"${step.slice(at + from.length)}`;
}

/**
 * Writes a change into the test case file, only inside that test case, and only on lines that are steps
 * (never on a check). Returns false when the line is not found as written (data rows, generated steps).
 */
export function applyChange(projectDir: string, change: Change, backupDir: string): boolean {
  const file = path.resolve(projectDir, change.file);
  if (!fs.existsSync(file)) return false;
  const text = fs.readFileSync(file, 'utf8');
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const title = change.test.replace(/\s+@\S+/g, '').trim();
  const heading = (line: string) => /^\s*(#{1,6}\s|(scenario|scenario outline|test case|tc-?\d+)\b)/i.test(line);
  let start = lines.findIndex((line) => heading(line) && line.includes(title));
  if (start < 0) start = 0;
  let end = lines.findIndex((line, i) => i > start && heading(line));
  if (end < 0) end = lines.length;
  let changed = false;
  for (let i = start; i < end; i++) {
    const body = lines[i].replace(/^\s*(?:\d+[.)]|[-*+]|(?:given|when|then|and|but)\b)\s*/i, '');
    if (isCheck(body) || /^\s*expected\b/i.test(lines[i])) continue;
    if (lines[i].includes(change.from)) {
      lines[i] = lines[i].replace(change.from, change.to);
      changed = true;
    }
  }
  if (!changed) return false;
  const backup = path.join(backupDir, change.file);
  if (!fs.existsSync(backup)) {
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.copyFileSync(file, backup);
  }
  fs.writeFileSync(file, lines.join(newline));
  return true;
}

/** Advice for a failure that is not a testwhisper step: a timeout, a crash, an error in a spec file */
export function adviceFor(failure: Run['otherFailures'][number]): Todo {
  const text = `${failure.file}:${failure.line} › ${failure.test} (${failure.status})`;
  if (failure.status === 'timedOut' || /timeout .*exceeded/i.test(failure.error))
    return { kind: 'timeout', text, hint: 'Too slow. A local model on the CPU is slow: try the graphics card (npx testwhisper doctor --retry-gpu), a smaller or cloud model, or more time (timeout in playwright.config).' };
  if (/ECONNREFUSED|fetch failed|11434/i.test(failure.error)) return { kind: 'ai', text, hint: 'The AI service is not running. Start Ollama, or run: npx testwhisper doctor' };
  if (/Cannot find module|ERR_MODULE_NOT_FOUND/i.test(failure.error)) return { kind: 'other', text, hint: 'A package is missing: npm install' };
  return { kind: 'other', text: `${text}: ${failure.error.split('\n')[0]}` };
}

// ---------------------------------------------------------------- running

function findRunFile(projectDir: string): string | null {
  const candidates = ['reports/test-results', 'test-results']
    .map((dir) => path.join(projectDir, dir, 'testwhisper-run.json'))
    .filter((file) => fs.existsSync(file))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return candidates[0] ?? null;
}

function playwright(projectDir: string, args: string[]): number {
  const result = spawnSync('npx', ['playwright', 'test', ...args], { cwd: projectDir, stdio: 'inherit', shell: process.platform === 'win32' });
  return result.status ?? 1;
}

/** Missing packages are the one setup problem fixed without asking: npm install changes no test */
function setupFix(projectDir: string, log: string[]): void {
  const missing = ['@playwright/test', 'testwhisper'].filter((name) => fs.existsSync(path.join(projectDir, 'package.json')) && !fs.existsSync(path.join(projectDir, 'node_modules', name, 'package.json')));
  if (!missing.length) return;
  console.log(`📦 ${missing.join(' and ')} not installed: npm install`);
  spawnSync('npm', ['install'], { cwd: projectDir, stdio: 'inherit', shell: process.platform === 'win32' });
  log.push(`Installed the missing packages (${missing.join(', ')})`);
}

export async function runFix(projectDir: string, argv: string[]): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(HELP);
    return 0;
  }
  const own = new Set(['--last', '--ask', '--dry-run', '--rounds']);
  const roundsAt = argv.indexOf('--rounds');
  const rounds = roundsAt >= 0 ? Number(argv[roundsAt + 1]) : 3;
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10) throw new Error('--rounds must be a whole number from 1 to 10.');
  const pwArgs = argv.filter((arg, i) => !own.has(arg) && !(roundsAt >= 0 && i === roundsAt + 1) && arg !== '--');
  const ask = argv.includes('--ask');
  const dryRun = argv.includes('--dry-run');
  const startedAt = Date.now();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const backupDir = path.join(projectDir, 'reports', 'fix-backups', stamp);
  const applied: Change[] = [];
  const setupLog: string[] = [];
  let todos: Todo[] = [];
  let last: Run | null = null;

  setupFix(projectDir, setupLog);
  const prompt = ask && process.stdin.isTTY ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;

  try {
    for (let round = 1; round <= rounds; round++) {
      if (round > 1 || !argv.includes('--last')) {
        console.log(`\n▶️  Round ${round}: ${round === 1 ? 'running the tests' : 'running the failed tests again'}\n`);
        const started = Date.now();
        playwright(projectDir, round === 1 ? pwArgs : [...pwArgs, '--last-failed']);
        const file = findRunFile(projectDir);
        if (!file || fs.statSync(file).mtimeMs < started - 1000) {
          console.log('\n⚠️  No results from testwhisper. Add its reporter to playwright.config:\n   reporter: [[\'list\'], [\'html\'], [\'testwhisper/reporter\']]');
          return 1;
        }
      }
      const file = findRunFile(projectDir);
      if (!file) {
        console.log('No test results yet. Run without --last, or run your tests first.');
        return 1;
      }
      last = JSON.parse(fs.readFileSync(file, 'utf8')) as Run;
      if (!last.counts.failed) break;

      const changes: Change[] = [];
      todos = [];
      for (const problem of last.problems) {
        const { change, todo } = planFor(problem);
        if (change && !changes.some((c) => c.file === change.file && c.from === change.from)) changes.push(change);
        if (todo) todos.push(todo);
      }
      todos.push(...last.otherFailures.map(adviceFor));

      console.log(`\n🔧 Round ${round}: ${last.counts.failed} failed. ${changes.length} safe fix(es) found, ${todos.length} for you.`);
      let madeOne = false;
      for (const change of changes) {
        console.log(`\n  ${change.file} › ${change.test}\n  - ${change.from}\n  + ${change.to}\n    (${change.why})`);
        if (dryRun) continue;
        if (prompt && !/^y/i.test(await prompt.question('  Apply it? [y/N] '))) continue;
        if (applyChange(projectDir, change, backupDir)) {
          applied.push(change);
          madeOne = true;
          console.log('  ✅ changed');
        } else console.log('  ⏭️  not changed: the line is not in the file as written');
      }
      if (!madeOne) break;
    }
  } finally {
    prompt?.close();
  }

  const failed = last?.counts.failed ?? 0;
  const tookMs = Date.now() - startedAt;
  printSummary(applied, todos, failed, setupLog, backupDir, dryRun);
  const entry: RunEntry = {
    kind: 'fix',
    when: new Date(startedAt).toISOString(),
    durationMs: tookMs,
    info: [['Rounds', String(rounds)], ['Mode', dryRun ? 'dry run (nothing changed)' : ask ? 'asked before each change' : 'automatic'], ['Playwright options', pwArgs.join(' ') || '(none)']],
    status: failed ? (applied.length ? 'warnings' : 'failed') : 'passed',
    command: `testwhisper fix ${argv.join(' ')}`.trim(),
    summary: `${applied.length} step(s) fixed, ${failed} test(s) still failing`,
    links: [{ label: 'Fix log', file: writeLog(projectDir, applied, failed ? todos : [], setupLog, backupDir) }, ...(applied.length ? [{ label: 'Backups of changed files', file: backupDir }] : [])],
    details: [...applied.map((c) => ({ text: `🔧 ${c.file}: ${c.from} → ${c.to}` })), ...(failed ? todos : []).map((t) => ({ text: `${ICON[t.kind]} ${t.text}${t.hint ? ` — ${t.hint}` : ''}` }))],
  };
  const index = recordRun(projectDir, entry);
  if (index) console.log(`\n📊 All reports, with links: ${path.relative(projectDir, index)}   (open it: npx testwhisper reports)`);
  return failed ? 1 : 0;
}

const ICON: Record<Todo['kind'], string> = { bug: '🐞', step: '🔧', check: '❓', blocked: '🛡️', ai: '🤖', timeout: '⏱️', other: '❌' };

function printSummary(applied: Change[], todos: Todo[], failed: number, setup: string[], backupDir: string, dryRun: boolean) {
  console.log('\n── testwhisper fix ──');
  for (const line of setup) console.log(`📦 ${line}`);
  if (applied.length) console.log(`✅ Fixed ${applied.length} step(s). The old files are in ${path.relative(process.cwd(), backupDir)}`);
  if (dryRun) console.log('(--dry-run: nothing was changed)');
  if (!failed) {
    console.log('🎉 All tests pass.');
    return;
  }
  console.log(`Still failing: ${failed}. For you:`);
  for (const todo of todos) console.log(`${ICON[todo.kind]} ${todo.text}${todo.hint ? `\n   → ${todo.hint}` : ''}`);
}

function writeLog(projectDir: string, applied: Change[], todos: Todo[], setup: string[], backupDir: string): string {
  const file = path.join(projectDir, 'reports', 'testwhisper-fix.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = ['# testwhisper fix', '', `Run: ${new Date().toLocaleString()}`, ''];
  if (setup.length) lines.push('## 📦 Setup', '', ...setup.map((s) => `- ${s}`), '');
  if (applied.length) {
    lines.push('## ✅ Fixed', '', `_Old files: \`${path.relative(projectDir, backupDir).replace(/\\/g, '/')}\`. Undo a fix by copying a file back._`, '');
    for (const c of applied) lines.push(`- \`${c.file}\` › ${c.test}`, `  - was: ${c.from}`, `  - now: ${c.to}`, `  - why: ${c.why}`);
    lines.push('');
  }
  if (todos.length) {
    lines.push('## Still to do', '', '_Not changed by itself: checks are never changed (a failure may be a real bug), and steps with no clear match need you._', '');
    for (const t of todos) lines.push(`- ${ICON[t.kind]} ${t.text}${t.hint ? `\n  - ${t.hint}` : ''}`);
    lines.push('');
  }
  if (!applied.length && !todos.length) lines.push('All tests pass.');
  fs.writeFileSync(file, lines.join('\n'));
  return file;
}
