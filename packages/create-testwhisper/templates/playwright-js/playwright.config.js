// @ts-check
import { defineConfig, devices } from '@playwright/test';
import ai from './ai.config.js';

export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never' }]],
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
    // AI tests: one at a time, with more time for the AI to answer
    { name: 'ai', testDir: './tests/ai', workers: 1, timeout: 10 * 60_000 },
  ],
});
