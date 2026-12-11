// Builds the files that depend on the user's answers. Everything else is copied from templates/.
import { PROVIDERS } from './providers.mjs';
import { STACKS } from './stacks.mjs';

export function packageJson(name, stackId, engine) {
  const stack = STACKS[stackId];
  return `${JSON.stringify(
    {
      name,
      private: true,
      scripts: {
        'test:ui': stack.ui,
        'test:ai': stack.ai,
        'test:cases': stack.cases,
        'test:generated': stack.generated,
        'test:failed': 'npx playwright test --last-failed',
        report: stack.report,
        reports: 'testwhisper reports',
        fix: 'testwhisper fix --project=ai',
        'lint:cases': 'testwhisper cases lint',
        review: 'testwhisper review',
        help: 'testwhisper help',
        doctor: 'testwhisper doctor',
        guard: 'testwhisper guard',
        // Checks for secrets before every commit. Runs on every "npm install", so the whole team gets it.
        prepare: 'testwhisper guard --install',
      },
      devDependencies: Object.fromEntries(Object.entries({ ...stack.dependencies, 'testwhisper': engine }).sort()),
      engines: { node: '>=22.18' },
      testwhisper: { stack: stackId },
    },
    null,
    2,
  )}\n`;
}

export function aiConfig(answers) {
  const { baseURL, provider, model, apiURL, testSite, stack } = answers;
  const format = STACKS[stack].config;
  const text = `import { defineAiConfig } from 'testwhisper';

export default defineAiConfig({
  // The website under test. The AI can only use this site.
  baseURL: ${quote(baseURL)},

  // The AI model: ${Object.keys(PROVIDERS).join(', ')}
  provider: ${quote(provider)},
  model: ${quote(model)},${apiURL ? `\n  apiURL: ${quote(apiURL)},` : ''}

  // Save the steps that worked in .testwhisper/ and repeat them without AI next time
  saveSteps: true,

  // Let the AI send forms (log in, search) and place orders. Turn on only for a test site.
  allowFormSubmit: ${testSite},
  allowOrders: false,

  // Passwords the AI may type but never sees. The values are in .env.
  secrets: ['TEST_PASSWORD'],

  // A stronger model that takes over when the first one gives up. Remove the // to use it.
  // fallbackModel: { model: 'qwen3:8b' },

  // Popups and cookie banners closed by themselves, by their button text
  dismissButtons: ['Accept', 'Accept all', 'Accept cookies', 'Allow all', 'Got it'],

  // Notes about your application for the AI, in the knowledge/ folder.
  // search: 'keywords' needs nothing extra. 'ollama' finds notes by meaning (ollama pull nomic-embed-text).
  knowledge: { folder: 'knowledge', search: 'keywords' },
});
`;
  return { name: `ai.config.${format}`, text };
}

const quote = (text) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export function envFile(provider, key = '') {
  const { keyName, keyPage } = PROVIDERS[provider];
  const ai = keyName ? `# Key of your AI service${keyPage ? `: ${keyPage}` : ' (leave empty if it needs none)'}\n${keyName}=${key}\n\n` : '';
  return `${ai}# A password for your tests. In a test, write: Type the secret TEST_PASSWORD in Password\nTEST_PASSWORD=\n`;
}

export const gitignore = `# Secrets and saved logins: never commit these
.env
.env.*
!.env.example
.auth/

# Installed packages
node_modules/

# Cache of the notes search. Made again when needed
.testwhisper/knowledge-index.json

# Results of every run: test results, Playwright report, security and page speed reports
reports/

# Editors and computers
.idea/
.DS_Store
`;

