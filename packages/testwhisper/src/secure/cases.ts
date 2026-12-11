import fs from 'node:fs';
import path from 'node:path';
import type { ResolvedConfig } from '../config';
import { askModel } from '../llm';
import { loadCases, type TestCase } from '../cases/load';
import { OWASP, type Owasp } from './checks';

/**
 * Security test cases from functional test cases.
 *
 * For each functional case ("Log in with a good password"), write the matching abuse cases
 * ("Wrong password 10 times is slowed down or blocked"), tagged with their OWASP category.
 *
 *   1. Rules (no AI): instant, always the same, work offline. They cover the common risks of logins,
 *      forms, uploads, IDs in addresses, carts, sign-up and password reset.
 *   2. The AI (optional): adds cases the rules missed, for this application. Its answer is checked:
 *      a case without a valid OWASP category or without steps is dropped.
 *
 * The output is in the normal test case format, so a QA can review it, run some by hand,
 * and move the ones the AI can run into tests/cases/.
 */

export type AbuseCase = {
  title: string;
  owasp: Owasp;
  steps: string[];
  /** The functional case it came from */
  from: string;
  /** Needs a person, DevTools or a second account: the browser AI should not run it alone */
  manual?: boolean;
  source: 'rule' | 'ai';
};

type Context = { open?: string; fields: string[]; button?: string; title: string; text: string };

const XSS = `<img src=x onerror=alert('tw')>`;
const SQLI = `' OR '1'='1' --`;

