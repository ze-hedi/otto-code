---
title: Architecture
sources:
  - package.json
  - tui/bin/meri-code.js
  - tui/src/cli.tsx
  - meri-code-web/src/main.tsx
  - mcp/servers/knowledge-graph/app/main.py
  - otto-backend/src/index.ts
  - runtime/src/server.ts
  - observability/src/server.ts
  - common/server.ts
  - common/config.ts
  - agents/pi-agent.ts
  - agent_loop/agent.ts
  - .gitignore
last_commit: c3b248b
---

# Architecture

**Summary:** Otto Code contains two code-disjoint agent stacks — `agents/` (built on the Pi coding agent SDK) and `agent_loop/` (a hand-written loop on the raw OpenAI and Anthropic clients) — plus a three-tier web product, one terminal UI and a standalone knowledge-graph viewer. This page is the map: which top-level directory does what, how they depend on each other, who owns which state, and which parts this wiki does not cover.
**Main code:** `agents/pi-agent.ts`, `agent_loop/agent.ts`, `tui/src/cli.tsx`, `meri-code-web/src/main.tsx`, `mcp/servers/knowledge-graph/app/main.py`, `otto-backend/src/index.ts`, `runtime/src/server.ts`, `observability/src/server.ts`, `common/server.ts`
**Parent:** [Otto Code wiki](entry.md)
**Related:** [Configuration](configuration.md), [Testing](testing.md), [Agents](agents/entry.md), [Agent loop](agent-loop/entry.md), [TUI](tui.md), [Agent team](agent-team.md), [meri-code-web](meri-code-web.md), [Knowledge graph](knowledge-graph.md), [Web App](otto-app/entry.md)

## Purpose

A reader needs this page to answer two questions before opening any other page: which of the two agent stacks am I looking at, and which directory must I change. The repository is one product (`otto-frontend` → `otto-backend` → pods → `agents/`), one isolated side project (`tui/` → `agent_loop/`), and one small service with two clients (the knowledge-graph server, read by the terminal agents over MCP and by the viewer over REST).

## Module map

| Directory | What it is | Entry point | Imports from other top-level dirs |
|---|---|---|---|
| `agents/` | Stack A: `PiAgent`, `RawPiAgent`, sub-agent and workflow patterns, MCP bridge, types (a library, no binary) | none | none |
| `agent_loop/` | Stack B: `Agent`, four provider adapters, tools, guardrails, skills, compaction, session stores, patterns + 3 CLI runners | `agent_loop/run_deepseek.ts`, `agent_loop/run_db.ts`, `agent_loop/run_workflow.ts` | none |
| `tui/` | Ink terminal UI (`meri-code`): several agents side by side, agent bar with a turn clock, transcript, approvals, the team board and `ask_user`, `/agents`, `/sessions`, `/stats`; also launches the graph viewer with `--webview` | `tui/bin/meri-code.js` → `tui/src/cli.tsx` | `agent_loop/` |
| `meri-code-web/` | Standalone Vite + React 19 SPA that draws one repository's knowledge graph; its own `package.json` and lockfile, no tests | `meri-code-web/src/main.tsx` | none (HTTP to the knowledge-graph server only) |
| `otto-backend/` | Express control plane on port 4000; owns MongoDB; creates pods | `otto-backend/src/index.ts` | `agents/`, `observability_tool/` |
| `otto-frontend/` | React + Vite SPA | `otto-frontend/src/main.tsx` | none (HTTP to `:4000` only) |
| `runtime/` | Per-project pod: chat, workflows, sub-agents, session files | `runtime/src/server.ts` | `agents/`, `common/` |
| `observability/` | Per-project eval pod: session titles, taxonomy, LLM judges | `observability/src/server.ts` | `observability_tool/`, `common/` |
| `observability_tool/` | Prompts and tools for the four eval agents; also runnable standalone (`observability_tool/run-taxonomy.ts`) | `observability_tool/run-taxonomy.ts` | `agents/` |
| `common/` | 3-file shared pod skeleton: `/healthz`, bearer gate, error handler, `/internal` client | library | none |
| `mcp/` | Standalone MCP servers (Python/TS), gateway and nginx. Only `mcp/servers/knowledge-graph/` is documented here; its `app/stdio.py` is the entry point agents start | `mcp/servers/*/Dockerfile`, `python -m app.stdio` | none |
| `skills/` | Two `SKILL.md` prompt folders used by `agents-cards/coding-agent.json` | n/a | none |
| `agents-cards/` | The terminal UI's agent cards, one per agent (`coding-agent`, `kg-creator`, `planner`, `wiki-agent`). A bare `meri-code` loads them all | n/a | none |
| root `models.json` | The model list and context windows the TUI reads | n/a | none |
| `tests/`, `examples/` | Manual scripts for Stack A; mostly unrunnable (see [Testing](testing.md)) | each script | `agents/` |
| `storage/`, `storage_postgre/` | Untracked local `mongod` and Postgres data directories, not source (`.gitignore`) | n/a | n/a |
| `memory/`, root `package.json` | Leftovers: a Qdrant compose file and scripts pointing at deleted files | n/a | n/a |

