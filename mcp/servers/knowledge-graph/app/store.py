"""Every Cypher query of the service. MCP tools and REST routes are thin wrappers over this.

Model (all nodes carry `graph`):
  (:Graph {name, source_root, commit, created_at, updated_at})
  (:Class)-[:HAS_METHOD]->(:Method)      (:Class)-[:HAS_ATTRIBUTE]->(:Attribute)
  (:Class)-[:USES {kinds}]->(:Class)     (:Class)-[:USES]->(:Namespace)
A Class with `stub: true` is a USES target that has not been written yet.
"""

import asyncio
import re
from datetime import UTC, datetime
from pathlib import Path

from neo4j import AsyncManagedTransaction
from neo4j.exceptions import Neo4jError

from app import db
from app.db import tx_rows
from app.models import GRAPH_NAME_RE, ClassIn, normalize_qualified
from app.source import SourceError, SourceTree, verify_class

COMMIT_RE = re.compile(r"^[0-9a-f]{7,40}$")
WRITE_RE = re.compile(
    r"\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|CALL|LOAD|FOREACH)\b", re.IGNORECASE
)
QUERY_ROW_LIMIT = 200
SKIPPED_NAMESPACES = {"std"}


class KGError(Exception):
    """An error the caller can fix (bad input, wrong line, unknown graph...)."""


class NotFound(KGError):
    pass


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


def _split(qn: str) -> tuple[str, str]:
    ns, _, name = qn.rpartition("::")
    return ns, name


def _props(d: dict) -> dict:
    return {k: v for k, v in d.items() if k != "graph"}


# ── Graphs ───────────────────────────────────────────────────────────────────


async def _graph(name: str) -> dict | None:
    rows = await db.read("MATCH (g:Graph {name: $name}) RETURN properties(g) AS g", name=name)
    return rows[0]["g"] if rows else None


async def _require_graph(name: str) -> dict:
    g = await _graph(name)
    if g is None:
        raise NotFound(f"graph {name!r} does not exist; call open_graph first")
    return g


async def graph_stats(graph: str) -> dict:
    async def work(tx: AsyncManagedTransaction) -> dict:
        classes = await tx_rows(
            tx,
            "MATCH (c:Class {graph: $graph}) "
            "RETURN count(c) AS total, sum(CASE WHEN c.stub THEN 1 ELSE 0 END) AS stubs",
            graph=graph,
        )
        counts = {}
        for label in ("Method", "Attribute", "Namespace"):
            rows = await tx_rows(
                tx, f"MATCH (n:{label} {{graph: $graph}}) RETURN count(n) AS n", graph=graph
            )
            counts[label] = rows[0]["n"]
        uses = await tx_rows(
            tx,
            "MATCH (:Class {graph: $graph})-[r:USES]->(t) "
            "RETURN sum(CASE WHEN t:Class THEN 1 ELSE 0 END) AS classes, "
            "sum(CASE WHEN t:Namespace THEN 1 ELSE 0 END) AS namespaces",
            graph=graph,
        )
        total, stubs = classes[0]["total"], classes[0]["stubs"] or 0
        return {
            "classes": total - stubs,
            "stubs": stubs,
            "methods": counts["Method"],
            "attributes": counts["Attribute"],
            "namespaces": counts["Namespace"],
            "uses_class_edges": uses[0]["classes"] or 0,
            "uses_namespace_edges": uses[0]["namespaces"] or 0,
        }

    async with db.driver.session() as s:
        return await s.execute_read(work)


async def _bound_name(root: Path) -> str | None:
    rows = await db.read(
        "MATCH (g:Graph {source_root: $root}) RETURN g.name AS name ORDER BY g.created_at LIMIT 1",
        root=str(root),
    )
    return rows[0]["name"] if rows else None


async def _name_for_root(source_root: str) -> str:
    """The graph bound to this repository, or a free name made from its folder name."""
    root = Path(source_root).expanduser().resolve()
    if name := await _bound_name(root):
        return name
    base = re.sub(r"[^a-z0-9]+", "_", root.name.lower()).strip("_")
    base = (base if base[:1].isalpha() else f"g_{base}")[:60].rstrip("_") or "graph"
    name, n = base, 2
    while await _graph(name) is not None:  # the name is taken by another repository
        name, n = f"{base}_{n}", n + 1
    return name


