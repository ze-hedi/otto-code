import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, Storage } from "../agent.js";
import { DeepSeekModel } from "../models/deepseek.js";
import { AnthropicModel } from "../models/anthropic.js";
import { AgentRuntime } from "../utils/runtime.js";
import { handleEventWithClient } from "../utils/events.js";
import type { Conversation, ToolInput } from "../models/model.js";
import type OpenAI from "openai";
import type Anthropic from "@anthropic-ai/sdk";

const echo: ToolInput = {
  name: "echo", label: "Echo", description: "Echo",
  execute: async id => ({ content: [id] }),
};

test("parallel completion is visible before the batch continues", async t => {
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => { if (key === undefined) delete process.env.DEEPSEEK_API_KEY; else process.env.DEEPSEEK_API_KEY = key; });
  let releaseSecond!: () => void;
  const secondGate = new Promise<void>(resolve => { releaseSecond = resolve; });
  let sawFirst!: () => void;
  const firstComplete = new Promise<void>(resolve => { sawFirst = resolve; });
  let continued = false;
  t.mock.method(Agent.prototype, "stream", async function* (_: string, conversation: Conversation) {
    yield { type: "tool_call" as const, id: "first", name: "parallel", arguments: "{}" };
    yield { type: "tool_call" as const, id: "second", name: "parallel", arguments: "{}" };
    conversation.next = async function* (replies) {
      continued = true;
      assert.deepEqual(replies.map(reply => reply.id), ["first", "second"]);
      yield { type: "text" as const, text: "Both arrived" };
      yield { type: "finish" as const, reason: "stop" };
    };
    yield { type: "finish" as const, reason: "tool_calls" };
  });
  const runtime = new AgentRuntime(new Agent({ model: "deepseek/test", maxTokens: 100,
    tools: [{ ...echo, name: "parallel", executionMode: "parallel", async execute(id) {
      if (id === "second") await secondGate;
      return { content: [id] };
    } }] }));
  const events: string[] = [];
  const run = runtime.chat("go", event => {
    events.push(`${event.type}:${"call" in event ? event.call.id : ""}`);
    if (event.type === "tool_execution_complete" && event.call.id === "first") sawFirst();
  });
  await firstComplete;
  assert.ok(events.includes("tool_execution_complete:first"));
  assert.ok(!events.some(event => event.startsWith("tool_result:")));
  assert.equal(continued, false);
  releaseSecond();
  await run;
  assert.ok(events.includes("tool_execution_complete:second"));
  assert.deepEqual(events.filter(event => event.startsWith("tool_result:")), ["tool_result:first", "tool_result:second"]);
  assert.equal(continued, true);
  runtime.closeSession();
});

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
      assert.ok(requests.length <= 3);
      return {
        async *[Symbol.asyncIterator]() {
          if (requests.length === 1) yield { type: "content_block_start", index: 0, content_block: block };
          else yield { type: "content_block_delta", delta: { type: "text_delta", text: "done" } };
          yield { type: "message_delta", delta: { stop_reason: requests.length === 1 ? "tool_use" : "end_turn" } };
          yield { type: "message_stop" };
        },
        finalMessage: async () => ({ content: requests.length === 1 ? [block] : [{ type: "text", text: "done" }] }),
      };
    });
    return original.apply(this, args);
  });
  const dir = mkdtempSync(join(tmpdir(), "otto-anthropic-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storagePath = join(dir, "session.jsonl");
  const runtime = new AgentRuntime(new Agent({
    model: "anthropic/test", maxTokens: 100, tools: [echo], storage: Storage.Disk, storagePath,
  }));
  const events: object[] = [];
  await runtime.chat("go", event => { events.push(event); });
  runtime.closeSession();
  const resumed = AgentRuntime.loadSession(storagePath, { tools: [echo] });
  assert.deepEqual(await resumed.getMessages(), await runtime.getMessages());
  await resumed.chat("again");
  resumed.closeSession();
  assert.deepEqual(requests[2], [
    ...requests[1],
    { role: "assistant", content: [{ type: "text", text: "done" }] },
    { role: "user", content: "again" },
  ]);
  assert.deepEqual(requests[1], [
    { role: "user", content: "go" },
    { role: "assistant", content: [block] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "abc", content: '["abc"]', is_error: false }] },
  ]);
  assert.deepEqual(events.at(-1), { type: "agent_end", reason: "end_turn" });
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

