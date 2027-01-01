import asyncio
import shutil
import subprocess
import uuid

import pytest

from app import store
from app.models import ClassIn, MethodIn

SHAPE_H = "src/include/shapes/Shape.h"
CIRCLE_H = "src/include/shapes/Circle.h"
CIRCLE_CPP = "src/shapes/Circle.cpp"
CANVAS_H = "src/include/Canvas.h"


def shape(line, methods=("~Shape", "Area", "Name")) -> ClassIn:
    all_methods = {
        "~Shape": {
            "name": "~Shape",
            "visibility": "public",
            "file": SHAPE_H,
            "line": line(SHAPE_H, "~Shape"),
            "description": "Virtual destructor.",
        },
        "Area": {
            "name": "Area",
            "signature": "() const",
            "return_type": "double",
            "visibility": "public",
            "file": SHAPE_H,
            "line": line(SHAPE_H, "Area"),
            "description": "Area of the shape.",
        },
        "Name": {
            "name": "Name",
            "signature": "() const",
            "return_type": "std::string",
            "visibility": "public",
            "file": SHAPE_H,
            "line": line(SHAPE_H, "std::string Name() const"),
            "description": "Display name.",
        },
    }
    return ClassIn(
        qualified_name="geo::Shape",
        kind="class",
        file=SHAPE_H,
        line=line(SHAPE_H, "class Shape"),
        description="Abstract base of all shapes.",
        methods=[all_methods[m] for m in methods],
        attributes=[
            {
                "name": "name_",
                "type": "std::string",
                "visibility": "protected",
                "file": SHAPE_H,
                "line": line(SHAPE_H, "name_"),
                "description": "Display name.",
            }
        ],
    )


def circle(line, area_line=None) -> ClassIn:
    return ClassIn(
        qualified_name="geo::Circle",
        kind="class",
        file=CIRCLE_H,
        line=line(CIRCLE_H, "class Circle"),
        description="A circle.",
        methods=[
            {
                "name": "Circle",
                "signature": "(double radius)",
                "visibility": "public",
                "file": CIRCLE_CPP,
                "line": line(CIRCLE_CPP, "Circle::Circle"),
                "decl_file": CIRCLE_H,
                "decl_line": line(CIRCLE_H, "explicit Circle"),
                "description": "Builds a circle.",
            },
            {
                "name": "Area",
                "signature": "() const",
                "return_type": "double",
                "visibility": "public",
                "file": CIRCLE_CPP,
                "line": area_line or line(CIRCLE_CPP, "Circle::Area"),
                "decl_file": CIRCLE_H,
                "decl_line": line(CIRCLE_H, "double Area"),
                "description": "pi r^2.",
            },
        ],
        attributes=[
            {
                "name": "radius_",
                "type": "double",
                "visibility": "private",
                "file": CIRCLE_H,
                "line": line(CIRCLE_H, "radius_"),
                "description": "Radius.",
            }
        ],
        uses=[{"target": "Shape", "kinds": ["inherits"]}],
        namespaces=["geo"],
    )


def canvas(line, uses) -> ClassIn:
    return ClassIn(
        qualified_name="Canvas",
        kind="class",
        file=CANVAS_H,
        line=line(CANVAS_H, "class Canvas"),
        description="Holds circles.",
        methods=[
            {
                "name": "Add",
                "signature": "(const geo::Circle& c)",
                "return_type": "void",
                "visibility": "public",
                "file": CANVAS_H,
                "line": line(CANVAS_H, "void Add"),
                "description": "Adds a circle.",
            }
        ],
        uses=uses,
        namespaces=["std", "ext::drawing", "::geo"],
    )


async def test_open_graph_creates_then_loads(repo):
    name = f"t_{uuid.uuid4().hex[:10]}"
    with pytest.raises(store.KGError, match="pass source_root"):
        await store.open_graph(name)
    first = await store.open_graph(name, str(repo))
    assert first["created"] and first["mode"] == "build" and first["stats"]["classes"] == 0
    again = await store.open_graph(name)
    assert not again["created"] and again["source_root"] == str(repo)
    with pytest.raises(store.KGError, match="snake_case"):
        await store.open_graph("Bad-Name", str(repo))
    await store.delete_graph(name)


