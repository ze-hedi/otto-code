import type OpenAI from "openai";
import type Anthropic from "@anthropic-ai/sdk";

/** One model request. Cache reads and writes are already included in input. */
export interface TokenUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** Estimate of occupied context after the response, not the model limit. */
  readonly context: number;
}

export interface UsageAdapter<T> {
  normalize(usage: T): TokenUsage | undefined;
}

function counts(input: number, output: number, cacheRead = 0, cacheWrite = 0): TokenUsage | undefined {
  if (![input, output, cacheRead, cacheWrite].every(n => Number.isSafeInteger(n) && n >= 0)) return;
  return { input, output, cacheRead, cacheWrite, context: input + output };
}

type ChatUsage = OpenAI.CompletionUsage & {
  prompt_cache_hit_tokens?: number;
  prompt_tokens_details?: { cache_write_tokens?: number };
};

export const openaiUsage: UsageAdapter<ChatUsage> = {
  normalize: u => counts(u.prompt_tokens, u.completion_tokens, u.prompt_tokens_details?.cached_tokens),
};

export const deepseekUsage: UsageAdapter<ChatUsage> = {
  normalize: u => counts(u.prompt_tokens, u.completion_tokens,
    u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens),
};

export const openrouterUsage: UsageAdapter<ChatUsage> = {
  normalize: u => counts(u.prompt_tokens, u.completion_tokens,
    u.prompt_tokens_details?.cached_tokens, u.prompt_tokens_details?.cache_write_tokens),
};

export const anthropicUsage: UsageAdapter<Anthropic.Usage> = {
  normalize(u) {
    const read = u.cache_read_input_tokens ?? 0;
    const write = u.cache_creation_input_tokens ?? 0;
    return counts(u.input_tokens + read + write, u.output_tokens, read, write);
  },
};