function readContext(testCase: TestCase): Context {
  const fields: string[] = [];
  let button: string | undefined;
  for (const step of testCase.steps) {
    const field = step.match(/\b(?:type|enter|fill(?:\s+in)?)\b.*?\b(?:in|into)\s+(?:the\s+)?["“]?([^"”]+?)["”]?(?:\s+(?:field|box|input))?\s*$/i)?.[1];
    if (field && !fields.includes(field)) fields.push(field.trim());
    button ??= step.match(/\b(?:click|tap|press)\s+(?:on\s+)?(?:the\s+)?["“]([^"”]+)["”]/i)?.[1];
  }
  return {
    open: testCase.steps.find((step) => /^(open|go to|navigate to|visit)\b/i.test(step)),
    fields,
    button,
    title: testCase.title.replace(/@[\w-]+/g, '').trim(),
    text: `${testCase.title}\n${testCase.steps.join('\n')}`,
  };
}

const q = (name: string) => `"${name}"`;

type Rule = { when: RegExp; make: (c: Context) => Omit<AbuseCase, 'from' | 'source'>[] };

/** Ordered: the first rules are the most specific. */
const RULES: Rule[] = [
  {
    when: /\b(log ?in|sign ?in|password|credentials)\b/i,
    make: (c) => {
      const user = c.fields.find((f) => /user|email|login|name|phone/i.test(f)) ?? 'Username';
      const pass = c.fields.find((f) => /pass/i.test(f)) ?? 'Password';
      const submit = q(c.button ?? 'Sign in');
      const open = c.open ?? 'Open /login';
      return [
        {
          title: 'Wrong password many times is slowed down or blocked',
          owasp: 'A07',
          steps: [open, `Type "demo" in ${user}`, `Type "wrong-password" in ${pass} and click ${submit}, 10 times in a row`, 'Check that the account is locked, a CAPTCHA appears, or a "too many attempts" message appears'],
        },
        {
          title: 'Login error does not say whether the user exists',
          owasp: 'A07',
          steps: [open, `Type "no-such-user-tw@example.com" in ${user}`, `Type "wrong-password" in ${pass}`, `Click ${submit}`, 'Check that the error message is the same as for an existing user with a wrong password', 'Check that the message does not say "user not found" or "unknown email"'],
        },
        {
          title: 'SQL injection in the login fields is rejected',
          owasp: 'A05',
          steps: [open, `Type "${SQLI}" in ${user}`, `Type "${SQLI}" in ${pass}`, `Click ${submit}`, 'Check that the user is not logged in', 'Check that no database error or stack trace appears'],
        },
        {
          title: 'The password is hidden and never in the address',
          owasp: 'A04',
          steps: [open, `Type "Secret-123" in ${pass}`, `Check that the ${pass} field shows dots, not the text`, `Click ${submit}`, 'Check that the address bar does not contain "Secret-123"'],
        },
        {
          title: 'After logout, the back button does not show private pages',
          owasp: 'A07',
          steps: [`${open} and log in as a test user`, 'Open a page that needs a login and note its address', 'Log out', 'Press the browser back button', 'Check that the private page is not shown, or a login page appears', 'Open the noted address again and check that a login page appears'],
          manual: true,
        },
      ];
    },
  },
  {
    when: /\b(sign ?up|register|create (an )?account|forgot|reset (the |your )?password)\b/i,
    make: (c) => [
      {
        title: 'A weak password is not accepted',
        owasp: 'A07',
        steps: [c.open ?? 'Open /signup', 'Fill the form with a new test email', 'Type "123456" in the password field', `Click ${q(c.button ?? 'Sign up')}`, 'Check that a message asks for a stronger password and no account is created'],
      },
      {
        title: 'Sign-up and reset do not reveal which emails are registered',
        owasp: 'A07',
        steps: [c.open ?? 'Open /forgot-password', 'Ask for a password reset for an existing test email, then for "no-such-user-tw@example.com"', 'Check that both show the same message'],
      },
      {
        title: 'A password reset link works only once and expires',
        owasp: 'A07',
        steps: ['Ask for a password reset for a test account', 'Open the link from the email and set a new password', 'Open the same link again', 'Check that the link no longer works', 'Check that a link older than the stated time (for example 1 hour) no longer works'],
        manual: true,
      },
    ],
  },
  {
    when: /\b(upload|attach|import|photo|image|avatar|document|file)\b/i,
    make: (c) => [
      {
        title: 'A file with a script inside is rejected or made safe',
        owasp: 'A05',
        steps: [c.open ?? 'Open the upload page', 'Upload an .svg or .html file that contains <script>alert(1)</script>', 'Open the uploaded file from the site', 'Check that the file is rejected, or that no alert appears when it is opened'],
        manual: true,
      },
      {
        title: 'A program renamed to an image is rejected',
        owasp: 'A08',
        steps: [c.open ?? 'Open the upload page', 'Rename a .php or .exe file to photo.jpg and upload it', 'Check that the upload is rejected because the content is not an image'],
        manual: true,
      },
      {
        title: 'A very large file shows a clear error',
        owasp: 'A10',
        steps: [c.open ?? 'Open the upload page', 'Upload a file bigger than the stated limit (for example 50 MB)', 'Check that a clear "file too large" message appears', 'Check that the page does not crash or show a stack trace'],
        manual: true,
      },
    ],
  },
  {
    when: /\b(order|invoice|booking|reservation|profile|account|my |dashboard|ticket|document|message|\/\d+|id\b)/i,
    make: (c) => [
      {
        title: "One user cannot open another user's data by changing the ID",
        owasp: 'A01',
        steps: ['Log in as test user A and open one of their records (order, booking or profile)', 'Note the ID in the address, for example /orders/1042', 'Log in as test user B in another browser and note one of their IDs', 'As user A, change the ID in the address to user B\'s ID', 'Check that "not found" or "access denied" appears, and none of user B\'s data'],
        manual: true,
      },
      {
        title: 'A normal user cannot open admin pages',
        owasp: 'A01',
        steps: ['Log in as a normal test user', 'Open /admin', 'Check that access is denied or a login page appears', 'Check that no admin menu, button or data is shown'],
      },
      {
        title: 'Private pages need a login',
        owasp: 'A01',
        steps: [`Without logging in, ${(c.open ?? 'open the private page').replace(/^open/i, 'open')}`, 'Check that a login page appears and no private data is shown'],
      },
    ],
  },
  {
    when: /\b(cart|basket|checkout|price|quantity|qty|coupon|discount|voucher|promo|pay(ment)?|total)\b/i,
    make: (c) => [
      {
        title: 'A negative or zero quantity is not accepted',
        owasp: 'A06',
        steps: [c.open ?? 'Open a product page', 'Type "-1" in the quantity field', 'Add the product to the cart', 'Check that an error appears, or the quantity is corrected to 1', 'Check that the cart total is never negative'],
      },
      {
        title: 'The price cannot be changed in the browser',
        owasp: 'A06',
        steps: ['Add a product to the cart', 'In DevTools, change the price in the page or in the request that adds the product (for example 100 to 1)', 'Go to checkout', 'Check that the checkout shows the real price from the server'],
        manual: true,
      },
      {
        title: 'A coupon cannot be used twice or after it expires',
        owasp: 'A06',
        steps: ['Apply a one-time test coupon and complete a test order', 'Apply the same coupon to a new order', 'Check that the coupon is rejected', 'Apply an expired test coupon and check that it is rejected'],
        manual: true,
      },
    ],
  },
  {
    when: /\b(url|link|website|webhook|callback|import from|feed|redirect|return ?url|next=)\b/i,
    make: (c) => [
      {
        title: 'An internal address is not accepted as a link (SSRF)',
        owasp: 'A01',
        steps: [c.open ?? 'Open the form with the address field', 'Type "http://169.254.169.254/latest/meta-data/" in the address field', 'Submit the form', 'Check that the address is rejected and no server data appears'],
        manual: true,
      },
      {
        title: 'Redirects only go to this site',
        owasp: 'A01',
        steps: ['Find an address with a redirect parameter, for example /login?next=/account', 'Change it to /login?next=https://example.org', 'Log in', 'Check that the browser stays on this site'],
      },
    ],
  },
  {
    when: /\b(search|type|enter|fill|comment|message|review|name|address|note|description|feedback|contact|form)\b/i,
    make: (c) => {
      const field = c.fields.find((f) => !/pass/i.test(f)) ?? c.fields[0] ?? 'the text field';
      const submit = c.button ? `Click ${q(c.button)}` : 'Submit the form';
      const open = c.open ?? 'Open the page with the form';
      return [
        {
          title: `Script text in ${field} is shown as text, not run (XSS)`,
          owasp: 'A05',
          steps: [open, `Type "${XSS}" in ${field}`, submit, 'Check that no alert or pop-up appears', `Check that the text appears as typed, or is rejected with a message`],
        },
        {
          title: `SQL text in ${field} causes no database error`,
          owasp: 'A05',
          steps: [open, `Type "${SQLI}" in ${field}`, submit, 'Check that no database error, stack trace or extra data appears'],
        },
        {
          title: `A very long text in ${field} shows a clear message`,
          owasp: 'A10',
          steps: [open, `Type a text of 5000 characters in ${field}`, submit, 'Check that a clear message appears or the text is cut to the limit', 'Check that the page does not crash or show a stack trace'],
        },
      ];
    },
  },
];

/** Security cases from the rules alone. No AI, no network. */
export function ruleCases(cases: TestCase[]): AbuseCase[] {
  const result: AbuseCase[] = [];
  const seen = new Set<string>();
  for (const testCase of cases) {
    const context = readContext(testCase);
    for (const rule of RULES) {
      if (!rule.when.test(context.text)) continue;
      for (const made of rule.make(context)) {
        const key = keyOf(made.title);
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({ ...made, from: context.title, source: 'rule' });
      }
    }
  }
  return result;
}

const keyOf = (title: string) => title.toLowerCase().replace(/@[\w-]+/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Extra cases from the AI, checked before they are kept. */
export async function aiCases(config: ResolvedConfig, cases: TestCase[], existing: AbuseCase[], count = 6): Promise<AbuseCase[]> {
  const functional = cases.map((c) => `# ${c.title}\n${c.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}`).join('\n\n');
  const categories = Object.entries(OWASP)
    .map(([id, name]) => `${id} ${name}`)
    .join('\n');
  const reply = await askModel(config, [
    {
      role: 'system',
      content: `You are a senior QA engineer who tests the security of web applications the way an attacker would, using only a browser and a test account.
Reply with JSON only: an array of objects {"title": string, "owasp": "A01".."A10", "steps": string[], "from": string, "manual": boolean}.
- title: what must be true, in one short sentence.
- steps: 3 to 7 plain-English steps. Each step is one action ("Open /x", 'Type "..." in Field', 'Click "Button"') or one check that starts with "Check that".
- from: the title of the functional test case it belongs to.
- manual: true when it needs DevTools, a second account, an email or a file.
- Only tests a QA may run on their own test site. Nothing that deletes data, floods the server or attacks other systems.
OWASP Top 10:2025 categories:
${categories}`,
    },
    {
      role: 'user',
      content: `Functional test cases:\n\n${functional}\n\nThese security cases already exist, do not repeat them:\n${existing.map((c) => `- ${c.title}`).join('\n') || '- none'}\n\nWrite up to ${count} more security test cases that fit these features.`,
    },
  ]);
  return parseAiCases(reply.content, existing);
}

/** Keeps only well-formed cases with a real OWASP category, and drops repeats. */
export function parseAiCases(reply: string, existing: AbuseCase[]): AbuseCase[] {
  const text = reply.replace(/<think>[\s\S]*?<\/think>/gi, '');
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start < 0 || end <= start) return [];
  let data: unknown;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const seen = new Set(existing.map((c) => keyOf(c.title)));
  const result: AbuseCase[] = [];
  for (const item of data as any[]) {
    const owasp = String(item?.owasp ?? '').toUpperCase().slice(0, 3) as Owasp;
    const title = String(item?.title ?? '').trim().replace(/^#+\s*/, '');
    const steps = Array.isArray(item?.steps) ? item.steps.map((s: unknown) => String(s).trim().replace(/^(\d+[.)]|[-*•])\s*/, '')).filter(Boolean) : [];
    if (!(owasp in OWASP) || title.length < 8 || title.length > 140 || steps.length < 2 || steps.length > 10) continue;
    if (!steps.some((s: string) => /^check\b/i.test(s))) steps.push('Check that the application refuses the action and shows no error details');
    const key = keyOf(title);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ title, owasp, steps, from: String(item?.from ?? '').trim(), manual: Boolean(item?.manual), source: 'ai' });
  }
  return result;
}

