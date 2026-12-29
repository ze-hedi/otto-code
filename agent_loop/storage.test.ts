import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Agent, Storage } from "./agent.js";
import { DeepSeekModel } from "./models/deepseek.js";
import type { StreamEvent } from "./models/model.js";
import { AgentRuntime } from "./utils/runtime.js";

test("disk sessions link nodes, batch three turns and flush the remainder", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-"));
  const storagePath = join(dir, "nested", "session.jsonl");
  const read = () => readFileSync(storagePath, "utf8").trimEnd().split("\n").map(line => JSON.parse(line));
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = key;
    rmSync(dir, { recursive: true, force: true });
  });
  t.mock.method(DeepSeekModel.prototype, "stream", async function* (message: string): AsyncGenerator<StreamEvent> {
    yield { type: "thinking", text: "one" };
    yield { type: "provider_event", provider: "deepseek", event: {} };
    yield { type: "thinking", text: " two" };
    yield { type: "text", text: "hi" };
    yield { type: "text", text: "!" };
    yield { type: "tool_call", id: message, name: "echo", arguments: '{"n":1}' };
    yield { type: "finish", reason: "tool_calls" };
  });
  const base = { model: "deepseek/deepseek-flash", maxTokens: 100 };
  const memoryless = new Agent(base);
  assert.equal(memoryless.storage, Storage.None);
  memoryless.flush();
  assert.throws(() => new Agent({ ...base, storage: Storage.Disk, storagePath: "" }), /storagePath/);
  const agent = new Agent({
    ...base, storage: Storage.Disk, storagePath, systemPrompt: "Hello",
    generation: { reasoningEffort: "high" },
    guardrails: { tool_execution: [{ check: async call => call.id !== "2" }] },
    tools: [{ name: "echo", label: "Echo", description: "Echo",
      execute: async (_, args) => ({ content: [args] }) }],
  });
  const runtime = new AgentRuntime(agent);
  async function turn(id: string) {
    for await (const event of runtime.stream(id)) {
      if (event.type === "finish") break;
      if (event.type === "tool_call") await runtime.executeTool(event.call);
    }
  }
  await turn("1");
  await turn("2");
  assert.equal(read().length, 2);
  await turn("3");
  const [header, root, ...nodes] = read();
  assert.deepEqual(header, { type: "session", model: base.model, effort: "high",
    system_prompt: "Hello\n\n## Available tools ##\necho: Echo" });
  assert.equal(root.type, "root");
  assert.equal(root.parent_id, null);
  assert.equal(nodes.length, 15);
  for (const node of [root, ...nodes]) {
    assert.match(node.node_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  }
  assert.equal(new Set([root, ...nodes].map(n => n.node_id)).size, 16);
  nodes.forEach((node, i) => assert.equal(node.parent_id, (nodes[i - 1] ?? root).node_id));
  assert.deepEqual(nodes.slice(0, 5).map(n => n.type), ["message", "thinking", "message", "tool_call", "tool_result"]);
  assert.equal(nodes[1].text, "one two");
  assert.equal(nodes[2].text, "hi!");
  assert.equal(nodes[3].tool_name, "echo");
  assert.equal(nodes[4].tool_name, "echo");
  assert.equal(nodes[4].tool_call_id, nodes[3].tool_call_id);
  assert.deepEqual(nodes[4].result.content, [{ n: 1 }]);
  assert.equal(nodes[9].status, "blocked");
  await turn("4");
  assert.equal(read().length, 17);
  agent.flush();
  agent.flush();
  assert.equal(read().length, 22);
  assert.throws(() => new Agent({ ...base, storage: Storage.Disk, storagePath }), /EEXIST/);
});
