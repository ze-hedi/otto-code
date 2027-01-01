import assert from "node:assert/strict";
import test from "node:test";
import type { AgentSettings } from "../../agent_loop/utils/configs.js";
import type { ContextWindow, SessionStats } from "../../agent_loop/utils/runtime.js";
import { agentFromDigit, agentSummary, backTarget, barCells, compact, contextCell, layout, statsTrail, type StatsAgent } from "../src/stats-panel.js";

test("token counts shorten to k, M and B", () => {
  assert.deepEqual([0, 950, 1234, 45210, 3_400_000, 2e9].map(compact), ["0", "950", "1.2k", "45k", "3.4M", "2.0B"]);
});

test("table layout aligns names left, numbers right and dots out zeros", () => {
  assert.deepEqual(layout(["", "Calls", "Error"], [["bash", 9, 0], ["read", 1200, 3]]), [
    ["    ", "Calls", "Error"],
    ["bash", "    9", "    ·"],
    ["read", " 1.2k", "    3"],
  ]);
});

test("context bar fills in proportion and stays inside its width", () => {
  assert.equal(barCells(undefined), 0);
  assert.equal(barCells(50, 24), 12);
  assert.equal(barCells(140, 24), 24);
});

test("subagent context cell marks estimates and unknown limits", () => {
  assert.equal(contextCell({ capacity: 64000, used: 12400, remaining: 51600, utilizationPercent: 19.4, estimated: false }), "12k / 64k 19%");
  assert.equal(contextCell({ capacity: undefined, used: 3100, remaining: undefined, utilizationPercent: undefined, estimated: true }), "~3.1k / ?");
});

const totals = (total = 0) => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total, requestsWithUsage: 0 });
const context: ContextWindow = { capacity: 64000, used: 12400, remaining: 51600, utilizationPercent: 19.4, estimated: false };
const agent: StatsAgent = {
  name: "planner",
  stats: {
    chats: 1, requests: 6, toolCalls: 3, compactions: 0,
    tools: { executed: 3, blocked: 0, error: 0, skipped: 0 }, byTool: {},
    tokens: totals(45210), summaryTokens: totals(), subagents: {},
  } satisfies SessionStats,
  context,
  settings: { model: "anthropic/claude-sonnet-4-5" } as AgentSettings,
};

test("/stats agent rows carry model, activity, total tokens and context", () => {
  assert.equal(agentSummary(agent), "anthropic/claude-sonnet-4-5 · 1 chat · 6 model calls · 3 tool calls · 45k tokens · 12k / 64k 19%");
});

test("/stats opens an agent with Enter or a digit, and Esc steps out a level at a time", () => {
  assert.equal(agentFromDigit("2", 3), 1);
  assert.equal(agentFromDigit("4", 3), undefined, "no fourth agent");
  assert.equal(agentFromDigit("0", 3), undefined);
  assert.equal(agentFromDigit("q", 3), undefined);
  assert.equal(backTarget(["review"], 2), "pop");
  assert.equal(backTarget([], 2), "list");
  assert.equal(backTarget([], 1), "close");
});

test("/stats heading trails from Stats through the agent to the open subagent", () => {
  assert.deepEqual(statsTrail(undefined, []), { prefix: "", leaf: "Stats" });
  assert.deepEqual(statsTrail("planner", []), { prefix: "Stats › ", leaf: "planner" });
  assert.deepEqual(statsTrail("planner", ["review"]), { prefix: "Stats › planner › ", leaf: "review" });
});