async def test_open_graph_by_source_root_binds_one_graph_per_repo(tmp_path):
    with pytest.raises(store.KGError, match="source_root"):
        await store.open_graph()
    tag = uuid.uuid4().hex[:8]
    repo_a, repo_b = tmp_path / "a" / f"My-Repo.{tag}", tmp_path / "b" / f"My-Repo.{tag}"
    repo_a.mkdir(parents=True)
    repo_b.mkdir(parents=True)
    first = await store.open_graph(source_root=str(repo_a))
    assert first["created"] and first["graph"] == f"my_repo_{tag}"
    again = await store.open_graph(source_root=str(repo_a) + "/")
    assert not again["created"] and again["graph"] == first["graph"]
    # same folder name, other repository: its own graph
    other = await store.open_graph(source_root=str(repo_b))
    assert other["created"] and other["graph"] == f"my_repo_{tag}_2"
    assert other["source_root"] == str(repo_b)
    for g in (first, other):
        await store.delete_graph(g["graph"])


async def test_find_graph_never_creates_one(tmp_path):
    repo = tmp_path / f"repo_{uuid.uuid4().hex[:8]}"
    repo.mkdir()
    with pytest.raises(store.KGError, match="no knowledge graph"):
        await store.find_graph(str(repo))
    created = await store.open_graph(source_root=str(repo))
    assert created["created"]  # find_graph left nothing behind
    found = await store.find_graph(str(repo) + "/")
    assert found["graph"] == created["graph"] and found["source_root"] == str(repo)
    assert found["stats"]["classes"] == 0
    await store.delete_graph(created["graph"])


async def test_upsert_and_get_class(graph, line):
    out = await store.upsert_class(graph, shape(line))
    assert out["methods"] == 3 and out["attributes"] == 1
    got = await store.get_class(graph, "geo::Shape")
    assert got["name"] == "Shape" and got["namespace"] == "geo" and got["kind"] == "class"
    assert [m["name"] for m in got["methods"]] == ["~Shape", "Area", "Name"]
    assert got["attributes"][0]["line"] == line(SHAPE_H, "name_")


async def test_wrong_line_is_rejected_with_hint_and_nothing_written(graph, line):
    with pytest.raises(store.KGError) as e:
        await store.upsert_class(graph, circle(line, area_line=1))
    msg = str(e.value)
    assert "nothing written" in msg and f"line(s) {line(CIRCLE_CPP, 'Circle::Area')}" in msg
    with pytest.raises(store.NotFound):
        await store.get_class(graph, "geo::Circle")


async def test_path_outside_repo_is_rejected(graph, line):
    cls = shape(line)
    cls.file = "../../etc/passwd"
    with pytest.raises(store.KGError, match="outside the repository"):
        await store.upsert_class(graph, cls)


async def test_overloads_are_kept_apart(graph, line):
    cls = shape(line)
    cls.methods.append(
        MethodIn(
            name="Name",
            signature="(int width) const",
            return_type="std::string",
            visibility="public",
            file=SHAPE_H,
            line=line(SHAPE_H, "Name(int width)"),
            description="Display name padded to a width.",
        )
    )
    out = await store.upsert_class(graph, cls)
    assert out["methods"] == 4


async def test_stub_is_absorbed_when_the_class_is_written(graph, line):
    await store.upsert_class(graph, shape(line))
    out = await store.upsert_class(
        graph,
        canvas(
            line,
            [
                {"target": "Circle", "kinds": ["member"]},
                {"target": "geo::Circle", "kinds": ["signature"]},
            ],
        ),
    )
    assert {u["how"] for u in out["uses"]} == {"stub"}
    stubs = [c for c in await store.list_classes(graph) if c["stub"]]
    assert {c["qualified_name"] for c in stubs} == {"Circle", "geo::Circle"}

    out = await store.upsert_class(graph, circle(line))
    assert out["uses"] == [{"target": "Shape", "points_to": "geo::Shape", "how": "resolved"}]
    assert out["absorbed_stubs"] == ["Circle"]  # `geo::Circle` was the same node: just promoted
    got = await store.get_class(graph, "Canvas")
    assert got["uses"] == [
        {"target": "geo::Circle", "kinds": ["signature", "member"], "stub": False}
    ]
    assert not [c for c in await store.list_classes(graph) if c["stub"]]


async def test_two_spellings_of_one_target_make_one_edge(graph, line):
    await store.upsert_class(graph, shape(line))
    await store.upsert_class(graph, circle(line))
    await store.upsert_class(
        graph,
        canvas(
            line,
            [
                {"target": "Circle", "kinds": ["member"]},
                {"target": "geo::Circle<int>", "kinds": ["signature", "member"]},
            ],
        ),
    )
    got = await store.get_class(graph, "Canvas")
    assert got["uses"] == [
        {"target": "geo::Circle", "kinds": ["member", "signature"], "stub": False}
    ]


