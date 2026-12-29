import assert from "node:assert/strict";
import test from "node:test";
import { applyEvent, failRunningTools, type Exchange } from "../src/session.js";

test("streamed thinking, tool calls, results and response stay in order", () => {
  let exchange: Exchange = { id: 1, prompt: "inspect", blocks: [] };
  exchange = applyEvent(exchange, { type: "thinking", text: "check" });
  exchange = applyEvent(exchange, { type: "thinking", text: "ing" });
  const call = { id: "1", name: "read", arguments: { path: "a.ts" } };
  exchange = applyEvent(exchange, { type: "tool_call", call });
  exchange = applyEvent(exchange, { type: "tool_execution_start", call });
  exchange = applyEvent(exchange, { type: "tool_result", call, result: { status: "executed", injectIntoContext: true, result: { content: [{ type: "text", text: "file contents" }] } } });
  exchange = applyEvent(exchange, { type: "text", text: "Done" });
  assert.deepEqual(exchange.blocks, [
    { kind: "thinking", text: "checking" },
    { kind: "tool", id: "1", name: "read", args: { path: "a.ts" }, status: "done", output: "file contents" },
    { kind: "text", text: "Done" },
  ]);
});

test("failed tool result is visible", () => {
  const call = { id: "2", name: "bash", arguments: { command: "false" } };
  let exchange: Exchange = { id: 1, prompt: "run", blocks: [] };
  exchange = applyEvent(exchange, { type: "tool_call", call });
  exchange = applyEvent(exchange, { type: "tool_result", call, result: { status: "error", injectIntoContext: true, result: { content: [{ type: "text", text: "failed" }], isError: true } } });
  assert.equal(exchange.blocks[0]?.kind, "tool");
  assert.equal(exchange.blocks[0]?.kind === "tool" && exchange.blocks[0].status, "error");
});

test("subagent updates remain inside the matching parent tool", () => {
  let exchange: Exchange = { id: 1, prompt: "delegate", blocks: [] };
  for (const id of ["a", "b"]) exchange = applyEvent(exchange, { type: "tool_call", call: { id, name: "reviewer", arguments: { task: id } } });
  const update = (id: string, childEvent: Parameters<typeof applyEvent>[1]) => {
    exchange = applyEvent(exchange, { type: "tool_execution_update", call: { id, name: "reviewer", arguments: { task: id } },
      partialResult: { content: [], details: { type: "subagent_event", event: childEvent } } });
  };
  update("a", { type: "agent_start", message: "a" });
  update("b", { type: "agent_start", message: "b" });
  update("a", { type: "thinking", text: "Inspecting " });
  update("a", { type: "thinking", text: "files" });
  update("b", { type: "text", text: "Other result" });
  const a = exchange.blocks[0];
  const b = exchange.blocks[1];
  assert.equal(a?.kind === "tool" && a.child?.[0]?.kind === "thinking" && a.child[0].text, "Inspecting files");
  assert.equal(b?.kind === "tool" && b.child?.[0]?.kind === "text" && b.child[0].text, "Other result");
  exchange = applyEvent(exchange, { type: "tool_result", call: { id: "a", name: "reviewer", arguments: { task: "a" } },
    result: { status: "executed", injectIntoContext: true, result: { content: [{ type: "text", text: "Final" }] } } });
  assert.equal(exchange.blocks[0]?.kind === "tool" && exchange.blocks[0].status, "done");
  assert.equal(exchange.blocks[0]?.kind === "tool" && exchange.blocks[0].output, "Final");
});

test("interrupted subagent calls stop displaying as running", () => {
  const exchange: Exchange = { id: 1, prompt: "delegate", blocks: [
    { kind: "tool", id: "a", name: "reviewer", args: { task: "go" }, status: "running", child: [{ kind: "thinking", text: "Working" }] },
  ] };
  const failed = failRunningTools(exchange, "Cancelled");
  assert.equal(failed.blocks[0]?.kind === "tool" && failed.blocks[0].status, "error");
  assert.equal(failed.blocks[0]?.kind === "tool" && failed.blocks[0].output, "Cancelled");
  assert.equal(exchange.blocks[0]?.kind === "tool" && exchange.blocks[0].status, "running");
});
