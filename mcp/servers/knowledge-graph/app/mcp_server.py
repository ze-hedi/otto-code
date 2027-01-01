"""MCP tools for agents. Thin wrappers over app.store; KGError becomes a tool error.

Three servers share the tools:
- `mcp` (all tools) for the orchestrator and people's agents
- `extractor_mcp` (write and read classes only) for extractor sub-agents, so they cannot open,
  finalize or delete anything whatever their prompt says.
- `reader_mcp` (read only) for explorer agents: they cannot change a graph, and the guidelines of
  the write tools stay out of their prompt.

Optional string parameters carry `min_length`: pi-ai coerces an explicit `null` to the first
`anyOf` branch that validates, so without it `null` would arrive as "".
"""

from collections.abc import Awaitable, Callable
from typing import Annotated, Any, Literal

from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from pydantic import Field

from app import store
from app.models import ClassIn

mcp = FastMCP("knowledge-graph")
extractor_mcp = FastMCP("knowledge-graph-extractor")
reader_mcp = FastMCP("knowledge-graph-reader")

GraphName = Annotated[str, Field(description="The graph's name, e.g. benders_decomposition.")]


def tool(*servers: FastMCP) -> Callable:
    def register(fn: Callable) -> Callable:
        for server in servers:
            server.tool(fn)
        return fn

    return register


async def _guard(call: Awaitable[Any]) -> Any:
    try:
        return await call
    except store.KGError as e:
        raise ToolError(str(e)) from e


@tool(mcp)
async def open_graph(
    source_root: Annotated[
        str | None,
        Field(
            min_length=1,
            description="Absolute path of the repository. Required when the graph is new, or "
            "when no name is given.",
        ),
    ] = None,
    name: Annotated[
        str | None,
        Field(
            min_length=1,
            description="Graph name, snake_case (e.g. benders_decomposition). Leave it out to "
            "use the graph bound to source_root.",
        ),
    ] = None,
) -> dict:
    """Create or load a knowledge graph.

    With only source_root, you get the graph bound to that repository; on first use it is
    created and named after the repository folder. With a name, that graph is loaded or created.
    If the graph exists you get its stats, the commit it was last synced to, and
    `mode: "update"` (or `"build"` when no run has finished yet). The returned `graph` is the
    name every other tool takes.

    ---pi-agent---
    snippet: open_graph(source_root, name?): load the repository's graph, or create it; returns its name, mode (build/update), synced commit, stats
    guidelines:
      - Call open_graph before any other knowledge-graph tool, and pass the `graph` name it returns to every later call.
    ---
    """
    return await _guard(store.open_graph(name, source_root))


@tool(mcp, reader_mcp)
async def find_graph(
    source_root: Annotated[
        str, Field(min_length=1, description="Absolute path of the repository.")
    ],
) -> dict:
    """Find the knowledge graph of a repository without creating one. Returns the `graph` name
    every other tool takes, the commit it was synced to and its stats, or an error when the
    repository has no graph.

    ---pi-agent---
    snippet: find_graph(source_root): the repository's graph name, synced commit and stats; an error if it has no graph
    guidelines:
      - Call find_graph before any other knowledge-graph tool and pass the `graph` it returns to every later call. If the repository has no graph, use read and bash instead.
    ---
    """
    return await _guard(store.find_graph(source_root))


@tool(mcp, reader_mcp)
async def graph_status(graph: GraphName) -> dict:
    """Where the graph stands against the code: the commit it was synced to, the repository's
    HEAD, the source files changed since that commit (committed, uncommitted, deleted or new) and
    the classes with a location in those files (`stale_classes`). Their stored lines may have
    moved; everything else matches the synced commit.

    ---pi-agent---
    snippet: graph_status(graph): synced commit vs HEAD, source files changed since, classes whose stored lines may have moved
    ---
    """
    return await _guard(store.graph_status(graph))


@tool(mcp, extractor_mcp)
async def upsert_class(graph: GraphName, cls: ClassIn) -> dict:
    """Write one C++ class or struct with its methods, attributes, uses and namespaces.

    Replace semantics: the class's methods, attributes and outgoing USES become exactly what
    you send. USES edges from other classes to it are kept. Every file:line is checked against
    the source; if one is wrong nothing is written and the error says where the name really is.
    USES targets may be short names: they resolve to the unique class with that name, or to a
    placeholder until that class is written.

    ---pi-agent---
    snippet: upsert_class(graph, cls): write one complete class; every file:line is verified against the code
    guidelines:
      - Take every line number from `grep -n` or `cat -n` output. Never count lines yourself.
      - Always send the complete class: methods, attributes, uses or namespaces you leave out are deleted.
      - If the call is rejected, fix the listed locations with the hints and send the full class again.
    ---
    """
    return await _guard(store.upsert_class(graph, cls))


