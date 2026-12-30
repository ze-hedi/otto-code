import type { ToolResult } from "../models/model.js";
import type { ToolCall } from "./runtime.js";
import { bashPrefix, bashVerdict } from "./bash-rules.js";

/** false or { reason } refuses the call; the reason is passed to the model. */
export type ExecutionVerdict = boolean | { reason: string };

export interface ToolExecutionStrategy {
  check(call: ToolCall, signal?: AbortSignal): Promise<ExecutionVerdict>;
}

export interface ToolCallStrategy {
  check(call: ToolCall, result: ToolResult, signal?: AbortSignal): Promise<boolean>;
}

/** "always" approves the call and stops asking about it for the rest of the session. */
export type ApprovalAnswer = ExecutionVerdict | "always";

export interface BashRules { allow?: string[]; deny?: string[] }

/**
 * Requests approval for the selected tools before they execute. Bash commands are checked against
 * the rules first: denied ones are refused without asking, allowed ones run without asking.
 */
export class UserApprovalStrategy implements ToolExecutionStrategy {
  private readonly tools: Set<string>;
  private readonly allowedTools = new Set<string>();
  private readonly allowBash: string[];
  private readonly denyBash: string[];

  constructor(
    tools: string[],
    private readonly requestApproval: (call: ToolCall, signal?: AbortSignal) => Promise<ApprovalAnswer>,
    bash: BashRules = {},
  ) {
    this.tools = new Set(tools);
    this.allowBash = [...bash.allow ?? []];
    this.denyBash = [...bash.deny ?? []];
  }

  async check(call: ToolCall, signal?: AbortSignal): Promise<ExecutionVerdict> {
    if (signal?.aborted) throw signal.reason;
    const command = call.name === "bash" ? (call.arguments as { command?: unknown } | undefined)?.command : undefined;
    if (typeof command === "string") {
      const verdict = bashVerdict(command, this.allowBash, this.denyBash);
      if (verdict === "deny") return { reason: "The command matches a denied rule." };
      if (verdict === "allow") return true;
    }
    if (!this.tools.has(call.name) || this.allowedTools.has(call.name)) return true;
    const answer = await this.requestApproval(call, signal);
    if (signal?.aborted) throw signal.reason;
    if (answer === "always") {
      const prefix = typeof command === "string" ? bashPrefix(command) : undefined;
      if (prefix) this.allowBash.push(prefix);
      else if (typeof command !== "string") this.allowedTools.add(call.name);
      return true;
    }
    return typeof answer === "object" ? answer : answer === true;
  }
}

export interface GuardrailSettings {
  tool_execution?: ToolExecutionStrategy[];
  tool_call?: ToolCallStrategy[];
}

export class Guardrails {
  readonly tool_execution: ToolExecutionStrategy[];
  readonly tool_call: ToolCallStrategy[];

  constructor(settings: GuardrailSettings = {}) {
    this.tool_execution = [...(settings.tool_execution ?? [])];
    this.tool_call = [...(settings.tool_call ?? [])];
  }

  /** true when every strategy allows the call, otherwise the refusal (with the reason, if one was given). */
  async allowExecution(call: ToolCall, signal?: AbortSignal): Promise<true | { reason?: string }> {
    for (const strategy of this.tool_execution) {
      signal?.throwIfAborted();
      const verdict = await strategy.check(call, signal);
      if (verdict !== true) return typeof verdict === "object" ? verdict : {};
    }
    return true;
  }

  async allowContext(call: ToolCall, result: ToolResult, signal?: AbortSignal): Promise<boolean> {
    for (const strategy of this.tool_call) {
      signal?.throwIfAborted();
      if (!(await strategy.check(call, result, signal))) return false;
    }
    return true;
  }
}
