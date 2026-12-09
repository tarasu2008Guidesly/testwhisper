import { defineConfig } from '@playwright/test';

// Tests of the package itself. They use a fake AI server, so no model or key is needed.
export default defineConfig({ testDir: './tests', timeout: 60_000, reporter: 'list' });
