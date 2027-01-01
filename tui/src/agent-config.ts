import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import type { AgentSettings } from "../../agent_loop/agent.js";
import type { SubagentConfig } from "../../agent_loop/patterns/subagents.js";
import type { McpProcessServer } from "../../agent_loop/utils/mcp.js";
import { dashboardTools } from "./dashboard-tool.js";

const codingTools = ["read", "write", "edit", "bash"] as const;
type CodingTool = typeof codingTools[number];
/** The main agent may also have ask_user, which needs the user, and the dashboard tools, which need its name. */
const agentTools = [...codingTools, "ask_user", ...dashboardTools] as const;
export type AgentTool = typeof agentTools[number];

/** ask: tools that wait for approval. allowBash/denyBash: command prefixes that skip approval or are refused. */
export interface Permissions { ask: string[]; allowBash: string[]; denyBash: string[] }

function stringList(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || !item.trim())) {
    throw new Error(`${label} must be an array of non-empty strings`);
  }
  return value as string[];
}

function parsePermissions(value: unknown, legacyAsk: unknown): Permissions {
  if (value !== undefined && legacyAsk !== undefined) throw new Error("Use permissions.ask instead of requireApproval");
  if (value === undefined) return { ask: stringList(legacyAsk, "requireApproval"), allowBash: [], denyBash: [] };
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("permissions must be an object");
  const item = value as Record<string, unknown>;
  for (const key of Object.keys(item)) if (!["ask", "allowBash", "denyBash"].includes(key)) throw new Error(`Unknown permissions field: ${key}`);
  return {
    ask: stringList(item.ask, "permissions.ask"),
    allowBash: stringList(item.allowBash, "permissions.allowBash"),
    denyBash: stringList(item.denyBash, "permissions.denyBash"),
  };
}

export type McpServers = Record<string, McpProcessServer>;

/**
 * mcpServers: { "<name>": { command, args?, cwd?, env?, callTimeoutMs? } }; each server's tools become <name>__<tool>.
 * meri-code starts every server itself and stops it on exit, so an agent needs nothing already running. cwd is relative to the card.
 */
function parseMcpServers(value: unknown, label: string, file: string): McpServers | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, entry]) => {
    const server = `${label}.${name}`;
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(name)) throw new Error(`${label} has an invalid server name: ${name}`);
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`${server} must be an object`);
    const item = entry as Record<string, unknown>;
    if ("url" in item) throw new Error(`${server}.url: meri-code starts its MCP servers itself; give the command that runs it instead`);
    for (const key of Object.keys(item)) if (!["command", "args", "cwd", "env", "callTimeoutMs"].includes(key)) throw new Error(`Unknown ${server} field: ${key}`);
    if (typeof item.command !== "string" || !item.command.trim()) throw new Error(`${server}.command must be the program that runs the server`);
    if (item.cwd !== undefined && (typeof item.cwd !== "string" || !item.cwd.trim())) throw new Error(`${server}.cwd must be a folder`);
    const env = item.env as Record<string, unknown> | undefined;
    if (env !== undefined && (!env || typeof env !== "object" || Array.isArray(env) || Object.values(env).some(value => typeof value !== "string"))) {
      throw new Error(`${server}.env must map variable names to strings`);
    }
    if (item.callTimeoutMs !== undefined && (!Number.isSafeInteger(item.callTimeoutMs) || (item.callTimeoutMs as number) <= 0)) {
      throw new Error(`${server}.callTimeoutMs must be a positive integer`);
    }
    return [name, {
      command: item.command,
      ...(item.args !== undefined && { args: stringList(item.args, `${server}.args`) }),
      ...(item.cwd !== undefined && { cwd: resolve(dirname(file), item.cwd as string) }),
      ...(env && { env: env as Record<string, string> }),
      ...(item.callTimeoutMs !== undefined && { callTimeoutMs: item.callTimeoutMs as number }),
    }];
  }));
}

export interface CliAgentConfig {
  model: string;
  systemPrompt: string;
  /** The agent's card for the other agents: what it does and cannot do, and what a task for it must contain. */
  description?: string;
  guidelines?: string[];
  maxTokens?: number;
  contextWindow?: number;
  generation?: AgentSettings["generation"];
  skills?: string[];
  builtInTools: AgentTool[];
  permissions: Permissions;
  mcpServers?: McpServers;
  subagents?: CliSubagentConfig[];
}

