import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, Storage } from "../agent.js";
import { DeepSeekModel } from "../models/deepseek.js";
import type { Conversation } from "../models/model.js";
import { createSubagentTools, type SubagentConfig } from "../patterns/subagents.js";
import { AgentRuntime } from "../utils/runtime.js";

test("stateless subagent gets its own playground and returns only its final answer", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-child-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "child.txt"), "child workspace");
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => { if (key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = key; });
  const seen: (Conversation["history"] | undefined)[] = [];
  t.mock.method(DeepSeekModel.prototype, "stream", async function* (_message: string, conversation?: Conversation) {
    seen.push(conversation?.history);
    yield { type: "tool_call" as const, id: "read", name: "read", arguments: JSON.stringify({ path: "child.txt" }) };
    conversation!.next = async function* (replies) {
      yield { type: "text" as const, text: `Answer: ${replies[0].content}` };
      yield { type: "finish" as const, reason: "stop" };
    };
    yield { type: "finish" as const, reason: "tool_calls" };
  });
  const config: SubagentConfig = { name: "researcher", description: "Read a file", guidelines: ["Use for research"],
    model: "deepseek/test", systemPrompt: "You read files.", maxTokens: 100, playground: dir, builtInTools: ["read"] };
  const agent = new Agent({ model: "deepseek/test", maxTokens: 100, systemPrompt: "Parent", subagents: [config] });
  assert.match(agent.systemPrompt, /# Available subagents #/);
  assert.match(agent.systemPrompt, /researcher: Read a file/);
  assert.match(agent.systemPrompt, /Use for research/);
  assert.doesNotMatch(agent.systemPrompt, /You read files/);
  const runtime = new AgentRuntime(agent);
  for (const id of ["one", "two"]) {
    const outcome = await runtime.executeTool({ id, name: "researcher", arguments: { task: "Read child.txt" } });
    assert.equal(outcome.status, "executed");
    assert.match(JSON.stringify(outcome), /child workspace/);
  }
  assert.deepEqual(seen, [undefined, undefined]);
});

test("subagent config validates names and tool collisions", () => {
  const base: SubagentConfig = { name: "helper", description: "Help", model: "deepseek/test",
    systemPrompt: "Help.", maxTokens: 100, playground: "/tmp" };
  assert.throws(() => createSubagentTools([base, base]), /Duplicate subagent/);
  assert.throws(() => createSubagentTools([{ ...base, name: "bad-name" }]), /Invalid subagent name/);
  assert.throws(() => new Agent({ model: "deepseek/test", maxTokens: 100,
    tools: [{ name: "helper", label: "Helper", description: "Help", execute: async () => ({ content: [] }) }],
    subagents: [base] }), /conflicts with a tool/);
});

