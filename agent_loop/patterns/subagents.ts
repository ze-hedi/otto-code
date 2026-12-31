import { resolve } from "node:path";
import { Type } from "@sinclair/typebox";
import { toolSystemPrompt, type ToolInput } from "../models/model.js";
import { loadSkills, skillSystemPrompt } from "../utils/skills.js";
import type { GenerationSettings } from "../utils/configs.js";
import type { GuardrailSettings } from "../utils/guardrails.js";
import type { AgentEvent } from "../utils/runtime.js";
import { Storage, type SubagentStorage } from "../utils/storage.js";
import type { SubagentReport } from "../utils/stats.js";
import { createCodingTools } from "../utils/tools.js";
import { FileLocks } from "../utils/file-locks.js";

export interface SubagentConfig {
  name: string;
  description: string;
  guidelines?: string[];
  model: string;
  systemPrompt: string;
  reasoningEffort?: GenerationSettings["reasoningEffort"];
  maxTokens?: number;
  /** Model token limit; enables the child's context percentage and auto compaction. */
  contextWindow?: number;
  playground: string;
  builtInTools?: ("read" | "write" | "edit" | "bash")[];
  tools?: ToolInput[];
  skills?: string[];
  /** Checks the subagent's own tool calls, e.g. a user approval strategy. */
  guardrails?: GuardrailSettings;
}

/** A child event carried by the parent tool's update channel, never sent to the model. */
export interface SubagentUpdate {
  type: "subagent_event";
  event: AgentEvent;
}

export function subagentSystemPrompt(prompt: string, subagents: SubagentConfig[]): string {
  if (!subagents.length) return prompt;
  const entries = subagents.map(agent => [
    `- ${agent.name}: ${agent.description}`,
    ...(agent.guidelines ?? []).map(guideline => `  - ${guideline}`),
  ].join("\n"));
  return [prompt, `# Available subagents #\nCall a subagent with a self-contained task. Each call starts without conversation history.\n${entries.join("\n")}`]
    .filter(Boolean).join("\n\n");
}

/** Each tool call creates a fresh child runtime; no history is shared between calls. */
function subagentTools(config: SubagentConfig, lock?: { locks: FileLocks; owner: string }): ToolInput[] {
  const builtIn = createCodingTools(resolve(config.playground), lock).filter(tool => config.builtInTools?.includes(tool.name as "read" | "write" | "edit" | "bash"));
  return [...builtIn, ...(config.tools ?? [])];
}

/** The prompt a subagent's model receives, matching what its child Agent assembles. */
export function subagentAssembledSystemPrompt(config: SubagentConfig): string {
  return toolSystemPrompt(skillSystemPrompt(config.systemPrompt, loadSkills(config.skills)), subagentTools(config));
}

/** Subagents share the parent's locks, so two running at once cannot edit the same file. */
export function createSubagentTools(configs: SubagentConfig[], sessionStorage?: (toolCallId: string) => SubagentStorage | undefined,
  { locks, owner: parent } = { locks: new FileLocks(), owner: "main" }): ToolInput[] {
  const names = new Set<string>();
  return configs.map(config => {
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(config.name)) throw new Error(`Invalid subagent name: ${config.name}`);
    if (names.has(config.name)) throw new Error(`Duplicate subagent: ${config.name}`);
    names.add(config.name);
    if (!config.description?.trim() || !config.model?.trim() || !config.systemPrompt?.trim() || !config.playground?.trim()) {
      throw new Error(`Subagent ${config.name} requires description, model, systemPrompt, and playground`);
    }
    if (config.maxTokens !== undefined && (!Number.isSafeInteger(config.maxTokens) || config.maxTokens <= 0)) throw new Error(`Subagent ${config.name} requires positive maxTokens`);
    if (config.guidelines?.some(guideline => !guideline.trim())) throw new Error(`Subagent ${config.name} has an empty guideline`);
    const childTools = subagentTools(config);
    if (new Set(childTools.map(tool => tool.name)).size !== childTools.length) throw new Error(`Subagent ${config.name} has duplicate tools`);
    return {
      name: config.name,
      label: config.name.replace(/_/g, " "),
      description: config.description,
      promptInTools: false,
      executionMode: "parallel",
      parameters: Type.Object({ task: Type.String({ minLength: 1, description: "Complete instructions and context for the subagent" }) }),
      async execute(toolCallId, params, signal, onUpdate) {
        signal?.throwIfAborted();
        const { Agent } = await import("../agent.js");
        const { AgentRuntime } = await import("../utils/runtime.js");
        const storage = sessionStorage?.(toolCallId) ?? { storage: Storage.None as const };
        // One owner per call: the same subagent may run twice in parallel.
        const owner = `${parent}/${config.name}#${toolCallId}`;
        const childAgent = new Agent({
          model: config.model, maxTokens: config.maxTokens, contextWindow: config.contextWindow, systemPrompt: config.systemPrompt,
          generation: config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : undefined,
          skills: config.skills, tools: subagentTools(config, { locks, owner }), guardrails: config.guardrails,
          ...storage,
        });
        const child = new AgentRuntime(childAgent);
        try {
          await child.chat((params as { task: string }).task, event => {
            if (onUpdate && ["agent_start", "thinking", "text", "tool_call", "tool_execution_start", "tool_execution_update", "tool_result", "compaction", "compaction_error", "retry"].includes(event.type)) {
              onUpdate({ content: [], details: { type: "subagent_event", event } satisfies SubagentUpdate });
            }
          }, signal);
          const messages = await child.getMessages();
          const last = messages.filter(message => message.role === "assistant").at(-1);
          const answer = last?.role === "assistant" ? last.content
            .filter(block => block.type === "text").map(block => block.text).join("").trim() : "";
          if (!answer) throw new Error(`Subagent ${config.name} returned no final answer`);
          const details: SubagentReport = { type: "subagent_stats", stats: child.getSessionStats(), context: child.getContextWindow() };
          return { content: [{ type: "text" as const, text: answer }], details };
        } finally {
          locks.releaseAll(owner);
          child.closeSession();
          await childAgent.flushed();
        }
      },
    } satisfies ToolInput;
  });
}
