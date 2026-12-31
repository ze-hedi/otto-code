---
title: TUI
sources:
  - tui/bin/otto.js
  - tui/package.json
  - tui/src/cli.tsx
  - tui/src/app.tsx
  - tui/src/session.ts
  - tui/src/agent-config.ts
  - tui/src/agent-info.tsx
  - tui/src/stats-panel.tsx
  - tui/src/code-view.tsx
  - tui/src/highlight.ts
  - tui/src/markdown.tsx
  - tui/src/banner.tsx
  - tui/README.md
  - coding-agent.json
  - models.json
last_commit: 9c6b0e2
uncommitted:
  - tui/src/agent-config.ts (maxTokens optional)
  - tui/src/cli.tsx (maxTokens fallback)
  - tui/README.md
  - coding-agent.json
  - wiki-agent.json (untracked)
---

# TUI

**Summary:** `tui/` is the terminal front end for the agent loop: an Ink app that wraps one `AgentRuntime`, streams a turn into a transcript, and asks for tool approval in a popup. It is the only consumer of `agent_loop/`.
**Main code:** `tui/bin/otto.js`, `tui/package.json`, `tui/src/cli.tsx`, `tui/src/app.tsx`, `tui/src/session.ts`, `tui/src/agent-config.ts`, `tui/src/agent-info.tsx`, `tui/src/stats-panel.tsx`
**Parent:** [Otto Code wiki](entry.md)
**Related:** [Agent loop](agent-loop/entry.md), [Tools and permissions](agent-loop/tools-and-permissions.md), [Configuration](configuration.md), [PiAgent](agents/pi-agent.md)

## Purpose

`tui/` is the terminal front end for the [agent loop](agent-loop/entry.md): an Ink (React for terminals) app that wraps one `AgentRuntime`, streams a turn into a transcript, and asks for tool approval in a popup. It is the only consumer of `agent_loop/`, and it replaced the earlier Python TUI.

## How it works

### Startup

1. `tui/bin/otto.js` registers the `tsx` ESM loader and imports `src/cli.tsx`.
2. `cliPathsFromArgs` accepts exactly two flags: `--agent <file>.json` and `--resume <session>.jsonl`. Anything else throws a usage error.
3. `cli.tsx` refuses to start without a TTY, then works out the settings:

| Value | Order of precedence |
|---|---|
| model | saved session → config `model` → `OTTO_MODEL` → `deepseek/deepseek-flash` |
| context window | saved session → config `contextWindow` → the model's `context_window` in `models.json` |
| reasoning effort | config `generation.reasoningEffort` → `"medium"`, except for `anthropic/` models where it stays unset |
| session path | `--resume <path>` → `<cwd>/.otto-sessions/<uuid>.jsonl` (storage is always `Storage.Disk`) |

4. Tools are `createCodingTools(cwd)` filtered by the config's `builtInTools`.
5. Guardrails are built as one `UserApprovalStrategy` for the main agent and one per sub-agent that declares `permissions`; all of them ask through a shared `ApprovalBridge` object.
6. With `--resume`, the saved session supplies the base settings and only `contextWindow`, `tools`, `subagents` and `guardrails` come from the current invocation — so resuming without `--agent` drops the saved sub-agents and permissions.
7. Without `--agent` a built-in default agent is used: the model above, a short coding system prompt, all four tools, no sub-agents, and an empty `ask` list so nothing ever prompts.
8. `<App>` is rendered with `alternateScreen: true` and `exitOnCtrlC: false`; on exit the app closes the session and prints the resume command.

### Shell

From top to bottom: a main area (the transcript, the `/agents` panel, or the `/stats` panel), an optional approval popup, the queued messages, a status/help line, a single-line input, and a footer with `model · effort:` on the left and the context usage text on the right. Panels are hidden while an approval is pending.

### Rendering a turn

`tui/src/session.ts` maps each `AgentEvent` into `Block`s of an `Exchange`:

