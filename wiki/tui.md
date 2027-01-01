---
title: TUI
sources:
  - tui/bin/meri-code.js
  - tui/package.json
  - tui/src/cli.tsx
  - tui/src/app.tsx
  - tui/src/session.ts
  - tui/src/agent-config.ts
  - tui/src/agent-info.tsx
  - tui/src/agent-bar.tsx
  - tui/src/agent-session.ts
  - tui/src/stats-panel.tsx
  - tui/README.md
  - coding-agent.json
  - models.json
last_commit: fb79230
uncommitted:
  - coding-agent.json (model, maxTokens removed, effort)
  - tui/README.md (agent bar paragraph)
  - tui/src/agent-bar.tsx, tui/src/agent-session.ts, tui/src/app.tsx (turn clock)
  - tui/tests/agent-session.test.ts, tui/tests/agent-bar.test.ts (untracked)
---

# TUI

**Summary:** `tui/` is the terminal front end for the agent loop: an Ink app that runs one or more agents side by side, streams each turn into a transcript, and asks for tool approval in a popup. Its command is `meri-code`, and it is the only consumer of `agent_loop/`.
**Main code:** `tui/bin/meri-code.js`, `tui/package.json`, `tui/src/cli.tsx`, `tui/src/app.tsx`, `tui/src/agent-session.ts`, `tui/src/agent-bar.tsx`, `tui/src/session.ts`, `tui/src/agent-config.ts`, `tui/src/agent-info.tsx`, `tui/src/stats-panel.tsx`
**Parent:** [Otto Code wiki](entry.md)
**Related:** [Agent loop](agent-loop/entry.md), [TUI rendering](tui-rendering.md), [Tools and permissions](agent-loop/tools-and-permissions.md), [Configuration](configuration.md), [meri-code-web](meri-code-web.md)

## Purpose

`tui/` is the terminal front end for the [agent loop](agent-loop/entry.md): an Ink (React for terminals) app that runs one or more agents, streams their turns into a transcript, and asks for tool approval in a popup. It is the only consumer of `agent_loop/`. The npm package and the command are both named `meri-code`; several environment variables and the session directory still carry the older name (`OTTO_MODEL`, `.otto-sessions/`).

## How it works

### Startup

1. `tui/bin/meri-code.js` registers the `tsx` ESM loader and imports `src/cli.tsx`.
2. `cliPathsFromArgs` accepts three flags. Anything else throws a usage error, and there is no `--help` or `--version`.

| Flag | Meaning |
|---|---|
| `--agent <file>.json` | Repeatable. Each file becomes its own agent, named after the file without `.json`; two files with the same basename are rejected. With none given, one agent named `main` runs on the built-in default config |
| `--resume <session>.jsonl` | Reload a session; at most once, and only with zero or one `--agent` |
| `--webview` | Run the [knowledge-graph viewer](meri-code-web.md) instead of the TUI; must be the only argument |

3. `--webview` is handled before anything else — `webview()` spawns `npx vite --open` in `meri-code-web/` with `OTTO_REPO` set to the current directory, waits for it, and exits. The TUI never renders in that mode.
4. Otherwise `cli.tsx` refuses to start without a TTY and works out the settings per agent:

| Value | Order of precedence |
|---|---|
| model | saved session → config `model` → `OTTO_MODEL` → `deepseek/deepseek-flash` |
| context window | saved session → config `contextWindow` → the model's `context_window` in `models.json` |
| reasoning effort | config `generation.reasoningEffort` → `"medium"`, except for `anthropic/` models where it stays unset |
| `maxTokens` | saved session → config `maxTokens` → `4096` for `anthropic/` models, otherwise unset |
| session path | `--resume <path>` → `<cwd>/.otto-sessions/<uuid>.jsonl` (storage is always `Storage.Disk`) |

