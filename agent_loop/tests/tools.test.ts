import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCodingTools } from "../utils/tools.js";
import { FileLocks } from "../utils/file-locks.js";

test("local coding tools read 200 lines and modify files", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "otto-tools-"));
  try {
    const tools = new Map(createCodingTools(cwd).map(tool => [tool.name, tool]));
    const run = (name: string, args: object) => tools.get(name)!.execute(name, args);
    const output = async (name: string, args: object) => {
      const response = await run(name, args);
      return (response.content[0] as { text: string }).text;
    };
    await run("write", { path: "nested/file.txt", content: Array.from({ length: 205 }, (_, i) => `line ${i + 1}`).join("\n") });
    const first = await output("read", { path: "nested/file.txt", limit: 500 });
    assert.match(first, /line 200\n\n\[Showing lines 1-200 of 205/);
    assert.doesNotMatch(first, /line 201/);
    const rest = await output("read", { path: "nested/file.txt", offset: 201 });
    assert.match(rest, /line 205/);
    await run("edit", { path: "nested/file.txt", oldText: "line 205", newText: "last line" });
    assert.match(await readFile(join(cwd, "nested/file.txt"), "utf8"), /last line$/);
    await assert.rejects(run("edit", { path: "nested/file.txt", oldText: "line 2", newText: "x" }), /not unique/);
    const shell = await output("bash", { command: "printf hello" });
    assert.match(shell, /hello\n\[Exit code: 0\]/);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("write and edit fail on a file another agent has claimed until it releases", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "otto-locks-"));
  try {
    const locks = new FileLocks();
    const edit = (owner: string) => createCodingTools(cwd, { locks, owner }).find(tool => tool.name === "edit")!;
    const [a, b] = [edit("coder#1"), edit("coder#2")];
    await createCodingTools(cwd).find(tool => tool.name === "write")!.execute("w", { path: "x.txt", content: "one two" });
    await a.execute("e1", { path: "x.txt", oldText: "one", newText: "1" });
    await a.execute("e2", { path: "./x.txt", oldText: "two", newText: "2" });
    await assert.rejects(b.execute("e3", { path: "x.txt", oldText: "1", newText: "x" }), /being edited by another agent \(coder#1\)/);
    const write = createCodingTools(cwd, { locks, owner: "coder#2" }).find(tool => tool.name === "write")!;
    await assert.rejects(write.execute("w2", { path: "x.txt", content: "lost" }), /being edited by another agent/);
    locks.releaseAll("coder#1");
    await b.execute("e4", { path: "x.txt", oldText: "1", newText: "x" });
    assert.equal(await readFile(join(cwd, "x.txt"), "utf8"), "x 2");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("an agent and its own subagents share claims; other agents stay blocked", () => {
  const locks = new FileLocks();
  assert.equal(locks.claim("/x", "kg/worker#1"), undefined);
  assert.equal(locks.claim("/x", "kg"), undefined);
  assert.equal(locks.claim("/x", "kg/worker#2"), undefined);
  assert.equal(locks.claim("/x", "wiki"), "kg");
  // The parent took the claim over, so its subagent finishing does not free the file.
  locks.releaseAll("kg/worker#1");
  assert.equal(locks.claim("/x", "wiki"), "kg");
  locks.releaseAll("kg");
  assert.equal(locks.claim("/x", "wiki"), undefined);
  assert.equal(locks.claim("/x", "wiki/worker#3"), undefined);
  assert.equal(locks.claim("/x", "kg/worker#4"), "wiki");
});