async def open_graph(name: str | None = None, source_root: str | None = None) -> dict:
    """Load the graph if it exists, otherwise create it. Without a name, the graph is the one
    bound to source_root (created on first use, named after the repository folder)."""
    source_root = (source_root or "").strip() or None
    name = (name or "").strip() or None
    if name is None:
        if not source_root:
            raise KGError("pass a graph name, or source_root to use the repository's graph")
        name = await _name_for_root(source_root)
    if not GRAPH_NAME_RE.match(name):
        raise KGError(
            "graph name must be snake_case: lowercase letters, digits and _, "
            "starting with a letter (max 64 chars)"
        )
    notes = []
    created = False
    g = await _graph(name)
    if g is None:
        if not source_root:
            raise KGError(
                f"graph {name!r} does not exist yet; pass source_root (the repository "
                "path) to create it"
            )
        root = Path(source_root).expanduser().resolve()
        if not root.is_dir():
            raise KGError(f"source_root {source_root!r} is not a directory")
        try:
            await db.run(
                "CREATE (:Graph {name: $name, source_root: $root, created_at: $now, "
                "updated_at: $now})",
                name=name,
                root=str(root),
                now=_now(),
            )
            created = True
        except Neo4jError:  # created concurrently: the unique constraint fired, just load it
            pass
        g = await _require_graph(name)
    elif source_root and Path(source_root).expanduser().resolve() != Path(g["source_root"]):
        notes.append(f"kept the stored source_root {g['source_root']}")
    out = {
        "graph": name,
        "created": created,
        # update = a previous run finished (finalize_graph recorded a commit)
        "mode": "update" if g.get("commit") else "build",
        "source_root": g["source_root"],
        "commit": g.get("commit"),
        "updated_at": g.get("updated_at"),
        "stats": await graph_stats(name),
    }
    if notes:
        out["notes"] = notes
    return out


async def find_graph(source_root: str) -> dict:
    """The graph bound to this repository, for readers: unlike open_graph it never creates one."""
    root = Path(source_root).expanduser().resolve()
    name = await _bound_name(root)
    if name is None:
        raise KGError(f"no knowledge graph for {root}; explore the code with read and bash instead")
    g = await _require_graph(name)
    return {
        "graph": name,
        "source_root": g["source_root"],
        "commit": g.get("commit"),
        "stats": await graph_stats(name),
    }


async def list_graphs() -> list[dict]:
    rows = await db.read("MATCH (g:Graph) RETURN properties(g) AS g ORDER BY g.name")
    return [{**r["g"], "stats": await graph_stats(r["g"]["name"])} for r in rows]


async def delete_graph(name: str) -> dict:
    await _require_graph(name)

    async def work(tx: AsyncManagedTransaction) -> int:
        rows = await tx_rows(
            tx, "MATCH (n {graph: $name}) DETACH DELETE n RETURN count(*) AS n", name=name
        )
        await tx_rows(tx, "MATCH (g:Graph {name: $name}) DELETE g", name=name)
        return rows[0]["n"] if rows else 0

    return {"deleted": name, "nodes": await db.write(work)}


# ── Classes ──────────────────────────────────────────────────────────────────


def _dedupe(rows: list[dict], keys: tuple[str, ...]) -> list[dict]:
    seen, out = set(), []
    for r in rows:
        k = tuple(r[key] for key in keys)
        if k not in seen:
            seen.add(k)
            out.append(r)
    return out


def _clean_uses(cls: ClassIn) -> list[dict]:
    """Normalize targets, merge duplicate targets, drop self-references."""
    merged: dict[str, list[str]] = {}
    for u in cls.uses:
        target = normalize_qualified(u.target)
        if not target or target == cls.qualified_name:
            continue
        kinds = merged.setdefault(target, [])
        kinds.extend(k for k in u.kinds if k not in kinds)
    return [{"target": t, "kinds": k} for t, k in merged.items()]


def _clean_namespaces(names: list[str], own: str) -> tuple[list[str], list[str]]:
    keep, ignored = [], []
    for n in names:
        n = normalize_qualified(n)
        if not n:
            continue
        skip = n.split("::")[0] in SKIPPED_NAMESPACES or n == own or own.startswith(n + "::")
        (ignored if skip else keep).append(n)
    return list(dict.fromkeys(keep)), list(dict.fromkeys(ignored))


def _resolve(target: str, candidates: list[dict]) -> tuple[str, str]:
    """Pick the node a USES target points to: (qualified_name, how)."""
    real = [c for c in candidates if not c["stub"]]
    if any(c["qn"] == target for c in real):
        return target, "exact"
    suffix = [c for c in real if c["qn"].endswith("::" + target)]
    if len(suffix) == 1:
        return suffix[0]["qn"], "resolved"
    return target, "stub"  # unknown or ambiguous: point at a placeholder until finalize


