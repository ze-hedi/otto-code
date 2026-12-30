import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import OpenAI from "openai";
import { Agent, Storage, type CompactionSettings } from "../agent.js";
import { AgentRuntime } from "../utils/runtime.js";
import { Compactor } from "../utils/compaction.js";

function response(tokens: number, content: string, tool = false) {
  const delta = tool ? { tool_calls: [{ index: 0, id: "a", function: { name: "echo", arguments: "{}" } }] } : { content };
  const chunks = [
    { choices: [{ index: 0, delta, finish_reason: tool ? "tool_calls" : "stop" }] },
    { choices: [], usage: { prompt_tokens: tokens - 1, completion_tokens: 1, total_tokens: tokens } },
  ];
  return new Response(chunks.map(chunk => "data: " + JSON.stringify(chunk) + "\n\n").join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } });
}

function setup(t: TestContext, compaction: CompactionSettings, ...responses: Response[]) {
  const old = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "test";
  const dir = mkdtempSync(join(tmpdir(), "otto-compact-"));
  t.after(() => {
    if (old === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = old;
    rmSync(dir, { recursive: true, force: true });
  });
  const path = join(dir, "session.jsonl");
  const requests: { messages: { role: string; content: string }[]; tools?: unknown; max_completion_tokens: number }[] = [];
  t.mock.method(OpenAI.prototype, "fetchWithTimeout", async (_: string, request: { body: string }) => {
    requests.push(JSON.parse(request.body));
    return responses.shift()!;
  });
  const runtime = new AgentRuntime(new Agent({ model: "openai/test", maxTokens: 100, maxRetries: 0,
    storage: Storage.Disk, storagePath: path, contextWindow: 65536, compaction,
    tools: [{ name: "echo", label: "Echo", description: "Echo", execute: async () => ({ content: ["result"] }) }],
  }));
  return { runtime, path, requests, nodes: () => readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line)) };
}

test("manual compaction summarizes a short completed conversation", async t => {
  const { runtime, requests } = setup(t, {
    summarizer: async request => {
      assert.match(request.prompt, /brief question/);
      assert.match(request.prompt, /brief answer/);
      return "brief exchange";
    },
  }, response(20, "brief answer"), response(20, "continued"));
  await runtime.chat("brief question");
  const result = await runtime.compact();
  assert.equal(result?.summary, "brief exchange");
  await runtime.chat("continue");
  assert.match(requests[1].messages[1].content, /brief exchange/);
});

test("Pi threshold, isolated summarizer, incremental manual checkpoint and full transcript", async t => {
  const { runtime, path, requests, nodes } = setup(t, { keepRecentTokens: 0, instructions: "Keep paths" },
    response(49152, "first"), response(49153, "second"), response(30, "checkpoint one"),
    response(40, "third"), response(30, "checkpoint two"), response(50, "last"));
  await runtime.chat("original");
  assert.equal(requests.length, 1);
  assert.deepEqual(runtime.getContextWindow(), {
    used: 49152, remaining: 16384, capacity: 65536, utilizationPercent: 75, estimated: false,
  });
  await runtime.chat("next");
  assert.equal(nodes().at(-1).type, "compaction");
  assert.equal(runtime.getContextUsage(), undefined);
  assert.equal(requests[2].tools, undefined);
  assert.equal(requests[2].max_completion_tokens, 13107);
  assert.match(requests[2].messages[0].content, /Do NOT continue/);
  assert.match(requests[2].messages[1].content, /Keep paths/);
  await runtime.chat("new");
  assert.match(requests[3].messages[1].content, /checkpoint one/);
  assert.equal((await runtime.compact("Keep tests"))?.summary, "checkpoint two");
  assert.match(requests[4].messages[1].content, /checkpoint one/);
  assert.match(requests[4].messages[1].content, /Keep tests/);
  assert.doesNotMatch(requests[4].messages[1].content, /original/);
  runtime.closeSession();
  const resumed = AgentRuntime.loadSession(path);
  assert.deepEqual(await resumed.getMessages(), await runtime.getMessages());
  assert.equal(runtime.getSessionStats().compactions, 2);
  assert.equal(runtime.getSessionStats().summaryTokens.total, 60);
  assert.equal(runtime.getSessionStats().tokens.total, 49152 + 49153 + 40);
  assert.equal(runtime.getContextWindow().used, nodes().at(-1).tokensAfter);
  assert.equal(runtime.getContextWindow().estimated, true);
  assert.deepEqual(resumed.getContextWindow(), runtime.getContextWindow());
  assert.deepEqual(resumed.getSessionStats(), runtime.getSessionStats());
  await resumed.chat("continue");
  assert.match(requests[5].messages[1].content, /checkpoint two/);
  assert.equal(requests[5].messages.length, 3);
  resumed.closeSession();
});

