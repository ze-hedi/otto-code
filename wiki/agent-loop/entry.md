---
title: Agent loop
sources:
  - agent_loop/**
---

# Agent loop

`agent_loop/` is a second, self-contained agent loop. Unlike the [Agents](../agents/entry.md) folder, it does not use the Pi coding agent SDK: it talks to provider APIs directly (Anthropic, OpenAI, DeepSeek, OpenRouter), owns its own tool set, permission checks, session files and compaction. It is a separate npm package (`agent_loop/package.json`) whose only consumer in the repository is the [TUI](../tui.md).

The loop is split in two layers. `Agent` makes one provider request at a time and handles retries and tool execution. `AgentRuntime` owns the conversation: history, summary, message snapshot, metrics, and the round-by-round loop.

## Parts

- [Core loop](core-loop.md) — `Agent`, `AgentRuntime`, events, retries, cancellation, message snapshots.
- [Providers](providers.md) — the four model adapters, streaming tool calls and token-usage normalisation.
- [Tools and permissions](tools-and-permissions.md) — `read`/`write`/`edit`/`bash`, the approval flow, bash rules and file locks.
- [Skills and MCP](skills-and-mcp.md) — skill folders injected into the prompt, and MCP servers turned into tools.
- [Sessions and storage](sessions-and-storage.md) — the JSONL session tree, Postgres storage, resume, and the `AgentSettings` type.
- [Compaction and stats](compaction-and-stats.md) — automatic and manual summarisation, and the session metrics and context meter.
- [Patterns](patterns.md) — sub-agent tools and the compiled workflow pipeline.

## How the parts connect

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

## Demo scripts

Three scripts at the top of `agent_loop/` drive the loop outside the TUI. Neither `agent_loop/package.json` nor the root `package.json` defines a script for them, so they are run directly with a TypeScript runner such as `tsx` (inferred from the top-level `await` and `.js` import specifiers).

- `agent_loop/run_deepseek.ts` — an interactive coding agent (one long-lived `AgentRuntime`, the four coding tools, MCP tools from `OTTO_MCP_SERVERS`, a disk session, console event printing).
- `agent_loop/run_db.ts` — the same shape but with `Storage.Db`; connects to `DATABASE_URL` and resumes with `AgentRuntime.loadDbSession`.
- `agent_loop/run_workflow.ts` — a four-agent demo of the [workflow pattern](patterns.md).

All three need `DEEPSEEK_API_KEY`. The repo-root `.env` is loaded as a side effect of importing `agent_loop/models/model.ts` (`import "dotenv/config"`).

## Gotchas

- Two agent loops coexist. `runtime/` and `otto-backend/` still use `agents/` (Pi SDK); `tui/` uses only `agent_loop/`. Nothing imports both.
- `agent_loop/` has no model catalogue: any `provider/model` string is accepted, and the list in `models.json` is read only by the TUI.
