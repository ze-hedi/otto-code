# Knowledge graph (C++)

A C++ code knowledge graph in Memgraph, built by the **knowledge graph creator** agent.
One process serves:

- **MCP** at `http://localhost:8100/mcp/` for agents (stateless HTTP, so no session expires)
- **MCP for extractor sub-agents** at `http://localhost:8100/mcp-extractor/`: only
  `upsert_class`, `get_class`, `list_classes` and `query_graph`, so a sub-agent cannot open,
  finalize or delete anything
- a **REST API** at `http://localhost:8100/` for people (docs at `/docs`)

## Run

```bash
docker compose up -d                                    # Memgraph :7687, Lab http://localhost:3000
uv run uvicorn app.main:app --host 127.0.0.1 --port 8100
uv run pytest                                           # needs Memgraph running
```

Open Lab at http://localhost:3000 and connect to `memgraph:7687` to browse a graph, e.g.
`MATCH (c:Class {graph: "benders_decomposition"})-[r:USES]->(t) RETURN c, r, t`.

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
| `upsert_class(graph, cls)` | Write one class with its methods, attributes, uses and namespaces (replaces what the class had) |
| `delete_class(graph, qualified_name)` | Remove a class and its members |
| `list_classes(graph, files?, namespace?)` | Class rows; `files` returns the classes touching those files |
| `get_class(graph, qualified_name)` | Full view of a class, including `used_by` |
| `finalize_graph(graph, commit?, paths?)` | Merge stubs, report unresolved stubs and classes missing from the graph, record the commit |
| `query_graph(graph, cypher, params?)` | Read-only Cypher; `$graph` is bound |

## REST

`GET /graphs`, `POST /graphs`, `GET|DELETE /graphs/{g}`, `GET|POST /graphs/{g}/classes`,
`GET|DELETE /graphs/{g}/classes/{qualified_name}`, `POST /graphs/{g}/finalize`,
`POST /graphs/{g}/query`. Deleting a graph is only possible here, not through MCP.

For the web app's graph view (`/projects/<id>/knowledge-graph`, through the backend's
`/knowledge-graphs` proxy):

- `GET /graphs/{g}/overview`: the whole graph in one payload, with no row limit: every class
  with its methods, attributes and used namespaces, every `USES` edge with its kinds, the namespaces
  (`declared`: declared in the repository, as opposed to a library's), and `repo` (HEAD and how many
  commits it is ahead of the synced commit; null if the source root is not a git repository).
- `GET /graphs/{g}/source?file=&line=&context=`: lines around a location, only inside the repository.

## The agent

`agent/` holds the agent's prompts and `register.py`, which creates the agent in the otto web
app, or updates it if it already exists:

```bash
uv run python agent/register.py      # defaults: Benders_decomposition, graph benders_decomposition
```

- The orchestrator (`knowledge-graph-creator.md`) reads `wiki/entry.md` and
  `wiki/architecture.md`, lists the classes, and sends batches of files to the
  `class_extractor` sub-agent (`class-extractor.md`), up to 4 in parallel.
- It finishes with `finalize_graph`. In update mode it re-extracts only the classes touched by
  `git diff <synced commit>..HEAD`.
- `uv run python -m scripts.audit <graph>` re-checks every stored location against the code and samples
  descriptions.

If Docker cannot pull images because the daemon is configured to use the RTE proxy while
you are off that network, download them directly and load them:

```bash
python3 -I scripts/pull_image.py memgraph/memgraph 3.14.0 /tmp/memgraph.tar && docker load -i /tmp/memgraph.tar
python3 -I scripts/pull_image.py memgraph/lab 3.14.2 /tmp/lab.tar && docker load -i /tmp/lab.tar
```