- `text` / `thinking` append to the trailing block of the same kind, which is what makes streaming text grow in place.
- `tool_call` pushes a tool block; `tool_execution_start` marks it running; `tool_result` (or `tool_execution_complete` for a parallel batch member) marks it done or error.
- `tool_execution_update` carrying `details.type === "subagent_event"` recurses into a nested `child` block list — the sub-agent panel — instead of overwriting the output.
- `compaction` becomes a pseudo tool block named `compact` showing the summary.
- `retry` and `compaction_error` become yellow notice lines.

Tool blocks show a spinner while running and are collapsed by default; expanding one (Tab+Enter or a mouse click) reveals arguments and output, the sub-agent panel, or a compaction summary. `edit` and `write` calls always render their diff or preview (`EditView` / `WriteView`, 20 and 10 lines while collapsed), syntax-highlighted from the file's extension via `tui/src/highlight.ts`. Markdown, tables and code fences are rendered by `tui/src/markdown.tsx`, whose fences are highlighted the same way when the fence names a known language.

### Approvals

Every `UserApprovalStrategy` calls the same `ApprovalBridge.request`, which `App` replaces with a handler on mount. Requests are pushed onto a FIFO queue and shown one at a time, so parallel tool calls ask in arrival order. The popup shows who is asking (`Allow <subagent> to run <tool>?`), the full command or task or diff, scrolls when the call is long, and accepts `y` (allow), `a` (always allow, labelled with the bash prefix or the tool name) or `n` (refuse, then an optional message sent to the model as `The user said: …`). Aborting the turn resolves a pending approval as refused.

### Commands and keys

| Input | Effect |
|---|---|
| `/exit`, `/quit` | Close the session and exit; if a turn is running, it is cancelled first |
| `/agents` | Open the agent panel (model and effort pickers, max tokens input, prompt view) |
| `/stats` | Open the session stats panel |
| `/compact [instructions]` | Compact now; queued like a message when a turn is running |
| any other text | Send a turn, or queue it if the agent is busy |

`Esc` cancels a running turn when no panel is open and no tool row is selected. `Ctrl+C` cancels a running turn, otherwise exits. In the transcript, Page Up/Down and arrow keys scroll, `Ctrl+Home`/`Ctrl+End` jump to the top or back to the tail, `Tab`/`Shift+Tab` and `Enter` select and toggle a tool row, and the mouse wheel scrolls. Queued messages run one after another; cancelling returns them to the input. There is no `/new`, `/resume`, `/model`, `/help`, prompt history or multi-line input (listed as missing in `tui/ROADMAP.md`).

## Key code

- `tui/src/cli.tsx` — argument and env handling, the `AgentSettings` mapping, `AgentRuntime` creation, render and resume hint.
- `tui/src/agent-config.ts` — `cliPathsFromArgs`, `loadAgentConfig`, `parseSubagents`, `parsePermissions`, `loadModelOptions`, `modelContextWindow`, `saveAgentModel`, `saveAgentEffort`, `saveAgentMaxTokens`.
- `tui/src/app.tsx` — `App` (input, queue, approvals, panels), `ChatSpace`, `ToolBox`, `SubagentPanel`, `ApprovalPrompt`, `WaitingIndicator`.
- `tui/src/session.ts` — `Exchange`/`Block`, `applyEvent`, `failRunningTools`, `loadTranscript`.
- `tui/src/agent-info.tsx` — `AgentsPanel`; `tui/src/stats-panel.tsx` — `StatsPanel`; `tui/src/code-view.tsx` — `EditView`/`WriteView`; `tui/src/markdown.tsx` — `Markdown`; `tui/src/banner.tsx` — `Banner`.
- `tui/src/highlight.ts` — `normalizeLanguage`, `languageFor`, `codeToAnsi`: highlight.js (core + explicit languages) HTML spans to truecolor ANSI, one self-contained line at a time; unknown types stay plain.
- `coding-agent.json` — the repository's own agent config (four sub-agents, bash rules, two skills).
- `models.json` — the model list with `context_window`, read from the repository root.

## Data & config

The agent config JSON is validated strictly: unknown top-level, `permissions` or sub-agent keys are hard errors.

