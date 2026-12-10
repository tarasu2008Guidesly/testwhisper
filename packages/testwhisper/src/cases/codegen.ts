import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AiStep } from '../agent';
import type { Target } from '../page-scripts';

/**
 * Turns the steps of a passed test into normal Playwright code, so it can run without AI and be reviewed.
 * The code is written to generated/, next to tests/. Run it with: npm run test:generated
 */
export type CodeStep = { line: string; code: string[] };

const q = (text: unknown) => JSON.stringify(String(text));

/** The most stable way to find the element, in the order Playwright recommends */
export function locatorCode(target: Target | undefined, fallback: { role?: string; name?: string; label?: string }): string {
  if (target?.testId) return `page.getByTestId(${q(target.testId)})`;
  if (target?.role && target.name && !['textbox', 'combobox', 'checkbox', 'radio'].includes(target.role)) {
    return `page.getByRole(${q(target.role)}, { name: ${q(target.name)}, exact: true })`;
  }
  if (target?.label) {
    // "Full Name *": the star of a required field is left out, so the code still works if it goes
    // A dropdown's name also has its chosen option, and a star may go: then the label only has to contain the text
    const label = target.label.replace(/\s*\*$/, '');
    return label === target.label && target.role !== 'combobox' ? `page.getByLabel(${q(label)}, { exact: true })` : `page.getByLabel(${q(label)})`;
  }
  if (target?.placeholder) return `page.getByPlaceholder(${q(target.placeholder)}, { exact: true })`;
  if (target?.id) return `page.locator(${q(`[id=${JSON.stringify(target.id)}]`)})`;
  if (target?.text) return `page.getByText(${q(target.text)}, { exact: true })`;
  if (fallback.label) return `page.getByLabel(${q(fallback.label)})`;
  return `page.getByRole(${q(fallback.role ?? 'button')}, { name: ${q(fallback.name)} })`;
}

export function stepCode(step: AiStep): string[] {
  const { tool, args, target } = step;
  switch (tool) {
    case 'openWebsite':
      return [`await page.goto(${q(args.url)});`];
    case 'clickElement':
      return [`await ${locatorCode(target, { name: String(args.label) })}.click();`];
    case 'hoverElement':
      return [`await ${locatorCode(target, { name: String(args.label) })}.hover();`];
    case 'typeText':
      return [`await ${locatorCode(target, { label: String(args.field) })}.fill(${q(args.text)});`];
    case 'typeSecret':
      // The value stays in .env, never in the code
      return [`await ${locatorCode(target, { label: String(args.field) })}.fill(process.env.${args.secretName} ?? '');`];
    case 'selectOption':
      return [`await ${locatorCode(target, { label: String(args.dropdown) })}.selectOption({ label: ${q(args.option)} });`];
    case 'setCheckbox':
      return [`await ${locatorCode(target, { label: String(args.label) })}.setChecked(${args.checked === true});`];
    case 'pressKey':
      return [`await page.keyboard.press(${q(args.key)});`];
    case 'scrollPage':
      return [`await page.mouse.wheel(0, ${args.direction === 'up' ? -700 : 700});`];
    case 'goBack':
      return ['await page.goBack();'];
    case 'waitForText':
      return [`await expect(page.getByText(${q(args.text)}).first()).toBeVisible();`];
    case 'takeScreenshot':
      return [`await test.info().attach(${q(args.name)}, { body: await page.screenshot(), contentType: 'image/png' });`];
    case 'readPageText':
      return ['// The AI read the page text here to check it. Add an expect(...) for the exact text you need.'];
    default:
      return tool === 'getPageElements' ? [] : [`// ${tool}(${JSON.stringify(args)}) is a custom tool: add its code here.`];
  }
}

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/@[\w-]+/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60) || 'test';

export function writeGenerated(options: { projectDir: string; caseFile: string; casesDir: string; title: string; steps: CodeStep[] }): string {
  const { projectDir, caseFile, casesDir, title, steps } = options;
  const relative = path.relative(casesDir, caseFile).replace(/\.[^.]+$/, '');
  const file = path.join(projectDir, 'generated', relative, `${slug(title)}.spec.ts`);
  // A file of the project (the practice form) is found from this file, so the code works on every computer
  const projectUrl = pathToFileURL(projectDir).href.replace(/\/?$/, '/');
  let usesFiles = false;
  const portable = (code: string) =>
    code.replace(/"(file:\/\/[^"]+)"/g, (match, url: string) => {
      if (!url.startsWith(projectUrl)) return match;
      usesFiles = true;
      const target = decodeURIComponent(url.slice(projectUrl.length)).replace(/\\/g, '/');
      return `projectFile(${q(target)})`;
    });
  const body = steps
    .map(({ line, code }) => [`  // ${line.replace(/\r?\n/g, ' ')}`, ...(code.length ? code : ['// (no browser action)']).map((c) => `  ${portable(c)}`)].join('\n'))
    .join('\n\n');
  // Found from the folder of playwright.config, so it works in CommonJS and ES module projects alike
  const imports = usesFiles ? "import path from 'node:path';\nimport { pathToFileURL } from 'node:url';\n" : '';
  const helper = usesFiles
    ? "\n/** A file of this project, such as the practice form */\nconst projectFile = (file: string) => pathToFileURL(path.join(path.dirname(test.info().config.configFile ?? '.'), file)).href;\n"
    : '';
  const source = `// Generated by testwhisper from ${path.relative(projectDir, caseFile).replace(/\\/g, '/')} after the test passed.
// Change the test case file, not this file: it is written again when that test changes.
${imports}import { test, expect } from '@playwright/test';
${helper}
test(${q(title)}, async ({ page }) => {
${body}
});
`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, source);
  return file;
}
