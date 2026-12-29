import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, Storage } from "./agent.js";
import { DeepSeekModel } from "./models/deepseek.js";
import { AnthropicModel } from "./models/anthropic.js";
import { AgentRuntime } from "./utils/runtime.js";
import { handleEventWithClient } from "./utils/events.js";
import type { Conversation, ToolInput } from "./models/model.js";
import type OpenAI from "openai";
import type Anthropic from "@anthropic-ai/sdk";

const echo: ToolInput = {
  name: "echo", label: "Echo", description: "Echo",
  execute: async id => ({ content: [id] }),
};

test("DeepSeek continues through multiple tools and rounds, then stops once", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-loop-"));
  const storagePath = join(dir, "run.jsonl");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = key;
  });
  const requests: OpenAI.Chat.Completions.ChatCompletionMessageParam[][] = [];
  const original = DeepSeekModel.prototype.stream;
  t.mock.method(DeepSeekModel.prototype, "stream", function(this: DeepSeekModel, ...args: Parameters<typeof original>) {
    t.mock.method(this.client.chat.completions, "create", async function* ({ messages }: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming) {
      requests.push(messages);
      assert.ok(requests.length <= 3);
      if (requests.length === 3) {
        yield { choices: [{ delta: { content: "done" }, finish_reason: "stop" }] };
        return;
      }
      const ids = requests.length === 1 ? ["allowed", "denied"] : ["hidden"];
      const tool_calls = ids.map((id, index) => ({ index, id, function: { name: "echo", arguments: "{}" } }));
      yield { choices: [{ delta: { reasoning_content: "test", tool_calls }, finish_reason: "tool_calls" }] };
    });
    return original.apply(this, args);
  });
  const execute = t.mock.fn(echo.execute);
  const runtime = new AgentRuntime(new Agent({
    storage: Storage.Disk, storagePath,
    model: "deepseek/test", maxTokens: 100, tools: [{ ...echo, execute }],
    guardrails: {
      tool_execution: [{ check: async call => call.id !== "denied" }],
      tool_call: [{ check: async call => call.id !== "hidden" }],
    },
  }));
  const events = [];
  for await (const event of runtime.run("go")) events.push(event);
  assert.equal(requests.length, 3);
  const rows = readFileSync(storagePath, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(rows.map(row => row.role ?? row.type), [
    "session", "root", "user", "thinking", "tool_call", "tool_call", "tool_result", "tool_result",
    "thinking", "tool_call", "tool_result", "assistant",
  ]);
  assert.deepEqual(execute.mock.calls.map(c => c.arguments[0]), ["allowed", "hidden"]);
  assert.deepEqual(requests[2].map(m => m.role), ["system", "user", "assistant", "tool", "tool", "assistant", "tool"]);
  assert.deepEqual(requests[2].filter(m => m.role === "tool").map(m => [m.tool_call_id, m.content]), [
    ["allowed", '["allowed"]'], ["denied", "Tool execution refused."], ["hidden", "Tool result withheld."],
  ]);
  assert.equal(Reflect.get(requests[1][2], "reasoning_content"), "test");
  assert.equal(events.filter(e => e.type === "tool_result").length, 3);
  assert.deepEqual(events.filter(e => e.type === "finish"), [{ type: "finish", reason: "stop" }]);
  assert.deepEqual(events.at(-2), { type: "text", text: "done" });
});

test("Anthropic sends native tool blocks and stops at end_turn", async t => {
  const key = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = "test";
  t.after(() => {
    if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = key;
  });
  const requests: Anthropic.MessageParam[][] = [];
  const block = { type: "tool_use", id: "abc", name: "echo", input: {} };
  const original = AnthropicModel.prototype.stream;
  t.mock.method(AnthropicModel.prototype, "stream", function(this: AnthropicModel, ...args: Parameters<typeof original>) {
    t.mock.method(this.client.messages, "stream", ({ messages }: Anthropic.MessageStreamParams) => {
      requests.push(messages);
      assert.ok(requests.length <= 2);
      return {
        async *[Symbol.asyncIterator]() {
          if (requests.length === 1) yield { type: "content_block_start", index: 0, content_block: block };
          yield { type: "message_delta", delta: { stop_reason: requests.length === 1 ? "tool_use" : "end_turn" } };
          yield { type: "message_stop" };
        },
        finalMessage: async () => ({ content: [block] }),
      };
    });
    return original.apply(this, args);
  });
  const runtime = new AgentRuntime(new Agent({ model: "anthropic/test", maxTokens: 100, tools: [echo] }));
  const events = [];
  for await (const event of runtime.run("go")) events.push(event);
  assert.deepEqual(requests[1], [
    { role: "user", content: "go" },
    { role: "assistant", content: [block] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "abc", content: '["abc"]', is_error: false }] },
  ]);
  assert.deepEqual(events.at(-1), { type: "finish", reason: "end_turn" });
});

test("callbacks await live tool updates and isolate client events per run", async t => {
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = key;
  });
  t.mock.method(DeepSeekModel.prototype, "stream", async function* (message: string, conversation: Conversation) {
    yield { type: "provider_event", provider: "deepseek", event: {} };
    yield { type: "thinking", text: "checking" };
    yield { type: "tool_call", id: message, name: "echo", arguments: "{}" };
    conversation.next = async function* () {
      yield { type: "text", text: message };
      yield { type: "finish", reason: "stop" };
    };
    yield { type: "finish", reason: "tool_calls" };
  });
  const runtime = new AgentRuntime(new Agent({
    model: "deepseek/test", maxTokens: 100,
    tools: [{ ...echo, async execute(id, _, __, update) {
      update?.({ content: [1] });
      update?.({ content: [2] });
      return { content: [id] };
    } }],
  }));
  const events: string[] = [];
  const payloads: object[] = [];
  await runtime.execute("first", async event => {
    if (event.type === "tool_execution_update" && event.partialResult.content[0] === 1) {
      await new Promise(resolve => setImmediate(resolve));
    }
    events.push(event.type);
    await handleEventWithClient(event, async payload => {
      await new Promise(resolve => setImmediate(resolve));
      payloads.push(payload);
    });
  });
  assert.deepEqual(events, [
    "agent_start", "turn_start", "provider_event", "thinking", "tool_call", "tool_execution_start",
    "tool_execution_update", "tool_execution_update", "tool_result", "turn_end",
    "turn_start", "text", "turn_end", "finish", "agent_end",
  ]);
  assert.deepEqual(payloads, [
    { type: "thinking", text: "checking" },
    { type: "tool_start", toolCallId: "first", name: "echo", args: {} },
    ...[1, 2].map(n => ({ type: "tool_update", toolCallId: "first", name: "echo", partialResult: { content: [n] } })),
    { type: "tool_end", toolCallId: "first", name: "echo", result: { content: ["first"] }, isError: false },
    { type: "delta", text: "first" }, { type: "done" },
  ]);
  let failures = 0;
  await assert.rejects(runtime.execute("second", async event => {
    if (event.type === "tool_execution_update") {
      failures++;
      throw new Error("listener failed");
    }
  }), /listener failed/);
  await runtime.execute("third");
  assert.equal(failures, 1);
  assert.equal(events.length, 15);
});
