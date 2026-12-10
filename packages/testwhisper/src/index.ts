import path from 'node:path';
import { test as base, expect, type Locator, type Page, type TestInfo } from '@playwright/test';
import { runInstruction, type AiResult } from './agent';
import { defineAiConfig, loadConfig, loadEnvFile, type AiConfig } from './config';
import { extract, type Extracted, type Shape } from './extract';
import { healClickOn, observe } from './heal';
import { notesFor } from './knowledge';
import { closePopups } from './popups';
import { loadAllCases, runCase } from './cases/runner';

// Load .env first, so ai.config.ts and playwright.config.ts can use process.env
loadEnvFile(process.cwd());

export type TestWhisperOptions = {
  /** Change ai.config settings for one file or group: test.use({ aiOptions: { allowFormSubmit: true } }) */
  aiOptions: Partial<AiConfig>;
};

export type Ai = {
  (instruction: string): Promise<AiResult>;
  /** Read values from the page: const { price } = await ai.extract('the total price', { price: 'number' }) */
  extract: <const S extends Shape>(what: string, shape: S) => Promise<Extracted<S>>;
  /** Names of the buttons and links that match a description. Nothing is clicked. */
  observe: (description: string) => Promise<string[]>;
};

export type TestWhisperFixtures = {
  /** Do something in plain English: await ai('Open the login page and type "demo" in Username') */
  ai: Ai;
  /** A normal click. Only if it fails, the AI looks for the renamed element, and the report says so. */
  healClick: (locator: Locator, options?: { timeout?: number }) => Promise<void>;
};

export const test = base.extend<TestWhisperFixtures & TestWhisperOptions>({
  aiOptions: [{}, { option: true }],

  ai: async ({ page, aiOptions }, use, testInfo) => {
    const dir = projectDir(testInfo.config.configFile);
    const config = loadConfig(dir, aiOptions);
    const stateDir = path.join(dir, '.testwhisper');
    await closePopups(page, config);
    const run = (instruction: string) =>
      base.step(`ai: ${instruction.trim().split('\n')[0]}`, async () => {
        const result = await runInstruction(instruction, {
          frame: page.mainFrame(),
          config,
          savedStepsDir: stateDir,
          notes: await notesFor(instruction, dir, config, stateDir),
          onStep: (title, run) => base.step(title, run),
          saveScreenshot: (name, body) => testInfo.attach(name, { body, contentType: 'image/png' }),
        });
        await testInfo.attach('AI steps', { body: JSON.stringify({ instruction, ...result }, null, 2), contentType: 'application/json' });
        expect(result.passed, `AI instruction failed: ${instruction.trim()}\n${result.summary}`).toBe(true);
        return result;
      });
    await use(
      Object.assign(run, {
        extract: <const S extends Shape>(what: string, shape: S) => base.step(`ai.extract: ${what}`, () => extract(page.mainFrame(), what, shape, config)),
        observe: (description: string) => base.step(`ai.observe: ${description}`, () => observe(page.mainFrame(), description, config)),
      }),
    );
  },

  healClick: async ({ page, aiOptions }, use, testInfo) => {
    await use(async (locator, { timeout = 10_000 } = {}) => {
      try {
        await locator.click({ timeout });
      } catch (originalError) {
        // An AI problem must never hide the real test failure
        const healed = await healClickOn(page.mainFrame(), locator.toString(), loadConfig(projectDir(testInfo.config.configFile), aiOptions)).catch((error) => {
          console.warn(`⚠️ healClick: ${(error as Error).message}`);
          return null;
        });
        if (!healed) throw originalError;
        testInfo.annotations.push({ type: 'healed', description: `${locator.toString()} → "${healed}". Please update the locator.` });
      }
    });
  },
});

const projectDir = (configFile?: string) => (configFile ? path.dirname(configFile) : process.cwd());

export type CaseTest = {
  title: string;
  details: { tag: string[] };
  run: (fixtures: { page: Page; aiOptions: Partial<AiConfig> }, testInfo: TestInfo) => Promise<void>;
};

/**
 * Reads every test case file in a folder. Each file is a group, each test case a test, each line a step.
 * The tests are defined in your .spec file, so Playwright shows that file:
 *   for (const file of caseFiles(path.join(__dirname, '../cases')))
 *     test.describe(file.name, () => { for (const c of file.tests) test(c.title, c.details, c.run); });
 */
export function caseFiles(folder: string): { name: string; tests: CaseTest[] }[] {
  const casesDir = path.resolve(folder);
  return loadAllCases(casesDir).map(({ file, cases, error }) => {
    const name = path.relative(casesDir, file).replace(/\\/g, '/');
    if (error) {
      const run = async () => {
        throw new Error(`${name}: ${error.message}\nSee HELP.md, "How do I write a test case?"`);
      };
      return { name, tests: [{ title: `can read ${name}`, details: { tag: [] }, run }] };
    }
    return {
      name,
      tests: cases.map((testCase) => ({
        title: testCase.title,
        details: {
          tag: String(testCase.settings.tags ?? '')
            .split(/[\s,]+/)
            .filter(Boolean)
            .map((tag) => (tag.startsWith('@') ? tag : `@${tag}`))
            .filter((tag) => !testCase.title.includes(tag)),
        },
        run: async ({ page, aiOptions }: { page: Page; aiOptions: Partial<AiConfig> }, testInfo: TestInfo) => {
          const dir = projectDir(testInfo.config.configFile);
          await closePopups(page, loadConfig(dir, aiOptions));
          await runCase(page, testInfo, testCase, {
            projectDir: dir,
            casesDir,
            stateDir: path.join(dir, '.testwhisper'),
            aiOptions,
            step: (title, run) => base.step(title, run),
          });
        },
      })),
    };
  });
}

export { expect, defineAiConfig };
export type { AiConfig, AiResult };
export type { CustomTool } from './tools';
export { loadCases, findCaseFiles, type TestCase } from './cases/load';
export type { Problem } from './cases/runner';
export { lintCases, writeCases, completeCases, suggestNext, type Issue, type Completion } from './cases/write';
