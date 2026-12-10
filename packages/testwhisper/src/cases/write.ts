import fs from 'node:fs';
import path from 'node:path';
import type { ResolvedConfig } from '../config';
import { notesFor } from '../knowledge';
import { askModel } from '../llm';
import { fromText } from './load';
import { isCheck } from './words';

/**
 * Help while writing test cases in .md (and .txt) files.
 *   lintCases     checks a file against simple rules. No AI, so it is instant and works offline.
 *   writeCases    writes new test cases from acceptance criteria or a ticket.
 *   completeCases writes the steps of empty test cases and adds the cases that are missing.
 *   suggestNext   the next line at the cursor, for editors (autocomplete).
 * Everything the AI writes is in the same format the runner understands, so it can run right away.
 */

// ---------------------------------------------------------------- rules (no AI)

export type Issue = {
  line: number;
  level: 'error' | 'warning' | 'tip';
  rule: string;
  message: string;
};

export type Block = { title: string; line: number; steps: { text: string; line: number }[] };

export const HEADING = /^#{1,6}\s+(.*)$/;
const SECTION = /^#{2,6}\s+(steps?|expected( results?)?|preconditions?|notes?)\s*:?$/i;
export const NUMBERING = /^([-*•]|\d+[.)])\s*/;
// Words that say nothing exact about the result: "works fine", "as expected", "successfully"
const VAGUE = /\b(works?|working|fine|ok(ay)?|as expected|properly|correctly|correct|successful(ly)?|without (any )?(issues?|errors?|problems?)|no issues?)\b/i;
const SECRET_FIELD = /\b(password|passcode|pin|otp|secret|token|api key|cvv|card number)\b/i;
const ACTIONS = /\b(click|tap|type|enter|fill|choose|select|tick|untick|press|open|go to|hover|scroll|upload)\b/gi;
const NEGATIVE = /@negative|\b(invalid|wrong|empty|missing|error|not allowed|blocked|fails?|without|incorrect|expired|too (long|short|many))\b/i;
const BOUNDARY = /@boundary|\b(max(imum)?|min(imum)?|limit|boundary|longest|shortest|zero|\d+ characters?)\b/i;

/** Test cases with the line number of each step, for messages that point to a line. */
export function blocks(text: string): Block[] {
  const result: Block[] = [];
  let current: Block | undefined;
  let inComment = false;
  const lines = text.split(/\r?\n/);
  let start = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.indexOf('---', 1);
    if (end > 0) start = end + 1;
  }
  for (let i = start; i < lines.length; i++) {
    const line = lines[i].trim();
    if (inComment || line.startsWith('<!--')) {
      inComment = !line.includes('-->');
      continue;
    }
    if (!line || line.startsWith('>') || line.startsWith('//') || /^[-=]{3,}$/.test(line) || SECTION.test(line)) continue;
    const heading = line.match(HEADING);
    if (heading) {
      current = { title: heading[1].trim(), line: i + 1, steps: [] };
      result.push(current);
      continue;
    }
    if (!current || /^[\w\s]{1,30}:$/.test(line) || /^(preconditions?|notes?)\s*[:-]/i.test(line)) continue;
    current.steps.push({ text: line.replace(NUMBERING, ''), line: i + 1 });
  }
  return result;
}

const withoutQuotes = (line: string) => line.replace(/"[^"]*"|“[^”]*”|'[^']*'/g, '""');
const asCheck = (line: string) => line.replace(/^expected(\s+results?)?\s*[:-]\s*/i, 'Check that ');

