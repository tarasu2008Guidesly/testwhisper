# testwhisper

The AI engine for UI tests in plain English. The easiest way to start is the setup command: `npm init testwhisper@latest`

## In a test (Playwright)

```ts
import { test, expect } from 'testwhisper';

test('search', async ({ page, ai, healClick }) => {
  await page.goto('/');
  await ai('Type "boat" in Search and click the first result.');
  const { price } = await ai.extract('the price of the trip', { price: 'number' });
  expect(price).toBeLessThan(100);
  await healClick(page.getByRole('link', { name: 'Contact' }));
});
```

## Test case files (no code)

```ts
// tests/ai/cases.spec.ts
import path from 'node:path';
import { test, caseFiles } from 'testwhisper';

for (const file of caseFiles(path.join(__dirname, '../cases'))) {
  test.describe(file.name, () => {
    for (const testCase of file.tests) test(testCase.title, testCase.details, testCase.run);
  });
}
```

Formats: `.md`, `.txt`, `.feature`, `.csv`, `.tsv`, `.xlsx`, `.json`. Files and folders starting with `_` are skipped.

- `Open /login` and `Check that "Welcome" appears` run without AI. Every other line is one AI instruction, saved and repeated without AI next time.
- A passed test is written as Playwright code to `generated/`.
- Settings for one file, at the top of `.md` and `.txt`: `baseURL`, `allowFormSubmit`, `allowOrders`, `tags`.

Test data: write `<name>` (or `{name}`) in the steps and a `| name |` table under the test case, or `Data: users.csv` (also `.xlsx`, `.json`). In a CSV or Excel test case file, a **Data** column. The test runs once per row.

Less typing while writing test cases: `npx testwhisper cases next <file> --line <n>` finishes or suggests a line (instant with `--quick`, using the real names of your app), `cases steps <file> --line <n> --write` writes all the steps of a test case from its title (instant and with no AI with `--quick`), and `cases page /login` learns the names on a page. The GhostCoder VS Code extension shows these as grey text and buttons.

Add the reporter to group failures and list fixes in `testwhisper-review.md`, in Playwright's `outputDir` (`test-results/` by default, `reports/test-results/` in projects made by `npm init testwhisper`):

```ts
reporter: [['list'], ['testwhisper/reporter']],
```

The reporter also lists flaky tests (failed, then passed on retry), shows a screenshot for each failure, prints how many steps needed no AI, and writes each possible bug as `testwhisper-bugs.md` and `testwhisper-bugs.csv` for Jira, in the same folder.

## Steps that need no AI

Simple steps run with the browser tools directly, without AI: `Open /login`, `Click "Continue"`, `Hover over "More"`, `Type "Sam Lee" in Full Name`, `Fill Email with "a@b.c"`, `Choose "City tour" in Trip`, `Tick "I need a guide"`, `Press Enter`, and checks of one exact text. They are fast, the same every run, and work with a small local model. When the element is not found as written, the AI takes over and its fix is kept for `npx testwhisper review`. Steps with more in them ("…and press Enter", "the first product", a secret) go to the AI.

## Fix failed tests by itself

```bash
npx testwhisper fix --project=ai     # run, fix what is safe, run the failed tests again (up to 3 rounds)
npx testwhisper fix --last           # start from the run you just did
```

It reads the run results (`testwhisper-run.json`, written by the reporter), not the terminal text.

- **Fixed by itself:** a step that names something no longer on the page, when one name on the page is clearly the same thing (`Click "Sign in"` → `Click "Log in"`). Only inside that test case. A backup of the file is kept in `reports/fix-backups/`. Missing packages get `npm install`.
- **Never changed:** checks. A failed check may be a real bug, and changing it would hide the bug. It goes to the Jira bug report.
- **Left to you, with a hint:** steps with no clear match (with the names that are on the page), guardrails, AI problems, timeouts.

`--ask` asks before each change, `--dry-run` changes nothing, `--rounds <n>` sets the rounds.

