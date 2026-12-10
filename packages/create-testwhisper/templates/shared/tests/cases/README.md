# tests/cases — your test cases, in plain English

Put your test cases here. **No code needed.** Each file can hold many test cases.

- A **heading** (`# Log in`) starts a test case.
- **Each line under it is one step.** Numbers and bullets are fine: `1. Click Save` or `- Click Save`.
- `Expected: "Welcome" appears` becomes a check.
- `Check that "Welcome" appears` is checked directly, without AI, so it is fast and exact.
- `Open /login` goes to that page directly, without AI.

Run them: `npm run test:cases`

## Help while you write

- **In VS Code**: in a `.md` file, type `tc` and press Tab for a new test case. Also `tcneg`, `tcbound`, `open`, `click`, `type`, `secret`, `choose`, `tick`, `check`, `exp`.
- **Check your cases** (no AI, instant): `npm run lint:cases`
- **From a ticket**: save the acceptance criteria in a file, then `npx testwhisper cases new login --from ticket.txt`
- **Fill in the rest**: write only the titles, then `npx testwhisper cases complete tests/cases/login.md`. It writes the steps and adds missing negative and boundary cases, marked for your review.

## Formats you can use

| Format | Example | Where it often comes from |
|---|---|---|
| `.md` | `_examples/login.md` | Written by hand (best) |
| `.txt` | `_examples/smoke.txt` | Notes, emails, Word copy-paste |
| `.feature` | `_examples/cart.feature` | Cucumber / BDD (Given, When, Then) |
| `.csv` | `_examples/jira-export.csv` | Jira, Zephyr, Xray exports |
| `.tsv` | – | Copy from Excel or Google Sheets |
| `.xlsx` | `_examples/test-cases.xlsx` | Excel, TestRail, Xray exports |
| `.json` | `_examples/zephyr.json` | Zephyr, TestRail API, other tools |

For tables (CSV, TSV, Excel) the columns are found by their names: **Title / Summary / Name**, **Steps / Action**, **Expected Result**, **ID / Key**, **Labels / Tags**.
A row with no title continues the test case above it, so "one row per step" exports work.

## Test data: one run per row

Write `<name>` (or `{name}`) in the steps, and add a table under the test case. It runs once per row:

```
# Log in as <user>
1. Type "<user>" in Username
2. Click "Sign in"
3. Check that "Welcome, <user>" appears

| user  |
|-------|
| demo  |
| admin |
```

Or keep the data in a file: write `Data: users.csv` (or `.xlsx`, `.json`) under the test case.
In a CSV or Excel test case file, put the data file's name in a **Data** column.

## Settings for one file

Put them at the top of a `.md` or `.txt` file:

```
---
baseURL: https://staging.example.com
allowFormSubmit: true
tags: smoke
---
```

## Good to know

- Files and folders that start with `_` are skipped. `_examples/` is only for reading.
- Write the names you see on the screen: `Click "Save changes"`, not `Click the blue button`.
- One action per line works best.
- Passwords: `Type the secret TEST_PASSWORD in Password`. The value is in `.env`, and the AI never sees it.
- After a test passes, Playwright code is written to `generated/`. See `generated/README.md`.
