import type { SessionStore, Storage } from "./storage.js";
import type { ToolInput } from "../models/model.js";
import type { GuardrailSettings } from "./guardrails.js";

interface RequestSettings {
  /** Retries per provider request, done by Agent (SDK retries are off). Defaults to 3. */
  maxRetries?: number;
  /** SDK timeout per request attempt, in milliseconds. */
  timeoutMs?: number;
}

export function requestOptions({ timeoutMs }: RequestSettings, signal?: AbortSignal) {
  return {
    signal,
    // Agent retries itself so every attempt is visible as a retry event.
    maxRetries: 0,
    ...(timeoutMs !== undefined && { timeout: timeoutMs }),
  };
}

export type AgentSettings = RequestSettings & (
  | { storage?: Storage.None; storagePath?: never }
  | { storage: Storage.Disk; storagePath: string }
  /** `store` is a connected client, e.g. from `PostgresStore.connect`. */
  | { storage: Storage.Db; store: SessionStore; sessionId: string; storagePath?: never;
      /** Set for subagent sessions, which are stored apart from orchestrator sessions. */
      parentSessionId?: string; toolCallNodeId?: string }
) & {
  /** Optional reference to the agent definition this session runs; recorded in the session header. */
  agentId?: string;
  agentVersion?: string;
  contextWindow?: number;
  compaction?: import("./compaction.js").CompactionSettings;
  model: string;
  maxTokens?: number;
  generation?: GenerationSettings;
  systemPrompt?: string;
  /** Paths to skill folders containing SKILL.md. */
  skills?: string[];
  /** Fresh, memory-only agents exposed as tools to this agent. */
  subagents?: import("../patterns/subagents.js").SubagentConfig[];
  tools?: ToolInput[];
  guardrails?: GuardrailSettings;
  /** Locks shared with other agents; owner names this agent. Subagents claim files as "<owner>/<name>#<call>". */
  fileLocks?: { locks: import("./file-locks.js").FileLocks; owner: string };
};

export interface ModelConfig extends RequestSettings {
  model: string;
  maxTokens?: number;
  generation?: GenerationSettings;
}

/** Omitted settings use the selected provider and model's defaults. */
export interface GenerationSettings {
  temperature?: number;
  topP?: number;
  topK?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  repetitionPenalty?: number;
  minP?: number;
  topA?: number;
  seed?: number;
  stop?: string | string[];
  logprobs?: boolean;
  topLogprobs?: number;
  logitBias?: Record<string, number>;
  reasoningEffort?: "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  thinking?: { type: "enabled"; budgetTokens?: number } | { type: "disabled" };
}

export function validateGenerationSettings(settings: GenerationSettings | undefined, provider: string): void {
  if (!settings) return;
  const allowed: Record<string, string[]> = {
    openai: ["temperature", "topP", "frequencyPenalty", "presencePenalty", "seed", "stop", "logprobs", "topLogprobs", "logitBias", "reasoningEffort"],
    anthropic: ["temperature", "topP", "topK", "stop", "thinking"],
    deepseek: ["temperature", "topP", "stop", "logprobs", "topLogprobs", "reasoningEffort", "thinking"],
    openrouter: ["temperature", "topP", "topK", "frequencyPenalty", "presencePenalty", "repetitionPenalty", "minP", "topA", "seed", "stop", "logprobs", "topLogprobs", "logitBias", "reasoningEffort"],
  };
  for (const [key, value] of Object.entries(settings)) {
    if (value !== undefined && !allowed[provider]?.includes(key)) throw new Error(`${provider} does not support generation setting ${key}`);
  }
  const range = (name: string, value: number | undefined, min: number, max: number) => {
    if (value !== undefined && (!Number.isFinite(value) || value < min || value > max)) throw new Error(`${name} must be between ${min} and ${max}`);
  };
  range("temperature", settings.temperature, 0, provider === "anthropic" ? 1 : 2);
  range("topP", settings.topP, 0, 1);
  if (provider === "deepseek" && settings.topP === 0) throw new Error("DeepSeek topP must be greater than 0");
  range("frequencyPenalty", settings.frequencyPenalty, -2, 2);
  range("presencePenalty", settings.presencePenalty, -2, 2);
  range("repetitionPenalty", settings.repetitionPenalty, 0, 2);
  range("minP", settings.minP, 0, 1);
  range("topA", settings.topA, 0, 1);
  for (const [name, value] of [["topK", settings.topK], ["seed", settings.seed], ["topLogprobs", settings.topLogprobs]] as const) {
    if (value !== undefined && (!Number.isSafeInteger(value) || (name !== "seed" && value < 0))) throw new Error(`${name} must be ${name === "seed" ? "an integer" : "a non-negative integer"}`);
  }
  if (settings.topLogprobs !== undefined && (!settings.logprobs || settings.topLogprobs > 20)) throw new Error("topLogprobs requires logprobs and must be at most 20");
  if (settings.thinking?.type === "enabled") {
    const budget = settings.thinking.budgetTokens;
    if (provider === "anthropic" && (!Number.isInteger(budget) || budget! < 1024)) throw new Error("Anthropic thinking requires budgetTokens of at least 1024");
    if (provider === "deepseek" && budget !== undefined) throw new Error("DeepSeek thinking does not support budgetTokens");
  }
}

export function validateModelConfig(config: ModelConfig): void {
  if (config.maxRetries !== undefined && (!Number.isSafeInteger(config.maxRetries) || config.maxRetries < 0)) {
    throw new Error("maxRetries must be a non-negative integer");
  }
  if (config.timeoutMs !== undefined && (!Number.isSafeInteger(config.timeoutMs) || config.timeoutMs <= 0 || config.timeoutMs > 2147483647)) {
    throw new Error("timeoutMs must be a positive 32-bit integer");
  }
  if (!config.model.trim()) throw new Error("A model name is required");
  if (config.maxTokens !== undefined && (!Number.isInteger(config.maxTokens) || config.maxTokens <= 0)) {
    throw new Error("maxTokens must be a positive integer");
  }
}

