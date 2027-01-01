---
title: meri-code-web
sources:
  - meri-code-web/package.json
  - meri-code-web/vite.config.ts
  - meri-code-web/index.html
  - meri-code-web/src/main.tsx
  - meri-code-web/src/env.d.ts
  - meri-code-web/src/App.tsx
  - meri-code-web/src/components/AgentEditor.tsx
  - meri-code-web/server/agent-api.ts
  - meri-code-web/tests/agent-api.test.ts
  - tui/src/agent-config.ts
  - meri-code-web/src/KnowledgeGraphPage.tsx
  - meri-code-web/src/kg/types.ts
  - meri-code-web/src/kg/model.ts
  - meri-code-web/src/kg/layout.ts
  - meri-code-web/src/kg/geometry.ts
  - meri-code-web/src/kg/layout-store.ts
  - meri-code-web/src/components/KgSidebar.tsx
  - meri-code-web/src/components/KgDetailsPanel.tsx
  - meri-code-web/src/components/KgClassCard.tsx
  - tui/src/cli.tsx
last_commit: fb79230
---

# meri-code-web

**Summary:** `meri-code --webview` opens a Vite + React 19 app for browsing a repository’s knowledge graph and editing Meri Code’s default agent cards.
**Main code:** `meri-code-web/vite.config.ts`, `meri-code-web/index.html`, `meri-code-web/src/main.tsx`, `meri-code-web/src/App.tsx`, `meri-code-web/src/components/AgentEditor.tsx`, `meri-code-web/server/agent-api.ts`, `meri-code-web/src/KnowledgeGraphPage.tsx`, `meri-code-web/src/kg/types.ts`, `meri-code-web/src/kg/model.ts`, `meri-code-web/src/kg/layout.ts`, `meri-code-web/src/kg/geometry.ts`, `meri-code-web/src/kg/layout-store.ts`, `meri-code-web/src/components/KgSidebar.tsx`, `meri-code-web/src/components/KgDetailsPanel.tsx`, `meri-code-web/src/components/KgClassCard.tsx`
**Parent:** [Otto Code wiki](entry.md)
**Related:** [Knowledge graph](knowledge-graph.md), [TUI](tui.md), [Configuration](configuration.md), [Frontend](otto-app/frontend.md)

## Purpose

The left sidebar switches between the [knowledge graph](knowledge-graph.md) and JSON files in Meri Code’s `agents-cards/` directory. Only the graph depends on the knowledge-graph server. Both views work independently of `otto-frontend` and `otto-backend`.

## Editing agents

Select a file under **Agents**. Use **Settings** for the main agent’s or a subagent’s model, description and system prompt. **JSON** edits the entire card, including tools, permissions and MCP servers. Both tabs share a draft. **Save** (Ctrl/Cmd+S) writes it to disk and **Reload** reads the latest file. Refresh the list beside **Agents** to pick up new files.

The local Vite middleware uses `defaultAgentPaths()` to list regular JSON files and `parseAgentConfig()` to validate saves. The server checks the revision from the editor against the current file before replacing it. It writes the submitted JSON so relative paths and placeholders survive. A running TUI keeps the configuration it already loaded. Switching to an agent pauses live graph polling and preserves the canvas.

## How it works

```text
meri-code --webview                        tui/src/cli.tsx
  -> cliPathsFromArgs() sees --webview     tui/src/agent-config.ts
  -> webview(process.cwd())
       -> checks meri-code-web/node_modules
       -> spawn npx vite --open  (env OTTO_REPO = cwd)
            -> vite.config.ts reads OTTO_REPO and KG_URL
            -> defines __OTTO_REPO__, __KG_URL__; proxies /kg -> :8100
  -> browser opens the dev server on port 5180
       -> main.tsx mounts App with KnowledgeGraphPage and the agent sidebar
       -> GET /api/agents/            -> default filenames and model suggestions
       -> GET or PUT /api/agents/<file> -> read or save one agent card
       -> GET /kg/graphs              -> <kg>/graphs
       -> pick the graph whose source_root == __OTTO_REPO__
       -> GET /kg/graphs/<name>/overview
       -> GET /kg/graphs/<name>/source?file&line   (code in the details panel)
       -> view state saved in localStorage
  -> Ctrl+C stops vite; meri-code waits for it and exits
```

