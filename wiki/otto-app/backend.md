---
title: Backend
sources:
  - otto-backend/src/index.ts
  - otto-backend/src/env.ts
  - otto-backend/src/db/mongo.ts
  - otto-backend/src/types.ts
  - otto-backend/src/services/agent-manager.ts
  - otto-backend/src/services/versions.ts
  - otto-backend/src/services/workflow-store.ts
  - otto-backend/src/services/orchestrator.ts
  - otto-backend/src/services/pod-proxy.ts
  - otto-backend/src/routes/runtime.ts
  - otto-backend/src/routes/internal.ts
last_commit: 9c6b0e2
---

# Backend

**Summary:** The backend is an Express control plane on port 4000: it keeps projects, agents, workflows and their versions in MongoDB and never runs an agent itself. Per project it creates one Kubernetes Deployment and Service per role and reverse-proxies HTTP and SSE requests to them.
**Main code:** `otto-backend/src/index.ts`, `otto-backend/src/env.ts`, `otto-backend/src/db/mongo.ts`, `otto-backend/src/types.ts`, `otto-backend/src/services/agent-manager.ts`, `otto-backend/src/services/versions.ts`, `otto-backend/src/services/workflow-store.ts`, `otto-backend/src/services/orchestrator.ts`
**Parent:** [Web App](entry.md)
**Related:** [Backend routes](backend-routes.md), [Backend workflows](backend-workflows.md), [Web App](entry.md), [RawPiAgent](../agents/raw-pi-agent.md)

## Purpose

The backend is an Express server (default port 4000) and a **control plane only**: it keeps projects, agents, workflows and their version history in MongoDB, and it does not run agents itself. For every project it creates one Kubernetes `Deployment` + `Service` per role — `main` for chat and workflows, `eval` for observability jobs — and reverse-proxies HTTP and SSE requests to them. The pods have no database access, so they call back into the backend's `/internal` routes.

## How it works

1. `src/index.ts` imports `./env.js` first, so `dotenv` loads the repo-root `.env` before any module reads `process.env`. It then applies `cors()` and `express.json({ limit: "25mb" })`.
2. It mounts the routers: `/agents`, `/workflows`, `/projects/:projectId/workflows`, `/workflow-store`, `/projects/:projectId/files`, `/projects/:projectId/runtime`, `/projects/:projectId/agents`, `/internal`, an inline `GET /projects/:projectId/mcp-servers` proxy, then `/projects`, `/dashboards` and `/benders`.
3. `main()` connects to MongoDB (`connectDb(process.env.MONGO_URI)`) and only then binds `PORT`. There is no other startup step.
4. A proxied request goes through `podResponse` (`services/pod-proxy.ts`), which looks the project up in Mongo, calls `orchestrator.start(projectId, project.path, role)`, and `fetch`es `${baseUrl}${podPath}` with the `RUNTIME_TOKEN` bearer header.
5. `proxy` re-serializes the parsed body for `POST`/`PUT`, copies the upstream status and `content-type` / `cache-control`, flushes headers, and pipes the body with `pipeline(Readable.fromWeb(...), res)` — that pipe is what makes SSE work. An `AbortController` tied to `res` closes the pod request when the browser disconnects.
6. `orchestrator.start` is idempotent and de-duplicated per `projectId:role`: it creates the Deployment if missing, scales it to 1 if needed, ensures the Service, and waits up to 120 s for `status.readyReplicas`. `stop` scales to 0 and keeps the objects for a fast restart; `status` answers `stopped`, `starting` or `running`.
7. Pods call back on `/internal` with the same bearer token. `common/control-plane.ts` is the pod-side client for that contract.

The Kubernetes objects are named `otto-rt-<id>` (main) or `otto-eval-<id>` (eval), labelled `{app: "otto-runtime", project, role}`, in namespace `otto`. Each pod gets `PROJECT_ID` and `CONTROL_PLANE_URL` as env, the rest from the secret `otto-runtime-secrets`, the service account `rt-mcp-connector`, container port 8080, a readiness probe on `/healthz`, and the project's playground mounted at `/workspace` through a `hostPath` volume whose prefix is rewritten from the host playground root to `/playgrounds`.

## Key code

