---
title: Knowledge graph
sources:
  - mcp/servers/knowledge-graph/app/main.py
  - mcp/servers/knowledge-graph/app/mcp_server.py
  - mcp/servers/knowledge-graph/app/store.py
  - mcp/servers/knowledge-graph/app/models.py
  - mcp/servers/knowledge-graph/agent/register.py
  - mcp/servers/knowledge-graph/agent/register_explorer.py
  - mcp/servers/knowledge-graph/README.md
  - mcp/servers/knowledge-graph/pyproject.toml
  - mcp/servers/knowledge-graph/docker-compose.yml
  - kg-creator.json
  - tui/src/agent-config.ts
last_commit: fb79230
---

# Knowledge graph

**Summary:** `mcp/servers/knowledge-graph/` is a FastAPI service that stores a code graph — classes, methods, attributes, namespaces — in Memgraph and serves it two ways: a REST API for UIs and three stateless MCP endpoints for agents. Since the last update it can also open a graph by repository path (`source_root`) instead of by name.
**Main code:** `mcp/servers/knowledge-graph/app/main.py`, `mcp/servers/knowledge-graph/app/mcp_server.py`, `mcp/servers/knowledge-graph/app/store.py`, `mcp/servers/knowledge-graph/app/models.py`, `mcp/servers/knowledge-graph/agent/register.py`, `mcp/servers/knowledge-graph/agent/register_explorer.py`, `kg-creator.json`, `tui/src/agent-config.ts`
**Parent:** [Otto Code wiki](entry.md)
**Related:** [meri-code-web](meri-code-web.md), [Configuration](configuration.md), [Skills and MCP](agent-loop/skills-and-mcp.md), [Testing](testing.md)

## Purpose

