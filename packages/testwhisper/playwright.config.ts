import os from 'node:os';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

// Tests of the package itself. They use a fake AI server, so no model or key is needed.
// Notes about this computer (a model that runs on the CPU) go to a temporary folder, not the real home folder
process.env.TESTWHISPER_HOME = path.join(os.tmpdir(), `testwhisper-home-${process.pid}`);

export default defineConfig({ testDir: './tests', timeout: 60_000, reporter: 'list' });
