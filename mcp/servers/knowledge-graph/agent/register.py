"""Create (or update) the "knowledge graph creator" agent in the otto web app.

The graph name is fixed here, at creation: it is written into the agent's system prompt.

    uv run python agent/register.py                 # Benders_decomposition defaults
    uv run python agent/register.py --dry-run       # print the config, change nothing
"""

import argparse
import json
import urllib.request
from pathlib import Path

HERE = Path(__file__).parent
NAME = "knowledge graph creator"


def render(template: str, **values: str) -> str:
    for key, value in values.items():
        template = template.replace("{{" + key + "}}", value)
    return template


def call(method: str, url: str, body: dict | None = None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        url, data=data, method=method, headers={"content-type": "application/json"}
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--repo", default="/home/bouchehdahed/code/Benders_decomposition")
    p.add_argument("--graph", default="benders_decomposition")
    p.add_argument("--src", default="src", help="source folder, relative to the repo")
    p.add_argument("--model", default="openrouter/moonshotai/kimi-k3")
    p.add_argument("--backend", default="http://localhost:4000")
    p.add_argument("--kg-url", default="http://localhost:8100", help="knowledge-graph server")
    p.add_argument("--dry-run", action="store_true")
    args = p.parse_args()

    values = {"GRAPH": args.graph, "REPO": args.repo, "SRC": args.src}
    base = args.kg_url.rstrip("/")
    # The sub-agent gets the extractor endpoint: it can write and read classes, nothing else.
    mcp = {"knowledge_graph": f"{base}/mcp/"}
    extractor_mcp = {"knowledge_graph": f"{base}/mcp-extractor/"}
    config = {
        "name": NAME,
        "description": "Builds and updates the C++ knowledge graph of this repository "
        "(classes, methods, attributes, namespaces) in Memgraph.",
        "model": args.model,
        "systemPrompt": render((HERE / "knowledge-graph-creator.md").read_text(), **values),
        "playground": args.repo,
        "builtInTools": ["read", "bash"],
        "mcpServers": mcp,
        "thinkingLevel": "high",
        "compaction": {"enabled": True},
        "subAgents": {
            "class_extractor": {
                "name": "class_extractor",
                "description": "Reads one batch of C++ files and writes each of their classes "
                "to the knowledge graph. Stateless: the task must hold everything it needs.",
                "model": args.model,
                "systemPrompt": render((HERE / "class-extractor.md").read_text(), **values),
                "builtInTools": ["read", "bash"],
                "playground": args.repo,
                "mcpServers": extractor_mcp,
                "promptSnippet": "class_extractor(task): extract and write the classes of one "
                "batch of files; returns Written / Not written / Notes",
                "promptGuidelines": [
                    (
                        "Give one batch per call, with the files, the expected classes and their "
                        "file:line, the project class list, the wiki pages and the namespace "
                        "aliases."
                    ),
                    "Send up to 4 calls in the same turn so they run in parallel.",
                ],
            }
        },
    }
    if args.dry_run:
        print(json.dumps(config, indent=2))
        return
    upsert(args.backend, config)


def upsert(backend: str, config: dict) -> None:
    """Update the agent with this name on this playground (its id is kept), or create it."""
    existing = [
        a
        for a in call("GET", f"{backend}/agents")
        if a["config"].get("name") == config["name"]
        and a["config"].get("playground") == config["playground"]
    ]
    if existing:
        agent_id = existing[0]["agent_id"]
        call("PUT", f"{backend}/agents/{agent_id}", config)
        print(f"updated {agent_id}")
    else:
        agent_id = call("POST", f"{backend}/agents", config)["agent_id"]
        print(f"created {agent_id}")


if __name__ == "__main__":
    main()