test("chat retains completed tool exchanges and execute stays isolated", async t => {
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
      if (requests.length === 1) {
        const tool_calls = [{ index: 0, id: "blue", function: { name: "echo", arguments: "{}" } }];
        yield { choices: [{ delta: { tool_calls }, finish_reason: "tool_calls" }] };
      } else {
        yield { choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] };
      }
    });
    return original.apply(this, args);
  });
  const runtime = new AgentRuntime(new Agent({ model: "deepseek/test", maxTokens: 100, tools: [echo] }));
  assert.deepEqual(await runtime.getMessages(), []);
  const first = runtime.chat("remember blue");
  await assert.rejects(runtime.chat("overlap"), /current chat/);
  await first;
  await runtime.execute("isolated");
  assert.deepEqual(requests[2], [requests[0][0], { role: "user", content: "isolated" }]);
  await assert.rejects(runtime.chat("discard", event => {
    if (event.type === "agent_end") throw new Error("listener failed");
  }), /listener failed/);
  await runtime.chat("which color?");
  assert.deepEqual(requests[4], [
    ...requests[1],
    { role: "assistant", content: "ok" },
    { role: "user", content: "which color?" },
  ]);
  assert.equal(requests[4].at(-3)?.content, '["blue"]');
  const messages = await runtime.getMessages();
  assert.deepEqual(messages, [
    { role: "user", content: "remember blue" },
    { role: "assistant", content: [{ type: "toolCall", id: "blue", name: "echo", arguments: {} }] },
    { role: "toolResult", toolCallId: "blue", toolName: "echo", content: [{ type: "text", text: "blue" }], isError: false },
    { role: "assistant", content: [{ type: "text", text: "ok" }] },
    { role: "user", content: "which color?" },
    { role: "assistant", content: [{ type: "text", text: "ok" }] },
  ]);
  const result = messages[2];
  assert.ok(result.role === "toolResult");
  result.content[0].text = "changed";
  assert.notDeepEqual(await runtime.getMessages(), messages);
});

test("getMessages merges streamed blocks and respects tool guardrails", async t => {
  t.mock.method(Agent.prototype, "stream", async function* (_: string, conversation: Conversation) {
    yield { type: "thinking", text: "check" };
    yield { type: "thinking", text: "ing" };
    for (const id of ["blocked", "hidden"]) yield { type: "tool_call", id, name: "echo", arguments: "{}" };
    conversation.next = async function* () {
      yield { type: "text", text: "do" };
      yield { type: "text", text: "ne" };
      yield { type: "finish", reason: "stop" };
    };
    yield { type: "finish", reason: "tool_calls" };
  });
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = key;
  });
  const runtime = new AgentRuntime(new Agent({
    model: "deepseek/test", maxTokens: 100, tools: [echo],
    guardrails: {
      tool_execution: [{ check: async call => call.id !== "blocked" }],
      tool_call: [{ check: async () => false }],
    },
  }));
  await runtime.chat("go");
  const messages = await runtime.getMessages();
  assert.deepEqual(messages[1], { role: "assistant", content: [
    { type: "thinking", thinking: "checking" },
    ...["blocked", "hidden"].map(id => ({ type: "toolCall", id, name: "echo", arguments: {} })),
  ] });
  assert.deepEqual(messages.slice(2), [
    { role: "toolResult", toolCallId: "blocked", toolName: "echo", content: [{ type: "text", text: "Tool execution refused." }], isError: true },
    { role: "toolResult", toolCallId: "hidden", toolName: "echo", content: [{ type: "text", text: "Tool result withheld." }], isError: false },
    { role: "assistant", content: [{ type: "text", text: "done" }] },
  ]);
});

