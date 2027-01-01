import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Value } from "@sinclair/typebox/value";
import { createDashboardTools, dashboardDir, dashboardTools } from "../src/dashboard-tool.js";
import { loadAgentConfig } from "../src/agent-config.js";

/** Runs one of the agent's dashboard tools and returns its text. */
function as(cwd: string, agent: string) {
  const tools = createDashboardTools(cwd, agent);
  const tool = (name: string) => tools.find(item => item.name === name)!;
  return {
    tool,
    run: async (name: string, args: unknown = {}) => {
      const result = await tool(name).execute("call", args);
      return (result.content[0] as { text: string }).text;
    },
  };
}
const json = (cwd: string, ...path: string[]) => JSON.parse(readFileSync(join(dashboardDir(cwd), ...path), "utf8"));

test("there is one tool per name, and cards can list them one by one", () => {
  const cwd = mkdtempSync(join(tmpdir(), "meri-dashboard-"));
  assert.deepEqual(createDashboardTools(cwd, "planner").map(tool => tool.name), [...dashboardTools]);
  const card = join(cwd, "agent.json");
  writeFileSync(card, JSON.stringify({ model: "deepseek/test", systemPrompt: "Test", builtInTools: ["read", "plan_read", "scratchpad_edit"] }));
  assert.deepEqual(loadAgentConfig(card).builtInTools, ["read", "plan_read", "scratchpad_edit"]);
  writeFileSync(card, JSON.stringify({ model: "deepseek/test", systemPrompt: "Test", builtInTools: ["dashboard"] }));
  assert.throws(() => loadAgentConfig(card), /builtInTools must contain only .*plan_edit/);
});

test("an empty dashboard reads as empty, and nothing is written until an edit", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "meri-dashboard-"));
  const { run } = as(cwd, "planner");
  assert.equal(await run("scratchpad_read"), "## planner (yours)\n(empty)");
  assert.equal(await run("plan_read"), "No goals yet.");
  assert.equal(await run("requirements_read"), "# Requirements\n\n(no overview yet)\n\n## Pages\n(none yet)");
  assert.equal(existsSync(dashboardDir(cwd)), false);
});

test("each agent edits its own scratchpad and reads everyone's", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "meri-dashboard-"));
  const planner = as(cwd, "planner");
  const coder = as(cwd, "coding-agent");
  assert.equal(await planner.run("scratchpad_edit", { add: ["Auth is in src/auth", "Tests use node:test"] }),
    "Your scratchpad:\nN1: Auth is in src/auth\nN2: Tests use node:test");
  assert.equal(await planner.run("scratchpad_edit", { update: [{ id: "N2", text: "Tests run with npm test" }], remove: ["N1"], add: ["Plan saved"] }),
    "Your scratchpad:\nN2: Tests run with npm test\nN3: Plan saved");
  await coder.run("scratchpad_edit", { add: ["Working on G1"] });
  assert.equal(await coder.run("scratchpad_read"),
    "## coding-agent (yours)\nN1: Working on G1\n\n## planner\nN2: Tests run with npm test\nN3: Plan saved");
  // The coding agent's N2 is its own, so it can't touch the planner's.
  await assert.rejects(coder.run("scratchpad_edit", { remove: ["N2"] }), /No note has id N2; the ids are N1/);
  assert.equal(json(cwd, "scratchpad", "planner.json").entries.length, 2);
});

test("requirements: the summary lists the pages, a page is read by its slug", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "meri-dashboard-"));
  const { run } = as(cwd, "planner");
  await assert.rejects(run("requirements_write", { page: "auth", content: "Users log in" }), /auth is a new page: give it a title and a description/);
  assert.equal(await run("requirements_write", { page: "auth", title: "Authentication", description: "How users log in", content: "Users log in with a token." }),
    "Created requirements page auth.");
  assert.equal(await run("requirements_write", { page: "summary", content: "A task tracker for teams." }), "Saved the requirements overview.");
  // Rewriting a page keeps its title and description unless new ones are given.
  assert.equal(await as(cwd, "coding-agent").run("requirements_write", { page: "auth", content: "Users log in with a session cookie." }),
    "Updated requirements page auth.");
  assert.equal(await run("requirements_read"),
    "# Requirements\n\nA task tracker for teams.\n\n## Pages\n- auth: Authentication · How users log in (updated by coding-agent)");
  assert.equal(await run("requirements_read", { page: "auth" }), "# Authentication\n\nUsers log in with a session cookie.");
  assert.equal(await run("requirements_read", { page: "summary" }), await run("requirements_read"));
  await assert.rejects(run("requirements_read", { page: "billing" }), /No requirements page billing; the pages are auth/);
  assert.equal(json(cwd, "requirements", "pages", "auth.json").updatedBy, "coding-agent");
  assert.equal(Value.Check(as(cwd, "planner").tool("requirements_write").parameters!, { page: "Auth Page", content: "x" }), false);
});

test("plan: goals get ids in order, change by id, and an unknown id changes nothing", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "meri-dashboard-"));
  const planner = as(cwd, "planner");
  assert.equal(await planner.run("plan_edit", { add: [{ title: "Login page", owner: "coding-agent" }, { title: "Docs", notes: "See requirements page auth" }] }),
    "G1 [todo] Login page · owner coding-agent · updated by planner\nG2 [todo] Docs · updated by planner\n   See requirements page auth");
  const coder = as(cwd, "coding-agent");
  assert.equal(await coder.run("plan_edit", { update: [{ id: "G1", status: "working" }] }),
    "G1 [working] Login page · owner coding-agent · updated by coding-agent\nG2 [todo] Docs · updated by planner\n   See requirements page auth");
  await assert.rejects(coder.run("plan_edit", { update: [{ id: "G1", status: "done" }, { id: "G9", status: "done" }] }), /No goal has id G9; the ids are G1, G2/);
  assert.equal(json(cwd, "plan.json").goals[0].status, "working", "a refused edit writes nothing");
  assert.equal(await planner.run("plan_edit", { remove: ["G2"], add: [{ title: "Tests", status: "blocked" }] }),
    "G1 [working] Login page · owner coding-agent · updated by coding-agent\nG2 [blocked] Tests · updated by planner");
  assert.equal(await coder.run("plan_read"), await planner.run("plan_read"));
  const { parameters } = planner.tool("plan_edit");
  assert.equal(Value.Check(parameters!, { update: [{ id: "G1", status: "finished" }] }), false);
  assert.equal(Value.Check(parameters!, { add: [{ title: "Sneaky", id: "G1" }] }), false, "an added goal never picks its own id");
});
