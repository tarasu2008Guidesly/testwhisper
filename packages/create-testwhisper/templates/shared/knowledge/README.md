# knowledge — notes that help the AI understand your application

The AI reads the notes that match each step before it acts (this is called RAG).
Use it for things a new tester would need to be told:

- "The Save button is called **Update** on the Settings page."
- "After login, a **What's new** popup opens. Close it with **Got it**."
- "Test accounts: use the user **demo**. The password is in `.env` as TEST_PASSWORD."
- "Prices are shown without tax on the cart page, and with tax at checkout."

## How to write notes

- Use `.md` or `.txt` files. Any name, any sub-folder.
- **Leave an empty line between notes.** Each paragraph is found on its own.
- Use the words the steps use: a note about "Trip" is found for `Choose "City tour" in Trip`.
- Never put passwords or keys here. Notes go to the AI.

## Search by meaning (optional)

By default notes are found by matching words. It needs nothing extra.
To find notes by meaning, set this in `ai.config`, then run `ollama pull nomic-embed-text`:

```
knowledge: { search: 'ollama' },
```

The AI also learns from fixes: when a renamed button is fixed, the fix is added to the notes by itself.
