import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Type, type Static } from "@sinclair/typebox";
import type { ToolInput } from "../../agent_loop/models/model.js";

/** Each one is its own builtInTools name, so a card picks which parts of the dashboard its agent sees. */
export const dashboardTools = ["scratchpad_read", "scratchpad_edit", "requirements_read", "requirements_write", "plan_read", "plan_edit"] as const;

/** The team's shared board: every agent's scratchpad, the requirements pages and the plan's goals. */
export function dashboardDir(cwd: string): string {
  return join(cwd, ".meri-code", "dashboard");
}

export interface Note { id: string; text: string; updatedAt: string }
export interface Scratchpad { entries: Note[] }
export interface PageInfo { slug: string; title: string; description: string; updatedAt: string; updatedBy: string }
export interface Summary { overview: string; pages: PageInfo[] }
export interface Page { slug: string; title: string; content: string; updatedAt: string; updatedBy: string }
export const goalStatuses = ["todo", "working", "done", "blocked"] as const;
export type GoalStatus = typeof goalStatuses[number];
export interface Goal { id: string; title: string; status: GoalStatus; owner?: string; notes?: string; updatedAt: string; updatedBy: string }
export interface Goals { goals: Goal[] }

function readJson<T>(path: string, empty: T): T {
  if (!existsSync(path)) return empty;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch (error) {
    throw new Error(`Cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

// Written to a temporary file first, so a crash never leaves half a JSON file.
function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.tmp`, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(`${path}.tmp`, path);
}

/** G1, G2…: one more than the highest id in use. */
function nextId(prefix: string, items: { id: string }[]): string {
  const numbers = items.map(item => Number(item.id.slice(prefix.length))).filter(Number.isSafeInteger);
  return `${prefix}${Math.max(0, ...numbers) + 1}`;
}

function find<T extends { id: string }>(items: T[], id: string, what: string): T {
  const item = items.find(other => other.id === id);
  if (!item) throw new Error(`No ${what} has id ${id}; the ids are ${items.map(other => other.id).join(", ") || "none yet"}`);
  return item;
}

const text = (description: string) => Type.String({ minLength: 1, description });
const result = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

const ScratchpadEdit = Type.Object({
  add: Type.Optional(Type.Array(text("A new note"), { description: "Notes to add" })),
  update: Type.Optional(Type.Array(Type.Object({ id: text("Id of one of your notes, e.g. N1"), text: text("Its new text") }), { description: "Notes to rewrite" })),
  remove: Type.Optional(Type.Array(text("Id of one of your notes"), { description: "Notes to delete" })),
});

const RequirementsRead = Type.Object({
  page: Type.Optional(Type.String({ pattern: "^[a-z0-9][a-z0-9-]*$", description: "A page's slug from the summary; leave it out to read the summary" })),
});

const RequirementsWrite = Type.Object({
  page: Type.String({ pattern: "^[a-z0-9][a-z0-9-]*$", description: "kebab-case slug of the page, or summary for the overview" }),
  title: Type.Optional(text("The page's title; required for a new page")),
  description: Type.Optional(text("One line for the summary: what the page covers; required for a new page")),
  content: text("The whole text of the page, or of the overview; it replaces what was there"),
});

const Status = Type.Union(goalStatuses.map(status => Type.Literal(status)), { description: "todo, working, done or blocked" });
const PlanEdit = Type.Object({
  add: Type.Optional(Type.Array(Type.Object({
    title: text("The goal, in one line"),
    owner: Type.Optional(text("The agent responsible for it")),
    notes: Type.Optional(text("Details, links to requirements pages")),
    status: Type.Optional(Status),
  }, { additionalProperties: false }), { description: "New goals; they start as todo" })),
  update: Type.Optional(Type.Array(Type.Object({
    id: text("The goal's id, e.g. G1"),
    title: Type.Optional(text("Its new title")),
    owner: Type.Optional(text("Its new owner")),
    notes: Type.Optional(text("Its new notes")),
    status: Type.Optional(Status),
  }, { additionalProperties: false }), { description: "Goals to change; fields left out stay as they are" })),
  remove: Type.Optional(Type.Array(text("A goal's id"), { description: "Goals to delete" })),
});

/** The dashboard tools for one agent; all of them read and write dashboardDir(cwd). Pick the ones an agent gets by name. */
export function createDashboardTools(cwd: string, agent: string): ToolInput[] {
  const dir = dashboardDir(cwd);
  const scratchpadDir = join(dir, "scratchpad");
  const scratchpadPath = (name: string) => join(scratchpadDir, `${name}.json`);
  const summaryPath = join(dir, "requirements", "summary.json");
  const pagePath = (slug: string) => join(dir, "requirements", "pages", `${slug}.json`);
  const planPath = join(dir, "plan.json");

  const notesText = (entries: Note[]) => entries.map(note => `${note.id}: ${note.text}`).join("\n") || "(empty)";
  const planText = (goals: Goal[]) => goals.length === 0 ? "No goals yet." : goals.map(goal => [
    `${goal.id} [${goal.status}] ${goal.title}${goal.owner ? ` · owner ${goal.owner}` : ""} · updated by ${goal.updatedBy}`,
    ...goal.notes ? [`   ${goal.notes}`] : [],
  ].join("\n")).join("\n");

  // Every edit reads, changes and writes its file without an await in between, so the agents' edits never interleave.
  return [{
    name: "scratchpad_read", label: "Read scratchpads",
    description: "Read every agent's scratchpad: the notes each agent keeps across sessions. Yours comes first.",
    promptSnippet: "scratchpad_read: Read your notes and the other agents' notes",
    parameters: Type.Object({}),
    execute: async () => {
      const others = existsSync(scratchpadDir)
        ? readdirSync(scratchpadDir).filter(file => file.endsWith(".json")).map(file => file.slice(0, -".json".length)).filter(name => name !== agent).sort()
        : [];
      const section = (name: string, label: string) => `## ${label}\n${notesText(readJson<Scratchpad>(scratchpadPath(name), { entries: [] }).entries)}`;
      return result([section(agent, `${agent} (yours)`), ...others.map(name => section(name, name))].join("\n\n"));
    },
  }, {
    name: "scratchpad_edit", label: "Edit scratchpad",
    description: "Add, rewrite or delete notes in your own scratchpad. It persists across sessions and the other agents can read it. Returns your notes.",
    promptSnippet: "scratchpad_edit: Add, rewrite or delete your notes",
    promptGuidelines: ["Keep notes short: findings, decisions, where you left off."],
    parameters: ScratchpadEdit,
    execute: async (_, input) => {
      const edit = input as Static<typeof ScratchpadEdit>;
      const pad = readJson<Scratchpad>(scratchpadPath(agent), { entries: [] });
      const updatedAt = new Date().toISOString();
      for (const { id, text } of edit.update ?? []) Object.assign(find(pad.entries, id, "note"), { text, updatedAt });
      for (const id of edit.remove ?? []) pad.entries.splice(pad.entries.indexOf(find(pad.entries, id, "note")), 1);
      for (const text of edit.add ?? []) pad.entries.push({ id: nextId("N", pad.entries), text, updatedAt });
      writeJson(scratchpadPath(agent), pad);
      return result(`Your scratchpad:\n${notesText(pad.entries)}`);
    },
  }, {
    name: "requirements_read", label: "Read requirements",
    description: "Read the requirements. Without a page: the summary, with the overview and the list of pages. With a page: that page.",
    promptSnippet: "requirements_read: Read the requirements summary, or one of its pages",
    promptGuidelines: ["Read the summary first; it lists the pages and what each covers."],
    parameters: RequirementsRead,
    execute: async (_, input) => {
      const { page } = input as Static<typeof RequirementsRead>;
      const summary = readJson<Summary>(summaryPath, { overview: "", pages: [] });
      if (page && page !== "summary") {
        if (!summary.pages.some(info => info.slug === page)) {
          throw new Error(`No requirements page ${page}; the pages are ${summary.pages.map(info => info.slug).join(", ") || "none yet"}`);
        }
        const { title, content } = readJson<Page>(pagePath(page), { slug: page, title: page, content: "", updatedAt: "", updatedBy: "" });
        return result(`# ${title}\n\n${content}`);
      }
      const pages = summary.pages.map(info => `- ${info.slug}: ${info.title} · ${info.description} (updated by ${info.updatedBy})`);
      return result(["# Requirements", "", summary.overview || "(no overview yet)", "", "## Pages", ...pages.length ? pages : ["(none yet)"]].join("\n"));
    },
  }, {
    name: "requirements_write", label: "Write requirements",
    description: "Create or replace a requirements page and list it in the summary; page summary replaces the overview instead.",
    promptSnippet: "requirements_write: Write a requirements page or the overview",
    promptGuidelines: ["Keep one topic per page, and keep the overview short: the summary is what every agent reads first."],
    parameters: RequirementsWrite,
    execute: async (_, input) => {
      const { page, title, description, content } = input as Static<typeof RequirementsWrite>;
      const summary = readJson<Summary>(summaryPath, { overview: "", pages: [] });
      if (page === "summary") {
        writeJson(summaryPath, { ...summary, overview: content });
        return result("Saved the requirements overview.");
      }
      const updatedAt = new Date().toISOString();
      const existing = summary.pages.find(info => info.slug === page);
      if (!existing && (!title || !description)) throw new Error(`${page} is a new page: give it a title and a description`);
      const info: PageInfo = { slug: page, title: title ?? existing!.title, description: description ?? existing!.description, updatedAt, updatedBy: agent };
      writeJson(pagePath(page), { slug: page, title: info.title, content, updatedAt, updatedBy: agent } satisfies Page);
      writeJson(summaryPath, { ...summary, pages: existing ? summary.pages.map(other => other === existing ? info : other) : [...summary.pages, info] });
      return result(`${existing ? "Updated" : "Created"} requirements page ${page}.`);
    },
  }, {
    name: "plan_read", label: "Read plan",
    description: "Read the plan: every goal with its id, status (todo, working, done or blocked), owner and notes.",
    promptSnippet: "plan_read: Read the plan's goals and their status",
    parameters: Type.Object({}),
    execute: async () => result(planText(readJson<Goals>(planPath, { goals: [] }).goals)),
  }, {
    name: "plan_edit", label: "Edit plan",
    description: "Add, change or delete the plan's goals by id. Returns the whole plan.",
    promptSnippet: "plan_edit: Add, change or delete goals, and set their status",
    promptGuidelines: ["Set a goal to working when you start it and to done when you finish it; blocked, with the reason in its notes, when you can't go on."],
    parameters: PlanEdit,
    execute: async (_, input) => {
      const edit = input as Static<typeof PlanEdit>;
      const plan = readJson<Goals>(planPath, { goals: [] });
      const stamp = { updatedAt: new Date().toISOString(), updatedBy: agent };
      for (const { id, ...fields } of edit.update ?? []) Object.assign(find(plan.goals, id, "goal"), fields, stamp);
      for (const id of edit.remove ?? []) plan.goals.splice(plan.goals.indexOf(find(plan.goals, id, "goal")), 1);
      for (const goal of edit.add ?? []) plan.goals.push({ status: "todo", ...goal, id: nextId("G", plan.goals), ...stamp });
      writeJson(planPath, plan);
      return result(planText(plan.goals));
    },
  }];
}
