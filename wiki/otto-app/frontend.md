---
title: Frontend
sources:
  - otto-frontend/vite.config.ts
  - otto-frontend/index.html
  - otto-frontend/src/main.tsx
  - otto-frontend/src/App.tsx
  - otto-frontend/src/components/AgentFormContent.tsx
  - otto-frontend/src/pages/ProjectsPage.tsx
  - otto-frontend/src/pages/CreateProjectForm.tsx
  - otto-frontend/src/pages/ProjectHomePage.tsx
  - otto-frontend/src/pages/AgentsListPage.tsx
  - otto-frontend/src/pages/CreateAgentForm.tsx
  - otto-frontend/src/pages/EditAgentForm.tsx
  - otto-frontend/src/pages/HomePage.tsx
last_commit: 9c6b0e2
---

# Frontend

**Summary:** The React 19 + Vite single-page app: create projects and agents, manage sessions, and navigate into the chat, workflow-builder, dashboard and knowledge-graph views. All data comes from the backend at `http://${process.env.OTTO_NODE_ADDR}`.
**Main code:** `otto-frontend/vite.config.ts`, `otto-frontend/index.html`, `otto-frontend/src/main.tsx`, `otto-frontend/src/App.tsx`, `otto-frontend/src/components/AgentFormContent.tsx`, `otto-frontend/src/pages/ProjectsPage.tsx`, `otto-frontend/src/pages/CreateProjectForm.tsx`, `otto-frontend/src/pages/ProjectHomePage.tsx`
**Parent:** [Web App](entry.md)
**Related:** [Frontend chat](frontend-chat.md), [Workflow builder](frontend-workflow-builder.md), [Backend routes](backend-routes.md)

## Purpose

The frontend is a React 19 + Vite single-page app that provides the browser UI for Otto. It lets you create projects and agents, manage their sessions, and navigate into the chat, workflow-builder, dashboard, and knowledge-graph views. All data comes from the backend at `http://${process.env.OTTO_NODE_ADDR}`, which Vite injects at build time.

## How it works

1. `src/main.tsx` mounts the app inside a `BrowserRouter`; `src/App.tsx` defines all routes.
2. Each page fetches from the backend with `fetch`. There is no shared API client or state library — state is local `useState` per page.
3. The project/agent forms are driven by the shared `AgentFormContent` component, which POSTs or PUTs to `/agents`.

## Key code

- `otto-frontend/src/main.tsx` — React entry point; wraps `App` in `StrictMode` and `BrowserRouter`.
- `otto-frontend/src/App.tsx` — the route table: `/` (projects), `/projects/new`, `/projects/:projectId` (home), `/projects/:projectId/agents`, `/create`, `/agents/:agentId/edit`, `/chat/:agentId`, `/workflows`, `/workflows/:workflowId`, and `/dashboards`, `/dashboards/:dashboardId`. `WorkflowRedirect` maps the old `/workflow` path to `/workflows`.
- `otto-frontend/src/components/AgentFormContent.tsx` — the shared agent create/edit form. Collects name, description, model (from a fixed list plus a custom option), system prompt, playground, thinking level, built-in tools (`read`/`bash`/`edit`/`write`), an extra `clarify` tool, tool guardrails, MCP servers, and volatile sub-agents. Submits `POST /agents` (create) or `PUT /agents/:id` (edit). Also has a read-only mode for viewing agent config.
- `otto-frontend/src/pages/ProjectsPage.tsx` — the landing page; lists project cards with delete, and links to `/dashboards` and the create form.
- `otto-frontend/src/pages/CreateProjectForm.tsx` — collects name, playground path, and description; POSTs to `/projects`.
- `otto-frontend/src/pages/ProjectHomePage.tsx` — a project's landing page with cards for Agents, Workflows, and the Knowledge Graph.
- `otto-frontend/src/pages/AgentsListPage.tsx` — lists agents in a project, with a sessions popup (list/load/delete sessions, start a new chat), plus edit, version history and delete actions.
- `otto-frontend/src/components/VersionsPopup.tsx` — a version tree for any document under `${baseUrl}/versions`. Each row lists the changed paths; expanding it fetches the version and its parent to show old → new values and a line diff for long text, with "View full config" and "Restore". Branches made after a restore are indented under the main line. `renderDetails` replaces the per-op view.
- `otto-frontend/src/components/AgentVersionsPopup.tsx` — an agent's version tree (opened from the history icon on its card).
- `otto-frontend/src/components/WorkflowVersionsPopup.tsx` — a workflow's version tree (History button on the workflow page). Graph changes are shown in words: nodes and links added or removed, nodes moved.
- `otto-frontend/src/pages/CreateAgentForm.tsx` / `EditAgentForm.tsx` — thin wrappers around `AgentFormContent`. `CreateAgentForm` locks the playground to the project path; `EditAgentForm` loads the existing config first.
- `otto-frontend/src/pages/HomePage.tsx` — an unused, legacy page. It links to `/agents` and `/workflow`, which no longer exist in the route table.

## Data & config

- Backend base URL: every page and component builds `http://${process.env.OTTO_NODE_ADDR}`. `vite.config.ts` reads the repo-root `.env` with `loadEnv(mode, '..', '')` and injects the value through `define`, defaulting to `localhost:4000`. `src/env.d.ts` declares the global for TypeScript.
- There is no Vite dev proxy, so browser requests go directly cross-origin to that host.
- `src/index.css` holds the design tokens and `src/ui.css` the shared class-based primitives; page CSS only holds page-specific rules.

## Gotchas

- There is no `GET /projects/:id` endpoint; pages fetch the full project list and find the project by id client-side.
- `HomePage.tsx` is dead code — it is not wired into the router and its links point to removed routes.
- `AgentFormContent` hardcodes the built-in tool list and the model list, so the UI only exposes those options even though the backend accepts arbitrary values.

## Failure paths

Every URL is built from one build-time constant, so a wrong `OTTO_NODE_ADDR` breaks every call at once and needs a rebuild. A failed pod request surfaces as the backend's 502 text; a dropped SSE stream leaves the chat page busy until it remounts. `RuntimeGate.tsx` starts a pod once per role and caches success forever, so a pod stopped later is only restarted by the next proxied call.

## Relevant tests

None; there is no test runner, no `@testing-library` and no `jsdom` dependency here. See [Testing](../testing.md).

## Where to make changes

| Task | Files and symbols |
|---|---|
| Change the backend address | `otto-frontend/vite.config.ts` (`define`) and `src/env.d.ts`; rebuild required |
| Add a page or route | `src/App.tsx` |
| Change the model list offered in forms | `src/models.ts` — the model must also exist in `runtime/models.json` |
| Change how pods are started from the UI | `src/components/RuntimeGate.tsx` |
