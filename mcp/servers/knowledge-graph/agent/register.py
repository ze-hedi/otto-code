"""Create (or update) the "knowledge graph creator" agent in the otto web app.

The graph name is fixed here, at creation: it is written into the agent's system prompt.

    uv run python agent/register.py                 # Benders_decomposition defaults
    uv run python agent/register.py --dry-run       # print the config, change nothing
    uv run python agent/register.py --tui ../../../kg-creator.json   # otto TUI config instead
    uv run python agent/register.py --lang typescript --repo /home/bouchehdahed/code/otto_code \
        --graph otto_agents --src "agents otto-backend/src otto-frontend/src"

The language picks the skill (agent/skills/<lang>) that both agents get: it says what a node is
in that language and how to extract it. The prompts themselves are language-neutral.
"""

import argparse
import json
import urllib.request
from pathlib import Path

HERE = Path(__file__).parent
NAME = "knowledge graph creator"
LANG_LABEL = {"cpp": "C++", "typescript": "TypeScript"}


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
    p.add_argument(
        "--src", default="src", help="source folders, space-separated, relative to the repo"
    )
    p.add_argument("--lang", default="cpp", choices=["cpp", "typescript"])
    p.add_argument("--model", default="openrouter/moonshotai/kimi-k3")
    p.add_argument("--backend", default="http://localhost:4000")
    p.add_argument("--kg-url", default="http://localhost:8100", help="knowledge-graph server")
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--tui", metavar="FILE", help="write an otto TUI agent config instead of posting")
    args = p.parse_args()

    values = {"GRAPH": args.graph, "REPO": args.repo, "SRC": args.src, "LANG": args.lang}
    skills = [str((HERE / "skills" / args.lang).resolve())]
    base = args.kg_url.rstrip("/")
    # The sub-agent gets the extractor endpoint: it can write and read classes, nothing else.
    mcp = {"knowledge_graph": f"{base}/mcp/"}
    extractor_mcp = {"knowledge_graph": f"{base}/mcp-extractor/"}
    config = {
        "name": NAME,
        "description": f"Builds and updates the {LANG_LABEL[args.lang]} knowledge graph of this "
        "repository in Memgraph.",
        "model": args.model,
        "systemPrompt": render((HERE / "knowledge-graph-creator.md").read_text(), **values),
        "playground": args.repo,
        "builtInTools": ["read", "bash"],
        "skills": skills,
        "mcpServers": mcp,
        "thinkingLevel": "high",
        "compaction": {"enabled": True},
        "subAgents": {
            "class_extractor": {
                "name": "class_extractor",
                "description": f"Reads one batch of {LANG_LABEL[args.lang]} files and writes each "
                "of their nodes to the knowledge graph. Stateless: the task must hold everything "
                "it needs.",
                "model": args.model,
                "systemPrompt": render((HERE / "class-extractor.md").read_text(), **values),
                "builtInTools": ["read", "bash"],
                "skills": skills,
                "playground": args.repo,
                "mcpServers": extractor_mcp,
                "promptSnippet": "class_extractor(task): extract and write the nodes of one "
                "batch of files; returns Written / Not written / Notes",
                "promptGuidelines": [
                    (
                        "Give one batch per call, with the files, the expected nodes with kind and "
                        "file:line, the project node list, the wiki pages and the extra context "
                        "the skill asks for."
                    ),
                    "Send up to 4 calls in the same turn so they run in parallel.",
                ],
            }
        },
    }
    if args.tui:
        Path(args.tui).write_text(json.dumps(to_tui(config), indent=2) + "\n")
        print(f"wrote {args.tui}")
        return
    if args.dry_run:
        print(json.dumps(config, indent=2))
        return
    upsert(args.backend, config)


# Same rules the other TUI agents use; no tool asks for approval.
TUI_PERMISSIONS = {"denyBash": ["rm -rf /", "git push --force", "git reset --hard"]}


def tui_servers(servers: dict, timeout_ms: int | None = None) -> dict:
    extra = {"callTimeoutMs": timeout_ms} if timeout_ms else {}
    return {name: {"url": url, **extra} for name, url in servers.items()}


def to_tui(config: dict) -> dict:
    """The web app config in the otto TUI format (tui/src/agent-config.ts).

    No maxTokens, so the model writes as long as it needs; compaction comes from models.json;
    the main agent has no playground: otto works in the directory it is started from.
    """
    subagents = [
        {
            "name": sub["name"],
            "description": sub["description"],
            "guidelines": sub["promptGuidelines"],
            "model": sub["model"],
            "systemPrompt": sub["systemPrompt"],
            "reasoningEffort": config["thinkingLevel"],
            "playground": sub["playground"],
            "builtInTools": sub["builtInTools"],
            "skills": sub["skills"],
            "mcpServers": tui_servers(sub["mcpServers"]),
            "permissions": TUI_PERMISSIONS,
        }
        for sub in config["subAgents"].values()
    ]
    return {
        "model": config["model"],
        "systemPrompt": config["systemPrompt"],
        "generation": {"reasoningEffort": config["thinkingLevel"]},
        "builtInTools": config["builtInTools"],
        "skills": config["skills"],
        # finalize_graph on a large repo can take longer than the 60 s default
        "mcpServers": tui_servers(config["mcpServers"], timeout_ms=300_000),
        "permissions": TUI_PERMISSIONS,
        "subagents": subagents,
    }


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