async def _absorb_stubs(tx: AsyncManagedTransaction, graph: str, qn: str) -> list[str]:
    """Merge the placeholders that `qn` satisfies (e.g. stub `JsonWriter` into
    `Output::JsonWriter`) when no other real class could also be meant."""
    _, name = _split(qn)
    stubs = await tx_rows(
        tx,
        "MATCH (s:Class {graph: $graph, name: $name}) WHERE s.stub = true "
        "AND $qn ENDS WITH ('::' + s.qualified_name) RETURN s.qualified_name AS qn",
        graph=graph,
        name=name,
        qn=qn,
    )
    merged = []
    for s in stubs:
        rivals = await tx_rows(
            tx,
            "MATCH (c:Class {graph: $graph, name: $name}) WHERE coalesce(c.stub, false) = false "
            "AND (c.qualified_name = $sqn OR c.qualified_name ENDS WITH ('::' + $sqn)) "
            "RETURN count(c) AS n",
            graph=graph,
            name=name,
            sqn=s["qn"],
        )
        if rivals[0]["n"] != 1:
            continue
        await _merge_stub(tx, graph, s["qn"], qn)
        merged.append(s["qn"])
    return merged


async def _merge_stub(tx: AsyncManagedTransaction, graph: str, stub_qn: str, real_qn: str) -> None:
    await tx_rows(
        tx,
        "MATCH (src:Class)-[r:USES]->(s:Class {graph: $graph, qualified_name: $stub}) "
        "MATCH (c:Class {graph: $graph, qualified_name: $real}) WHERE src <> c "
        "MERGE (src)-[r2:USES]->(c) "
        "SET r2.kinds = coalesce(r2.kinds, []) + "
        "[k IN r.kinds WHERE NOT k IN coalesce(r2.kinds, [])]",
        graph=graph,
        stub=stub_qn,
        real=real_qn,
    )
    await tx_rows(
        tx,
        "MATCH (s:Class {graph: $graph, qualified_name: $stub}) DETACH DELETE s",
        graph=graph,
        stub=stub_qn,
    )


async def upsert_class(graph: str, cls: ClassIn) -> dict:
    """Write one class. Its methods, attributes and outgoing USES are replaced; the class node
    itself is kept, so USES edges from other classes survive."""
    g = await _require_graph(graph)
    errors = verify_class(SourceTree(g["source_root"]), cls)
    if errors:
        raise KGError(
            f"nothing written for {cls.qualified_name}: {len(errors)} location(s) are wrong. "
            "Fix them and send the full class again.\n- " + "\n- ".join(errors)
        )
    qn = cls.qualified_name
    ns, name = _split(qn)
    methods = _dedupe([m.model_dump() for m in cls.methods], ("name", "signature", "file", "line"))
    attributes = _dedupe([a.model_dump() for a in cls.attributes], ("name", "file", "line"))
    uses = _clean_uses(cls)
    namespaces, ignored_ns = _clean_namespaces(cls.namespaces, own=ns)
    now = _now()

    async def work(tx: AsyncManagedTransaction) -> dict:
        await tx_rows(
            tx,
            "MERGE (c:Class {graph: $graph, qualified_name: $qn}) "
            "SET c.name = $name, c.namespace = $ns, c.kind = $kind, c.file = $file, "
            "c.line = $line, c.description = $description, c.template_params = $tp, "
            "c.stub = false, c.updated_at = $now",
            graph=graph,
            qn=qn,
            name=name,
            ns=ns,
            kind=cls.kind,
            file=cls.file,
            line=cls.line,
            description=cls.description,
            tp=cls.template_params,
            now=now,
        )
        await tx_rows(
            tx,
            "MATCH (:Class {graph: $graph, qualified_name: $qn})-[:HAS_METHOD|HAS_ATTRIBUTE]->(m) "
            "DETACH DELETE m",
            graph=graph,
            qn=qn,
        )
        await tx_rows(
            tx,
            "MATCH (:Class {graph: $graph, qualified_name: $qn})-[r:USES]->() DELETE r",
            graph=graph,
            qn=qn,
        )
        await tx_rows(
            tx,
            "MATCH (c:Class {graph: $graph, qualified_name: $qn}) UNWIND $rows AS row "
            "CREATE (c)-[:HAS_METHOD]->(m:Method) SET m += row, m.graph = $graph",
            graph=graph,
            qn=qn,
            rows=methods,
        )
        await tx_rows(
            tx,
            "MATCH (c:Class {graph: $graph, qualified_name: $qn}) UNWIND $rows AS row "
            "CREATE (c)-[:HAS_ATTRIBUTE]->(a:Attribute) SET a += row, a.graph = $graph",
            graph=graph,
            qn=qn,
            rows=attributes,
        )

        shorts = list({_split(u["target"])[1] for u in uses})
        candidates = await tx_rows(
            tx,
            "MATCH (c:Class {graph: $graph}) WHERE c.name IN $shorts "
            "RETURN c.qualified_name AS qn, coalesce(c.stub, false) AS stub",
            graph=graph,
            shorts=shorts,
        )
        by_target: dict[str, list[str]] = {}  # two spellings can resolve to the same class
        report = []
        for u in uses:
            target, how = _resolve(u["target"], candidates)
            if target == qn:
                how = "self (ignored)"
            else:
                kinds = by_target.setdefault(target, [])
                kinds.extend(k for k in u["kinds"] if k not in kinds)
            report.append({"target": u["target"], "points_to": target, "how": how})
        edges = [{"target": t, "name": _split(t)[1], "kinds": k} for t, k in by_target.items()]
        await tx_rows(
            tx,
            "MATCH (c:Class {graph: $graph, qualified_name: $qn}) UNWIND $edges AS e "
            "MERGE (t:Class {graph: $graph, qualified_name: e.target}) "
            "ON CREATE SET t.name = e.name, t.stub = true "
            "MERGE (c)-[r:USES]->(t) SET r.kinds = e.kinds",
            graph=graph,
            qn=qn,
            edges=edges,
        )
        await tx_rows(
            tx,
            "MATCH (c:Class {graph: $graph, qualified_name: $qn}) UNWIND $names AS n "
            "MERGE (ns:Namespace {graph: $graph, name: n}) MERGE (c)-[:USES]->(ns)",
            graph=graph,
            qn=qn,
            names=namespaces,
        )
        absorbed = await _absorb_stubs(tx, graph, qn)
        return {"uses": report, "absorbed_stubs": absorbed}

    result = await db.write(work)
    out = {
        "written": qn,
        "methods": len(methods),
        "attributes": len(attributes),
        "uses": result["uses"],
        "namespaces": namespaces,
    }
    if ignored_ns:
        out["ignored_namespaces"] = ignored_ns
    if result["absorbed_stubs"]:
        out["absorbed_stubs"] = result["absorbed_stubs"]
    return out