export function readme(name, stackId, provider) {
  const stack = STACKS[stackId];
  const config = `ai.config.${stack.config}`;
  return `# ${name}

UI tests with ${stack.title} and AI. Made with testwhisper.

## Run

| Command | What it does |
|---|---|
| \`npm run test:cases\` | Your plain-English test cases in \`tests/cases/\` (${provider}) |
| \`npm run lint:cases\` | Check your test cases against the rules. No AI |
| \`npm run test:generated\` | Playwright code written from passed test cases. No AI |
| \`npm run test:failed\` | Only the tests that failed in the last run |
| \`npm run test:ui\` | Normal tests, without AI |
| \`npm run test:ai\` | All AI tests, test cases included |
| \`npm run report\` | Open the last report |
| \`npm run review\` | Accept or reject the steps the AI fixed |
| \`npm run help\` | "How do I…" answers. All of them are in \`HELP.md\` |
| \`npm run doctor\` | Check that everything is ready, and how to fix it |
| \`npm run guard\` | Check that no secrets can end up in git |

## Where things are

\`\`\`
tests/
  cases/        ★ your test cases in plain English (.md, .txt, .feature, .csv, .xlsx, .json)
  ui/           normal Playwright tests, no AI (security and page speed specs go here too)
  ai/           runs the test cases with the AI: you do not need to change it
pages/          page objects for the normal tests
knowledge/      notes about your application that help the AI
generated/      Playwright code written from passed test cases (do not edit)
examples/       the practice form, and one sample of each test case format
reports/        results of every run (not in git)
.testwhisper/   steps and fixes the AI saved: commit them, later runs need no AI
${config.padEnd(15)} the website, the AI model and what the AI may do
.env            keys and passwords, never in git
.github/        GitHub Actions, if you chose it
HELP.md         ★ "How do I…?" with a guide to every folder: start here
\`\`\`

## Good to know

- Write what a user would do, with the names on the screen: \`Type "Sam" in Full Name. Click Save.\`
- A failed test says if it looks like a **bug** or a **test that needs an update**. The list is in \`reports/test-results/testwhisper-review.md\`.
- Let the AI do the steps, and let normal code check the result.
- The AI only uses the website in \`${config}\`. It cannot pay, delete an account, or see your passwords.
- Forms are sent only with \`allowFormSubmit\`, and orders only with \`allowOrders\`. Use those on a test site.
- On someone else's computer: run \`npm install\`, copy \`.env.example\` to \`.env\`, then \`npm run doctor\`.
`;
}

export function workflow(stackId, provider, model) {
  const stack = STACKS[stackId];
  const { keyName } = PROVIDERS[provider];
  const setup = [
    '- uses: actions/checkout@v5',
    '- uses: actions/setup-node@v5\n        with:\n          node-version: 24\n          cache: npm',
    '- run: npm ci',
    '- run: npx playwright install --with-deps chromium',
  ];
  const steps = (list) => list.map((step) => `      ${step}`).join('\n\n');
  const upload = (name, extra = '') => `- uses: actions/upload-artifact@v4
        if: always()
        with:
          name: ${name}
          path: |
            reports/${extra}
          if-no-files-found: ignore`;
  // The steps the AI saved and the fixes it found. Without this they are lost when the job ends.
  const keepFixes = [
    `- name: Show the testwhisper review on the run page
        if: always()
        run: cat reports/test-results/testwhisper-review.md >> "$GITHUB_STEP_SUMMARY" 2>/dev/null || true`,
    upload('ai-results', '\n            .testwhisper/\n            generated/'),
    `- name: Open a pull request with the new steps and fixes
        if: always()
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          if [ -z "$(git status --porcelain -- .testwhisper generated)" ]; then echo "No new steps or fixes."; exit 0; fi
          branch="testwhisper/fixes-\${{ github.run_number }}"
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git checkout -b "$branch"
          git add .testwhisper generated
          git commit -m "testwhisper: steps and fixes from run \${{ github.run_number }}"
          git push origin "$branch"
          echo "Steps the AI saved and fixes it found. Check them, then merge so the next runs need less AI." > /tmp/pr.md
          echo >> /tmp/pr.md
          cat reports/test-results/testwhisper-review.md >> /tmp/pr.md 2>/dev/null || true
          gh pr create --title "testwhisper: review AI fixes (run \${{ github.run_number }})" --body-file /tmp/pr.md \\
            || echo "::warning::Could not open the pull request. In GitHub: Settings > Actions > General > allow GitHub Actions to create pull requests. The fixes are in the ai-results download."`,
  ];
  const ollama = [
    '- name: Keep the AI model between runs\n        uses: actions/cache@v4\n        with:\n          path: ~/.ollama/models\n          key: ollama-' + model.replace(/[^\w.-]/g, '-'),
    `- name: Start Ollama\n        run: |\n          curl -fsSL https://ollama.com/install.sh | sh\n          sudo systemctl stop ollama || true\n          (ollama serve > /tmp/ollama.log 2>&1 &)\n          timeout 60 sh -c 'until ollama list > /dev/null 2>&1; do sleep 1; done'\n          ollama pull ${model}`,
  ];
  return `name: UI tests

on:
  push:
    branches: [main, master]
  pull_request:
  schedule:
    # AI tests: every night at 02:00 UTC
    - cron: '0 2 * * *'
  workflow_dispatch:

permissions:
  contents: read

jobs:
  # Runs on every push and pull request. No AI, so a red result is a real problem.
  ui:
    if: github.event_name != 'schedule'
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
${steps([...setup, '- name: Check that no secrets are in git\n        run: npx testwhisper guard', `- run: ${stack.ui}`, `- name: Playwright code written from passed test cases\n        run: ${stack.generated}`, upload('ui-results')])}

  # Runs every night, or when you press "Run workflow". It never blocks a pull request.
  ai:
    if: github.event_name == 'schedule' || github.event_name == 'workflow_dispatch'
    runs-on: ubuntu-latest
    timeout-minutes: 90
    # write: to open a pull request with the steps and fixes the AI found
    permissions:
      contents: write
      pull-requests: write
    env:
      # Add these in GitHub: Settings > Secrets and variables > Actions
${keyName ? `      ${keyName}: \${{ secrets.${keyName} }}\n` : ''}      TEST_PASSWORD: \${{ secrets.TEST_PASSWORD }}
    steps:
${steps([...setup, ...(provider === 'ollama' ? ollama : []), `- run: ${stack.ai}`, ...keepFixes])}
`;
}

