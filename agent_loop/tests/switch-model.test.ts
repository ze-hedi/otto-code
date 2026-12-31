import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Agent, Storage } from "../agent.js";
import { AnthropicModel } from "../models/anthropic.js";
import { DeepSeekModel } from "../models/deepseek.js";
import { AgentRuntime } from "../utils/runtime.js";

test("model and effort changes apply to the open session, convert history and survive resume", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-switch-"));
  const storagePath = join(dir, "session.jsonl");
  const keys = { DEEPSEEK_API_KEY: process.env.DEEPSEEK_API_KEY, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
  process.env.DEEPSEEK_API_KEY = "test";
  process.env.ANTHROPIC_API_KEY = "test";
  t.after(() => {
    for (const [name, value] of Object.entries(keys)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  });
  const deepseek: any[] = [];
  const anthropic: any[] = [];
  const deepseekStream = DeepSeekModel.prototype.stream;
  t.mock.method(DeepSeekModel.prototype, "stream", function(this: DeepSeekModel, ...args: Parameters<typeof deepseekStream>) {
    t.mock.method(this.client.chat.completions, "create", async function* (request: any) {
      deepseek.push(request);
      yield { choices: [{ delta: { content: "from deepseek" }, finish_reason: "stop" }] };
    });
    return deepseekStream.apply(this, args);
  });
  const anthropicStream = AnthropicModel.prototype.stream;
  t.mock.method(AnthropicModel.prototype, "stream", function(this: AnthropicModel, ...args: Parameters<typeof anthropicStream>) {
    t.mock.method(this.client.messages, "stream", (request: any) => {
      anthropic.push(request);
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: "content_block_delta", delta: { type: "text_delta", text: "from claude" } };
          yield { type: "message_delta", delta: { stop_reason: "end_turn" } };
          yield { type: "message_stop" };
        },
        finalMessage: async () => ({ content: [{ type: "text", text: "from claude" }] }),
      };
    });
    return anthropicStream.apply(this, args);
  });

  const runtime = new AgentRuntime(new Agent({ model: "deepseek/test", maxTokens: 100, storage: Storage.Disk, storagePath,
    generation: { reasoningEffort: "low" } }));
  await runtime.chat("one");
  runtime.setEffort("high");
  await runtime.chat("two");
  assert.equal(deepseek[1].reasoning_effort, "high");
  runtime.setModel("anthropic/claude-test", 200000);
  assert.deepEqual(runtime.getModel(), { model: "anthropic/claude-test", generation: undefined, contextWindow: 200000, maxTokens: 100 });
  assert.equal(runtime.getContextWindow().capacity, 200000);
  await runtime.chat("three");
  assert.equal(anthropic[0].model, "claude-test");
  assert.deepEqual(anthropic[0].messages.map((m: any) => m.role), ["user", "assistant", "user", "assistant", "user"]);

  const rows = readFileSync(storagePath, "utf8").trimEnd().split("\n").map(line => JSON.parse(line));
  assert.deepEqual(rows.filter(row => row.type === "settings").map(row => [row.model, row.effort]),
    [["deepseek/test", "high"], ["anthropic/claude-test", null]]);
  runtime.closeSession();
  const resumed = AgentRuntime.loadSession(storagePath);
  assert.equal(resumed.getModel().model, "anthropic/claude-test");
  assert.equal(resumed.getContextWindow().capacity, 200000);
  await resumed.chat("four");
  assert.deepEqual(anthropic[1].messages.map((m: any) => m.role), ["user", "assistant", "user", "assistant", "user", "assistant", "user"]);
});