test("resumed session reattaches subagent tools without duplicating prompt", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-child-resume-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => { if (key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = key; });
  t.mock.method(DeepSeekModel.prototype, "stream", async function* () {
    yield { type: "text" as const, text: "done" };
    yield { type: "finish" as const, reason: "stop" };
  });
  const config: SubagentConfig = { name: "helper", description: "Help", model: "deepseek/test",
    systemPrompt: "Help.", maxTokens: 100, playground: dir };
  const storagePath = join(dir, "session.jsonl");
  const runtime = new AgentRuntime(new Agent({ model: "deepseek/test", maxTokens: 100,
    storage: Storage.Disk, storagePath, systemPrompt: "Parent", subagents: [config] }));
  runtime.closeSession();
  const savedPrompt = JSON.parse(readFileSync(storagePath, "utf8").split("\n")[0]).system_prompt as string;
  assert.equal(savedPrompt.match(/# Available subagents #/g)?.length, 1);
  const resumed = AgentRuntime.loadSession(storagePath, { subagents: [config] });
  const outcome = await resumed.executeTool({ id: "1", name: "helper", arguments: { task: "go" } });
  assert.equal(outcome.status, "executed");
  resumed.closeSession();
  assert.equal(JSON.parse(readFileSync(storagePath, "utf8").split("\n")[0]).system_prompt, savedPrompt);
});

test("subagent reports a missing final answer and honors cancellation", async t => {
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => { if (key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = key; });
  t.mock.method(DeepSeekModel.prototype, "stream", async function* () {
    yield { type: "finish" as const, reason: "stop" };
  });
  const tool = createSubagentTools([{ name: "helper", description: "Help", model: "deepseek/test",
    systemPrompt: "Help.", maxTokens: 100, playground: "/tmp" }])[0];
  const runtime = new AgentRuntime(new Agent({ model: "deepseek/test", maxTokens: 100, tools: [tool] }));
  const missing = await runtime.executeTool({ id: "1", name: "helper", arguments: { task: "go" } });
  assert.equal(missing.status, "error");
  assert.match(JSON.stringify(missing), /no final answer/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(runtime.executeTool({ id: "2", name: "helper", arguments: { task: "go" } }, controller.signal));
});

test("subagent forwards child stream as tool updates and returns only final answer", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-child-stream-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "child.txt"), "child workspace");
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => { if (key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = key; });
  t.mock.method(DeepSeekModel.prototype, "stream", async function* (_message: string, conversation?: Conversation) {
    yield { type: "thinking" as const, text: "Checking" };
    yield { type: "tool_call" as const, id: "read-1", name: "read", arguments: JSON.stringify({ path: "child.txt" }) };
    conversation!.next = async function* (replies) {
      assert.match(replies[0].content, /child workspace/);
      yield { type: "text" as const, text: "Done" };
      yield { type: "finish" as const, reason: "stop" };
    };
    yield { type: "finish" as const, reason: "tool_calls" };
  });
  const tool = createSubagentTools([{ name: "helper", description: "Help", model: "deepseek/test",
    systemPrompt: "Help.", maxTokens: 100, playground: dir, builtInTools: ["read"] }])[0];
  const events: string[] = [];
  const result = await tool.execute("call-1", { task: "go" }, undefined, update => {
    const details = update.details as { type: string; event: { type: string } };
    assert.equal(details.type, "subagent_event");
    events.push(details.event.type);
  });
  assert.deepEqual(events, ["agent_start", "thinking", "tool_call", "tool_execution_start", "tool_result", "text"]);
  assert.deepEqual(result.content, [{ type: "text", text: "Done" }]);
});

test("disk session stores complete child runs linked to parent tool-call nodes without replaying them", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-child-log-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "child.txt"), "child workspace");
  const storagePath = join(dir, "session.jsonl");
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => { if (key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = key; });
  t.mock.method(DeepSeekModel.prototype, "stream", async function* (message: string, conversation?: Conversation) {
    if (message === "delegate") {
      yield { type: "tool_call" as const, id: "first", name: "explorer", arguments: JSON.stringify({ task: "inspect" }) };
      yield { type: "tool_call" as const, id: "second", name: "planner", arguments: JSON.stringify({ task: "plan" }) };
      conversation!.next = async function* (replies) {
        assert.equal(replies.length, 2);
        yield { type: "text" as const, text: "Parent answer" };
        yield { type: "finish" as const, reason: "stop" };
      };
      yield { type: "finish" as const, reason: "tool_calls" };
    } else if (message === "inspect") {
      yield { type: "thinking" as const, text: "Reading" };
      yield { type: "tool_call" as const, id: "read-child", name: "read", arguments: JSON.stringify({ path: "child.txt" }) };
      conversation!.next = async function* (replies) {
        assert.match(replies[0].content, /child workspace/);
        yield { type: "text" as const, text: "Found file" };
        yield { type: "finish" as const, reason: "stop" };
      };
      yield { type: "finish" as const, reason: "tool_calls" };
    } else {
      yield { type: "text" as const, text: "Planned" };
      yield { type: "finish" as const, reason: "stop" };
    }
  });
  const subagents: SubagentConfig[] = [
    { name: "explorer", description: "Explore", model: "deepseek/test", systemPrompt: "Inspect.", maxTokens: 100,
      playground: dir, builtInTools: ["read"] },
    { name: "planner", description: "Plan", model: "deepseek/test", systemPrompt: "Plan.", maxTokens: 100,
      playground: dir },
  ];
  const runtime = new AgentRuntime(new Agent({ model: "deepseek/test", maxTokens: 100,
    storage: Storage.Disk, storagePath, subagents }));
  await runtime.chat("delegate");
  const messages = await runtime.getMessages();
  const stats = runtime.getSessionStats();
  runtime.closeSession();
  const rows = readFileSync(storagePath, "utf8").trimEnd().split("\n").map(line => JSON.parse(line));
  const calls = rows.filter(row => row.type === "tool_call");
  const children = rows.filter(row => row.type === "subagent_call");
  assert.equal(children.length, 2);
  for (const child of children) {
    const call = calls.find(row => row.node_id === child.tool_call_node_id);
    assert.equal(call.tool_call_id, child.tool_call_id);
    assert.equal(call.tool_name, child.subagent_name);
    assert.notEqual(child.node_id, call.node_id);
    assert.equal(child.session.status, "completed");
    assert.equal(child.session.task, child.subagent_name === "explorer" ? "inspect" : "plan");
    assert.ok(child.session.events.some((event: { type: string }) => event.type === "agent_end"));
  }
  const explorer = children.find(node => node.subagent_name === "explorer");
  assert.match(explorer.session.system_prompt, /Inspect/);
  assert.deepEqual(explorer.session.events.filter((event: { type: string }) =>
    ["thinking", "tool_call", "tool_execution_start", "tool_result", "text"].includes(event.type))
    .map((event: { type: string }) => event.type), ["thinking", "tool_call", "tool_execution_start", "tool_result", "text"]);
  assert.match(JSON.stringify(explorer.session), /child workspace/);
  const resumed = AgentRuntime.loadSession(storagePath, { subagents });
  assert.deepEqual(await resumed.getMessages(), messages);
  assert.deepEqual(resumed.getSessionStats(), stats);
  assert.equal((await resumed.getMessages()).filter(message => message.role === "toolResult").length, 2);
  resumed.closeSession();
});

