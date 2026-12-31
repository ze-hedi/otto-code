---
title: Backend routes
sources:
  - otto-backend/src/routes/agents.ts
  - otto-backend/src/routes/projects.ts
  - otto-backend/src/routes/dashboards.ts
  - otto-backend/src/routes/workflow-store.ts
last_commit: 9c6b0e2
---

# Backend routes

**Summary:** The Express routers that make up the backend's HTTP API: agent CRUD and streaming chat, project and dashboard persistence, and workflow-document storage, each mounted by `src/index.ts` under a top-level path.
**Main code:** `otto-backend/src/routes/agents.ts`, `otto-backend/src/routes/projects.ts`, `otto-backend/src/routes/dashboards.ts`, `otto-backend/src/routes/workflow-store.ts`
**Parent:** [Web App](entry.md)
**Related:** [Backend](backend.md), [Backend workflows](backend-workflows.md), [Frontend chat](frontend-chat.md)

## Purpose

These Express routers expose the HTTP API the frontend uses. They cover agent CRUD and streaming chat, project and dashboard persistence, and workflow-document storage. Each router is mounted by `src/index.ts` under a top-level path.

## How it works

The routers are thin: they parse the request, call into `agent-manager` / `db/mongo`, and return JSON. `agents.ts` also streams SSE. Message history is transformed from the raw agent message shape into a chat-friendly `parts` array before being returned.

## Key code

### `otto-backend/src/routes/agents.ts` (mounted at `/agents`)
- `POST /` — create an agent (requires `model`). Returns the new `agent_id`.
- `GET /` and `GET /:id` — list agents (optionally filtered by `?playground=`) or fetch one.
- `PUT /:id` / `DELETE /:id` — update (requires `model`) or delete an agent. An update records a new version (optional `?message=` label); a delete removes the agent's versions.
- `GET /:id/versions`, `GET /:id/versions/:versionId`, `POST /:id/versions/:versionId/restore` — the agent's version tree, one version's rebuilt config, and restoring a version (see `services/versions.ts` below).
- `GET /:id/status` — the agent's busy state.
- `GET /:id/system-prompt` — the agent's full assembled system prompt.
- `GET /:id/sessions` / `DELETE /:id/sessions/:sessionKey` — list or delete session JSONL files on disk.
- `POST /:id/load-session` / `POST /:id/new-session` — load an existing session file, or create a fresh `chat-<timestamp>` session.
- `POST /:id/chat` — SSE chat endpoint. Special-cases the `/compact` message (returns JSON instead of SSE), then streams agent events.
- `POST /:id/stop` — abort an in-flight stream.
- `POST /:id/tool-approve` / `POST /:id/tool-reject` — approve or reject a pending tool call (tool guardrails).
- `POST /:id/clarification-answer` — resolve a pending clarification request.
- `GET /:id/events` — SSE reconnection endpoint; sends `agent_idle` when idle, otherwise replays events from the agent's emitter.
- `GET /:id/messages` — the conversation history, transformed by `transformMessages` into `thinking` / `text` / `tool` / `compaction` parts.
- `GET /:id/stats` — session token/cost/message statistics.

### `otto-backend/src/services/versions.ts` (collections `agent_versions`, `workflow_versions`)
- `versionStore(collection, ownerKey)` builds one version tree store; `agentVersions` (keyed by `agent_id`) and `workflowVersions` (keyed by `workflow_id`) use it.
- Each edit is a node with a `parent_id`. The first version, and every 20th delta after it, is a `snapshot` holding the full config; the others are `delta`s holding only the ops from their parent: `set` / `unset` at a key path, or a `text` diff-match-patch patch for strings of 500+ characters (the system prompt).
- `rebuild` walks up to the nearest snapshot and replays the deltas. `AgentDocument.config` stays the full current config and `head_version_id` points at its version, so running an agent never replays history.
- A restore moves the head; the next edit then branches from there, which makes the history a tree. A clone's first version is a snapshot whose `parent_id` points at the source agent's head (lineage only).
- Agents created before versioning get a root snapshot of their current config the first time they are edited or their versions are listed.

### `otto-backend/src/services/workflow-store.ts`
- A workflow version holds what the user edits: `name`, `description`, `schema` (nodes with positions, connections) and `interfaceConfigs`. Not `playground` or the compiled state (`lastCompiledSchema`, `compiled`), which the pod writes through `PATCH /internal/workflows/:id`; that route accepts only those two fields.
- Empty `description` / `interfaceConfigs` count as absent, so saving them never makes a version. Moving a node does.
- Agents are referenced by id and always run at their own head; a workflow version does not pin agent versions.

### `otto-backend/src/routes/projects.ts` (mounted at `/projects`)
- `GET /` — list projects.
- `POST /` — create a project (requires `name` and `path`; returns `409` if the path already exists).
- `PATCH /:id` — update name/description.
- `DELETE /:id` — delete a project.

### `otto-backend/src/routes/dashboards.ts` (mounted at `/dashboards`)
- `GET /` and `GET /:id` — read dashboards from a **separate** database (`project_dashboard`, collection `dashboards`). Each request opens its own Mongo client and closes it in a `finally` block.

### `otto-backend/src/routes/workflow-store.ts` (mounted at `/workflow-store`)
- `POST /` — create a workflow document (requires `name` and a `schema` with `components`/`connections`).
- `GET /` — list workflows, optionally filtered by `?playground=`.
- `GET /:id` / `PUT /:id` — read or edit a workflow (name, description, schema, interfaceConfigs). An edit records a new version (optional `?message=` label) and returns the document.
- `GET /:id/versions`, `GET /:id/versions/:versionId`, `POST /:id/versions/:versionId/restore` — same as for agents; a version's content is returned as `config`.
- `DELETE /:id` — delete the document, its versions and its session directory under `<playground>/.otto-sessions/workflow-<id>/`.

## Data & config

- Mongo collections: `agents`, `projects`, `workflows` (in `otto_web`), and `dashboards` (in `project_dashboard`).
- On-disk session files under `<project.path>/.otto-sessions/` (agent JSONL files and `workflow-<id>/` directories). Each has a `meta.json` written by the pod: agent session filename → agent version, or workflow session id → workflow version.

## Gotchas

- The dashboard router opens a fresh Mongo client per request rather than reusing the shared `getDb()` connection.
- The dashboard database name (`project_dashboard`) is a different database from the main `otto_web` database.
- `POST /agents/:id/chat` returns HTTP `409` if the agent is already streaming; the frontend relies on this to prevent double-sends.

## Failure paths

Routers differ in whether they catch their own errors; anything uncaught becomes a 500 from Express's default handler, and pod failures become 502 only on the paths that use `proxy()`. The three copies of the agent routes have diverged — see the divergence table in [Contracts and recipes](contracts-and-recipes.md) before editing one.

## Relevant tests

None. See [Testing](../testing.md).

## Where to make changes

| Task | Files and symbols |
|---|---|
| Add or change an agent API | `otto-backend/src/routes/agents.ts` and the pod handler in `runtime/src/routes.ts`; the path must match on both sides |
| Change project or dashboard data | `otto-backend/src/routes/projects.ts`, `routes/dashboards.ts` |
| Change workflow documents | `otto-backend/src/routes/workflow-store.ts`, `services/workflow-store.ts` |
| Change what pods may read or write | `otto-backend/src/routes/internal.ts` **and** `common/control-plane.ts` |