| Field | Required | Notes |
|---|---|---|
| `model` | yes | `provider/model` |
| `systemPrompt` | yes | non-empty |
| `maxTokens` | no in the working tree, yes at commit `9c6b0e2` | positive integer when present; the main agent falls back to `4096` only for `anthropic/*` models, sub-agents get no fallback and fail at call time if Anthropic |
| `contextWindow` | no | positive integer |
| `generation` | no | checked only to be an object; per-provider validation happens in the loop |
| `skills` | no | paths, resolved relative to the JSON file |
| `builtInTools` | no | subset of `read`, `write`, `edit`, `bash`; all four when omitted |
| `permissions` | no | `{ ask, allowBash, denyBash }` |
| `requireApproval` | no | legacy alias for `permissions.ask`; an error if both are present |
| `subagents` | no | see [Patterns](agent-loop/patterns.md) |

- `permissions.ask` names the tools that prompt; `allowBash`/`denyBash` feed the bash rules. A sub-agent's `ask` entries must be tools from its own `builtInTools`.
- `saveAgentModel` / `saveAgentEffort` / `saveAgentMaxTokens` write a model, effort or output token limit chosen in `/agents` back into the JSON file; sub-agent changes only take effect on the next start. `saveAgentMaxTokens` deletes the key for `0`, since the validator only accepts a positive `maxTokens`.
- `models.json` must be an array of `{ provider, name, context_window? }` and is read from the repository root, not the working directory.

## Gotchas

- `tui/README.md` says a sub-agent's live activity appears in a panel that collapses when the call finishes, but the code never auto-expands: the panel is only shown after the user expands the row. The README also says tool calls start collapsed, while `edit`/`write` previews are rendered even when collapsed, and `OTTO_MODEL` loses to a config file's `model`.
- An approval requested before `App` mounts resolves to `false`; the initial bridge refuses everything by design.
- "Always allow" is remembered only for the session; nothing is persisted.
- The footer's model and effort come from the `agent` state, which is refreshed after a successful switch; the `model` and `effort` props passed to `App` are never read.
- The `/agents` effort picker offers five values while the config validator accepts seven (`minimal` and `max` show up but cannot be picked).
- A resumed transcript keeps showing the interrupted attempt (from the rollback marker) while the runtime continues from the last completed exchange; dangling tool blocks are marked "Interrupted before session was resumed".
- Cancelling during a turn with a tool row still selected can leave `Esc` swallowed by the transcript (inferred).
- **`maxTokens` is mid-change.** At commit `9c6b0e2` a config without a top-level `maxTokens` was rejected and `cli.tsx` always supplied `4096`. The working tree makes it optional and defaults to `4096` only when the resolved model starts with `anthropic/`; otherwise `undefined` is passed and the OpenAI-compatible adapters omit the limit (`agent_loop/models/openai.ts`). Because the check uses the *resolved* model, `OTTO_MODEL=anthropic/...` also gets the fallback. On `--resume` the whole rule is bypassed: `agent_loop/utils/load.ts` uses the session header's `max_tokens`. The untracked `wiki-agent.json` has no top-level `maxTokens` and therefore only loads with the working-tree change.
- A resumed session overrides `model`, `systemPrompt`, `maxTokens`, `generation` and `contextWindow` from its own header; `cli.tsx` re-supplies only `tools`, `subagents`, `contextWindow` and `guardrails`.
- Switching the main model in `/agents` to one absent from `models.json` passes `contextWindow: undefined`, and `Agent.setModel` keeps the previous window, so the context meter and compaction use the old model's limit.
- `/agents` reports "Saved to agent config · applies on next start", but a main-agent change applies from the next user message; only sub-agent edits wait for a restart.
- A malformed or missing `models.json` fails silently (`cli.tsx` and `app.tsx` both catch): no context window and an empty model picker. No Anthropic or OpenAI entry exists in the list, so an Anthropic model started from a config has no context window unless the config sets one.
- A sub-agent `skills` path that does not exist is not checked at startup; it fails when the `/agents` panel renders or the sub-agent runs (inferred for the render path).
- `saveAgentModel` / `saveAgentEffort` / `saveAgentMaxTokens` re-serialise the whole config file with `JSON.stringify(config, null, 2)`, so hand formatting and key order are lost.

## Failure paths