async def test_replace_keeps_incoming_edges(graph, line):
    await store.upsert_class(graph, shape(line))
    await store.upsert_class(graph, circle(line))
    await store.upsert_class(graph, shape(line, methods=("Area",)))
    got = await store.get_class(graph, "geo::Shape")
    assert [m["name"] for m in got["methods"]] == ["Area"]
    assert got["used_by"] == [{"source": "geo::Circle", "kinds": ["inherits"]}]
    stats = (await store.open_graph(graph))["stats"]
    assert stats["methods"] == 1 + 2  # old Shape methods are gone, not orphaned


async def test_namespaces_skip_std_and_own(graph, line):
    out = await store.upsert_class(graph, canvas(line, []))
    assert out["namespaces"] == ["ext::drawing", "geo"]
    assert out["ignored_namespaces"] == ["std"]
    out = await store.upsert_class(graph, circle(line))
    assert out["namespaces"] == [] and out["ignored_namespaces"] == ["geo"]
    stats = (await store.open_graph(graph))["stats"]
    assert stats["namespaces"] == 2 and stats["uses_namespace_edges"] == 2


async def test_graphs_are_isolated(graph, repo, line):
    other = f"t_{uuid.uuid4().hex[:10]}"
    await store.open_graph(other, str(repo))
    try:
        await store.upsert_class(graph, shape(line))
        await store.upsert_class(other, shape(line, methods=("Area",)))
        assert len((await store.get_class(graph, "geo::Shape"))["methods"]) == 3
        assert len((await store.get_class(other, "geo::Shape"))["methods"]) == 1
    finally:
        await store.delete_graph(other)
    assert len((await store.get_class(graph, "geo::Shape"))["methods"]) == 3


async def test_finalize_reports_missing_and_records_commit(graph, line):
    for cls in (
        shape(line),
        circle(line),
        canvas(line, [{"target": "Circle", "kinds": ["member"]}]),
    ):
        await store.upsert_class(graph, cls)
    with pytest.raises(store.KGError, match="git hash"):
        await store.finalize_graph(graph, "not-a-hash")
    out = await store.finalize_graph(graph, "ABC1234")
    missing = {m["name"] for m in out["missing_from_graph"]}
    assert missing == {"Unwritten", "Point", *(f"C{i}" for i in range(10))}  # no Forward, Color
    assert not out["clean"] and out["scanned_paths"] == ["src"]
    loaded = await store.open_graph(graph)
    assert loaded["mode"] == "update" and loaded["commit"] == "abc1234"


async def test_ambiguous_target_stays_a_stub_with_candidates(graph, repo, line):
    points = "src/include/Points.h"
    text = (repo / points).read_text().splitlines()
    lines = [i + 1 for i, t in enumerate(text) if "struct Point" in t]
    for ns, ln in zip(("a", "b"), lines, strict=True):
        await store.upsert_class(
            graph,
            ClassIn(
                qualified_name=f"{ns}::Point",
                kind="struct",
                file=points,
                line=ln,
                description="A point.",
            ),
        )
    await store.upsert_class(graph, canvas(line, [{"target": "Point", "kinds": ["body"]}]))
    out = await store.finalize_graph(graph, paths=["src/include/shapes"])
    assert out["unresolved_stubs"] == [
        {"stub": "Point", "used_by": ["Canvas"], "candidates": ["a::Point", "b::Point"]}
    ]


async def test_query_graph_is_read_only(graph, line):
    await store.upsert_class(graph, shape(line))
    with pytest.raises(store.KGError, match="read-only"):
        await store.query_graph(graph, "MATCH (c:Class {graph: $graph}) DETACH DELETE c")
    out = await store.query_graph(
        graph,
        "MATCH (c:Class {graph: $graph})-[:HAS_METHOD]->(m) WHERE m.name = $n "
        "RETURN m.line AS line",
        {"n": "Area"},
    )
    assert out == {"rows": [{"line": line(SHAPE_H, "Area")}], "count": 1}


async def test_delete_class(graph, line):
    await store.upsert_class(graph, shape(line))
    await store.upsert_class(graph, circle(line))
    out = await store.delete_class(graph, "geo::Shape")
    assert out == {"deleted": "geo::Shape", "members_deleted": 4, "was_used_by": ["geo::Circle"]}
    with pytest.raises(store.NotFound):
        await store.delete_class(graph, "geo::Shape")
    assert (await store.get_class(graph, "geo::Circle"))["uses"] == []


