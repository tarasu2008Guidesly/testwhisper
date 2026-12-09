# create-testwhisper

Sets up Playwright tests with AI in one command:

```
npm init testwhisper@latest
```

Choose TypeScript or JavaScript, and the AI you want to use. It installs everything and checks that it works.

You get a `tests/cases/` folder for test cases in plain English (Markdown, text, Gherkin, CSV, Excel, JSON, and exports from Jira, TestRail, Zephyr and Xray), a `knowledge/` folder for notes that help the AI, a `HELP.md` guide, and a `README.md` in every folder.

Without questions: `npm init testwhisper@latest my-tests -- --yes --stack playwright-js --url https://staging.example.com`

All options: `npm init testwhisper@latest -- --help`
