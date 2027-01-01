---
title: Testing
sources:
  - package.json
  - tui/package.json
  - agent_loop/package.json
  - otto-backend/package.json
  - otto-frontend/package.json
  - agent_loop/tsconfig.json
  - tui/tsconfig.json
  - .github/workflows/local-ci.yml
  - mcp/servers/knowledge-graph/pyproject.toml
  - mcp/servers/knowledge-graph/tests/conftest.py
  - meri-code-web/package.json
last_commit: bbfaf37
---

# Testing

**Summary:** The repository has three unconnected test suites — 14 `node:test` files in `agent_loop/tests/`, 17 in `tui/tests/`, and a `pytest` suite for the knowledge-graph MCP server — and nothing else. Only the TUI suite has an npm script, the root `npm test` points at a deleted file, and the web stack and `meri-code-web/` have no automated coverage at all.
**Main code:** `agent_loop/tests/`, `tui/tests/`, `mcp/servers/knowledge-graph/tests/`, `tests/`, `package.json`, `tui/package.json`, `agent_loop/package.json`, `meri-code-web/package.json`
**Parent:** [Otto Code wiki](entry.md)
**Related:** [Agent loop](agent-loop/entry.md), [TUI](tui.md), [Agents](agents/entry.md), [Web App](otto-app/entry.md), [Architecture](architecture.md)

## Purpose

Use this page to find out what is verified, how to run it, and which behaviours have no test before changing them.

## How to run

| Area | Command | Notes |
|---|---|---|
| `tui/` | `cd tui && npm test` → `node --import tsx --test tests/*.test.ts` | The only test script that works (`tui/package.json`); the glob picks up any new `*.test.ts` in `tui/tests/`. Two files import `@sinclair/typebox`, which `tui/package.json` does not declare: it resolves from the repository-root `node_modules`. `agent-config.test.ts` reads the real `agents-cards/` and `skills/` folders |
| `agent_loop/` | `node --import tsx --test agent_loop/tests/*.test.ts` from the repository root (inferred: no script exists) | `agent_loop/package.json` has no `scripts` block; deps resolve from the root `node_modules`. `mcp.test.ts` spawns real child processes, including a deliberately missing binary |
| knowledge-graph MCP | `uv run pytest` inside `mcp/servers/knowledge-graph` | Skips the whole package unless Memgraph answers on `localhost:7687`, and creates and deletes real graphs in it |
| `meri-code-web/` | none | The page has no test file and no `test` script; `npm run typecheck` (`tsc -b`) is the only check |
| root | `npm test` | **Broken**: `tsx test-simple.ts`, and `test-simple.ts` does not exist |

- No runner dependency exists anywhere: tests import `node:test` and `node:assert/strict`. Node ≥ 20 is required for `t.mock.method` (inferred from the API used).
- `npm run typecheck` in `tui/` and `agent_loop/` does include their test files (`tui/tsconfig.json`, `agent_loop/tsconfig.json`).
- `.github/workflows/local-ci.yml` runs `npm ci`, `npm run build`, `npm test` and `npm run typecheck` at the repository root. Its test step cannot succeed today, and no CI step runs the `agent_loop` or `tui` suites.

## What each suite covers

No `agent_loop` or `tui` test needs network, API keys or a database: provider SDK calls are monkey-patched (`OpenAI.prototype.fetchWithTimeout`, `Anthropic.prototype.fetchWithTimeout`, `DeepSeekModel.prototype.stream`, `Agent.prototype.stream`) and sessions are written to `mkdtemp` directories.

