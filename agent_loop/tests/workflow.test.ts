import assert from "node:assert/strict";
import test from "node:test";
import { DeepSeekModel } from "../models/deepseek.js";
import type { Conversation } from "../models/model.js";
import { compileWorkflow, type InterfaceConfig, type WorkflowAgent, type WorkflowSchema } from "../patterns/workflow.js";

const agent = (description: string): WorkflowAgent => ({ description, settings: { model: "deepseek/test", maxTokens: 100, systemPrompt: description } });
const agents = { planner: agent("Plans"), a: agent("Worker A"), b: agent("Worker B"), reviewer: agent("Reviews") };
const interfaces: Record<string, InterfaceConfig> = { plan: { kind: "delegate", toolName: "delegate" }, collect: { kind: "accumulate", toolName: "submit" } };
const schema: WorkflowSchema = {
  components: [
    { id: "planner", type: "agent" }, { id: "plan", type: "interface" }, { id: "a", type: "agent" },
    { id: "b", type: "agent" }, { id: "collect", type: "interface" }, { id: "reviewer", type: "agent" },
  ],
  connections: [
    { from: "planner", to: "plan" }, { from: "plan", to: "a" }, { from: "plan", to: "b" },
    { from: "a", to: "collect" }, { from: "b", to: "collect" }, { from: "collect", to: "reviewer" },
  ],
};

test("workflow delegates, accumulates and runs agents level by level", async t => {
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => { if (key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = key; });
  t.mock.method(DeepSeekModel.prototype, "stream", async function* (message: string, conversation?: Conversation) {
    if (message === "start") {
      yield { type: "tool_call" as const, id: "1", name: "delegate", arguments: JSON.stringify({ tasks: [{ agent: "a", task: "do a" }, { agent: "b", task: "do b" }] }) };
    } else if (message.startsWith("[planner]")) {
      yield { type: "tool_call" as const, id: "1", name: "submit", arguments: JSON.stringify({ result: `${message.slice(11)} done` }) };
    } else {
      yield { type: "text" as const, text: `reviewed ${message}` };
      yield { type: "finish" as const, reason: "stop" };
      return;
    }
    conversation!.next = async function* () { throw new Error("terminating tools end the run"); };
    yield { type: "finish" as const, reason: "tool_calls" };
  });
  const workflow = compileWorkflow(schema, agents, interfaces);
  assert.deepEqual(workflow.levels, [["planner"], ["a", "b"], ["reviewer"]]);
  assert.match(workflow.promptFor("planner"), /delegate tool[\s\S]*- a: Worker A/);
  assert.match(workflow.promptFor("reviewer"), /input comes from:\n- a: Worker A\n- b: Worker B/);
  const seen = new Set<string>();
  const outputs = await workflow.run({ planner: "start" }, event => { seen.add(event.agentId); });
  assert.equal(outputs.reviewer, "reviewed [a]: do a done\n\n[b]: do b done");
  assert.deepEqual([...seen].sort(), ["a", "b", "planner", "reviewer"]);
});

test("workflow compile rejects invalid graphs", () => {
  const direct = { components: [{ id: "a", type: "agent" as const }, { id: "b", type: "agent" as const }], connections: [{ from: "a", to: "b" }] };
  assert.throws(() => compileWorkflow(direct, agents, {}), /must join an agent and an interface/);
  const fanIn = { ...schema, components: schema.components, connections: [...schema.connections, { from: "planner", to: "collect" }] };
  assert.throws(() => compileWorkflow(fanIn, agents, { ...interfaces, plan: { kind: "forward" } }), /too many connections/);
  const cycle = { components: [{ id: "a", type: "agent" as const }, { id: "x", type: "interface" as const }, { id: "b", type: "agent" as const }, { id: "y", type: "interface" as const }],
    connections: [{ from: "a", to: "x" }, { from: "x", to: "b" }, { from: "b", to: "y" }, { from: "y", to: "a" }] };
  assert.throws(() => compileWorkflow(cycle, agents, { x: { kind: "forward" }, y: { kind: "forward" } }), /Cycle/);
  assert.throws(() => compileWorkflow({ components: [{ id: "ghost", type: "agent" }], connections: [] }, agents, {}), /No agent settings/);
});
