import assert from "node:assert/strict";
import test from "node:test";
import { Agent, Storage, type SessionInfo, type SessionStore } from "../agent.js";
import { DeepSeekModel } from "../models/deepseek.js";
import type { StreamEvent } from "../models/model.js";
import { AgentRuntime } from "../utils/runtime.js";

class MemoryStore implements SessionStore {
  readonly sessions = new Map<string, { info: SessionInfo; entries: object[] }>();
  failAppends = false;

  async createSession(info: SessionInfo, entries: object[]) {
    if (this.sessions.has(info.sessionId)) throw new Error("duplicate session");
    this.sessions.set(info.sessionId, { info, entries: [...entries] });
  }

  async append(info: SessionInfo, fromSeq: number, entries: object[]) {
    if (this.failAppends) throw new Error("db down");
    const session = this.sessions.get(info.sessionId)!;
    assert.equal(fromSeq, session.entries.length);
    session.entries.push(...entries);
  }

  async readSession(sessionId: string) {
    return this.sessions.get(sessionId)?.entries ?? [];
  }

  readSubagentSession(sessionId: string) {
    return this.readSession(sessionId);
  }
}

test("db sessions write in the background and resume from the store", async t => {
  const key = process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY = "test";
  t.after(() => {
    if (key === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = key;
  });
  t.mock.method(DeepSeekModel.prototype, "stream", async function* (message: string): AsyncGenerator<StreamEvent> {
    yield { type: "text", text: "re: " + message };
    yield { type: "finish", reason: "stop" };
  });
  const store = new MemoryStore();
  const base = { model: "deepseek/deepseek-flash", maxTokens: 100, storage: Storage.Db as const, store };
  assert.throws(() => new Agent({ ...base, sessionId: "" }), /sessionId/);

  const runtime = new AgentRuntime(new Agent({ ...base, sessionId: "s1", agentId: "bot", agentVersion: "v2" }));
  await runtime.chat("hello", () => {});
  await runtime.flushed();
  const saved = store.sessions.get("s1")!;
  assert.deepEqual(saved.info, { sessionId: "s1", parentSessionId: undefined, toolCallNodeId: undefined, agentId: "bot", agentVersion: "v2" });
  const [header, root, ...nodes] = saved.entries as Record<string, unknown>[];
  assert.equal(header.type, "session");
  assert.equal(header.agent_version, "v2");
  assert.equal(root.type, "root");
  assert.ok(nodes.length > 0);

  // Another process resumes from the same rows and keeps appending in order.
  const resumed = await AgentRuntime.loadDbSession(store, "s1");
  assert.deepEqual((await resumed.getMessages()).map(m => m.role), ["user", "assistant"]);
  await resumed.chat("again", () => {});
  await resumed.flushed();
  const again = await AgentRuntime.loadDbSession(store, "s1");
  assert.deepEqual((await again.getMessages()).map(m => m.role), ["user", "assistant", "user", "assistant"]);
  await assert.rejects(AgentRuntime.loadDbSession(store, "missing"), /not found/);

  // A failed background write surfaces instead of silently losing entries.
  store.failAppends = true;
  await again.chat("lost", () => {}).catch(() => {});
  await assert.rejects(again.flushed(), /write failed/);
});