async def delete_class(graph: str, qualified_name: str) -> dict:
    await _require_graph(graph)
    qn = normalize_qualified(qualified_name)

    async def work(tx: AsyncManagedTransaction) -> dict | None:
        found = await tx_rows(
            tx,
            "MATCH (c:Class {graph: $graph, qualified_name: $qn}) RETURN c.qualified_name AS qn",
            graph=graph,
            qn=qn,
        )
        if not found:
            return None
        used_by = await tx_rows(
            tx,
            "MATCH (s:Class)-[:USES]->(:Class {graph: $graph, qualified_name: $qn}) "
            "RETURN s.qualified_name AS qn",
            graph=graph,
            qn=qn,
        )
        members = await tx_rows(
            tx,
            "MATCH (:Class {graph: $graph, qualified_name: $qn})-[:HAS_METHOD|HAS_ATTRIBUTE]->(m) "
            "DETACH DELETE m RETURN count(*) AS n",
            graph=graph,
            qn=qn,
        )
        await tx_rows(
            tx,
            "MATCH (c:Class {graph: $graph, qualified_name: $qn}) DETACH DELETE c",
            graph=graph,
            qn=qn,
        )
        return {
            "deleted": qn,
            "members_deleted": members[0]["n"] if members else 0,
            "was_used_by": [r["qn"] for r in used_by],
        }

    out = await db.write(work)
    if out is None:
        raise NotFound(f"class {qn!r} is not in graph {graph!r}")
    return out


