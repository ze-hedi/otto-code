import assert from "node:assert/strict";
import test from "node:test";
import type { AgentRuntime } from "../../agent_loop/utils/runtime.js";
import { AgentSession } from "../src/agent-session.js";

/** A runtime whose chat streams one text event and ends when finish() or abort() is called. */
function fakeRuntime() {
  const turns: { message: string; finish: () => void }[] = [];
  let abort: (reason: unknown) => void = () => {};
  const runtime = {
    getContextWindow: () => ({ used: 0, estimated: true }),
    abort: (reason?: unknown) => abort(reason),
    chat: (message: string, onEvent: (event: unknown) => void) => new Promise<void>((resolve, reject) => {
      onEvent({ type: "text", text: `reply to ${message}` });
      turns.push({ message, finish: resolve });
      abort = reject;
    }),
  };
  return { runtime: runtime as unknown as AgentRuntime, turns };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test("sessions run on their own and queue messages sent during a turn", async () => {
  const a = fakeRuntime();
  const b = fakeRuntime();
  let released = 0;
  const kg = new AgentSession("kg", a.runtime, { model: "m" }, undefined, "/tmp/a.jsonl", [], () => released++);
  const wiki = new AgentSession("wiki", b.runtime, { model: "m" }, undefined, "/tmp/b.jsonl");
  let changes = 0;
  kg.subscribe(() => changes++);

  kg.send("build the graph");
  kg.send("then summarize");
  assert.equal(kg.running, true);
  assert.equal(wiki.running, false);
  assert.deepEqual(kg.queue, ["then summarize"]);
  assert.ok(changes > 0);

  a.turns[0].finish();
  await settle();
  // The queued message starts as soon as the first turn ends.
  assert.equal(released, 1);
  assert.equal(kg.completed.length, 1);
  assert.equal(kg.active?.prompt, "then summarize");
  assert.equal(a.turns[1].message, "then summarize");

  await kg.stop();
  assert.equal(kg.running, false);
  assert.equal(released, 2);
  assert.equal(kg.completed.length, 2);
  assert.equal(kg.completed[1].blocks.at(-1)?.kind, "notice");
});

test("a turn records how long it ran, from thinking through to the last tool call", async () => {
  const { runtime, turns } = fakeRuntime();
  const session = new AgentSession("main", runtime, { model: "m" }, undefined, "/tmp/t.jsonl");
  assert.equal(session.startedAt, null);
  session.send("one");
  assert.ok(session.startedAt !== null);
  assert.equal(session.lastTurnMs, null);
  session.send("two");

  await new Promise(resolve => setTimeout(resolve, 25));
  turns[0].finish();
  await settle();
  assert.ok((session.lastTurnMs ?? 0) >= 20, `expected the first turn's time to be kept, got ${session.lastTurnMs}`);

  // The queued turn starts the clock again while the finished one keeps its time.
  assert.ok(session.startedAt !== null);
  assert.equal(session.active?.prompt, "two");
  await session.stop();
  assert.equal(session.startedAt, null);
});

test("cancel hands queued messages back", async () => {
  const { runtime } = fakeRuntime();
  const session = new AgentSession("main", runtime, { model: "m" }, undefined, "/tmp/c.jsonl");
  session.send("one");
  session.send("two");
  assert.deepEqual(session.cancel(), ["two"]);
  await session.stop();
  assert.equal(session.completed.length, 1);
  assert.equal(session.status, "Ready");
});
