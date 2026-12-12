# How testwhisper works

This page explains what happens inside testwhisper, from a plain-English test case to a passing Playwright test.
The diagrams are drawn by GitHub from the text, so they stay easy to update.

- [1. The big picture](#1-the-big-picture)
- [2. One test case line: AI or no AI?](#2-one-test-case-line-ai-or-no-ai)
- [3. Inside the AI agent loop](#3-inside-the-ai-agent-loop)
- [4. Self-healing in 8 layers](#4-self-healing-in-8-layers)
- [5. What leaves your computer](#5-what-leaves-your-computer)
- [6. Where things are saved](#6-where-things-are-saved)

## 1. The big picture

You write what a user would do. testwhisper reads it, does the steps in a real browser, remembers what worked,
and turns a passed test into normal Playwright code. The AI is only used where it is needed.

```mermaid
flowchart TB
    IN["<b>You write</b><br/>test cases in tests/cases/ (.md .txt .feature .csv .xlsx .json, Jira · TestRail · Zephyr · Xray)<br/>notes about your app in knowledge/ · settings in ai.config.ts"]
    LOAD["<b>Case loader</b><br/>one Playwright test per case, one run per data row"]
    RUN["<b>Case runner</b><br/>goes line by line"]
    RAG["<b>Notes finder (RAG)</b><br/>the notes that fit the step"]
    AGENT["<b>AI agent</b><br/>picks one tool at a time"]
    MODEL["<b>AI model, your choice</b><br/>Ollama on your computer, or<br/>Groq · OpenAI · Gemini · Claude · OpenRouter"]
    TOOLS["<b>13 browser tools + guardrails</b>"]
    BROWSER["<b>Real browser</b><br/>Chromium"]
    OUT["<b>You get</b><br/>Playwright code in generated/ · saved steps and fixes in .testwhisper/<br/>reports: review list, Jira-ready bugs, reports/index.html"]

    IN --> LOAD --> RUN
    RUN -- "simple or saved steps: no AI" --> TOOLS
    RUN -- "everything else" --> AGENT
    RAG --> AGENT
    AGENT <--> MODEL
    AGENT --> TOOLS --> BROWSER
    RUN --> OUT
```

**In short:** Playwright runs the tests as usual. Steps that worked are saved, so the next run repeats them without the AI. Each test case becomes a Playwright test, and testwhisper decides
line by line whether a step can be done directly or needs the AI.

## 2. One test case line: AI or no AI?

Most lines never reach the AI. A line only costs an AI call when nothing cheaper works.

```mermaid
flowchart TD
    L["A line of the test case<br/>e.g. Type &quot;Sam Lee&quot; in Full Name"] --> O{"Open /page ?"}
    O -- yes --> GO["Go to the page directly"] --> NEXT
    O -- no --> C{"Exact check?<br/>Check that &quot;Welcome&quot; appears"}
    C -- yes --> CHK["Checked directly<br/>(a check never heals)"] --> NEXT
    C -- no --> S{"Saved steps from<br/>an earlier run?"}
    S -- yes --> REPLAY["Repeat the saved steps<br/>with backup locators"]
    REPLAY -- worked --> NEXT
    REPLAY -- failed --> WAIT["Slow page? Wait and try once more"]
    WAIT -- worked --> NEXT
    WAIT -- failed --> FIX{"A known fix for this<br/>step on this page?"}
    FIX -- yes, worked --> NEXT
    FIX -- no --> AGENT
    S -- no --> D{"Simple step?<br/>Click / Type / Choose /<br/>Tick / Hover / Press"}
    D -- yes --> DIRECT["Browser tool directly<br/>(same guardrails)"]
    DIRECT -- found --> NEXT
    DIRECT -- not found --> AGENT
    D -- no --> AGENT["AI agent loop<br/>(section 3)"]
    AGENT -- passed --> SAVE["Save the steps and<br/>the element's locators"] --> NEXT["✅ Next line"]
    AGENT -- failed --> LABEL["Failure is labelled:<br/>🐞 possible bug · 🔧 page changed ·<br/>🛡️ blocked · 🤖 AI problem"]
```

Each run ends with a summary such as "12 of 15 lines needed no AI", so you can see how much the AI was used.

## 3. Inside the AI agent loop

The AI never touches the browser itself. It can only ask for one of 13 tools. testwhisper runs the tool,
checks the guardrails on the **real element**, and sends back the result. This repeats until the AI calls `finish`.

```mermaid
sequenceDiagram
    autonumber
    participant R as Case runner
    participant A as AI agent
    participant K as Notes finder (RAG)
    participant M as AI model
    participant T as Browser tools + guardrails
    participant B as Browser

    R->>K: Notes that fit this step?
    K-->>R: The best few notes (topK) from knowledge/ and earlier fixes
    R->>A: Instruction: Choose "Boat trip" in Trip + the notes
    loop until finish (max steps)
        A->>M: Instruction + page address + notes + results so far
        M-->>A: Next tool call, e.g. getPageElements()
        A->>T: Run the tool
        T->>T: Guardrails: payment? delete account?<br/>order or form send not allowed?<br/>password field?
        alt allowed
            T->>B: Act on the page
            B-->>T: Result
            T-->>A: SUCCESS / FAILED + details
        else blocked
            T-->>A: BLOCKED (the test stops)
        end
    end
    M-->>A: finish(passed, summary)
    A-->>R: Result + steps + locators found
    Note over A,M: If the model gives up or does not answer,<br/>a stronger fallback model continues the same<br/>conversation once (healing layer 4).
```

**The 13 tools:** open a page, list the page's elements, click, type, choose an option, tick a box, hover,
press a key, scroll, go back, wait for text, read text, take a screenshot. With secrets in the config there is
one more, `typeSecret`: the AI knows only the **name** of a password, and testwhisper types its value from `.env`.

**Guardrails** are checked inside the tools, on the element itself, so text on a web page or in a test case
cannot talk the AI around them:

| Rule | Default |
|---|---|
| Payments, deleting an account | Never allowed |
| Orders, checkout, booking | Only with `allowOrders: true` |
| Sending forms | Only with `allowFormSubmit: true` (test sites) |
| Typing into password or card fields | Never by the AI; use `typeSecret` |
| Your own words | `blockedActions: ['…']` |
| Instructions written on the web page | Ignored: page text is content to test |

## 4. Self-healing in 8 layers

When a page changes, testwhisper tries the cheapest fix first. Only steps heal; **checks never heal**,
so the AI cannot hide a real bug. You review every fix.

```mermaid
flowchart TD
    BROKE["A saved step no longer works<br/>e.g. the button 'Continue' is now 'Next'"] --> L1
    L1["1 · Backup locators<br/>test id, role and name, label, placeholder, id, text: saved for every element"] -->|still broken| L2
    L2["2 · Popups and slow pages<br/>cookie banners closed, a few seconds to load"] -->|still broken| L5
    L5["5 · A known fix<br/>found once, shared by every test"] -->|none| AIH
    AIH["The AI looks at the page again<br/>3 · with better element details"] -->|cannot| L4
    L4["4 · A stronger fallback model<br/>continues once"] --> RESULT
    AIH -->|found it| RESULT{"Fixed?"}
    RESULT -- yes --> STORE["Fix saved in heals.json<br/>for every test (layer 5)"]
    RESULT -- no --> L6["6 · Failure labelled<br/>🐞 possible bug or 🔧 page change<br/>(an error page makes it a bug)"]
    STORE --> L7["7 · You review<br/>npx testwhisper review<br/>accept or reject each fix"]
    K8["8 · Notes about your app (RAG)<br/>knowledge/ + earlier fixes"] -. "help the AI<br/>at every step" .-> AIH
```

`npm run fix` runs the test cases, applies the safe fixes and runs the failed tests again.
The review report groups failures, so 50 failures from one renamed button are one line.

## 5. What leaves your computer

```mermaid
flowchart LR
    subgraph PC["Your computer"]
        TW["testwhisper"]
        ENV[".env<br/>passwords, keys"]
        OL["Ollama (local AI)"]
        BR["Browser"]
    end
    AIS["Cloud AI you chose<br/>(only if you chose one)"]
    SITE["The website<br/>you test"]

    TW <--> OL
    TW -- "step, page element names,<br/>notes that fit the step" --> AIS
    ENV -- "typed by typeSecret,<br/>never sent to the AI" --> BR
    TW --> BR <--> SITE
```

- With **Ollama**, nothing about your tests leaves your computer.
- With a **cloud AI**, only what the AI needs for the step is sent: the instruction, the page address,
  the names of elements on the page and the notes that fit. Never your passwords.
- testwhisper itself has no server and sends nothing to its author. The setup can count an install
  only if you answer yes at the end (default: no).

## 6. Where things are saved

| Folder or file | What is in it | Commit to git? |
|---|---|---|
| `tests/cases/` | Your test cases | Yes |
| `knowledge/` | Notes about your app, used by the AI (RAG) | Yes |
| `generated/` | Playwright code written from passed test cases | Yes, after review |
| `.testwhisper/` | Saved steps, locators and fixes (`heals.json`) | Yes: other runs and CI reuse them |
| `reports/` | Playwright report, review list, bugs (CSV for Jira), `index.html` | No |
| `.env`, `.auth/` | Passwords, keys and logins | **Never** (the guard checks this) |

## Source map

| Part | File |
|---|---|
| The `ai` fixture for Playwright tests | `packages/testwhisper/src/index.ts` |
| Case loader (all formats) | `src/cases/load.ts`, `src/cases/xlsx.ts` |
| Case runner, line by line | `src/cases/runner.ts` |
| Simple steps without AI | `src/cases/direct.ts` |
| AI agent loop | `src/agent.ts` |
| AI providers | `src/llm.ts`, `src/providers.ts` |
| Browser tools | `src/tools.ts` |
| Guardrails | `src/guardrails.ts` |
| Notes finder (RAG) | `src/knowledge.ts` |
| Saved steps and fixes | `src/saved-steps.ts`, `src/heals.ts`, `src/heal.ts` |
| Code generation | `src/cases/codegen.ts` |
| Review, fix, reports | `src/review.ts`, `src/fix.ts`, `src/reporter.ts`, `src/reports-index.ts` |
| Security and speed checks | `src/secure/`, `src/perf/` |
