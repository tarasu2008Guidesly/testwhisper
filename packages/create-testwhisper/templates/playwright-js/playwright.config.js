// @ts-check
import { defineConfig, devices } from '@playwright/test';
import ai from './ai.config.js';

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // testwhisper/reporter: groups failures (bug or test change) and lists AI fixes in test-results/testwhisper-review.md
  // Every result in one folder: reports/test-results (screenshots, traces, testwhisper-review.md) and reports/playwright-report
  outputDir: 'reports/test-results',
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'reports/playwright-report' }], ['testwhisper/reporter']],
  use: {
    baseURL: ai.baseURL,
    actionTimeout: 15_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...devices['Desktop Chrome'],
  },
  projects: [
    // Normal tests: fast, run in parallel
    { name: 'ui', testDir: './tests/ui' },
    // AI tests and the test cases in tests/cases: one at a time, with more time for the AI to answer
    { name: 'ai', testDir: './tests/ai', workers: 1, timeout: 10 * 60_000 },
    // Playwright code written from passed test cases: no AI, so it runs in parallel
    { name: 'generated', testDir: './generated' },
  ],
});
