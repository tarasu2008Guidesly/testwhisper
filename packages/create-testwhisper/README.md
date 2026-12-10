# create-testwhisper

Sets up Playwright tests with AI in one command:

```
npm init testwhisper@latest
```

Choose TypeScript or JavaScript, and the AI you want to use. It installs everything and checks that it works.

You get a `tests/cases/` folder for test cases in plain English (Markdown, text, Gherkin, CSV, Excel, JSON, and exports from Jira, TestRail, Zephyr and Xray), a `knowledge/` folder for notes that help the AI, a `HELP.md` guide, and a `README.md` in every folder.

Without questions: `npm init testwhisper@latest my-tests -- --yes --stack playwright-js --url https://staging.example.com`

All options: `npm init testwhisper@latest -- --help`

## Add it to a project you already have

```bash
npm init testwhisper@latest -- --add
```

Run it in your project's folder. testwhisper goes in its own folder, `ai-tests/`, with its own Playwright config, so your files stay as they are:

- `package.json` only gets lines added: the `testwhisper` package and `tw:` scripts (`npm run tw:cases`, `tw:generated`, `tw:review`…). Your scripts and your Playwright version are kept.
- `.gitignore` only gets lines added. A new `.github/workflows/testwhisper.yml` sits next to your own CI.
- Your Playwright config, tsconfig, README, page objects and tests are not touched. If your config would also run `ai-tests/`, you are told the one line to paste.
- It shows the plan first, and writes nothing until you say yes. `--dry-run` shows the plan only. It stops if your tracked files have changes that are not committed, so git can always undo it.

## No Ollama yet?

The setup asks what to do, with a numbered list: install Ollama now (winget on Windows, Homebrew on Mac, the official script on Linux), use a cloud AI instead, or skip. It then starts Ollama and shows the models, with their sizes.

