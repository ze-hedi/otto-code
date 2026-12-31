---
title: Contracts and recipes
sources:
  - otto-backend/src/index.ts
  - otto-backend/src/services/pod-proxy.ts
  - otto-backend/src/services/orchestrator.ts
  - otto-backend/src/routes/internal.ts
  - otto-backend/src/routes/agents.ts
  - otto-backend/src/routes/workflows.ts
  - otto-backend/src/routes/projects.ts
  - otto-backend/src/services/versions.ts
  - otto-backend/src/db/mongo.ts
  - common/control-plane.ts
  - runtime/src/routes.ts
  - runtime/src/workflow-manager.ts
  - observability/src/routes.ts
  - agents/pi-agent.ts
  - agents/pi-agent-utils.ts
  - otto-frontend/vite.config.ts
  - otto-frontend/src/models.ts
  - otto-frontend/src/pages/WorkflowPage.tsx
last_commit: 9c6b0e2
---

# Contracts and recipes

**Summary:** The web stack has no central error middleware, one shared secret for every internal call, and a proxy that is the single choke point for all pod traffic. This page collects the invariants and failure behaviour that follow from that, the concrete divergences between the three copies of the agent routes, and a recipe table mapping common changes to the files that must change together.
**Main code:** `otto-backend/src/services/pod-proxy.ts`, `otto-backend/src/services/orchestrator.ts`, `otto-backend/src/routes/internal.ts`, `otto-backend/src/index.ts`, `common/control-plane.ts`, `agents/pi-agent.ts`
**Parent:** [Web App](entry.md)
**Related:** [Backend](backend.md), [Backend routes](backend-routes.md), [Pod servers](pods.md), [Frontend](frontend.md), [Testing](../testing.md)

## Purpose

Most of the surprising behaviour of the web app is not in a route handler but in the three contracts between the backend and the pods: the proxy, the orchestrator and the `/internal` callback API. Read this page before changing any of them.

## Failure paths in the control plane

`otto-backend/src/index.ts` registers only `cors()`, `express.json({limit: "25mb"})` and the routers — there is **no error-handling middleware**. Routers follow one of three patterns: their own `try/catch` with an explicit status, a `fail()` helper answering 502 (`routes/runtime.ts`), or no `catch` at all, leaving the error to Express's default handler.

| Failure | Result |
|---|---|
| Mongo not connected (`db/mongo.ts` `getDb()` throws) or a query rejecting | 500 from Express's default handler |
| Required body field missing on a route that defaults `req.body ?? {}` | 400 with `{error}` |
| No body / non-JSON content type on a route that destructures `req.body` directly | 500 — Express 5 leaves `req.body` undefined, so the destructuring throws |
| Project not found | 404 `{error:"project not found"}` (`pod-proxy.ts`, `routes/runtime.ts`, `routes/project-files.ts`) |
| Pod not running | the orchestrator scales it up and waits up to 120 s; then 502 from `proxy()`, or 500 from a route that calls `podResponse()` directly |
| Pod connection refused / aborted | 502 with the raw message before headers are flushed; a silent `res.end()` after |
| Pod answers non-2xx | passed through with the same status and body |
| Wrong `RUNTIME_TOKEN` | 401 `{error:"unauthorized"}` (`routes/internal.ts`, `common/server.ts`) |
| `RUNTIME_TOKEN` unset on both sides | request **passes** — both sides compare the literal `Bearer undefined` |
| `MONGO_URI` unset or unreachable at boot | `main().catch(console.error)` swallows it and `listen` never runs (inferred: the process exits quietly) |

Two status-mapping quirks: `GET /agents/running` returns 500 instead of 502 on the same pod failure, and a pod's own error handler maps *every* error to 502, including malformed JSON.

## The proxy contract (`pod-proxy.ts`)

- `proxy()` / `forwardTo()` call `orchestrator.start()` on **every** request, so a read can create a pod and a cold start can add ~2 minutes to it.
- The pod path is built as prefix + `req.url`, which is why the pod mounts the same prefixes as the backend and why a route added under `/projects/:projectId/agents` must exist on the pod as `/agents/...`.
- Only `content-type` and `cache-control` response headers are forwarded; the body is re-serialised as JSON and only for `POST`/`PUT`, so DELETE bodies and multipart uploads are dropped.
- `res.on("close")` aborts the upstream fetch, so the caller leaving cancels the pod request — but not the agent run.
- There is no timeout anywhere in the proxy or in `common/control-plane.ts`.
- `GET /agents/running` mounted without `projectId` (i.e. at `/agents`) resolves no project and quietly returns `[]`.

## The `/internal` contract

Pods hold no Mongo credentials, so every durable read or write goes through `otto-backend/src/routes/internal.ts`, guarded by one router-level `Authorization` check.

