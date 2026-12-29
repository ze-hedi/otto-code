import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { AgentSettings } from "../../agent_loop/agent.js";

const codingTools = ["read", "write", "edit", "bash"] as const;
type CodingTool = typeof codingTools[number];

export interface CliAgentConfig {
  model: string;
  systemPrompt: string;
  maxTokens: number;
  contextWindow?: number;
  generation?: AgentSettings["generation"];
  skills?: string[];
  builtInTools: CodingTool[];
}

export function agentPathFromArgs(args: string[]): string | undefined {
  let path: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== "--agent" || path !== undefined || !args[i + 1] || args[i + 1].startsWith("--")) {
      throw new Error("Usage: otto [--agent <file>.json]");
    }
    path = args[++i];
  }
  return path;
}

export function loadAgentConfig(path: string): CliAgentConfig {
  const file = resolve(path);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Cannot load agent config ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Agent config must be a JSON object");
  const config = raw as Record<string, unknown>;
  const allowed = new Set(["model", "systemPrompt", "maxTokens", "contextWindow", "generation", "skills", "builtInTools"]);
  for (const key of Object.keys(config)) if (!allowed.has(key)) throw new Error(`Unknown agent config field: ${key}`);
  if (typeof config.model !== "string" || !config.model.trim()) throw new Error("Agent config requires model");
  if (typeof config.systemPrompt !== "string" || !config.systemPrompt.trim()) throw new Error("Agent config requires systemPrompt");
  if (!Number.isSafeInteger(config.maxTokens) || (config.maxTokens as number) <= 0) throw new Error("Agent config requires positive maxTokens");
  if (config.contextWindow !== undefined && (!Number.isSafeInteger(config.contextWindow) || (config.contextWindow as number) <= 0)) {
    throw new Error("contextWindow must be a positive integer");
  }
  if (config.generation !== undefined && (!config.generation || typeof config.generation !== "object" || Array.isArray(config.generation))) {
    throw new Error("generation must be an object");
  }
  if (config.skills !== undefined && (!Array.isArray(config.skills) || config.skills.some(skill => typeof skill !== "string" || !skill.trim()))) {
    throw new Error("skills must be an array of folder paths");
  }
  if (config.builtInTools !== undefined && (!Array.isArray(config.builtInTools) || config.builtInTools.some(tool => !codingTools.includes(tool)))) {
    throw new Error(`builtInTools must contain only ${codingTools.join(", ")}`);
  }
  return {
    model: config.model,
    systemPrompt: config.systemPrompt,
    maxTokens: config.maxTokens as number,
    contextWindow: config.contextWindow as number | undefined,
    generation: config.generation as AgentSettings["generation"],
    skills: (config.skills as string[] | undefined)?.map(skill => resolve(dirname(file), skill)),
    builtInTools: (config.builtInTools as CodingTool[] | undefined) ?? [...codingTools],
  };
}
