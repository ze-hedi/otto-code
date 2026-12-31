---
title: Pod servers
sources:
  - common/server.ts
  - common/config.ts
  - common/control-plane.ts
  - runtime/src/server.ts
  - runtime/src/routes.ts
  - runtime/src/agents.ts
  - runtime/src/workflow-routes.ts
  - runtime/src/subagents.ts
  - runtime/src/session-meta.ts
  - observability/src/server.ts
  - observability/src/routes.ts
  - observability_tool/load-errors.ts
  - runtime/Dockerfile
  - observability/Dockerfile
  - runtime/kind.yaml
  - runtime/KNOWN_ISSUES.md
last_commit: 9c6b0e2
---

# Pod servers

**Summary:** One Kubernetes pod per project and role runs the actual agent work: the `runtime` pod for chat and workflows and the `observability` pod for eval jobs (titles, taxonomy, LLM judges). Both are Express servers built from the same three-file skeleton in `common/`, they share one bearer token, and they reach MongoDB only through the backend's `/internal` routes.
**Main code:** `common/server.ts`, `common/config.ts`, `common/control-plane.ts`, `runtime/src/server.ts`, `runtime/src/routes.ts`, `runtime/src/workflow-routes.ts`, `observability/src/server.ts`, `observability/src/routes.ts`
**Parent:** [Web App](entry.md)
**Related:** [Backend](backend.md), [Contracts and recipes](contracts-and-recipes.md), [Configuration](../configuration.md), [Sub-agents](../agents/sub-agents.md)

## Purpose

The backend cannot run an agent itself: it holds no provider keys and no playground mount. Pods exist so that each project's agent sessions, workflow runs and eval jobs execute next to the project's files, while all durable metadata stays in MongoDB behind the control plane.

## How they are created and started

`otto-backend/src/services/orchestrator.ts` creates one Deployment and Service per `(project, role)`, named `otto-rt-<id>` or `otto-eval-<id>`, in namespace `otto`. See [Backend](backend.md) for the start/scale/readiness logic and [Contracts and recipes](contracts-and-recipes.md) for the proxy in front of them.

Both images are built from the repository root and expose port 8080:

```text
docker build -f runtime/Dockerfile       -t otto-runtime .
docker build -f observability/Dockerfile -t otto-observability .
```

The images copy `agents/`, `common/` and `observability_tool/` — never `agent_loop/` — set `WORKSPACE=/workspace PORT=8080 NODE_ENV=production HOME=/tmp PI_CODING_AGENT_DIR=/app/pi-agent`, and install `models.json` as the pi agent's model catalogue.

## Shared pod skeleton (`common/`)

| File | What it provides |
|---|---|
| `common/config.ts` | `PROJECT_ID`, `CONTROL_PLANE_URL`, `RUNTIME_TOKEN` (throws at import when missing), `WORKSPACE` (default `/workspace`) |
| `common/server.ts` | `createServer()`: `express.json`, `GET /healthz` before auth, then a `Bearer ${RUNTIME_TOKEN}` gate; `start()`: SIGTERM shutdown and an error handler that answers **502** for every error |
| `common/control-plane.ts` | Typed clients for the `/internal` routes, one `fetch` per call: no retries, no timeout, `404` → `null`, transport failure → `control plane unreachable at <url>` |

`common/config.ts` throws at **module import time**, so a pod missing one of the three variables never serves `/healthz` and the backend's readiness wait fails after 120 s (inferred: the container exits and restarts).

## `runtime` pod

Mounted by `runtime/src/server.ts`: `GET /mcp-servers`, then `/agents`, `/workflows`, `/subagents`.

- `GET /mcp-servers` lists MCP `Service`s in the hardcoded namespace `otto-mcps` and probes each with `createMcpBridge`; a failing `tools/list` is treated as "server absent".
- `/agents` (`runtime/src/routes.ts`) implements the live agent: `POST /:id/chat` (SSE), `POST /:id/stop`, `POST /:id/tool-approve`, `POST /:id/tool-reject`, `GET /:id/events` (SSE replay), `GET /:id/messages`, `GET /:id/stats`, `GET /:id/status`, plus sessions (`list`, `load-session`, `new-session`, `delete`), session entries, notes, sub-agent session entries, `system-prompt` and `deactivate`. See [Backend routes](backend-routes.md) for the route family as a whole.
- `/workflows` (`runtime/src/workflow-routes.ts`) compiles and runs the graph: `POST /compile`, `POST /run`, `POST /chat-agent`, `POST /abort-agent`, `POST /tool-approve`, `POST /tool-reject`, `GET /status`, `GET /events`, `GET /agent-messages`, `GET /:workflowId/sessions`. See [Backend workflows](backend-workflows.md).
- `POST /subagents/run` (`runtime/src/subagents.ts`) is the SSE endpoint another pod reaches through the backend so a sub-agent runs in its own project's pod.

Session files are written under `WORKSPACE/.otto-sessions`; `runtime/src/session-meta.ts` keeps the session→version map in `meta.json` behind an in-process write queue; `runtime/src/agents.ts` builds a `RawPiAgent` per version and resolves the API key by provider prefix.

## `observability` pod

