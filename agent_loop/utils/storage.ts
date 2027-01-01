import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { TokenUsage } from "../models/usage.js";
import type { StreamEvent, ToolResult } from "../models/model.js";
import type { AgentSettings, GenerationSettings } from "./configs.js";
import type { RunEvent, ToolCall } from "./runtime.js";

export enum Storage {
  None = "none",
  Disk = "disk",
  Db = "db",
}

/** A subagent session sets `parentSessionId` and the parent's `toolCallNodeId` it is attached to. */
export interface SessionInfo {
  sessionId: string;
  parentSessionId?: string;
  toolCallNodeId?: string;
  agentId?: string;
  agentVersion?: string;
}

/** External session backend. Entries are the JSONL lines of a disk session, numbered from 0. */
export interface SessionStore {
  createSession(session: SessionInfo, entries: object[]): Promise<void>;
  append(session: SessionInfo, fromSeq: number, entries: object[]): Promise<void>;
  readSession(sessionId: string): Promise<object[]>;
  readSubagentSession(sessionId: string): Promise<object[]>;
}

export type NodeData =
  | ({ type: "compaction"; history: NonNullable<import("../models/model.js").Conversation["history"]> } & import("./compaction.js").CompactionResult)
  | { type: "usage"; usage: TokenUsage }
  | { type: "aborted" | "failed" | "standalone" }
  | { type: "message"; role: "user" | "assistant"; text: string; standalone?: boolean }
  | { type: "thinking"; text: string }
  | { type: "tool_call"; tool_name: string; tool_call_id: string; arguments: unknown }
  /** Legacy embedded child runs; new sessions use a separate file named after the tool-call node. */
  | { type: "subagent_call"; tool_call_node_id: string; tool_call_id: string; subagent_name: string; session: { events: unknown[] } }
  | { type: "tool_result"; tool_name: string; tool_call_id: string; status: "blocked" | "executed" | "error" | "skipped"; injectIntoContext?: boolean; result?: ToolResult; reason?: string };

/** `seq` is the next entry number, used by database sessions. */
export interface ResumePoint { tip: string; needsNewline?: boolean; seq?: number }

type Target = { storage: Storage.Disk; path: string; awaitingUser: boolean }
  | { storage: Storage.Db; store: SessionStore; session: SessionInfo };

/** One new file or database session per session. The last node is the current branch tip. */
export class SessionLog {
  private readonly target: Target;
  private parent: string = randomUUID();
  private entries: object[] = [];
  private newline = false;
  private pending?: { type: "text" | "thinking"; text: string };
  private readonly callNodes = new Map<string, string>();
  private seq = 0;
  private writes: Promise<void> = Promise.resolve();
  private failure?: unknown;

  constructor(settings: AgentSettings, systemPrompt: string, resume?: ResumePoint) {
    if (settings.storage === Storage.Db) {
      if (!settings.store) throw new Error("Storage.Db requires a store");
      if (!settings.sessionId?.trim()) throw new Error("Storage.Db requires a sessionId");
      this.target = { storage: Storage.Db, store: settings.store, session: { sessionId: settings.sessionId,
        parentSessionId: settings.parentSessionId, toolCallNodeId: settings.toolCallNodeId, agentId: settings.agentId, agentVersion: settings.agentVersion } };
    } else {
      if (!settings.storagePath?.trim()) throw new Error("Storage.Disk requires a storagePath");
      this.target = { storage: Storage.Disk, path: resolve(settings.storagePath), awaitingUser: !resume };
    }
    if (resume) {
      this.parent = resume.tip;
      this.newline = !!resume.needsNewline;
      this.seq = resume.seq ?? 0;
      return;
    }
    const header = {
      type: "session", model: settings.model, system_prompt: systemPrompt,
      agent_id: settings.agentId, agent_version: settings.agentVersion,
      max_tokens: settings.maxTokens, maxRetries: settings.maxRetries, timeoutMs: settings.timeoutMs, generation: settings.generation,
      contextWindow: settings.contextWindow, compaction: settings.compaction,
      effort: settings.generation?.reasoningEffort ?? null,
    };
    const root = { type: "root", node_id: this.parent, parent_id: null };
    const entries = [header, root].map(entry => JSON.parse(JSON.stringify(entry)));
    if (this.target.storage === Storage.Disk) {
      // Keep the header and any initial settings in memory until the first prompt.
      this.entries = entries;
      return;
    }
    const { store, session } = this.target;
    this.seq = entries.length;
    this.enqueue(() => store.createSession(session, entries));
  }

