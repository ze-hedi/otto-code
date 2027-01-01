---
title: Otto Code
sources:
  - agents/
  - agent_loop/
  - tui/
  - agents-cards/
  - meri-code-web/
  - mcp/servers/knowledge-graph/
  - otto-backend/
  - otto-frontend/
  - runtime/
  - observability/
  - common/
  - observability_tool/
last_commit: bbfaf37
last_updated: 2027-01-01
uncommitted:
  - tui/README.md, tui/ROADMAP.md, tui/src/{app,cli,agent-session,agent-bar,sessions-panel}.ts(x),
    tui/tests/{agent-session,sessions-panel}.test.ts — work on several live sessions per agent
    (sessionLabel, label, slot) and a cache of MCP connections in cli.tsx
  - tui/tests/multi-session.test.ts (untracked)
  - tui/__probe_*.ts(x), tui/__old_*.tsx (untracked scratch files)
  - .otto-plans/ (untracked notes, read by nothing)
not_documented:
  - mcp/servers/{arxiv,gmail,project-dashboard,semantic-scholar,task-manager,tavily}/**
  - mcp/gateway/**, mcp/nginx/**
  - examples/**
  - tests/**
  - slack-clone/**
  - specs/**
  - storage/**, storage_postgre/** (local database data)
  - node_modules/**, otto-frontend/dist/**, meri-code-web/dist/**
---

# Otto Code wiki

**Commit:** bbfaf37
**Last updated:** 2027-01-01

## Overview

Otto Code is an agentic platform for running coding agents from a terminal or a browser. It holds **two independent agent implementations** — `agents/`, built on the Pi coding agent SDK, and `agent_loop/`, written from scratch on the raw OpenAI and Anthropic clients — plus an Ink terminal UI that drives the second (called `meri-code`: it runs several agents side by side, and they share a board of plans and notes), and a web product (Express control plane, React SPA, one Kubernetes pod per project) that runs the first.

Alongside them sits a small service and its viewer: the **knowledge-graph server** in `mcp/servers/knowledge-graph/` stores a map of a codebase's classes in Memgraph and serves it over REST for the standalone `meri-code-web/` page and — over stdin/stdout, one process per agent — over MCP for the terminal agents. `meri-code --webview` launches the viewer.

`meri-code` starts its agents from the cards in `agents-cards/`: a bare run loads all four, including a **planner** that writes no code but asks the user questions in a popup and keeps a shared plan, requirements pages and per-agent scratchpads in `.meri-code/dashboard/` for the other agents to read.

The two agent stacks share no code, no types and no session format. `agent_loop/` is imported only by `tui/`; the web product runs entirely on `agents/`. Anything that assumes one agent implementation, one workflow engine or one session store will be wrong — see [Architecture](architecture.md) for the inventory of duplicates, which now includes the graph viewer that exists in both `meri-code-web/` and `otto-frontend/`.

Everything here was verified against the code at commit `bbfaf37`. The working tree also carries uncommitted work in progress in `tui/`: several live sessions per agent (`sessionLabel`, `label`, `slot`) and a cache of MCP connections in `cli.tsx`, with an untracked `tui/tests/multi-session.test.ts`. The pages that describe it say it comes from the working tree, not from that commit.

## Main flow

1. A user starts the terminal UI: `tui/bin/meri-code.js` loads `tui/src/cli.tsx`, which parses `--agent` / `--webview`, loads one card per agent from `agents-cards/` (or from the `--agent` files), resolves each model, and builds one [agent session](tui.md) per card, each wrapping an `AgentRuntime` from `agent_loop/`.
2. `AgentRuntime.chat()` opens a checkpoint in the session log, then calls `Agent.stream()` ([Core loop](agent-loop/core-loop.md)).
3. `Agent` talks to a provider adapter in `agent_loop/models/`, retrying retryable failures and recording every node to the session ([Providers](agent-loop/providers.md), [Sessions and storage](agent-loop/sessions-and-storage.md)).
4. Tool calls are validated, passed through `Guardrails` for approval, executed (`read`/`write`/`edit`/`bash`, sub-agents, MCP tools) and optionally withheld from the model; `read`, `write` and `edit` first claim the file in a lock table shared by all the agents in the process ([Tools and permissions](agent-loop/tools-and-permissions.md), [Skills and MCP](agent-loop/skills-and-mcp.md), [Patterns](agent-loop/patterns.md)).
5. Near the context limit the loop replaces older messages with a summary checkpoint, and `SessionMetrics` feeds the TUI's stats panel ([Compaction and stats](agent-loop/compaction-and-stats.md)).
6. The planner agent asks the user its questions through `ask_user`, which blocks its turn until the popup is answered, then writes requirements pages and ordered goals to the shared board under `.meri-code/dashboard/`; the other agents read that board through their own subset of the dashboard tools ([Agent team](agent-team.md)).
7. An agent that wields the `knowledge_graph` MCP tools starts its own knowledge-graph server over stdio, calls `find_graph` or `open_graph` with a repository path, then reads or writes a graph in Memgraph ([Knowledge graph](knowledge-graph.md)).
8. `meri-code --webview` starts the `meri-code-web/` page instead of the terminal UI; the page asks the graph server for the graph of the directory it was launched in and draws it ([meri-code-web](meri-code-web.md)).
9. In the web product, the browser calls the Express backend, which ensures the project's pod exists and proxies the request to it ([Backend](otto-app/backend.md), [Backend routes](otto-app/backend-routes.md)).
10. The `runtime` pod builds a `RawPiAgent` from `agents/` and streams its events back over SSE; the `observability` pod runs eval jobs over the same session files ([Pod servers](otto-app/pods.md)). Durable metadata lives in MongoDB behind the backend, and the pods reach it only through the bearer-guarded `/internal` routes ([Contracts and recipes](otto-app/contracts-and-recipes.md)).

## Summary

| Page | What it covers | Read it when |
|---|---|---|
| [Architecture](architecture.md) | Module map, dependency graph, entry points, state ownership, coverage map | Before opening any other page; when you need to know which directory owns a behaviour |
| [Configuration](configuration.md) | Every setting, its default, where it is read, and precedence; the four agent cards in `agents-cards/` | When a value is not what you expected, or you are adding a variable or config field |
| [Testing](testing.md) | Test inventory, how to run each suite, what has no test, stale scripts | Before changing anything, and when you need a signal that a change works |
| [Glossary](glossary.md) | Repository terms and where each is defined | When a symbol or domain word in another page is unfamiliar |
| [TUI](tui.md) | `meri-code` startup and flags, running several agents side by side, the agent bar and turn clock, saved sessions, slash commands, approvals, `/agents`, `/stats`, the agent card schema | When changing the terminal UI, its commands, or its agent config file |
| [Agent team](agent-team.md) | The planner, `agents-cards/`, the shared dashboard tools (`scratchpad_*`, `requirements_*`, `plan_*`), the `ask_user` popup, switching agents mid-turn | When adding an agent or a team tool, or when the planner's board or the question popup misbehaves |
| [TUI rendering](tui-rendering.md) | Events to transcript blocks, code previews, syntax highlighting, markdown, the banner, typing performance | When changing how a turn looks, or when a long conversation feels slow |
| [meri-code-web](meri-code-web.md) | The standalone knowledge-graph viewer: how `--webview` starts it, how it picks a graph, its layout and saved state | When changing the graph viewer, or when `--webview` misbehaves |
| [Knowledge graph](knowledge-graph.md) | The Memgraph graph service: REST routes, three MCP tool sets served over HTTP or stdio, `source_root`, `find_graph`, register scripts | When an agent's graph tool fails, or you add a route, tool or graph binding |
| [Agents](agents/entry.md) | The Pi-SDK stack: `PiAgent`, `RawPiAgent`, sub-agents, workflows, events, MCP bridge, config types | When touching what the web app and pods run |
| [Agent loop](agent-loop/entry.md) | The from-scratch loop: providers, tools, permissions, skills, MCP, sessions, compaction, patterns | When touching what the terminal UI runs |
| [Invariants, failures and precedence](agent-loop/invariants-and-failures.md) | Session-file invariants, retry/abort/validation failure paths, resume precedence | Before changing `agent_loop/` internals or debugging a resumed session |
| [Web App](otto-app/entry.md) | The control plane, the React frontend, the pod servers | When changing anything in the browser product |
| [Pod servers](otto-app/pods.md) | `runtime`, `observability` and the shared `common/` skeleton: routes, env, data flow | When a pod misbehaves or you add a pod route |
| [Contracts and recipes](otto-app/contracts-and-recipes.md) | Proxy, orchestrator and `/internal` contracts, error statuses, task→file recipes | Before changing a route, the proxy, pod orchestration or the session filename scheme |

## Where to start

- To understand how the pieces fit together, read [Architecture](architecture.md).
- To change the terminal agent (tools, approval, compaction, prompts), read [Agent loop](agent-loop/entry.md) and [Invariants, failures and precedence](agent-loop/invariants-and-failures.md).
- To change the terminal UI itself — flags, several agents, the agent bar, `/sessions`, `/agents` — read [TUI](tui.md); for how a turn is drawn, [TUI rendering](tui-rendering.md).
- To add an agent to the team, or change what the planner and its board do, read [Agent team](agent-team.md).
- To build an agent that writes or reads a knowledge graph, read [Knowledge graph](knowledge-graph.md), then [Configuration](configuration.md) for the `mcpServers` field.
- To change what the web app runs, read [Agents](agents/entry.md), then [Pod servers](otto-app/pods.md).
- To add or change an API route, read [Contracts and recipes](otto-app/contracts-and-recipes.md) first — the pod path, the backend forward and the `/internal` callback must change together.
- To run or add tests, read [Testing](testing.md).