@tool(mcp)
async def delete_class(
    graph: GraphName,
    qualified_name: Annotated[str, Field(description="e.g. Output::JsonWriter")],
) -> dict:
    """Delete a class with its methods and attributes.

    ---pi-agent---
    snippet: delete_class(graph, qualified_name): delete a class that no longer exists in the code
    guidelines:
      - Only delete classes that were removed from the code, or wrong placeholders.
    ---
    """
    return await _guard(store.delete_class(graph, qualified_name))


@tool(mcp, extractor_mcp, reader_mcp)
async def list_classes(
    graph: GraphName,
    files: Annotated[
        list[str] | None,
        Field(
            description="Repo-relative files: keep classes declared there or with a method "
            "or attribute located there."
        ),
    ] = None,
    namespace: Annotated[
        str | None, Field(min_length=1, description="Keep classes of this namespace.")
    ] = None,
    include_stubs: bool = True,
) -> list[dict]:
    """List classes: qualified name, kind, file, line, stub flag, method and attribute counts.

    ---pi-agent---
    snippet: list_classes(graph, files?, namespace?): what the graph already has; with files, the classes touching those files
    ---
    """
    return await _guard(store.list_classes(graph, files, namespace, include_stubs))


@tool(mcp, extractor_mcp, reader_mcp)
async def get_class(
    graph: GraphName,
    qualified_name: Annotated[str, Field(description="e.g. BendersBase")],
) -> dict:
    """Everything stored about one class: properties, methods, attributes, the classes and
    namespaces it uses, and the classes that use it (used_by).

    ---pi-agent---
    snippet: get_class(graph, qualified_name): full stored view of one class, including used_by
    ---
    """
    return await _guard(store.get_class(graph, qualified_name))


@tool(mcp, reader_mcp)
async def search_graph(
    graph: GraphName,
    query: Annotated[
        str,
        Field(
            min_length=1,
            description="A name (`BuildCut`, `BendersBase::Run`, `x_cut`) or a few keywords "
            "(`optimality gap`).",
        ),
    ],
    node: Annotated[
        Literal["class", "method", "attribute", "namespace"] | None,
        Field(description="Only this kind of node."),
    ] = None,
    limit: Annotated[int, Field(ge=1, le=100)] = 20,
) -> dict:
    """Find classes, methods, attributes and namespaces by name or by the words of their
    description. A word matches the qualified name (`Owner::name`), the description, or the
    signature/type. Hits with every word come first (the others are marked `partial`), name
    matches before description matches. Methods give the definition's file:line and, when it
    differs, the declaration's decl_file:decl_line.

    ---pi-agent---
    snippet: search_graph(graph, query, node?): find classes, methods, attributes or namespaces by name or by words of their description; returns file:line
    ---
    """
    return await _guard(store.search_graph(graph, query, node, limit))


@tool(mcp)
async def finalize_graph(
    graph: GraphName,
    commit: Annotated[
        str | None,
        Field(min_length=7, description="`git rev-parse --short HEAD` of the code you read."),
    ] = None,
    paths: Annotated[
        list[str] | None,
        Field(
            description="Repo-relative directories to scan for missing classes (default: the "
            "top-level directories of the graph's files)."
        ),
    ] = None,
) -> dict:
    """Finish a build or update run.

    Merges placeholders into the real classes they name, removes placeholders no class uses,
    reports placeholders still unresolved (with who references them and candidate classes),
    scans the code for class definitions the graph lacks, and records `commit` as the commit
    the graph reflects.

    ---pi-agent---
    snippet: finalize_graph(graph, commit?, paths?): merge placeholders, report unresolved and missing classes, record the commit
    guidelines:
      - Pass a commit only after a complete build or update run: it marks the whole graph as synced to that commit. After a partial run (one folder, a pilot) call it without a commit.
      - When `clean` is false, fix what it reports and call it again.
    ---
    """
    return await _guard(store.finalize_graph(graph, commit, paths))


@tool(mcp, extractor_mcp, reader_mcp)
async def query_graph(
    graph: GraphName,
    cypher: Annotated[str, Field(description="Read-only Cypher. Filter nodes on {graph: $graph}.")],
    params: Annotated[dict | None, Field(description="Query parameters.")] = None,
) -> dict:
    """Run a read-only Cypher query; `$graph` is bound to the graph name. At most 200 rows.
    Example: MATCH (c:Class {graph: $graph})-[r:USES]->(t:Class) RETURN c.qualified_name,
    r.kinds, t.qualified_name

    ---pi-agent---
    snippet: query_graph(graph, cypher, params?): read-only Cypher over the graph ($graph is bound)
    ---
    """
    return await _guard(store.query_graph(graph, cypher, params))
