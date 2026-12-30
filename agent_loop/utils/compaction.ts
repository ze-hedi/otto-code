import type { TokenUsage } from "../models/usage.js";
import type { Conversation } from "../models/model.js";

type History = NonNullable<Conversation["history"]>;
export interface CompactionSettings {
  enabled?: boolean;
  thresholdTokens?: number;
  reserveTokens?: number;
  keepRecentTokens?: number;
  instructions?: string;
  summarizer?: (request: SummaryRequest) => Promise<string>;
}

export interface SummaryRequest {
  systemPrompt: string;
  prompt: string;
  maxTokens: number;
  signal: AbortSignal;
  reportUsage?: (usage: TokenUsage) => void;
}

export interface CompactionResult {
  summary: string;
  tokensBefore: number;
  tokensAfter: number;
  summaryUsage?: TokenUsage;
}

// From Mario Zechner's pi-coding-agent 0.70.6, core/compaction/utils.ts (MIT).
export const SUMMARIZATION_SYSTEM_PROMPT = `You are a context summarization assistant. Your task is to read a conversation between a user and an AI coding assistant, then produce a structured summary following the exact format specified.

Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.`;

export function estimateTokens(value: unknown): number {
  return Math.ceil(JSON.stringify(value).length / 4);
}

export class SummaryError extends Error {}

// Keep signed reasoning in the native tail only. Never expose it as user text.
function transcript(messages: History["messages"]) {
  return messages.map(message => {
    const content = Array.isArray(message.content)
      ? message.content.filter(block => block.type !== "thinking" && block.type !== "redacted_thinking")
      : message.content;
    return { role: message.role, content,
      ...(message.role === "assistant" && "tool_calls" in message && { tool_calls: message.tool_calls }),
      ...(message.role === "tool" && { tool_call_id: message.tool_call_id }) };
  });
}

export class Compactor {
  readonly threshold: number;
  private readonly keep: number;
  private readonly reserve: number;

  constructor(window: number | undefined, private readonly settings: CompactionSettings = {}) {
    this.reserve = settings.reserveTokens ?? 16384;
    this.keep = settings.keepRecentTokens ?? 20000;
    const threshold = settings.thresholdTokens ?? (window === undefined || settings.enabled === false ? undefined : window - this.reserve);
    if (!Number.isSafeInteger(this.keep) || this.keep < 0) throw new Error("Invalid keepRecentTokens");
    if (!Number.isSafeInteger(this.reserve) || this.reserve < 2) throw new Error("Invalid reserveTokens");
    if (threshold !== undefined && (!Number.isSafeInteger(threshold) || threshold <= 0)) {
      throw new Error("Set a positive thresholdTokens or a contextWindow larger than reserveTokens");
    }
    this.threshold = settings.enabled === false ? Infinity : threshold ?? Infinity;
  }

  async compact(history: History, previous: string | undefined, tokensBefore: number,
    signal: AbortSignal, fallback: NonNullable<CompactionSettings["summarizer"]>, instructions?: string,
    keepRecentTokens = this.keep) {
    const messages = history.messages;
    const start = previous ? 1 : 0;
    let cut = messages.length;
    let kept = 0;
    // Automatic compaction keeps complete tool groups in its recent tail.
    // Manual compaction uses a zero budget and summarizes every completed message.
    while (keepRecentTokens > 0 && cut > start) {
      const last = messages[cut - 1];
      const result = last.role === "tool" || (last.role === "user" && Array.isArray(last.content)
        && last.content.some(block => block.type === "tool_result"));
      if (kept >= keepRecentTokens && !(result && cut === messages.length)) break;
      do {
        kept += estimateTokens(messages[--cut]);
      } while (result && cut > start && messages[cut].role !== "assistant");
    }
    if (cut <= start) return;
    const prompt = [
      `<conversation>\n${JSON.stringify(transcript(messages.slice(start, cut)))}\n</conversation>`,
      previous && `<previous-summary>\n${previous}\n</previous-summary>`,
      "Merge the conversation with any previous summary. Use these Markdown headings in order: Goal, Constraints & Preferences, Progress (Done, In Progress, Blocked), Key Decisions, Next Steps, Critical Context. Preserve exact paths, identifiers, errors and unresolved requests. Be concise.",
      ...[this.settings.instructions, instructions].filter(Boolean).map(text => "Additional focus: " + text),
    ].filter(Boolean).join("\n\n");
    let summary: string;
    let summaryUsage: TokenUsage | undefined;
    try {
      summary = (await (this.settings.summarizer ?? fallback)({
        reportUsage: usage => { summaryUsage = { ...usage }; },
        systemPrompt: SUMMARIZATION_SYSTEM_PROMPT, prompt, maxTokens: Math.floor(this.reserve * 0.8), signal,
      })).trim();
    } catch (cause) {
      signal.throwIfAborted();
      throw new SummaryError("Failed to summarize conversation", { cause });
    }
    signal.throwIfAborted();
    if (!summary) throw new SummaryError("Empty compaction summary");
    const prefix = { role: "user" as const, content: "Summary of earlier conversation:\n" + summary };
    const retained: History = history.format === "openai"
      ? { format: history.format, messages: [prefix, ...history.messages.slice(cut)] }
      : { format: history.format, messages: [prefix, ...history.messages.slice(cut)] };
    return { history: retained, summary, ...(summaryUsage && { summaryUsage }), tokensBefore, tokensAfter: estimateTokens(retained.messages) };
  }
}