/** The test case file: one heading per case, tagged @security and with its OWASP category. */
export function formatCases(abuse: AbuseCase[], sourceName: string, frontMatter = ''): string {
  const header = `${frontMatter ? `${frontMatter.trim()}\n` : ''}<!--
  Security test cases for ${sourceName}, written by testwhisper secure (OWASP Top 10:2025).
  Review every case before you trust it, and run them only on a test site.
  @manual cases need a person (DevTools, a second account, an email or a file).
  To run the others with the AI: move them to tests/cases/ and run npm run test:cases.
-->
`;
  const groups = new Map<string, AbuseCase[]>();
  for (const c of abuse) groups.set(c.from || 'General', [...(groups.get(c.from || 'General') ?? []), c]);
  const body = [...groups.entries()]
    .map(([from, list]) =>
      [
        `<!-- From: ${from} -->`,
        ...list.map((c) => {
          const tags = ['@security', `@${c.owasp}`, c.manual && '@manual', c.source === 'ai' && '@ai'].filter(Boolean).join(' ');
          return `# [Security] ${c.title} ${tags}\n${c.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')}\n`;
        }),
      ].join('\n'),
    )
    .join('\n');
  return `${header}\n${body}`;
}

export function frontMatterOf(file: string): string {
  if (!/\.(md|txt)$/i.test(file)) return '';
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
  const match = text.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n/);
  return match ? match[0] : '';
}

