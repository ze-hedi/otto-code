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

type ToolStatus = "executed" | "blocked" | "error" | "skipped";

export interface SessionStats {
  chats: number;
  /** Chat model rounds, including calls with no usage report. */
  requests: number;
  toolCalls: number;
  tools: Record<ToolStatus, number>;
  /** Calls per tool name, split by outcome. */
  byTool: Record<string, Record<ToolStatus, number> & { calls: number }>;
  compactions: number;
  /** Reported chat usage. Cache counts are subsets of input. */
  tokens: ReturnType<typeof totals>;
  summaryTokens: ReturnType<typeof totals>;
  /** Subagent runs, kept out of the counters above. */
  subagents: Record<string, SubagentStats>;
}

export interface SubagentStats {
  runs: number;
  /** Child session stats summed over runs. */
  stats: SessionStats;
  /** Child context window when its latest run ended. */
  lastContext: ContextWindow;
}

/** Attached to a subagent tool result; not sent to the model. */
export interface SubagentReport {
  type: "subagent_stats";
  stats: SessionStats;
  context: ContextWindow;
}

function isReport(details: unknown): details is SubagentReport {
  return (details as SubagentReport | undefined)?.type === "subagent_stats";
}

/** Adds every number in `from` into `into`, creating missing keys. */
function merge(into: Record<string, unknown>, from: Record<string, unknown>) {
  for (const [key, value] of Object.entries(from)) {
    if (typeof value === "number") into[key] = ((into[key] as number | undefined) ?? 0) + value;
    else if (value && typeof value === "object") merge((into[key] ??= {}) as Record<string, unknown>, value as Record<string, unknown>);
  }
}

/** Same reducer for live chats and active-branch replay. */
export class SessionMetrics {
  private stats: SessionStats = {
    chats: 0, requests: 0, toolCalls: 0, compactions: 0,
    tools: { executed: 0, blocked: 0, error: 0, skipped: 0 }, byTool: {},
    tokens: totals(), summaryTokens: totals(), subagents: {},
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
      case "tool_result": {
        // The answer still lands in this context, subagent or not.
        if (this.usage) this.trailing += estimateTokens(toolReply(event.call.id, event.result));
        const details = event.result.status === "blocked" ? undefined : event.result.result.details;
        if (isReport(details)) {
          // Rebuild the window so replayed reports (JSON drops undefined) match live ones.
          const { capacity, used, remaining, utilizationPercent, estimated } = details.context;
          const lastContext = { capacity, used, remaining, utilizationPercent, estimated };
          const sub = this.stats.subagents[event.call.name] ??=
            { runs: 0, stats: structuredClone(details.stats), lastContext };
          if (sub.runs) merge(sub.stats as unknown as Record<string, unknown>, details.stats as unknown as Record<string, unknown>);
          sub.runs++;
          sub.lastContext = lastContext;
          break;
        }
        this.stats.toolCalls++;
        this.stats.tools[event.result.status]++;
        const tool = this.stats.byTool[event.call.name] ??=
          { calls: 0, executed: 0, blocked: 0, error: 0, skipped: 0 };
        tool.calls++;
        tool[event.result.status]++;
        break;
      }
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