`observability/src/server.ts` `chdir`s into `<WORKSPACE>/.otto-eval` so its own agents' sessions land outside `.otto-sessions`, then mounts the copied agent routes at `/agents`:

- `POST /:id/sessions/:sessionKey/title` — LLM-generated session title
- `GET`/`POST /:id/taxonomy/run` — mistake taxonomy job
- `GET /:id/signals/runs`, `POST /:id/signals/:signalId/run`, `DELETE /:id/signals/:signalId/run` — LLM-as-judge runs over the error notes

The pod has no direct `agents/` import; it reaches `agents/` through `observability_tool/` (the eval agent prompts and tools). Run state lives in `Map`s in `observability/src/routes.ts`, so a restart loses it and the backend's status probe degrades to `idle`.

## Data flow

```text
browser -> backend proxy() -> runtime pod /agents/:id/chat
  -> runtime/src/agents.ts getSessionAgent()
       -> fetchAgentDoc / fetchAgentVersion  (GET /internal/agents/:id[/versions/:v])  [common/control-plane.ts]
  -> RawPiAgent.chat()  (agents/raw-pi-agent.ts)
       -> events mapped by agents/pi-agent-utils.ts handleEventWithClient
  -> SSE to the browser; session JSONL + meta.json under <WORKSPACE>/.otto-sessions

taxonomy / signal job -> observability pod -> observability_tool/* agents
  -> error notes read from .otto-sessions/.notes   (observability_tool/load-errors.ts)
  -> results written back through PUT /internal/agents/:id/signals/:signalId/results/:noteId
```

## Configuration

| Name | Default | Read at | Effect |
|---|---|---|---|
| `PROJECT_ID` | none (throws) | `common/config.ts` | Project the pod serves; used for `/internal` lookups and sub-agent routing |
| `CONTROL_PLANE_URL` | none (throws) | `common/config.ts` | Base URL for `/internal`; injected by the orchestrator |
| `RUNTIME_TOKEN` | none (throws) | `common/config.ts`, `common/server.ts` | Bearer secret for the pod gate and for `/internal` |
| `WORKSPACE` | `/workspace` | `common/config.ts`, `runtime/src/subagents.ts` | The only playground path the pods know |
| `PORT` | `8080` | `common/server.ts` | Listen port; matches the readiness probe |
| `PI_CODING_AGENT_DIR` | `/app/pi-agent` | `runtime/Dockerfile`, `observability/Dockerfile` | Where pi finds `models.json` |
| `SIGNAL_CONCURRENCY` | `4` | `observability/src/routes.ts` | Parallel judge calls per signal run |
| MCP namespace | `otto-mcps` | `runtime/src/server.ts` | Where `/mcp-servers` looks for MCP Services |

## Failure paths

- Any thrown error inside a pod becomes **502** with the real message, including malformed JSON and oversized bodies (the handler hardcodes the status).
- A missing env var throws at import, so the pod never becomes ready.
- A control-plane call that fails throws `control plane unreachable at …`; on a synchronous route this becomes a 502 the browser shows in the chat error bubble, while background jobs store `{status:"error"}` in memory and the backend's probe reports `idle`.
- `POST /subagents/run` errors propagate back as a tool error to the parent agent.
- `runtime/src/routes.ts` and `observability/src/routes.ts` stop writing when the client disconnects, but the agent run itself is not aborted — only `POST /agents/:id/stop` aborts a run.

## Gotchas

- Workflow runtime state is module-global (`workflowBusy`, `currentWorkflow`, …), so one project runs one workflow at a time and a restart drops the run.
- `runtime/src/subagents.ts` re-reads `WORKSPACE` instead of importing `common/config.ts`, to avoid a circular import with `agents.ts`.
- `process.chdir` in the observability server affects the whole process, not just the eval agents.
- The eval pod's session directory `.otto-eval` and the main pod's `.otto-sessions` sit on the same mounted playground; both pods therefore see each other's files.
- There is no timeout on `/internal` or on proxied pod calls, so an unresponsive backend or pod hangs the caller.

## Open questions

- `runtime/KNOWN_ISSUES.md` names `172.20.0.1:4000` where the code default is `172.18.0.1:4000`; the real value depends on the cluster and cannot be derived from code.
- `runtime/KNOWN_ISSUES.md` states that tools can hang the conversation because of that address; whether the docs or the default env is at fault is not determinable here.

## Relevant tests

None. No test in the repository exercises `common/`, `runtime/src/*` or `observability/src/*`; see [Testing](../testing.md).

## Where to make changes

- New pod route: add it in `runtime/src/routes.ts` (or `workflow-routes.ts`), keep the path identical to the backend's forward target, and register the forward in `otto-backend/src/routes/agents.ts` or `workflows.ts`.
- New env var: `otto-backend/src/services/orchestrator.ts` `deploymentSpec` (`PROJECT_ID`, `CONTROL_PLANE_URL`, `envFrom`), the `routes/runtime.ts` overrides, then the Dockerfile `ENV` block.
- New eval job: `observability_tool/*` for the prompt/agent, `observability/src/routes.ts` for the run, `otto-backend/src/routes/internal.ts` for what it persists.
