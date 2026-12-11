import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { runInstruction, type AiStep } from '../agent';
import { loadConfig, type AiConfig, type ResolvedConfig } from '../config';
import { describeArgs, pagePath, type Heal } from '../heals';
import { directAction } from './direct';
import { isAllowedUrl } from '../guardrails';
import { notesFor } from '../knowledge';
import { AiServiceError } from '../llm';
import { stepCode, writeGenerated, type CodeStep } from './codegen';
import { findCaseFiles, loadCases, type TestCase } from './load';
import { isCheck } from './words';

export { isCheck };

/**
 * Runs test case files as Playwright tests: one test per test case, one step per line.
 *   - "Open /login" goes to the page directly, without AI
 *   - 'Check that "Welcome" appears' is checked directly, without AI
 *   - simple steps such as 'Click "Continue"' or 'Hover over "More"' use the browser tool directly, without AI
 *   - every other line is done by the AI, and repeated without AI next time
 * When a step fails, the report says if it looks like a bug, a change of the page, or a blocked action.
 */
export type Problem = {
  kind: 'possible-bug' | 'needs-update' | 'blocked' | 'ai-problem';
  step: string;
  page: string;
  reason: string;
  file: string;
  test: string;
  /** The full address, for a bug report */
  url?: string;
  /** The steps up to the one that failed, for a bug report */
  steps: string[];
  /** The checks of the test case: what should happen */
  expected: string[];
  /** Screenshot of the page when it failed, from the project folder */
  screenshot?: string;
  /** The row of test data, when the test runs with data */
  row?: Record<string, string>;
  /** Names of the buttons, links, fields and headings on the page when it failed: testwhisper fix matches the step against them */
  elements?: string[];
};

/** How much the AI was needed in one test */
export type Stats = { lines: number; withoutAi: number; aiCalls: number; retried: number };

const ACTION_WORDS = /\b(click|type|enter|choose|select|tick|untick|press|open|go to|hover|scroll|fill)\b/i;
const PAGE_ERROR = /\b(404|500|502|503)\b|page not found|something went wrong|internal server error|an error (has )?occurred|service unavailable/i;


