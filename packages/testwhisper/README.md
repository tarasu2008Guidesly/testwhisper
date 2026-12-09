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

## Commands

`npx testwhisper doctor` checks that everything is ready. `npx testwhisper guard` checks that no secrets can end up in git, and `guard --fix` takes them out.
