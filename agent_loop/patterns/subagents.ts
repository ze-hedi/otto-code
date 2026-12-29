import { resolve } from "node:path";
import { Type } from "@sinclair/typebox";
import type { ToolInput } from "../models/model.js";
import { toolSystemPrompt } from "../models/model.js";
import type { GenerationSettings } from "../utils/configs.js";
import type { AgentEvent } from "../utils/runtime.js";
import { createCodingTools } from "../utils/tools.js";

export interface SubagentConfig {
  name: string;
  description: string;
  guidelines?: string[];
  model: string;
  systemPrompt: string;
  reasoningEffort?: GenerationSettings["reasoningEffort"];
  maxTokens: number;
  playground: string;
  builtInTools?: ("read" | "write" | "edit" | "bash")[];
  tools?: ToolInput[];
  skills?: string[];
}

/** A child event carried by the parent tool's update channel, never sent to the model. */
export interface SubagentUpdate {
  type: "subagent_event";
  event: AgentEvent;
}

/** Complete child run, including failed and cancelled runs. Raw provider chunks are excluded. */
export interface SubagentSession {
  model: string;
  system_prompt: string;
  max_tokens: number;
  playground: string;
  reasoning_effort?: GenerationSettings["reasoningEffort"];
  task: string;
  status: "completed" | "failed" | "aborted";
  error?: string;
  events: AgentEvent[];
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
export function createSubagentTools(configs: SubagentConfig[], onSession?: (name: string, toolCallId: string, session: SubagentSession) => void): ToolInput[] {
  const names = new Set<string>();
  return configs.map(config => {
    if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(config.name)) throw new Error(`Invalid subagent name: ${config.name}`);
    if (names.has(config.name)) throw new Error(`Duplicate subagent: ${config.name}`);
    names.add(config.name);
    if (!config.description?.trim() || !config.model?.trim() || !config.systemPrompt?.trim() || !config.playground?.trim()) {
      throw new Error(`Subagent ${config.name} requires description, model, systemPrompt, and playground`);
    }
    if (!Number.isSafeInteger(config.maxTokens) || config.maxTokens <= 0) throw new Error(`Subagent ${config.name} requires positive maxTokens`);
    if (config.guidelines?.some(guideline => !guideline.trim())) throw new Error(`Subagent ${config.name} has an empty guideline`);
    const playground = resolve(config.playground);
    const builtIn = createCodingTools(playground).filter(tool => config.builtInTools?.includes(tool.name as "read" | "write" | "edit" | "bash"));
    const childTools = [...builtIn, ...(config.tools ?? [])];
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
        const childAgent = new Agent({
          model: config.model, maxTokens: config.maxTokens, systemPrompt: config.systemPrompt,
          generation: config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : undefined,
          skills: config.skills, tools: childTools,
        });
        const child = new AgentRuntime(childAgent);
        const session: SubagentSession | undefined = onSession && {
          model: config.model, system_prompt: toolSystemPrompt(childAgent.systemPrompt, childTools),
          max_tokens: config.maxTokens, playground, reasoning_effort: config.reasoningEffort,
          task: (params as { task: string }).task,
          status: "failed", events: [],
        };
        try {
          await child.chat((params as { task: string }).task, event => {
            if (session && event.type !== "provider_event") {
              const previous = session.events.at(-1);
              if ((event.type === "text" || event.type === "thinking") && previous?.type === event.type) {
                previous.text += event.text;
              } else {
                session.events.push(event.type === "text" || event.type === "thinking"
                  ? { type: event.type, text: event.text } : event);
              }
            }
            if (onUpdate && ["agent_start", "thinking", "text", "tool_call", "tool_execution_start", "tool_execution_update", "tool_result", "compaction", "compaction_error"].includes(event.type)) {
              onUpdate({ content: [], details: { type: "subagent_event", event } satisfies SubagentUpdate });
            }
          }, signal);
          const messages = await child.getMessages();
          const last = messages.filter(message => message.role === "assistant").at(-1);
          const answer = last?.role === "assistant" ? last.content
            .filter(block => block.type === "text").map(block => block.text).join("").trim() : "";
          if (!answer) throw new Error(`Subagent ${config.name} returned no final answer`);
          if (session) session.status = "completed";
          return { content: [{ type: "text" as const, text: answer }] };
        } catch (error) {
          if (session) {
            session.status = signal?.aborted ? "aborted" : "failed";
            session.error = error instanceof Error ? error.message : String(error);
          }
          throw error;
        } finally {
          try { if (session) onSession?.(config.name, toolCallId, session); }
          finally { child.closeSession(); }
        }
      },
    } satisfies ToolInput;
  });
}
