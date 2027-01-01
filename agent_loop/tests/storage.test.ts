import assert from "node:assert/strict";
import { existsSync, writeFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Agent, Storage } from "../agent.js";
import { DeepSeekModel } from "../models/deepseek.js";
import type { StreamEvent } from "../models/model.js";
import { AgentRuntime } from "../utils/runtime.js";

test("fresh disk sessions wait for a user message, even after settings changes or close", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-lazy-"));
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = key;
    rmSync(dir, { recursive: true, force: true });
  });
  const folder = join(dir, "sessions");
  const storagePath = join(folder, "chat.jsonl");
  const create = (path: string) => new AgentRuntime(new Agent({
    model: "deepseek/test", storage: Storage.Disk, storagePath: path,
  }));
  const idle = create(join(folder, "idle.jsonl"));
  idle.setEffort("low");
  idle.closeSession();
  const active = create(storagePath);
  active.setEffort("high");
  assert.equal(existsSync(folder), false);
  t.mock.method(DeepSeekModel.prototype, "stream", async function* () {
    const rows = readFileSync(storagePath, "utf8").trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(rows.map(row => row.type), ["session", "root", "settings", "message"]);
    assert.equal(rows[3].role, "user");
    assert.equal(rows[3].text, "hello");
    assert.equal(rows[3].parent_id, rows[1].node_id);
    yield { type: "text" as const, text: "hi" };
    yield { type: "finish" as const, reason: "stop" };
  });
  await active.chat("hello");
  active.closeSession();
  const resumed = AgentRuntime.loadSession(storagePath);
  assert.equal(resumed.getModel().generation?.reasoningEffort, "high");
  resumed.closeSession();
  assert.equal(existsSync(join(folder, "idle.jsonl")), false);
});

test("disk sessions link nodes, flush on every turn", async t => {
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
  assert.equal(read().length, 12);
  await turn("3");
  const [header, root, ...nodes] = read();
  assert.deepEqual(header, { type: "session", model: base.model, max_tokens: 100, generation: { reasoningEffort: "high" }, effort: "high",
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
  assert.equal(read().length, 22);
  agent.flush();
  agent.flush();
  assert.equal(read().length, 22);
  const collision = new AgentRuntime(new Agent({ ...base, storage: Storage.Disk, storagePath }));
  await assert.rejects(collision.chat("do not overwrite"), /EEXIST/);
  collision.closeSession();
  assert.equal(read().length, 22);
});

test("loadSession restores the last branch, original settings and linked append position", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-load-"));
  const path = join(dir, "session.jsonl");
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = key;
    rmSync(dir, { recursive: true, force: true });
  });
  const tools = [{ name: "echo", label: "Echo", description: "Echo",
    execute: async () => { throw new Error("Playback must not run tools"); } }];
  const original = DeepSeekModel.prototype.stream;
  t.mock.method(DeepSeekModel.prototype, "stream", function(this: DeepSeekModel, ...args: Parameters<typeof original>) {
    t.mock.method(this.client.chat.completions, "create", async function* (request: any) {
      assert.equal(request.model, "test");
      assert.equal(request.max_tokens, 321);
      assert.equal(request.reasoning_effort, "high");
      assert.equal(request.messages[0].content, "Hello\n\n## Available tools ##\necho: Echo");
      assert.deepEqual(request.messages.map((m: any) => m.role), ["system", "user", "assistant", "tool", "assistant", "user"]);
      assert.equal(request.messages[3].content, "Tool result withheld.");
      assert.equal(request.messages[4].content, "saved");
      yield { choices: [{ delta: { content: "continued" }, finish_reason: "stop" }] };
    });
    return original.apply(this, args);
  });
  const rows = [
    { type: "session", model: "deepseek/test", system_prompt: "Hello\n\n## Available tools ##\necho: Echo", effort: "high", max_tokens: 321 },
    { type: "root", node_id: "r", parent_id: null },
    { type: "message", node_id: "user", parent_id: "r", role: "user", text: "go" },
    { type: "tool_call", node_id: "call", parent_id: "user", tool_name: "echo", tool_call_id: "a", arguments: {} },
    { type: "tool_result", node_id: "result", parent_id: "call", tool_name: "echo", tool_call_id: "a",
      status: "executed", result: { content: ["secret"] }, injectIntoContext: false },
    { type: "message", node_id: "old", parent_id: "result", role: "assistant", text: "other branch" },
    { type: "message", node_id: "tip", parent_id: "result", role: "assistant", text: "saved" },
  ];
  const file = rows.map(row => JSON.stringify(row)).join("\n");
  writeFileSync(path, file);
  const runtime = AgentRuntime.loadSession(path, { tools });
  assert.equal(readFileSync(path, "utf8"), file);
  assert.equal((await runtime.getMessages()).length, 4);
  const pending = runtime.chat("next");
  assert.throws(() => runtime.closeSession(), /active session/);
  await pending;
  const afterChat = readFileSync(path, "utf8");
  assert.ok(afterChat.startsWith(file + "\n"));
  runtime.closeSession();
  assert.equal(readFileSync(path, "utf8"), afterChat);
  runtime.closeSession();
  await assert.rejects(runtime.chat("closed"), /Session is closed/);
  await assert.rejects(runtime.execute("closed"), /Session is closed/);
  const after = readFileSync(path, "utf8").trimEnd().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(after.slice(0, rows.length), rows);
  assert.equal(after.at(-2).parent_id, "tip");
  assert.equal(after.at(-1).parent_id, after.at(-2).node_id);
  assert.deepEqual(await AgentRuntime.loadSession(path).getMessages(), await runtime.getMessages());
  writeFileSync(path, file.replace('"parent_id":"result"', '"parent_id":"missing"'));
  assert.throws(() => AgentRuntime.loadSession(path), /parent/);
});