/** 'Check that "Thank you" appears' → 'Thank you'. Only for checks of one exact text. */
export function exactText(line: string): string | null {
  if (!isCheck(line) || ACTION_WORDS.test(line.replace(/"[^"]*"|“[^”]*”/g, ''))) return null;
  const quoted = [...line.matchAll(/"([^"]+)"|“([^”]+)”/g)];
  return quoted.length === 1 ? (quoted[0][1] ?? quoted[0][2]) : null;
}

/** "Open /login", "Go to https://example.com/x", "Given I am on the home page" → the address, or null if the AI should find it */
export function openTarget(line: string, baseURL: string): string | null {
  const match = line.match(/^(?:given\s+|when\s+)?(?:i\s+)?(?:open|go to|visit|navigate to|am on)\s*(?:the\s+)?(.*?)\.?$/i);
  if (!match) return null;
  const rest = match[1].trim().replace(/^["“]|["”]$/g, '');
  if (/^(\/|https?:\/\/|\.\/)\S*$/i.test(rest)) return new URL(rest, baseURL).href;
  if (/^(|page|website|site|app|application|home ?page|start page|form|practice form)$/i.test(rest)) return baseURL;
  return null;
}

/** Runs in the page: what a person would call each button, link, field and heading (hidden menu items too) */
export function pageNames(): string[] {
  const clean = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
  const names = new Set<string>();
  const selector = 'a, button, [role=button], [role=link], [role=menuitem], [role=tab], summary, label, h1, h2, h3, select, textarea, input';
  for (const element of Array.from(document.querySelectorAll(selector))) {
    const input = element as HTMLInputElement;
    const name =
      clean((element as HTMLElement).innerText) ||
      clean(element.getAttribute('aria-label')) ||
      clean(input.placeholder) ||
      clean(['submit', 'button'].includes(input.type) ? input.value : '') ||
      clean(element.getAttribute('title'));
    if (name && name.length <= 60) names.add(name);
    if (names.size >= 150) break;
  }
  return [...names];
}

export type CaseContext = {
  projectDir: string;
  casesDir: string;
  stateDir: string;
  aiOptions: Partial<AiConfig>;
  step: <T>(title: string, run: () => Promise<T>) => Promise<T>;
};

/** Front matter settings: a baseURL can be a file of the project, such as practice/form.html */
function settingsToConfig(testCase: TestCase, projectDir: string): Partial<AiConfig> {
  const { baseURL, allowFormSubmit, allowOrders } = testCase.settings;
  const overrides: Partial<AiConfig> = {};
  if (typeof baseURL === 'string' && baseURL) {
    overrides.baseURL = /^[a-z]+:\/\//i.test(baseURL) ? baseURL : pathToFileURL(path.resolve(projectDir, baseURL)).href;
  }
  if (typeof allowFormSubmit === 'boolean') overrides.allowFormSubmit = allowFormSubmit;
  if (typeof allowOrders === 'boolean') overrides.allowOrders = allowOrders;
  return overrides;
}

export async function runCase(page: Page, testInfo: TestInfo, testCase: TestCase, context: CaseContext) {
  const { projectDir, casesDir, stateDir, step } = context;
  const config: ResolvedConfig = loadConfig(projectDir, { ...context.aiOptions, ...settingsToConfig(testCase, projectDir), saveSteps: true });
  const relativeFile = path.relative(projectDir, testCase.file).replace(/\\/g, '/');
  let lastStatus = 0;
  page.on('response', (response) => {
    if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) lastStatus = response.status();
  });

  const code: CodeStep[] = [];
  const allHeals: Heal[] = [];
  const problem = async (kind: Problem['kind'], line: string, reason: string) => {
    const text = await page.locator('body').innerText({ timeout: 2000 }).catch(() => '');
    // A page that shows an error makes a missing element look like a bug, not a change
    if (kind === 'needs-update' && (lastStatus >= 400 || PAGE_ERROR.test(text.slice(0, 2000)))) {
      kind = 'possible-bug';
      reason = `The page shows an error${lastStatus >= 400 ? ` (HTTP ${lastStatus})` : ''}. ${reason}`;
    }
    // A screenshot for the report and the bug, next to the review file
    let screenshot: string | undefined;
    const shot = await page.screenshot({ timeout: 5000 }).catch(() => null);
    if (shot) {
      await testInfo.attach('page when it failed', { body: shot, contentType: 'image/png' });
      const name = `${relativeFile}-${testCase.title}`.replace(/[^\w-]+/g, '-').slice(0, 100) + (testInfo.retry ? `-retry${testInfo.retry}` : '');
      // In Playwright's output folder (test-results/, or reports/test-results/ in new projects)
      const shotFile = path.join(testInfo.project.outputDir || path.join(projectDir, 'test-results'), 'testwhisper', `${name}.png`);
      fs.mkdirSync(path.dirname(shotFile), { recursive: true });
      fs.writeFileSync(shotFile, shot);
      screenshot = path.relative(projectDir, shotFile).replace(/\\/g, '/');
    }
    const elements = await page.evaluate(pageNames).catch(() => [] as string[]);
    const found: Problem = {
      kind,
      elements,
      step: line,
      page: pagePath(page.url()),
      url: page.url(),
      reason,
      file: relativeFile,
      test: testCase.title,
      steps: testCase.steps.slice(0, lineIndex + 1),
      expected: testCase.steps.filter(isCheck),
      screenshot,
      row: testCase.row,
    };
    testInfo.annotations.push({ type: 'testwhisper-problem', description: JSON.stringify(found) });
    const label = { 'possible-bug': '🐞 Possible bug', 'needs-update': '🔧 Test needs an update', blocked: '🛡️ Blocked by a guardrail', 'ai-problem': '🤖 AI problem' }[kind];
    throw new Error(`${label}\nStep: ${line}\n${reason}`);
  };

  let lineIndex = 0;
  const stats: Stats = { lines: 0, withoutAi: 0, aiCalls: 0, retried: 0 };
  try {
  for (const [index, line] of testCase.steps.entries()) {
    lineIndex = index;
    const callsBefore = stats.aiCalls;
    stats.lines++;
    try {
    await step(line, async () => {
      // ---- Open a page: no AI
      const address = openTarget(line, config.baseURL);
      if (address) {
        if (!isAllowedUrl(address, config)) return problem('blocked', line, `${address} is not an allowed site.`);
        let response;
        try {
          response = await page.goto(address, { waitUntil: 'domcontentloaded' });
        } catch (error) {
          return problem('possible-bug', line, `The page did not open: ${(error as Error).message.split('\n')[0]}`);
        }
        await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => {});
        if (response && response.status() >= 400) return problem('possible-bug', line, `The page answered with HTTP ${response.status()}.`);
        code.push({ line, code: [`await page.goto(${JSON.stringify(address.startsWith(config.baseURL) && !address.startsWith('file:') ? address.slice(new URL(config.baseURL).origin.length) || '/' : address)});`] });
        return;
      }

      // ---- Check one exact text: no AI. A failed check is never healed: it may be a bug.
      const text = exactText(line);
      if (text) {
        try {
          await expect(page.getByText(text).first()).toBeVisible({ timeout: 10_000 });
        } catch {
          return problem('possible-bug', line, `The text "${text}" is not on the page.`);
        }
        code.push({ line, code: [`await expect(page.getByText(${JSON.stringify(text)}).first()).toBeVisible();`] });
        return;
      }

      // ---- One simple action with a clear target ('Click "Continue"', 'Hover over "More"'): the agent repeats it
      // like a saved step, without AI. Only when the element is not found does the AI take over, and its fix is kept for review.
      const cacheKey = `${relativeFile} > ${testCase.title} > ${line}`;
      const action = directAction(line);

      // ---- Everything else: the AI, with notes about the application (RAG)
      let result;
      try {
        result = await runInstruction(line, {
          frame: page.mainFrame(),
          config,
          savedStepsDir: stateDir,
          cacheKey,
          planned: action ? [action] : undefined,
          notes: await notesFor(line, projectDir, config, stateDir),
          onStep: step,
          saveScreenshot: (name, body) => testInfo.attach(name, { body, contentType: 'image/png' }),
          stats,
        });
      } catch (error) {
        if (error instanceof AiServiceError) return problem('ai-problem', line, error.message);
        throw error;
      }
      for (const heal of result.heals ?? []) {
        allHeals.push(heal);
        testInfo.annotations.push({ type: 'testwhisper-heal', description: JSON.stringify(heal) });
      }
      if (!result.passed) {
        if (result.blocked) return problem('blocked', line, result.summary);
        return problem(isCheck(line) ? 'possible-bug' : 'needs-update', line, result.summary);
      }
      code.push({ line, code: result.steps.filter((s: AiStep) => s.result.startsWith('SUCCESS')).flatMap(stepCode) });
    });
    } finally {
      if (stats.aiCalls === callsBefore) stats.withoutAi++;
    }
  }

  } finally {
    testInfo.annotations.push({ type: 'testwhisper-stats', description: JSON.stringify(stats) });
  }

  const file = writeGenerated({ projectDir, caseFile: testCase.file, casesDir, title: testCase.title, steps: code });
  testInfo.annotations.push({ type: 'generated', description: path.relative(projectDir, file).replace(/\\/g, '/') });
  if (allHeals.length) {
    const list = allHeals.map((heal) => `${heal.tool}(${describeArgs(heal.from)}) → ${describeArgs(heal.to)}`).join('; ');
    testInfo.annotations.push({ type: 'healed', description: `${list}. Review with: ${fs.existsSync(path.join(projectDir, 'package.json')) ? 'npx testwhisper review' : 'npm run tw:review'}` });
  }
}

/** Defines the tests. Called from a .spec file, for example: runCaseFiles(path.join(__dirname, '../cases')) */
export function loadAllCases(casesDir: string): { file: string; cases: TestCase[]; error?: Error }[] {
  return findCaseFiles(casesDir).map((file) => {
    try {
      return { file, cases: loadCases(file) };
    } catch (error) {
      return { file, cases: [], error: error as Error };
    }
  });
}
