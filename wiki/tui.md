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
  - tui/src/commands.ts
  - tui/src/command-suggest.tsx
  - tui/src/sessions-panel.tsx
  - tui/README.md
  - agents-cards/
  - models.json
last_commit: bbfaf37
---

# TUI

**Summary:** `tui/` is the terminal front end for the agent loop: an Ink app that runs one or more agents side by side, streams each turn into a transcript, and asks for tool approval in a popup. Its command is `meri-code`, and it is the only consumer of `agent_loop/`.
**Main code:** `tui/bin/meri-code.js`, `tui/package.json`, `tui/src/cli.tsx`, `tui/src/app.tsx`, `tui/src/agent-session.ts`, `tui/src/agent-bar.tsx`, `tui/src/session.ts`, `tui/src/agent-config.ts`, `tui/src/agent-info.tsx`, `tui/src/stats-panel.tsx`, `tui/src/commands.ts`, `tui/src/command-suggest.tsx`, `tui/src/sessions-panel.tsx`
**Parent:** [Otto Code wiki](entry.md)
**Related:** [Agent loop](agent-loop/entry.md), [Agent team](agent-team.md), [TUI rendering](tui-rendering.md), [Tools and permissions](agent-loop/tools-and-permissions.md), [Configuration](configuration.md), [meri-code-web](meri-code-web.md)

## Purpose

`tui/` is the terminal front end for the [agent loop](agent-loop/entry.md): an Ink (React for terminals) app that runs one or more agents, streams their turns into a transcript, and asks for tool approval in a popup. It is the only consumer of `agent_loop/`. The npm package and the command are both named `meri-code`; the environment variables still carry the older name (`OTTO_MODEL`, `OTTO_REPO`).

What an agent can do to help the others — asking the user a question, and the shared plan and requirements board — is on [Agent team](agent-team.md).

## How it works

### Startup

1. `tui/bin/meri-code.js` registers the `tsx` ESM loader and imports `src/cli.tsx`.
2. `cliPathsFromArgs` accepts two flags. Anything else throws `Usage: meri-code [--agent <file>.json]... | meri-code --webview`; there is no `--help`, `--version`, `--model` or `--resume`.

| Flag | Meaning |
|---|---|
| `--agent <file>.json` | Repeatable. Each file becomes its own agent, named after the file without `.json`; two files with the same basename are rejected. With none given, every card in `agents-cards/` is loaded |
| `--webview` | Run the [knowledge-graph viewer](meri-code-web.md) instead of the TUI; must be the only argument |

3. `--webview` is handled before anything else — `webview()` spawns `npx vite --open` in `meri-code-web/` with `OTTO_REPO` set to the current directory, waits for it, and exits. The TUI never renders in that mode.
4. Otherwise `cli.tsx` refuses to start without a TTY and works out the settings per agent:

| Value | Order of precedence |
|---|---|
| model | saved session → card `model` → `OTTO_MODEL` → `deepseek/deepseek-flash` |
| context window | saved session → card `contextWindow` → the model's `context_window` in `models.json` |
| reasoning effort | card `generation.reasoningEffort` → `"medium"`, except for `anthropic/` models where it stays unset |
| `maxTokens` | saved session → card `maxTokens` → `4096` for `anthropic/` models, otherwise unset |
| session path | the loaded session → `<cwd>/.meri-code/sessions/<agent>-<uuid>.jsonl` (storage is always `Storage.Disk`) |

5. Which agents exist is decided next: the `--agent` files, or every `*.json` card in `agents-cards/` (see [Agent team](agent-team.md)). A missing folder leaves one config-less agent named `main` with the model above, a short coding system prompt, all four coding tools, no sub-agents, no MCP tools and an empty `ask` list.
6. Tools are `createCodingTools(cwd, fileLocks)` filtered by `builtInTools`, plus `ask_user` and the dashboard tools the card lists, plus the tools of the config's `mcpServers`. `meri-code` starts each MCP server itself over stdio when the agent is built, so a server that cannot start aborts the whole run before any agent exists.
7. Guardrails are one `UserApprovalStrategy` for each agent and one per sub-agent that declares `permissions`; all of them ask through one shared `ApprovalBridge`.
8. One `FileLocks` instance is created for the process and given to every agent, wrapped as `{ locks, owner: <agent name> }`. Each `read`, `write` or `edit` releases its path when the call finishes.
9. One `AgentSession` is built per config before `<App>` is rendered, which is what lets each agent's prompt name the others. `<App>` is rendered with `alternateScreen: true` and `exitOnCtrlC: false`. On exit every session is stopped and closed, every MCP connection is closed, and one line says where the sessions are and that `/sessions` reopens them.

