import socket
import uuid
from pathlib import Path

import pytest

from app import db, store

FILES = {
    "src/include/shapes/Shape.h": """#pragma once
#include <string>

namespace geo {

class Shape {
public:
    virtual ~Shape() = default;
    virtual double Area() const = 0;
    std::string Name() const;
    std::string Name(int width) const;

protected:
    std::string name_;
};

}  // namespace geo
""",
    "src/include/shapes/Circle.h": """#pragma once
#include "shapes/Shape.h"

namespace geo {

class Circle : public Shape {
public:
    explicit Circle(double radius);
    double Area() const override;

private:
    double radius_;
};

}  // namespace geo
""",
    "src/shapes/Circle.cpp": """#include "shapes/Circle.h"

#include <cmath>

namespace geo {

Circle::Circle(double radius) : radius_(radius) {}

double Circle::Area() const { return M_PI * radius_ * radius_; }

}  // namespace geo
""",
    "src/include/Canvas.h": """#pragma once
#include <vector>
#include "shapes/Circle.h"

namespace draw = ::ext::drawing;

class Canvas {
public:
    void Add(const geo::Circle& c);
    double TotalArea() const;

private:
    std::vector<geo::Circle> circles_;
};

struct Forward;
enum class Color { Red, Green };
""",
    "src/include/Unwritten.h": """#pragma once

class Unwritten {
};
""",
    "src/include/Points.h": """#pragma once

namespace a {
struct Point {
    int x;
};
}

namespace b {
struct Point {
    int y;
};
}
""",
    "src/include/Many.h": "#pragma once\nnamespace many {\n"
    + "".join(f"class C{i} {{\n}};\n" for i in range(10))
    + "}\n",
}


def _memgraph_up() -> bool:
    try:
        with socket.create_connection(("localhost", 7687), timeout=1):
            return True
    except OSError:
        return False


if not _memgraph_up():
    pytest.skip("Memgraph is not reachable on localhost:7687", allow_module_level=True)


@pytest.fixture(scope="session")
def repo(tmp_path_factory) -> Path:
    root = tmp_path_factory.mktemp("cpp_repo")
    for rel, text in FILES.items():
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text(text)
    return root


@pytest.fixture(scope="session")
def line(repo):
    """line(file, text) -> 1-based number of the first line of `file` containing `text`."""

    def find(rel: str, text: str) -> int:
        for i, content in enumerate((repo / rel).read_text().splitlines()):
            if text in content:
                return i + 1
        raise AssertionError(f"{text!r} not in {rel}")

    return find


@pytest.fixture(scope="session", autouse=True)
async def schema():
    await db.ensure_schema()


@pytest.fixture
async def graph(repo):
    name = f"t_{uuid.uuid4().hex[:10]}"
    await store.open_graph(name, str(repo))
    yield name
    try:
        await store.delete_graph(name)
    except store.NotFound:
        pass