1. **`vite.config.ts` bakes in two constants.** `OTTO_REPO` (default `process.cwd()`) becomes `__OTTO_REPO__`, and `KG_URL` (default `http://localhost:8100`) becomes `__KG_URL__`. It also sets the dev port to `5180` and proxies `/kg` to `KG_URL` with the `/kg` prefix stripped, so `API = "/kg/graphs"` in `src/kg/types.ts` reaches the server's `/graphs` route.
2. **The page picks a graph, not a name.** It lists graphs and filters on `source_root === __OTTO_REPO__` after normalising trailing slashes; `?graph=<name>` overrides the choice. If the server is not reachable the page says so and names `__KG_URL__`.
3. **The model is built from the overview payload.** `src/kg/model.ts` turns one `/overview` response into the groups and nodes the canvas draws: a group per source folder, one lane for namespaces (`@namespaces`), one for unresolved placeholders (`@unresolved`), and only the edges the current settings, hidden classes and collapsed groups allow.
4. **Layout is two ELK passes.** `src/kg/layout.ts` runs `elkjs` (layered, top to bottom) twice — first each group with its internal edges, then the group boxes with the edges between groups. `elkjs` is imported lazily on first use. A later visit keeps saved positions and only places what is new.
5. **The view state is browser-local.** `src/kg/layout-store.ts` writes node and group positions, the collapsed, expanded and hidden sets, and the settings under the `localStorage` key `meri-code-web:layout:<graph>`. `otto-frontend` stores the same thing in the backend's `kg_layouts` document instead.
6. **The details panel reads source.** `KgDetailsPanel` fetches `/kg/graphs/<graph>/source?file=…&line=…` for a snippet; the server only returns lines inside the repository's `source_root`.

## Key components

| Name | Location | Role |
|---|---|---|
| `webview()` | `tui/src/cli.tsx` | Spawns `npx vite --open` in `meri-code-web/` with `OTTO_REPO` |
| `App` | `meri-code-web/src/App.tsx` | Navigation, file loading, drafts and saving |
| `AgentEditor` | `meri-code-web/src/components/AgentEditor.tsx` | Agent and subagent fields and raw JSON |
| `KnowledgeGraphPage` | `meri-code-web/src/KnowledgeGraphPage.tsx` | Graph list, graph choice, fetching, canvas, panels |
| `KgSidebar` | `meri-code-web/src/components/KgSidebar.tsx` | Graph search, relation filters and folder tree |
| `KgDetailsPanel` | `meri-code-web/src/components/KgDetailsPanel.tsx` | Details of the selected class; fetches source lines from the server's `/source` route |
| `KgClassCard` | `meri-code-web/src/components/KgClassCard.tsx` | Card for one class (inferred from the file name) |
| `src/kg/model.ts` | `meri-code-web/src/kg/model.ts` | Overview → groups, nodes and drawn edges |
| `src/kg/layout.ts`, `src/kg/geometry.ts` | `meri-code-web/src/kg/` | ELK layout and box math |
| `src/kg/layout-store.ts` | `meri-code-web/src/kg/layout-store.ts` | Save and restore the layout in `localStorage` |
| `src/kg/types.ts` | `meri-code-web/src/kg/types.ts` | Shared types plus the `API` base path |

## Configuration

| Name | Default | Read at | Effect |
|---|---|---|---|
| `--webview` | off | `tui/src/agent-config.ts`, `tui/src/cli.tsx` | Runs the viewer instead of the TUI; rejected when combined with any other argument |
| `OTTO_REPO` | `process.cwd()` | `meri-code-web/vite.config.ts` | Which repository's graph the page opens |
| `KG_URL` | `http://localhost:8100` | `meri-code-web/vite.config.ts` | Target of the `/kg` dev proxy; also named in the "server not reachable" message |
| dev port | `5180` | `meri-code-web/vite.config.ts` | Chosen away from `otto-frontend`'s port |
| `LIVE_MS` | `5000` | `meri-code-web/src/KnowledgeGraphPage.tsx` | Poll interval while "Live" is on |
| layout key | `meri-code-web:layout:<graph>` | `meri-code-web/src/kg/layout-store.ts` | Saved positions, collapsed/expanded/hidden sets, settings |

## Edge cases and unusual behavior

- `--webview` must be the only argument; `--agent x.json --webview` throws the usage string. It also runs before the TTY check and ends with `process.exit()`, so nothing else in `tui/src/cli.tsx` runs on that path.
- The viewer fails fast with an install hint when `meri-code-web/node_modules` is missing. It runs the **dev server**, not a build: `npm run build` exists, but nothing launches a built bundle, and the `/kg` proxy and agent API run in the dev server.
- Graph selection is a string comparison of `source_root` against the directory the command was started in. A graph built for another path is not found; the page then offers the other graphs as buttons.
- The graph components are separate copies of the viewer in `otto-frontend`. Changes here only affect the local webview.
- The two viewers reach the data differently: this one calls the knowledge-graph server directly, while `otto-frontend` calls `otto-backend`, whose `routes/knowledge-graphs.ts` is not mounted ([Web App](otto-app/entry.md)). So this is the only knowledge-graph UI with a live backend (inferred from those two facts).
- In `meri-code-web/`, `npm test` runs the API tests with the repository’s `tsx` installation. `npm run build` type-checks and bundles the app.

## Open questions

- Whether `meri-code-web` is meant to replace `otto-frontend`'s knowledge-graph page; nothing in the code says so, and the two are side by side today.
- Whether a built bundle is ever served: `__OTTO_REPO__` and `__KG_URL__` survive a build, but the `/kg` proxy does not, so a built page would ask its own origin for `/kg/graphs`.