- `otto-backend/src/routes/runtime.ts` — builds the module-level orchestrator singleton from env and exposes `GET /runtime`, `POST /runtime/start`, `POST /runtime/stop`. `?role=eval` selects the eval pod.
- `otto-backend/src/services/orchestrator.ts` — `start`, `stop`, `status`, `url`; the Deployment/Service specs; the readiness wait.
- `otto-backend/src/services/pod-proxy.ts` — `podHeaders`, `podResponse`, `forwardTo`, `proxy`.
- `otto-backend/src/routes/internal.ts` — the token-guarded callbacks: agent document, one agent version, the project's agents, workflow document, `PATCH` of `lastCompiledSchema`/`compiled` only, sub-agent run routing, one signal, signal results, session title, observability agent overrides.
- `otto-backend/src/services/agent-manager.ts` — agent CRUD plus version bookkeeping (`createAgent`, `updateAgent`, `restoreVersion`, `ensureHead`, `getHeadVersionId`, `getVersionConfig`, `deleteAgent`). No agent is constructed here.
- `otto-backend/src/services/versions.ts` — `versionStore(collection, ownerKey)` and the `agentVersions` / `workflowVersions` instances.
- `otto-backend/src/services/workflow-store.ts` — versioned workflow create, update, restore, delete.
- `otto-backend/src/db/mongo.ts` — connection plus workflow, session-title, observability-agent and signal helpers.
- `otto-backend/src/types.ts` — `SerializableAgentConfig`, `AgentDocument`, `WorkflowDocument`, `ProjectDocument`, `VersionNode`, `WorkflowContent`.

## Data & config

MongoDB database `otto_web` (hard-coded) unless noted:

| Collection | Holds |
|---|---|
| `projects` | `project_id`, `name`, `path`, `description`, timestamps |
| `agents` | `agent_id`, `config`, `status`, `head_version_id` |
| `agent_versions` | version nodes: `parent_id`, `number`, `kind`, `config` or `ops`, `depth`, `message` |
| `workflows` | `name`, `schema`, `playground`, `lastCompiledSchema`, `compiled`, `interfaceConfigs`, `head_version_id` |
| `workflow_versions` | the same node shape, owned by `workflow_id` |
| `session_titles`, `observability_agents`, `signals`, `signal_results` | session titles, prompt/model overrides, LLM-judge signals and their per-note results |
| `dashboards` (database `project_dashboard`) | read-only dashboards |

Versions are a tree: each edit is a child of the previous version, the first and every 20th node is a full `snapshot`, the rest hold ops (`set`, `unset`, or a text patch for long strings). `createChild` returns `null` when nothing changed, so an identical save creates no version. A restore moves the head, and the next edit branches from there.

Environment: `PORT` (4000), `MONGO_URI`, `RUNTIME_TOKEN`, `CONTROL_PLANE_URL`, `HOST_PLAYGROUND_ROOT`, `RUNTIME_IMAGE`, `OBSERVABILITY_IMAGE`, `DASHBOARD_DB` — see [Configuration](../configuration.md). On disk, sessions and notes live under the project's playground in `.otto-sessions/`, written by the pod, not by the backend.

## Gotchas

- Any proxied request lazily boots the pod, so a plain `GET /running` or `GET /workflows/status` can block for up to two minutes. The read-only observability routes avoid this by checking the pod status first and returning `idle`.
- `services/workflow-manager.ts` is mostly a leftover duplicate of the runtime pod's workflow code; only its `interfaceTools` map is still used (by `/workflows/interface-defaults`).
- `routes/knowledge-graphs.ts` is not mounted by `index.ts` and imports `./mcp-servers.js`, which does not exist; it also reads a `kg_layouts` collection nothing else writes.
- `BENDERS_INGEST_PORT` is computed and never used — there is no second listener, so the solver posts to the main port under `/benders`.
- An agent's `config.playground` cannot be changed by an update or a restore; cloning is the way to move an agent between projects.
- A restore or an update deactivates the agent in its pod, so the pod reloads the new config on the next request.
- Deleting a session is delegated to the pod, because the pod is the only writer of the sessions' `meta.json`.

## Failure paths

There is no error-handling middleware: a route without its own `try/catch` leaves a Mongo failure or a `TypeError` from a missing body to Express's default 500, while the `fail()` helper in `routes/runtime.ts` answers 502 for orchestrator errors. Full status table: [Contracts and recipes](contracts-and-recipes.md).

## Relevant tests

None. `otto-backend/` has no test file and no `test` script. See [Testing](../testing.md).

## Where to make changes

| Task | Files and symbols |
|---|---|
| Change pod creation, scale or readiness | `otto-backend/src/services/orchestrator.ts` (`start`, `deploymentSpec`, `waitReady`) |
| Change what the proxy forwards | `otto-backend/src/services/pod-proxy.ts` (`proxy`, `forwardTo`, `podResponse`) |
| Add a route or change a mount | `otto-backend/src/index.ts` (mount table), then the router file in `routes/` |
| Change versions | `otto-backend/src/services/versions.ts`, `services/agent-manager.ts`, `services/workflow-store.ts` |

## Related

- [Backend routes](backend-routes.md)
- [Backend workflows](backend-workflows.md)
- [Web App](entry.md)
- [RawPiAgent](../agents/raw-pi-agent.md) — what the pods build from these documents
- [Configuration](../configuration.md)
