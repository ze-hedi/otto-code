import React from "react";
import { Box, Text } from "ink";
import { Markdown } from "./markdown.js";
import type { Plan } from "./plan-tool.js";

type PlanTask = Plan["tasks"][number];

const LABEL_WIDTH = 11;
// No red or yellow: they mean errors and risks here.
const PALETTE = ["cyan", "magenta", "blue", "green", "cyanBright", "magentaBright", "blueBright", "greenBright"];

const text = (value: unknown) => typeof value === "string" ? value : "";
const texts = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "") : [];

/** A submit_plan call's arguments as a plan. Missing fields are left empty, so a refused or partial plan still shows. */
export function readPlan(args: unknown): Plan | undefined {
  if (!args || typeof args !== "object" || !Array.isArray((args as { tasks?: unknown }).tasks)) return undefined;
  const plan = args as Record<string, unknown>;
  const tasks = (plan.tasks as unknown[]).filter((task): task is Record<string, unknown> => !!task && typeof task === "object");
  return {
    name: text(plan.name), goal: text(plan.goal), assumptions: texts(plan.assumptions),
    architecture_impact: text(plan.architecture_impact), risks: texts(plan.risks),
    tasks: tasks.map(task => ({
      id: text(task.id), title: text(task.title), agent: text(task.agent), depends_on: texts(task.depends_on),
      goal: text(task.goal), context: text(task.context), limits: text(task.limits), done_when: texts(task.done_when),
    })),
  };
}

/** One color per agent, in the order the agents first appear, so each agent's tasks read as a group. */
export function agentColors(plan: Plan): Map<string, string> {
  const colors = new Map<string, string>();
  for (const task of plan.tasks) if (!colors.has(task.agent)) colors.set(task.agent, PALETTE[colors.size % PALETTE.length]);
  return colors;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <Box>
    <Box width={LABEL_WIDTH} flexShrink={0}><Text color="gray">{label}</Text></Box>
    <Box flexDirection="column" flexGrow={1} flexShrink={1}>{children}</Box>
  </Box>;
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <Box flexDirection="column" marginTop={1}>
    <Text bold>{title}</Text>
    <Box flexDirection="column" paddingLeft={2}>{children}</Box>
  </Box>;
}

function Bullets({ items, mark, color }: { items: string[]; mark: string; color: string }) {
  return <>{items.map((item, index) => <Box key={index}>
    <Box width={2} flexShrink={0}><Text color={color}>{mark}</Text></Box>
    <Box flexDirection="column" flexGrow={1} flexShrink={1}><Markdown>{item}</Markdown></Box>
  </Box>)}</>;
}

/** id, title, what it waits for, and its agent; the title is cut to one line unless wrap. */
function TaskLine({ task, idWidth, color, wrap = false }: { task: PlanTask; idWidth: number; color: string; wrap?: boolean }) {
  return <Box>
    <Box width={idWidth} flexShrink={0}><Text color={color} bold>{task.id}</Text></Box>
    <Box flexGrow={1} flexShrink={1}><Text wrap={wrap ? "wrap" : "truncate-end"}>{task.title}</Text></Box>
    {task.depends_on.length > 0 && <Box flexShrink={0} marginLeft={2}><Text color="gray">← {task.depends_on.join(", ")}</Text></Box>}
    <Box flexShrink={0} marginLeft={2}><Text color={color}>{task.agent}</Text></Box>
  </Box>;
}

function TaskCard({ task, idWidth, color }: { task: PlanTask; idWidth: number; color: string }) {
  return <Box flexDirection="column" marginTop={1} paddingLeft={1}
    borderStyle="bold" borderColor={color} borderTop={false} borderRight={false} borderBottom={false}>
    <TaskLine task={task} idWidth={idWidth} color={color} wrap />
    <Box flexDirection="column" paddingLeft={idWidth}>
      {task.goal && <Field label="Goal"><Markdown>{task.goal}</Markdown></Field>}
      {task.context && <Field label="Context"><Markdown>{task.context}</Markdown></Field>}
      {task.limits && <Field label="Limits"><Markdown>{task.limits}</Markdown></Field>}
      {task.done_when.length > 0 && <Field label="Done when"><Bullets items={task.done_when} mark="☐" color="green" /></Field>}
    </Box>
  </Box>;
}

/** A submit_plan call as a card: the goal and the task list, and with expanded, everything an agent will read. */
export function PlanView({ plan, expanded }: { plan: Plan; expanded: boolean }) {
  const colors = agentColors(plan);
  const idWidth = Math.max(2, ...plan.tasks.map(task => task.id.length)) + 2;
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return <Box flexDirection="column" borderStyle="round" borderColor="cyan" paddingX={1}>
    <Box>
      <Box flexGrow={1} flexShrink={1}><Text wrap="truncate-end"><Text color="cyan" bold>◆ PLAN</Text> <Text bold>{plan.name || "(unnamed)"}</Text></Text></Box>
      <Box flexShrink={0} marginLeft={2}><Text color="gray">{count(plan.tasks.length, "task")} · {count(colors.size, "agent")}</Text></Box>
    </Box>
    {plan.goal && <Markdown>{plan.goal}</Markdown>}
    {expanded && plan.assumptions.length > 0 && <Section title="Assumptions"><Bullets items={plan.assumptions} mark="•" color="gray" /></Section>}
    {expanded && plan.architecture_impact && <Section title="Architecture impact"><Markdown>{plan.architecture_impact}</Markdown></Section>}
    {expanded && plan.risks.length > 0 && <Section title="Risks"><Bullets items={plan.risks} mark="▲" color="yellow" /></Section>}
    {expanded
      ? plan.tasks.map((task, index) => <TaskCard key={index} task={task} idWidth={idWidth} color={colors.get(task.agent) ?? "white"} />)
      : <Box flexDirection="column" marginTop={1}>
          {plan.tasks.map((task, index) => <TaskLine key={index} task={task} idWidth={idWidth} color={colors.get(task.agent) ?? "white"} />)}
          <Text color="gray">Tab+Enter or click to show the assumptions, risks and task details</Text>
        </Box>}
  </Box>;
}
