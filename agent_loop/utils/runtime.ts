import type { Agent } from "../agent.js";
import type { StreamEvent } from "../models/model.js";

export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export type RuntimeEvent = Exclude<StreamEvent, { type: "tool_call" }>
  | { type: "tool_call"; call: ToolCall };

/** Collects tool calls from one streamed agent response. */
export class AgentRuntime {
  private calls: ToolCall[] = [];

  constructor(private readonly agent: Agent) {}

  get toolCalls(): readonly ToolCall[] {
    return this.calls.slice();
  }

  executeTool(call: ToolCall, signal?: AbortSignal) {
    return this.agent.executeTool(call, signal);
  }

  async *stream(message: string): AsyncIterable<RuntimeEvent> {
    this.calls = [];
    for await (const event of this.agent.stream(message)) {
      if (event.type !== "tool_call") {
        yield event;
        continue;
      }
      if (!event.id) throw new Error("Provider returned a tool call without an ID");
      const call: ToolCall = {
        id: event.id,
        name: event.name,
        arguments: JSON.parse(event.arguments),
      };
      this.calls.push(call);
      yield { type: "tool_call", call };
    }
  }
}