## Dependency graph

```text
tui/                -> agent_loop/                     (only consumer)
otto-backend/       -> agents/ , observability_tool/
runtime/            -> agents/ , common/
observability/      -> observability_tool/ , common/
observability_tool/ -> agents/
examples/ , tests/  -> agents/
otto-frontend/      -> nothing (HTTP to http://${OTTO_NODE_ADDR})
meri-code-web/      -> nothing (HTTP to the knowledge-graph server on :8100)
agents/ , agent_loop/ , common/ , mcp/servers/*  -> nothing internal
```

Confirmed by grepping import statements: no file outside `tui/` imports `agent_loop/`, and `agent_loop/` is not copied into any Docker image (`runtime/Dockerfile`, `observability/Dockerfile`, `otto-backend/Dockerfile` copy `agents/`, `common/` and `observability_tool/` only). `observability/` reaches `agents/` only indirectly through `observability_tool/`.

## Main flow

```text
Browser (otto-frontend)
  -> otto-backend/src/index.ts            routers: /projects, /agents, /workflows, /workflow-store, /dashboards, /benders, /internal
  -> services/pod-proxy.ts proxy()        ensures the pod exists, then streams the request
  -> services/orchestrator.ts start()     creates/scales Deployment otto-rt-<id> | otto-eval-<id>, waits for readiness
  -> runtime/src/server.ts | observability/src/server.ts   Express + common/server.ts bearer gate
  -> runtime/src/agents.ts buildAgent()   -> agents/raw-pi-agent.ts (Pi SDK)
  -> <WORKSPACE>/.otto-sessions/*.jsonl   written by the pod; read by the backend and the eval pod
```

```text
Terminal: meri-code  (tui/bin/meri-code.js -> tui/src/cli.tsx)
  -> one AgentSession per card             agents-cards/*.json, or --agent files
  -> agent_loop/agent.ts Agent             own provider clients in agent_loop/models/*
  -> agent_loop/utils/storage.ts           SessionLog: Disk JSONL or Db (Postgres)
  -> tui/src/app.tsx App                   Ink UI; one shared FileLocks, one approval queue,
                                           one question queue
Team:    each agent  -> <cwd>/.meri-code/dashboard/   plan, requirements, scratchpads
         planner     -> ask_user popup              tui/src/question-view.tsx
```

```text
Knowledge graph: meri-code --webview  (tui/src/cli.tsx)
  -> npx vite --open in meri-code-web/        OTTO_REPO = launch directory
  -> meri-code-web  --HTTP--> knowledge-graph server on :8100   REST /graphs/...
Terminal agents   --MCP-->    knowledge-graph server on :8100   /mcp/, /mcp-extractor/, /mcp-reader/
meri-code itself  --stdio-->  uv run python -m app.stdio all|extractor|reader   one process per agent
```

