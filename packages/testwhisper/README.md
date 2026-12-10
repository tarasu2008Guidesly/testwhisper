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

Add the reporter to group failures and list fixes in `test-results/testwhisper-review.md`:

```ts
reporter: [['list'], ['testwhisper/reporter']],
```

The reporter also lists flaky tests (failed, then passed on retry), shows a screenshot for each failure, prints how many steps needed no AI, and writes each possible bug as `test-results/testwhisper-bugs.md` and `testwhisper-bugs.csv` for Jira.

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
| `npx testwhisper help` | The commands, and the questions in your `HELP.md` |
