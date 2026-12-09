# testwhisper

UI test automation with AI, ready in one command. Write what a user would do, in plain English, in a normal Playwright test.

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
| Language | Playwright with TypeScript or JavaScript. Coming soon: Java, Python, C#, Cypress, Go |
| AI | Ollama (local, free, no key), Groq, OpenAI, Google Gemini, Anthropic Claude, OpenRouter, any OpenAI-compatible service |
| CI | GitHub Actions: normal tests on every push, AI tests every night |

## What you get

- **13 browser tools** for the AI: open, look around, click, type, select, tick, hover, press a key, scroll, go back, wait for text, read text, take a screenshot. You can add your own.
- **`extract`**: read a value from the page, for example a price. A value that is not really on the page is an error.
- **`observe`**: list the buttons and links that match a description.
- **`healClick`**: a normal click. If the element was renamed, the AI finds it and the report tells you to update the locator.
- **Saved steps**: steps that worked are saved in your project and repeated without AI. If a step breaks, the AI takes over.
- **`doctor`**: checks your computer, keys and model, and says how to fix problems.

## Safe by default

- The AI can only use the website in your settings.
- It cannot pay, delete an account, or type card numbers.
- It sends forms only if you allow it, and places orders only if you allow it.
- It can log in with a password it never sees.
- `.env` and `.auth` are ignored by git. A check before every commit takes them out if someone adds them by mistake.
- Checks never heal themselves, so AI cannot hide a real bug.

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