Details: [Web App](otto-app/entry.md) and [TUI](tui.md).

## State ownership

| State | Location | Written by | Read by |
|---|---|---|---|
| Chat sessions, Stack A | `<playground>/.otto-sessions/<agentId>-<sessionKey>.jsonl` | runtime pod (via `agents/pi-agent.ts`) | runtime, backend, eval pod |
| Sub-agent sessions, Stack A | `<playground>/.otto-sessions/sub-agents/<toolCallNodeId>.jsonl` | runtime pod | runtime |
| Workflow sessions | `<playground>/.otto-sessions/workflow-<workflowId>/` | runtime pod | backend (`routes/workflow-store.ts`) |
| Session→version map | `<playground>/.otto-sessions/meta.json` | runtime pod only (`runtime/src/session-meta.ts`) | backend |
| Error notes | `<playground>/.otto-sessions/.notes/<agentId>-<sessionKey>-notes.jsonl` | runtime pod **and** backend | `observability_tool/load-errors.ts`, eval pod |
| Eval sessions | `<WORKSPACE>/.otto-eval/` | eval pod (`process.chdir` in `observability/src/server.ts`) | eval pod |
| TUI sessions, Stack B | `<cwd>/.meri-code/sessions/<agent>-<uuid>.jsonl`, sub-agents in `sub-agents/<node-id>.jsonl` | TUI via `agent_loop/utils/storage.ts`, one file per agent | TUI (`/sessions`) |
| Team board, Stack B | `<cwd>/.meri-code/dashboard/`: `plan.json`, `requirements/`, `scratchpad/<agent>.json` | the agents' dashboard tools (`tui/src/dashboard-tool.ts`) | the same agents; nothing else reads it |
| Knowledge graphs | Memgraph behind `mcp/servers/knowledge-graph`, one `(:Graph {name, source_root, …})` node each | `upsert_class` / `finalize_graph` (MCP) and the REST routes | the graph server, the viewer, the terminal agents |
| Graph view state | browser `localStorage` key `meri-code-web:layout:<graph>` (`meri-code-web/src/kg/layout-store.ts`) | the viewer | the viewer |
| Stack B DB sessions | Postgres tables `agent_sessions`, `agent_session_entries`, `agent_subagent_sessions`, `agent_subagent_entries` | `agent_loop/utils/postgres.ts` | same |
| Control-plane data | MongoDB `otto_web`: `projects`, `agents`, `agent_versions`, `workflows`, `workflow_versions`, `session_titles`, `observability_agents`, `signals`, `signal_results` (`otto-backend/src/db/mongo.ts` and the route files) | `otto-backend` only | `otto-backend` |
| Dashboards | MongoDB `project_dashboard`, new client per request (`routes/dashboards.ts`) | backend | backend |
| Model lists | `models.json` (root, TUI only), `runtime/models.json` (pods, pi format), `otto-frontend/src/models.ts` (SPA) | hand-maintained | see left |
| Workflow/eval run state | process globals in `runtime/src/workflow-routes.ts` and `observability/src/routes.ts` | pods | pods; lost on restart |

Two writers share `.otto-sessions`: the backend appends and deletes note files while the runtime pod also writes them (`runtime/KNOWN_ISSUES.md` records the "one writer per file" rule).

## Configuration precedence

Highest wins, per layer:

- **Stack B / TUI:** saved session (resume) → `--agent` JSON → environment (`OTTO_MODEL`) → built-in default. Each agent resolves its own settings; the shared parts (file locks, approval queue, working directory) come from the process. Within `agent_loop`, per-setting precedence on resume is `LoadOptions` → last `settings` row → session header; `model`, `generation` and `systemPrompt` come only from the session. See [Invariants, failures and precedence](agent-loop/invariants-and-failures.md).
- **Web stack:** `otto-runtime-secrets` (pod env) → orchestrator defaults (`otto-backend/src/services/orchestrator.ts`) → backend process env (`routes/runtime.ts`) → hardcoded fallbacks. The SPA's backend address is `OTTO_NODE_ADDR` baked at build time (`otto-frontend/vite.config.ts`), default `localhost:4000`. The graph viewer bakes `OTTO_REPO` and `KG_URL` into its bundle (`meri-code-web/vite.config.ts`).
- Full table: [Configuration](configuration.md).

## Invariants

- `agent_loop/` and `agents/` share no types, no code and no session format; a change in one cannot affect the other.
- Pods never talk to MongoDB. Every read or write goes through `otto-backend/src/routes/internal.ts` guarded by a single shared bearer token with no project scoping.
- Every proxied request goes through `orchestrator.start()` first, so a pod is guaranteed to exist before forwarding — and a plain GET can create and scale one.
- The backend and the pods must expose the **same** path for a forwarded route: `pod-proxy.ts` builds the pod path as prefix + `req.url`, and the routers are mounted with `mergeParams: true`.
- `agents/pi-agent.ts` is the single producer of session filenames; every parser of those names lives elsewhere (backend routes, runtime routes, eval routes, `observability_tool/load-errors.ts`).
- Only one agent changes the team board at a time: each dashboard tool call reads, mutates and writes its JSON file synchronously and renames it into place, so two agents never interleave, and a crash never leaves half a file.
- The TUI shares one `FileLocks` table across agents. Each `read`, `write` or `edit` holds its path until that tool call finishes. `bash` bypasses the table.

## Gotchas

- Three copies of the agent routes exist — `otto-backend/src/routes/agents.ts`, `runtime/src/routes.ts`, `observability/src/routes.ts` (the last two carry the comment "Copied from otto-backend/src/routes/agents.ts"). They already diverge; a fix must be applied to each.
- Two workflow engines (`agents/workflow.ts` and `agent_loop/patterns/workflow.ts`), two sub-agent implementations (`agents/sub-agent-pattern.ts` vs `agent_loop/patterns/subagents.ts`), and two near-identical workflow managers (`runtime/src/workflow-manager.ts`, `otto-backend/src/services/workflow-manager.ts`).
- Three places list model metadata (`models.json`, `runtime/models.json`, `otto-frontend/src/models.ts`).
- The knowledge-graph viewer exists twice: `meri-code-web/src/kg/*` and `meri-code-web/src/components/Kg*` are byte-identical copies of the same files in `otto-frontend/src/`, and `KnowledgeGraphPage.tsx` is a fork. They differ in where they get their data: the standalone viewer calls the graph server directly, while `otto-frontend` calls `otto-backend`, whose `routes/knowledge-graphs.ts` is never mounted — so the standalone viewer is the one with a live backend.
- `otto-backend` will not compile without `observability_tool/`.
- `storage/`, `storage.bak.*` and `storage.snapshot-*` are local database directories; exclude them from searches.
- `memory/`, `mem0_*.db`, `memory.db`, `QDRANT_URL` in `.env` and the `better-sqlite3`/`ollama`/`@qdrant/js-client-rest` entries in root `package.json` are leftovers of a removed memory layer; no source file references them.
- `specs/` describes features that do not exist in code (e.g. a `ClaudeAgent` class), and root `package.json`'s `main`, `test` and `example:*` scripts point at files that were deleted.

## Coverage map

