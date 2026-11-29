"""One process: REST API for people at /, MCP for agents (stateless HTTP):
/mcp/ has every tool, /mcp-extractor/ only the tools an extractor sub-agent needs,
/mcp-reader/ only the read tools (explorer agents).

Run: uv run uvicorn app.main:app --port 8100
"""

from contextlib import asynccontextmanager

from fastapi import FastAPI, Query, Request
from fastapi.responses import JSONResponse
from fastmcp.utilities.lifespan import combine_lifespans

from app import db, store
from app.mcp_server import extractor_mcp, mcp, reader_mcp
from app.models import ClassIn, FinalizeIn, GraphIn, QueryIn

# Stateless: no MCP session to expire between an agent's tool calls (every tool takes `graph`).
mcp_app = mcp.http_app(path="/", stateless_http=True)
extractor_app = extractor_mcp.http_app(path="/", stateless_http=True)
reader_app = reader_mcp.http_app(path="/", stateless_http=True)


@asynccontextmanager
async def lifespan(_: FastAPI):
    await db.ensure_schema()
    yield
    await db.driver.close()


app = FastAPI(
    title="Knowledge Graph",
    lifespan=combine_lifespans(
        lifespan, mcp_app.lifespan, extractor_app.lifespan, reader_app.lifespan
    ),
)


@app.exception_handler(store.KGError)
async def kg_error(_: Request, e: store.KGError) -> JSONResponse:
    return JSONResponse(
        {"error": str(e)}, status_code=404 if isinstance(e, store.NotFound) else 400
    )


@app.get("/health")
async def health():
    await db.run("RETURN 1 AS ok")
    return {"ok": True}


@app.get("/graphs")
async def list_graphs():
    return await store.list_graphs()


@app.post("/graphs")
async def open_graph(g: GraphIn):
    return await store.open_graph(g.name, g.source_root)


@app.get("/graphs/{graph}")
async def get_graph(graph: str):
    await store._require_graph(graph)
    return await store.open_graph(graph)


@app.delete("/graphs/{graph}")
async def delete_graph(graph: str):
    return await store.delete_graph(graph)


@app.get("/graphs/{graph}/status")
async def graph_status(graph: str):
    return await store.graph_status(graph)


@app.get("/graphs/{graph}/search")
async def search_graph(
    graph: str, q: str, node: str | None = None, limit: int = Query(20, ge=1, le=100)
):
    return await store.search_graph(graph, q, node, limit)


@app.get("/graphs/{graph}/overview")
async def graph_overview(graph: str):
    return await store.graph_overview(graph)


@app.get("/graphs/{graph}/source")
async def read_source(
    graph: str,
    file: str,
    line: int = Query(1, ge=1),
    context: int = Query(12, ge=0, le=200),
):
    return await store.read_source(graph, file, line, context)


@app.get("/graphs/{graph}/classes")
async def list_classes(graph: str, file: list[str] | None = None, namespace: str | None = None):
    return await store.list_classes(graph, file, namespace)


@app.post("/graphs/{graph}/classes")
async def upsert_class(graph: str, cls: ClassIn):
    return await store.upsert_class(graph, cls)


@app.get("/graphs/{graph}/classes/{qualified_name:path}")
async def get_class(graph: str, qualified_name: str):
    return await store.get_class(graph, qualified_name)


@app.delete("/graphs/{graph}/classes/{qualified_name:path}")
async def delete_class(graph: str, qualified_name: str):
    return await store.delete_class(graph, qualified_name)


@app.post("/graphs/{graph}/finalize")
async def finalize_graph(graph: str, body: FinalizeIn):
    return await store.finalize_graph(graph, body.commit)


@app.post("/graphs/{graph}/query")
async def query_graph(graph: str, q: QueryIn):
    return await store.query_graph(graph, q.cypher, q.params)


app.mount("/mcp-extractor", extractor_app)
app.mount("/mcp-reader", reader_app)
app.mount("/mcp", mcp_app)