5. Tools are `createCodingTools(cwd, fileLocks)` filtered by `builtInTools`, plus the tools of the config's `mcpServers`. MCP servers are connected at startup, and a server that cannot be reached aborts startup.
6. Guardrails are one `UserApprovalStrategy` for each agent and one per sub-agent that declares `permissions`; all of them ask through one shared `ApprovalBridge`.
7. One `FileLocks` instance is created for the process and given to every agent, wrapped as `{ locks, owner: <agent name> }`. Each agent's last turn releases its claims.
8. For each config a session is loaded up front (see [Several agents](#several-agents)), then `<App>` is rendered with `alternateScreen: true` and `exitOnCtrlC: false`. On exit every session is stopped and every runtime closed, and a resume hint is printed per session.
9. With `--resume`, the saved session supplies the base settings and only `contextWindow`, `tools`, `subagents` and `guardrails` come from the current invocation — so resuming without `--agent` drops the saved sub-agents and permissions.
10. Without `--agent` a built-in default agent is used: the model above, a short coding system prompt, all four tools, no sub-agents, no MCP tools, and an empty `ask` list so nothing ever prompts.

### Shell

From top to bottom: a main area (the transcript, the `/agents` panel, or the `/stats` panel), an optional approval popup, the queued messages, a status/help line, the agent bar, a single-line input, and a footer with `model · effort:` on the left and the context usage text on the right. Panels are hidden while an approval is pending. How a turn is drawn — blocks, code previews, syntax highlighting, the banner and the cost of typing — is on [TUI rendering](tui-rendering.md).

### Several agents

`AgentSession` (`tui/src/agent-session.ts`) is one loaded agent and its chat, kept outside React so it keeps running while another agent is on screen. It holds its own `AgentRuntime`, session file, `settings`, transcript (`completed` and `active`), queue, context usage and status, and it notifies subscribers whenever a block changes. `App` receives the array of sessions, keeps only an index (`current`) for the one on screen, and calls `send` / `cancel` on that one. Nothing is created or closed while the app runs: the sessions come from `--agent` flags and are stopped when the app leaves.

- **Switching.** `/agent <name>` switches directly to an agent whose name matches; `/agent` or an unknown name opens the `AgentPicker` panel (`↑`/`↓`, `Enter`, `Esc`, or `1`–`9`). `Tab` in the `/agents` panel also switches the chat, as does Enter on the first row of an opened agent, `▶ Chat with this agent` (shown as `✓ In chat` for the current one).
- **The agent bar.** `AgentBar` (`tui/src/agent-bar.tsx`) shows one tab per agent above the input. The current tab is highlighted, running agents show a spinning badge, and with more than one agent a hint reads `click a tab or /agent to switch`. A click is matched against left-button SGR mouse reports, which `ChatSpace` enables while mounted.
- **The turn clock.** The bar is also the clock: `AgentSession.startedAt` is stamped in `start()` and turned into `lastTurnMs` in the `finally` of `run()` before it is cleared, so a running tab counts up on the 150 ms ticker while an idle one keeps the duration of its last turn. `formatElapsed` and `elapsedLabel` are the pure parts.
- **What is shared.** One `FileLocks` table (so two agents cannot claim the same file during their turns), one approval queue (requests from any agent are asked one at a time, and the popup names the asking agent when several are loaded), the same `process.cwd()` for every agent, the model list, and the process-wide list of MCP connections closed at exit.
- **What is not.** `ChatSpace` is keyed by the session name, so switching agents remounts the transcript area — scroll position and the expanded or selected tool rows reset. The input is *not* keyed: text typed while viewing one agent is still in the box after switching and is sent to the new agent (inferred from the missing key), and messages returned by a cancel land in the same shared input.

### Approvals

Every `UserApprovalStrategy` calls the same `ApprovalBridge.request`, which `App` replaces with a handler on mount. Requests are pushed onto a FIFO queue and shown one at a time, so parallel tool calls — and calls from different agents — ask in arrival order. The popup shows who is asking (`Allow <subagent> to run <tool>?`), the full command or task or diff, scrolls when the call is long, and accepts `y` (allow), `a` (always allow, labelled with the bash prefix or the tool name) or `n` (refuse, then an optional message sent to the model as `The user said: …`). Aborting the turn resolves a pending approval as refused.

### Commands and keys

| Input | Effect |
|---|---|
| `/exit`, `/quit` | Close the session and exit; if a turn is running, it is cancelled first |
| `/agent [name]` | Switch to another agent, or open the agent picker |
| `/agents` | Open the agent panel (model, effort and max tokens, prompt view) |
| `/sessions` | Open a saved session, in place of the agent's chat |
| `/stats` | Pick an agent, then open its stats panel |
| `/compact [instructions]` | Compact now; queued like a message when a turn is running |
| any other text | Send a turn, or queue it if the agent is busy |

Typing `/` opens a filtered list of these commands just above the input: `↑`/`↓` (or `Shift+Tab`) choose, `Tab` completes the highlighted command into the input, `Enter` runs it, and `Esc` dismisses the list until the text changes. The list closes by itself once the command name is followed by a space, so `/agent foo` types an argument as usual.

`Esc` first dismisses the command suggestion list; a second `Esc` cancels a running turn when no panel is open and no tool row is selected. `Ctrl+C` cancels a running turn, otherwise exits. In the transcript, Page Up/Down and arrow keys scroll, `Ctrl+Home`/`Ctrl+End` jump to the top or back to the tail, `Tab`/`Shift+Tab` and `Enter` select and toggle a tool row, and the mouse wheel scrolls. Queued messages run one after another; cancelling returns them to the input. There is no `/new`, `/resume`, `/model`, `/help`, prompt history or multi-line input (listed as missing in `tui/ROADMAP.md`).

## Key code

- `tui/src/cli.tsx` — argument and env handling, `webview()`, `loadAgent()`, the `AgentSettings` mapping, `AgentRuntime` creation, render, exit and resume hints.
- `tui/src/agent-config.ts` — `cliPathsFromArgs`, `withRepo`, `agentName`, `loadAgentConfig`, `parseMcpServers`, `parseSubagents`, `parsePermissions`, `loadModelOptions`, `modelContextWindow`, `saveAgentModel`, `saveAgentEffort`, `saveAgentMaxTokens`.
- `tui/src/agent-session.ts` — `AgentSession` (turn lifecycle, queue, subscribers, turn clock).
- `tui/src/agent-bar.tsx` — `AgentBar` / `AgentPicker`, `useTicker`, `formatElapsed`, `elapsedLabel`.
- `tui/src/commands.ts` — the `/` command registry (`COMMANDS`) and its pure helpers: `suggestCommands`, `startingHighlight`, `moveHighlight`, `completeCommand`, `commandHint`.
- `tui/src/command-suggest.tsx` — `CommandSuggest`, the presentational dropdown above the input.
- `tui/src/app.tsx` — `App` (active session, queue, approvals, panels), `ChatSpace`, `ToolBox`, `SubagentPanel`, `ApprovalPrompt`, `WaitingIndicator`, `PromptInput`, `Offscreen`, `Transcript`.
- `tui/src/agent-info.tsx` — `AgentsPanel`: per-agent rows, model and effort pickers, max tokens input, prompt view.
- `tui/src/stats-panel.tsx` — `StatsPanel` (agent list, then one agent's stats and its subagents), with its pure helpers `compact`, `layout`, `barCells`, `contextCell`, `agentSummary`, `agentFromDigit`, `backTarget`, `statsTrail`.
- `coding-agent.json`, `kg-creator.json`, `wiki-agent.json` — the repository's own agent configs; see [Configuration](configuration.md).
- `models.json` — the model list with `context_window`, read from the repository root.

## Data & config

The agent config JSON is validated strictly: unknown top-level, `permissions`, `mcpServers` or sub-agent keys are hard errors.

| Field | Required | Notes |
|---|---|---|
| `model` | yes | `provider/model` |
| `systemPrompt` | yes | non-empty; `{{REPO}}` is replaced with the launch directory |
| `maxTokens` | no | positive integer when present; only `anthropic/*` models fall back to `4096`, other models get no limit |
| `contextWindow` | no | positive integer |
| `generation` | no | only checked to be an object; `reasoningEffort` accepts seven values, of which the `/agents` picker offers five |
| `skills` | no | paths, resolved relative to the JSON file |
| `builtInTools` | no | subset of `read`, `write`, `edit`, `bash`; all four when omitted |
| `permissions` | no | `{ ask, allowBash, denyBash }` |
| `requireApproval` | no | legacy alias for `permissions.ask`; an error if both are present |
| `mcpServers` | no | server name → `{ url, callTimeoutMs? }`; `url` must be http(s), `callTimeoutMs` a positive integer, and any other key is an error |
| `subagents` | no | see [Patterns](agent-loop/patterns.md) |

- `{{REPO}}` is substituted in exactly three places: the main `systemPrompt`, a sub-agent's `systemPrompt` and a sub-agent's `playground`. It is not substituted in descriptions, guidelines, skills or MCP URLs.
- There is no stdio MCP transport: an `mcpServers` entry only carries a URL. The connect timeout is fixed at 5 s and the per-call timeout defaults to 60 s (`agent_loop/utils/mcp.ts`).
- `permissions.ask` names the tools that prompt; `allowBash`/`denyBash` feed the bash rules. A sub-agent's `ask` entries must be tools from its own `builtInTools`.
- `saveAgentModel` / `saveAgentEffort` / `saveAgentMaxTokens` write a choice made in `/agents` back into the JSON file. `saveAgentMaxTokens` **deletes** the key for `0` or an empty value, which is how "no limit, provider default" is expressed.
- A main-agent change is applied live to the running agent (`runtime.setModel`, `setMaxTokens`, …) and from the next user message; a sub-agent change only takes effect on the next start, because a child is built per call.
- `models.json` must be an array of `{ provider, name, context_window? }` and is read from the repository root, not the working directory.

## Gotchas

- `tui/README.md` keeps the title `# Otto TUI`, and the code keeps `OTTO_MODEL`, `OTTO_REPO` and `.otto-sessions/`. Only the command, the package name, the usage string, the resume hint and the banner say `meri-code`.
- `tui/README.md` does not document `--webview`. It also says a sub-agent's live activity appears in a panel that collapses when the call finishes, but the code never auto-expands; it says tool calls start collapsed, while `edit`/`write` previews are rendered even when collapsed; and it says `OTTO_MODEL` loses to a config file's `model` (true).
- An approval requested before `App` mounts resolves to `false`; the initial bridge refuses everything by design. "Always allow" is remembered only for the session.
- `/agents` reports "Saved to agent config · applies on next start", but a main-agent change applies from the next user message; only sub-agent edits wait for a restart.
- The `/agents` effort picker offers five values while the config validator accepts seven (`minimal` and `max` show up but cannot be picked).
- `/stats` opens on a list of agents; `Enter` or `1`-`9` opens one agent's stats, and `Esc` goes back to the list (or closes the panel when there is a single agent). There is still no combined view across agents.
- A resumed transcript keeps showing the interrupted attempt (from the rollback marker) while the runtime continues from the last completed exchange; dangling tool blocks are marked "Interrupted before session was resumed".
- Switching the main model in `/agents` to one absent from `models.json` passes `contextWindow: undefined`, and `Agent.setModel` keeps the previous window, so the context meter and compaction use the old model's limit.
- A malformed or missing `models.json` fails silently: no context window and an empty model picker. No Anthropic or OpenAI entry exists in the list, so an Anthropic model started from a config has no context window unless the config sets one.
- `saveAgentModel` / `saveAgentEffort` / `saveAgentMaxTokens` re-serialise the whole config file with `JSON.stringify(config, null, 2)`, so hand formatting and key order are lost.
- A sub-agent `skills` path that does not exist is not checked at startup; it fails when the `/agents` panel renders or the sub-agent runs (inferred for the render path).
- File claims are released at the end of every turn, not when an agent closes, so after a turn another agent may claim the same file.
- Cancelling during a turn with a tool row still selected can leave `Esc` swallowed by the transcript (inferred).

## Failure paths

Everything at startup is wrapped in one `try` in `tui/src/cli.tsx`: the `catch` prints the message with `console.error` and sets `process.exitCode = 1`, so the user sees one line and no stack trace. Throw sites, in reach order: bad CLI arguments (`cliPathsFromArgs`, including `--webview` with anything else), no TTY, missing `meri-code-web/node_modules` on `--webview`, unreadable config (`Cannot load agent config ...`), unknown config or permissions or sub-agent or `mcpServers` keys, missing `model`/`systemPrompt`, invalid `maxTokens`/`contextWindow`/`generation`/`skills`/`builtInTools`, a sub-agent `permissions.ask` naming a tool outside its `builtInTools`, two configs with the same name, `--resume` with two agents, an MCP server that cannot be reached, an invalid session file on `--resume`, `Model must use the format "provider/model"`, `Unknown model provider`, `Anthropic requires maxTokens`, a generation key the provider does not support, a missing skills folder, and sub-agent name errors.

- Cancelling (`Ctrl+C`, or `Esc` when no panel is open and no tool row is selected) clears the queue and calls `runtime.abort(new Error("Cancelled"))`. Pending approvals resolve to refused, running tool blocks are marked `error` with "Cancelled", and queued messages go back to the input. `/exit` or `/quit` during a run cancels first; leaving the app stops every agent.
- A failed turn releases that agent's file claims too, because the release sits in the session's `finally`.
- The agent-loop side of these paths (retries, abort reason, guardrail refusals) is on [Invariants, failures and precedence](agent-loop/invariants-and-failures.md).

## Relevant tests

`cd tui && npm test` → `node --import tsx --test tests/*.test.ts`. The glob means a new `*.test.ts` file under `tui/tests/` runs with no script change.

- `tui/tests/agent-config.test.ts` — `--agent`/`--resume`/`--webview` parsing, validation errors, relative skill and playground resolution, `{{REPO}}`, `mcpServers` validation, permissions and the legacy `requireApproval` alias, `saveAgentMaxTokens` writing and deleting the key.
- `tui/tests/agent-session.test.ts` — turn lifecycle, queued messages, and the turn clock (`startedAt`, `lastTurnMs`, a queued turn restarting the clock).
- `tui/tests/agent-bar.test.ts` (untracked) — `formatElapsed` and `elapsedLabel`.
- `tui/tests/banner.test.ts` — `bannerFrame` is 8 rows, ticks differ, two comet heads, the two title colours.
- `tui/tests/highlight.test.ts` — path and fence language resolution, text preservation, unknown languages, per-line resets, the 400-line guard.
- `tui/tests/session.test.ts`, `tui/tests/stats-panel.test.ts`, `tui/tests/markdown.test.ts` — transcript assembly, number layout, table widths.
- `tui/tests/commands.test.ts` — the `/` command registry and its pure helpers: what the dropdown offers, how the highlight starts and wraps, what `Tab` inserts, how the hint line reads.
- `tui/tests/command-suggest.test.ts` — the dropdown's rows, pointer, alignment and window counter.
- `tui/tests/prompt-input.test.ts` — the input's keys, through a fake terminal: `/` opens the list, typing filters it, `↑`/`↓` move it, `Enter` runs the highlighted command, `Tab` completes it, `Esc` dismisses it, and a typed space closes it.

Not covered: the rest of `tui/src/app.tsx` and `tui/src/cli.tsx` (approvals, command dispatch, agent switching, cancel), `saveAgentModel` / `saveAgentEffort`, `loadModelOptions` / `modelContextWindow`. See [Testing](testing.md).

## Where to make changes

| Task | Files and symbols |
|---|---|
| Change startup defaults or precedence | `tui/src/cli.tsx` (model, context window, effort, `maxTokens`, session path), `loadAgent` |
| Change the config schema | `tui/src/agent-config.ts` `CliAgentConfig`, `loadAgentConfig`, `withRepo`, `parseMcpServers`, `parseSubagents`, `parsePermissions` |
| Change how agents are run or switched | `tui/src/cli.tsx` session loop, `tui/src/agent-session.ts` `AgentSession`, `tui/src/app.tsx` `current`, `tui/src/agent-bar.tsx` `AgentBar` / `AgentPicker` |
| Change rendering of a turn, highlighting or the banner | [TUI rendering](tui-rendering.md) — `tui/src/session.ts`, `tui/src/highlight.ts`, `tui/src/code-view.tsx`, `tui/src/markdown.tsx`, `tui/src/banner.tsx` |
| Change approvals | `tui/src/app.tsx` `ApprovalPrompt` and the `ApprovalBridge` handler; strategies live in `agent_loop/utils/guardrails.ts` |
| Add a slash command or key | the `COMMANDS` registry in `tui/src/commands.ts`, and `tui/src/app.tsx` input handling (`/exit`, `/quit`, `/agent`, `/agents`, `/sessions`, `/stats`, `/compact`) |
| Change the `/agents` panel | `tui/src/agent-info.tsx` `AgentsPanel` and the `saveAgent*` writers in `agent-config.ts` |
| Change what the loop does (not the UI) | `agent_loop/` — see [Invariants, failures and precedence](agent-loop/invariants-and-failures.md) |

## Open questions

- Whether a tool call can actually be issued before `App` mounts; the default deny bridge is a safety net that reading the code suggests is unreachable.
- Whether Ink recovers from a throw inside `AgentsPanel` when a sub-agent's skills folder is missing (the throw happens during render).
- Whether the untracked `tui/__probe_*.ts(x)` and `tui/__old_*.tsx` scratch files break `npm run typecheck`.
- `tui/ROADMAP.md` states "13 tests cover config parsing and session logic"; the files declare more than that.
