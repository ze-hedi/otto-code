import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createCodingTools } from "../utils/tools.js";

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
