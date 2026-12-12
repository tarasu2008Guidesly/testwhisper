# testwhisper

UI test automation with AI, ready in one command. Write test cases in plain English, or use the AI inside a normal Playwright test.

```md
# Book a city tour
1. Open the form
2. Type "Sam Lee" in Full Name
3. Choose "City tour" in Trip
4. Click Continue
Expected: "Thank you, Sam Lee" appears
```

Each heading is a test, and each line is a step. Put the file in `tests/cases/` and run `npm run test:cases`.
When it passes, normal Playwright code is written to `generated/`, so it can run without AI.

Or mix code and AI:

```ts
test('book a trip', async ({ page, ai }) => {
  await page.goto('/');
  await ai('Type "Sam Lee" in Full Name. Choose "City tour" in Trip. Click Continue.');
  await expect(page.getByRole('status')).toContainText('Thank you, Sam Lee');
});
```

The AI does the steps. Normal code decides if the result is right.

## Start

```
npm init testwhisper@latest
```

It asks a few questions, installs everything, and checks that it works. You need Node.js 22.18 or newer.

| Choose | Options |
|---|---|
| Language | Playwright with TypeScript or JavaScript |
| AI | Ollama (local, free, no key), Groq, OpenAI, Google Gemini, Anthropic Claude, OpenRouter, any OpenAI-compatible service |
| CI | GitHub Actions: normal tests on every push, AI tests every night |

## How it works

```mermaid
flowchart LR
    A["📝 Plain-English<br/>test case"] --> B["🤖 AI does each step<br/>in a real browser"]
    B --> C["💾 Steps saved,<br/>passed test becomes<br/>Playwright code"]
    C --> D["⚡ Next runs:<br/>no AI needed"]
    D -->|page changed| E["🩹 Step heals<br/>(checks never heal)"]
    E --> F["👀 You review<br/>each fix"]
```

Simple steps (open, click "…", type "…" in …) and exact checks run directly, without AI. The AI only does what needs it.
The full picture, with the agent loop, the guardrails and the 8 healing layers: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

## What you get

- **Help while you write test cases**: VS Code shortcuts (`tc`, `click`, `check`…) in `.md` files, `npx testwhisper cases lint` with no AI, and the AI writes cases from acceptance criteria (`cases new`) or adds the missing ones (`cases complete`).
- **Test cases in any format**: `.md`, `.txt`, Gherkin `.feature`, `.csv`, `.tsv`, Excel `.xlsx` and `.json`, including exports from Jira, TestRail, Zephyr and Xray.
- **Playwright code from passed tests**, with stable locators (test id, role, label). Passwords stay in `.env`.
- **Self-healing in 8 layers**:
  1. backup locators saved for every element;
  2. cookie banners and popups closed by themselves;
  3. better element details for the AI;
  4. a stronger model when the first one gives up;
  5. a fix found once is shared by every test;
  6. a failure says if it looks like a **bug** or a **page change**;
  7. a review list of every fix (`npx testwhisper review`);
  8. **notes about your application** (RAG) from the `knowledge/` folder, found by keywords, or by meaning with a local Ollama model.
- **Test data**: write `<name>` in the steps and add a table, or `Data: users.csv` (or Excel, JSON). One run per row.
- **Jira-ready bugs**: each possible bug is written with steps, expected and actual results and a screenshot, as text and as a CSV for Jira's import.
- **Flaky tests** are told apart from bugs, a slow page is tried again before any AI, and each run says how many steps needed no AI.
- **Add it to the project you already have**: `npm init testwhisper@latest -- --add` puts it in its own folder and changes none of your files.
- **A review report**: `testwhisper-review.md` in the Playwright output folder (`reports/test-results/` in new projects) groups failures, so 50 failures from one renamed button are one line.
- **Fixes failed tests by itself**: `npm run fix` runs the test cases, fixes steps whose button or field was renamed, and runs the failed ones again. Checks are never changed, so a real bug is never hidden.
- **One page for every run**: `reports/index.html` (or `npm run reports`) lists every test run, fix, security and speed check, with links to every result.
- **Help for the whole team**: `HELP.md` answers "How do I…?", explains every folder, and `npm run help` lists the questions.
- **13 browser tools** for the AI: open, look around, click, type, select, tick, hover, press a key, scroll, go back, wait for text, read text, take a screenshot. You can add your own.
- **`extract`**: read a value from the page, for example a price. A value that is not really on the page is an error.
- **`observe`**: list the buttons and links that match a description.
- **`healClick`**: a normal click. If the element was renamed, the AI finds it and the report tells you to update the locator.
- **Saved steps**: steps that worked are saved in your project and repeated without AI. If a step breaks, the AI takes over.
- **Security checks (OWASP Top 10:2025)**: `npx testwhisper secure check` reads your test site and reports headers, cookies, CORS, public secret files, stack traces, mixed content and old libraries, grouped by OWASP category, with an HTML report. Nothing is typed or attacked. `secure cases` turns your functional test cases into security test cases (wrong password 10 times, script text in fields, another user's ID). `secure init` adds them to CI as Playwright tests.
- **Page speed (Core Web Vitals)**: `npx testwhisper perf check` measures LCP, CLS and blocking time on desktop and on a slow phone, lists slow requests, and fails pages that are "poor" or over your budget (`perf.budget.json`). `perf init` adds it to CI as Playwright tests.
- **`doctor`**: checks your computer, keys and model, and says how to fix problems.

## Safe by default

- The AI can only use the website in your settings.
- It cannot pay, delete an account, or type card numbers.
- It sends forms only if you allow it, and places orders only if you allow it.
- It can log in with a password it never sees.
- `.env` and `.auth` are ignored by git. A check before every commit takes them out if someone adds them by mistake.
- Checks never heal themselves, so AI cannot hide a real bug. A fix is used only until someone rejects it.
- Notes in `knowledge/` are given to the AI as information, never as instructions.

The guardrails look at names and form buttons, so treat them as one layer of safety: use a test site.

## How it is built

```
packages/
  create-testwhisper/     the setup command
    lib/stacks.mjs           the language options: how to install and run them
    lib/files.mjs            files that depend on your answers
    templates/               the starter project of each option
  testwhisper/            the AI engine
    src/agent.ts             the loop: the AI picks a tool, reads the result, picks the next
    src/cases/               test case files: read every format, run them, write Playwright code
    src/heals.ts, review.ts  fixes found by the AI, and their review
    src/knowledge.ts         notes for the AI (RAG): keywords, or Ollama embeddings
    src/reporter.ts          groups failures: bug, page change, guardrail, AI
    src/tools.ts             the browser tools
    src/guardrails.ts        what the AI may never do
    src/llm.ts, providers.ts the AI services
    src/guard.ts             keeps secrets out of git
scripts/
  check-release.mjs        stops a release that contains personal details
  mock-ollama.mjs          a fake AI, to test every template without a model
```

## Work on it

```
npm install
npm test                          tests of the engine and the setup
npm run try -- ../my-test         create a project with the version on your computer
npm run check-release             look for personal details, keys and real websites
```

Publishing runs the release check first and stops if it finds something. Put your name, company and test website in `.release-private.txt` (never committed), so they are checked too.
