import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { notesFor } from '../knowledge';
import { askModel } from '../llm';
import { findCaseFiles } from './load';
import { blocks, FORMAT, HEADING, NUMBERING, type WriteContext } from './write';

/**
 * Less typing while writing test cases:
 *   readVocabulary   the real names of buttons, fields, links and pages of the application
 *   quickSuggest     an instant suggestion for the line being typed, with no AI
 *   finishLine       the rest of the line being typed (a title or a step), with the AI
 *   writeSteps       all the steps of a test case that has only a title, with the AI
 *   capturePages     opens pages once and learns their names, so suggestions use them
 */

export type Vocabulary = {
  buttons: string[];
  links: string[];
  /** Fields to type in */
  fields: string[];
  /** Dropdowns to choose from */
  dropdowns: string[];
  /** Checkboxes and radio buttons */
  checks: string[];
  pages: string[];
  texts: string[];
  /** Titles of the test cases already written */
  titles: string[];
};

const PAGES_FILE = (projectDir: string) => path.join(projectDir, '.testwhisper', 'pages.json');
type CapturedPage = { title?: string; buttons: string[]; links: string[]; fields: string[]; dropdowns?: string[]; checks?: string[]; texts: string[] };

const add = (list: string[], value: unknown) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text && text.length <= 60 && !list.includes(text)) list.push(text);
};

