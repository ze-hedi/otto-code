from app.models import ClassIn
from app.source import SourceTree, verify_class

STORE_TS = """\
import { Router } from "express";

export interface AgentStore {
  get(id: string): Agent;
}

export default class MongoStore implements AgentStore {
  get(id: string): Agent { return load(id); }
}

export async function createAgent(config: AgentConfig): Promise<Agent> {
  return new MongoStore().get(config.id);
}

const router = Router();
router.post("/:id/clone", async (req, res) => {});
"""


def test_typescript_scan_and_verification(tmp_path):
    (tmp_path / "src").mkdir()
    (tmp_path / "src/store.ts").write_text(STORE_TS)
    tree = SourceTree(str(tmp_path))
    assert [(c["name"], c["line"]) for c in tree.scan_classes(["src"])] == [
        ("AgentStore", 3),
        ("MongoStore", 7),
    ]

    def node(qn, kind, line, methods):
        return ClassIn(
            qualified_name=qn,
            kind=kind,
            file="src/store.ts",
            line=line,
            description="A node.",
            methods=[
                {
                    "name": n,
                    "visibility": "public",
                    "file": "src/store.ts",
                    "line": ln,
                    "description": "A method.",
                }
                for n, ln in methods
            ],
        )

    assert verify_class(tree, node("AgentStore", "interface", 3, [("get", 4)])) == []
    assert (
        verify_class(tree, node("store::createAgent", "service", 11, [("createAgent", 11)])) == []
    )
    assert verify_class(tree, node("store::router", "service", 15, [("/:id/clone", 16)])) == []
    assert verify_class(tree, node("MongoStore", "class", 3, [])) != []  # wrong line
