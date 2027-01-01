---
title: Agent team
sources:
  - agents-cards/
  - tui/src/agent-config.ts
  - tui/src/dashboard-tool.ts
  - tui/src/question-tool.ts
  - tui/src/question-view.tsx
  - tui/src/cli.tsx
  - tui/src/app.tsx
  - tui/src/agent-info.tsx
  - tui/src/agent-session.ts
last_commit: c3b248b
---

# Agent team

**Summary:** A team is the set of agents a `meri-code` process has loaded, each from its own card in `agents-cards/`. One of them, the planner, does not write code: it asks the user questions through `ask_user` and writes a shared board of scratchpads, requirements pages and a plan of goals that the other agents read through six dashboard tools.
**Main code:** `agents-cards/planner.json`, `tui/src/agent-config.ts`, `tui/src/dashboard-tool.ts`, `tui/src/question-tool.ts`, `tui/src/question-view.tsx`, `tui/src/cli.tsx`, `tui/src/app.tsx`, `tui/src/agent-info.tsx`, `tui/src/agent-session.ts`
**Parent:** [Otto Code wiki](entry.md)
**Related:** [TUI](tui.md), [TUI rendering](tui-rendering.md), [Configuration](configuration.md), [Agent loop](agent-loop/entry.md), [Skills and MCP](agent-loop/skills-and-mcp.md)

## Purpose

Several agents working on one feature lose context at every handoff. This layer gives them a shared, file-backed board instead of a shared conversation: one agent decides what to build and in which order, the others read the decisions from disk. It exists only in the terminal UI (`tui/`); the web product runs its own separate stack.

The whole feature is three things: a shipped planner card, six tools that read and write the board, and one tool that lets an agent ask the user a question in a popup.

## How it works

### Where the team comes from

When `meri-code` starts without `--agent`, it loads every `*.json` file in the repository's `agents-cards/` folder, sorted by file name, one agent per file. The agent's name is the file name without `.json`. The folder holds four cards today: `coding-agent`, `kg-creator`, `planner`, `wiki-agent`.

- The loader looks in exactly one place, `resolve(import.meta.dirname, "../../agents-cards")`, relative to the TUI's own source tree — not to the folder the user started in, and with no environment override.
- A missing folder yields no cards, and the TUI falls back to a single config-less agent named `main` with the built-in coding prompt and the four coding tools only. Such an agent gets no `ask_user` and no dashboard tools.
- Every card is read before any agent is built, so each agent's prompt can be filled with the others' cards.
- Cards are validated strictly: an unknown top-level key is an error, and `builtInTools` may only name the four coding tools, `ask_user` and the six dashboard tools. A typo fails at startup.
- Two configs that resolve to the same name abort startup: `Two agent configs are named <name>; rename one file`.

Cards that ship in the repository:

| Card | `builtInTools` | MCP servers |
|---|---|---|
| `coding-agent.json` | `read`, `write`, `edit`, `bash`, `scratchpad_read`, `scratchpad_edit`, `requirements_read`, `plan_read` | none |
| `planner.json` | `read`, `ask_user`, and all six dashboard tools | none at agent level; its `explorer` sub-agent starts the knowledge-graph server |
| `kg-creator.json` | `read`, `bash` | `knowledge_graph`, on the agent and on its `class_extractor` sub-agent |
| `wiki-agent.json` | `read`, `bash`, `edit`, `write` | none |

### The planner

`agents-cards/planner.json` is an ordinary card with a narrower tool list: it has no `write`, `edit` or `bash`, so it cannot change the code it plans. What sets it apart:

- It is the only shipped card with `ask_user`, `requirements_write` and `plan_edit`.
- Its prompt uses the `{{AGENTS}}` placeholder, which is replaced with a one-line card per other loaded agent (name and `description`). It is the only card that uses it.
- It has no `permissions` block, so nothing it does prompts for approval.
- It runs at `reasoningEffort: "high"` and its `explorer` sub-agent runs at `medium` with the knowledge-graph MCP server in `reader` mode.

Its prompt walks through six steps: understand the code through the explorer sub-agent, clarify with `ask_user`, check the architecture, plan the goals, write the board, then follow up by re-reading the plan and the other agents' scratchpads. The prompt is the workflow — the code enforces none of it.

### The dashboard: a shared board on disk

Six tools, each selectable on its own in a card's `builtInTools`, so a card chooses which parts of the board its agent sees. All data is plain JSON under `<cwd>/.meri-code/dashboard/`, where `<cwd>` is the folder `meri-code` was started in. Nothing is kept in memory and nothing goes into the session file.