## One page for every run

Every test run, fix, security check and page speed check is added to `reports/index.html`: the latest of each with its key numbers, a pass-rate and run-time trend, and every run with its own page in `reports/runs/`:

- **Tests**: every test with result, time, the step that failed, the error and the screenshot (filters and search), failures per test case file, the slowest tests, AI use, and the site, browser, AI model (CPU or graphics card), versions, computer and git commit.
- **Security**: every check with what was found and how to fix it. **Page speed**: LCP, CLS, TBT, FCP and TTFB per page and device.
- Each run keeps its own copy of its review, bug reports and screenshots, so old runs still open after Playwright clears its folder.

`npx testwhisper reports` lists the latest runs and opens the page.

## Security checks (OWASP Top 10:2025)

```bash
npx testwhisper secure init                       # tests/ui/security.spec + npm scripts
npx testwhisper secure check / /login             # passive checks with an HTML report in reports/security/
npx testwhisper secure cases tests/cases/login.md # security test cases from your functional cases
```

`secure check` only reads pages (about 15 GET requests). Nothing is typed, sent or attacked, so it is safe for every pull request on a test site. It checks HTTPS and the HTTP redirect, security headers (HSTS, CSP, nosniff, clickjacking, Referrer-Policy), software versions in headers, cookie flags (Secure, HttpOnly, SameSite), CORS, public secret files (`.env`, `.git`), stack traces and SQL errors on error pages, mixed content, password forms, unpinned third-party scripts and old JavaScript libraries. Each result is decided by code, not by the AI, and is grouped by OWASP category. Requests go only to `allowedHosts`, also after a redirect. The exit code is 1 when a check fails (`--strict`: also on warnings).

`secure cases` writes `tests/security/<name>.security.md` in the normal test case format: rules first (logins, forms, uploads, IDs in addresses, carts, sign-up and reset, links), then extra cases from the AI, checked before they are kept (`--no-ai` for rules only). Each case is tagged `@security` and its category, for example `@A07`. Cases tagged `@manual` need a person (DevTools, a second account, an email or a file).

The report always lists what the checks do **not** cover (pages behind a login, IDOR, typing attack text, business rules, your own packages). A green report means these checks passed, not that the site is secure.

```ts
import { checkSite } from 'testwhisper/security';
const report = await checkSite({ paths: ['/', '/login'] }); // baseURL from ai.config
```

## Page speed (Core Web Vitals)

```bash
npx testwhisper perf init                  # tests/ui/performance.spec, perf.budget.json, npm scripts
npx testwhisper perf check / /login        # desktop and mobile, median of 3 visits, HTML report in reports/perf/
```

`perf check` opens each page in Chromium and measures what users feel: **LCP** (main content shown), **CLS** (how much the page jumps), **TBT** (how long JavaScript blocks clicks, the lab stand-in for INP), FCP, TTFB, load time, page weight, JavaScript size and the number of requests. It also lists slow requests (over 1 s, API calls included) and the biggest files. Mobile is a mid-range phone on slow 4G (4x slower CPU), as in Lighthouse mobile. Every page gets fresh visits with no cache, and the median counts, so one slow visit does not decide the result.

Google's limits decide by default: "good" passes, "needs work" is a warning, "poor" fails. Set your own in `perf.budget.json`; a value over your budget fails:

```json
{ "lcp": 2000, "tbt": 300, "pages": { "/checkout": { "lcp": 3000 } } }
```

In your own tests, also after a login:

```ts
import { measurePage, checkBudgets } from 'testwhisper/performance';
const metrics = await measurePage(page, '/checkout', { device: 'mobile' });
expect(checkBudgets(metrics).filter((c) => c.status === 'fail')).toEqual([]);
```

This is page speed for one user, not a load test with many users. The report says so.

## Settings: `ai.config.ts`, `.js` or `.json`