| Area | Status | Page |
|---|---|---|
| `agent_loop/` (loop, providers, tools, skills, MCP, sessions, compaction, patterns, invariants) | Documented | [Agent loop](agent-loop/entry.md) |
| `agents/` (PiAgent, RawPiAgent, sub-agents, workflow, event handling, MCP bridge, config) | Documented | [Agents](agents/entry.md) |
| `tui/` and `agents-cards/` | Documented | [TUI](tui.md), [TUI rendering](tui-rendering.md), [Agent team](agent-team.md) |
| `meri-code-web/` | Documented | [meri-code-web](meri-code-web.md) |
| `mcp/servers/knowledge-graph/` | Partially documented (REST and MCP surface, stdio entry point, `source_root`, `find_graph`, register scripts) | [Knowledge graph](knowledge-graph.md) |
| `otto-backend/`, `otto-frontend/` | Documented | [Web App](otto-app/entry.md) |
| `runtime/`, `observability/`, `common/` | Partially documented (routes, env, failure paths); no per-route reference | [Pod servers](otto-app/pods.md) |
| `observability_tool/` | Partially documented (eval-agent prompts, signal runs) | [Pod servers](otto-app/pods.md), [Backend routes](otto-app/backend-routes.md) |
| The other `mcp/servers/*`, gateway and nginx | Not documented | — |
| `skills/` | Documented as a format (read by `agent_loop/utils/skills.ts` and the TUI config) | [Skills and MCP](agent-loop/skills-and-mcp.md) |
| `examples/`, `tests/` scripts | Summarized only in [Testing](testing.md) | — |
| `slack-clone/`, `specs/`, `docs/`, `documentation/` | Not documented; not part of the product | — |

When a question leaves this map, search the code directly: the fastest entry points are the module table above and [Testing](testing.md) for runnable checks.

## Where to make changes

- **Terminal agent behaviour** (tools, approval, compaction, prompts): `agent_loop/` only; nothing else imports it.
- **The TUI's agent team** (which agents exist, their tools, the board, `ask_user`): `agents-cards/`, `tui/src/dashboard-tool.ts`, `tui/src/question-tool.ts`, `tui/src/question-view.tsx` — see [Agent team](agent-team.md).
- **Web agent behaviour**: `agents/` (shared by both pods and the backend) plus `runtime/src/agents.ts` **and** `runtime/src/workflow-manager.ts`, which build the agent config twice.
- **A new REST route**: `otto-backend/src/routes/*`, with the pod handler in `runtime/src/routes.ts` or `workflow-routes.ts`, and, if Mongo is involved, an `/internal` route plus a client in `common/control-plane.ts`. Recipes: [Contracts and recipes](otto-app/contracts-and-recipes.md).
- **Pod image or environment**: `otto-backend/src/services/orchestrator.ts` (`deploymentSpec`) and `routes/runtime.ts` overrides, then the Dockerfiles. Existing Deployments are not patched.
- **Session filename scheme**: `agents/pi-agent.ts` plus the five parsers listed under Invariants.
- **Model lists**: `models.json` (TUI), `runtime/models.json` (pods), `otto-frontend/src/models.ts` (SPA).
- **The knowledge-graph viewer**: `meri-code-web/src/KnowledgeGraphPage.tsx`; remember the copy in `otto-frontend/src/` when the change is visual or belongs to the graph model, and the launcher in `tui/src/cli.tsx` for how it is started.
- **The knowledge-graph service**: `mcp/servers/knowledge-graph/app/` for routes, tools and store; the configs written for agents come from `agent/register.py`.

## Relevant tests

No test exercises cross-module wiring: there is no test for `otto-backend`, the pods, `common/`, the frontend or `meri-code-web/`, and `agents/` is covered only by manual scripts. `agent_loop/` and `tui/` each have a `node:test` suite, and the knowledge-graph server has a `pytest` suite. See [Testing](testing.md).

## Open questions

- Whether the `dashboards` database or the untracked `storage/` directory belongs to a specific deployment is not recorded in the repository.
- `runtime/KNOWN_ISSUES.md` names `172.20.0.1:4000` as the control-plane address while the code default is `http://172.18.0.1:4000`; which one matches a real cluster could not be confirmed from code.