test("parallel calls overlap, respect sequential barriers and retain request order on disk and in chat", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-parallel-"));
  const storagePath = join(dir, "session.jsonl");
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = key;
    rmSync(dir, { recursive: true, force: true });
  });
  const ids = ["a", "b", "barrier", "c", "denied"];
  t.mock.method(DeepSeekModel.prototype, "stream", async function* (_: string, conversation: Conversation) {
    for (const id of ids) {
      yield { type: "tool_call", id, name: id === "barrier" ? "write" : "read", arguments: "{}" };
    }
    conversation.next = async function* (replies) {
      assert.deepEqual(replies.map(r => r.id), ids);
      assert.equal(replies.at(-1)?.blocked, true);
      yield { type: "text", text: "ok" };
      yield { type: "finish", reason: "stop" };
    };
    yield { type: "finish", reason: "tool_calls" };
  });
  const trace: string[] = [];
  const execute: ToolInput["execute"] = async (id, _, __, update) => {
    trace.push("start " + id);
    update?.({ content: [id] });
    if (id === "a") await new Promise(resolve => setImmediate(resolve));
    trace.push("end " + id);
    return { content: [id] };
  };
  const runtime = new AgentRuntime(new Agent({
    model: "deepseek/test", maxTokens: 100, storage: Storage.Disk, storagePath,
    tools: [{ ...echo, name: "read", executionMode: "parallel", execute }, { ...echo, name: "write", execute }],
    guardrails: { tool_execution: [{ check: async call => call.id !== "denied" }] },
  }));
  const updates: string[] = [];
  const results: string[] = [];
  await runtime.chat("run", event => {
    if (event.type === "tool_execution_update") updates.push(event.call.id);
    if (event.type === "tool_result") results.push(event.call.id);
  });
  runtime.closeSession();
  assert.deepEqual(trace, ["start a", "start b", "end b", "end a", "start barrier", "end barrier", "start c", "end c"]);
  assert.deepEqual(updates, ["a", "b", "barrier", "c"]);
  assert.deepEqual(results, ids);
  assert.deepEqual(await AgentRuntime.loadSession(storagePath).getMessages(), await runtime.getMessages());
});

test("abort interrupts a provider, preserves completed history on disk and allows reuse", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-abort-"));
  const storagePath = join(dir, "run.jsonl");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = key;
  });
  const model = new Agent({ model: "deepseek/test", maxTokens: 100, storage: Storage.Disk, storagePath });
  const runtime = new AgentRuntime(model);
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  let requests = 0;
  const original = DeepSeekModel.prototype.stream;
  t.mock.method(DeepSeekModel.prototype, "stream", function(this: DeepSeekModel, ...args: Parameters<typeof original>) {
    t.mock.method(this.client.chat.completions, "create", async function* (_: unknown, { signal }: { signal: AbortSignal }) {
      assert.equal(signal.aborted, false);
      if (++requests === 2) {
        yield { choices: [{ delta: { content: "partial" }, finish_reason: null }] };
        markStarted();
        await new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("SDK stopped"))));
      }
      yield { choices: [{ delta: { content: "done" }, finish_reason: "stop" }] };
    });
    return original.apply(this, args);
  });
  await runtime.chat("first");
  const saved = await runtime.getMessages();
  const beforeAbort = runtime.getSessionStats();
  const pending = runtime.chat("cancel");
  await started;
  runtime.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(await runtime.getMessages(), saved);
  runtime.flush();
  assert.deepEqual(await AgentRuntime.loadSession(storagePath).getMessages(), saved);
  assert.deepEqual(runtime.getSessionStats(), beforeAbort);
  assert.deepEqual(AgentRuntime.loadSession(storagePath).getSessionStats(), beforeAbort);
  await runtime.chat("again");
  runtime.closeSession();
  assert.deepEqual(await AgentRuntime.loadSession(storagePath).getMessages(), await runtime.getMessages());
});

