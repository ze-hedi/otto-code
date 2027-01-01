"""MCP over stdin/stdout, for an agent that starts the server itself: one process per agent,
stopped with it. Same three tool sets as the HTTP endpoints in app.main.

Run: uv run python -m app.stdio [all|extractor|reader]
"""

import asyncio
import sys

from app import db
from app.mcp_server import extractor_mcp, mcp, reader_mcp

SERVERS = {"all": mcp, "extractor": extractor_mcp, "reader": reader_mcp}


async def main(name: str) -> None:
    await db.ensure_schema()
    try:
        # stdout carries the protocol, so nothing else may print there; logs go to stderr.
        await SERVERS[name].run_stdio_async(show_banner=False)
    finally:
        await db.driver.close()


if __name__ == "__main__":
    name = sys.argv[1] if len(sys.argv) > 1 else "all"
    if name not in SERVERS:
        sys.exit(f"usage: python -m app.stdio [{'|'.join(SERVERS)}]")
    asyncio.run(main(name))