async def list_classes(
    graph: str,
    files: list[str] | None = None,
    namespace: str | None = None,
    include_stubs: bool = True,
) -> list[dict]:
    await _require_graph(graph)
    namespace = (namespace or "").strip() or None
    qns = None
    if files:
        files = [f.strip().removeprefix("./") for f in files]
        rows = await db.read(
            "MATCH (c:Class {graph: $graph}) WHERE c.file IN $files RETURN c.qualified_name AS qn",
            graph=graph,
            files=files,
        )
        rows += await db.read(
            "MATCH (c:Class {graph: $graph})-[:HAS_METHOD|HAS_ATTRIBUTE]->(x) "
            "WHERE x.file IN $files OR x.decl_file IN $files RETURN DISTINCT c.qualified_name AS qn",
            graph=graph,
            files=files,
        )
        qns = list({r["qn"] for r in rows})
    return await db.read(
        "MATCH (c:Class {graph: $graph}) "
        "WHERE ($qns IS NULL OR c.qualified_name IN $qns) "
        "AND ($ns IS NULL OR c.namespace = $ns) "
        "AND ($stubs OR coalesce(c.stub, false) = false) "
        "OPTIONAL MATCH (c)-[:HAS_METHOD]->(m) WITH c, count(m) AS methods "
        "OPTIONAL MATCH (c)-[:HAS_ATTRIBUTE]->(a) WITH c, methods, count(a) AS attributes "
        "RETURN c.qualified_name AS qualified_name, c.kind AS kind, c.file AS file, "
        "c.line AS line, coalesce(c.stub, false) AS stub, methods, attributes "
        "ORDER BY c.file, c.line, c.qualified_name",
        graph=graph,
        qns=qns,
        ns=namespace,
        stubs=include_stubs,
    )


async def get_class(graph: str, qualified_name: str) -> dict:
    await _require_graph(graph)
    qn = normalize_qualified(qualified_name)

    async def work(tx: AsyncManagedTransaction) -> dict | None:
        rows = await tx_rows(
            tx,
            "MATCH (c:Class {graph: $graph, qualified_name: $qn}) RETURN properties(c) AS c",
            graph=graph,
            qn=qn,
        )
        if not rows:
            return None
        q = {"graph": graph, "qn": qn}
        base = "MATCH (c:Class {graph: $graph, qualified_name: $qn})"
        methods = await tx_rows(
            tx, base + "-[:HAS_METHOD]->(m) RETURN properties(m) AS m ORDER BY m.file, m.line", **q
        )
        attributes = await tx_rows(
            tx,
            base + "-[:HAS_ATTRIBUTE]->(a) RETURN properties(a) AS a ORDER BY a.file, a.line",
            **q,
        )
        uses = await tx_rows(
            tx,
            base + "-[r:USES]->(t:Class) RETURN t.qualified_name AS target, "
            "r.kinds AS kinds, coalesce(t.stub, false) AS stub "
            "ORDER BY target",
            **q,
        )
        namespaces = await tx_rows(
            tx, base + "-[:USES]->(n:Namespace) RETURN n.name AS n ORDER BY n", **q
        )
        used_by = await tx_rows(
            tx,
            "MATCH (s:Class)-[r:USES]->(c:Class {graph: $graph, "
            "qualified_name: $qn}) RETURN s.qualified_name AS source, "
            "r.kinds AS kinds ORDER BY source",
            **q,
        )
        return {
            **_props(rows[0]["c"]),
            "methods": [_props(r["m"]) for r in methods],
            "attributes": [_props(r["a"]) for r in attributes],
            "uses": uses,
            "namespaces": [r["n"] for r in namespaces],
            "used_by": used_by,
        }

    async with db.driver.session() as s:
        out = await s.execute_read(work)
    if out is None:
        short = _split(qn)[1]
        similar = await db.read(
            "MATCH (c:Class {graph: $graph}) WHERE c.name = $short OR c.qualified_name "
            "CONTAINS $short RETURN c.qualified_name AS qn LIMIT 10",
            graph=graph,
            short=short,
        )
        hint = f"; did you mean {', '.join(r['qn'] for r in similar)}?" if similar else ""
        raise NotFound(f"class {qn!r} is not in graph {graph!r}{hint}")
    return out


# ── Finalize & query ─────────────────────────────────────────────────────────


