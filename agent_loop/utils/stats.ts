import type { TokenUsage } from "../models/usage.js";
import type { Conversation } from "../models/model.js";
import { estimateTokens } from "./compaction.js";
import type { AgentEvent } from "./runtime.js";
import { toolReply } from "./messages.js";

export interface ContextWindow {
  capacity: number | undefined;
  used: number;
  remaining: number | undefined;
  utilizationPercent: number | undefined;
  estimated: boolean;
}

function totals() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, requestsWithUsage: 0 };
}

function add(tokens: ReturnType<typeof totals>, usage: TokenUsage) {
  tokens.requestsWithUsage++;
  tokens.input += usage.input;
  tokens.output += usage.output;
  tokens.cacheRead += usage.cacheRead;
  tokens.cacheWrite += usage.cacheWrite;
  tokens.total += usage.input + usage.output;
}

export interface SessionStats {
  chats: number;
  /** Chat model rounds, including calls with no usage report. */
  requests: number;
  toolCalls: number;
  tools: Record<"executed" | "blocked" | "error" | "skipped", number>;
  compactions: number;
  /** Reported chat usage. Cache counts are subsets of input. */
  tokens: ReturnType<typeof totals>;
  summaryTokens: ReturnType<typeof totals>;
}

/** Same reducer for live chats and active-branch replay. */
export class SessionMetrics {
  private stats: SessionStats = {
    chats: 0, requests: 0, toolCalls: 0, compactions: 0,
    tools: { executed: 0, blocked: 0, error: 0, skipped: 0 },
    tokens: totals(), summaryTokens: totals(),
  };
  usage?: TokenUsage;
  private trailing = 0;

  snapshot(): SessionStats {
    return structuredClone(this.stats);
  }

  fork(): SessionMetrics {
    const next = new SessionMetrics();
    next.stats = this.snapshot();
    return next;
  }

  record(event: AgentEvent) {
    switch (event.type) {
      case "agent_start": this.stats.chats++; break;
      case "turn_start":
        this.stats.requests++;
        this.usage = undefined;
        this.trailing = 0;
        break;
      case "usage":
        this.usage = { ...event.usage };
        add(this.stats.tokens, event.usage);
        break;
      case "tool_result":
        this.stats.toolCalls++;
        this.stats.tools[event.result.status]++;
        if (this.usage) this.trailing += estimateTokens(toolReply(event.call.id, event.result));
        break;
      case "compaction":
        this.stats.compactions++;
        if (event.result.summaryUsage) add(this.stats.summaryTokens, event.result.summaryUsage);
        this.usage = undefined;
        this.trailing = 0;
        break;
    }
  }

  window(capacity: number | undefined, history: Conversation["history"]): ContextWindow {
    const used = this.usage ? this.usage.context + this.trailing
      : history?.messages.length ? estimateTokens(history.messages) : 0;
    return {
      capacity, used,
      remaining: capacity === undefined ? undefined : Math.max(0, capacity - used),
      utilizationPercent: capacity === undefined ? undefined : 100 * used / capacity,
      estimated: this.trailing > 0 || (!this.usage && used > 0),
    };
  }
}
