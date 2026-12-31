import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import OpenAI from "openai";
import Anthropic from "@anthropic-ai/sdk";
import { Agent, Storage, type TokenUsage } from "../agent.js";
import { AgentRuntime } from "../utils/runtime.js";

const raw = { prompt_tokens: 100, completion_tokens: 12, total_tokens: 112 };
const expected = { input: 100, output: 12, cacheRead: 40, cacheWrite: 0, context: 112 };
const stop = { choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] };

function stream(...chunks: object[]) {
  return new Response(chunks.map(chunk => "data: " + JSON.stringify(chunk) + "\n\n").join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } });
}

for (const provider of ["openai", "deepseek", "openrouter", "anthropic"]) {
  test(provider + " normalizes one usage event per SDK request and restores it from JSONL", async t => {
    const key = provider.toUpperCase() + "_API_KEY";
    const old = process.env[key];
    process.env[key] = "test";
    const dir = mkdtempSync(join(tmpdir(), "otto-usage-"));
    t.after(() => {
      if (old === undefined) delete process.env[key]; else process.env[key] = old;
      rmSync(dir, { recursive: true, force: true });
    });
    const storagePath = join(dir, "session.jsonl");
    if (provider === "anthropic") {
      t.mock.method(Anthropic.prototype, "fetchWithTimeout", async () => {
        const events = [
          { type: "message_start", message: { role: "assistant", content: [], usage: {
            input_tokens: 50, output_tokens: 1, cache_creation_input_tokens: 10, cache_read_input_tokens: 40,
          } } },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
          { type: "content_block_stop", index: 0 },
          { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 12 } },
          { type: "message_stop" },
        ];
        return new Response(events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
          { headers: { "content-type": "text/event-stream" } });
      });
    } else {
      t.mock.method(OpenAI.prototype, "fetchWithTimeout", async (_: string, request: { body: string }) => {
        if (provider === "deepseek") return stream({ ...stop, usage: { ...raw, prompt_cache_hit_tokens: 40 } });
        if (provider === "openai") assert.equal(JSON.parse(request.body).stream_options.include_usage, true);
        return stream(stop, { choices: [], usage: { ...raw, prompt_tokens_details: {
          cached_tokens: 40, cache_write_tokens: provider === "openrouter" ? 10 : 0,
        } } });
      });
    }
    const runtime = new AgentRuntime(new Agent({ model: provider + "/test", maxTokens: 100, storage: Storage.Disk, storagePath }));
    assert.equal(runtime.getContextUsage(), undefined);
    const events: TokenUsage[] = [];
    await runtime.chat("hello", event => { if (event.type === "usage") events.push(event.usage); });
    const usage = { ...expected, cacheWrite: ["anthropic", "openrouter"].includes(provider) ? 10 : 0 };
    assert.deepEqual(events, [usage]);
    assert.deepEqual(runtime.getSessionStats().tokens, {
      input: 100, output: 12, cacheRead: 40, cacheWrite: usage.cacheWrite, total: 112, requestsWithUsage: 1,
    });
    assert.deepEqual(runtime.getContextWindow(), {
      used: 112, capacity: undefined, remaining: undefined, utilizationPercent: undefined, estimated: false,
    });
    assert.deepEqual(runtime.getContextUsage(), usage);
    runtime.closeSession();
    const resumed = AgentRuntime.loadSession(storagePath);
    assert.deepEqual(resumed.getContextUsage(), usage);
    assert.deepEqual(await resumed.getMessages(), await runtime.getMessages());
    resumed.closeSession();
  });
}

