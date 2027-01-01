---
title: Agent loop
sources:
  - agent_loop/**
last_commit: fb79230
---

# Agent loop

**Parent:** [Entry](../entry.md)

## Overview

`agent_loop/` is a second, self-contained agent loop. Unlike [Agents](../agents/entry.md), it does not use the Pi coding agent SDK: it talks to provider APIs directly (Anthropic, OpenAI, DeepSeek, OpenRouter), owns its own tool set, permission checks, session files and compaction. It is a separate npm package (`agent_loop/package.json`) whose only consumer in the repository is the [TUI](../tui.md).

The loop has two layers. `Agent` makes one provider request at a time and handles retries and tool execution. `AgentRuntime` owns the conversation: history, summary, message snapshot, metrics, and the round-by-round loop.

## Main flow

1. `new Agent(settings)` validates settings, builds the `Compactor`, the provider adapter, the sub-agent tools and the assembled system prompt, then opens the session log ([Core loop](core-loop.md), [Sessions and storage](sessions-and-storage.md)).
2. `AgentRuntime.chat()` takes a checkpoint, emits `agent_start`, and calls `Agent.stream()` ([Core loop](core-loop.md)).
3. The provider adapter streams text, thinking and tool calls, normalising token usage ([Providers](providers.md)).
4. Retryable provider failures are retried with backoff before any output has been yielded; the exchange is recorded node by node ([Core loop](core-loop.md), [Invariants, failures and precedence](invariants-and-failures.md)).
5. Tool calls are batched (parallel tools together, everything else as a barrier), validated, passed through `Guardrails`, executed and optionally withheld ([Tools and permissions](tools-and-permissions.md)).
6. Sub-agent tools start a child agent with its own session; workflows compile a graph of agents ([Patterns](patterns.md)). MCP servers and skill folders extend the tool set ([Skills and MCP](skills-and-mcp.md)).
7. When the context crosses the threshold, the loop compacts the history into a summary checkpoint, and `SessionMetrics` accumulates the numbers the UI shows ([Compaction and stats](compaction-and-stats.md)).

```text
AgentRuntime.chat()                      utils/runtime.ts
  -> Agent.stream()                      agent.ts
       -> provider adapter (models/*)     e.g. OpenAIModel.stream
       -> retry wrapper + session log
  -> tool batches -> Guardrails -> tools (read/write/edit/bash, sub-agents, MCP)
  -> Agent.continueWithTools()           next provider request
  -> Compactor.compact()                 when the context is nearly full
  -> SessionMetrics.record()             for every event
```

## Summary

| Page | What it covers | Read it when |
|---|---|---|
| [Core loop](core-loop.md) | `Agent`, `AgentRuntime`, events, retries, cancellation, message snapshots | When changing the round loop or an event |
| [Providers](providers.md) | The four model adapters, streaming tool calls, usage normalisation | When adding a provider or changing a request parameter |
| [Tools and permissions](tools-and-permissions.md) | `read`/`write`/`edit`/`bash`, the approval flow, bash rules, file locks | When changing what the agent may do or who is asked |
| [Skills and MCP](skills-and-mcp.md) | Skill folders injected into the prompt and MCP servers turned into tools | When adding capabilities the loop does not ship with |
| [Sessions and storage](sessions-and-storage.md) | The JSONL session tree, Postgres storage, resume, `AgentSettings` | When changing persistence or debugging a resumed session |
| [Compaction and stats](compaction-and-stats.md) | Automatic and manual summarisation, metrics and the context meter | When context handling or the stats panel is wrong |
| [Patterns](patterns.md) | Sub-agent tools and the compiled workflow pipeline | When building multi-agent behaviour on this loop |
| [Invariants, failures and precedence](invariants-and-failures.md) | Session invariants, error handling, what the caller receives, resume precedence, state ownership | Before changing loop internals, or when a failure path is unclear |

## Where to start

- To understand a single turn end to end, read [Core loop](core-loop.md).
- To change safety or tool behaviour, read [Tools and permissions](tools-and-permissions.md).
- To change persistence, read [Sessions and storage](sessions-and-storage.md) together with [Invariants, failures and precedence](invariants-and-failures.md).

## Demo scripts

Three scripts at the top of `agent_loop/` drive the loop outside the TUI. Neither `agent_loop/package.json` nor the root `package.json` defines a script for them, so they are run directly with a TypeScript runner such as `tsx` (inferred from the top-level `await` and `.js` import specifiers).

- `agent_loop/run_deepseek.ts` — an interactive coding agent (one long-lived `AgentRuntime`, the four coding tools, MCP tools from `OTTO_MCP_SERVERS`, a disk session, console event printing).
- `agent_loop/run_db.ts` — the same shape but with `Storage.Db`; connects to `DATABASE_URL` and resumes with `AgentRuntime.loadDbSession`.
- `agent_loop/run_workflow.ts` — a four-agent demo of the [workflow pattern](patterns.md).

All three need `DEEPSEEK_API_KEY`. The repo-root `.env` is loaded as a side effect of importing `agent_loop/models/model.ts` (`import "dotenv/config"`).

## Gotchas

- Two agent loops coexist. `runtime/` and `otto-backend/` use `agents/` (Pi SDK); `tui/` uses only `agent_loop/`. Nothing imports both.
- `agent_loop/` has no model catalogue: any `provider/model` string is accepted, and the list in `models.json` is read only by the TUI.
- `agent_loop/` is not copied into any Docker image, so nothing in the web product can reach it.
- Tools, `guardrails` and `skills` are not restored from a session on resume; the caller must re-supply them (see [Invariants, failures and precedence](invariants-and-failures.md)).

## Relevant tests

14 `node:test` files live in `agent_loop/tests/`, but `agent_loop/package.json` defines no `test` script and no CI step runs them. Run them from the repository root with `node --import tsx --test agent_loop/tests/*.test.ts` (inferred: the imports and dependencies resolve from the root `node_modules`). Each page above lists the test files that cover it; see [Testing](../testing.md) for the full inventory and gaps.