async def finalize_graph(
    graph: str, commit: str | None = None, paths: list[str] | None = None
) -> dict:
    """Merge placeholders, report what is still unresolved or missing, record the commit."""
    g = await _require_graph(graph)
    commit = (commit or "").strip().lower() or None  # clients may send "" for "no commit"
    if commit is not None and not COMMIT_RE.match(commit):
        raise KGError(f"commit {commit!r} is not a git hash (7-40 hex characters)")

    async def merge_all(tx: AsyncManagedTransaction) -> list[dict]:
        stubs = await tx_rows(
            tx,
            "MATCH (s:Class {graph: $graph}) WHERE s.stub = true "
            "RETURN s.qualified_name AS qn, s.name AS name",
            graph=graph,
        )
        merged = []
        for s in stubs:
            matches = await tx_rows(
                tx,
                "MATCH (c:Class {graph: $graph, name: $name}) WHERE coalesce(c.stub, false) = "
                "false AND (c.qualified_name = $sqn OR c.qualified_name ENDS WITH ('::' + $sqn)) "
                "RETURN c.qualified_name AS qn",
                graph=graph,
                name=s["name"],
                sqn=s["qn"],
            )
            if len(matches) == 1:
                await _merge_stub(tx, graph, s["qn"], matches[0]["qn"])
                merged.append({"stub": s["qn"], "into": matches[0]["qn"]})
        return merged

    merged = await db.write(merge_all)

    async def drop_orphans(tx: AsyncManagedTransaction) -> list[str]:
        # A placeholder no class points to any more (its referrer was rewritten without it).
        rows = await tx_rows(
            tx,
            "MATCH (s:Class {graph: $graph}) WHERE s.stub = true "
            "OPTIONAL MATCH (src:Class)-[:USES]->(s) WITH s, count(src) AS n WHERE n = 0 "
            "WITH s, s.qualified_name AS qn DETACH DELETE s RETURN qn ORDER BY qn",
            graph=graph,
        )
        return [r["qn"] for r in rows]

    orphans = await db.write(drop_orphans)

    stub_rows = await db.read(
        "MATCH (s:Class {graph: $graph}) WHERE s.stub = true "
        "OPTIONAL MATCH (src:Class)-[:USES]->(s) "
        "RETURN s.qualified_name AS stub, collect(src.qualified_name) AS used_by ORDER BY stub",
        graph=graph,
    )
    unresolved = []
    for r in stub_rows:
        cands = await db.read(
            "MATCH (c:Class {graph: $graph, name: $name}) WHERE coalesce(c.stub, false) = false "
            "RETURN c.qualified_name AS qn ORDER BY qn",
            graph=graph,
            name=_split(r["stub"])[1],
        )
        unresolved.append({**r, "candidates": [c["qn"] for c in cands]})

    # Cross-check against the code: class definitions the graph does not have.
    tree = SourceTree(g["source_root"])
    if not paths:
        files = await db.read(
            "MATCH (c:Class {graph: $graph}) WHERE c.file IS NOT NULL RETURN DISTINCT c.file AS f",
            graph=graph,
        )
        paths = sorted({f["f"].split("/")[0] for f in files})
    known = {
        r["name"]
        for r in await db.read(
            "MATCH (c:Class {graph: $graph}) WHERE coalesce(c.stub, false) = false "
            "RETURN c.name AS name",
            graph=graph,
        )
    }
    missing = [c for c in tree.scan_classes(paths) if c["name"] not in known]

    if commit:
        await db.run(
            "MATCH (g:Graph {name: $graph}) SET g.commit = $commit, g.updated_at = $now",
            graph=graph,
            commit=commit,
            now=_now(),
        )
    return {
        "graph": graph,
        "clean": not unresolved and not missing,
        "commit": commit or g.get("commit"),
        "merged_stubs": merged,
        "removed_orphan_stubs": orphans,
        "unresolved_stubs": unresolved,
        "scanned_paths": paths,
        "missing_from_graph": missing[:100],
        "missing_count": len(missing),
        "stats": await graph_stats(graph),
    }


async def query_graph(graph: str, cypher: str, params: dict | None = None) -> dict:
    await _require_graph(graph)
    if m := WRITE_RE.search(cypher):
        raise KGError(
            f"query_graph is read-only ({m.group(1).upper()} is not allowed). If a "
            "string literal triggered this, pass the value as a parameter instead."
        )
    try:
        rows = await db.read(cypher, **{**(params or {}), "graph": graph})
    except Neo4jError as e:
        raise KGError(f"query failed: {e.message}") from e
    out = {"rows": rows[:QUERY_ROW_LIMIT], "count": len(rows)}
    if len(rows) > QUERY_ROW_LIMIT:
        out["truncated"] = True
    return out


# ── Exploration (read-only, for explorer agents) ─────────────────────────────

STATUS_LIST_LIMIT = 100
SEARCH_LIMIT = 100
SEARCH_NODES = ("class", "method", "attribute", "namespace")
# What a hit shows of each node; empty values are left out.
SEARCH_FIELDS = {
    "class": ("qualified_name", "kind", "template_params", "file", "line", "description"),
    "method": (
        "name",
        "signature",
        "return_type",
        "visibility",
        "file",
        "line",
        "decl_file",
        "decl_line",
        "description",
    ),
    "attribute": ("name", "type", "visibility", "file", "line", "description"),
    "namespace": ("name", "used_by"),
}
STOP_WORDS = {"a", "an", "and", "the", "of", "to", "in", "on", "for", "or", "is", "by", "with"}


