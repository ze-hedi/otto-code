# Knowledge graph (C++, TypeScript)

A code knowledge graph in Memgraph, built by the **knowledge graph creator** agent and
read by the **code explorer** agent. One process serves:

- **MCP** at `http://localhost:8100/mcp/` for agents (stateless HTTP, so no session expires)
- **MCP for extractor sub-agents** at `http://localhost:8100/mcp-extractor/`: only
  `upsert_class`, `get_class`, `list_classes` and `query_graph`, so a sub-agent cannot open,
  finalize or delete anything
- **MCP for explorer agents** at `http://localhost:8100/mcp-reader/`: only the read tools
  (`graph_status`, `search_graph`, `get_class`, `list_classes`, `query_graph`)
- a **REST API** at `http://localhost:8100/` for people (docs at `/docs`)

## Run

```bash
docker compose up -d                                    # Memgraph :7687, Lab http://localhost:3000
uv run uvicorn app.main:app --host 127.0.0.1 --port 8100
uv run pytest                                           # needs Memgraph running
```

meri-code agents don't use the HTTP server: each one starts its own MCP server over stdio,
with the same three tool sets (`all`, `extractor`, `reader`), and stops it when it exits.
Only Memgraph must be running:

```bash
uv run python -m app.stdio reader                       # what agents-cards/planner.json runs
```

Open Lab at http://localhost:3000 and connect to `memgraph:7687` to browse a graph, e.g.
`MATCH (c:Class {graph: "benders_decomposition"})-[r:USES]->(t) RETURN c, r, t`.

If Docker cannot pull images because the daemon is configured to use the RTE proxy while
you are off that network, download them directly and load them:

```bash
python3 -I scripts/pull_image.py memgraph/memgraph 3.14.0 /tmp/memgraph.tar && docker load -i /tmp/memgraph.tar
python3 -I scripts/pull_image.py memgraph/lab 3.14.2 /tmp/lab.tar && docker load -i /tmp/lab.tar
```

## Model

Memgraph Community has a single database, so every graph is a set of nodes tagged with
`graph: <name>`, plus one `(:Graph {name, source_root, commit})` record per graph.

```
(:Namespace) <-[:USES]- (:Class) -[:USES {kinds}]-> (:Class)
                          |    \
               [:HAS_METHOD]  [:HAS_ATTRIBUTE]
                     v              v
                 (:Method)     (:Attribute)
```

| Node | Properties |
|---|---|
| Class | `qualified_name` (key), `name`, `namespace`, `kind`, `file`, `line`, `description`, `template_params`, `stub` |
| Method | `name`, `signature`, `return_type`, `visibility`, `file`/`line` (definition), `decl_file`/`decl_line` (declaration), `description` |
| Attribute | `name`, `type`, `visibility`, `file`, `line`, `description` |
| Namespace | `name` |

`USES.kinds` lists how a class uses another: `inherits`, `member`, `signature`, `body`.
`std` and a class's own namespace are never recorded. A `stub` class is a USES target that has
not been written yet; `finalize_graph` merges or removes stubs.

Every `file:line` is checked against the source when written. If a line does not contain the
name, the write is rejected and the error lists the lines where the name actually is.

## MCP tools

| Tool | Does |
|---|---|
| `open_graph(name, source_root?)` | Load the graph if it exists, else create it. Returns `mode` (`build`/`update`), the synced commit, and stats |
| `graph_status(graph)` | Synced commit vs HEAD, the source files changed since (committed, uncommitted, deleted or new) and the classes with a location in them |
| `upsert_class(graph, cls)` | Write one class with its methods, attributes, uses and namespaces (replaces what the class had) |
| `delete_class(graph, qualified_name)` | Remove a class and its members |
| `list_classes(graph, files?, namespace?)` | Class rows; `files` returns the classes touching those files |
| `get_class(graph, qualified_name)` | Full view of a class, including `used_by` |
| `search_graph(graph, query, node?, limit?)` | Classes, methods, attributes and namespaces by name (`BendersBase::Run`) or description words (`optimality gap`), name matches first, each with its `file:line` |
| `finalize_graph(graph, commit?, paths?)` | Merge stubs, report unresolved stubs and classes missing from the graph, record the commit |
| `query_graph(graph, cypher, params?)` | Read-only Cypher; `$graph` is bound |

## REST

`GET /graphs`, `POST /graphs`, `GET|DELETE /graphs/{g}`, `GET /graphs/{g}/status`,
`GET /graphs/{g}/search?q=&node=&limit=`, `GET|POST /graphs/{g}/classes`,
`GET|DELETE /graphs/{g}/classes/{qualified_name}`, `POST /graphs/{g}/finalize`,
`POST /graphs/{g}/query`. Deleting a graph is only possible here, not through MCP.

For the web app's graph view (`/projects/<id>/knowledge-graph`, through the backend's
`/knowledge-graphs` proxy):

- `GET /graphs/{g}/overview`: the whole graph in one payload, with no row limit: every class
  with its methods, attributes and used namespaces, every `USES` edge with its kinds, the namespaces
  (`declared`: declared in the repository, as opposed to a library's), and `repo` (HEAD and how many
  commits it is ahead of the synced commit; null if the source root is not a git repository).
- `GET /graphs/{g}/source?file=&line=&context=`: lines around a location, only inside the repository.

## The agents

`agent/` holds the agents' prompts and their register scripts, which create each agent in the
otto web app, or update it if it already exists.

### Knowledge graph creator

```bash
uv run python agent/register.py      # defaults: Benders_decomposition, graph benders_decomposition, cpp
uv run python agent/register.py --lang typescript --repo /home/bouchehdahed/code/otto_code \
  --graph otto_agents --src "agents otto-backend/src otto-frontend/src observability_tool"
```

The prompts are language-neutral. `--lang` attaches a skill (`agent/skills/<lang>/SKILL.md`) to
both agents: what a node is in that language (C++: class, struct; TypeScript: class,
interface, service = a function outside any class), the inventory commands, batching and the
payload rules.

- The orchestrator (`knowledge-graph-creator.md`) reads `wiki/entry.md` and the
  overview page it points to, lists the nodes, and sends batches of files to the
  `class_extractor` sub-agent (`class-extractor.md`), up to 4 in parallel.
- It finishes with `finalize_graph`. In update mode it re-extracts only the classes touched by
  `git diff <synced commit>..HEAD`.
- `uv run python -m scripts.audit <graph>` re-checks every stored location against the code and samples
  descriptions.

### Code explorer

A read-only agent that answers questions about the code: where something is, how it works,
what a change would touch. It uses the graph and the wiki to know where to look, reads only
those lines, and searches the code itself (`rg`, `find`) only when they don't have the answer.

```bash
uv run python agent/register_explorer.py   # defaults: Benders_decomposition, graph benders_decomposition, wiki/
```

- It connects to `/mcp-reader/`, so it cannot change the graph.
- It checks freshness once per conversation (`graph_status`, plus the wiki's `**Commit:**`
  against `git diff`) and re-locates lines with `grep -n` in files changed since.
- The graph holds classes only: free functions, enums, macros, call sites, tests and build
  files always go through the wiki or a search of the code.
- The prompt (`code-explorer.md`) also works when the agent is used as a sub-agent: give it
  one question per task.