/** Checks one .md or .txt file. Errors stop a test from running well; warnings make it weak; tips are about coverage. */
export function lintCases(text: string): Issue[] {
  const issues: Issue[] = [];
  const add = (line: number, level: Issue['level'], rule: string, message: string) => issues.push({ line, level, rule, message });
  const found = blocks(text);
  if (!found.length) {
    add(1, 'error', 'no-cases', 'No test case found. Start each one with a heading: # Log in');
    return issues;
  }

  const titles = new Map<string, number>();
  for (const block of found) {
    const key = block.title.toLowerCase().replace(/@[\w-]+/g, '').trim();
    if (titles.has(key)) add(block.line, 'warning', 'duplicate-title', `Same title as line ${titles.get(key)}. Give each test case its own name.`);
    else titles.set(key, block.line);

    if (!block.steps.length) {
      add(block.line, 'error', 'no-steps', `"${block.title}" has no steps. Run: npx testwhisper cases complete <file>`);
      continue;
    }
    const checks = block.steps.filter((step) => isCheck(asCheck(step.text)) || /^expected/i.test(step.text));
    if (!checks.length) add(block.line, 'warning', 'no-check', `"${block.title}" never checks the result. Add a line such as: Check that "Saved" appears`);

    for (const step of block.steps) {
      const line = step.text;
      const plain = withoutQuotes(line);
      const isExpected = /^expected/i.test(line) || isCheck(asCheck(line));
      if (isExpected && VAGUE.test(plain) && !/"[^"]+"|“[^”]+”/.test(line)) {
        add(step.line, 'warning', 'vague-check', 'Not exact enough to check. Name the text the user sees: Check that "Order placed" appears');
      }
      const typed = line.match(/^(type|enter|fill( in)?)\s+["“]([^"”]+)["”]\s+(in|into)\s+(.+)$/i);
      if (typed && SECRET_FIELD.test(typed[5])) {
        // A wrong password in a negative test is test data, not a secret
        if (!NEGATIVE.test(block.title)) {
          add(step.line, 'warning', 'password-in-text', `A real password must not be in a test case. Put it in .env and write: Type the secret TEST_PASSWORD in ${typed[5].replace(/\.$/, '')}`);
        }
      } else if (/^(type|enter|fill)\b/i.test(line) && !/["“]/.test(line) && !/\bsecret\b/i.test(line)) {
        add(step.line, 'warning', 'no-test-data', 'Give the exact value in quotes: Type "Sam Lee" in Full Name');
      }
      if (/^(click|tap|press|hover( over)?)( on)?\s+(the |a |an )?(\w+\s+)?(button|link|icon|element|thing|it|this|that|here)\.?$/i.test(line)) {
        add(step.line, 'warning', 'vague-target', 'Use the name on the screen: Click "Save changes"');
      }
      if ((plain.match(ACTIONS) ?? []).length >= 3) add(step.line, 'warning', 'many-actions', 'Several actions in one line. One action per line is more reliable.');
    }
  }

  // Coverage: a happy path alone is not enough
  if (!found.some((block) => NEGATIVE.test(block.title) || block.steps.some((step) => /\berror\b/i.test(step.text)))) {
    add(1, 'tip', 'no-negative', 'No negative test case yet (wrong input, empty field, error message). Run: npx testwhisper cases complete <file>');
  }
  if (found.length >= 3 && !found.some((block) => BOUNDARY.test(block.title))) {
    add(1, 'tip', 'no-boundary', 'No boundary test case yet (longest value, limit, zero).');
  }
  return issues.sort((a, b) => a.line - b.line);
}

// ---------------------------------------------------------------- AI

export type WriteContext = { config: ResolvedConfig; projectDir: string };

export const FORMAT = (config: ResolvedConfig) => `Write test cases in this Markdown format, and nothing else:

# <short title of what is tested> <optional tags: @negative @boundary @smoke>
1. Open <path, for example /login>
2. <one action per line, with the names the user sees on the screen>
Expected: "<exact text the user sees>" appears

Rules:
- One action per line. Actions: Open, Click, Type "<value>" in <field>, Choose "<option>" in <dropdown>, Tick, Untick, Press <key>, Hover over, Scroll.
- Always give concrete test data in quotes: Type "sam.lee@example.com" in Email. Never "a valid email".
- Every test case ends with at least one exact check: Check that "<text>" appears, or Expected: "<text>" appears.
- Never vague results such as "works", "as expected", "successfully" or "correctly".
- Passwords are never written. Use: Type the secret ${config.secrets[0] ?? 'TEST_PASSWORD'} in Password.${config.secrets.length > 1 ? ` Other secrets: ${config.secrets.slice(1).join(', ')}.` : ''}
- Paths start with /. The website is ${config.baseURL}.
- Cover: the happy path, negative cases (wrong or empty input, error messages), boundaries (limits, longest and shortest values), and roles or states when the text mentions them.
- No introduction, no explanation, no code fences. Only the test cases.`;

/** The AI sometimes adds a sentence or code fences around the Markdown. Only the test cases are kept. */
export function cleanReply(reply: string): string {
  let text = reply.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^```[\w-]*[ \t]*(\r?\n|$)/gm, '').trim();
  const first = text.search(/^#{1,6}\s/m);
  if (first > 0) text = text.slice(first);
  if (first < 0) return '';
  return text.replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

async function ask(context: WriteContext, task: string, query: string): Promise<string> {
  const { config, projectDir } = context;
  const notes = await notesFor(query, projectDir, config, path.join(projectDir, '.testwhisper')).catch(() => '');
  const reply = await askModel(config, [
    { role: 'system', content: `You are a senior QA engineer who writes clear, exact manual test cases that an AI can also run in a browser.\n\n${FORMAT(config)}` },
    { role: 'user', content: `${notes ? `Notes about the application:\n${notes}\n\n` : ''}${task}` },
  ]);
  return reply.content;
}

/** New test cases from acceptance criteria, a Jira ticket or a short description. */
export async function writeCases(context: WriteContext, requirement: string, options: { count?: number } = {}): Promise<string> {
  const count = options.count ? ` Write about ${options.count} test cases.` : ' Write as many test cases as the requirement needs, and no more.';
  const text = cleanReply(await ask(context, `Write test cases for this requirement.${count}\n\nRequirement:\n${requirement.trim()}`, requirement));
  if (!fromText(text, 'new.md').length) throw new Error('The AI did not write any test case with steps. Try again, or use a bigger model.');
  return text;
}

const titleKey = (title: string) => title.toLowerCase().replace(/@[\w-]+/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export type Completion = { text: string; filled: string[]; added: string[] };

/**
 * Writes the steps of test cases that have only a title, and adds the test cases that are missing.
 * Existing steps are never changed. New test cases are marked with a comment, so they are easy to review.
 */
export async function completeCases(context: WriteContext, text: string, options: { requirement?: string } = {}): Promise<Completion> {
  const existing = blocks(text);
  const empty = existing.filter((block) => !block.steps.length).map((block) => block.title);
  const task = [
    'Here is a test case file. Do two things:',
    empty.length ? `1. Write the steps of these test cases, which have only a title. Keep each title exactly as it is: ${empty.map((t) => `"${t}"`).join(', ')}` : '1. (Every test case already has steps.)',
    '2. Add the test cases that are missing: negative cases, boundaries, other roles or states. Do not repeat a test case that is already there.',
    'Reply with only the test cases you wrote (the filled ones and the new ones), not the ones that are already complete.',
    options.requirement ? `\nRequirement:\n${options.requirement.trim()}` : '',
    `\nThe file:\n${text.trim()}`,
  ].join('\n');
  const reply = cleanReply(await ask(context, task, `${existing.map((b) => b.title).join(' ')} ${options.requirement ?? ''}`));

  const lines = text.replace(/\s+$/, '').split(/\r?\n/);
  const filled: string[] = [];
  const added: string[] = [];
  const known = new Set(existing.map((block) => titleKey(block.title)));
  const appended: string[] = [];
  // Insert from the bottom up, so the line numbers above stay right
  const inserts: { at: number; steps: string[] }[] = [];
  for (const written of fromText(reply, 'reply.md')) {
    const target = existing.find((block) => !block.steps.length && titleKey(block.title) === titleKey(written.title));
    const steps = written.steps.map((step, i) => (step.startsWith('Check that ') || /^expected/i.test(step) ? step : `${i + 1}. ${step}`));
    if (target) {
      if (filled.includes(target.title)) continue;
      inserts.push({ at: target.line, steps });
      filled.push(target.title);
    } else if (!known.has(titleKey(written.title))) {
      known.add(titleKey(written.title));
      appended.push('', '<!-- Suggested by testwhisper: review it, then delete this line -->', `# ${written.title}`, ...steps);
      added.push(written.title);
    }
  }
  for (const { at, steps } of inserts.sort((a, b) => b.at - a.at)) lines.splice(at, 0, ...steps);
  return { text: [...lines, ...appended].join('\n') + '\n', filled, added };
}

