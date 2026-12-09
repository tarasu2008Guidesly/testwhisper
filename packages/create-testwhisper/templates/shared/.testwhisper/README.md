# .testwhisper — what the AI learned

Commit this folder, so the whole team gets the same results and fewer AI calls.

| File | What it is |
|---|---|
| `*.json` (one per step) | Steps that worked. Next time they are repeated **without AI**. |
| `heals.json` | Fixes for renamed buttons and fields. Review them: `npm run review` |
| `knowledge-index.json` | A cache for search by meaning. Not in git, made again when needed. |

To make the AI do a step again from the start, delete this folder (except this README).
