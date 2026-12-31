---
title: Web App
sources:
  - otto-backend/**
  - otto-frontend/**
---

# Web App

The web app is the browser-based front end for the Otto agentic platform. It has two halves: an Express + MongoDB backend (`otto-backend`) and a React + Vite frontend (`otto-frontend`). The backend persists projects, agents, workflows and their versions in MongoDB, and runs each project's agents in a Kubernetes pod that it proxies HTTP and SSE requests to. The frontend is the UI for creating projects and agents, chatting with agents, designing workflow graphs, and inspecting knowledge graphs, dashboards and observability data.

## How to run

- **Backend:** `cd otto-backend && npm install && npm run dev` — starts Express on port 4000. Requires MongoDB at `mongodb://localhost:27017` and a `.env` at the repo root with the API keys for the models you use (`DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_API_KEY`, `OPENROUTER_API_KEY`).
- **Frontend:** `cd otto-frontend && npm install && npm run dev` — starts the Vite dev server. It calls the backend at `http://${OTTO_NODE_ADDR}`, read from the repo-root `.env` (or the shell) at build time and defaulting to `localhost:4000`.

## Parts

- [Backend](backend.md) — the Express control plane: MongoDB layer, per-project pod orchestration, proxying and versioning.
- [Backend routes](backend-routes.md) — the REST and SSE endpoints.
- [Backend workflows](backend-workflows.md) — workflow compilation and execution.
- [Frontend](frontend.md) — the app shell, shared form component, and project/agent management pages.
- [Frontend chat](frontend-chat.md) — the streaming chat UI and workflow chat panel.
- [Workflow builder](frontend-workflow-builder.md) — the visual workflow editor.
- [Dashboards](frontend-dashboards.md) — read-only views of agent-written dashboards.

## How the parts connect

The frontend calls the backend's REST endpoints to create, read, update, and delete projects, agents, and workflows. Chat is streamed over SSE: `POST /agents/:id/chat` and `POST /workflows/run` (plus `/workflows/chat-agent`) stream events that the frontend renders as thinking, text, tool calls, subagents, tool approvals, and clarifications.

The backend does not run agents itself. It keeps configuration and metadata in MongoDB, starts one Kubernetes pod per project (a `main` pod for chat and workflows and an `eval` pod for observability jobs), and proxies HTTP and SSE to them. The pods run the [`RawPiAgent`](../agents/raw-pi-agent.md) and [`Workflow`](../agents/workflow.md) objects documented in the [Agents](../agents/entry.md) section, and call back into the backend on the internal routes for anything they need from the database.
