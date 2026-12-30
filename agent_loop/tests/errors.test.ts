import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import { Type } from "@sinclair/typebox";
import { Agent, ProviderError, Storage } from "../agent.js";
import { AgentRuntime, type AgentEvent } from "../utils/runtime.js";
import { handleEventWithClient } from "../utils/events.js";

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "otto-errors-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY"]) {
    const old = process.env[name];
    process.env[name] = "test";
    t.after(() => {
      if (old === undefined) delete process.env[name];
      else process.env[name] = old;
    });
  }
  return { model: "openai/test", maxTokens: 100, storage: Storage.Disk as const, storagePath: join(dir, "run.jsonl") };
}

function failure(status: number, delay = 1) {
  return new Response(JSON.stringify({ error: { message: "provider failure" } }), {
    status, headers: { "retry-after-ms": String(delay), "content-type": "application/json" },
  });
}

function chunks(...choices: object[]) {
  return new Response(choices.map(choice => `data: ${JSON.stringify({ choices: [choice] })}\n\n`).join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } });
}

const done = { delta: { content: "done" }, finish_reason: "stop" };
function call(index: number, name: string, args = "{}") {
  return { index, id: String(index), function: { name, arguments: args } };
}

for (const [provider, sdk] of [["openai", OpenAI], ["anthropic", Anthropic]] as const) {
  test(`${provider} applies request timeout and exhausts just the SDK retry budget`, async t => {
    const settings = setup(t);
    const timeouts: number[] = [];
    t.mock.method(sdk.prototype, "fetchWithTimeout", async (_url: string, _req: unknown, timeout: number) => {
      timeouts.push(timeout);
      return failure(429);
    });
    const runtime = new AgentRuntime(new Agent({ ...settings, model: provider + "/test", maxRetries: 1, timeoutMs: 2345 }));
    const events: AgentEvent[] = [];
    await assert.rejects(runtime.chat("go", event => { events.push(event); }),
      error => error instanceof ProviderError && error.status === 429 && error.code === "rate_limit");
    assert.deepEqual(timeouts, [2345, 2345]);
    assert.deepEqual(events.slice(-2), [
      { type: "turn_end", turn: 1, reason: "error" },
      { type: "agent_end", reason: "error", error: { code: "rate_limit", status: 429 } },
    ]);
    runtime.closeSession();
    assert.deepEqual(await AgentRuntime.loadSession(settings.storagePath).getMessages(), []);
  });
}

test("SDK defaults recover from 503, and interrupted continuations never replay tools or text", async t => {
  const settings = setup(t);
  let executions = 0;
  let requests = 0;
  t.mock.method(OpenAI.prototype, "fetchWithTimeout", async () => {
    switch (++requests) {
      case 1: return failure(503);
      case 2: return chunks({ delta: { tool_calls: [call(0, "write")] }, finish_reason: "tool_calls" });
      case 3: return chunks({ delta: { content: "partial" }, finish_reason: null });
      default: return chunks(done);
    }
  });
  const runtime = new AgentRuntime(new Agent({ ...settings, tools: [{
    name: "write", label: "Write", description: "Write", execute: async () => ({ content: [++executions] }),
  }] }));
  const payloads: object[] = [];
  await assert.rejects(runtime.chat("go", event => handleEventWithClient(event, value => { payloads.push(value); })),
    error => error instanceof ProviderError && error.code === "stream");
  assert.equal(executions, 1);
  assert.equal(requests, 3);
  assert.deepEqual(payloads.filter(p => "text" in p), [{ type: "delta", text: "partial" }]);
  assert.equal((payloads.at(-1) as { type: string }).type, "error");
  await runtime.chat("new");
  runtime.closeSession();
  assert.deepEqual(await AgentRuntime.loadSession(settings.storagePath).getMessages(), await runtime.getMessages());
});

test("aborting during SDK backoff prevents another request", async t => {
  const settings = setup(t);
  const runtime = new AgentRuntime(new Agent(settings));
  let attempts = 0;
  t.mock.method(OpenAI.prototype, "fetchWithTimeout", async () => {
    attempts++;
    setTimeout(() => runtime.abort(), 5);
    return failure(429, 30);
  });
  const events: AgentEvent[] = [];
  await assert.rejects(runtime.chat("go", event => { events.push(event); }), { name: "AbortError" });
  assert.equal(attempts, 1);
  assert.deepEqual(events.slice(-2), [{ type: "turn_end", turn: 1, reason: "aborted" }, { type: "agent_end", reason: "aborted" }]);
});