| Endpoint | Client in `common/control-plane.ts` | Purpose |
|---|---|---|
| `GET /internal/agents/:id` | `fetchAgentDoc` | Agent document + head version, to build a live agent |
| `GET /internal/agents/:id/versions/:versionId` | `fetchAgentVersion` | Config of one version, to reopen a session on it |
| `GET /internal/projects/:projectId/agents` | `fetchProjectAgents` | All agents of the project, for a workflow's agent storage |
| `GET`/`PATCH /internal/workflows/:id` | `fetchWorkflowDoc`, `patchWorkflow` | Workflow doc; the pod writes back `lastCompiledSchema` + `compiled` |
| `POST /internal/subagents/run` | (called from `runtime/src/subagents.ts`) | Parent pod → backend → target project's pod `/subagents/run` |
| `GET /internal/agents/:id/signals/:signalId` | `fetchSignal` | Signal definition for a judge run |
| `PUT /internal/agents/:id/signals/:signalId/results/:noteId` | `putSignalResult` | One judgment |
| `PUT /internal/agents/:id/sessions/:sessionKey/title` | `putSessionTitle` | LLM-generated session title |
| `GET /internal/observability-agents/:key` | `fetchObservabilityAgent` | Model/prompt overrides for an eval agent |

Invariant: one token, one router, **no project scoping** — any pod can read or write any project's agents, workflows, signals and titles.

## Orchestration invariants (`orchestrator.ts`)

- `start()` is de-duplicated per `"projectId:role"` by an in-flight promise map, then converges to ready: create the Deployment (409 tolerated, `replicas !== 1` scaled to 1), ensure the Service, poll `readyReplicas` for up to 120 s.
- A legacy Deployment whose selector has no `role` label is deleted and waited on for up to 60 s.
- The hostPath is `HOST_PLAYGROUND_ROOT` (default `os.homedir()`) rewritten to `/playgrounds` by a plain `startsWith` check that only runs when a Deployment is being created.
- `securityContext.runAsUser/runAsGroup` come from the backend process, overriding the image's `USER node`, so the pod can read the mounted playground.
- Existing Deployments are never patched: a new image or env var needs the Deployment deleted or replaced.
- Two projects sharing one `path` get two pods on the same directory; `meta.json`, note files and `/internal` lookups by path all collide.

## MongoDB invariants

- Database `otto_web`; `dashboards` uses a separate database and opens a new client per request.
- No `createIndex` anywhere: uniqueness rests on application UUIDs, one racy `findOne({path})` before project insert, and `countDocuments(...)+1` for version numbers.
- Versions are a snapshot/delta tree (`services/versions.ts`): a full snapshot every 20 deltas, long strings as diff-match-patch patches, arrays replaced whole. `workflow_versions` holds only the editable content (`name`, `description`, `schema`, `interfaceConfigs`); compiled state is not versioned.
- Restoring a version does not create a new version; it moves the head and the next edit branches from there. `updateAgent` and restore both re-apply the current `playground`, so it is effectively not versioned.
- No referential integrity: deleting an agent leaves its signals, results, titles, session files, notes and any workflow that references it. Compile tolerates unknown agent ids; only the browser refuses.

## The three agent-route copies

`otto-backend/src/routes/agents.ts`, `runtime/src/routes.ts` and `observability/src/routes.ts` are copies that have diverged:

| Capability | Backend copy | Runtime pod | Eval pod |
|---|---|---|---|
| Agent CRUD, clone, versions | yes | no | no |
| Session list | reads `doc.config.playground`, joins Mongo titles, adds `versionNumber` / `versionIsCurrent` | reads `WORKSPACE`, `title: null`, `versionId` from `meta.json` | absent |
| Session delete | forwards to the pod, then deletes the title | unlinks the file, removes the `meta.json` entry, resets the active key | absent |
| Session entries, notes | local, path from the agent document | local, path from `WORKSPACE` | title filename only |
| Sub-agent session lookup | agent playground **and** each sub-agent's | `WORKSPACE` only | absent |
| LIVE chat | forwards | implements | absent |
| Session title | forwards to the eval pod | absent | implements |
| Taxonomy / signals | CRUD + probes + forward | absent | run maps + judge fan-out |

`GET /:id/sessions` on the backend returns `[]` when the agent has no `playground`, while sibling routes return 404 for the same condition.

## Frontend contracts

- The backend address is a build-time constant: `vite.config.ts` substitutes `process.env.OTTO_NODE_ADDR` (default `localhost:4000`). Changing it needs a rebuild, not a restart. `otto-frontend/dist` is gitignored; a local untracked bundle contains the `localhost:4000` default.
- There is no `EventSource`: `ChatPage.tsx` and `WorkflowChatPanel.tsx` read the stream with `fetch` + `getReader()` and parse `data: ` lines. Chat reconnects once on mount (`/messages`, then `/status`, then `/events` if busy); a dropped stream otherwise leaves the UI busy until remount.
- `RuntimeGate.tsx` starts pods per role once per `projectId:role` and caches success in a module-level `Set` that is never invalidated.
- `WorkflowPage.tsx` holds `nodes` and `connections` in local state; `buildSchema()` converts them into the compile payload, and `compileWorkflow()` saves the workflow **before** posting to `/projects/:projectId/workflows/compile`.

