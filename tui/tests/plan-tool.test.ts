import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Value } from "@sinclair/typebox/value";
import { createPlanTool, planErrors, type Plan } from "../src/plan-tool.js";

const task = (id: string, agent: string, depends_on: string[] = []) => ({
  id, title: `Task ${id}`, agent, depends_on, goal: "Goal", context: "Context", limits: "Limits", done_when: ["npm test passes"],
});
const plan = (tasks: Plan["tasks"]): Plan => ({
  name: "agent-cards", goal: "Agents describe themselves", assumptions: ["Description is optional"],
  architecture_impact: "agent-config.ts", risks: [], tasks,
});

test("a plan follows the team, earlier dependencies and one task at a time per agent", () => {
  const team = ["coding-agent", "wiki-agent"];
  assert.deepEqual(planErrors(plan([task("T1", "coding-agent"), task("T2", "wiki-agent"), task("T3", "coding-agent", ["T2", "T1"])]), team), []);
  // T3 reaches T1 through T2, so coding-agent still never has two tasks at once.
  assert.deepEqual(planErrors(plan([task("T1", "coding-agent"), task("T2", "wiki-agent", ["T1"]), task("T3", "coding-agent", ["T2"])]), team), []);
  assert.deepEqual(planErrors(plan([task("T1", "tester")]), team), ["T1: no agent is named tester; the team is coding-agent, wiki-agent"]);
  assert.deepEqual(planErrors(plan([task("T1", "coding-agent", ["T2"]), task("T2", "wiki-agent")]), team),
    ["T1 depends on T2, which is not an earlier task"]);
  assert.deepEqual(planErrors(plan([task("T1", "coding-agent"), task("T2", "coding-agent")]), team),
    ["T1 and T2 both go to coding-agent; make T2 depend on T1 so it never has two at once"]);
  assert.deepEqual(planErrors(plan([task("T1", "coding-agent"), task("T1", "wiki-agent")]), team), ["Task id T1 is used twice"]);
});

test("the schema requires every task field and a kebab-case name", () => {
  const { parameters } = createPlanTool(".", []);
  assert.equal(Value.Check(parameters!, plan([task("T1", "coding-agent")])), true);
  assert.equal(Value.Check(parameters!, { ...plan([task("T1", "coding-agent")]), name: "Agent Cards" }), false);
  assert.equal(Value.Check(parameters!, plan([{ ...task("T1", "coding-agent"), done_when: [""] }])), false);
  assert.equal(Value.Check(parameters!, plan([])), false);
});

test("submit_plan writes the plan as JSON and Markdown, and refuses a plan that breaks a rule", async () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-plan-"));
  const tool = createPlanTool(dir, ["coding-agent"]);
  assert.equal(tool.terminate, true, "a saved plan ends the planner's run");
  const saved = plan([task("T1", "coding-agent")]);
  const result = await tool.execute("call", saved);
  assert.deepEqual(result.content, [{ type: "text", text: "Saved .otto-plans/agent-cards.md and .json: 1 task for coding-agent." }]);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, ".otto-plans/agent-cards.json"), "utf8")), saved);
  const markdown = readFileSync(join(dir, ".otto-plans/agent-cards.md"), "utf8");
  assert.match(markdown, /^# agent-cards\n\n\*\*Goal:\*\* Agents describe themselves/);
  assert.match(markdown, /## T1: Task T1\n\n\*\*Agent:\*\* coding-agent · \*\*Depends on:\*\* nothing/);
  assert.match(markdown, /### Done when\n\n- npm test passes/);
  await assert.rejects(tool.execute("call", plan([task("T1", "wiki-agent")])), /Plan refused:\n- T1: no agent is named wiki-agent/);
});