test("tool results trigger compaction before continuation and survive reload", async t => {
  const { runtime, path, requests } = setup(t, { thresholdTokens: 100, keepRecentTokens: 1,
    summarizer: async () => "task" }, response(99, "", true), response(40, "done"), response(50, "ok"));
  await runtime.chat("go");
  assert.deepEqual(requests[1].messages.map(m => m.role), ["system", "user", "assistant", "tool"]);
  assert.match(requests[1].messages[1].content, /task/);
  runtime.closeSession();
  const resumed = AgentRuntime.loadSession(path);
  await resumed.chat("next");
  assert.deepEqual(requests[2].messages.slice(0, 4), requests[1].messages);
  assert.equal(requests[2].messages[4].content, "done");
  resumed.closeSession();
});

test("failed branch skips checkpoint and auto summary errors preserve the exchange", async t => {
  let fail = false;
  const { runtime, path, nodes } = setup(t, { thresholdTokens: 100, keepRecentTokens: 0,
    summarizer: async () => fail ? "" : "discard me" }, response(101, "bad"), response(101, "good"));
  await assert.rejects(runtime.chat("bad", event => {
    if (event.type === "compaction") throw new Error("listener");
  }), /listener/);
  fail = true;
  const events: string[] = [];
  await runtime.chat("keep", event => { events.push(event.type); });
  assert.ok(events.includes("compaction_error"));
  runtime.closeSession();
  assert.ok(nodes().some(node => node.type === "compaction"));
  const resumed = AgentRuntime.loadSession(path);
  assert.deepEqual(await resumed.getMessages(), await runtime.getMessages());
  assert.equal(resumed.getContextUsage()?.context, 101);
  assert.equal(resumed.getSessionStats().requests, 1);
  assert.equal(resumed.getSessionStats().compactions, 0);
  assert.deepEqual(resumed.getSessionStats(), runtime.getSessionStats());
  resumed.closeSession();
});

test("retained Anthropic tool group keeps signed thinking intact", async () => {
  const compactor = new Compactor(undefined, { keepRecentTokens: 1 });
  const result = await compactor.compact({ format: "anthropic", messages: [
    { role: "user", content: "old" },
    { role: "assistant", content: [{ type: "thinking", thinking: "plan", signature: "signed" },
      { type: "tool_use", id: "a", name: "echo", input: {} }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "ok" }] },
  ] }, undefined, 120, new AbortController().signal, async () => "summary");
  assert.match(JSON.stringify(result?.history), /signed/);
  assert.equal(result?.history.messages.length, 3);
});

test("abort during manual summarization preserves the last completed chat", async t => {
  let notify!: () => void;
  const started = new Promise<void>(resolve => { notify = resolve; });
  const { runtime, path, nodes } = setup(t, { enabled: false, keepRecentTokens: 0,
    summarizer: async ({ signal }) => {
      notify();
      return new Promise<string>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    } }, response(50000, "done"));
  await runtime.chat("save");
  const pending = runtime.compact();
  await started;
  runtime.abort();
  await assert.rejects(pending, { name: "AbortError" });
  runtime.closeSession();
  assert.ok(!nodes().some(node => node.type === "compaction"));
  assert.deepEqual(await AgentRuntime.loadSession(path).getMessages(), await runtime.getMessages());
});
