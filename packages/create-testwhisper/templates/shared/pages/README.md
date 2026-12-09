# pages — one file per page of your website (Page Object Model)

Used by the normal tests in `tests/ui/`. Test cases in `tests/cases/` do not need it.

- Make one file per page, for example `LoginPage.ts`, with its buttons and fields.
- Find elements by what the user sees: `page.getByRole('button', { name: 'Save' })`, `page.getByLabel('Email')`.
- Keep checks (`expect`) in the tests, not here.

See `HomePage` for an example.