| Tool | Arguments | Files | What it does |
|---|---|---|---|
| `scratchpad_read` | none | reads `scratchpad/*.json` | Your own pad first, then every other agent's, sorted by name |
| `scratchpad_edit` | `add`, `update`, `remove` | writes `scratchpad/<your agent>.json` | Adds notes as `N1`, `N2`, …; changes or deletes by id. Only your own file: an id owned by another agent is an error |
| `requirements_read` | `page?` | reads `requirements/summary.json`, `pages/<slug>.json` | Without a page: the overview and the page index. With a slug: that page. An unknown slug is an error listing the known ones |
| `requirements_write` | `page`, `title?`, `description?`, `content` | writes `requirements/pages/<slug>.json` and the summary | Creates or replaces a page and updates its index entry; `page: "summary"` replaces the overview. A new page without a title and description is refused |
| `plan_read` | none | reads `plan.json` | `No goals yet.`, or one block per goal: `G1 [working] title · owner X · updated by Y` plus its notes |
| `plan_edit` | `add`, `update`, `remove` | writes `plan.json` | Adds goals (`G1`, `G2`, …), changes fields by id, deletes by id; returns the whole plan |

A goal is `{ id, title, status, owner?, notes?, updatedAt, updatedBy }` and its status is one of `todo`, `working`, `done`, `blocked`. There is no ordering or dependency field: order in the list carries the order, and the planner's prompt tells it to name prerequisites in the notes. `plan_edit` returns the entire plan after every edit, so the plan re-enters the agent's context on each change.

Because the path depends only on the working directory, every agent in one process — and every later process started in the same folder — reads and writes the same files. The only per-agent separation is the scratchpad file name. Every edit is a synchronous read-modify-write with no `await` in between, and `writeJson` writes a `.tmp` file and renames it over the target, so two agents never interleave and a crash never leaves half a JSON file. Ids are `max existing number + 1`, and because removes run before adds, a delete and an add in one call can reuse an id.

There is no panel, no command and no component that displays the dashboard: the user sees the plan only through the agents' transcripts.

### `ask_user`

One call carries one to five questions; each has a `header` (1 to 12 characters, the tab label), the full `question`, and two to four options with a `label`, an optional `description` and an optional `recommended: true`. The schema forbids an "other" option, because the user can always type their own answer.

The popup (`QuestionCard` / `QuestionPrompt` in `tui/src/question-view.tsx`):

- Tabs, one per question (marked `✓` when answered), plus a final `Submit` tab; the header reads `? <agent> asks N questions`, or `The agent asks N questions` when a single agent is loaded.
- Option rows with a pointer, number, label, `(Recommended)`, a green tick when chosen, and the description underneath. Every question starts on its recommended option.
- A last row `✎ Write my own answer` that opens a text box; drafts and cursors are kept per question so moving between tabs loses nothing.
- `↑`/`↓` move, `Enter` selects and advances, `←`/`→` (or Tab) change tab, digits jump to a row, `Esc` dismisses. While writing, the text box owns the keys.
- The `Submit` tab reviews the answers and says how many are unanswered ("the agent decides").

State transitions live in the pure `questionStep`, which is what the tests drive.

The answers come back as the tool's result text, and that text is the only record — there is no structured copy:

```text
The user answered:
1. <header>: <question>
   → <answer>
```

A picked option contributes its label, a typed answer is prefixed `(their own words) `, and an unanswered question becomes `(no answer) decide yourself and list it as an assumption`. If the user dismisses the popup the result is `The user closed the questions without answering. End your turn and wait for their message.` A finished `ask_user` call renders in the transcript through `QuestionsView`, which re-parses those `   → ` lines to show the answer in green.

### Switching agents while the team runs

The `▶ Chat with this agent` row in the `/agents` detail view, `Tab` in the list, the `/agent` picker and a click on the agent bar all do the same thing: `setCurrent(index)` and, for the panel, close it.

- Switching changes only which session is drawn. Other agents keep their runtime, their running turn and their queue; `AgentSession` exists precisely so a chat keeps running off screen.
- A message typed after switching goes to the agent now on screen; if it is mid-turn, the message queues there.
- Cancel acts on the on-screen session only. `Ctrl+C` with nothing running on screen exits and stops every agent.
- A pending approval or `ask_user` popup from a background agent is still shown, and it takes the keyboard, whichever agent is in the chat. Approvals are asked first, then questions, one at a time; concurrent `ask_user` calls queue.
- `Esc` does not cancel the turn while a question is open, because it dismisses the popup instead.
- Loading a saved session into a running agent is refused; switching agents has no such restriction.

## Key components