| Test file | Covers |
|---|---|
| `agent_loop/tests/loop.test.ts` | Round loop, parallel batch ordering and barriers, exact event order, `terminate`, abort, `chat` vs `execute` isolation, `getMessages()` copy |
| `agent_loop/tests/errors.test.ts` | `ProviderError` codes, retry tuples and backoff, abort during backoff, five failure shapes for a batch, withheld tool results, OpenRouter metadata |
| `agent_loop/tests/storage.test.ts` | JSONL session header/nodes, resume of the last branch, `EEXIST`, withheld-result replay, sub-agent snapshot invisibility |
| `agent_loop/tests/db-storage.test.ts` | `Storage.Db` via an in-memory `SessionStore` (not Postgres): `fromSeq`, resume, `flushed()` rejection |
| `agent_loop/tests/compaction.test.ts` | Threshold math, auto and manual compaction, incremental checkpoints, `compaction_error`, Anthropic signed-thinking retention, abort |
| `agent_loop/tests/usage.test.ts` | Per-provider usage normalisation, `getContextWindow()` clamping, `estimated` flag, stats snapshot independence |
| `agent_loop/tests/switch-model.test.ts` | `setModel` / `setEffort`, `getModel()` including `maxTokens`, history conversion, `settings` rows, resume |
| `agent_loop/tests/tools.test.ts` | `read` line cap and offset, `edit` uniqueness, `bash` exit marker, and the lock table: read sharing with per-owner counts, a writer blocking readers and vice versa, a parent and its workers blocking each other, owner-only release, and release on success, failure and cancellation |
| `agent_loop/tests/approval.test.ts` | `UserApprovalStrategy`: bash rules win over the user, deny without asking, refusal message passthrough, "always allow" |
| `agent_loop/tests/bash-rules.test.ts` | Command splitting, whole-word prefix matching, wrappers/redirects forcing `ask`, deny-anywhere, `bashPrefix` |
| `agent_loop/tests/skills.test.ts` | Skill metadata in the prompt (body excluded), session header, three load errors |
| `agent_loop/tests/mcp.test.ts` | `createMcpTools` namespacing, execution outcomes, guardrail block, cleanup on failed discovery and a `---pi-agent---` description block, with an injected fake bridge; plus the real stdio path against `agent_loop/tests/fixtures/echo-mcp-server.mjs`: `env` and `cwd` reach the child, a call after `close()` fails, and a failing server's stderr tail is in the error |
| `agent_loop/tests/subagents.test.ts` | Stateless child, prompt advertising, child session files, resume, error and abort children, per-subagent guardrails, stats isolation |
| `agent_loop/tests/workflow.test.ts` | `compileWorkflow`: levels, prompts, output, graph validation errors |
| `tui/tests/agent-config.test.ts` | `--agent`/`--webview` parsing (and `--resume` rejected), card validation, relative skill, playground and `cwd` resolution, `{{REPO}}`, `{{AGENTS}}`, stdio `mcpServers` validation, permissions and legacy `requireApproval`, `saveAgentMaxTokens`, `defaultAgentPaths`, and the repository's real `agents-cards/` |
| `tui/tests/agent-session.test.ts` | `AgentSession` turn lifecycle, queued messages, and the turn clock (`startedAt`, `lastTurnMs`, a queued turn restarting the clock) |
| `tui/tests/agent-bar.test.ts` | `formatElapsed` and `elapsedLabel`: a finished turn keeps its time, a running one counts up, nothing before the first run |
| `tui/tests/agent-info.test.ts` | `AgentsPanel` with a 200-line system prompt: the rows and help line survive, the prompt is cut, the frame is 30 rows |
| `tui/tests/chat-scroll.test.ts` | The two pure scroll rules: `transcriptTop` follows the newest output and returns to it while a turn streams, and `scrollStep` clamps, resumes following at the end, and ignores scrolls during a turn |
| `tui/tests/dashboard-tool.test.ts` | The six dashboard tools: names, an empty board, per-agent scratchpads, requirements pages, plan goals and unknown ids |
| `tui/tests/question-tool.test.ts` | `ask_user` schema limits, `answersText` / `readAnswers`, waiting, user-closed, cancellation |
| `tui/tests/question-view.test.ts` | `startQuestions` / `questionStep`, the popup's keys and the transcript rendering |
| `tui/tests/sessions-panel.test.ts` | `formatWhen`, the agent list with counts, opening straight on the sessions for a single agent |
| `tui/tests/banner.test.ts` | `bannerFrame` row count and widths, frames at different ticks differ, two comet heads, the two title colours |
| `tui/tests/highlight.test.ts` | Path and fence language resolution, text preserved once ANSI is stripped, unknown languages untouched, per-line resets, the 400-line guard |
| `tui/tests/session.test.ts` | `applyEvent`, parallel sub-agent blocks, `failRunningTools`, `loadTranscript` branch and child reload, aborted rollback, `listSessions` and `sessionsDir` |
| `tui/tests/markdown.test.ts` | `columnWidths` |
| `tui/tests/stats-panel.test.ts` | `compact` number formatting, `layout`, `barCells`, `contextCell`, the agent row `agentSummary`, `agentFromDigit`, `backTarget`, `statsTrail` |
| `tui/tests/commands.test.ts` | The `/` command registry and its pure helpers: `suggestCommands` filtering, aliases, the open/closed rules, `startingHighlight`, `moveHighlight` wrap-around, `completeCommand`, `commandHint` |
| `tui/tests/command-suggest.test.ts` | `CommandSuggest` rows and pointer, label alignment, the window counter, the footer hint |
| `tui/tests/prompt-input.test.ts` | `PromptInput` driven through a fake stdin/stdout: `/` opens the dropdown, typing filters it, `↑`/`↓`/`Shift+Tab` move the highlight, `Enter` runs the highlighted command, `Tab` completes it, `Esc` dismisses it, a space closes it, and `Ctrl+U` clears the line |
| `mcp/servers/knowledge-graph/tests/*.py` | MCP tool list (including `find_graph`) and round trip, REST routes, store semantics, opening a graph by `source_root` (one graph per repository, `_2` on a name clash), `find_graph` never creating one, TypeScript source scan (needs Memgraph) |

## What has no test