/** A subagent with its own permissions and MCP servers for the tool calls it makes. */
export type CliSubagentConfig = SubagentConfig & { permissions?: Permissions; mcpServers?: McpServers };

function parseSubagents(value: unknown, file: string): CliSubagentConfig[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("subagents must be an array");
  return value.map((entry, index) => {
    const label = `subagents[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new Error(`${label} must be an object`);
    const item = entry as Record<string, unknown>;
    const allowed = new Set(["name", "description", "guidelines", "model", "systemPrompt", "reasoningEffort", "maxTokens", "contextWindow", "playground", "builtInTools", "skills", "permissions", "mcpServers"]);
    for (const key of Object.keys(item)) if (!allowed.has(key)) throw new Error(`Unknown ${label} field: ${key}`);
    for (const key of ["name", "description", "model", "systemPrompt", "playground"] as const) {
      if (typeof item[key] !== "string" || !item[key].trim()) throw new Error(`${label} requires ${key}`);
    }
    if (item.maxTokens !== undefined && (!Number.isSafeInteger(item.maxTokens) || (item.maxTokens as number) <= 0)) throw new Error(`${label} requires positive maxTokens`);
    if (item.contextWindow !== undefined && (!Number.isSafeInteger(item.contextWindow) || (item.contextWindow as number) <= 0)) {
      throw new Error(`${label}.contextWindow must be a positive integer`);
    }
    if (item.guidelines !== undefined && (!Array.isArray(item.guidelines) || item.guidelines.some(guideline => typeof guideline !== "string" || !guideline.trim()))) {
      throw new Error(`${label}.guidelines must be an array of non-empty strings`);
    }
    if (item.skills !== undefined && (!Array.isArray(item.skills) || item.skills.some(skill => typeof skill !== "string" || !skill.trim()))) {
      throw new Error(`${label}.skills must be an array of folder paths`);
    }
    if (item.builtInTools !== undefined && (!Array.isArray(item.builtInTools) || item.builtInTools.some(tool => !codingTools.includes(tool)))) {
      throw new Error(`${label}.builtInTools must contain only ${codingTools.join(", ")}`);
    }
    const efforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
    if (item.reasoningEffort !== undefined && !efforts.includes(item.reasoningEffort as string)) {
      throw new Error(`${label}.reasoningEffort is invalid`);
    }
    const permissions = item.permissions === undefined ? undefined : parsePermissions(item.permissions, undefined);
    const mcpServers = parseMcpServers(item.mcpServers, `${label}.mcpServers`, file);
    const unknown = permissions?.ask.find(tool => !(item.builtInTools as string[] | undefined)?.includes(tool));
    if (unknown) throw new Error(`${label}.permissions.ask lists ${unknown}, which is not one of its builtInTools`);
    return {
      name: item.name as string,
      description: item.description as string,
      guidelines: item.guidelines as string[] | undefined,
      model: item.model as string,
      systemPrompt: item.systemPrompt as string,
      reasoningEffort: item.reasoningEffort as SubagentConfig["reasoningEffort"],
      maxTokens: item.maxTokens as number,
      ...(item.contextWindow !== undefined && { contextWindow: item.contextWindow as number }),
      playground: (item.playground as string).includes("{{REPO}}") ? item.playground as string : resolve(dirname(file), item.playground as string),
      builtInTools: item.builtInTools as CodingTool[] | undefined,
      skills: (item.skills as string[] | undefined)?.map(skill => resolve(dirname(file), skill)),
      ...(permissions && { permissions }),
      ...(mcpServers && { mcpServers }),
    };
  });
}

/** Fills {{REPO}} in the prompts and subagent playgrounds with the folder meri-code was started in. */
export function withRepo(config: CliAgentConfig, repo: string): CliAgentConfig {
  const fill = (text: string) => text.replaceAll("{{REPO}}", repo);
  return { ...config, systemPrompt: fill(config.systemPrompt),
    subagents: config.subagents?.map(subagent => ({ ...subagent, systemPrompt: fill(subagent.systemPrompt), playground: fill(subagent.playground) })) };
}

export interface TeamMember { name: string; config: CliAgentConfig }

/** One card per agent, laid out like the subagent list: name, description, tools, then guidelines. */
export function teamPrompt(team: TeamMember[]): string {
  if (!team.length) return "(no other agents are loaded)";
  return team.map(({ name, config }) => {
    const tools = [...config.builtInTools, ...Object.keys(config.mcpServers ?? {}).map(server => `${server} (MCP)`)];
    const subagents = config.subagents?.map(subagent => subagent.name) ?? [];
    return [
      `- ${name}: ${config.description ?? "(no description)"} Tools: ${tools.join(", ") || "none"}.${subagents.length ? ` Subagents: ${subagents.join(", ")}.` : ""}`,
      ...(config.guidelines ?? []).map(guideline => `  - ${guideline}`),
    ].join("\n");
  }).join("\n");
}

/** Fills {{AGENTS}} in the main prompt with the cards of the other agents loaded beside this one. */
export function withTeam(config: CliAgentConfig, team: TeamMember[]): CliAgentConfig {
  return config.systemPrompt.includes("{{AGENTS}}") ? { ...config, systemPrompt: config.systemPrompt.replaceAll("{{AGENTS}}", teamPrompt(team)) } : config;
}

/** The name meri-code shows for an agent config: its file name without .json. */
export function agentName(path: string): string {
  return basename(path).replace(/\.json$/i, "");
}

/** Every agent config in dir, sorted by file name: what meri-code loads when no --agent is given. None if dir is missing. */
export function defaultAgentPaths(dir = resolve(import.meta.dirname, "../../agents-cards")): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith(".json"))
    .map(entry => entry.name).sort().map(file => resolve(dir, file));
}

// Saved sessions open from /sessions inside meri-code, so there is no --resume.
const USAGE = "Usage: meri-code [--agent <file>.json]... | meri-code --webview";

export function cliPathsFromArgs(args: string[]): { agents: string[]; webview?: true } {
  if (args.includes("--webview")) {
    if (args.length > 1) throw new Error(USAGE);
    return { agents: [], webview: true };
  }
  const agents: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--agent" || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error(USAGE);
    agents.push(args[++i]);
  }
  const names = agents.map(agentName);
  const twice = names.find((name, index) => names.indexOf(name) !== index);
  if (twice) throw new Error(`Two agent configs are named ${twice}; rename one file`);
  return { agents };
}

export function loadAgentConfig(path: string): CliAgentConfig {
  const file = resolve(path);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Cannot load agent config ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  return parseAgentConfig(raw, file);
}

/** Validate a card before loading or saving it. Resolved paths belong only in the runtime config. */
export function parseAgentConfig(raw: unknown, file: string): CliAgentConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Agent config must be a JSON object");
  const config = raw as Record<string, unknown>;
  const allowed = new Set(["model", "systemPrompt", "description", "guidelines", "maxTokens", "contextWindow", "generation", "skills", "builtInTools", "permissions", "requireApproval", "mcpServers", "subagents"]);
  for (const key of Object.keys(config)) if (!allowed.has(key)) throw new Error(`Unknown agent config field: ${key}`);
  if (typeof config.model !== "string" || !config.model.trim()) throw new Error("Agent config requires model");
  if (typeof config.systemPrompt !== "string" || !config.systemPrompt.trim()) throw new Error("Agent config requires systemPrompt");
  if (config.description !== undefined && (typeof config.description !== "string" || !config.description.trim())) {
    throw new Error("description must be a non-empty string");
  }
  const guidelines = config.guidelines === undefined ? undefined : stringList(config.guidelines, "guidelines");
  if (config.maxTokens !== undefined && (!Number.isSafeInteger(config.maxTokens) || (config.maxTokens as number) <= 0)) {
    throw new Error("maxTokens must be a positive integer");
  }
  if (config.contextWindow !== undefined && (!Number.isSafeInteger(config.contextWindow) || (config.contextWindow as number) <= 0)) {
    throw new Error("contextWindow must be a positive integer");
  }
  if (config.generation !== undefined && (!config.generation || typeof config.generation !== "object" || Array.isArray(config.generation))) {
    throw new Error("generation must be an object");
  }
  if (config.skills !== undefined && (!Array.isArray(config.skills) || config.skills.some(skill => typeof skill !== "string" || !skill.trim()))) {
    throw new Error("skills must be an array of folder paths");
  }
  if (config.builtInTools !== undefined && (!Array.isArray(config.builtInTools) || config.builtInTools.some(tool => !agentTools.includes(tool)))) {
    throw new Error(`builtInTools must contain only ${agentTools.join(", ")}`);
  }
  const permissions = parsePermissions(config.permissions, config.requireApproval);
  const mcpServers = parseMcpServers(config.mcpServers, "mcpServers", file);
  return {
    model: config.model,
    systemPrompt: config.systemPrompt,
    ...(config.description !== undefined && { description: config.description as string }),
    ...(guidelines && { guidelines }),
    maxTokens: config.maxTokens as number | undefined,
    contextWindow: config.contextWindow as number | undefined,
    generation: config.generation as AgentSettings["generation"],
    skills: (config.skills as string[] | undefined)?.map(skill => resolve(dirname(file), skill)),
    builtInTools: (config.builtInTools as AgentTool[] | undefined) ?? [...codingTools],
    permissions,
    subagents: parseSubagents(config.subagents, file),
    ...(mcpServers && { mcpServers }),
  };
}

export interface ModelOption { provider: string; name: string; context_window?: number }

/** The context window models.json lists for a "provider/name" model. */
export function modelContextWindow(options: ModelOption[], model: string): number | undefined {
  return options.find(option => `${option.provider}/${option.name}` === model)?.context_window;
}

/** Model choices for the /agents picker, read from models.json at the repo root. */
export function loadModelOptions(file = resolve(import.meta.dirname, "../../models.json")): ModelOption[] {
  const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
  if (!Array.isArray(raw) || raw.some(item => typeof item?.provider !== "string" || typeof item?.name !== "string"
    || (item.context_window !== undefined && (!Number.isSafeInteger(item.context_window) || item.context_window <= 0)))) {
    throw new Error(`${file} must be an array of { provider, name, context_window? } objects`);
  }
  return raw as ModelOption[];
}

/** Writes a new model into the agent config file; subagent is an index into its subagents. */
export function saveAgentModel(path: string, model: string, subagent?: number): void {
  const file = resolve(path);
  const config = JSON.parse(readFileSync(file, "utf8")) as { model: string; subagents?: { model: string }[] };
  if (subagent === undefined) config.model = model;
  else if (config.subagents?.[subagent]) config.subagents[subagent].model = model;
  else throw new Error(`No subagent ${subagent} in ${file}`);
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

/** Writes a reasoning effort into the agent config file; subagent is an index into its subagents. */
export function saveAgentEffort(path: string, effort: string, subagent?: number): void {
  const file = resolve(path);
  const config = JSON.parse(readFileSync(file, "utf8")) as { generation?: Record<string, unknown>; subagents?: { reasoningEffort?: string }[] };
  if (subagent === undefined) config.generation = { ...config.generation, reasoningEffort: effort };
  else if (config.subagents?.[subagent]) config.subagents[subagent].reasoningEffort = effort;
  else throw new Error(`No subagent ${subagent} in ${file}`);
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}

/** Writes an output token limit into the agent config file; 0 or undefined deletes the key so the provider default applies. */
export function saveAgentMaxTokens(path: string, maxTokens: number | undefined, subagent?: number): void {
  if (maxTokens !== undefined && (!Number.isSafeInteger(maxTokens) || maxTokens < 0)) throw new Error("maxTokens must be a non-negative integer");
  const file = resolve(path);
  const config = JSON.parse(readFileSync(file, "utf8")) as { maxTokens?: number; subagents?: { maxTokens?: number }[] };
  if (subagent === undefined) {
    if (maxTokens) config.maxTokens = maxTokens;
    else delete config.maxTokens;
  } else if (config.subagents?.[subagent]) {
    if (maxTokens) config.subagents[subagent].maxTokens = maxTokens;
    else delete config.subagents[subagent].maxTokens;
  } else throw new Error(`No subagent ${subagent} in ${file}`);
  writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, "utf8");
}
