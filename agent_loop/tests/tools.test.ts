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

test("write and edit hold the path only while the call is running", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "otto-locks-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const locks = new FileLocks();
  const run = (owner: string, name: string, args: object, signal?: AbortSignal) =>
    createCodingTools(cwd, { locks, owner }).find(tool => tool.name === name)!.execute(name, args, signal);
  const write = { path: "x.txt", content: "one" };
  const edit = { path: "./x.txt", oldText: "one", newText: "two" };

  const writing = run("a", "write", write);
  await Promise.all([
    assert.rejects(run("b", "read", { path: "./x.txt" }), /locked by a/),
    assert.rejects(run("b", "edit", edit), /locked by a/),
    assert.rejects(run("a", "write", write), /locked by/),
    assert.rejects(run("c", "write", write), /locked by/),
    writing,
  ]);
  const editing = run("b", "edit", edit);
  await Promise.all([
    assert.rejects(run("a", "read", { path: write.path }), /locked by b/),
    assert.rejects(run("a", "write", write), /locked by b/),
    editing,
  ]);
  assert.equal(await readFile(join(cwd, write.path), "utf8"), "two");

  await assert.rejects(run("a", "edit", edit), /oldText was not found/);
  const controller = new AbortController();
  const cancelled = run("b", "write", write, controller.signal);
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  await run("a", "write", write);
  assert.equal(await readFile(join(cwd, write.path), "utf8"), "one");
});

test("a parent claim blocks both workers until the parent releases it", () => {
  const locks = new FileLocks();
  assert.equal(locks.claim("/x", "kg"), undefined);
  assert.equal(locks.claim("/x", "kg/worker#1"), "kg");
  assert.equal(locks.claim("/x", "kg/worker#2"), "kg");
  locks.release("/x", "kg/worker#1");
  assert.equal(locks.claim("/x", "kg/worker#2"), "kg");
  locks.release("/x", "kg");
  assert.equal(locks.claim("/x", "kg/worker#2"), undefined);
});

test("a parent cannot take over or release a worker's claim", () => {
  const locks = new FileLocks();
  assert.equal(locks.claim("/x", "kg/worker#1"), undefined);
  assert.equal(locks.claim("/x", "kg"), "kg/worker#1");
  locks.release("/x", "kg");
  assert.equal(locks.claim("/x", "kg/worker#2"), "kg/worker#1");
  locks.release("/x", "kg/worker#1");
  assert.equal(locks.claim("/x", "kg"), undefined);
});

test("parallel reads share a path and block mutations until the last release", () => {
  const locks = new FileLocks();
  for (const owner of ["a", "a", "b"]) assert.equal(locks.claim("/x", owner, "read"), undefined);
  locks.release("/x", "a", "read");
  locks.release("/x", "b", "read");
  assert.equal(locks.claim("/x", "c"), "a");
  locks.release("/x", "a", "read");
  assert.equal(locks.claim("/x", "c"), undefined);
});

test("read tools share locks and release them after success, failure and cancellation", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "otto-reads-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const locks = new FileLocks();
  const run = (owner: string, name: string, args: object, signal?: AbortSignal) =>
    createCodingTools(cwd, { locks, owner }).find(tool => tool.name === name)!.execute(name, args, signal);
  const path = "x.txt";
  const write = () => run("c", "write", { path, content: "one" });
  await assert.rejects(run("a", "read", { path }), /ENOENT/);
  await write();
  await Promise.all([
    run("a", "read", { path }),
    run("b", "read", { path }),
    assert.rejects(write(), /locked by a/),
    assert.rejects(run("c", "edit", { path, oldText: "one", newText: "two" }), /locked by a/),
    run("c", "write", { path: "other.txt", content: "independent" }),
  ]);
  await write();
  const controller = new AbortController();
  const reading = run("a", "read", { path }, controller.signal);
  controller.abort();
  await assert.rejects(reading, { name: "AbortError" });
  await write();
});