test("subagent snapshot nodes remain invisible across a compaction checkpoint", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-child-checkpoint-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "session.jsonl");
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => { if (key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = key; });
  const rows = [
    { type: "session", model: "deepseek/test", system_prompt: "Parent", max_tokens: 100 },
    { type: "root", node_id: "root", parent_id: null },
    { type: "message", node_id: "user", parent_id: "root", role: "user", text: "delegate" },
    { type: "tool_call", node_id: "call", parent_id: "user", tool_name: "helper", tool_call_id: "a", arguments: { task: "go" } },
    { type: "subagent_call", node_id: "child", parent_id: "call", tool_call_node_id: "call", tool_call_id: "a",
      subagent_name: "helper", session: { model: "deepseek/test", system_prompt: "Child", task: "go", status: "completed",
        events: [{ type: "agent_start", message: "go" }, { type: "text", text: "child only" }] } },
    { type: "tool_result", node_id: "result", parent_id: "child", tool_name: "helper", tool_call_id: "a",
      status: "executed", injectIntoContext: true, result: { content: [{ type: "text", text: "answer" }] } },
    { type: "message", node_id: "answer", parent_id: "result", role: "assistant", text: "parent answer" },
    { type: "compaction", node_id: "checkpoint", parent_id: "answer", summary: "delegated",
      tokensBefore: 100, tokensAfter: 20,
      history: { format: "openai", messages: [{ role: "user", content: "Summary of earlier conversation:\ndelegated" }] } },
    { type: "message", node_id: "next", parent_id: "checkpoint", role: "user", text: "next" },
    { type: "message", node_id: "final", parent_id: "next", role: "assistant", text: "continued" },
  ];
  writeFileSync(path, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  const runtime = AgentRuntime.loadSession(path);
  const messages = await runtime.getMessages();
  assert.equal(messages.filter(message => message.role === "toolResult").length, 1);
  assert.doesNotMatch(JSON.stringify(messages), /child only/);
  assert.equal(runtime.getSessionStats().compactions, 1);
  assert.equal(runtime.getSessionStats().chats, 2);
  runtime.closeSession();
  (rows[4] as { tool_call_node_id: string }).tool_call_node_id = "user";
  writeFileSync(path, rows.map(row => JSON.stringify(row)).join("\n") + "\n");
  assert.throws(() => AgentRuntime.loadSession(path), /Invalid subagent call node/);
});