| Name | Location | Role |
|---|---|---|
| `defaultAgentPaths`, `agentName` | `tui/src/agent-config.ts` | Enumerate `agents-cards/*.json`; name an agent after its file |
| `withTeam`, `teamPrompt` | `tui/src/agent-config.ts` | Fill `{{AGENTS}}` with the other agents' cards |
| `cliPathsFromArgs` | `tui/src/agent-config.ts` | Parse `--agent` / `--webview`, reject duplicate names |
| `loadAgentConfig` | `tui/src/agent-config.ts` | Validate one card; unknown key is an error |
| `dashboardDir`, `createDashboardTools` | `tui/src/dashboard-tool.ts` | The board's location and the six tools |
| `Goal`, `Goals`, `goalStatuses` | `tui/src/dashboard-tool.ts` | The plan's shape and the four statuses |
| `writeJson` | `tui/src/dashboard-tool.ts` | Temp file plus rename, so a write is never half done |
| `createQuestionTool`, `answersText`, `readAnswers` | `tui/src/question-tool.ts` | The `ask_user` schema and the answer text round trip |
| `startQuestions`, `questionStep` | `tui/src/question-view.tsx` | Pure state machine behind the popup |
| `QuestionCard`, `QuestionPrompt`, `QuestionsView` | `tui/src/question-view.tsx` | The popup and the transcript rendering of a finished call |
| `QuestionBridge` | `tui/src/app.tsx` | How `cli.tsx` hands the popup to the agents |
| `AgentsPanel` switch row | `tui/src/agent-info.tsx` | `▶ Chat with this agent` / `✓ In chat`, main agents only |

## Configuration

| Name | Default | Read at | Effect |
|---|---|---|---|
| card folder | `<repo>/agents-cards` | `tui/src/agent-config.ts` | Where the default agents come from; no override |
| `builtInTools` | the four coding tools when omitted | `tui/src/agent-config.ts` | Selects coding tools, `ask_user` and each dashboard tool |
| dashboard root | `<cwd>/.meri-code/dashboard` | `tui/src/dashboard-tool.ts` | All scratchpads, requirements and the plan |
| scratchpad file | `scratchpad/<agent name>.json` | `tui/src/dashboard-tool.ts` | Only the owning agent may edit it |
| requirements pages | `requirements/pages/<slug>.json` | `tui/src/dashboard-tool.ts` | Slug must match `^[a-z0-9][a-z0-9-]*$` |
| plan file | `plan.json` | `tui/src/dashboard-tool.ts` | `{ goals: Goal[] }` |
| `ask_user` limits | 1–5 questions, 2–4 options each, header ≤ 12 characters | `tui/src/question-tool.ts` | Enforced by the schema before the popup opens |

## Edge cases and unusual behavior

- A dismissed popup does not fail the tool: the agent is told to end its turn and wait. An aborted turn does fail it, because the same `undefined` answer is followed by `throwIfAborted()`. The abort signal is the only difference between the two paths.
- `readQuestions` keeps only the option labels when rebuilding a finished call for the transcript, so descriptions and the recommended flag do not appear there. If the output has no `   → ` line, the raw output is shown instead.
- Sub-agents can never have `ask_user` or a dashboard tool: the card validator only accepts the four coding tools for a sub-agent, and the CLI builds nothing else for one.
- `coding-agent.json` has a sub-agent also called `planner`: it turns one coding task into a short implementation plan and has only `read` and `bash`. It is not the `planner` agent card, which is a top-level agent with the board tools. Both appear in `/agents`.
- `requirements_read` refuses a slug that is not in the summary, so a page file on disk that is missing from the index is invisible.
- `readAnswers` reconstructs the answers by scanning for the `   → ` prefix, so a label containing a newline that starts with that prefix would mis-parse (inferred).
- A goal's status can only be changed by `plan_edit`. There is no slash command for the plan, and nothing ends the planner's run when it saves one; the `terminate` mechanism in the loop is still there but no TUI tool sets it.
- An agent with no card (the fallback `main`) never appears in a scratchpad listing, because it has no dashboard tools to write one.

## Open questions

- Whether `agents-cards/` is meant to be the permanent home: the loader reads it relative to the TUI's own source tree with no override, so an installed `meri-code` always loads the cards from its own installation, not from the repository being worked on.
- Whether the dashboard is meant to get a view later; nothing in `tui/`, `meri-code-web/` or `otto-backend/` reads `.meri-code/dashboard`.
- Whether the `args.goal` fallback in `toolSummary` (`tui/src/app.tsx`) is deliberate or a leftover from the removed `submit_plan` tool, which used that argument name.
- Whether `tui/tests/agent-info.test.ts` passes; it was read, not run.