| Setting | Default | What it does |
|---|---|---|
| `baseURL` | | The website under test |
| `allowedHosts` | host of `baseURL` | Sites the AI may use |
| `provider` | `ollama` | `ollama`, `groq`, `openai`, `gemini`, `anthropic`, `openrouter`, `custom` |
| `model` | one per provider | Must support tool calling |
| `apiURL` | | Address of a `custom` service |
| `saveSteps` | `false` | Repeat steps that worked without AI |
| `allowFormSubmit` | `false` | The AI may send forms |
| `allowOrders` | `false` | The AI may use a cart and place orders |
| `blockedActions` | `[]` | More words the AI must never click |
| `secrets` | `[]` | `.env` names the AI may type into password fields without seeing the value |
| `disabledTools` | `[]` | Tools to switch off |
| `tools` | `{}` | Your own tools |
| `maxSteps` | `25` | AI replies for one instruction |
| `replyTimeout` | `240` | Seconds to wait for one reply |
| `ollamaOptions` | `{}` | For example `{ "num_gpu": 0 }` to use only the CPU |
| `fallbackModel` | | A stronger model that continues when the first one gives up: `{ model: 'qwen3:8b' }`, or with `provider` and `apiURL` |
| `dismissButtons` | `Accept`, `Accept all`, `Accept cookies`, `Allow all`, `Got it` | Popup buttons clicked by themselves |
| `knowledge` | `{ folder: 'knowledge', search: 'keywords', topK: 3 }` | Notes for the AI. `search: 'ollama'` finds them by meaning with `embeddingModel` (`nomic-embed-text`) |

Change settings for one file: `test.use({ aiOptions: { allowFormSubmit: true } })`

### Add a tool

```ts
tools: {
  uploadPhoto: {
    description: 'Uploads the test photo',
    run: async (_input, { page }) => {
      await page.getByLabel('Photo').setInputFiles('test-data/photo.png');
      return 'The photo was uploaded';
    },
  },
},
```

## Writing test cases with help

The same rules and the same AI help any editor or tool:

```ts
import { lintCases, writeCases, completeCases, suggestNext } from 'testwhisper';
```

`lintCases(text)` needs no AI. It finds test cases with no steps or no check, vague results ("works fine"), missing test data, passwords written in the file, and missing negative or boundary cases.

## Commands

| Command | What it does |
|---|---|
| `npx testwhisper doctor` | Checks that everything is ready, and how to fix it |
| `npx testwhisper review` | Accept or reject the steps the AI fixed (`--accept-all` for CI) |
| `npx testwhisper guard` | Checks that no secrets can end up in git; `guard --fix` takes them out |
| `npx testwhisper cases lint` | Checks your `.md` / `.txt` test cases against simple rules, with no AI (`--strict` fails on warnings too) |
| `npx testwhisper cases new <name> --from ticket.txt` | Writes `tests/cases/<name>.md` from acceptance criteria with the AI (`--ac "<text>"`, `--count 8`) |
| `npx testwhisper cases complete <file>` | Writes the steps of test cases that have only a title, and adds missing negative and boundary cases (`--dry-run`) |
| `npx testwhisper cases next <file> --line <n>` | The next line at the cursor, for editors and plugins (`--json`; `--stdin` for unsaved text). GhostCoder uses it for ghost text in `.md` test cases |
| `npx testwhisper secure check [page…]` | Passive security checks of the test site, with an HTML report (`--url`, `--strict`, `--json`) |
| `npx testwhisper secure cases <file>` | Security test cases from functional cases (`--no-ai`, `--count 8`) |
| `npx testwhisper secure init` | Adds `tests/ui/security.spec` and the npm scripts `secure` and `test:security` |
| `npx testwhisper perf check [page…]` | Page speed: Core Web Vitals on desktop and mobile, with an HTML report (`--desktop`, `--mobile`, `--runs`, `--strict`) |
| `npx testwhisper perf init` | Adds `tests/ui/performance.spec`, `perf.budget.json` and the npm scripts `perf` and `test:perf` |
| `npx testwhisper help` | The commands, and the questions in your `HELP.md` |
