import type { ToolResult } from "../models/model.js";
import type { ToolCall } from "./runtime.js";

export interface ToolExecutionStrategy {
  check(call: ToolCall, signal?: AbortSignal): Promise<boolean>;
}

export interface ToolCallStrategy {
  check(call: ToolCall, result: ToolResult, signal?: AbortSignal): Promise<boolean>;
}

/** Requests approval for the selected tools before they execute. */
export class UserApprovalStrategy implements ToolExecutionStrategy {
  private readonly tools: Set<string>;

  constructor(
    tools: string[],
    private readonly requestApproval: (call: ToolCall, signal?: AbortSignal) => Promise<boolean>,
  ) {
    this.tools = new Set(tools);
  }

  async check(call: ToolCall, signal?: AbortSignal): Promise<boolean> {
    if (signal?.aborted) throw signal.reason;
    if (!this.tools.has(call.name)) return true;
    const approved = await this.requestApproval(call, signal);
    if (signal?.aborted) throw signal.reason;
    return approved === true;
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

  async allowExecution(call: ToolCall, signal?: AbortSignal): Promise<boolean> {
    for (const strategy of this.tool_execution) {
      signal?.throwIfAborted();
      if (!(await strategy.check(call, signal))) return false;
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