async def graph_status(graph: str) -> dict:
    """Where the graph stands against the code: the commit it was synced to, the repository's
    HEAD, the source files changed since that commit and the classes with a location in them
    (their stored lines may have moved)."""
    g = await _require_graph(graph)
    tree = SourceTree(g["source_root"])
    repo = await asyncio.to_thread(tree.git_position, g.get("commit"))
    changed = await asyncio.to_thread(tree.changed_files, g.get("commit"))
    stale = []
    if changed:
        rows = await list_classes(graph, changed, include_stubs=False)
        stale = [r["qualified_name"] for r in rows]
    out = {
        "graph": graph,
        "source_root": g["source_root"],
        "synced_commit": g.get("commit"),
        "updated_at": g.get("updated_at"),
        "stats": await graph_stats(graph),
        "repo": repo,
        "changed_files": None if changed is None else changed[:STATUS_LIST_LIMIT],
        "stale_classes": stale[:STATUS_LIST_LIMIT],
    }
    for key, items in (("changed_files", changed or []), ("stale_classes", stale)):
        if len(items) > STATUS_LIST_LIMIT:
            out[f"{key}_total"] = len(items)
    if repo is None:
        out["note"] = "the source root is not a git repository: changes cannot be detected"
    elif changed is None:
        out["note"] = (
            "no build or update has finished, so no synced commit: any line may have moved"
        )
    return out


def _search_terms(query: str) -> list[str]:
    words = (w.strip(":") for w in re.findall(r"[\w:~]+", query.lower()))
    return list(dict.fromkeys(w for w in words if w and w not in STOP_WORDS))


async def search_graph(graph: str, query: str, node: str | None = None, limit: int = 20) -> dict:
    """Classes, methods, attributes and namespaces whose qualified name (`Owner::name`),
    description, or signature/type contain the words of `query`. Hits with every word come
    first, then name matches before description matches; the others are marked partial."""
    await _require_graph(graph)
    terms = _search_terms(query)
    if not terms:
        raise KGError("query has no word to search for")
    node = (node or "").strip() or None
    if node is not None and node not in SEARCH_NODES:
        raise KGError(f"node must be one of {', '.join(SEARCH_NODES)}")
    limit = max(1, min(limit, SEARCH_LIMIT))

    # `full` is the qualified name, `text` the rest that is searched; both lowercased here so the
    # database keeps only nodes with at least one of the words.
    match_any = "WHERE any(t IN $terms WHERE full CONTAINS t OR text CONTAINS t)"
    queries = {
        "class": "MATCH (c:Class {graph: $graph}) WHERE coalesce(c.stub, false) = false "
        "WITH c, toLower(c.qualified_name) AS full, toLower(coalesce(c.description, '')) AS text "
        f"{match_any} RETURN null AS owner, properties(c) AS p, full, text",
        "method": "MATCH (c:Class {graph: $graph})-[:HAS_METHOD]->(m) "
        "WITH c, m, toLower(c.qualified_name + '::' + m.name) AS full, "
        "toLower(coalesce(m.description, '') + ' ' + coalesce(m.return_type, '') + ' ' + "
        "coalesce(m.signature, '')) AS text "
        f"{match_any} RETURN c.qualified_name AS owner, properties(m) AS p, full, text",
        "attribute": "MATCH (c:Class {graph: $graph})-[:HAS_ATTRIBUTE]->(a) "
        "WITH c, a, toLower(c.qualified_name + '::' + a.name) AS full, "
        "toLower(coalesce(a.description, '') + ' ' + coalesce(a.type, '')) AS text "
        f"{match_any} RETURN c.qualified_name AS owner, properties(a) AS p, full, text",
        "namespace": "MATCH (n:Namespace {graph: $graph}) WITH n, toLower(n.name) AS full, '' AS text "
        f"{match_any} OPTIONAL MATCH (c:Class)-[:USES]->(n) "
        "WITH n, full, text, collect(c.qualified_name) AS used_by "
        "RETURN null AS owner, {name: n.name, used_by: used_by} AS p, full, text",
    }

    async def work(tx: AsyncManagedTransaction) -> dict[str, list[dict]]:
        return {
            k: await tx_rows(tx, q, graph=graph, terms=terms)
            for k, q in queries.items()
            if node in (None, k)
        }

    async with db.driver.session() as s:
        rows = await s.execute_read(work)

    ranked = []
    for k, node_rows in rows.items():
        for r in node_rows:
            name = (r["p"].get("name") or "").lower()
            score = missed = 0
            for t in terms:
                if t in (name, r["full"]):
                    score += 10
                elif t in r["full"]:
                    score += 5
                elif t in r["text"]:
                    score += 1
                else:
                    missed += 1
            hit = {"node": k, **({"class": r["owner"]} if r["owner"] else {})}
            hit |= {f: r["p"][f] for f in SEARCH_FIELDS[k] if r["p"].get(f) not in (None, "")}
            if missed:
                hit["partial"] = True
            order = (missed, -score, SEARCH_NODES.index(k), r["full"], hit.get("line", 0))
            ranked.append((order, hit))
    ranked.sort(key=lambda x: x[0])
    return {"query": query, "total": len(ranked), "hits": [hit for _, hit in ranked[:limit]]}


