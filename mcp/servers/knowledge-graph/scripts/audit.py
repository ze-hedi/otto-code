"""Audit a graph against the code on disk.

Re-checks that every stored file:line still contains its name (classes, methods with their
definition and declaration, attributes) and prints a random sample to judge descriptions.

    uv run python -m scripts.audit benders_decomposition --sample 12
"""

import argparse
import asyncio
import random

from app import db
from app.source import SourceError, SourceTree, class_pattern, name_pattern


async def main(graph: str, sample: int) -> None:
    rows = await db.read("MATCH (g:Graph {name: $g}) RETURN properties(g) AS g", g=graph)
    if not rows:
        raise SystemExit(f"no graph {graph!r}")
    tree = SourceTree(rows[0]["g"]["source_root"])

    classes = await db.read(
        "MATCH (c:Class {graph: $g}) WHERE coalesce(c.stub, false) = false "
        "RETURN c.qualified_name AS qn, c.name AS name, c.file AS file, c.line AS line",
        g=graph,
    )
    members = await db.read(
        "MATCH (c:Class {graph: $g})-[:HAS_METHOD|HAS_ATTRIBUTE]->(m) "
        "RETURN c.qualified_name AS qn, labels(m)[0] AS kind, m.name AS name, "
        "m.signature AS signature, m.file AS file, m.line AS line, m.decl_file AS decl_file, "
        "m.decl_line AS decl_line, m.description AS description",
        g=graph,
    )

    failures: list[str] = []

    def check(rel: str, line: int, pattern, what: str) -> None:
        try:
            err = tree.check(tree.rel(rel), line, pattern, what)
        except SourceError as e:
            err = f"{what}: {e}"
        if err:
            failures.append(err)

    for c in classes:
        check(c["file"], c["line"], class_pattern(c["name"]), f"class {c['qn']}")
    for m in members:
        what = f"{m['qn']}::{m['name']}{m['signature'] or ''}"
        check(m["file"], m["line"], name_pattern(m["name"]), what)
        if m["decl_file"]:
            check(m["decl_file"], m["decl_line"], name_pattern(m["name"]), what + " (decl)")

    locations = len(classes) + len(members) + sum(1 for m in members if m["decl_file"])
    print(f"{graph}: {len(classes)} classes, {len(members)} members, {locations} locations")
    print(f"location failures: {len(failures)}")
    for f in failures[:30]:
        print("  -", f)

    for m in random.sample(members, min(sample, len(members))):
        text = tree.lines(tree.rel(m["file"]))[m["line"] - 1].strip()
        print(f"\n{m['qn']}::{m['name']}  [{m['kind']}]  {m['file']}:{m['line']}")
        print(f"  code: {text[:110]}")
        print(f"  desc: {m['description']}")
    await db.driver.close()


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("graph")
    p.add_argument("--sample", type=int, default=10)
    a = p.parse_args()
    asyncio.run(main(a.graph, a.sample))
