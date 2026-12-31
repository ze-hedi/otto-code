---
title: Configuration
sources:
  - .env
  - coding-agent.json
  - models.json
  - otto-backend/src/env.ts
  - otto-backend/src/routes/runtime.ts
  - otto-frontend/vite.config.ts
  - agent_loop/models/model.ts
  - tui/src/agent-config.ts
last_commit: 9c6b0e2
uncommitted:
  - tui/src/agent-config.ts (maxTokens optional)
  - tui/src/cli.tsx (maxTokens fallback)
---

# Configuration

**Summary:** Configuration is spread over a few files and environment variables, and each part of the platform reads a different subset. This page is the map: which file or variable controls what, with the precedence that applies when more than one source sets the same thing.
**Main code:** `.env`, `coding-agent.json`, `models.json`, `otto-backend/src/env.ts`, `otto-backend/src/routes/runtime.ts`, `otto-frontend/vite.config.ts`, `agent_loop/models/model.ts`, `tui/src/agent-config.ts`
**Parent:** [Otto Code wiki](entry.md)
**Related:** [TUI](tui.md), [Agent loop](agent-loop/entry.md), [Backend](otto-app/backend.md), [Frontend](otto-app/frontend.md)

## Purpose

Configuration is spread over a few files and environment variables, and each part of the platform reads a different subset. This page is a map: it says which file or variable controls what, and links to the page that explains the effect.

## Where settings live

| What you want to change | File or variable | Details |
|---|---|---|
| Provider API keys | repo-root `.env` | `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY` |
| The agent the TUI runs | `coding-agent.json` | Model, prompt, tools, permissions, skills, sub-agents — see [TUI](tui.md) |
| The models offered in the TUI and their context windows | `models.json` | Array of `{ provider, name, context_window? }`, read from the repository root |
| The skills the agent may read | folders listed in `skills` | `skills/frontend`, `skills/web-design` in this repository — see [Skills and MCP](agent-loop/skills-and-mcp.md) |
| Agent-loop behaviour (retries, timeout, compaction, storage) | `AgentSettings` in code | See [Sessions and storage](agent-loop/sessions-and-storage.md) and [Compaction and stats](agent-loop/compaction-and-stats.md) |
| Web app backend | process environment | See the table below |
| Which backend the browser calls | `OTTO_NODE_ADDR` | Read by Vite at build time, default `localhost:4000` |
| Where agents and workflows run | Kubernetes objects in the `otto` namespace | Image, secret and playground root — see [Backend](otto-app/backend.md) |

## How the files are loaded

- The repo-root `.env` is loaded twice, by different mechanisms: `agent_loop/models/model.ts` does `import "dotenv/config"`, and `otto-backend/src/env.ts` calls `dotenv.config` with an explicit path one directory above `otto-backend/`, imported first by `src/index.ts` so it runs before any module reads `process.env`.
- `otto-frontend/vite.config.ts` uses `loadEnv(mode, '..', '')` to read the repo-root `.env` and injects `process.env.OTTO_NODE_ADDR` into the bundle with `define`. There is no dev proxy.
- An `agent_loop` provider adapter reads its API key in its constructor and throws `<NAME> is missing` if the variable is blank, so a missing key fails when the agent is built, not at the first request.
- The TUI resolves `skills` and each sub-agent's `playground` relative to the JSON file, while `models.json` is resolved relative to the TUI source directory (the repository root).

## Web app environment

