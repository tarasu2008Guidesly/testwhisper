# tests/ui — normal Playwright tests, without AI

Fast, run in parallel, and the same every time. Run them: `npm run test:ui`

- Use the page files in `pages/`.
- To keep a test from `generated/` and change it, move it here.
- If a button is often renamed, use `healClick` from `tests/ai/` instead of `click`.

Playwright guide: https://playwright.dev/docs/writing-tests
