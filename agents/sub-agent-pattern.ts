import { Type } from "typebox";
import { PiAgent } from "./pi-agent.js";
import { ToolInput, SubAgentToolConfig , PersistantSubAgentToolConfig, EventCallback } from "./pi-agent-types.js";
import { RawPiAgent } from "./raw-pi-agent.js";
import type { TSchema } from "typebox";
import {handleEvent} from "./pi-agent-utils"; 

export type { SubAgentToolConfig };



export function createPersistentSubAgentTool(config: PersistantSubAgentToolConfig, agent: PiAgent): ToolInput {
  const parameters = config.parameters ?? Type.Object({
    task: Type.String({ description: "The task and all context the sub-agent needs" }),
  });

  return {
    name: config.name,
    label: config.name.replace(/_/g, " "),
    description: config.description,
    parameters,
    promptSnippet: config.promptSnippet,
    promptGuidelines: config.promptGuidelines,
    executionMode: "sequential",
    execute: async (_toolCallId, params, signal) => {
      const entries = Object.entries(params as Record<string, unknown>);
      const task = entries.map(([k, v]) => {
        const val = Array.isArray(v) ? v.join(", ") : String(v);
        return `${k}: ${val}`;
      }).join("\n\n");

      if (signal?.aborted) return { content: [{ type: "text", text: "Aborted" }], isError: true };
      // the parent's abort must stop the sub-agent's current turn too
      const onAbort = () => { agent.abort().catch(() => {}); };
      signal?.addEventListener("abort", onAbort, { once: true });

      try {
        await agent.chat(task);

        const messages = await agent.getMessages();
        const last = messages.filter((m) => m.role === "assistant").at(-1);

        let output = "";
        if (last) {
          if (typeof last.content === "string") {
            output = last.content;
          } else if (Array.isArray(last.content)) {
            output = last.content
              .filter((b: any) => b.type === "text")
              .map((b: any) => b.text)
              .join("\n");
          }
        }

        return { content: [{ type: "text", text: output || "(no output)" }] };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { content: [{ type: "text", text: `Error: ${msg}` }], isError: true };
      } finally {
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}

// Creates a tool that spins up a fresh RawPiAgent per call — stateless, no memory between invocations.
export function createSubAgentTool(config: SubAgentToolConfig): ToolInput {
  const parameters = config.parameters ?? Type.Object({
    task: Type.String({ description: "The task and all context the sub-agent needs" }),
  });

  return {
    name: config.name,
    label: config.name.replace(/_/g, " "),
    description: config.description,
    parameters,
    promptSnippet: config.promptSnippet,
    promptGuidelines: config.promptGuidelines,
    executionMode: "parallel",
    execute: async (toolCallId, params, signal, onUpdate) => {
      let task: string;
      let tools = config.tools;
      try {
        if (config.prepare) {
          const prepared = config.prepare(params);
          task = prepared.task;
          tools = [...(config.tools ?? []), ...(prepared.tools ?? [])];
        } else {
          task = Object.entries(params as Record<string, unknown>).map(([k, v]) => {
            const val = Array.isArray(v) ? v.join(", ") : String(v);
            return `${k}: ${val}`;
          }).join("\n\n");
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { content: [{ type: "text", text: `Error: invalid sub-agent input: ${msg}` }], isError: true };
      }

      if (signal?.aborted) return { content: [{ type: "text", text: "Aborted" }], isError: true };
      const onEvent: EventCallback = (event) => onUpdate?.({
        content: [{ type: "text", text: "" }],
        details: { subagentEvent: true, event },
      });

      try {
        const output = config.run
          ? await config.run(task, toolCallId, onEvent, signal)
          : await runSubAgent({ ...config, tools }, task, toolCallId, onEvent, signal);
        return { content: [{ type: "text", text: output || "(no output)" }] };
      } catch (err) {
        if (signal?.aborted) return { content: [{ type: "text", text: "Aborted" }], isError: true };
        const msg = err instanceof Error ? err.message : String(err);
        return { content: [{ type: "text", text: `Error: subagent didn't get launched ${msg}` }], isError: true };
      }
    },
  };
}

/** Runs a volatile sub-agent in this process and returns its last answer. */
export async function runSubAgent(
  config: SubAgentToolConfig, task: string, toolCallId: string, onEvent?: EventCallback, signal?: AbortSignal,
): Promise<string> {
  const agent = new RawPiAgent({
    name: config.name,
    // one session file per call: a shared file would leak history between calls and collide in parallel
    agentId: `${config.name}-${toolCallId}`,
    model: config.model,
    systemPrompt: config.systemPrompt,
    builtInTools: config.builtInTools,
    playground: config.playground,
    skills: config.skills,
    mcpServers: config.mcpServers,
    tools: config.tools,
  });
  // volatile sub-agent lives only in this call, so the parent's abort must reach it here
  const onAbort = () => { agent.abort().catch(() => {}); };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    if (signal?.aborted) throw new Error("Aborted");
    await agent.execute(task, undefined, onEvent);

    const messages = await agent.getMessages();
    const last = messages.filter((m) => m.role === "assistant").at(-1);
    if (!last) return "";
    if (typeof last.content === "string") return last.content;
    return last.content
      .filter((b: any) => b.type === "text")
      .map((b: any) => b.text)
      .join("\n");
  } finally {
    signal?.removeEventListener("abort", onAbort);
    await agent.disconnectMcp().catch(() => {});
  }
}