test("failed child session is recorded while the parent can continue", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-child-failed-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storagePath = join(dir, "session.jsonl");
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => { if (key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = key; });
  t.mock.method(DeepSeekModel.prototype, "stream", async function* (message: string, conversation?: Conversation) {
    if (message === "delegate") {
      yield { type: "tool_call" as const, id: "failed-child", name: "helper", arguments: JSON.stringify({ task: "empty" }) };
      conversation!.next = async function* () {
        yield { type: "text" as const, text: "Handled error" };
        yield { type: "finish" as const, reason: "stop" };
      };
      yield { type: "finish" as const, reason: "tool_calls" };
    } else {
      yield { type: "finish" as const, reason: "stop" };
    }
  });
  const subagents: SubagentConfig[] = [{ name: "helper", description: "Help", model: "deepseek/test",
    systemPrompt: "Help.", maxTokens: 100, playground: dir }];
  const runtime = new AgentRuntime(new Agent({ model: "deepseek/test", maxTokens: 100,
    storage: Storage.Disk, storagePath, subagents }));
  await runtime.chat("delegate");
  const messages = await runtime.getMessages();
  runtime.closeSession();
  const rows = readFileSync(storagePath, "utf8").trimEnd().split("\n").map(line => JSON.parse(line));
  const child = rows.find(row => row.type === "subagent_call");
  assert.equal(child.session.status, "failed");
  assert.match(child.session.error, /no final answer/);
  assert.equal(rows.find(row => row.type === "tool_result")?.status, "error");
  const resumed = AgentRuntime.loadSession(storagePath, { subagents });
  assert.deepEqual(await resumed.getMessages(), messages);
  resumed.closeSession();
});

test("cancelled child snapshot remains in audit log but outside the resumed branch", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-child-aborted-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storagePath = join(dir, "session.jsonl");
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => { if (key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = key; });
  const controller = new AbortController();
  t.mock.method(DeepSeekModel.prototype, "stream", async function* (message: string) {
    if (message === "delegate") {
      yield { type: "tool_call" as const, id: "aborted-child", name: "helper", arguments: JSON.stringify({ task: "cancel" }) };
      yield { type: "finish" as const, reason: "tool_calls" };
    } else {
      yield { type: "thinking" as const, text: "Working" };
      controller.abort(new Error("Cancelled"));
    }
  });
  const runtime = new AgentRuntime(new Agent({ model: "deepseek/test", maxTokens: 100,
    storage: Storage.Disk, storagePath, subagents: [{ name: "helper", description: "Help", model: "deepseek/test",
      systemPrompt: "Help.", maxTokens: 100, playground: dir }] }));
  await assert.rejects(runtime.chat("delegate", undefined, controller.signal), /Cancelled/);
  runtime.closeSession();
  const rows = readFileSync(storagePath, "utf8").trimEnd().split("\n").map(line => JSON.parse(line));
  const child = rows.find(row => row.type === "subagent_call");
  assert.equal(child.session.status, "aborted");
  assert.match(child.session.error, /Cancelled/);
  assert.equal(rows.at(-1)?.type, "aborted");
  const resumed = AgentRuntime.loadSession(storagePath);
  assert.deepEqual(await resumed.getMessages(), []);
  resumed.closeSession();
});
