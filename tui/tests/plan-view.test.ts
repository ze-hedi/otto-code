import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import React from "react";
import { renderToString } from "ink";
import { agentColors, PlanView, readPlan } from "../src/plan-view.js";

const args = {
  name: "agent-cards", goal: "Agents describe themselves", assumptions: ["Description is optional"],
  architecture_impact: "Touches `agent-config.ts`", risks: ["Resumed sessions keep the old team"],
  tasks: [
    { id: "T1", title: "Accept the card fields", agent: "coding-agent", depends_on: [], goal: "Configs carry a card",
      context: "Read agent-config.ts", limits: "Leave agent_loop alone", done_when: ["npm test passes"] },
    { id: "T2", title: "Document the cards", agent: "wiki-agent", depends_on: ["T1"], goal: "The wiki explains them",
      context: "wiki/configuration.md", limits: "Only the wiki", done_when: ["The page names both fields"] },
  ],
};

const render = (expanded: boolean) => stripVTControlCharacters(renderToString(React.createElement(PlanView, { plan: readPlan(args)!, expanded }), { columns: 80 }));

test("readPlan shows what a partial or malformed plan has, and nothing for other arguments", () => {
  assert.equal(readPlan({ task: "explore" }), undefined);
  assert.equal(readPlan(undefined), undefined);
  assert.deepEqual(readPlan({ goal: "Half a plan", risks: ["one", 2, ""], tasks: [{ id: "T1", agent: "coder" }, null] }), {
    name: "", goal: "Half a plan", assumptions: [], architecture_impact: "", risks: ["one"],
    tasks: [{ id: "T1", title: "", agent: "coder", depends_on: [], goal: "", context: "", limits: "", done_when: [] }],
  });
});

test("each agent gets its own color, in the order it first appears", () => {
  const plan = readPlan({ tasks: [{ agent: "b" }, { agent: "a" }, { agent: "b" }] })!;
  assert.deepEqual([...agentColors(plan)], [["b", "cyan"], ["a", "magenta"]]);
});

test("the collapsed card lists the tasks; the expanded card adds everything an agent reads", () => {
  const collapsed = render(false);
  assert.match(collapsed, /◆ PLAN agent-cards +2 tasks · 2 agents/);
  assert.match(collapsed, /T1 +Accept the card fields +coding-agent/);
  assert.match(collapsed, /T2 +Document the cards +← T1 +wiki-agent/);
  assert.doesNotMatch(collapsed, /Assumptions|Done when/);
  const expanded = render(true);
  for (const line of ["Assumptions", "• Description is optional", "Touches agent-config.ts", "▲ Resumed sessions keep the old team",
    "Context    Read agent-config.ts", "Limits     Only the wiki", "Done when  ☐ The page names both fields"]) {
    assert.ok(expanded.includes(line), `expanded card shows: ${line}`);
  }
});
