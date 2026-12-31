---
title: Otto Code
sources:
  - agents/
  - agent_loop/
  - tui/
  - otto-backend/
  - otto-frontend/
  - runtime/
  - observability/
  - common/
  - observability_tool/
last_commit: 9c6b0e2
last_updated: 2026-12-31
uncommitted:
  - coding-agent.json
  - tui/README.md
  - tui/src/agent-config.ts
  - tui/src/cli.tsx
  - wiki-agent.json (untracked)
not_documented:
  - mcp/**
  - examples/**
  - tests/**
  - slack-clone/**
  - specs/**
  - storage/**, storage_postgre/** (local database data)
  - node_modules/**, otto-frontend/dist/**
---

# Otto Code wiki

**Commit:** 9c6b0e2
**Last updated:** 2026-12-31

## Overview

Otto Code is an agentic platform for running coding agents from a terminal or a browser. It holds **two independent agent implementations** — `agents/`, built on the Pi coding agent SDK, and `agent_loop/`, written from scratch on the raw OpenAI and Anthropic clients — plus an Ink terminal UI that drives the second, and a web product (Express control plane, React SPA, one Kubernetes pod per project) that runs the first.

The two stacks share no code, no types and no session format. `agent_loop/` is imported only by `tui/`; the web product runs entirely on `agents/`. Anything that assumes one agent implementation, one workflow engine or one session store will be wrong — see [Architecture](architecture.md) for the inventory of duplicates.

Everything here was verified against the code at commit `9c6b0e2`. The working tree also carries uncommitted edits to `tui/src/agent-config.ts` and `tui/src/cli.tsx` (making `maxTokens` optional) plus a new untracked `wiki-agent.json`; those are described as "working tree" wherever they matter, and the committed behaviour is stated alongside.

## Main flow

1. A user starts the terminal UI: `tui/bin/otto.js` loads `tui/src/cli.tsx`, which parses `--agent` / `--resume`, resolves the model, and builds an `AgentRuntime` from `agent_loop/` ([TUI](tui.md)).
2. `AgentRuntime.chat()` opens a checkpoint in the session log, then calls `Agent.stream()` ([Core loop](agent-loop/core-loop.md)).
3. `Agent` talks to a provider adapter in `agent_loop/models/`, retrying retryable failures and recording every node to the session ([Providers](agent-loop/providers.md), [Sessions and storage](agent-loop/sessions-and-storage.md)).
4. Tool calls are validated, passed through `Guardrails` for approval, executed (`read`/`write`/`edit`/`bash`, sub-agents, MCP tools) and optionally withheld from the model ([Tools and permissions](agent-loop/tools-and-permissions.md), [Skills and MCP](agent-loop/skills-and-mcp.md), [Patterns](agent-loop/patterns.md)).
5. Near the context limit the loop replaces older messages with a summary checkpoint, and `SessionMetrics` feeds the TUI's stats panel ([Compaction and stats](agent-loop/compaction-and-stats.md)).
6. In the web product, the browser calls the Express backend, which ensures the project's pod exists and proxies the request to it ([Backend](otto-app/backend.md), [Backend routes](otto-app/backend-routes.md)).
7. The `runtime` pod builds a `RawPiAgent` from `agents/` and streams its events back over SSE; the `observability` pod runs eval jobs over the same session files ([Pod servers](otto-app/pods.md)).
8. Durable metadata lives in MongoDB behind the backend, and the pods reach it only through the bearer-guarded `/internal` routes ([Contracts and recipes](otto-app/contracts-and-recipes.md)).

## Summary

| Page | What it covers | Read it when |
|---|---|---|
| [Architecture](architecture.md) | Module map, dependency graph, entry points, state ownership, coverage map | Before opening any other page; when you need to know which directory owns a behaviour |
| [Configuration](configuration.md) | Every setting, its default, where it is read, and precedence | When a value is not what you expected, or you are adding a variable or config field |
| [Testing](testing.md) | Test inventory, how to run each suite, what has no test, stale scripts | Before changing anything, and when you need a signal that a change works |
| [Glossary](glossary.md) | Repository terms and where each is defined | When a symbol or domain word in another page is unfamiliar |
| [Agents](agents/entry.md) | The Pi-SDK stack: `PiAgent`, `RawPiAgent`, sub-agents, workflows, events, MCP bridge, config types | When touching what the web app and pods run |
| [Agent loop](agent-loop/entry.md) | The from-scratch loop: providers, tools, permissions, skills, MCP, sessions, compaction, patterns | When touching what the terminal UI runs |
| [Invariants, failures and precedence](agent-loop/invariants-and-failures.md) | Session-file invariants, retry/abort/validation failure paths, resume precedence | Before changing `agent_loop/` internals or debugging a resumed session |
| [TUI](tui.md) | Startup and config, transcript rendering, approvals, `/agents` and `/stats` | When changing the terminal UI or its agent config file |
| [Web App](otto-app/entry.md) | The control plane, the React frontend, the pod servers | When changing anything in the browser product |
| [Pod servers](otto-app/pods.md) | `runtime`, `observability` and the shared `common/` skeleton: routes, env, data flow | When a pod misbehaves or you add a pod route |
| [Contracts and recipes](otto-app/contracts-and-recipes.md) | Proxy, orchestrator and `/internal` contracts, error statuses, task→file recipes | Before changing a route, the proxy, pod orchestration or the session filename scheme |

## Where to start

- To understand how the pieces fit together, read [Architecture](architecture.md).
- To change the terminal agent (tools, approval, compaction, prompts), read [Agent loop](agent-loop/entry.md) and [Invariants, failures and precedence](agent-loop/invariants-and-failures.md).
- To change what the web app runs, read [Agents](agents/entry.md), then [Pod servers](otto-app/pods.md).
- To add or change an API route, read [Contracts and recipes](otto-app/contracts-and-recipes.md) first — the pod path, the backend forward and the `/internal` callback must change together.
- To run or add tests, read [Testing](testing.md).