Everything at startup is wrapped in one `try` in `tui/src/cli.tsx`: the `catch` prints the message with `console.error` and sets `process.exitCode = 1`, so the user sees one line and no stack trace. Throw sites, in reach order: bad CLI arguments (`cliPathsFromArgs`), no TTY, unreadable config (`Cannot load agent config ...`), unknown config or permissions or sub-agent keys, missing `model`/`systemPrompt`, invalid `maxTokens`/`contextWindow`/`generation`/`skills`/`builtInTools`, a sub-agent `permissions.ask` naming a tool outside its `builtInTools`, an invalid session file on `--resume`, `Model must use the format "provider/model"`, `Unknown model provider`, `Anthropic requires maxTokens`, a generation key the provider does not support, a missing skills folder, and sub-agent name errors.

- An approval requested before `App` mounts resolves to `false`: the bridge defaults to `async () => false` and `App` replaces it in a `useEffect`.
- Cancelling (`Ctrl+C`, or `Esc` when no panel is open and no tool row is selected) calls `runtime.abort(new Error("Cancelled"))`. Pending approvals resolve to refused, running tool blocks are marked `error` with "Cancelled", and queued messages go back to the input. `/exit` or `/quit` during a run cancels first.
- The agent-loop side of these paths (retries, abort reason, guardrail refusals) is on [Invariants, failures and precedence](agent-loop/invariants-and-failures.md).

## Relevant tests

`cd tui && npm test` → `node --import tsx --test tests/*.test.ts` (the only working test script in the repository).

- `tui/tests/agent-config.test.ts` — `--agent`/`--resume` parsing, validation errors, relative skill and playground resolution, permissions and the legacy `requireApproval` alias.
- `tui/tests/session.test.ts` — `applyEvent`, parallel sub-agent blocks, `failRunningTools`, `loadTranscript` branch and child reload, the aborted rollback.
- `tui/tests/stats-panel.test.ts`, `tui/tests/markdown.test.ts` — pure layout helpers.

Not covered: `tui/src/app.tsx` and `tui/src/cli.tsx` (approvals, commands, cancel), `saveAgentModel` / `saveAgentEffort`, `loadModelOptions` / `modelContextWindow`, and a config without `maxTokens`. `saveAgentMaxTokens` is covered by `tui/tests/agent-config.test.ts`. See [Testing](testing.md).

## Where to make changes

| Task | Files and symbols |
|---|---|
| Change startup defaults or precedence | `tui/src/cli.tsx` (model, context window, effort, `maxTokens`, session path) |
| Change the config schema | `tui/src/agent-config.ts` `CliAgentConfig`, `loadAgentConfig`, `parseSubagents`, `parsePermissions` |
| Change rendering of a turn | `tui/src/session.ts` `applyEvent`, `failRunningTools`, `loadTranscript`; `tui/src/app.tsx` `ChatSpace`, `ToolBox`, `SubagentPanel` |
| Change approvals | `tui/src/app.tsx` `ApprovalPrompt` and the `ApprovalBridge` handler; strategies live in `agent_loop/utils/guardrails.ts` |
| Add a slash command or key | `tui/src/app.tsx` input handling (`/exit`, `/quit`, `/agents`, `/stats`, `/compact`) |
| Change the `/agents` panel | `tui/src/agent-info.tsx` `AgentsPanel` and `saveAgentModel` / `saveAgentEffort` / `saveAgentMaxTokens` in `agent-config.ts` |
| Change what the loop does (not the UI) | `agent_loop/` — see [Invariants, failures and precedence](agent-loop/invariants-and-failures.md) |

## Open questions

- Whether a tool call can actually be issued before `App` mounts; the default deny bridge is a safety net that reading the code suggests is unreachable.
- Whether Ink recovers from a throw inside `AgentsPanel` when a sub-agent's skills folder is missing (the throw happens during render).
- `tui/ROADMAP.md` states "13 tests cover config parsing and session logic"; the four files declare 22.

## Related

- [Agent loop](agent-loop/entry.md) — the loop this UI drives
- [Tools and permissions](agent-loop/tools-and-permissions.md) — the approval strategies behind the popup
- [Configuration](configuration.md)
- [PiAgent](agents/pi-agent.md) — the other agent implementation, used by the web app
