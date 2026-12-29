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