/**
 * The next line at the cursor, for autocomplete in an editor.
 * line is 1-based: the line being written (it may be empty or half written).
 * Returns the full text for that line, or '' when there is nothing good to suggest.
 */
export async function suggestNext(context: WriteContext, text: string, line: number): Promise<string> {
  const lines = text.split(/\r?\n/);
  const current = (lines[line - 1] ?? '').trim();
  // Only the test case at the cursor matters: from its heading to the cursor
  let start = line - 1;
  while (start > 0 && !HEADING.test(lines[start].trim())) start--;
  if (!HEADING.test(lines[start]?.trim() ?? '')) return '';
  const before = lines.slice(start, line - 1).join('\n');
  const task = [
    'Here is a test case that is being written:',
    before,
    current ? `The line being written starts with: ${current}` : 'The next line is empty.',
    'Reply with only the next line (one step, or the Expected line), complete, in the same style. No explanation.',
  ].join('\n');
  const reply = await askModel(context.config, [
    { role: 'system', content: `You complete manual test cases line by line.\n\n${FORMAT(context.config)}` },
    { role: 'user', content: task },
  ]);
  const next =
    reply.content
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/```[\w-]*/g, '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ?? '';
  if (!next || HEADING.test(next)) return '';
  // Keep the user's numbering style
  const numbered = lines.slice(start + 1, line - 1).filter((l) => /^\d+[.)]/.test(l.trim())).length;
  const bare = next.replace(NUMBERING, '');
  return numbered && !/^(expected|check that)/i.test(bare) ? `${numbered + 1}. ${bare}` : bare;
}

// ---------------------------------------------------------------- files

/** All .md and .txt files under a path (one file, or a folder and its subfolders). Names starting with _ and READMEs are skipped. */
export function writableCaseFiles(target: string): string[] {
  if (!fs.existsSync(target)) return [];
  if (fs.statSync(target).isFile()) return [target];
  return fs
    .readdirSync(target, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(md|txt)$/i.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name))
    .filter((file) => !path.relative(target, file).split(path.sep).some((part) => part.startsWith('_') || /^readme\./i.test(part)))
    .sort();
}
