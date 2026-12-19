import type { TSchema } from "typebox";
import type { AgentSessionEvent } from "@mariozechner/pi-coding-agent";

// ── Public API types ───────────────────────────────────────────────────────────

/** Simplified tool input for users of PiAgent wrapper */
export interface ToolInput {
  /** Tool name for LLM calls (e.g., "search_database") */
  name: string;
  /** Human-readable label for UI */
  label: string;
  /** Description for the LLM to understand when to use this tool */
  description: string;
  /** TypeBox schema for tool parameters */
  parameters?: TSchema;
  /** Optional: One-line snippet for "Available tools" section in system prompt */
  promptSnippet?: string;
  /** Optional: Guidelines appended to system prompt */
  promptGuidelines?: string[];
  /** Optional: Execution mode override */
  executionMode?: "sequential" | "parallel";
  /**equal to true if we want the agent loop to finis */
  terminate ?: boolean ; 
  /** Execute handler for this tool */
  execute: (
    toolCallId: string,
    params: any,
    signal?: AbortSignal,
    onUpdate?: (partialResult: { content: any[]; details?: any }) => void
  ) => Promise<{ content: any[]; details?: any }>;
}

export interface PersistantSubAgentToolConfig {
  name: string;
  description: string;
  parameters?: TSchema;
  promptSnippet?: string;
  promptGuidelines?: string[];
}

export interface SubAgentToolConfig {
  name: string;
  description: string;
  model: string;
  systemPrompt: string;
  builtInTools?: string[];
  playground?: string;
  /** Skill folders (each containing SKILL.md) or parent folders of several */
  skills?: string[];
  /** MCP server endpoints for the sub-agent. Map of server_name → endpoint URL. */
  mcpServers?: Record<string, string>;
  /** Custom tools given to the sub-agent */
  tools?: ToolInput[];
  /** Per-call setup: build the first message and extra tools from the call's params */
  prepare?: (params: any) => { task: string; tools?: ToolInput[] };
  /** Runs the sub-agent elsewhere (e.g. on the pod of its playground) instead of in this process.
   *  Relays its events to `onEvent` and resolves with its last answer. */
  run?: (task: string, toolCallId: string, onEvent: EventCallback, signal?: AbortSignal) => Promise<string>;
  parameters?: TSchema;
  promptSnippet?: string;
  promptGuidelines?: string[];
}

/** Raw event callback — receives the full AgentSessionEvent union. */
export type EventCallback = (event: AgentSessionEvent) => void;
