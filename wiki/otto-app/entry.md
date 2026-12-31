---
title: Web App
sources:
  - otto-backend/**
  - otto-frontend/**
  - runtime/**
  - observability/**
  - common/**
  - observability_tool/**
last_commit: 9c6b0e2
---

# Web App

**Parent:** [Entry](../entry.md)

## Overview

The web app is the browser product built on the [`agents/`](../agents/entry.md) stack. It is an Express + MongoDB control plane (`otto-backend`), a React + Vite single-page app (`otto-frontend`), and one Kubernetes pod per project that actually runs agents: a `runtime` pod for chat and workflows and an `observability` pod for eval jobs. The backend persists projects, agents, workflows and their versions in MongoDB and proxy-passes HTTP and SSE to the pods; the pods hold no database credentials and call back on the `/internal` routes.

## Main flow

1. The browser calls the backend at `http://${OTTO_NODE_ADDR}`, a build-time constant defaulting to `localhost:4000` ([Frontend](frontend.md)).
2. The backend's routers answer from MongoDB, or forward to a project's pod after ensuring it exists ([Backend](backend.md), [Backend routes](backend-routes.md)).
3. `orchestrator.start()` creates or scales the Deployment and Service and waits for readiness; `pod-proxy.ts` then streams the request and the SSE response ([Backend](backend.md)).
4. The pod builds a [`RawPiAgent`](../agents/raw-pi-agent.md) from `agents/` and streams its events to the browser ([Pod servers](pods.md)).
5. For workflows, the pod compiles the graph with `agents/workflow.ts` and runs it level by level ([Backend workflows](backend-workflows.md), [Workflow builder](frontend-workflow-builder.md)).
6. The eval pod reads the same session files and error notes to produce titles, taxonomy runs and signal judgments ([Pod servers](pods.md)).
7. Anything durable goes back to MongoDB through `POST`/`PUT`/`PATCH` on the backend's `/internal` routes ([Contracts and recipes](contracts-and-recipes.md)).

## How to run

- **Backend:** `cd otto-backend && npm install && npm run dev` — starts Express on port 4000. Requires MongoDB at `mongodb://localhost:27017` and a `.env` at the repo root with the API keys for the models you use (`DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_API_KEY`, `OPENROUTER_API_KEY`).
- **Frontend:** `cd otto-frontend && npm install && npm run dev` — starts the Vite dev server. It calls the backend at `http://${OTTO_NODE_ADDR}`, read from the repo-root `.env` (or the shell) at build time and defaulting to `localhost:4000`.
- **Pods:** built from the repository root (`docker build -f runtime/Dockerfile -t otto-runtime .`) and started through `POST /projects/:id/runtime/start?role=main|eval`, which needs a Kubernetes cluster.

## Summary

| Page | What it covers | Read it when |
|---|---|---|
| [Backend](backend.md) | The Express control plane: MongoDB layer, pod orchestration, proxying, versioning | When changing how pods are created or how requests reach them |
| [Backend routes](backend-routes.md) | The REST and SSE endpoints and what each forwards | When adding or fixing an API endpoint |
| [Backend workflows](backend-workflows.md) | Workflow compilation and level-by-level execution | When a workflow graph fails to compile or run |
| [Pod servers](pods.md) | The `runtime` and `observability` pods and the shared `common/` skeleton: routes, env, data flow | When a pod misbehaves, or you add a pod route or env var |
| [Contracts and recipes](contracts-and-recipes.md) | Proxy, orchestrator and `/internal` invariants, error statuses, the three route copies, task→file recipes | Before editing any route, the proxy, or the session filename scheme |
| [Frontend](frontend.md) | App shell, shared form component, project and agent pages | When changing navigation, forms or how the backend address is resolved |
| [Frontend chat](frontend-chat.md) | The streaming chat UI, workflow chat panel and stats drawer | When changing how events are rendered in the browser |
| [Workflow builder](frontend-workflow-builder.md) | The visual workflow editor and its compile payload | When changing the graph canvas or the compile call |
| [Dashboards](frontend-dashboards.md) | Read-only views of agent-written dashboards | When changing the dashboard pages or their database |

## Where to start

- To understand the pieces, read [Backend](backend.md) then [Pod servers](pods.md).
- To add or change an endpoint, read [Contracts and recipes](contracts-and-recipes.md) first: the pod path, the backend forward and the `/internal` callback must change together.
- To change what an agent is, read [`agents/`](../agents/entry.md) and the two translators in `runtime/src/agents.ts` and `runtime/src/workflow-manager.ts`.

## Gotchas

- There are three copies of the agent routes (`otto-backend/src/routes/agents.ts`, `runtime/src/routes.ts`, `observability/src/routes.ts`) that have already diverged, and two near-copy workflow managers.
- The backend has no authentication and no error-handling middleware; the pods share a single bearer token with no project scoping.
- The checked-in `otto-frontend/dist/` folder is not tracked by git, and a local copy contains `localhost:4000` baked in.
- `otto-backend/src/routes/knowledge-graphs.ts` is never mounted and imports a module that does not exist, so the frontend's knowledge-graph calls have no server side.

## Relevant tests

None. `otto-backend/`, `otto-frontend/`, `runtime/`, `observability/` and `common/` contain no test files and no `test` script. See [Testing](../testing.md).