Saved sessions are no longer reloaded from the command line: they open from the `/sessions` panel inside the app, which rebuilds that agent on the chosen file (see [Saved sessions](#saved-sessions)).

### Shell

From top to bottom: a main area (the transcript, or the `/agents`, `/stats` or `/sessions` panel), an optional approval or question popup, the queued messages, a status/help line, the agent bar, a single-line input — with the command suggestion list just above it — and a footer with `model · effort:` on the left and the context usage text on the right. A popup takes the keyboard and hides the panels; the agent bar stays clickable. How a turn is drawn — blocks, code previews, syntax highlighting, the banner and the cost of typing — is on [TUI rendering](tui-rendering.md); the `ask_user` popup is on [Agent team](agent-team.md).

### Several agents

`AgentSession` (`tui/src/agent-session.ts`) is one loaded agent and its chat, kept outside React so it keeps running while another agent is on screen. It holds its own `AgentRuntime`, session file, `settings`, transcript (`completed` and `active`), queue, context usage, status and turn clock, and buffers events even when hidden. The selected session sends full updates to `App`. Background sessions notify it only about turn boundaries, queue changes and settings. Switching tabs renders the accumulated transcript and moves the stream subscription. `App` receives the array of sessions, keeps only an index (`current`) for the one on screen, and calls `send` / `cancel` on that one. A session carries `name` (the agent card it belongs to), `label` (unique among live sessions, see `sessionLabel`) and `slot` (the card index), which is what lets one agent have several sessions. One session per agent card is created at startup and stopped when the app leaves; opening a saved session appends another session of that agent, so an agent can have several running at once.

**Not in `bbfaf37`.** `sessionLabel`, `label` and `slot` are uncommitted working-tree work. At that commit a session carries only its `name`, and `/sessions` appends the loaded session to the same array without any way to tell two sessions of one agent apart.

- **Switching.** `/agent <name>` switches directly to an agent whose name matches; `/agent` or an unknown name opens the `AgentPicker` panel (`↑`/`↓`, `Enter`, `Esc`, or `1`–`9`). `Tab` in the `/agents` panel also switches the chat, as does Enter on the first row of an opened agent, `▶ Chat with this agent` (shown as `✓ In chat` for the current one).
- **The agent bar.** `AgentBar` (`tui/src/agent-bar.tsx`) shows one tab per agent above the input. The current tab is highlighted, running agents show a spinning badge, and with more than one agent a hint reads `click a tab or /agent to switch`. A click is matched against left-button SGR mouse reports, which `ChatSpace` enables while mounted.
- **The turn clock.** The bar is also the clock: `AgentSession.startedAt` is stamped in `start()` and turned into `lastTurnMs` in the `finally` of `run()` before it is cleared, so a running tab counts up on the 150 ms ticker while an idle one keeps the duration of its last turn. `formatElapsed` and `elapsedLabel` are the pure parts.
- **What is shared.** One `FileLocks` table (so reads can overlap while writes are exclusive), one approval queue (requests from any agent are asked one at a time, and the popup names the asking session when several are live), the same `process.cwd()` for every agent, the model list, one MCP connection per `mcpServers` block (`connectMcp` in `cli.tsx` caches it, so a second session of an agent does not respawn its servers), and the process-wide list of MCP connections closed at exit.
- **What is not.** `ChatSpace` is keyed by the session file (`storagePath`), so switching agents remounts the transcript area — scroll position and the expanded or selected tool rows reset. The input is *not* keyed: text typed while viewing one agent is still in the box after switching and is sent to the new agent (inferred from the missing key), and messages returned by a cancel land in the same shared input.

### Saved sessions

A session file is `<cwd>/.meri-code/sessions/<agent>-<uuid>.jsonl`, and a sub-agent's child session is `<cwd>/.meri-code/sessions/sub-agents/<tool-call-node-id>.jsonl`, named after the parent's `tool_call` node id. All agents started in one folder share that `sub-agents/` folder, which is safe because the names are node ids.

`/sessions` opens the `SessionsPanel`. It reads the folder once at mount, through `listSessions`, which keeps only files named exactly `<agent>-<uuid>.jsonl` with a user message in them — so legacy empty files are hidden. Fresh sessions create their file on the first user message. Rows show the date and the first prompt, newest first; an agent's row shows its session count or `no saved sessions`.

- With several agents the panel lists the agents first (`↑`/`↓`, `Enter`, or `1`–`9` to open one), then that agent's sessions. With a single agent it opens straight on the sessions.
- `Enter` on a session loads it, `←` or Backspace goes back to the agent list, `Esc` closes. Every key, including `Esc`, is ignored while a load is in flight.
- `Enter` on a session opens it as another live session of that agent: the same card, team and file locks build a new `AgentRuntime` on the chosen file, and `App` appends it to the list and switches to it. The agent's other sessions keep running, including one that is mid-turn. Model and context window come from the saved session's settings row.
- Choosing a file that a live session already has open switches to that session instead of opening it twice, so no session file is ever open in two runtimes.
- Live sessions of one agent are told apart by `AgentSession.label` (`sessionLabel`): the agent's name, then `<name> (2)`, `(3)`… Tabs, `/agent <label>`, `/agents`, `/stats` and the popups use the label; `name` stays the agent's identity (its card, the `<agent>-<uuid>.jsonl` prefix `listSessions` matches, the dashboard scratchpad).
- Sessions saved under the older `.otto-sessions/` folder are invisible: there is no migration or fallback.

### Approvals

Every `UserApprovalStrategy` calls the same `ApprovalBridge.request`, which `App` replaces with a handler on mount. Requests are pushed onto a FIFO queue and shown one at a time, so parallel tool calls — and calls from different agents — ask in arrival order. The popup shows who is asking (`Allow <subagent> to run <tool>?`), the full command or task or diff, scrolls when the call is long, and accepts `y` (allow), `a` (always allow, labelled with the bash prefix or the tool name) or `n` (refuse, then an optional message sent to the model as `The user said: …`). Aborting the turn resolves a pending approval as refused.

### Commands and keys

| Input | Effect |
|---|---|
| `/exit`, `/quit` | Stop every agent (cancelling a running turn) and exit; acts at once |
| `/agent [name]` | Switch to another agent, or open the agent picker |
| `/agents` | Open the agent panel (model, effort and max tokens, prompt view, switch to chat) |
| `/sessions` | Open a saved session as another session of that agent |
| `/stats` | Pick an agent, then open its stats panel |
| `/compact [instructions]` | Compact now; queued like a message when a turn is running |
| any other text | Send a turn, or queue it if the agent is busy |

`COMMANDS` in `tui/src/commands.ts` is the single registry behind the table, the dropdown, the `commandHint()` status line and the dispatch. Only `/agent` and `/compact` take arguments: `/agents`, `/stats`, `/sessions` and `/exit` must match exactly, so `/stats now` is sent to the agent as a message. `/compact` is the only command dispatched as a turn, which is why it queues; the rest act immediately.

Typing `/` opens a filtered list of these commands just above the input: `↑`/`↓` (or `Shift+Tab`) choose, `Tab` completes the highlighted command into the input, `Enter` runs it, and `Esc` dismisses the list until the text changes. Matching is a case-insensitive prefix on the name or an alias, so `/ag` lists `agent` and `agents` and `/qui` runs `exit`. `Enter` and `Tab` always use the canonical name. The list closes by itself once the command name is followed by a space, so `/agent foo` types an argument as usual.

`Esc` first dismisses the command suggestion list; a second `Esc` cancels a running turn when no panel is open and no tool row is selected. `Ctrl+C` cancels a running turn, otherwise exits. `Ctrl+U` clears the whole input line when the prompt has the keyboard: it lives in `PromptInput` alone, so it does nothing while a panel, a popup or a transcript tool row holds the keyboard, and it closes the `/` dropdown like any other edit. No help line, command or README mentions it. In the transcript, Page Up/Down and arrow keys scroll, `Ctrl+Home`/`Ctrl+End` jump to the top or back to the tail, `Tab`/`Shift+Tab` and `Enter` select and toggle a tool row, and the mouse wheel scrolls. Sending a message brings a scrolled-up transcript back to the end and keeps it on the newest output while the turn runs, ignoring scroll input until the turn ends — the rule is on [TUI rendering](tui-rendering.md). Queued messages run one after another; cancelling returns them to the input. There is no `/new`, `/model` or `/help` command, no prompt history and no multi-line input (listed as missing in `tui/ROADMAP.md`).

## Key code

- `tui/src/cli.tsx` — argument and env handling, `webview()`, `loadAgent()`, the `AgentSettings` mapping, MCP server startup (`connectMcp`), `AgentSession` creation, the `resume` bridge for `/sessions`, render and exit.
- `tui/src/agent-config.ts` — `cliPathsFromArgs`, `defaultAgentPaths`, `withRepo`, `withTeam`, `agentName`, `loadAgentConfig`, `parseMcpServers`, `parseSubagents`, `parsePermissions`, `loadModelOptions`, `modelContextWindow`, `saveAgentModel`, `saveAgentEffort`, `saveAgentMaxTokens`.
- `tui/src/agent-session.ts` — `AgentSession` (turn lifecycle, queue, subscribers, turn clock).
- `tui/src/agent-bar.tsx` — `AgentBar` / `AgentPicker`, `useTicker`, `formatElapsed`, `elapsedLabel`.
- `tui/src/commands.ts` — the `/` command registry (`COMMANDS`) and its pure helpers: `suggestCommands`, `startingHighlight`, `moveHighlight`, `completeCommand`, `commandHint`.
- `tui/src/command-suggest.tsx` — `CommandSuggest`, the presentational dropdown above the input.
- `tui/src/sessions-panel.tsx` — `SessionsPanel`, the `/sessions` picker.
- `tui/src/app.tsx` — `App` (active session, queue, approvals, panels, command dispatch), `ChatSpace`, `transcriptTop` / `scrollStep` (the scroll rules on [TUI rendering](tui-rendering.md)), `ToolBox`, `SubagentPanel`, `ApprovalPrompt`, `WaitingIndicator`, `PromptInput` (which owns the typed text and `Ctrl+U`), `Offscreen`, `Transcript`.
- `tui/src/agent-info.tsx` — `AgentsPanel`: per-agent rows, the `▶ Chat with this agent` switch row, model and effort pickers, max tokens input, prompt view.
- `tui/src/stats-panel.tsx` — `StatsPanel` (agent list, then one agent's stats and its subagents), with its pure helpers `compact`, `layout`, `barCells`, `contextCell`, `agentSummary`, `agentFromDigit`, `backTarget`, `statsTrail`.
- `tui/src/dashboard-tool.ts`, `tui/src/question-tool.ts`, `tui/src/question-view.tsx` — the team board and `ask_user`; see [Agent team](agent-team.md).
- `agents-cards/` — the repository's own agent cards, loaded by a bare `meri-code`; see [Configuration](configuration.md).
- `models.json` — the model list with `context_window`, read from the repository root.

## Data & config

The agent config JSON is validated strictly: unknown top-level, `permissions`, `mcpServers` or sub-agent keys are hard errors.

| Field | Required | Notes |
|---|---|---|
| `model` | yes | `provider/model` |
| `systemPrompt` | yes | non-empty; `{{REPO}}` is replaced with the launch directory, `{{AGENTS}}` with the other loaded agents' cards |
| `maxTokens` | no | positive integer when present; only `anthropic/*` models fall back to `4096`, other models get no limit |
| `contextWindow` | no | positive integer |
| `generation` | no | only checked to be an object; `reasoningEffort` accepts seven values, of which the `/agents` picker offers five |
| `skills` | no | paths, resolved relative to the JSON file |
| `builtInTools` | no | any of `read`, `write`, `edit`, `bash`, `ask_user` and the six dashboard tools; the four coding tools when omitted |
| `permissions` | no | `{ ask, allowBash, denyBash }` |
| `requireApproval` | no | legacy alias for `permissions.ask`; an error if both are present |
| `mcpServers` | no | server name → a process to start: `{ command, args?, cwd?, env?, callTimeoutMs? }`; `url` is rejected |
| `subagents` | no | see [Patterns](agent-loop/patterns.md) |

- `{{REPO}}` is substituted in the main `systemPrompt`, a sub-agent's `systemPrompt` and a sub-agent's `playground`. `{{AGENTS}}` is substituted in a main agent's `systemPrompt` only.
- `mcpServers` entries name a program, not a URL: `meri-code` starts each server itself over stdio, with `command`, `args`, `cwd` (resolved relative to the card file), `env` and an optional `callTimeoutMs`. `url` is refused with a message saying the TUI starts its servers itself; `connectionTimeoutMs` is not accepted either, so the connect timeout is always 5 s and the call timeout defaults to 60 s (`agent_loop/utils/mcp.ts`). See [Skills and MCP](agent-loop/skills-and-mcp.md).
- `permissions.ask` names the tools that prompt; `allowBash`/`denyBash` feed the bash rules. A sub-agent's `ask` entries must be tools from its own `builtInTools`, and a sub-agent may never have `ask_user` or a dashboard tool.
- `saveAgentModel` / `saveAgentEffort` / `saveAgentMaxTokens` write a choice made in `/agents` back into the JSON file. `saveAgentMaxTokens` **deletes** the key for `0` or an empty value, which is how "no limit, provider default" is expressed.
- A main-agent change is applied live to the running agent (`runtime.setModel`, `setMaxTokens`, …) and from the next user message; a sub-agent change only takes effect on the next start, because a child is built per call.
- `models.json` must be an array of `{ provider, name, context_window? }` and is read from the repository root, not the working directory.

## Gotchas

- `tui/README.md` keeps the title `# Otto TUI`, and the code keeps `OTTO_MODEL` and `OTTO_REPO`. The session folder moved to `.meri-code/sessions/`, but `.otto-sessions/` is still in `.gitignore` and is still what the web stack writes.
- `tui/README.md` is behind the code on two points: it still says sessions are saved under `.otto-sessions/` and still documents `meri-code --resume`, which no longer exists — the TUI now prints `Sessions are saved in <dir>; reopen one with /sessions` on exit. It also does not document `--webview`.
- `tui/README.md` also says a sub-agent's live activity appears in a panel that collapses when the call finishes, but the code never auto-expands; it says tool calls start collapsed, while `edit`/`write` previews are rendered even when collapsed; and it says `OTTO_MODEL` loses to a config file's `model` (true).
- An approval requested before `App` mounts resolves to `false`; the initial bridge refuses everything by design. "Always allow" is remembered only for the session.
- `/agents` reports "Saved to agent config · applies on next start", but a main-agent change applies from the next user message; only sub-agent edits wait for a restart.
- The `/agents` effort picker offers five values while the config validator accepts seven (`minimal` and `max` show up but cannot be picked).
- In the `/agents` detail view the rows and the help line keep their height and the system prompt takes what is left and is cut, so a very long prompt no longer pushes the model, effort and tools rows off the screen. Ink gives every `Box` and `Text` `flexShrink: 1`, so `frame()` wraps the rows and the help line in `flexShrink={0}` and renders the prompt as its own shrinking, clipping block. The four views share `frame()`, but only the detail view passes a prompt to it.
- `/stats` opens on a list of agents when several are loaded; `Enter` or `1`-`9` opens one agent's stats, and `Esc` goes back to the list (or closes the panel when there is a single agent, which skips the list entirely). There is still no combined view across agents.
- The `/` dropdown always submits the canonical command: `/ag` plus `Enter` runs `/agents`, and `/qui` runs `/exit`. A command that takes arguments can never be completed by `Enter`, because the space closes the list.
- `Esc` with the dropdown open does not cancel a running turn; the first `Esc` closes the list and a second one cancels. `/agent <unknown-name>` opens the picker rather than reporting a bad name.
- `/compact` is the only command that runs as a turn: it queues behind a running turn and appears in the transcript as the user's message, with its summary drawn as a pseudo tool block named `compact`.
- A popup raised by an agent you switched away from is still shown and still takes the keyboard; there is no way to cancel a background agent's turn without switching to it first.
- The `/sessions` panel swallows every key, `Esc` included, until a load finishes. There is no way to close a live session: once opened it stays until the app exits, so sessions accumulate.
- A resumed transcript keeps showing the interrupted attempt (from the rollback marker) while the runtime continues from the last completed exchange; dangling tool blocks are marked "Interrupted before session was resumed".
- Switching the main model in `/agents` to one absent from `models.json` passes `contextWindow: undefined`, and `Agent.setModel` keeps the previous window, so the context meter and compaction use the old model's limit.
- A malformed or missing `models.json` fails silently: no context window and an empty model picker. No Anthropic or OpenAI entry exists in the list, so an Anthropic model started from a config has no context window unless the config sets one.
- `saveAgentModel` / `saveAgentEffort` / `saveAgentMaxTokens` re-serialise the whole config file with `JSON.stringify(config, null, 2)`, so hand formatting and key order are lost.
- A sub-agent `skills` path that does not exist is not checked at startup; it fails when the `/agents` panel renders or the sub-agent runs (inferred for the render path).
- Each `read`, `write` or `edit` releases its file when the call finishes, even on failure or cancellation.
- Cancelling during a turn with a tool row still selected can leave `Esc` swallowed by the transcript (inferred).

## Failure paths

Everything at startup is wrapped in one `try` in `tui/src/cli.tsx`: the `catch` prints the message with `console.error` and sets `process.exitCode = 1`, so the user sees one line and no stack trace. Throw sites, in reach order: bad CLI arguments (`cliPathsFromArgs`, including `--webview` with anything else and any unknown flag such as `--resume`), no TTY, missing `meri-code-web/node_modules` on `--webview`, unreadable config (`Cannot load agent config ...`), unknown config or permissions or sub-agent or `mcpServers` keys, missing `model`/`systemPrompt`, invalid `maxTokens`/`contextWindow`/`generation`/`skills`/`builtInTools`, a sub-agent `permissions.ask` naming a tool outside its `builtInTools`, two configs with the same name, an MCP server that cannot start (`<owner>: cannot start MCP server <name> ...`, with the tail of the server's stderr appended), `Model must use the format "provider/model"`, `Unknown model provider`, `Anthropic requires maxTokens`, a generation key the provider does not support, a missing skills folder, and sub-agent name errors.

- Cancelling (`Ctrl+C`, or `Esc` when no panel is open, no tool row is selected and the command list is closed) clears the queue and calls `runtime.abort(new Error("Cancelled"))`. Pending approvals resolve to refused, a pending question resolves as unanswered, running tool blocks are marked `error` with "Cancelled", and queued messages go back to the input. `/exit` or `/quit` during a run cancels first; leaving the app stops every agent.
- Loading a session can fail at the panel instead of exiting: the error text is shown in red and the panel stays open.
- The agent-loop side of these paths (retries, abort reason, guardrail refusals) is on [Invariants, failures and precedence](agent-loop/invariants-and-failures.md).

## Relevant tests

`cd tui && npm test` → `node --import tsx --test tests/*.test.ts`. The glob means a new `*.test.ts` file under `tui/tests/` runs with no script change.

- `tui/tests/agent-config.test.ts` — `--agent`/`--webview` parsing (and `--resume` rejected), validation errors, relative skill, playground and `cwd` resolution, `{{REPO}}`, `{{AGENTS}}`, stdio `mcpServers` validation, permissions and the legacy `requireApproval` alias, `saveAgentMaxTokens` writing and deleting the key, `defaultAgentPaths`, and the repository's real `agents-cards/`.
- `tui/tests/agent-session.test.ts` — turn lifecycle, queued messages, and the turn clock (`startedAt`, `lastTurnMs`, a queued turn restarting the clock).
- `tui/tests/agent-bar.test.ts` — `formatElapsed` and `elapsedLabel`.
- `tui/tests/agent-info.test.ts` — `AgentsPanel` with a 200-line system prompt: every row still drawn once, the prompt cut at the bottom, the help line kept, a 30-row frame.
- `tui/tests/banner.test.ts` — `bannerFrame` is 8 rows, ticks differ, two comet heads, the two title colours.
- `tui/tests/highlight.test.ts` — path and fence language resolution, text preservation, unknown languages, per-line resets, the 400-line guard.
- `tui/tests/session.test.ts` — transcript assembly, parallel sub-agent blocks, resume of a branch, aborted rollback, `listSessions` and `sessionsDir`.
- `tui/tests/stats-panel.test.ts`, `tui/tests/markdown.test.ts` — number layout and the agent-list helpers (`agentSummary`, `agentFromDigit`, `backTarget`, `statsTrail`), table widths.
- `tui/tests/commands.test.ts` — the `/` command registry and its pure helpers: what the dropdown offers, how the highlight starts and wraps, what `Tab` inserts, how the hint line reads.
- `tui/tests/command-suggest.test.ts` — the dropdown's rows, pointer, alignment and window counter.
- `tui/tests/prompt-input.test.ts` — the input's keys, through a fake terminal: `/` opens the list, typing filters it, `↑`/`↓` move it, `Enter` runs the highlighted command, `Tab` completes it, `Esc` dismisses it, a typed space closes it, and `Ctrl+U` clears the line (with the list open too, and after a `Tab` that remounts the input).
- `tui/tests/chat-scroll.test.ts` — the two pure scroll rules: `transcriptTop` follows the newest output and jumps back to it while a turn streams, and `scrollStep` clamps between the start and the end, resumes following at the end, and ignores scrolls while streaming.
- `tui/tests/sessions-panel.test.ts` — `formatWhen`, the agent list with its counts, opening straight on the sessions when there is one agent.

Not covered: the rest of `tui/src/app.tsx` and `tui/src/cli.tsx` (approvals, command dispatch, agent switching, `openSession`), `saveAgentModel` / `saveAgentEffort`, `loadModelOptions` / `modelContextWindow`. The team board and `ask_user` have their own tests — see [Agent team](agent-team.md) and [Testing](testing.md).

## Where to make changes

| Task | Files and symbols |
|---|---|
| Change startup defaults or precedence | `tui/src/cli.tsx` (model, context window, effort, `maxTokens`, session path), `loadAgent` |
| Change the config schema | `tui/src/agent-config.ts` `CliAgentConfig`, `loadAgentConfig`, `withRepo`, `withTeam`, `parseMcpServers`, `parseSubagents`, `parsePermissions` |
| Change what a session file is called or how sessions are listed | `tui/src/cli.tsx` `storagePath`, `tui/src/session.ts` `sessionsDir` / `listSessions`, `tui/src/sessions-panel.tsx` |
| Change the team board or `ask_user` | [Agent team](agent-team.md) — `tui/src/dashboard-tool.ts`, `tui/src/question-tool.ts`, `tui/src/question-view.tsx` |
| Change how agents are run or switched | `tui/src/cli.tsx` session loop, `tui/src/agent-session.ts` `AgentSession`, `tui/src/app.tsx` `current`, `tui/src/agent-bar.tsx` `AgentBar` / `AgentPicker` |
| Change rendering of a turn, highlighting or the banner | [TUI rendering](tui-rendering.md) — `tui/src/session.ts`, `tui/src/highlight.ts`, `tui/src/code-view.tsx`, `tui/src/markdown.tsx`, `tui/src/banner.tsx` |
| Change how the transcript scrolls or follows the output | `tui/src/app.tsx` `transcriptTop`, `scrollStep`, `ChatSpace` (described on [TUI rendering](tui-rendering.md)) |
| Change approvals | `tui/src/app.tsx` `ApprovalPrompt` and the `ApprovalBridge` handler; strategies live in `agent_loop/utils/guardrails.ts` |
| Add a slash command or key | the `COMMANDS` registry in `tui/src/commands.ts`, and `tui/src/app.tsx` input handling (`/exit`, `/quit`, `/agent`, `/agents`, `/sessions`, `/stats`, `/compact`) |
| Change the `/agents` panel | `tui/src/agent-info.tsx` `AgentsPanel` and the `saveAgent*` writers in `agent-config.ts` |
| Change what the loop does (not the UI) | `agent_loop/` — see [Invariants, failures and precedence](agent-loop/invariants-and-failures.md) |

## Open questions

- Whether a tool call can actually be issued before `App` mounts; the default deny bridge is a safety net that reading the code suggests is unreachable.
- Whether Ink recovers from a throw inside `AgentsPanel` when a sub-agent's skills folder is missing (the throw happens during render).
- Whether the untracked `tui/__probe_*.ts(x)` and `tui/__old_*.tsx` scratch files break `npm run typecheck`.
- `tui/ROADMAP.md` states "13 tests cover config parsing and session logic"; the files declare more than that.
- Whether the `/sessions` panel swallowing every key during a load is deliberate; nothing in the code comments on it and no test covers it.
