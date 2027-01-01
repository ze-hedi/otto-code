import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyEvent, failRunningTools, listSessions, loadTranscript, sessionsDir, type Exchange } from "../src/session.js";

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

test("parallel subagent completion updates its status before the final batch result", () => {
  const first = { id: "first", name: "explorer", arguments: { task: "inspect" } };
  const second = { id: "second", name: "explorer", arguments: { task: "review" } };
  let exchange: Exchange = { id: 1, prompt: "delegate", blocks: [] };
  for (const call of [first, second]) {
    exchange = applyEvent(exchange, { type: "tool_call", call });
    exchange = applyEvent(exchange, { type: "tool_execution_start", call });
  }
  exchange = applyEvent(exchange, { type: "tool_execution_update", call: first,
    partialResult: { content: [], details: { type: "subagent_event", event: { type: "text", text: "Report" } } } });
  exchange = applyEvent(exchange, { type: "tool_execution_complete", call: first,
    result: { status: "executed", injectIntoContext: true, result: { content: [{ type: "text", text: "Report" }] } } });
  assert.equal(exchange.blocks[0].kind === "tool" && exchange.blocks[0].status, "done");
  assert.equal(exchange.blocks[1].kind === "tool" && exchange.blocks[1].status, "running");
  assert.equal(exchange.blocks[0].kind === "tool" && exchange.blocks[0].output, "Report");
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

test("resume restores the selected branch and child tool activity", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-resume-"));
  const header = { type: "session", model: "deepseek/test", system_prompt: "Test" };
  const root = { type: "root", node_id: "root", parent_id: null };
  const rows = [
    { node_id: "user", parent_id: "root", type: "message", role: "user", text: "delegate" },
    { node_id: "call", parent_id: "user", type: "tool_call", tool_name: "reviewer", tool_call_id: "c1", arguments: { task: "inspect" } },
    { node_id: "result", parent_id: "call", type: "tool_result", tool_name: "reviewer", tool_call_id: "c1", status: "executed", result: { content: [{ type: "text", text: "reviewed" }] } },
    { node_id: "reply", parent_id: "result", type: "message", role: "assistant", text: "Done" },
    { node_id: "abandoned", parent_id: "user", type: "message", role: "assistant", text: "Wrong branch" },
    { node_id: "tip", parent_id: "reply", type: "usage", usage: {} },
    { node_id: "rollback", parent_id: "root", type: "aborted" },
  ];
  const path = join(dir, "main.jsonl");
  writeFileSync(path, [header, root, ...rows].map(row => JSON.stringify(row)).join("\n") + "\n");
  mkdirSync(join(dir, "sub-agents"));
  writeFileSync(join(dir, "sub-agents", "call.jsonl"), [header, root,
    { node_id: "child-user", parent_id: "root", type: "message", role: "user", text: "inspect" },
    { node_id: "child-call", parent_id: "child-user", type: "tool_call", tool_name: "read", tool_call_id: "r1", arguments: { path: "a.ts" } },
    { node_id: "child-result", parent_id: "child-call", type: "tool_result", tool_name: "read", tool_call_id: "r1", status: "executed", result: { content: [{ type: "text", text: "source" }] } },
    { node_id: "child-reply", parent_id: "child-result", type: "message", role: "assistant", text: "Reviewed" },
  ].map(row => JSON.stringify(row)).join("\n") + "\n");
  const transcript = loadTranscript(path);
  assert.equal(transcript.length, 1);
  const reply = transcript[0].blocks.at(-1);
  assert.equal(reply?.kind === "text" && reply.text, "Done");
  const tool = transcript[0].blocks[0];
  assert.equal(tool.kind, "tool");
  if (tool.kind === "tool") {
    assert.equal(tool.status, "done");
    assert.equal(tool.output, "reviewed");
    assert.equal(tool.child?.[1]?.kind === "tool" && tool.child[1].output, "source");
  }
});

test("an aborted turn is visible after its runtime checkpoint rolls back", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-aborted-"));
  const path = join(dir, "run.jsonl");
  writeFileSync(path, [
    { type: "session", model: "deepseek/test", system_prompt: "Test" },
    { type: "root", node_id: "root", parent_id: null },
    { type: "message", node_id: "user", parent_id: "root", role: "user", text: "hello" },
    { type: "thinking", node_id: "thinking", parent_id: "user", text: "Working" },
    { type: "aborted", node_id: "rollback", parent_id: "root" },
  ].map(row => JSON.stringify(row)).join("\n") + "\n");
  assert.deepEqual(loadTranscript(path), [{ id: 1, prompt: "hello", blocks: [{ kind: "thinking", text: "Working" }] }]);
});

test("each agent lists its own sessions, last edited first, titled by their first message", () => {
  const dir = sessionsDir(mkdtempSync(join(tmpdir(), "otto-sessions-")));
  assert.match(dir, /\.meri-code\/sessions$/);
  assert.deepEqual(listSessions(dir, "planner"), [], "no folder yet");
  mkdirSync(join(dir, "sub-agents"), { recursive: true });
  const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`;
  const save = (name: string, edited: number, ...messages: object[]) => {
    const path = join(dir, name);
    writeFileSync(path, [{ type: "session", model: "m", system_prompt: "s" }, { type: "root", node_id: "root", parent_id: null }, ...messages]
      .map(row => JSON.stringify(row)).join("\n") + "\n");
    utimesSync(path, edited, edited);
    return path;
  };
  const user = (text: string, standalone?: boolean) => ({ node_id: text, parent_id: "root", type: "message", role: "user", text, ...(standalone && { standalone }) });
  const older = save(`planner-${id(1)}.jsonl`, 1000, { node_id: "a", parent_id: "root", type: "message", role: "assistant", text: "\"role\":\"user\"" },
    user("Plan the \"sessions\" panel"));
  const newer = save(`planner-${id(2)}.jsonl`, 2000, user("Summarise the repo", true), user("Plan /sessions"));
  save(`planner-${id(3)}.jsonl`, 3000);
  save(`planner-extra-${id(4)}.jsonl`, 3000, user("another agent whose name starts with planner-"));
  save(`kg-${id(5)}.jsonl`, 3000, user("another agent"));
  save(`sub-agents/planner-${id(6)}.jsonl`, 3000, user("a sub-agent"));
  assert.deepEqual(listSessions(dir, "planner"), [
    { path: newer, modified: new Date(2000 * 1000), prompt: "Plan /sessions" },
    { path: older, modified: new Date(1000 * 1000), prompt: "Plan the \"sessions\" panel" },
  ], "a session with no message yet is left out");
  assert.equal(listSessions(dir, "planner-extra").length, 1);
});