# ── Overview & source (the web UI) ───────────────────────────────────────────


async def graph_overview(graph: str) -> dict:
    """The whole graph in one payload: every class with its members and namespaces, every
    Class->Class USES edge, the namespaces (declared in the repository or not) and where the
    repository's HEAD stands against the synced commit. No row limit, unlike query_graph."""
    g = await _require_graph(graph)

    async def work(tx: AsyncManagedTransaction) -> dict:
        q = {"graph": graph}
        classes = await tx_rows(
            tx,
            "MATCH (c:Class {graph: $graph}) RETURN properties(c) AS c ORDER BY c.qualified_name",
            **q,
        )
        members = {}
        for rel, key in (("HAS_METHOD", "methods"), ("HAS_ATTRIBUTE", "attributes")):
            members[key] = await tx_rows(
                tx,
                f"MATCH (c:Class {{graph: $graph}})-[:{rel}]->(m) "
                "RETURN c.qualified_name AS cls, properties(m) AS m ORDER BY m.file, m.line",
                **q,
            )
        uses = await tx_rows(
            tx,
            "MATCH (s:Class {graph: $graph})-[r:USES]->(t:Class) RETURN s.qualified_name AS "
            "source, t.qualified_name AS target, r.kinds AS kinds ORDER BY source, target",
            **q,
        )
        ns_uses = await tx_rows(
            tx,
            "MATCH (c:Class {graph: $graph})-[:USES]->(n:Namespace) "
            "RETURN c.qualified_name AS cls, n.name AS ns ORDER BY cls, ns",
            **q,
        )
        namespaces = await tx_rows(
            tx, "MATCH (n:Namespace {graph: $graph}) RETURN n.name AS name ORDER BY name", **q
        )
        return {
            "classes": classes,
            "members": members,
            "uses": uses,
            "ns_uses": ns_uses,
            "namespaces": namespaces,
        }

    async with db.driver.session() as s:
        rows = await s.execute_read(work)

    by_class = {
        r["c"]["qualified_name"]: {
            **_props(r["c"]),
            "methods": [],
            "attributes": [],
            "namespaces": [],
        }
        for r in rows["classes"]
    }
    for key, member_rows in rows["members"].items():
        for r in member_rows:
            by_class[r["cls"]][key].append(_props(r["m"]))
    users: dict[str, int] = {}
    for r in rows["ns_uses"]:
        by_class[r["cls"]]["namespaces"].append(r["ns"])
        users[r["ns"]] = users.get(r["ns"], 0) + 1

    tree = SourceTree(g["source_root"])
    # Same scope as finalize_graph's cross-check: the top folders the classes live in.
    dirs = sorted({c["file"].split("/")[0] for c in by_class.values() if c.get("file")})
    declared = await asyncio.to_thread(tree.declared_namespaces, dirs)
    repo = await asyncio.to_thread(tree.git_position, g.get("commit"))
    return {
        "graph": g,
        "repo": repo,
        "classes": list(by_class.values()),
        "uses": rows["uses"],
        "namespaces": [
            {
                "name": r["name"],
                "users": users.get(r["name"], 0),
                "declared": r["name"].split("::")[0] in declared,
            }
            for r in rows["namespaces"]
        ],
    }


async def read_source(graph: str, file: str, line: int, context: int = 12) -> dict:
    """Lines `line - context` .. `line + context` of a repository file (for code previews)."""
    g = await _require_graph(graph)
    tree = SourceTree(g["source_root"])
    try:
        rel = tree.rel(file)
    except SourceError as e:
        raise KGError(str(e)) from e
    lines = tree.lines(rel)
    context = max(0, min(context, 200))
    start = max(1, min(line, len(lines)) - context)
    return {
        "file": rel,
        "line": line,
        "start": start,
        "lines": lines[start - 1 : line + context],
        "total": len(lines),
    }
