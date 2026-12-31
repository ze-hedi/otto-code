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
  - tui/src/markdown.tsx
  - tui/src/banner.tsx
  - tui/README.md
  - coding-agent.json
  - models.json
---

# TUI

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

Tool blocks show a spinner while running and are collapsed by default; expanding one (Tab+Enter or a mouse click) reveals arguments and output, the sub-agent panel, or a compaction summary. `edit` and `write` calls always render their diff or preview (`EditView` / `WriteView`, 20 and 10 lines while collapsed). Markdown, tables and code fences are rendered by `tui/src/markdown.tsx`.

### Approvals

Every `UserApprovalStrategy` calls the same `ApprovalBridge.request`, which `App` replaces with a handler on mount. Requests are pushed onto a FIFO queue and shown one at a time, so parallel tool calls ask in arrival order. The popup shows who is asking (`Allow <subagent> to run <tool>?`), the full command or task or diff, scrolls when the call is long, and accepts `y` (allow), `a` (always allow, labelled with the bash prefix or the tool name) or `n` (refuse, then an optional message sent to the model as `The user said: …`). Aborting the turn resolves a pending approval as refused.

### Commands and keys

| Input | Effect |
|---|---|
| `/exit`, `/quit` | Close the session and exit; if a turn is running, it is cancelled first |
| `/agents` | Open the agent panel (model and effort pickers, prompt view) |
| `/stats` | Open the session stats panel |
| `/compact [instructions]` | Compact now; queued like a message when a turn is running |
| any other text | Send a turn, or queue it if the agent is busy |

`Esc` cancels a running turn when no panel is open and no tool row is selected. `Ctrl+C` cancels a running turn, otherwise exits. In the transcript, Page Up/Down and arrow keys scroll, `Ctrl+Home`/`Ctrl+End` jump to the top or back to the tail, `Tab`/`Shift+Tab` and `Enter` select and toggle a tool row, and the mouse wheel scrolls. Queued messages run one after another; cancelling returns them to the input. There is no `/new`, `/resume`, `/model`, `/help`, prompt history or multi-line input (listed as missing in `tui/ROADMAP.md`).

## Key code

- `tui/src/cli.tsx` — argument and env handling, the `AgentSettings` mapping, `AgentRuntime` creation, render and resume hint.
- `tui/src/agent-config.ts` — `cliPathsFromArgs`, `loadAgentConfig`, `parseSubagents`, `parsePermissions`, `loadModelOptions`, `modelContextWindow`, `saveAgentModel`, `saveAgentEffort`.
- `tui/src/app.tsx` — `App` (input, queue, approvals, panels), `ChatSpace`, `ToolBox`, `SubagentPanel`, `ApprovalPrompt`, `WaitingIndicator`.
- `tui/src/session.ts` — `Exchange`/`Block`, `applyEvent`, `failRunningTools`, `loadTranscript`.
- `tui/src/agent-info.tsx` — `AgentsPanel`; `tui/src/stats-panel.tsx` — `StatsPanel`; `tui/src/code-view.tsx` — `EditView`/`WriteView`; `tui/src/markdown.tsx` — `Markdown`; `tui/src/banner.tsx` — `Banner`.
- `coding-agent.json` — the repository's own agent config (four sub-agents, bash rules, two skills).
- `models.json` — the model list with `context_window`, read from the repository root.

## Data & config

The agent config JSON is validated strictly: unknown top-level, `permissions` or sub-agent keys are hard errors.

| Field | Required | Notes |
|---|---|---|
| `model` | yes | `provider/model` |
| `systemPrompt` | yes | non-empty |
| `maxTokens` | yes | positive integer |
| `contextWindow` | no | positive integer |
| `generation` | no | checked only to be an object; per-provider validation happens in the loop |
| `skills` | no | paths, resolved relative to the JSON file |
| `builtInTools` | no | subset of `read`, `write`, `edit`, `bash`; all four when omitted |
| `permissions` | no | `{ ask, allowBash, denyBash }` |
| `requireApproval` | no | legacy alias for `permissions.ask`; an error if both are present |
| `subagents` | no | see [Patterns](agent-loop/patterns.md) |

- `permissions.ask` names the tools that prompt; `allowBash`/`denyBash` feed the bash rules. A sub-agent's `ask` entries must be tools from its own `builtInTools`.
- `saveAgentModel` / `saveAgentEffort` write a model or effort chosen in `/agents` back into the JSON file; sub-agent changes only take effect on the next start.
- `models.json` must be an array of `{ provider, name, context_window? }` and is read from the repository root, not the working directory.

## Gotchas

- `tui/README.md` says a sub-agent's live activity appears in a panel that collapses when the call finishes, but the code never auto-expands: the panel is only shown after the user expands the row. The README also says tool calls start collapsed, while `edit`/`write` previews are rendered even when collapsed, and `OTTO_MODEL` loses to a config file's `model`.
- An approval requested before `App` mounts resolves to `false`; the initial bridge refuses everything by design.
- "Always allow" is remembered only for the session; nothing is persisted.
- The footer's model and effort come from the `agent` state, which is refreshed after a successful switch; the `model` and `effort` props passed to `App` are never read.
- The `/agents` effort picker offers five values while the config validator accepts seven (`minimal` and `max` show up but cannot be picked).
- A resumed transcript keeps showing the interrupted attempt (from the rollback marker) while the runtime continues from the last completed exchange; dangling tool blocks are marked "Interrupted before session was resumed".
- Cancelling during a turn with a tool row still selected can leave `Esc` swallowed by the transcript (inferred).
- At the recorded commit a config without `maxTokens` is rejected; an uncommitted edit relaxes that to optional for non-Anthropic models (inferred).

## Related

- [Agent loop](agent-loop/entry.md) — the loop this UI drives
- [Tools and permissions](agent-loop/tools-and-permissions.md) — the approval strategies behind the popup
- [Configuration](configuration.md)
- [PiAgent](agents/pi-agent.md) — the other agent implementation, used by the web app
