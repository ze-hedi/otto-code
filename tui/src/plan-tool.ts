import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Type, type Static } from "@sinclair/typebox";
import type { ToolInput } from "../../agent_loop/models/model.js";

const text = (description: string) => Type.String({ minLength: 1, description });
const list = (description: string) => Type.Array(Type.String({ minLength: 1 }), { description });

const PlanTask = Type.Object({
  id: text("Short unique id, e.g. T1"),
  title: text("One line"),
  agent: text("The one agent that does this task: a name from the team"),
  depends_on: list("Ids of earlier tasks that must be done first"),
  goal: text("The result and why it matters"),
  context: text("Files to read, decisions already made, outputs of earlier tasks it builds on"),
  limits: text("What to leave alone"),
  done_when: list("Checks someone can run"),
});

const Plan = Type.Object({
  name: Type.String({ pattern: "^[a-z0-9][a-z0-9-]*$", description: "kebab-case file name; submit the same name again to update the plan" }),
  goal: text("What the feature achieves"),
  assumptions: list("Details settled without asking the user"),
  architecture_impact: text("Modules, interfaces, data model and existing behaviour the plan touches"),
  risks: list("What could go wrong, riskiest first"),
  tasks: Type.Array(PlanTask, { minItems: 1, description: "In order: each task after the tasks it depends on" }),
});

export type Plan = Static<typeof Plan>;

/** The rules the schema cannot express: known agents, earlier dependencies, one task at a time per agent. */
export function planErrors(plan: Plan, team: string[]): string[] {
  const errors: string[] = [];
  const before = new Map<string, Set<string>>();
  plan.tasks.forEach((task, index) => {
    if (before.has(task.id)) errors.push(`Task id ${task.id} is used twice`);
    if (!team.includes(task.agent)) errors.push(`${task.id}: no agent is named ${task.agent}; the team is ${team.join(", ") || "empty"}`);
    const ancestors = new Set<string>();
    for (const id of task.depends_on) {
      const earlier = before.get(id);
      if (!earlier) errors.push(`${task.id} depends on ${id}, which is not an earlier task`);
      else [id, ...earlier].forEach(item => ancestors.add(item));
    }
    const overlap = plan.tasks.slice(0, index).find(other => other.agent === task.agent && !ancestors.has(other.id));
    if (overlap) errors.push(`${overlap.id} and ${task.id} both go to ${task.agent}; make ${task.id} depend on ${overlap.id} so it never has two at once`);
    before.set(task.id, ancestors);
  });
  return errors;
}

/** The plan as Markdown; each task is a block that can be handed to its agent as is. */
export function planMarkdown(plan: Plan): string {
  const bullets = (items: string[]) => items.map(item => `- ${item}`).join("\n") || "- none";
  return [
    `# ${plan.name}`, "", `**Goal:** ${plan.goal}`, "",
    "## Assumptions", "", bullets(plan.assumptions), "",
    "## Architecture impact", "", plan.architecture_impact, "",
    "## Risks", "", bullets(plan.risks), "",
    ...plan.tasks.flatMap(task => [
      `## ${task.id}: ${task.title}`, "",
      `**Agent:** ${task.agent} · **Depends on:** ${task.depends_on.join(", ") || "nothing"}`, "",
      "### Goal", "", task.goal, "",
      "### Context", "", task.context, "",
      "### Limits", "", task.limits, "",
      "### Done when", "", bullets(task.done_when), "",
    ]),
  ].join("\n");
}

/** submit_plan checks a plan against the team's names and writes it to <cwd>/.otto-plans/<name>.json and .md.
 * A saved plan ends the run; a refused plan (schema, rules or the user's approval) does not, so the planner can fix it. */
export function createPlanTool(cwd: string, team: string[]): ToolInput {
  return {
    name: "submit_plan", label: "Submit plan",
    description: "Save the approved plan: its goal, assumptions, architecture impact, risks and ordered tasks, each for one agent of the team. A plan that breaks a rule is refused with the reasons.",
    promptSnippet: "submit_plan: Save the approved plan as ordered tasks for the team",
    promptGuidelines: ["Call submit_plan only after the user approves the plan.", "A saved plan ends your turn, so say everything the user needs before you call submit_plan.",
      "To change a saved plan, submit it again with the same name."],
    parameters: Plan,
    terminate: true,
    execute: async (_, input, signal) => {
      const plan = input as Plan;
      const errors = planErrors(plan, team);
      if (errors.length) throw new Error(`Plan refused:\n${errors.map(error => `- ${error}`).join("\n")}`);
      signal?.throwIfAborted();
      const dir = resolve(cwd, ".otto-plans");
      await mkdir(dir, { recursive: true });
      await writeFile(resolve(dir, `${plan.name}.json`), `${JSON.stringify(plan, null, 2)}\n`, "utf8");
      await writeFile(resolve(dir, `${plan.name}.md`), planMarkdown(plan), "utf8");
      const count = plan.tasks.length;
      const agents = [...new Set(plan.tasks.map(task => task.agent))].join(", ");
      return { content: [{ type: "text", text: `Saved .otto-plans/${plan.name}.md and .json: ${count} task${count === 1 ? "" : "s"} for ${agents}.` }] };
    },
  };
}