test("chat uses the last round, excludes execute and clears stale counts when usage is missing", async t => {
  const old = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "test";
  t.after(() => {
    if (old === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = old;
  });
  const dir = mkdtempSync(join(tmpdir(), "otto-rounds-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const storagePath = join(dir, "run.jsonl");
  let round = 0;
  t.mock.method(OpenAI.prototype, "fetchWithTimeout", async () => {
    switch (++round) {
      case 1: return stream({ choices: [{ delta: { tool_calls: [
        { index: 0, id: "a", function: { name: "echo", arguments: "{}" } },
      ] }, finish_reason: "tool_calls" }] }, { choices: [], usage: raw });
      case 2: return stream(stop, { choices: [], usage: { ...raw, prompt_tokens: 200, total_tokens: 212 } });
      case 3: return stream(stop, { choices: [], usage: raw });
      default: return stream(stop);
    }
  });
  const runtime = new AgentRuntime(new Agent({ model: "openai/test", maxTokens: 100, storage: Storage.Disk, storagePath,
    contextWindow: 200, compaction: { enabled: false },
    tools: [{ name: "echo", label: "Echo", description: "Echo", execute: async () => ({ content: ["ok"] }) }],
  }));
  assert.deepEqual(runtime.getContextWindow(), {
    capacity: 200, used: 0, remaining: 200, utilizationPercent: 0, estimated: false,
  });
  const counts: number[] = [];
  await runtime.chat("go", event => { if (event.type === "usage") counts.push(event.usage.context); });
  assert.deepEqual(counts, [112, 212]);
  const stats = runtime.getSessionStats();
  assert.equal(stats.chats, 1);
  assert.equal(stats.requests, 2);
  assert.equal(stats.toolCalls, 1);
  assert.equal(stats.tools.executed, 1);
  assert.deepEqual(stats.byTool, { echo: { calls: 1, executed: 1, blocked: 0, error: 0, skipped: 0 } });
  assert.deepEqual(stats.tokens, {
    input: 300, output: 24, cacheRead: 0, cacheWrite: 0, total: 324, requestsWithUsage: 2,
  });
  assert.deepEqual(runtime.getContextWindow(), {
    capacity: 200, used: 212, remaining: 0, utilizationPercent: 106, estimated: false,
  });
  await runtime.execute("isolated");
  for await (const _ of runtime.run("one off")) { /* drain */ }
  for await (const _ of runtime.stream("one round")) { /* drain */ }
  assert.deepEqual(runtime.getSessionStats(), stats);
  assert.equal(runtime.getContextUsage()?.context, 212);
  runtime.closeSession();
  const resumed = AgentRuntime.loadSession(storagePath);
  assert.deepEqual(await resumed.getMessages(), await runtime.getMessages());
  assert.equal(resumed.getContextUsage()?.context, 212);
  assert.deepEqual(resumed.getSessionStats(), stats);
  assert.deepEqual(resumed.getContextWindow(), runtime.getContextWindow());
  await resumed.chat("missing");
  assert.equal(resumed.getSessionStats().requests, 3);
  assert.deepEqual(resumed.getSessionStats().tokens, stats.tokens);
  assert.equal(resumed.getContextWindow().estimated, true);
  assert.ok(resumed.getContextWindow().used > 0);
  assert.equal(resumed.getContextUsage(), undefined);
  resumed.closeSession();
  const again = AgentRuntime.loadSession(storagePath);
  assert.equal(again.getContextUsage(), undefined);
  assert.deepEqual(again.getSessionStats(), resumed.getSessionStats());
  assert.deepEqual(again.getContextWindow(), resumed.getContextWindow());
  again.closeSession();
});

test("an empty round without usage survives reload and statistics are independent snapshots", async t => {
  const old = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = "test";
  const dir = mkdtempSync(join(tmpdir(), "otto-empty-"));
  t.after(() => {
    if (old === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = old;
    rmSync(dir, { recursive: true, force: true });
  });
  const storagePath = join(dir, "run.jsonl");
  t.mock.method(OpenAI.prototype, "fetchWithTimeout", async () =>
    stream({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }));
  const runtime = new AgentRuntime(new Agent({ model: "openai/test", maxTokens: 100, storage: Storage.Disk, storagePath }));
  await runtime.chat("hello");
  runtime.closeSession();
  const stats = runtime.getSessionStats();
  assert.equal(stats.requests, 1);
  assert.equal(stats.tokens.requestsWithUsage, 0);
  stats.tokens.input = 777;
  stats.tools.error = 99;
  const resumed = AgentRuntime.loadSession(storagePath);
  assert.deepEqual(resumed.getSessionStats(), runtime.getSessionStats());
  assert.deepEqual(await resumed.getMessages(), await runtime.getMessages());
  resumed.closeSession();
});