test("parallel failures, malformed arguments and unknown tools produce resumable error results", async t => {
  const settings = setup(t);
  const executed: string[] = [];
  let requests = 0;
  t.mock.method(OpenAI.prototype, "fetchWithTimeout", async (_: string, request: { body: string }) => {
    if (++requests === 1) return chunks({ delta: { tool_calls: [
      call(0, "echo", '{"n":0}'), call(1, "echo", '{"n":1}'), call(2, "echo", "{"), call(3, "echo"), call(4, "missing"),
    ] }, finish_reason: "tool_calls" });
    const replies = JSON.parse(request.body).messages.filter((message: { role: string }) => message.role === "tool");
    assert.equal(replies.length, 5);
    assert.equal(replies[0].content, 'Tool error: ["failed"]');
    assert.equal(replies[1].content, '["ok"]');
    assert.match(replies[2].content, /Expected a JSON object/);
    assert.match(replies[3].content, /Invalid tool arguments/);
    assert.match(replies[4].content, /Unknown tool: missing/);
    return chunks(done);
  });
  const runtime = new AgentRuntime(new Agent({ ...settings, tools: [{
    name: "echo", label: "Echo", description: "Echo", executionMode: "parallel", parameters: Type.Object({ n: Type.Number() }),
    execute: async id => {
      executed.push(id);
      if (id === "0") throw new Error("failed");
      return { content: ["ok"] };
    },
  }] }));
  await runtime.chat("go");
  const messages = await runtime.getMessages();
  assert.deepEqual(messages.filter(m => m.role === "toolResult").map(m => m.isError), [true, false, true, true, true]);
  runtime.closeSession();
  const resumed = AgentRuntime.loadSession(settings.storagePath);
  assert.deepEqual(await resumed.getMessages(), messages);
  await resumed.chat("continue");
  assert.deepEqual(executed, ["0", "1"]);
});

test("zero retries preserves timeout errors and a listener failure rolls back partial history", async t => {
  const settings = setup(t);
  const runtime = new AgentRuntime(new Agent({ ...settings, maxRetries: 0 }));
  let attempts = 0;
  t.mock.method(OpenAI.prototype, "fetchWithTimeout", async () => {
    if (++attempts === 1) throw Object.assign(new Error("timed out"), { name: "AbortError" });
    return chunks(done);
  });
  await assert.rejects(runtime.execute("timeout"), error => error instanceof ProviderError && error.code === "timeout");
  assert.equal(attempts, 1);
  const events: string[] = [];
  await assert.rejects(runtime.chat("listener", event => {
    events.push(event.type);
    if (event.type === "text") throw new Error("client disconnected");
    if (event.type === "turn_end") throw new Error("secondary failure");
  }), /client disconnected/);
  assert.deepEqual(events.slice(-2), ["turn_end", "agent_end"]);
  runtime.closeSession();
  assert.deepEqual(await AgentRuntime.loadSession(settings.storagePath).getMessages(), []);
});

test("context guardrails can withhold tool error details from live and resumed model requests", async t => {
  const settings = setup(t);
  let attempts = 0;
  t.mock.method(OpenAI.prototype, "fetchWithTimeout", async (_: string, request: { body: string }) => {
    if (++attempts === 1) return chunks({ delta: { tool_calls: [call(0, "read")] }, finish_reason: "tool_calls" });
    assert.doesNotMatch(request.body, /sensitive/);
    assert.match(request.body, /Tool result withheld/);
    return chunks(done);
  });
  const runtime = new AgentRuntime(new Agent({ ...settings,
    tools: [{ name: "read", label: "Read", description: "Read", execute: async () => { throw new Error("sensitive"); } }],
    guardrails: { tool_call: [{ check: async () => false }] },
  }));
  await runtime.chat("read");
  runtime.closeSession();
  const resumed = AgentRuntime.loadSession(settings.storagePath);
  assert.doesNotMatch(JSON.stringify(await resumed.getMessages()), /sensitive/);
  await resumed.chat("next");
  resumed.closeSession();
});

test("agent emits a retry event per failed attempt, then succeeds", async t => {
  const settings = setup(t);
  const responses = [failure(429), failure(503), chunks(done)];
  t.mock.method(OpenAI.prototype, "fetchWithTimeout", async () => responses.shift()!);
  const runtime = new AgentRuntime(new Agent({ ...settings, maxRetries: 3 }));
  const retries: AgentEvent[] = [];
  await runtime.chat("go", event => { if (event.type === "retry") retries.push(event); });
  assert.deepEqual(retries.map(event => event.type === "retry" && [event.attempt, event.maxRetries, event.delayMs, event.error.code]),
    [[1, 3, 1, "rate_limit"], [2, 3, 1, "server"]]);
  runtime.closeSession();
});

test("agent does not retry non-retryable errors", async t => {
  const settings = setup(t);
  let calls = 0;
  t.mock.method(OpenAI.prototype, "fetchWithTimeout", async () => { calls++; return failure(401); });
  const runtime = new AgentRuntime(new Agent({ ...settings, maxRetries: 3 }));
  await assert.rejects(runtime.chat("go", () => {}), error => error instanceof ProviderError && error.code === "authentication");
  assert.equal(calls, 1);
  runtime.closeSession();
});

test("provider errors include OpenRouter upstream metadata", async t => {
  const settings = setup(t);
  t.mock.method(OpenAI.prototype, "fetchWithTimeout", async () => new Response(JSON.stringify({ error: {
    message: "Provider returned error", code: 429, metadata: { provider_name: "Chutes", raw: "free tier limit reached" },
  } }), { status: 429, headers: { "content-type": "application/json" } }));
  const runtime = new AgentRuntime(new Agent({ ...settings, maxRetries: 0 }));
  await assert.rejects(runtime.chat("go", () => {}),
    error => error instanceof ProviderError && /Chutes: free tier limit reached/.test(error.message));
  runtime.closeSession();
});