test("external cancellation reaches guardrails and tools and stops the next batch", async t => {
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = key;
  });
  const controller = new AbortController();
  const reason = new Error("cancelled");
  let current: AbortSignal | undefined;
  t.mock.method(DeepSeekModel.prototype, "stream", async function* (_: string, __: Conversation, signal: AbortSignal) {
    current = signal;
    for (const id of ["one", "two"]) yield { type: "tool_call", id, name: "echo", arguments: "{}" };
    yield { type: "finish", reason: "tool_calls" };
  });
  const calls: string[] = [];
  const runtime = new AgentRuntime(new Agent({
    model: "deepseek/test", maxTokens: 100,
    guardrails: { tool_execution: [{ check: async (_, signal) => {
      assert.ok(signal && signal === current);
      return true;
    } }] },
    tools: [{ ...echo, execute: async (id, _, signal) => {
      assert.equal(signal, current);
      calls.push(id);
      controller.abort(reason);
      return { content: [] };
    } }],
  }));
  await assert.rejects(runtime.execute("go", undefined, controller.signal), error => error === reason);
  await assert.rejects(runtime.chat("skip", undefined, controller.signal), error => error === reason);
  assert.deepEqual(calls, ["one"]);
  runtime.closeSession();
});

test("successful terminal tool finishes its parallel batch, skips later calls and resumes without another request", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-terminate-"));
  const storagePath = join(dir, "run.jsonl");
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = key;
    rmSync(dir, { recursive: true, force: true });
  });
  const requests: OpenAI.Chat.Completions.ChatCompletionMessageParam[][] = [];
  const original = DeepSeekModel.prototype.stream;
  t.mock.method(DeepSeekModel.prototype, "stream", function(this: DeepSeekModel, ...args: Parameters<typeof original>) {
    t.mock.method(this.client.chat.completions, "create", async function* ({ messages }: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming) {
      requests.push(messages);
      if (requests.length === 1) {
        const tool_calls = ["submit", "echo", "write"].map((name, index) =>
          ({ index, id: name, function: { name, arguments: "{}" } }));
        yield { choices: [{ delta: { tool_calls }, finish_reason: "tool_calls" }] };
      } else yield { choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] };
    });
    return original.apply(this, args);
  });
  const execute = t.mock.fn(echo.execute);
  const runtime = new AgentRuntime(new Agent({
    model: "deepseek/test", maxTokens: 100, storage: Storage.Disk, storagePath,
    tools: [{ ...echo, name: "submit", execute, executionMode: "parallel", terminate: true },
      { ...echo, execute, executionMode: "parallel" }, { ...echo, name: "write", execute }],
  }));
  const events: string[] = [];
  await runtime.chat("submit", event => {
    if (event.type === "tool_result") events.push(event.result.status);
    if ("reason" in event) events.push(event.type + "/" + event.reason);
  });
  assert.equal(requests.length, 1);
  assert.deepEqual(execute.mock.calls.map(c => c.arguments[0]), ["submit", "echo"]);
  assert.deepEqual(events, ["executed", "executed", "skipped", "turn_end/tool_termination",
    "finish/tool_termination", "agent_end/tool_termination"]);
  runtime.closeSession();
  const resumed = AgentRuntime.loadSession(storagePath);
  assert.deepEqual(await resumed.getMessages(), await runtime.getMessages());
  await resumed.chat("next");
  assert.deepEqual(requests[1].filter(m => m.role === "tool").map(m => m.tool_call_id), ["submit", "echo", "write"]);
  assert.deepEqual(runtime.getSessionStats().tools, { executed: 2, skipped: 1, blocked: 0, error: 0 });
  assert.deepEqual(resumed.getSessionStats().tools, runtime.getSessionStats().tools);
  resumed.closeSession();
});

test("blocked and failed terminal tools allow the model to recover", async t => {
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = key;
  });
  t.mock.method(DeepSeekModel.prototype, "stream", async function* (_: string, conversation: Conversation) {
    for (const id of ["blocked", "failed"]) yield { type: "tool_call", id, name: "echo", arguments: "{}" };
    conversation.next = async function* () { yield { type: "finish", reason: "stop" }; };
    yield { type: "finish", reason: "tool_calls" };
  });
  const runtime = new AgentRuntime(new Agent({ model: "deepseek/test", maxTokens: 100,
    tools: [{ ...echo, terminate: true, execute: async () => { throw new Error("failed"); } }],
    guardrails: { tool_execution: [{ check: async call => call.id !== "blocked" }] },
  }));
  const events: string[] = [];
  await runtime.execute("go", event => {
    if (event.type === "tool_result") events.push(event.result.status);
    if (event.type === "agent_end") events.push(event.reason);
  });
  assert.deepEqual(events, ["blocked", "error", "stop"]);
});