An agent that reads a large codebase benefits from a stored map of its classes and their dependencies. This service is that store: Memgraph holds the graph, and the same process exposes it to the two kinds of client this repository has — the [terminals' agents](tui.md) over MCP, and the [graph viewer](meri-code-web.md) over REST.

One process, one port. It is started with `uv run uvicorn app.main:app --port 8100`; Memgraph runs behind it on `7687` with Memgraph Lab on `3000` (`docker-compose.yml`).

## How it works

### A graph belongs to a repository

Each graph is one `(:Graph {name, source_root, commit, created_at, updated_at})` node. `source_root` is the absolute path of the repository the graph describes, and it is the base directory for every source-file operation: writing a class, reading source lines, finalising, status and queries all build a source tree from it. `GET /graphs/{graph}/source` only returns lines inside that repository.

Opening a graph does not need a name any more:

1. `store.open_graph(name=None, source_root=None)` raises `pass a graph name, or source_root to use the repository's graph` when given neither.
2. With only a `source_root`, `_name_for_root` normalises the path (`~`, symlinks and trailing slashes) and looks for the oldest `:Graph` node with that `source_root`. If one exists, its name is used.
3. Otherwise a name is derived from the folder name: lowercased, non-alphanumerics collapsed to `_`, a `g_` prefix when it does not start with a letter, cut to 60 characters, and suffixed `_2`, `_3`, … while that name already belongs to another repository.
4. An explicit name must match `^[a-z][a-z0-9_]{0,63}$`. If the graph already exists and the caller passed a *different* `source_root`, the stored one is kept and a `notes` entry says so.

There is no route that filters graphs by `source_root`: `GET /graphs` returns every graph with its properties, and clients (such as the viewer) filter themselves.

### REST API

| Route | What it does |
|---|---|
| `GET /health` | Round-trips a query against Memgraph |
| `GET /graphs` | Every graph with stats |
| `POST /graphs` | Open or create; body `{ name?, source_root? }` — the name is optional |
| `GET /graphs/{graph}` | Load an existing graph |
| `DELETE /graphs/{graph}` | Drop a graph and its nodes (REST only; no MCP tool) |
| `GET /graphs/{graph}/status` | Synced commit vs HEAD, changed files, stale classes |
| `GET /graphs/{graph}/search` | `q`, `node`, `limit` |
| `GET /graphs/{graph}/overview` | The whole graph in one payload, plus repository info |
| `GET /graphs/{graph}/source` | `file`, `line`, `context` — a source snippet inside the repository |
| `GET` / `POST /graphs/{graph}/classes` | List with `file`/`namespace` filters; `upsert_class` |
| `GET` / `DELETE /graphs/{graph}/classes/{qualified_name}` | Full class view; delete |
| `POST /graphs/{graph}/finalize` | Merge placeholders, report unresolved stubs, record the commit |
| `POST /graphs/{graph}/query` | Read-only Cypher |

`store.KGError` becomes JSON `{"error": …}` with 404 for a missing graph and 400 otherwise.

### MCP endpoints

Three stateless FastMCP apps are mounted on the same process, each with a narrower tool set so a sub-agent cannot do more than its prompt asks:

| Mount | Server | Tools |
|---|---|---|
| `/mcp/` | `knowledge-graph` | all nine |
| `/mcp-extractor/` | `knowledge-graph-extractor` | `upsert_class`, `list_classes`, `get_class`, `query_graph` |
| `/mcp-reader/` | `knowledge-graph-reader` | `graph_status`, `search_graph`, `get_class`, `list_classes`, `query_graph` |

| Tool | Servers | What it does |
|---|---|---|
| `open_graph(source_root?, name?)` | all | Resolve or create a graph; returns the name every later call must pass |
| `graph_status(graph)` | all, reader | Synced commit vs HEAD, changed files, stale classes |
| `upsert_class(graph, cls)` | all, extractor | Write one class with methods, attributes, uses and namespaces; verifies each `file:line` |
| `delete_class(graph, qualified_name)` | all | Delete a class and its members |
| `list_classes(graph, files?, namespace?)` | all, extractor, reader | Class rows, optionally filtered |
| `get_class(graph, qualified_name)` | all, extractor, reader | Full stored view of one class, including `used_by` |
| `search_graph(graph, query, node?, limit?)` | all, reader | Name and description search |
| `finalize_graph(graph, commit?, paths?)` | all | Merge placeholders, report unresolved stubs, record the commit |
| `query_graph(graph, cypher, params?)` | all, extractor, reader | Read-only Cypher, `$graph` bound, row-capped |

`open_graph` now takes `source_root` first and both arguments are optional; its description tells the model to call it before any other tool and to pass the returned `graph` name to every later call.

### How the tool text reaches the model

Each MCP tool description ends with a `---pi-agent---` block holding a `snippet:` line and `guidelines:` bullets. The agent loop strips that block off the provider-facing description and turns it into `promptSnippet` and `promptGuidelines`, so the text appears in the `## Available tools ##` section of the system prompt instead of in the tool description. See [Skills and MCP](agent-loop/skills-and-mcp.md).

### Registering the agents that build graphs

`agent/register.py` creates or updates the graph-creator agent in the web app (`POST`/`PUT http://localhost:4000/agents`) from two prompt templates, the `--lang` skill folder, and MCP URLs on `--kg-url`. Its newer `--tui FILE` mode instead writes a TUI agent config:

- `to_tui` maps `thinkingLevel` to `generation.reasoningEffort`, drops the web agent's compaction and main-agent playground, turns `promptGuidelines` into a sub-agent's `guidelines`, and emits the shared `denyBash` list (`rm -rf /`, `git push --force`, `git reset --hard`) as `permissions`.
- `tui_servers` rewrites `{name: url}` into `{name: {url, callTimeoutMs?}}`, giving the main agent's knowledge-graph server 300 s per call because `finalize_graph` on a large repository can take longer than the 60 s default.
- `agent/register_explorer.py` registers the companion code-explorer agent against `/mcp-reader/`.

`kg-creator.json` at the repository root is the resulting shape for the terminal UI: one `knowledge_graph` server at `http://localhost:8100/mcp/` with `callTimeoutMs: 300000`, one `class_extractor` sub-agent at `http://localhost:8100/mcp-extractor/`, `{{REPO}}` in the prompts and in the sub-agent's playground.

## Key components

| Name | Location | Role |
|---|---|---|
| `store.open_graph` | `mcp/servers/knowledge-graph/app/store.py` | Load or create a graph; resolves a name from `source_root` |
| `_name_for_root` | `mcp/servers/knowledge-graph/app/store.py` | `source_root` → existing graph name, or a fresh one |
| `GraphIn` | `mcp/servers/knowledge-graph/app/models.py` | REST body for `POST /graphs`; `name` is optional |
| `@tool(*servers)` | `mcp/servers/knowledge-graph/app/mcp_server.py` | Registers one function on several FastMCP servers |
| `to_tui`, `tui_servers` | `mcp/servers/knowledge-graph/agent/register.py` | Web agent config → TUI agent config |

## Configuration

| Name | Default | Read at | Effect |
|---|---|---|---|
| server port | `8100` | `app/main.py`, `agent/register.py` | REST and all three MCP mounts |
| `--kg-url` | `http://localhost:8100` | `agent/register.py` | Base for the MCP URLs written into generated configs |
| `--backend` | `http://localhost:4000` | `agent/register.py` | Web backend used when upserting the agent |
| `--lang` | `cpp` | `agent/register.py` | Picks the skill folder and the prompt wording |
| `--model` | `openrouter/moonshotai/kimi-k3` | `agent/register.py` | Model put in the generated agent |
| `GRAPH_NAME_RE` | `^[a-z][a-z0-9_]{0,63}$` | `app/models.py` | Rejects any explicit name that is not snake_case |
| derived name | folder name, snake_case, ≤60 chars, `_2`… on clash | `app/store.py` | The name stored on the graph node |

## Edge cases and unusual behavior

- `README.md` still documents `open_graph(name, source_root?)`; the code is `(source_root?, name?)`. The README is the stale one.
- `source_root` is normalised, so `/repo`, `/repo/` and `~/repo` all map to one graph; two repositories with the same folder name get two graphs, the second `<base>_2`.
- Passing a different `source_root` with an existing name never moves a graph; the stored path is kept and reported in `notes`.
- The lookup takes the oldest graph when several share a `source_root` (ordered by `created_at`).
- `DELETE /graphs/{graph}` has no MCP equivalent, and `open_graph` is not exposed on the extractor or reader mounts, so a sub-agent cannot create, delete or finalise anything whatever its prompt says.
- `kg-creator.json` is not a verbatim `register.py --tui` output: it has no `skills` key and keeps `{{REPO}}` in its prompts where `register.py` would render concrete values, and its prompts are written for C++ (inferred from the differences between the two).
- The server's own tests skip the whole package when Memgraph does not answer on `localhost:7687`, including the one test file that needs no database.

## Open questions

- Whether the MCP mounts answer without the trailing slash; the mounts are declared as `/` under each prefix and the configs use the trailing-slash form, but the redirect behaviour was not observed.
- Whether `db.ensure_schema` enforces uniqueness of `source_root` or only of `name`; `app/db.py` was not examined.
- Whether `kg-creator.json` was produced by `register.py --tui` and then hand-edited, or copied from the web app's stored agent.
- The six other servers under `mcp/servers/` (`arxiv`, `gmail`, `project-dashboard`, `semantic-scholar`, `task-manager`, `tavily`) and the gateway and nginx configuration are not documented in this wiki.