  get sessionId(): string | undefined {
    return this.target.storage === Storage.Db ? this.target.session.sessionId : undefined;
  }

  // Writes run in order in the background; the first failure stops all later writes.
  private enqueue(write: () => Promise<void>): void {
    this.writes = this.writes.then(() => this.failure ? undefined : write()).catch(error => { this.failure ??= error; });
  }

  private append(data: NodeData): string {
    const node_id = randomUUID();
    const entry = JSON.parse(JSON.stringify({ node_id, parent_id: this.parent, ...data }));
    if (this.target.storage === Storage.Disk && this.target.awaitingUser && data.type === "message" && data.role === "user") {
      // Create the file with the prompt already present, before the provider starts.
      const content = [...this.entries, entry].map(row => JSON.stringify(row)).join("\n") + "\n";
      mkdirSync(dirname(this.target.path), { recursive: true });
      writeFileSync(this.target.path, content, { flag: "wx", mode: 0o600 });
      this.target.awaitingUser = false;
      this.entries = [];
    } else {
      this.entries.push(entry);
    }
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

  subagentStorage(toolCallId: string): SubagentStorage | undefined {
    const toolCallNodeId = this.callNodes.get(toolCallId);
    // Direct executeTool calls have no recorded parent call to name the child session.
    if (!toolCallNodeId) return undefined;
    if (this.target.storage === Storage.Disk) {
      return { storage: Storage.Disk, storagePath: join(dirname(this.target.path), "sub-agents", `${toolCallNodeId}.jsonl`) };
    }
    return { storage: Storage.Db, store: this.target.store, sessionId: toolCallNodeId,
      parentSessionId: this.target.session.sessionId, toolCallNodeId };
  }

  toolResult(call: ToolCall, outcome: Extract<RunEvent, { type: "tool_result" }>["result"]): void {
    this.finishText();
    this.append({ type: "tool_result", tool_name: call.name, tool_call_id: call.id,
      ...outcome });
    this.callNodes.delete(call.id);
  }

  /** Outside the node tree: the latest settings row wins on resume, whatever branch is restored. */
  settings(model: string, generation?: GenerationSettings, contextWindow?: number): void {
    this.entries.push(JSON.parse(JSON.stringify({ type: "settings", model, generation, contextWindow,
      effort: generation?.reasoningEffort ?? null })));
  }

  completeTurn(): void {
    this.flush();
  }

  flush(): void {
    this.finishText();
    if (this.failure) throw new Error("Session storage write failed", { cause: this.failure });
    if (this.target.storage === Storage.Disk && this.target.awaitingUser) return;
    if (!this.entries.length) return;
    const entries = this.entries;
    this.entries = [];
    if (this.target.storage === Storage.Disk) {
      appendFileSync(this.target.path, (this.newline ? "\n" : "") + entries.map(e => JSON.stringify(e)).join("\n") + "\n");
      this.newline = false;
      return;
    }
    const { store, session } = this.target;
    const seq = this.seq;
    this.seq += entries.length;
    this.enqueue(() => store.append(session, seq, entries));
  }

  /** Flush, then wait until every background write has reached the store. */
  async flushed(): Promise<void> {
    this.flush();
    await this.writes;
    if (this.failure) throw new Error("Session storage write failed", { cause: this.failure });
  }
}

export type SubagentStorage = { storage: Storage.Disk; storagePath: string }
  | { storage: Storage.Db; store: SessionStore; sessionId: string; parentSessionId: string; toolCallNodeId: string };
