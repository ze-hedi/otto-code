import os
from collections.abc import Awaitable, Callable
from typing import Any, TypeVar

from neo4j import AsyncDriver, AsyncGraphDatabase, AsyncManagedTransaction

MEMGRAPH_URI = os.getenv("MEMGRAPH_URI", "bolt://localhost:7687")

driver: AsyncDriver = AsyncGraphDatabase.driver(MEMGRAPH_URI, auth=("", ""))

T = TypeVar("T")

# Memgraph Community has a single database, so every graph lives in it, scoped by a `graph`
# property. Index/constraint DDL must run outside explicit transactions (auto-commit).
SCHEMA = [
    "CREATE CONSTRAINT ON (g:Graph) ASSERT g.name IS UNIQUE;",
    "CREATE CONSTRAINT ON (c:Class) ASSERT c.graph, c.qualified_name IS UNIQUE;",
    "CREATE CONSTRAINT ON (n:Namespace) ASSERT n.graph, n.name IS UNIQUE;",
    "CREATE INDEX ON :Graph(name);",
    "CREATE INDEX ON :Class(graph);",
    "CREATE INDEX ON :Class(graph, qualified_name);",
    "CREATE INDEX ON :Class(graph, name);",
    "CREATE INDEX ON :Method(graph);",
    "CREATE INDEX ON :Attribute(graph);",
    "CREATE INDEX ON :Namespace(graph);",
    "CREATE INDEX ON :Namespace(graph, name);",
]


async def ensure_schema() -> None:
    for stmt in SCHEMA:
        await run(stmt)


async def run(query: str, **params: Any) -> list[dict]:
    """Auto-commit query (required for DDL)."""
    async with driver.session() as s:
        result = await s.run(query, params)
        return [r.data() async for r in result]


async def read(query: str, **params: Any) -> list[dict]:
    async def work(tx: AsyncManagedTransaction) -> list[dict]:
        result = await tx.run(query, params)
        return [r.data() async for r in result]

    async with driver.session() as s:
        return await s.execute_read(work)


async def write(work: Callable[[AsyncManagedTransaction], Awaitable[T]]) -> T:
    """Managed write transaction: the driver retries `work` on transient errors, which is how
    Memgraph reports write-write conflicts between concurrent sub-agents. `work` must therefore
    do all its reads inside the transaction and be safe to re-run."""
    async with driver.session() as s:
        return await s.execute_write(work)


async def tx_rows(tx: AsyncManagedTransaction, query: str, **params: Any) -> list[dict]:
    result = await tx.run(query, params)
    return [r.data() async for r in result]
