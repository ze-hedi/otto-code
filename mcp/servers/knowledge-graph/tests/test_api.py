import json
import re

import httpx
import pytest
from fastmcp import Client
from fastmcp.exceptions import ToolError

from app.main import app
from app.mcp_server import mcp

TOOLS = {
    "open_graph",
    "find_graph",
    "graph_status",
    "upsert_class",
    "delete_class",
    "list_classes",
    "get_class",
    "search_graph",
    "finalize_graph",
    "query_graph",
}
# Same parsing as agents/pi-agent.ts (_parseMcpDescription): the block must end the description.
PI_BLOCK_RE = re.compile(r"\n?---pi-agent---([\s\S]*?)---\s*$")


async def test_mcp_tools_are_listed_with_inline_schemas_and_pi_blocks():
    async with Client(mcp) as c:
        tools = {t.name: t for t in await c.list_tools()}
    assert set(tools) == TOOLS
    for t in tools.values():
        assert "$ref" not in json.dumps(t.input_schema), t.name
        block = PI_BLOCK_RE.search(t.description)
        assert block and re.search(r"^\s*snippet:\s*\S", block.group(1), re.MULTILINE), t.name


async def test_mcp_round_trip(graph, line):
    header = "src/include/Unwritten.h"
    cls = {
        "qualified_name": "Unwritten",
        "kind": "class",
        "file": header,
        "line": line(header, "class Unwritten"),
        "description": "Never written by tests.",
    }
    async with Client(mcp) as c:
        opened = await c.call_tool("open_graph", {"name": graph})
        assert opened.data["mode"] == "build"
        written = await c.call_tool("upsert_class", {"graph": graph, "cls": cls})
        assert written.data["written"] == "Unwritten"
        with pytest.raises(ToolError, match="nothing written"):
            await c.call_tool("upsert_class", {"graph": graph, "cls": {**cls, "line": 1}})
        with pytest.raises(ToolError, match="does not exist"):
            await c.call_tool("list_classes", {"graph": "t_missing_graph"})


async def test_rest_routes(graph):
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://kg") as c:
        assert (await c.get("/health")).json() == {"ok": True}
        assert (await c.get(f"/graphs/{graph}")).json()["created"] is False
        assert (await c.get("/graphs/t_missing_graph")).status_code == 404
        assert (await c.get(f"/graphs/{graph}/classes")).json() == []
        bad = await c.post(f"/graphs/{graph}/query", json={"cypher": "CREATE (n)"})
        assert bad.status_code == 400 and "read-only" in bad.json()["error"]


async def test_overview_and_source_routes(graph):
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://kg") as c:
        overview = (await c.get(f"/graphs/{graph}/overview")).json()
        assert overview["classes"] == [] and overview["uses"] == []
        assert (await c.get("/graphs/t_missing_graph/overview")).status_code == 404
        params = {"file": "src/include/Unwritten.h", "line": 3, "context": 0}
        assert (await c.get(f"/graphs/{graph}/source", params=params)).json()["lines"] == [
            "class Unwritten {"
        ]
        bad = await c.get(f"/graphs/{graph}/source", params={"file": "../x.h", "line": 1})
        assert bad.status_code == 400


async def test_extractor_server_only_writes_and_reads_classes():
    from app.mcp_server import extractor_mcp

    async with Client(extractor_mcp) as c:
        names = {t.name for t in await c.list_tools()}
    assert names == {"upsert_class", "get_class", "list_classes", "query_graph"}


async def test_reader_server_only_reads():
    from app.mcp_server import reader_mcp

    async with Client(reader_mcp) as c:
        names = {t.name for t in await c.list_tools()}
    assert names == {
        "find_graph",
        "graph_status",
        "search_graph",
        "get_class",
        "list_classes",
        "query_graph",
    }


async def test_status_and_search_routes(graph):
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://kg") as c:
        status = (await c.get(f"/graphs/{graph}/status")).json()
        assert status["graph"] == graph and status["stats"]["classes"] == 0
        found = (await c.get(f"/graphs/{graph}/search", params={"q": "circle"})).json()
        assert found == {"query": "circle", "total": 0, "hits": []}
        bad = await c.get(f"/graphs/{graph}/search", params={"q": "circle", "node": "x"})
        assert bad.status_code == 400
        assert (await c.get("/graphs/t_missing_graph/status")).status_code == 404


async def test_optional_strings_have_min_length():
    # pi-ai turns an explicit null into "" unless the string branch rejects "".
    async with Client(mcp) as c:
        tools = {t.name: t.input_schema for t in await c.list_tools()}

    def string_branch(prop: dict) -> dict:
        return next(s for s in prop["anyOf"] if s.get("type") == "string")

    assert string_branch(tools["finalize_graph"]["properties"]["commit"])["minLength"] == 7
    assert string_branch(tools["list_classes"]["properties"]["namespace"])["minLength"] == 1
    assert string_branch(tools["open_graph"]["properties"]["source_root"])["minLength"] == 1
    method = tools["upsert_class"]["properties"]["cls"]["properties"]["methods"]["items"]
    assert string_branch(method["properties"]["decl_file"])["minLength"] == 1
