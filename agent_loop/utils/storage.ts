import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { TokenUsage } from "../models/usage.js";
import type { StreamEvent, ToolResult } from "../models/model.js";
import type { AgentSettings } from "./configs.js";
import type { RunEvent, ToolCall } from "./runtime.js";
import type { SubagentSession } from "../patterns/subagents.js";

export enum Storage {
  None = "none",
  Disk = "disk",
}

export type NodeData =
  | ({ type: "compaction"; history: NonNullable<import("../models/model.js").Conversation["history"]> } & import("./compaction.js").CompactionResult)
  | { type: "usage"; usage: TokenUsage }
  | { type: "aborted" | "failed" | "standalone" }
  | { type: "message"; role: "user" | "assistant"; text: string; standalone?: boolean }
  | { type: "thinking"; text: string }
  | { type: "tool_call"; tool_name: string; tool_call_id: string; arguments: unknown }
  | { type: "subagent_call"; tool_call_node_id: string; tool_call_id: string; subagent_name: string; session: SubagentSession }
  | { type: "tool_result"; tool_name: string; tool_call_id: string; status: "blocked" | "executed" | "error" | "skipped"; injectIntoContext?: boolean; result?: ToolResult };

export interface ResumePoint { tip: string; needsNewline: boolean }

/** One new file per session. The last node is the current branch tip. */
export class SessionLog {
  private readonly path: string;
  private parent: string = randomUUID();
  private readonly lines: string[] = [];
  private pending?: { type: "text" | "thinking"; text: string };
  private readonly callNodes = new Map<string, string>();

  constructor(path: string, settings: AgentSettings, systemPrompt: string, resume?: ResumePoint) {
    if (!path?.trim()) throw new Error("Storage.Disk requires a storagePath");
    this.path = resolve(path);
    if (resume) {
      this.parent = resume.tip;
      if (resume.needsNewline) this.lines.push("");
      return;
    }
    mkdirSync(dirname(this.path), { recursive: true });
    const header = {
      type: "session", model: settings.model, system_prompt: systemPrompt,
      max_tokens: settings.maxTokens, maxRetries: settings.maxRetries, timeoutMs: settings.timeoutMs, generation: settings.generation,
      contextWindow: settings.contextWindow, compaction: settings.compaction,
      effort: settings.generation?.reasoningEffort ?? null,
    };
    const root = { type: "root", node_id: this.parent, parent_id: null };
    writeFileSync(this.path, JSON.stringify(header) + "\n" + JSON.stringify(root) + "\n",
      { flag: "wx", mode: 0o600 });
  }

  private append(data: NodeData): string {
    const node_id = randomUUID();
    this.lines.push(JSON.stringify({ node_id, parent_id: this.parent, ...data }));
    this.parent = node_id;
    return node_id;
  }

  private finishText(): void {
    if (!this.pending) return;
    const { type, text } = this.pending;
    this.append(type === "thinking" ? { type, text } : { type: "message", role: "assistant", text });
    this.pending = undefined;
  }

  // Keep the audit trail, but resume from the last completed exchange.
  checkpoint(): (type: "aborted" | "failed" | "standalone") => void {
    this.finishText();
    const parent = this.parent;
    const callNodes = new Map(this.callNodes);
    return type => {
      this.finishText();
      if (this.parent === parent) return;
      this.parent = parent;
      this.callNodes.clear();
      for (const [id, nodeId] of callNodes) this.callNodes.set(id, nodeId);
      this.append({ type });
    };
  }

  compact(data: Extract<NodeData, { type: "compaction" }>): void {
    this.finishText();
    this.append(data);
    this.flush();
  }

  user(text: string, standalone = false): void {
    this.finishText();
    this.append({ type: "message", role: "user", text, ...(standalone && { standalone }) });
  }

  event(event: StreamEvent): void {
    if (event.type === "provider_event") return;
    if (event.type === "text" || event.type === "thinking") {
      if (this.pending?.type !== event.type) {
        this.finishText();
        this.pending = { type: event.type, text: "" };
      }
      this.pending.text += event.text;
      return;
    }
    this.finishText();
    if (event.type === "usage") this.append(event);
    if (event.type === "tool_call") {
      // Preserve malformed provider output without changing stream behavior.
      let args: unknown;
      try {
        args = JSON.parse(event.arguments);
      } catch {
        args = event.arguments;
      }
      const nodeId = this.append({ type: "tool_call", tool_name: event.name, tool_call_id: event.id,
        arguments: args });
      this.callNodes.set(event.id, nodeId);
    }
  }

  subagentCall(name: string, toolCallId: string, session: SubagentSession): void {
    const toolCallNodeId = this.callNodes.get(toolCallId);
    // Direct executeTool calls have no recorded parent call to link to.
    if (!toolCallNodeId) return;
    this.finishText();
    this.append({ type: "subagent_call", tool_call_node_id: toolCallNodeId,
      tool_call_id: toolCallId, subagent_name: name, session });
    this.flush();
  }

  toolResult(call: ToolCall, outcome: Extract<RunEvent, { type: "tool_result" }>["result"]): void {
    this.finishText();
    this.append({ type: "tool_result", tool_name: call.name, tool_call_id: call.id,
      ...outcome });
    this.callNodes.delete(call.id);
  }

  completeTurn(): void {
    this.flush();
  }

  flush(): void {
    this.finishText();
    if (this.lines.length) appendFileSync(this.path, this.lines.join("\n") + "\n");
    this.lines.length = 0;
  }
}
