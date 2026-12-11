# create-testwhisper

Sets up Playwright tests with AI in one command:

```
npm init testwhisper@latest
```

Choose TypeScript or JavaScript, and the AI you want to use. It installs everything and checks that it works.

You get a clear project:

```
tests/cases/   your test cases in plain English (Markdown, text, Gherkin, CSV, Excel, JSON, Jira, TestRail, Zephyr, Xray)
tests/ui/      normal Playwright tests        tests/ai/   runs the test cases with the AI
pages/         page objects                   knowledge/  notes that help the AI
generated/     code written from passed cases examples/   a practice form and one sample per format
reports/       every result, in one folder    HELP.md     one guide: "How do I…?" and every folder explained
```

Without questions: `npm init testwhisper@latest my-tests -- --yes --stack playwright-js --url https://staging.example.com`

All options: `npm init testwhisper@latest -- --help`

## Add it to a project you already have

```bash
npm init testwhisper@latest -- --add
```

Run it in your project's folder (not in a project that already has testwhisper: that stops, and tells you how to update instead). testwhisper goes in its own folder, `ai-tests/`, with its own Playwright config, so your files stay as they are:

- `package.json` only gets lines added: the `testwhisper` package and `tw:` scripts (`npm run tw:cases`, `tw:generated`, `tw:review`…). Your scripts and your Playwright version are kept.
- `.gitignore` only gets lines added. A new `.github/workflows/testwhisper.yml` sits next to your own CI.
- Your Playwright config, tsconfig, README, page objects and tests are not touched. If your config would also run `ai-tests/`, you are told the one line to paste.
- It shows the plan first, and writes nothing until you say yes. `--dry-run` shows the plan only. It stops if your tracked files have changes that are not committed, so git can always undo it.

## No Ollama yet?

The setup asks what to do, with a numbered list: install Ollama now (winget on Windows, Homebrew on Mac, the official script on Linux), use a cloud AI instead, or skip. It then starts Ollama and shows the models, with their sizes.