async def test_list_classes_by_files(graph, line):
    for cls in (shape(line), circle(line)):
        await store.upsert_class(graph, cls)
    rows = await store.list_classes(graph, files=[CIRCLE_CPP])
    assert [r["qualified_name"] for r in rows] == ["geo::Circle"]
    assert rows[0]["methods"] == 2 and rows[0]["attributes"] == 1


async def test_concurrent_upserts_converge(graph, line):
    many = "src/include/Many.h"

    def cls(i: int) -> ClassIn:
        return ClassIn(
            qualified_name=f"many::C{i}",
            kind="class",
            file=many,
            line=line(many, f"class C{i} "),
            description=f"Class {i}.",
            uses=[{"target": f"C{(i + 1) % 10}", "kinds": ["member"]}],
        )

    await asyncio.gather(*(store.upsert_class(graph, cls(i)) for i in range(10)))
    out = await store.finalize_graph(graph)
    assert out["unresolved_stubs"] == []
    rows = await store.query_graph(
        graph,
        "MATCH (a:Class {graph: $graph})-[:USES]->(b:Class) RETURN a.qualified_name AS a, "
        "b.qualified_name AS b ORDER BY a",
    )
    assert [(r["a"], r["b"]) for r in rows["rows"]] == sorted(
        (f"many::C{i}", f"many::C{(i + 1) % 10}") for i in range(10)
    )


async def test_finalize_removes_placeholders_nobody_uses(graph, line):
    await store.upsert_class(graph, canvas(line, [{"target": "Ghost", "kinds": ["body"]}]))
    await store.upsert_class(graph, canvas(line, []))  # the wrong use is fixed by a rewrite
    out = await store.finalize_graph(graph, paths=["src/include/shapes"])
    assert out["removed_orphan_stubs"] == ["Ghost"] and out["unresolved_stubs"] == []
    assert out["stats"]["stubs"] == 0


async def test_blank_optional_inputs_mean_not_given(graph, line):
    await store.upsert_class(graph, shape(line))
    out = await store.finalize_graph(graph, commit="", paths=[])
    assert out["commit"] is None and out["scanned_paths"] == ["src"]
    assert (await store.open_graph(graph))["mode"] == "build"
    assert len(await store.list_classes(graph, namespace="")) == 1
    m = MethodIn(
        name="Area",
        visibility="public",
        file=SHAPE_H,
        line=1,
        decl_file="",
        decl_line=0,
        description="Area of the shape.",
    )
    assert m.decl_file is None and m.decl_line is None


async def test_overview_holds_classes_members_uses_and_namespaces(graph, line):
    await store.upsert_class(graph, shape(line))
    await store.upsert_class(graph, circle(line))
    await store.upsert_class(graph, canvas(line, [{"target": "Circle", "kinds": ["member"]}]))
    out = await store.graph_overview(graph)
    assert out["graph"]["name"] == graph and out["repo"] is None  # the test repo is not git
    classes = {c["qualified_name"]: c for c in out["classes"]}
    assert list(classes) == ["Canvas", "geo::Circle", "geo::Shape"]
    assert [m["name"] for m in classes["geo::Shape"]["methods"]] == ["~Shape", "Area", "Name"]
    assert [a["name"] for a in classes["geo::Circle"]["attributes"]] == ["radius_"]
    assert "graph" not in classes["geo::Circle"]["methods"][0]
    assert classes["Canvas"]["namespaces"] == ["ext::drawing", "geo"]
    assert out["uses"] == [
        {"source": "Canvas", "target": "geo::Circle", "kinds": ["member"]},
        {"source": "geo::Circle", "target": "geo::Shape", "kinds": ["inherits"]},
    ]
    # `geo` is declared in the repository; `ext::drawing` only appears as an alias target.
    assert out["namespaces"] == [
        {"name": "ext::drawing", "users": 1, "declared": False},
        {"name": "geo", "users": 1, "declared": True},
    ]


async def test_read_source_returns_a_window_inside_the_repository(graph, line):
    n = line(CIRCLE_H, "class Circle")
    out = await store.read_source(graph, CIRCLE_H, n, context=1)
    assert out["start"] == n - 1 and len(out["lines"]) == 3
    assert "class Circle" in out["lines"][1]
    with pytest.raises(store.KGError, match="outside the repository"):
        await store.read_source(graph, "../../etc/passwd", 1)


