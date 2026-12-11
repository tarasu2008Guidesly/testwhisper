# HELP — How do I…?

Short answers for everyday work. Run `npm run help` to see this list in the terminal.
The first section is a guide to every folder of this project.

---

## Project folders

```
tests/cases/    ★ your test cases in plain English. Each heading is one test case
tests/ui/       normal Playwright tests: fast, no AI (security.spec and performance.spec go here)
tests/ai/       cases.spec runs tests/cases with the AI. You do not need to change it
pages/          page objects (one file per page) for tests/ui. Test cases do not need them
knowledge/      notes about your application that help the AI
generated/      Playwright code written from passed test cases
examples/       practice-form.html and one sample of each test case format (not run)
reports/        results: test-results/ (screenshots, testwhisper-review.md, Jira bugs), playwright-report/, security/, perf/
.testwhisper/   what the AI learned: saved steps, fixes (heals.json), page names
```

- **tests/cases/**: write test cases here (see "Test cases" below). Files and folders that start with `_` are skipped.
- **tests/ui/**: normal Playwright tests with the page objects in `pages/`. Find elements by what the user sees: `page.getByRole('button', { name: 'Save' })`, `page.getByLabel('Email')`. Keep `expect` in the tests, not in the page objects. Run: `npm run test:ui`
- **tests/ai/**: code that uses the AI: `await ai('Type "Sam" in Full Name and click Save')`, `await ai.extract('the total', { price: 'number' })`, `await ai.observe('buttons that delete something')`, `await healClick(page.getByRole('button', { name: 'Save' }))`. Let the AI do the steps and let `expect` decide. Run: `npm run test:ai`
- **generated/**: when a test case passes, its steps are written here as normal Playwright code. It runs without AI: `npm run test:generated`. Do not edit these files: change the test case and run it again. To keep one and change it, move it to `tests/ui/`. Commit this folder.
- **knowledge/**: `.md` or `.txt` notes, with an empty line between notes, for things a new tester would need to be told: "After login, a What's new popup opens. Close it with Got it." Never put passwords here: notes go to the AI.
- **examples/**: the practice form used by `tests/cases/practice.md`, and `test-case-formats/` with one sample of each format. Copy one into `tests/cases/` to use it. You can delete the folder (with `tests/cases/practice.md` and `tests/ai/practice.spec`) when you do not need it.
- **reports/**: made by every run, not in git. Safe to delete at any time.
- **.testwhisper/**: commit it, so the whole team gets the same results and fewer AI calls. `*.json` files are steps that worked (repeated without AI), `heals.json` holds fixes to review with `npm run review`. To make the AI do a step again from the start, delete the step's file.

---

## Start

### How do I check that everything is ready?
Run `npm run doctor`. It checks Node.js, Playwright, the AI model, the notes and secrets, and says how to fix each problem.

### How do I run the tests?
| Command | What it runs |
|---|---|
| `npm run test:cases` | Your plain-English test cases in `tests/cases/` |
| `npm run test:generated` | The Playwright code written from passed test cases. No AI |
| `npm run test:failed` | Only the tests that failed in the last run |
| `npm run test:ui` | Normal Playwright tests in `tests/ui/`. No AI |
| `npm run test:ai` | Everything in `tests/ai/`, test cases included |
| `npm run fix` | Runs the test cases, fixes what is safe to fix, and runs the failed ones again |
| `npm run reports` | Lists every run and opens the reports page, with links to every result |
| `npm run report` | Opens the last Playwright report in the browser |

### Where are my results?
All in `reports/`. Open **`reports/index.html`** (or run `npm run reports`):

- **Latest**: the last test run, auto-fix, security check and page speed check, with the pass rate, failures, run time and AI use
- **Trend**: pass rate and run time of the last 20 test runs. Click a dot to open that run
- **All runs**: every run, newest first. **Details** opens the run's own page: every test with its result, time, the step that failed, the error and the screenshot (filter by failed, flaky, passed, or search), where the failures are, the slowest tests, and the site, browser, AI model and versions it ran with

Each run keeps its own copy of its review, bug reports and screenshots in `reports/runs/`, so older runs still open after new ones.

| Run | Its results |
|---|---|
| 🧪 Tests | `reports/playwright-report/` (Playwright report), `reports/test-results/testwhisper-review.md` (what failed and why), `testwhisper-bugs.md` and `.csv` (for Jira), screenshots |
| 🔧 Auto-fix | `reports/testwhisper-fix.md` (what was changed, what is left), `reports/fix-backups/` (the files before the change) |
| 🔒 Security | `reports/security/index.html` |
| ⚡ Page speed | `reports/perf/index.html` |

### How do I run only some tests?
- One file: `npx playwright test --project=ai -g "login.md"`
- One test case: `npx playwright test --project=ai -g "Book a city tour"`
- By tag: `npx playwright test --project=ai --grep @smoke`

---

## Test cases (no code)

### How do I write a test case?
Make a `.md` file in `tests/cases/`. A heading starts a test case, and each line is a step:

```
# Log in
1. Open /login
2. Type "demo" in Username
3. Type the secret TEST_PASSWORD in Password
4. Click "Sign in"
Expected: "Welcome, demo" appears
```

### How do I write a good step?
- One action per line: `Click Save`, `Type "Sam" in Name`, `Choose "Boat trip" in Trip`, `Tick "I agree"`.
- Use the words on the screen, in quotes when they have spaces.
- Checks: `Check that "Order placed" appears` is exact and needs no AI. Without quotes (`Check that the cart is empty`) the AI looks.
- Pages: `Open /login` or `Open the home page` goes there directly.

### Which steps need the AI?
Simple steps run directly, without AI, as fast as normal Playwright code: `Open /login`, `Click "Continue"`, `Hover over "More"`, `Type "Sam Lee" in Full Name`, `Choose "City tour" in Trip`, `Tick "I need a guide"`, `Press Enter`, and checks like `Check that "Welcome" appears`. Put the exact text of buttons and values in quotes. The AI is only asked when the element is not found as written (and its fix waits for your review), or for steps that need thinking, such as "Click the first product" or "Type a new email".

### Can the AI write the test cases for me?
Yes, and you review them:
- From acceptance criteria: save them in a file (`ticket.txt`), then `npx testwhisper cases new login --from ticket.txt`. Or `--ac "Users can reset their password by email"`.
- For one test case: write only its title, then `npx testwhisper cases steps tests/cases/login.md --line 12 --write` (12 = the title's line). Instantly, with no AI: add `--quick`. With GhostCoder: press Enter after the title, then Tab.
- Write only the titles of the cases you want, then `npx testwhisper cases complete tests/cases/login.md`. The AI writes their steps and adds the cases you missed (wrong input, empty fields, limits). New ones start with a "Suggested by testwhisper" line. Add `--dry-run` to only look.
- A bigger model writes better cases. See "How do I add a stronger model for hard steps?"

### How do I check my test cases before I run them?
`npm run lint:cases`. No AI, so it is instant. It finds cases with no steps or no check, vague results such as "works fine", values that are not given ("Type a name"), passwords in the file, and missing negative or boundary cases.

### Is there autocomplete while I type?
In VS Code, yes, in three ways:
- **Shortcuts:** in a `.md` file in `tests/cases/`, type `tc` and press Tab for a whole test case, then Tab again to jump to the next part. Short ones for steps: `open`, `click`, `type`, `secret`, `choose`, `tick`, `press`, `check`, `exp`. They are in `.vscode/testcases.code-snippets`: add your own there.
- **Grey text (with the GhostCoder extension):** VS Code offers to install it when you open this project. It finishes the line you are typing (`# Load the home page` → `and check the logo is visible`), gives `Click "Sign in"` with the real button names, and writes all the steps of a test case that has only a title. Titles and whole test cases come instantly, with no AI, from the real names of your pages; the AI is used only when there is no instant answer. Press **Tab** to accept, **Esc** to ignore. Buttons above each test case: ⚡ Write steps (instant), ✨ Write with AI, ➕ Negative & boundary cases, ▶ Run.
- **The AI feels slow?** On a computer without a usable graphics card the AI runs on the CPU and can take a minute or more. Use ⚡ Write steps and the instant grey text, or a smaller or cloud model in `ai.config.ts`.
- **Tasks, without GhostCoder:** Ctrl+Shift+P → **Tasks: Run Task** → "testwhisper: write the steps of this test case" (with the cursor on a title), "add negative and boundary test cases", "run the test cases of this file".

### How do suggestions know my real button and field names?
From the test cases you already wrote, and from every step that passed. To teach them a page before you write its test cases: `npx testwhisper cases page /login /signup`. It opens the pages once and saves their names in `.testwhisper/pages.json`. Commit it, so the whole team gets the same suggestions.

### How do I use test cases from Jira, TestRail, Zephyr, Xray or Excel?
Export them as **CSV, Excel (.xlsx) or JSON** and put the file in `tests/cases/`. The columns are found by name (Title/Summary, Steps/Action, Expected Result, ID/Key, Labels).
See `examples/test-case-formats/` for one sample of each format: `.md` (written by hand, best), `.txt` (notes, emails), `.feature` (Cucumber), `.csv` (Jira, Zephyr, Xray), `.tsv` (copied from Excel or Google Sheets), `.xlsx` (Excel, TestRail, Xray) and `.json` (Zephyr, TestRail API). In tables the columns are found by their names: **Title / Summary / Name**, **Steps / Action**, **Expected Result**, **ID / Key**, **Labels / Tags**. A row with no title continues the test case above it, so "one row per step" exports work.

### How do I use Cucumber / Gherkin (.feature) files?
Put them in `tests/cases/`. Background, tags, Scenario Outline and Examples work. Given/When/Then are read as plain steps.

### How do I run one test case with many rows of data?
Write `<name>` in the steps and add a table under the test case, with one column per value. It runs once per row. Or write `Data: users.csv` (or `.xlsx`, `.json`) under the test case to use a file. In a CSV or Excel test case file, put the data file's name in a **Data** column.

### How do I type a password?
Add it to `.env` (for example `TEST_PASSWORD=...`) and to `secrets` in `ai.config`. Then write: `Type the secret TEST_PASSWORD in Password`. The AI never sees the value.

### How do I test a different website in one file?
Put settings at the top of the file:
```
---
baseURL: https://staging.example.com
allowFormSubmit: true
---
```

### How do I stop a file from running?
Start its name with `_`, for example `_draft-checkout.md`.

---

## When a test fails

### How do I know if it is a bug or a test problem?
Read the first line of the error, and `reports/test-results/testwhisper-review.md`:

| Label | Meaning | What to do |
|---|---|---|
| 🐞 Possible bug | A check failed, or the page showed an error | Check the application, raise a bug |
| 🔧 Test needs an update | The page changed and the AI could not find the way | Change the step in the test case |
| 🛡️ Blocked by a guardrail | The step needs something not allowed | Allow it in `ai.config` or the file settings, if safe |
| 🤖 AI problem | The AI service did not answer | Run `npm run doctor` |

The same cause is listed once, even if 50 tests failed because of it.

### Can testwhisper fix failed tests by itself?
Yes, the safe ones. `npm run fix` runs the test cases, reads what failed, and runs the failed ones again after each fix (up to 3 rounds):

| Problem | What `fix` does |
|---|---|
| A step names a button or field that is not on the page, and one name on the page is clearly the same (`"Sign in"` → `"Log in"`) | Changes the step in the test case file. The old file is kept in `reports/fix-backups/` |
| A package is not installed | Runs `npm install` |
| A check failed (`Check that…`, `Expected:`) | **Never changed.** It may be a real bug: it goes to the Jira bug report |
| No clear match on the page, a guardrail, the AI, a timeout | Left for you, with what is on the page now and what to try |

`npm run fix -- --ask` asks before each change, `--dry-run` shows the changes without making them, `--last` starts from the run you just did. The list of changes is in `reports/testwhisper-fix.md`.

### A button was renamed. Do I need to fix every test?
No. The AI finds the new button once, and the fix is saved in `.testwhisper/heals.json`. Other tests use it without AI.
Check the fixes with `npm run review`: **accept** if it is the same button, **reject** if the AI picked the wrong one.

### How do I run only the tests that failed?
`npm run test:failed`. It runs again only what failed last time. Passed steps are repeated without AI anyway, so a full run is also quick.

### What does 🌀 flaky mean?
The test failed, then passed on a retry with nothing changed. It is not a bug and not a page change: usually a slow page or a timing problem. On GitHub Actions each failed test is tried once more, so flaky tests are found there.

### How do I raise a Jira bug from a failure?
Open `reports/test-results/testwhisper-bugs.md`: each 🐞 possible bug is written as a bug with steps, expected and actual result, and a screenshot path. Copy it into Jira, or import `testwhisper-bugs.csv` (Jira: **Issues → Import issues from CSV**). Check it is a real bug first.

### How much did the AI do in this run?
The last lines of a run say how many AI calls were made, and how many steps needed no AI. It is also at the top of `reports/test-results/testwhisper-review.md`.

### How do I see what the AI did?
Run `npm run report`, open the test, and look at the steps and the **AI steps** attachment. The Playwright code it wrote is in `generated/`.

### The AI is slow or makes mistakes. What can I do?
- Write smaller steps: one action per line.
- Add a note in `knowledge/` (see below).
- Use a bigger model in `ai.config`, or add a `fallbackModel` for hard steps.
- Run the test once more: steps that worked are repeated without AI.

---

## Settings (ai.config)

### How do I change the website or the AI model?
Open `ai.config.ts` (or `.js`): `baseURL` is the website, `provider` and `model` are the AI. Run `npm run doctor` after a change.

### How do I let the AI send forms or place orders?
Set `allowFormSubmit: true` or `allowOrders: true` in `ai.config`. Use them only on a test site. Payments and account deletion are always blocked.

### How do I add a stronger model for hard steps?
In `ai.config`:
```
fallbackModel: { model: 'qwen3:8b' },
```
When the first model gives up, the stronger one continues the same work.

### How do I close cookie banners and popups by themselves?
They are closed when a button named "Accept", "Accept all", "Allow all" or "Got it" appears. Add your own names in `ai.config`:
```
dismissButtons: ['Accept', 'Got it', 'No thanks'],
```

---

## Notes for the AI (knowledge)

### How do I teach the AI about my application?
Write notes in `knowledge/`, in `.md` or `.txt` files, with an empty line between notes. Example: "The Save button is called Update on the Settings page."

### How do I find notes by meaning, not only by words?
Set `knowledge: { search: 'ollama' }` in `ai.config`, then run `ollama pull nomic-embed-text`.

---

## Code (optional)

### How do I write a normal Playwright test?
Put it in `tests/ui/`, and use the page objects in `pages/`.

### How do I mix code and AI in one test?
In `tests/ai/`, use the `ai` fixture: `await ai('Type "Sam" in Name and click Save')`, then check with `expect`.

### How do I keep a generated test and change it?
Move the file from `generated/` to `tests/ui/`, then change it like any Playwright test.

---

## Security

### How do I check the security of my test site?
`npx testwhisper secure init` once, then `npm run secure`. It only reads pages (about 15 requests): nothing is typed, sent or attacked. Open `reports/security/index.html` for the report, grouped by the OWASP Top 10. Add more pages: `npx testwhisper secure check / /login /signup`. In CI: `npm run test:security` (one Playwright test per check).

### Can it write security test cases?
`npx testwhisper secure cases tests/cases/login.md` writes `tests/security/login.security.md`: wrong password 10 times, SQL and script text in fields, another user's ID in the address, negative quantities and more, with the names of your fields and buttons. Review them. Cases tagged `@manual` need a person; move the others to `tests/cases/` to run them with the AI. `--no-ai` uses only the rules.

### Does a green report mean the site is secure?
No. The report lists what it does not cover: pages behind a login, one user opening another user's data, typing attack text, business rules and your own packages. Run the security test cases for those, and keep your yearly penetration test.

## Page speed

### How do I check how fast my pages are?
`npx testwhisper perf init` once, then `npm run perf`. Each page opens in Chromium on desktop and on a slow phone (4G), three times, and the median counts. You get LCP, CLS and Total Blocking Time (the Core Web Vitals), first paint, first byte, load time, page weight and slow requests. Open `reports/perf/index.html` for the report. More pages: `npx testwhisper perf check / /login /products`.

### When does a page fail?
With Google's limits: "good" passes, "needs work" is a warning, "poor" fails (for example LCP over 4 s). For your own limits, write them in `perf.budget.json`, for example `{ "lcp": 2000, "pages": { "/checkout": { "lcp": 3000 } } }`. In CI: `npm run test:perf`.

### Can I measure a page behind the login?
Yes, in a test: log in first, then `const metrics = await measurePage(page, '/account')` from `testwhisper/performance`, and `checkBudgets(metrics)`.

## Team and safety

### What do I commit to git?
Commit everything except `.env`, `.auth/` and `reports/` (they are in `.gitignore`).
**Do** commit `tests/cases/`, `knowledge/`, `generated/` and `.testwhisper/`, so the team shares results.

### How do I keep secrets out of git?
Run `npm run guard`. It runs before every commit by itself.

### Does healing work on GitHub Actions?
Yes. The workflow in `.github/workflows/` runs the AI tests every night, or when you click **Run workflow** on the Actions tab.
- Add your secrets in GitHub (**Settings → Secrets and variables → Actions**): the AI key if you use a cloud AI, and `TEST_PASSWORD`.
- New saved steps and fixes are sent back to you as a **pull request** named "testwhisper: review AI fixes". Check it and merge it, so the next runs need less AI.
- To allow that pull request, turn on **Settings → Actions → General → Allow GitHub Actions to create and approve pull requests**. Without it, the fixes are in the **ai-results** download of the run.
- The review is also shown on the run's summary page.
- Every push and pull request runs the normal tests and the code in `generated/`, with no AI, so a red result there is a real problem.

### A new person joins. What do they do?
`npm install`, copy `.env.example` to `.env` and fill it in, then `npm run doctor`.
