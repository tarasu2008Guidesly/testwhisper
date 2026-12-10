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
};

const PAGES_FILE = (projectDir: string) => path.join(projectDir, '.testwhisper', 'pages.json');
type CapturedPage = { title?: string; buttons: string[]; links: string[]; fields: string[]; dropdowns?: string[]; checks?: string[]; texts: string[] };

const add = (list: string[], value: unknown) => {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text && text.length <= 60 && !list.includes(text)) list.push(text);
};

/** Names found in saved steps, captured pages and the test cases already written. The most used come first. */
export function readVocabulary(projectDir: string): Vocabulary {
  const vocabulary: Vocabulary = { buttons: [], links: [], fields: [], dropdowns: [], checks: [], pages: [], texts: [] };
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
  if (/amount|price|quantity|qty|count|age/.test(f)) return '2';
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
  const { start, stepsAbove } = around(lines, index);
  if (start < 0 || HEADING.test(typed.trim())) return '';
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
    if (/^type\b/i.test(last) && vocabulary.buttons.length) return done(`Click "${vocabulary.buttons[0]}"`);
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
  const reply = await askModel(context.config, [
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
  const notes = await notesFor(title, context.projectDir, context.config, path.join(context.projectDir, '.testwhisper')).catch(() => '');
  const reply = await askModel(context.config, [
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
      pages[safePath(url)] = { title: found.title, buttons: unique(found.buttons), links: unique(found.links), fields: unique(found.fields), dropdowns: unique(found.dropdowns), checks: unique(found.checks), texts: unique(found.texts) };
    }
  } finally {
    await browser.close();
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(pages, null, 2)}\n`);
  return pages;
}
