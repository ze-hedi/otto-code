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
last_commit: 9c6b0e2
---

# Testing

**Summary:** The repository has three unconnected test suites — 14 `node:test` files in `agent_loop/tests/`, 4 in `tui/tests/`, and a `pytest` suite for the knowledge-graph MCP server — and nothing else. Only the TUI suite has an npm script, the root `npm test` points at a deleted file, and the web stack has no automated coverage at all.
**Main code:** `agent_loop/tests/`, `tui/tests/`, `mcp/servers/knowledge-graph/tests/`, `tests/`, `package.json`, `tui/package.json`, `agent_loop/package.json`
**Parent:** [Otto Code wiki](entry.md)
**Related:** [Agent loop](agent-loop/entry.md), [TUI](tui.md), [Agents](agents/entry.md), [Web App](otto-app/entry.md), [Architecture](architecture.md)

## Purpose

Use this page to find out what is verified, how to run it, and which behaviours have no test before changing them.

## How to run

| Area | Command | Notes |
|---|---|---|
| `tui/` | `cd tui && npm test` → `node --import tsx --test tests/*.test.ts` | The only test script that works (`tui/package.json`) |
| `agent_loop/` | `node --import tsx --test agent_loop/tests/*.test.ts` from the repository root (inferred: no script exists) | `agent_loop/package.json` has no `scripts` block; deps resolve from the root `node_modules` |
| knowledge-graph MCP | `pytest` inside `mcp/servers/knowledge-graph` | Skips the whole package unless Memgraph answers on `localhost:7687` |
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
| `agent_loop/tests/switch-model.test.ts` | `setModel` / `setEffort`, history conversion, `settings` rows, resume |
| `agent_loop/tests/tools.test.ts` | `read` line cap and offset, `edit` uniqueness, `bash` exit marker, `FileLocks` claim/conflict/`releaseAll` |
| `agent_loop/tests/approval.test.ts` | `UserApprovalStrategy`: bash rules win over the user, deny without asking, refusal message passthrough, "always allow" |
| `agent_loop/tests/bash-rules.test.ts` | Command splitting, whole-word prefix matching, wrappers/redirects forcing `ask`, deny-anywhere, `bashPrefix` |
| `agent_loop/tests/skills.test.ts` | Skill metadata in the prompt (body excluded), session header, three load errors |
| `agent_loop/tests/mcp.test.ts` | `createMcpTools` namespacing, execution outcomes, guardrail block, cleanup on failed discovery — with an injected fake bridge |
| `agent_loop/tests/subagents.test.ts` | Stateless child, prompt advertising, child session files, resume, error and abort children, per-subagent guardrails, stats isolation |
| `agent_loop/tests/workflow.test.ts` | `compileWorkflow`: levels, prompts, output, graph validation errors |
| `tui/tests/agent-config.test.ts` | `--agent`/`--resume` parsing, config validation, relative skill and playground resolution, permissions and legacy `requireApproval` |
| `tui/tests/session.test.ts` | `applyEvent`, parallel sub-agent blocks, `failRunningTools`, `loadTranscript` branch and child reload, aborted rollback |
| `tui/tests/markdown.test.ts` | `columnWidths` |
| `tui/tests/stats-panel.test.ts` | `compact` number formatting, `layout`, `barCells`, `contextCell` |
| `mcp/servers/knowledge-graph/tests/*.py` | MCP tool list and round trip, REST routes, store semantics, TypeScript source scan (needs Memgraph) |

## What has no test

- **`otto-backend/`, `otto-frontend/`, `runtime/`, `observability/`, `common/`, `observability_tool/`**: no test file and no `test` script.
- **`agents/`**: no automated test. Only the manual scripts in `tests/` and `examples/`, several of which cannot run (below).
- **`agents/workflow.ts`** (the workflow engine the pods use): exercised only by `examples/workflow-test.ts`, which calls `new Workflow(input)` with one argument where the constructor requires three. `agent_loop/tests/workflow.test.ts` tests the different module `agent_loop/patterns/workflow.ts`.
- **MCP client `connectMcpServer`** (`agent_loop/utils/mcp.ts`): never exercised; the test injects a fake bridge.
- **`PostgresStore`** (`agent_loop/utils/postgres.ts`): the DB test substitutes an in-memory store, so the real `pg` code is untested.
- **`ApprovalBridge`** and the React components in `tui/src/app.tsx` / `cli.tsx`: the TUI tests cover pure helpers and transcript assembly only.
- **Interactive model switching** through `/agents`, and `saveAgentModel` / `saveAgentEffort`.
- **Validation messages** of `validateModelConfig` and `validateGenerationSettings`.
- Untested by construction at the recorded commit: a config without `maxTokens` (every `tui/tests/agent-config.test.ts` case supplies `maxTokens: 2000`), which is exactly the behaviour the uncommitted TUI change alters.

## Manual scripts in `tests/` and `examples/`

`tests/` is not a suite: it holds live demo scripts for Stack A. Several call methods that no longer exist on `PiAgent` (`hasTool`, `addTool`, `getRegisteredTools`) or `require` deleted modules (`../runtime/tool-executor`, `../database/index`), and every one of them passes a `sessionMode` option that `PiAgentConfig` no longer declares. `tests/hello_world.py` is a print loop. The only fixture directory in the repository is `tests/fixtures/skills/list-files/` (a `SKILL.md` plus `scripts/ls.sh`), used by `tests/test-pi-agent.ts`; the `agent_loop` skill tests build their folders with `mkdtempSync` instead.

## Gotchas

- `mcp/servers/knowledge-graph/tests/conftest.py` calls `pytest.skip(..., allow_module_level=True)` when Memgraph is unreachable, so running pytest without it reports "all skipped", including `test_source_ts.py`, which needs no database.
- Tests that reach into SDK internals (`fetchWithTimeout`, `stream`) break silently if a dependency upgrade renames them (inferred).
- `tui/tests/*.test.ts` import `../src/markdown.js` and `../src/stats-panel.js` while the sources are `.tsx`; this resolves under `tsx`, not under plain `node --test`.
- Two `agent_loop` test files generate cases in a loop (`errors.test.ts` for openai and anthropic, `usage.test.ts` for four providers), so declaration counts understate executed tests.
- Tests set fake API keys in `process.env` and restore them in `t.after`; running files in one shared process would need care.

## Where to make changes

- **Add a test for a new `agent_loop` behaviour**: put it in `agent_loop/tests/<topic>.test.ts`, follow the existing pattern (mock the provider prototype method, write sessions to `mkdtempSync`), and note that there is no npm script or CI hook to run it.
- **Make the suites discoverable/runnable**: add a `scripts.test` entry to `agent_loop/package.json` and fix or delete the root `test` and `example:*` scripts in `package.json` and the stale ones in `tests/`.
- **Highest-value missing tests**: `connectMcpServer`, `PostgresStore`, `agents/workflow.ts` (port `examples/workflow-test.ts`), `ApprovalBridge`, and the untested `maxTokens`-optional path in `tui/src/agent-config.ts`.

## Open questions

- Whether the 14 `agent_loop` and 4 `tui` test files currently pass: they were read, not executed.
- Whether `tests/test-custom-tools.ts` and siblings ever passed against an earlier `PiAgent` API.