/** The workflow for testwhisper added to an existing project: it runs only in its own folder, next to your own CI */
export function addWorkflow(stackId, provider, model, folder) {
  const stack = STACKS[stackId];
  return workflow(stackId, provider, model)
    .replace('name: UI tests', 'name: testwhisper')
    .replaceAll('    runs-on: ubuntu-latest\n', `    runs-on: ubuntu-latest\n    defaults:\n      run:\n        working-directory: ${folder}\n`)
    .replace('- run: npm ci', '- run: npm ci\n        working-directory: .')
    .replace('run: npx testwhisper guard', 'run: npx testwhisper guard\n        working-directory: .')
    .replace(`      - run: ${stack.ui}\n\n`, '')
    .replace('  # Runs on every push and pull request. No AI, so a red result is a real problem.\n  ui:', '  # Runs on every push and pull request: the code written from passed test cases. No AI.\n  generated:')
    .replace(/^ {12}(reports|\.testwhisper|generated)\//gm, `            ${folder}/$1/`);
}

/** Lines added to an existing .gitignore. Your lines are kept. */
export function addGitignore(folder) {
  return `
# testwhisper
.env
.env.*
!.env.example
.auth/
${folder}/reports/
${folder}/.testwhisper/knowledge-index.json
`;
}

/** Scripts added to an existing package.json, all starting with "tw:" so they never replace yours */
export function addScripts(folder) {
  const config = `-c ${folder}`;
  return {
    'tw:cases': `playwright test ${config} --project=ai ${folder}/tests/ai/cases`,
    'tw:ai': `playwright test ${config} --project=ai`,
    'tw:generated': `playwright test ${config} --project=generated --pass-with-no-tests`,
    'tw:failed': `playwright test ${config} --last-failed`,
    'tw:report': `playwright show-report ${folder}/reports/playwright-report`,
    'tw:review': `cd ${folder} && testwhisper review`,
    'tw:reports': `cd ${folder} && testwhisper reports`,
    'tw:fix': `cd ${folder} && testwhisper fix --project=ai`,
    'tw:doctor': `cd ${folder} && testwhisper doctor`,
    'tw:help': `cd ${folder} && testwhisper help`,
    'tw:guard': 'testwhisper guard',
  };
}
