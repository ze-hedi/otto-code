# Meri-Code roadmap: gaps to a professional coding harness

What the TUI (`tui/`) and harness (`agent_loop/`) still miss compared to Claude Code, Codex or pi.
Ordered by priority.

## 1. Permissions

Done:
- `permissions` in the agent JSON: `ask` (tools that need approval), `allowBash` and `denyBash` (command prefixes).
- Bash commands are split on `&&`, `||`, `;`, `|`; they run without asking only if every part is allowed.
  `$(...)`, backticks and `>` always ask. Denied commands are refused without asking.
- Popup: `y` allow, `a` always allow for the session (the bash prefix or the tool), `n` refuse with an optional message.
  It shows the full bash command, the edit diff, or a subagent's task.
- Subagents: list a subagent's name in `ask` to approve each call to it. A subagent's own `permissions` block
  checks the tool calls it makes; the popup says which subagent is asking.

Missing:
- **Save "always allow" to disk**: the session list is lost on exit (needs settings files, item 6).
- **Path rules for edit/write**, e.g. allow `src/**` only.
- **Sandboxing**: prefix rules are not isolation; an allowed `npm test` can still run any script.

## 2. Input editing

Missing:
- Prompt history with ↑/↓ (today ↑/↓ scroll the transcript; scroll could move to PgUp/PgDn only).
- Multi-line input (Shift+Enter or `\` + Enter) and clean handling of pasted text.
- Autocomplete for `@file` mentions that attach the file's content.

## 3. Interrupt and steer

Done:
- The input stays active during a run. Messages are queued and each starts the next turn when the current one ends.
- `/agents`, `/stats` and `/exit` run immediately; the turn keeps streaming behind the panel.
- Cancelling moves queued messages back into the input.

Missing: steer a running turn. Inject a queued message between tool rounds so the agent sees it before its turn ends.

## 4. Checkpoints and undo

Missing: snapshot the files touched by `write`/`edit` before each turn, with `/undo` to go back to the last checkpoint and `/rewind` to pick one. A simple version stores the original contents in the session file.

## 5. Cost and token visibility

Today: the footer shows how much of the context window is used. `/stats` shows session tokens (input, output, cache),
model calls, tool calls per tool and outcome, and per-subagent totals with each subagent's context at the end of its latest run.

Missing: cost per turn and per session (prices from `models.json`), and tokens per turn.

## 6. Settings files

Today: everything comes from one `--agent <file>.json`.

Missing: layered config, in this order of precedence:
1. `~/.meri-code/settings.json` (user)
2. `.meri-code/settings.json` (project, committed)
3. `.meri-code/settings.local.json` (project, not committed)

Permissions, default model and hooks should live there.

## 7. Hooks

Missing: user commands that run on events (`beforeTool`, `afterTool`, `onStop`, `onPrompt`). A hook can block a call or add a message. This builds on the existing `ToolExecutionStrategy` / `ToolCallStrategy` guardrails.

## 8. TUI tests

Today: 13 tests cover config parsing and session logic.

Missing: rendering tests for the app (`ink-testing-library`), covering the approval popup, tool blocks, scrolling and `/agents`.

## Smaller items

- `/help` listing commands and keys.
- `/clear` to start a fresh session without restarting.
- Close a live session from the agent bar or `/sessions`: today a session opened there stays until the app exits.
- A `new session` row in `/sessions`, so an agent can open a second empty session without loading a saved file.
- `/resume` picker instead of a `--resume <path>` flag.
- Read the banner version from `package.json` instead of hard-coding it.
- Upgrade the pi packages (0.70.6 installed, 0.73.1 latest).