async def test_search_graph_ranks_names_before_descriptions(graph, line):
    await store.upsert_class(graph, shape(line))
    await store.upsert_class(graph, circle(line))
    await store.upsert_class(graph, canvas(line, [{"target": "Circle", "kinds": ["member"]}]))

    area = await store.search_graph(graph, "Area")
    assert area["total"] == 2
    assert area["hits"][0] == {
        "node": "method",
        "class": "geo::Circle",
        "name": "Area",
        "signature": "() const",
        "return_type": "double",
        "visibility": "public",
        "file": CIRCLE_CPP,
        "line": line(CIRCLE_CPP, "Circle::Area"),
        "decl_file": CIRCLE_H,
        "decl_line": line(CIRCLE_H, "double Area"),
        "description": "pi r^2.",
    }
    assert area["hits"][1]["class"] == "geo::Shape"

    # Exact names, then names that contain the word, then descriptions and signatures.
    hits = (await store.search_graph(graph, "circle"))["hits"]
    assert [
        (h["node"], h.get("class"), h.get("name") or h.get("qualified_name")) for h in hits
    ] == [
        ("class", None, "geo::Circle"),
        ("method", "geo::Circle", "Circle"),
        ("method", "geo::Circle", "Area"),
        ("attribute", "geo::Circle", "radius_"),
        ("class", None, "Canvas"),
        ("method", "Canvas", "Add"),
    ]
    assert [h["name"] for h in (await store.search_graph(graph, "display name"))["hits"]] == [
        "Name",
        "name_",
    ]
    qualified = await store.search_graph(graph, "Shape::Area")
    assert [h["class"] for h in qualified["hits"]] == ["geo::Shape"]

    # Hits missing a word come last, marked partial.
    both = (await store.search_graph(graph, "radius circle"))["hits"]
    assert [h.get("name") for h in both[:2]] == ["Circle", "radius_"]
    assert not any(h.get("partial") for h in both[:2])
    assert next(h for h in both if h.get("qualified_name") == "geo::Circle")["partial"] is True

    only = await store.search_graph(graph, "circle", node="attribute")
    assert [h["name"] for h in only["hits"]] == ["radius_"]
    assert (await store.search_graph(graph, "drawing"))["hits"] == [
        {"node": "namespace", "name": "ext::drawing", "used_by": ["Canvas"]}
    ]
    assert (await store.search_graph(graph, "circle", limit=1))["total"] == 6
    with pytest.raises(store.KGError, match="no word"):
        await store.search_graph(graph, "the of")
    with pytest.raises(store.KGError, match="node must be one of"):
        await store.search_graph(graph, "circle", node="function")


async def test_graph_status_lists_files_changed_since_the_synced_commit(repo, line, tmp_path):
    root = tmp_path / "git_repo"
    shutil.copytree(repo, root)

    def git(*args: str) -> str:
        cmd = ["git", "-C", str(root), "-c", "user.name=t", "-c", "user.email=t@t", *args]
        return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout.strip()

    git("init", "-q")
    git("add", ".")
    git("commit", "-qm", "init")
    commit = git("rev-parse", "--short", "HEAD")
    name = f"t_{uuid.uuid4().hex[:10]}"
    await store.open_graph(name, str(root))
    try:
        fresh = await store.graph_status(name)
        assert fresh["changed_files"] is None and "no synced commit" in fresh["note"]

        await store.upsert_class(name, shape(line))
        await store.upsert_class(name, circle(line))
        await store.finalize_graph(name, commit)
        synced = await store.graph_status(name)
        assert synced["synced_commit"] == commit and synced["repo"] == {"head": commit, "behind": 0}
        assert synced["changed_files"] == [] and synced["stale_classes"] == []
        assert synced["stats"]["classes"] == 2

        (root / CIRCLE_CPP).write_text((root / CIRCLE_CPP).read_text() + "// edited\n")
        (root / "src/include/New.h").write_text("#pragma once\n")
        (root / "notes.txt").write_text("not a source file\n")
        out = await store.graph_status(name)
        assert out["changed_files"] == ["src/include/New.h", CIRCLE_CPP]
        assert out["stale_classes"] == ["geo::Circle"]
    finally:
        await store.delete_graph(name)


async def test_graph_status_without_git(graph):
    out = await store.graph_status(graph)
    assert out["repo"] is None and out["changed_files"] is None
    assert "not a git repository" in out["note"]