## Where to make changes

| Task | Files and symbols | Also affected |
|---|---|---|
| Add a REST route for projects | `otto-backend/src/routes/projects.ts` (router already mounted at `/projects`) | pod handler in `runtime/src/routes.ts` + the forward list in `routes/agents.ts`; an `/internal` route and client if Mongo is involved; the frontend page |
| Add a field to an agent definition | `otto-backend/src/types.ts` (`SerializableAgentConfig`), `agents/pi-agent-configs.ts` (`PiAgentConfig`), `agents/pi-agent.ts` constructor | **both** translators `runtime/src/agents.ts` `buildAgent` and `runtime/src/workflow-manager.ts` `buildAgentsStorage` (already divergent); `routes/agents.ts` validation; `otto-frontend/src/components/AgentFormContent.tsx` |
| Change the session JSONL filename scheme | `agents/pi-agent.ts` (the only producer) | `runtime/src/routes.ts` (`SESSION_DIR`, `sessionFile`), `otto-backend/src/routes/agents.ts` (list/entries/notes/sub-agent search), `observability/src/routes.ts`, `observability_tool/load-errors.ts`, `runtime/src/workflow-routes.ts`, `runtime/src/session-meta.ts` keys |
| Add an agent event shown in the browser | `agents/pi-agent-utils.ts` `handleEventWithClient` | `runtime/src/routes.ts` (chat + `/events`), `runtime/src/workflow-routes.ts`, `runtime/src/subagents.ts` `slim()`, `otto-frontend/src/pages/ChatPage.tsx` parser and message parts, `WorkflowChatPanel.tsx`; `agent_loop/utils/events.ts` is a separate, divergent mapper used only by Stack B |
| Change pod image or env | `otto-backend/src/services/orchestrator.ts` `deploymentSpec`, `routes/runtime.ts` overrides, `runtime/Dockerfile`, `observability/Dockerfile`, `runtime/kind.yaml` | existing Deployments must be deleted or replaced; `runtime/KNOWN_ISSUES.md` notes images are `kind load`ed and never pulled |
| Add an observability signal | `otto-backend/src/db/mongo.ts` (`SignalDoc` and helpers), `routes/agents.ts` (`parseSignal` and CRUD), `routes/internal.ts` + `common/control-plane.ts`, `observability/src/routes.ts` run map, `observability_tool/judge_agent.ts` | `otto-frontend/src/pages/SignalsPage.tsx`, the aggregated view in `routes/agents.ts` |
| Change how workflow graphs compile | `runtime/src/workflow-manager.ts` (`buildAgentsStorage`, `validateInterfaceRules`, `buildInterfaceStorage`), `runtime/src/workflow-routes.ts` `/compile`, `agents/workflow.ts` | `otto-backend/src/routes/workflows.ts` interface defaults and forward list, `otto-frontend/src/pages/WorkflowPage.tsx` (`buildSchema`, `compileWorkflow`), `otto-backend/src/types.ts` if the stored schema shape changes |
| Change the model list the frontend offers | `otto-frontend/src/models.ts` | the model must also exist in `runtime/models.json` (copied into both images), its provider prefix must be in `API_KEY_ENV` in `runtime/src/agents.ts`, and that key must be in the `otto-runtime-secrets` secret |
| Add a pod route | `runtime/src/routes.ts` or `workflow-routes.ts` | `runtime/src/server.ts` mounts, the backend's forward list (`routes/agents.ts`, `routes/workflows.ts`) |

## Relevant tests

None. `otto-backend/`, `otto-frontend/`, `runtime/`, `observability/` and `common/` have no test files and no `test` script. `agents/workflow.ts` is exercised only by `examples/workflow-test.ts`, which passes one constructor argument where three are required. See [Testing](../testing.md).

## Open questions

- Whether `NODE_ENV` is set for the backend in a real deployment is not visible in the repository (`otto-backend/Dockerfile` sets none); it decides whether the default error body is an HTML stack page.
- `otto-backend/src/routes/knowledge-graphs.ts` imports `./mcp-servers.js`, which does not exist, and is never mounted — retired file or lost import could not be determined.
- `BENDERS_INGEST_PORT` is computed in `otto-backend/src/index.ts` and nothing listens on it; whether an external solver expects it is not recorded.
- Whether `OTTO_NODE_ADDR` is set at build time in any deployment cannot be confirmed from the repository.