| Variable | Default | Read at | Effect |
|---|---|---|---|
| `PORT` | `4000` | `otto-backend/src/index.ts` | Backend HTTP port |
| `MONGO_URI` | — | `otto-backend/src/index.ts` | Control-plane MongoDB connection (database `otto_web`) |
| `PROJECT_ID` | none (throws at import) | `common/config.ts` | Project a pod serves; injected by the orchestrator |
| `WORKSPACE` | `/workspace` | `common/config.ts` | The only playground path a pod knows; all session and eval paths derive from it |
| `PORT` (pod) | `8080` | `common/server.ts` | Pod listen port, matching the readiness probe |
| `PI_CODING_AGENT_DIR` | `/app/pi-agent` | `runtime/Dockerfile`, `observability/Dockerfile` | Where pi finds the pod's `models.json` |
| `SIGNAL_CONCURRENCY` | `4` | `observability/src/routes.ts` | Parallel judge calls per signal run |
| `DASHBOARD_DB` | `project_dashboard` | `otto-backend/src/routes/dashboards.ts` | Second database used by `/dashboards` |
| `RUNTIME_TOKEN` | unset | `otto-backend/src/routes/internal.ts`, `services/pod-proxy.ts` | Shared bearer secret between the backend and the runtime pods |
| `CONTROL_PLANE_URL` | `http://172.18.0.1:4000` | `otto-backend/src/routes/runtime.ts` | URL a pod uses to call back on `/internal` |
| `HOST_PLAYGROUND_ROOT` | the user's home directory | `otto-backend/src/routes/runtime.ts` | Host prefix rewritten to `/playgrounds` in the pod volume |
| `RUNTIME_IMAGE` | `otto-runtime:latest` | `otto-backend/src/routes/runtime.ts` | Image of the per-project chat and workflow pod |
| `OBSERVABILITY_IMAGE` | `otto-observability:latest` | `otto-backend/src/routes/runtime.ts` | Image of the per-project observability pod |
| `BENDERS_INGEST_PORT` | `3123` | `otto-backend/src/index.ts` | Computed but never used — nothing listens on it |
| `OTTO_NODE_ADDR` | `localhost:4000` | `otto-frontend/vite.config.ts` | Host and port the browser calls for every request |
| `DATABASE_URL` | `postgres://postgres@localhost:5432/otto_agents` | `agent_loop/run_db.ts` | Postgres connection for the storage demo |
| `OTTO_MODEL` | unset | `tui/src/cli.tsx` | Model for the TUI when no config file sets one |
| `OTTO_SESSION_PATH` | `.otto-sessions/deepseek-<uuid>.jsonl` | `agent_loop/run_deepseek.ts` | Disk session path for the demo script |
| `OTTO_MCP_SERVERS` | `{}` | `agent_loop/run_deepseek.ts` | JSON map of MCP servers for the demo script |

Runtime pods receive `PROJECT_ID` and `CONTROL_PLANE_URL` directly and everything else from the Kubernetes secret `otto-runtime-secrets`, including `RUNTIME_TOKEN` and the provider API keys.

## Gotchas

- The backend's database name (`otto_web`) is hard-coded, not configurable.
- `RUNTIME_TOKEN` is compared as a whole `Authorization` header value; when the variable is unset the expected value becomes the string `Bearer undefined`, which real pods never send.
- The checked-in frontend bundle in `otto-frontend/dist/` was built with the default `OTTO_NODE_ADDR`, so it calls `localhost:4000` until it is rebuilt.
- `coding-agent.json` is loaded only when the TUI is started with `--agent coding-agent.json`; without that flag the TUI uses its built-in default agent.

## Precedence

Where more than one source can set the same thing, the highest wins:

- **TUI / `agent_loop`:** saved session (resume) → `--agent` JSON → `OTTO_MODEL` → built-in default. Per setting inside the loop, resume uses `LoadOptions` → last `settings` row → session header; `model`, `generation` and `systemPrompt` come only from the session, and `tools`, `subagents`, `guardrails` and `skills` are never restored. See [Invariants, failures and precedence](agent-loop/invariants-and-failures.md).
- **`maxTokens` in the TUI:** optional in the working tree; `tui/src/cli.tsx` falls back to `4096` only when the resolved model starts with `anthropic/`, otherwise `undefined` so the provider decides. On `--resume` the session header's `max_tokens` is used instead.
- **Web stack:** `otto-runtime-secrets` (pod env) → orchestrator defaults (`otto-backend/src/services/orchestrator.ts`) → backend process env (`otto-backend/src/routes/runtime.ts`) → hardcoded fallbacks.
- **Frontend:** `OTTO_NODE_ADDR` from the repo-root `.env`, baked into the bundle at build time; default `localhost:4000`.

## Relevant tests

None of the environment-variable handling is tested. `tui/tests/agent-config.test.ts` covers the `--agent` JSON schema, not the environment fallbacks. See [Testing](testing.md).

## Open questions

- Whether `NODE_ENV` is set for the backend in a real deployment is not visible here; `otto-backend/Dockerfile` sets none, which decides whether the default error body is an HTML stack page.
- `runtime/KNOWN_ISSUES.md` names `172.20.0.1:4000` as the control-plane address while the code default is `http://172.18.0.1:4000`.
- Whether `OTTO_NODE_ADDR` is set at build time in any deployment cannot be confirmed from the repository.
- Whether the untracked `storage/` directory or the `project_dashboard` database belongs to a specific deployment is not recorded.
