import type { TokenUsage } from "./usage.js";
import type { ModelConfig } from "../utils/configs.js";
import type OpenAI from "openai";
import type Anthropic from "@anthropic-ai/sdk";
import "dotenv/config";
import type { TSchema } from "@sinclair/typebox";

export function getApiKey(name: string): string {
  const key = process.env[name];
  if (!key?.trim()) throw new Error(`${name} is missing`);
  return key;
}

export interface ToolResult {
  content: unknown[];
  details?: unknown;
  isError?: boolean;
}

export interface ToolInput {
  name: string;
  label: string;
  description: string;
  parameters?: TSchema;
  /** Optional validator for tools with JSON Schema not created by TypeBox. Return an error message on failure. */
  validateArguments?: (args: unknown) => string | undefined;
  promptSnippet?: string;
  promptGuidelines?: string[];
  /** Omit from the generic tool prompt when advertised in a dedicated section. */
  promptInTools?: boolean;
  executionMode?: "sequential" | "parallel";
  /** End the run after a successful batch and skip subsequent tool batches. */
  terminate?: boolean;
  execute: (toolCallId: string, params: unknown, signal?: AbortSignal,
    onUpdate?: (partialResult: ToolResult) => void) => Promise<ToolResult>;
}

export function toolParameters(tool: ToolInput): Record<string, unknown> {
  const schema = tool.parameters ?? { type: "object", properties: {} };
  if (schema.type !== "object") throw new Error(`Tool ${tool.name} parameters must be an object schema`);
  return schema;
}

export function toolSystemPrompt(prompt: string, tools: Iterable<ToolInput>): string {
  const entries = Array.from(tools).filter(tool => tool.promptInTools !== false).map(tool => [
    tool.promptSnippet ?? `${tool.name}: ${tool.description}`,
    ...(tool.promptGuidelines ?? []).map(guideline => `- ${guideline}`),
  ].join("\n"));
  return [prompt, ...(entries.length ? [`## Available tools ##\n${entries.join("\n\n")}`] : [])]
    .filter(Boolean).join("\n\n");
}

export type StreamEvent =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool_call"; id: string; name: string; arguments: string }
  | { type: "usage"; usage: TokenUsage }
  | { type: "finish"; reason: string }
  | { type: "provider_event"; provider: string; event: unknown }
  /** A failed attempt that will be retried after delayMs; never stored or sent to the model. */
  | { type: "retry"; attempt: number; maxRetries: number; delayMs: number; error: { code: string; status?: number; message: string } };

/** Configuration shared by model providers. */
export interface ModelApi {
  set_config(config: ModelConfig): void;
  set_sys_prompt(prompt: string, assembled?: boolean): void;
  set_tool(tool: ToolInput): void;
  stream(message: string, conversation?: Conversation, signal?: AbortSignal): AsyncIterable<StreamEvent>;
}

export interface ToolReply {
  id: string;
  content: string;
  blocked: boolean;
}

/** Completed native history plus the pending tool continuation for this run. */
export interface Conversation {
  summary?: string;
  history?:
    | { format: "openai"; messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] }
    | { format: "anthropic"; messages: Anthropic.MessageParam[] };
  next?: (results: ToolReply[]) => AsyncIterable<StreamEvent>;
}
