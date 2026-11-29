"""Create (or update) the "code explorer" agent in the otto web app: a read-only agent that
answers questions about the code from the knowledge graph and the wiki first, and searches the
code itself only when they don't have the answer.

It connects to the read-only MCP endpoint (/mcp-reader/), so it cannot change the graph.

    uv run python agent/register_explorer.py             # Benders_decomposition defaults
    uv run python agent/register_explorer.py --dry-run   # print the config, change nothing
"""

import argparse
import json

from register import HERE, render, upsert

NAME = "code explorer"


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--repo", default="/home/bouchehdahed/code/Benders_decomposition")
    p.add_argument("--graph", default="benders_decomposition")
    p.add_argument("--src", default="src", help="source folder, relative to the repo")
    p.add_argument("--wiki", default="wiki", help="wiki folder, relative to the repo")
    p.add_argument("--model", default="openrouter/moonshotai/kimi-k3")
    p.add_argument("--thinking", default="low", choices=["off", "low", "medium", "high"])
    p.add_argument("--backend", default="http://localhost:4000")
    p.add_argument("--kg-url", default="http://localhost:8100", help="knowledge-graph server")
    p.add_argument("--dry-run", action="store_true")
    args = p.parse_args()

    values = {"GRAPH": args.graph, "REPO": args.repo, "SRC": args.src, "WIKI": args.wiki}
    config = {
        "name": NAME,
        "description": "Read-only: answers questions about the code from the knowledge graph "
        "and the wiki first, and searches the code itself only when they don't have the answer.",
        "model": args.model,
        "systemPrompt": render((HERE / "code-explorer.md").read_text(), **values),
        "playground": args.repo,
        "builtInTools": ["read", "bash"],
        "mcpServers": {"knowledge_graph": f"{args.kg_url.rstrip('/')}/mcp-reader/"},
        "thinkingLevel": args.thinking,
        "compaction": {"enabled": True},
    }
    if args.dry_run:
        print(json.dumps(config, indent=2))
        return
    upsert(args.backend, config)


if __name__ == "__main__":
    main()