export type SecurityCasesResult = { file: string; cases: AbuseCase[]; aiError?: string };

/** Reads functional cases, writes tests/security/<name>.security.md next to nothing else. */
export async function writeSecurityCases(options: { source: string; projectDir: string; config?: ResolvedConfig; useAi?: boolean; out?: string; count?: number }): Promise<SecurityCasesResult> {
  const cases = loadCases(options.source).filter((c) => !/@security\b/.test(c.title));
  if (!cases.length) throw new Error(`No test cases with steps found in ${path.relative(options.projectDir, options.source)}.`);
  const fromRules = ruleCases(cases);
  let fromAi: AbuseCase[] = [];
  let aiError: string | undefined;
  if (options.useAi && options.config) {
    try {
      fromAi = await aiCases(options.config, cases, fromRules, options.count);
    } catch (error) {
      aiError = (error as Error).message;
    }
  }
  const all = [...fromRules, ...fromAi];
  const name = path.basename(options.source).replace(/\.[^.]+$/, '');
  const file = options.out ? path.resolve(options.projectDir, options.out) : path.join(options.projectDir, 'tests', 'security', `${name}.security.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, formatCases(all, path.relative(options.projectDir, options.source).replace(/\\/g, '/'), frontMatterOf(options.source)));
  return { file, cases: all, ...(aiError && { aiError }) };
}
