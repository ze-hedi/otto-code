import type { ToolResult } from "../models/model.js";
import type { ToolCall } from "./runtime.js";

/** false or { reason } refuses the call; the reason is passed to the model. */
export type ExecutionVerdict = boolean | { reason: string };

export interface ToolExecutionStrategy {
  check(call: ToolCall, signal?: AbortSignal): Promise<ExecutionVerdict>;
}

export interface ToolCallStrategy {
  check(call: ToolCall, result: ToolResult, signal?: AbortSignal): Promise<boolean>;
}

/** Requests approval for the selected tools before they execute. */
export class UserApprovalStrategy implements ToolExecutionStrategy {
  private readonly tools: Set<string>;

  constructor(
    tools: string[],
    private readonly requestApproval: (call: ToolCall, signal?: AbortSignal) => Promise<ExecutionVerdict>,
  ) {
    this.tools = new Set(tools);
  }

  async check(call: ToolCall, signal?: AbortSignal): Promise<ExecutionVerdict> {
    if (signal?.aborted) throw signal.reason;
    if (!this.tools.has(call.name)) return true;
    const verdict = await this.requestApproval(call, signal);
    if (signal?.aborted) throw signal.reason;
    return typeof verdict === "object" ? verdict : verdict === true;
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