/** Names found in saved steps, captured pages and the test cases already written. The most used come first. */
export function readVocabulary(projectDir: string): Vocabulary {
  const vocabulary: Vocabulary = { buttons: [], links: [], fields: [], dropdowns: [], checks: [], pages: [], texts: [], titles: [] };
  const state = path.join(projectDir, '.testwhisper');

  // 1. Pages learned with "testwhisper cases page"
  try {
    const pages: Record<string, CapturedPage> = JSON.parse(fs.readFileSync(PAGES_FILE(projectDir), 'utf8'));
    for (const [page, found] of Object.entries(pages)) {
      add(vocabulary.pages, page);
      for (const key of ['buttons', 'links', 'fields', 'dropdowns', 'checks', 'texts'] as const) for (const name of found[key] ?? []) add(vocabulary[key], name);
    }
  } catch {
    // No pages learned yet
  }

  // 2. Steps that passed: the exact names the AI found on the page
  if (fs.existsSync(state)) {
    for (const file of fs.readdirSync(state).filter((name) => name.endsWith('.json') && !['heals.json', 'pages.json', 'knowledge-index.json'].includes(name))) {
      try {
        for (const step of JSON.parse(fs.readFileSync(path.join(state, file), 'utf8')).steps ?? []) {
          const { tool, args = {}, target = {} } = step;
          if (tool === 'clickElement') add(target.role === 'link' ? vocabulary.links : vocabulary.buttons, target.name ?? args.label);
          if (tool === 'typeText' || tool === 'typeSecret') add(vocabulary.fields, target.label ?? args.field);
          if (tool === 'selectOption') add(vocabulary.dropdowns, target.label ?? args.dropdown);
          if (tool === 'setCheckbox') add(vocabulary.checks, target.label ?? target.name ?? args.label);
          if (tool === 'openWebsite' && args.url) add(vocabulary.pages, safePath(String(args.url)));
          if (tool === 'waitForText') add(vocabulary.texts, args.text);
        }
      } catch {
        // Not a saved steps file
      }
    }
  }

  // 3. What the test cases already say
  for (const file of findCaseFiles(path.join(projectDir, 'tests', 'cases')).filter((name) => /\.(md|txt)$/i.test(name))) {
    for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const line = raw.trim().replace(NUMBERING, '');
      let m;
      if ((m = line.match(/^#{1,6}\s+(.+)$/))) add(vocabulary.titles, m[1]);
      if ((m = line.match(/^(?:open|go to)\s+(\/\S*)/i))) add(vocabulary.pages, m[1]);
      if ((m = line.match(/^click\s+(?:the\s+)?"([^"]+)"/i))) add(vocabulary.buttons, m[1]);
      if ((m = line.match(/^(?:type|enter|fill)\b.*\bin\s+(?:the\s+)?"?([A-Z][\w ]{1,30}?)"?\s*(?:field|box)?\s*$/i))) add(vocabulary.fields, m[1]);
      if ((m = line.match(/^(?:choose|select)\b.*\bin\s+(?:the\s+)?"?([A-Z][\w ]{1,30}?)"?\s*(?:dropdown|list)?\s*$/i))) add(vocabulary.dropdowns, m[1]);
      if ((m = line.match(/^(?:tick|untick|check)\s+"([^"]+)"/i))) add(vocabulary.checks, m[1]);
      if ((m = line.match(/^(?:check that|expected\s*:)\s*"([^"]+)"/i))) add(vocabulary.texts, m[1]);
    }
  }
  return vocabulary;
}

function safePath(url: string): string {
  try {
    const u = new URL(url);
    return u.protocol === 'file:' ? path.basename(u.pathname) : u.pathname || '/';
  } catch {
    return url;
  }
}

/** Example test data for a field, by its name. Passwords are never typed: the secret line is used instead. */
function exampleValue(field: string): string | null {
  const f = field.toLowerCase();
  if (/pass(word|code)|\bpin\b|otp|secret|token/.test(f)) return null;
  if (/e-?mail/.test(f)) return 'sam.lee@example.com';
  if (/phone|mobile/.test(f)) return '9876543210';
  if (/zip|postal|pin ?code/.test(f)) return '600001';
  if (/user ?name|login/.test(f)) return 'demo';
  if (/first name/.test(f)) return 'Sam';
  if (/last name|surname/.test(f)) return 'Lee';
  if (/name/.test(f)) return 'Sam Lee';
  if (/search|find/.test(f)) return 'shoes';
  if (/date/.test(f)) return '2026-12-31';
  if (/message|comment|note|description|feedback/.test(f)) return 'This is a test message';
  if (/amount|price|quantity|qty|count|\bage\b/.test(f)) return '2';
  if (/city/.test(f)) return 'Chennai';
  if (/address/.test(f)) return '12 Anna Salai';
  return 'test';
}

/** The best name for what is half typed: starts with it first, then contains it. */
function pick(names: string[], typed: string): string | undefined {
  const t = typed.toLowerCase();
  return names.find((name) => name.toLowerCase().startsWith(t)) ?? (t ? names.find((name) => name.toLowerCase().includes(t)) : undefined);
}

/** Lines of the test case around the cursor: its heading, the steps above, and whether it has steps below */
function around(lines: string[], index: number) {
  let start = index;
  while (start >= 0 && !HEADING.test(lines[start]?.trim() ?? '')) start--;
  const stepsAbove = start >= 0 ? lines.slice(start + 1, index).map((l) => l.trim()).filter((l) => l && !l.startsWith('<!--')) : [];
  let end = index + 1;
  while (end < lines.length && !HEADING.test(lines[end].trim())) end++;
  const stepsBelow = lines.slice(index + 1, end).map((l) => l.trim()).filter((l) => l && !l.startsWith('<!--'));
  return { start, title: start >= 0 ? lines[start].trim().replace(/^#+\s*/, '') : '', stepsAbove, stepsBelow };
}

/**
 * An instant suggestion for the line being typed, with no AI: the whole line, or '' when there is no good guess.
 * It uses the real names of the application, so "Click" becomes Click "Sign in".
 */
export function quickSuggest(text: string, line: number, vocabulary: Vocabulary): string {
  const lines = text.split(/\r?\n/);
  const index = line - 1;
  const typed = (lines[index] ?? '').replace(/\s+$/, '');
  if (HEADING.test(typed.trim())) return quickTitle(typed, [...blocks(text).map((b) => b.title), ...vocabulary.titles]);
  const { start, stepsAbove } = around(lines, index);
  if (start < 0) return '';
  const numberMatch = typed.trimStart().match(/^(\d+)[.)]\s*/);
  const numbered = stepsAbove.filter((l) => /^\d+[.)]/.test(l)).length;
  const prefix = numberMatch ? numberMatch[0] : numbered || (!stepsAbove.length && !typed.trim()) ? `${numbered + 1}. ` : '';
  const body = typed.trimStart().replace(/^(\d+[.)]\s*|[-*•]\s+)/, '');
  const word = body.toLowerCase();
  const done = (rest: string) => `${prefix}${rest}`;

  // The first step of a test case: open a page
  if (!body && !stepsAbove.length) return done(`Open ${vocabulary.pages[0] ?? '/'}`);
  if (!body) {
    const last = stepsAbove.at(-1)?.replace(NUMBERING, '') ?? '';
    // After typing in a field, the usual next step is the button
    if (/^type\b/i.test(last) && vocabulary.buttons.length) return done(`Click "${mainButton(vocabulary.buttons)}"`);
    if (/^click\b/i.test(last) && !stepsAbove.some((l) => /^(expected|check that)/i.test(l.replace(NUMBERING, '')))) return `Expected: "${vocabulary.texts[0] ?? '...'}" appears`;
    return '';
  }

  let m;
  if ((m = body.match(/^(open|go to)\s*(\/\S*)?$/i))) {
    const page = pick(vocabulary.pages, m[2] ?? '');
    return page ? done(`${m[1]} ${page}`) : '';
  }
  if ((m = body.match(/^click\s*(?:the\s+)?"?([^"]*)$/i))) {
    const name = pick([...vocabulary.buttons, ...vocabulary.links], m[1]);
    return name ? done(`${body.slice(0, 5)} "${name}"`) : '';
  }
  if ((m = body.match(/^type\s*(?:"([^"]*)"?)?\s*$/i)) && !/\bin\b/i.test(body)) {
    const field = vocabulary.fields.find((f) => !stepsAbove.some((s) => s.toLowerCase().includes(`in ${f.toLowerCase()}`))) ?? vocabulary.fields[0];
    if (!field) return '';
    const value = exampleValue(field);
    return value === null ? done(`Type the secret TEST_PASSWORD in ${field}`) : done(`Type "${m[1] || value}" in ${field}`);
  }
  if ((m = body.match(/^(type\s+"[^"]*"\s+in\s*)(.*)$/i))) {
    const field = pick(vocabulary.fields, m[2]);
    return field ? done(`${m[1].replace(/\s*$/, ' ')}${field}`) : '';
  }
  if ((m = body.match(/^(tick|untick)\s*"?([^"]*)$/i))) {
    const name = pick(vocabulary.checks, m[2]);
    return name ? done(`${m[1]} "${name}"`) : '';
  }
  if ((m = body.match(/^(choose|select)\s*(?:"([^"]*)"?)?\s*$/i))) {
    const dropdown = vocabulary.dropdowns[0];
    return dropdown ? done(`${m[1]} "${m[2] || 'option'}" in ${dropdown}`) : '';
  }
  if ((m = body.match(/^((?:choose|select)\s+"[^"]*"\s+in\s*)(.*)$/i))) {
    const dropdown = pick(vocabulary.dropdowns, m[2]);
    return dropdown ? done(`${m[1].replace(/\s*$/, ' ')}${dropdown}`) : '';
  }
  if (/^(expected|check)/i.test(word) && vocabulary.texts.length) {
    return /^expected/i.test(word) ? `Expected: "${vocabulary.texts[0]}" appears` : done(`Check that "${vocabulary.texts[0]}" appears`);
  }
  return '';
}

/** Endings for a title being typed, by its main verb. Checked in order; the first that matches is used. */
const TITLE_ENDINGS: [RegExp, string][] = [
  [/\b(log ?in|sign ?in)\b/i, ' with a valid email and password'],
  [/\b(sign ?up|register|create (an |my )?account)\b/i, ' with valid details'],
  [/\b(search|find|filter)\b/i, ' and see the results'],
  [/\b(delete|remove|cancel)\b/i, ' and check it is gone'],
  [/\b(edit|update|change|rename)\b/i, ' and save the changes'],
  [/\badd\b/i, ' and see it in the list'],
  [/\b(open|load|visit|go to|navigate|view)\b/i, ' and check the page loads'],
  [/\b(submit|send|fill)\b/i, ' with all required fields'],
  [/\b(book|order|buy|checkout|check out|pay|reserve|rent|subscribe)\b/i, ' with valid details'],
];

/**
 * The rest of a test case title being typed, with no AI: a title already written elsewhere that starts the same,
 * or a usual ending for its verb ("# Book a boat trip" → "# Book a boat trip with valid details").
 */
export function quickTitle(typed: string, knownTitles: string[] = []): string {
  const hashes = typed.match(/^\s*#+\s*/)?.[0] ?? '# ';
  const bare = typed.slice(hashes.length).replace(/\s+$/, '');
  if (bare.length < 3) return '';
  const same = knownTitles.find((t) => t.length > bare.length && t.toLowerCase().startsWith(bare.toLowerCase()));
  if (same) return hashes + bare + same.slice(bare.length);
  // Already finished: it has a condition, or ends with punctuation
  if (/\b(with|without|and|when|if|as|using|for|after|before)\b/i.test(bare) || /[.!?:)]$/.test(bare)) return '';
  if (bare.split(/\s+/).length < 2) return '';
  const ending = TITLE_ENDINGS.find(([re]) => re.test(bare))?.[1] ?? ' with valid details';
  return hashes + bare + ending;
}

/** The button that finishes a form: Continue, Submit, Save, Sign in... rather than More or Help */
const MAIN_BUTTON = /^(continue|submit|save|send|next|sign ?in|log ?in|sign ?up|register|book|pay|buy|order|search|confirm|create|add|apply|go|ok|done|finish)\b/i;
const mainButton = (buttons: string[]) => buttons.find((b) => MAIN_BUTTON.test(b)) ?? buttons[0];

/** A title about wrong input: its steps leave a field out and expect an error */
const NEGATIVE = /\b(invalid|wrong|empty|without|missing|blank|error|incorrect|bad|too (long|short))\b/i;

/**
 * All the steps of a test case from its title, instantly and with no AI: open the page, fill its fields with
 * example data, press its button, and check the result. Uses the real names of the application; the tester
 * edits what does not fit. The AI version is writeSteps.
 */
export function quickCase(title: string, vocabulary: Vocabulary): string[] {
  const negative = NEGATIVE.test(title);
  const steps: string[] = [`Open ${vocabulary.pages[0] ?? '/'}`];
  const fields = vocabulary.fields.slice(0, 5);
  fields.forEach((field, i) => {
    if (negative && i === 0) return; // the field left empty
    const value = exampleValue(field);
    steps.push(value === null ? `Type the secret TEST_PASSWORD in ${field}` : `Type "${value}" in ${field}`);
  });
  const button = mainButton(vocabulary.buttons);
  if (button) steps.push(`Click "${button}"`);
  return [...steps.map((s, i) => `${i + 1}. ${s}`), negative ? 'Expected: an error message appears' : 'Expected: a success message appears'];
}

/** What the AI knows about the application, for the prompts */
function knownNames(vocabulary: Vocabulary): string {
  const parts = [
    vocabulary.pages.length && `Pages: ${vocabulary.pages.slice(0, 15).join(', ')}`,
    vocabulary.buttons.length && `Buttons: ${vocabulary.buttons.slice(0, 25).map((b) => `"${b}"`).join(', ')}`,
    vocabulary.links.length && `Links: ${vocabulary.links.slice(0, 20).map((b) => `"${b}"`).join(', ')}`,
    vocabulary.fields.length && `Fields to type in: ${vocabulary.fields.slice(0, 25).join(', ')}`,
    vocabulary.dropdowns.length && `Dropdowns: ${vocabulary.dropdowns.slice(0, 15).join(', ')}`,
    vocabulary.checks.length && `Checkboxes and radio buttons: ${vocabulary.checks.slice(0, 20).map((c) => `"${c}"`).join(', ')}`,
    vocabulary.texts.length && `Texts seen on the pages: ${vocabulary.texts.slice(0, 15).map((t) => `"${t}"`).join(', ')}`,
  ].filter(Boolean);
  return parts.length ? `Names that really exist in the application. Use them exactly:\n${parts.join('\n')}` : '';
}

/**
 * The AI settings for writing help: a short prompt window and a short answer, so a small model on the CPU answers
 * in seconds rather than minutes. The project's own ollamaOptions still win.
 */
const quickAi = (config: WriteContext['config'], answerTokens: number): WriteContext['config'] => ({
  ...config,
  ollamaOptions: { num_ctx: 2048, num_predict: answerTokens, ...config.ollamaOptions },
  knowledge: { ...config.knowledge, search: 'keywords' },
});

const firstLine = (reply: string) =>
  reply
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```[\w-]*/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean) ?? '';

/**
 * The rest of the line being typed, with the AI. Works for a title ("# Load the home page" → "… and check the logo")
 * and for a step. Returns the whole line, starting with what was typed, or '' when there is nothing good to add.
 */
export async function finishLine(context: WriteContext, text: string, line: number): Promise<string> {
  const lines = text.split(/\r?\n/);
  const typed = (lines[line - 1] ?? '').replace(/\s+$/, '');
  if (!typed.trim()) return '';
  const vocabulary = readVocabulary(context.projectDir);
  const isTitle = HEADING.test(typed.trim());
  const { title, stepsAbove } = around(lines, line - 1);
  const otherTitles = blocks(text).map((b) => b.title).filter((t) => t && t !== title).slice(0, 12);
  const task = [
    isTitle ? `A test case title is being typed: "${typed.trim().replace(/^#+\s*/, '')}"` : `A step of the test case "${title}" is being typed: "${typed.trim()}"`,
    !isTitle && stepsAbove.length ? `Steps above it:\n${stepsAbove.join('\n')}` : '',
    otherTitles.length ? `Other test cases in the file: ${otherTitles.join('; ')}` : '',
    knownNames(vocabulary),
    'Reply with only the full line, starting with exactly what was typed, then the words that finish it. Short and exact. No explanation.',
  ]
    .filter(Boolean)
    .join('\n\n');
  const reply = await askModel(quickAi(context.config, 60), [
    { role: 'system', content: `You finish lines of manual test cases while a tester types, to save typing.\n\n${FORMAT(context.config)}` },
    { role: 'user', content: task },
  ]);
  let full = firstLine(reply.content).replace(/^["']|["']$/g, '');
  const bare = typed.trim().replace(/^#+\s*/, '');
  if (isTitle) full = full.replace(/^#+\s*/, '');
  // Must start with what was typed, and add something
  const base = isTitle ? bare : typed.trim();
  if (!full.toLowerCase().startsWith(base.toLowerCase()) || full.length <= base.length + 1) return '';
  return typed + full.slice(base.length);
}

/**
 * All the steps of the test case at the line, which has only a title. Uses the other test cases of the file as examples,
 * the notes about the application and the real names of its pages. Returns the step lines, numbered.
 */
export async function writeSteps(context: WriteContext, text: string, line: number): Promise<string[]> {
  const lines = text.split(/\r?\n/);
  let index = line - 1;
  while (index >= 0 && !HEADING.test(lines[index]?.trim() ?? '')) index--;
  if (index < 0) throw new Error('Put the cursor on a test case title (a line starting with #).');
  const { title, stepsBelow } = around(lines, index + 1);
  if (stepsBelow.length) return [];
  const vocabulary = readVocabulary(context.projectDir);
  const examples = blocks(text)
    .filter((b) => b.steps.length && b.title !== title)
    .slice(0, 2)
    .map((b) => `# ${b.title}\n${b.steps.map((s, i) => (/^(expected|check that)/i.test(s.text) ? s.text : `${i + 1}. ${s.text}`)).join('\n')}`)
    .join('\n\n');
  const config = quickAi(context.config, 300);
  const notes = await notesFor(title, context.projectDir, config, path.join(context.projectDir, '.testwhisper')).catch(() => '');
  const reply = await askModel(config, [
    { role: 'system', content: `You are a senior QA engineer. You write the steps of one manual test case, from its title.\n\n${FORMAT(context.config)}` },
    {
      role: 'user',
      content: [
        `Write the steps of this test case: "${title}"`,
        examples ? `Other test cases of the same file, as examples of the style:\n${examples}` : '',
        knownNames(vocabulary),
        notes ? `Notes about the application:\n${notes}` : '',
        'Reply with only the numbered steps and the Expected line. No title, no explanation.',
      ]
        .filter(Boolean)
        .join('\n\n'),
    },
  ]);
  const steps = reply.content
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```[\w-]*/g, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !HEADING.test(l));
  let n = 0;
  return steps.map((step) => {
    const bare = step.replace(NUMBERING, '');
    return /^(expected|check that)/i.test(bare) ? bare : `${++n}. ${bare}`;
  });
}

/** Opens pages once and learns the names of their buttons, links, fields and headings, for the suggestions. */
export async function capturePages(context: WriteContext, addresses: string[]): Promise<Record<string, CapturedPage>> {
  const { chromium } = require('@playwright/test') as typeof import('@playwright/test');
  const { isAllowedUrl } = require('../guardrails') as typeof import('../guardrails');
  const file = PAGES_FILE(context.projectDir);
  let pages: Record<string, CapturedPage> = {};
  try {
    pages = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // First page
  }
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const address of addresses) {
      // A file of the project, such as practice/form.html, is opened from disk
      const local = !/^[a-z]+:\/\//i.test(address) && fs.existsSync(path.resolve(context.projectDir, address)) && fs.statSync(path.resolve(context.projectDir, address)).isFile();
      const url = local ? pathToFileURL(path.resolve(context.projectDir, address)).href : new URL(address, context.config.baseURL).href;
      if (!local && !isAllowedUrl(url, context.config)) throw new Error(`${url} is not an allowed site (baseURL or allowedHosts in ai.config).`);
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
      const found = await page.evaluate(() => {
        const visible = (el: Element) => {
          const box = (el as HTMLElement).getBoundingClientRect();
          return box.width > 0 && box.height > 0;
        };
        const text = (el: Element) => ((el as HTMLElement).innerText || el.getAttribute('aria-label') || el.getAttribute('value') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
        const names = (selector: string) => [...document.querySelectorAll(selector)].filter(visible).map(text).filter((t) => t && t.length <= 60);
        const fieldName = (el: Element) => {
          const input = el as HTMLInputElement;
          const label = input.labels?.[0];
          const copy = label?.cloneNode(true) as HTMLElement | undefined;
          copy?.querySelectorAll('select, textarea, input').forEach((child) => child.remove());
          return (copy?.textContent || el.getAttribute('aria-label') || input.placeholder || el.getAttribute('name') || '').replace(/\s+/g, ' ').trim().replace(/\s*\*$/, '');
        };
        return {
          title: document.title,
          buttons: names('button, [role=button], input[type=submit], input[type=button]'),
          links: names('a[href]'),
          fields: [...document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]), textarea')].filter(visible).map(fieldName).filter(Boolean),
          dropdowns: [...document.querySelectorAll('select')].filter(visible).map(fieldName).filter(Boolean),
          checks: [...document.querySelectorAll('input[type=checkbox], input[type=radio]')].filter(visible).map(fieldName).filter(Boolean),
          texts: names('h1, h2, h3, [role=alert], [role=status]'),
        };
      });
      const unique = (list: string[]) => [...new Set(list)].slice(0, 60);
      // A project file is kept by the path it was given (practice/form.html), a site page by its path (/login)
      pages[local ? address.replace(/\\/g, '/') : safePath(url)] = { title: found.title, buttons: unique(found.buttons), links: unique(found.links), fields: unique(found.fields), dropdowns: unique(found.dropdowns), checks: unique(found.checks), texts: unique(found.texts) };
    }
  } finally {
    await browser.close();
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(pages, null, 2)}\n`);
  return pages;
}