- **`otto-backend/`, `otto-frontend/`, `runtime/`, `observability/`, `common/`, `observability_tool/`, `meri-code-web/`**: no test file and no `test` script.
- **`agents/`**: no automated test. Only the manual scripts in `tests/` and `examples/`, several of which cannot run (below).
- **`agents/workflow.ts`** (the workflow engine the pods use): exercised only by `examples/workflow-test.ts`, which calls `new Workflow(input)` with one argument where the constructor requires three. `agent_loop/tests/workflow.test.ts` tests the different module `agent_loop/patterns/workflow.ts`.
- **MCP client `connectMcpServer`** (`agent_loop/utils/mcp.ts`): the stdio path is now covered by a real child process; the `url` branch and the timeout validation are not.
- **`mcp/servers/knowledge-graph/app/stdio.py`**: the stdio entry point has no test.
- **`tui/src/cli.tsx`** and `App` in `tui/src/app.tsx`: never exercised — `--webview`, the session path, the `/sessions` load bridge, `/stats`, `/sessions` and `/agents` opened in the real app, and the question popup's plumbing are untested. `QuestionPrompt` (the live popup wrapper) and `StatsPanel` / `AgentBar` as components are not rendered by any test either.
- **`PostgresStore`** (`agent_loop/utils/postgres.ts`): the DB test substitutes an in-memory store, so the real `pg` code is untested.
- **`ApprovalBridge`**, the agent bar's mouse handling, and the `▶ Chat with this agent` switch row's behaviour (only its rendering is covered, and only for a long prompt).
- **Interactive model switching** through `/agents`, switching agents, and `saveAgentModel` / `saveAgentEffort`.
- **Validation messages** of `validateModelConfig` and `validateGenerationSettings`.

## Manual scripts in `tests/` and `examples/`

`tests/` is not a suite: it holds live demo scripts for Stack A. Several call methods that no longer exist on `PiAgent` (`hasTool`, `addTool`, `getRegisteredTools`) or `require` deleted modules (`../runtime/tool-executor`, `../database/index`), and every one of them passes a `sessionMode` option that `PiAgentConfig` no longer declares. `tests/hello_world.py` is a print loop. The only fixture directory in the repository is `tests/fixtures/skills/list-files/` (a `SKILL.md` plus `scripts/ls.sh`), used by `tests/test-pi-agent.ts`; the `agent_loop` skill tests build their folders with `mkdtempSync` instead.

## Gotchas

- `mcp/servers/knowledge-graph/tests/conftest.py` calls `pytest.skip(..., allow_module_level=True)` when Memgraph is unreachable, so running pytest without it reports "all skipped", including `test_source_ts.py`, which needs no database.
- Tests that reach into SDK internals (`fetchWithTimeout`, `stream`) break silently if a dependency upgrade renames them (inferred).
- `tui/tests/*.test.ts` import `../src/markdown.js` and `../src/stats-panel.js` while the sources are `.tsx`; this resolves under `tsx`, not under plain `node --test`.
- `tui/tests/multi-session.test.ts` is untracked working-tree work, so a clean checkout of `bbfaf37` has 17 TUI test files.
- Two TUI test files (`dashboard-tool.test.ts`, `question-tool.test.ts`) import `@sinclair/typebox/value`, which `tui/package.json` does not list; they only work from a checkout that also has the repository-root `node_modules`.
- `tui/tests/agent-config.test.ts` reads the real `agents-cards/` folder, so it fails if a card does not validate — unlike every other TUI test, which works in a `mkdtemp` folder.
- The 13 untracked `tui/__probe_*.ts(x)` and `tui/__old_*.tsx` scratch files sit outside `tui/tests/`, so the glob never runs them.
- Two `agent_loop` test files generate cases in a loop (`errors.test.ts` for openai and anthropic, `usage.test.ts` for four providers), so declaration counts understate executed tests.
- Tests set fake API keys in `process.env` and restore them in `t.after`; running files in one shared process would need care.

## Where to make changes

- **Add a test for a new `agent_loop` behaviour**: put it in `agent_loop/tests/<topic>.test.ts`, follow the existing pattern (mock the provider prototype method, write sessions to `mkdtempSync`, or spawn a fixture from `agent_loop/tests/fixtures/`), and note that there is no npm script or CI hook to run it.
- **Make the suites discoverable/runnable**: add a `scripts.test` entry to `agent_loop/package.json` and fix or delete the root `test` and `example:*` scripts in `package.json` and the stale ones in `tests/`.
- **Highest-value missing tests**: `PostgresStore`, `agents/workflow.ts` (port `examples/workflow-test.ts`), `app/stdio.py`, `ApprovalBridge` and the `/sessions` load path, and anything in `meri-code-web/` (which has no test runner at all).

## Open questions

- Whether the 14 `agent_loop` and 16 `tui` test files currently pass: they were read, not executed.
- Whether the untracked probe scripts under `tui/` break `npm run typecheck`.
- Whether `tests/test-custom-tools.ts` and siblings ever passed against an earlier `PiAgent` API.
