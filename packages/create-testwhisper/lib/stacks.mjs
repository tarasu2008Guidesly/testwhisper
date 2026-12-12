// The options you can choose now: which files they use, how to install them, and how to run them.
const playwright = {
  install: ['npx playwright install chromium'],
  practice: 'npx playwright test tests/ai/practice',
  ui: 'npx playwright test --project=ui',
  ai: 'npx playwright test --project=ai',
  cases: 'npx playwright test --project=ai tests/ai/cases',
  generated: 'npx playwright test --project=generated --pass-with-no-tests',
  report: 'npx playwright show-report reports/playwright-report',
};

export const STACKS = {
  'playwright-ts': { title: 'Playwright + TypeScript', config: 'ts', dependencies: { '@playwright/test': '^1.65.2', '@types/node': '^24.0.0', typescript: '^7.0.2' }, ...playwright },
  'playwright-js': { title: 'Playwright + JavaScript', config: 'js', dependencies: { '@playwright/test': '^1.65.2', '@types/node': '^24.0.0' }, ...playwright },
};

// Languages announced as coming soon. Empty: none are shown for now (to show them: ['Java', 'Python', 'C#', 'Cypress', 'Go'])
export const COMING_SOON = [];

// A public form where users say which one they need. Nothing is shown while it is empty. (The only thing the setup can send is the opt-in install count in count.mjs.)
export const VOTE_URL = '';
