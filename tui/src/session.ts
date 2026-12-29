import type { AgentEvent } from "../../agent_loop/utils/runtime.js";
import type { SubagentUpdate } from "../../agent_loop/patterns/subagents.js";

export type Block =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tool"; id: string; name: string; args: unknown; status: "called" | "running" | "done" | "error"; output?: string; child?: Block[] }
  | { kind: "notice"; text: string };

export interface Exchange {
  id: number;
  prompt: string;
  blocks: Block[];
}

function displayResult(value: unknown): string {
  if (!value || typeof value !== "object") return String(value);
  const content = (value as { content?: unknown[] }).content;
  if (!Array.isArray(content)) return JSON.stringify(value);
  return content.map(item => {
    if (item && typeof item === "object" && "text" in item) return String(item.text);
    return typeof item === "string" ? item : JSON.stringify(item);
  }).join("\n");
}

function subagentEvent(value: unknown): AgentEvent | undefined {
  if (!value || typeof value !== "object") return;
  const details = (value as { details?: unknown }).details;
  if (!details || typeof details !== "object") return;
  const update = details as Partial<SubagentUpdate>;
  if (update.type !== "subagent_event" || !update.event || typeof update.event !== "object") return;
  return update.event;
}

export function applyEvent(exchange: Exchange, event: AgentEvent): Exchange {
  const blocks = exchange.blocks.map(block => ({ ...block }));
  if (event.type === "text" || event.type === "thinking") {
    const last = blocks.at(-1);
    if (last?.kind === event.type) last.text += event.text;
    else blocks.push({ kind: event.type, text: event.text });
  } else if (event.type === "tool_call") {
    blocks.push({ kind: "tool", id: event.call.id, name: event.call.name, args: event.call.arguments, status: "called" });
  } else if (event.type === "tool_execution_start" || event.type === "tool_execution_update" || event.type === "tool_result") {
    const block = blocks.find(item => item.kind === "tool" && item.id === event.call.id);
    if (block?.kind === "tool") {
      if (event.type === "tool_execution_start") block.status = "running";
      if (event.type === "tool_execution_update") {
        block.status = "running";
        const childEvent = subagentEvent(event.partialResult);
        if (childEvent) {
          block.child = applyEvent({ id: 0, prompt: "", blocks: block.child ?? [] }, childEvent).blocks;
        } else {
          block.output = displayResult(event.partialResult);
        }
      }
      if (event.type === "tool_result") {
        block.status = event.result.status === "executed" && !event.result.result.isError ? "done" : "error";
        block.output = event.result.status === "blocked" ? "Blocked" : displayResult(event.result.result);
      }
    }
  } else if (event.type === "compaction") {
    blocks.push({ kind: "notice", text: "Context compacted" });
  } else if (event.type === "compaction_error") {
    blocks.push({ kind: "notice", text: event.message });
  }
  return { ...exchange, blocks };
}

export function failRunningTools(exchange: Exchange, reason: string): Exchange {
  return { ...exchange, blocks: exchange.blocks.map(block =>
    block.kind === "tool" && (block.status === "called" || block.status === "running")
      ? { ...block, status: "error" as const, output: reason }
      : block) };
}
