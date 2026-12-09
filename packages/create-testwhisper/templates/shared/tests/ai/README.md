# tests/ai — tests that use the AI

Run them one at a time, with more time: `npm run test:ai`

| File | What it is |
|---|---|
| `cases.spec` | Runs every test case in `tests/cases/`. You do not need to change it |
| `practice.spec` | Code + AI on the practice form |
| `my-first.spec` | A starting point for your own website |

In code you can use:

```
await ai('Type "Sam" in Full Name and click Save');                 // do steps
const { price } = await ai.extract('the total', { price: 'number' }); // read a value
const names = await ai.observe('buttons that delete something');      // list, no click
await healClick(page.getByRole('button', { name: 'Save' }));          // click, AI helps if renamed
```

Let the AI do the steps, and let `expect` decide if the result is right.
