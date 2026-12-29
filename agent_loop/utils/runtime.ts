import type { Agent } from "../agent.js";
import type { Conversation, StreamEvent, ToolReply } from "../models/model.js";

export interface ToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export type RuntimeEvent = Exclude<StreamEvent, { type: "tool_call" }>
  | { type: "tool_call"; call: ToolCall };

export type RunEvent = RuntimeEvent | {
  type: "tool_result";
  call: ToolCall;
  result: Awaited<ReturnType<Agent["executeTool"]>>;
};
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
    yield* this.collect(this.agent.stream(message), []);
  }

  /** Run sequential tool rounds until the provider returns a terminal finish reason. */
  async *run(message: string): AsyncIterable<RunEvent> {
    const conversation: Conversation = {};
    let events = this.agent.stream(message, conversation);
    while (true) {
      const calls: ToolCall[] = [];
      let reason: string | undefined;
      for await (const event of this.collect(events, calls)) {
        if (event.type === "finish") reason = event.reason;
        else yield event;
      }
      if (!reason) throw new Error("Missing finish reason");
      if (reason !== "tool_calls" && reason !== "tool_use") {
        yield { type: "finish", reason };
        return;
      }
      if (!calls.length) throw new Error("Tool round ended without a call");

      const replies: ToolReply[] = [];
      for (const call of calls) {
        const result = await this.executeTool(call);
        if (result.status === "blocked" || !result.injectIntoContext) {
          const content = result.status === "blocked" ? "Tool execution refused." : "Tool result withheld.";
          replies.push({ id: call.id, content, blocked: true });
        } else {
          replies.push({ id: call.id, content: JSON.stringify(result.result.content), blocked: false });
        }
        yield { type: "tool_result", call, result };
      }
      events = this.agent.continueWithTools(conversation, replies);
    }
  }

  private async *collect(events: AsyncIterable<StreamEvent>, calls: ToolCall[]): AsyncIterable<RuntimeEvent> {
    this.calls = calls;
    for await (const event of events) {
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
      calls.push(call);
      yield { type: "tool_call", call };
    }
  }
}
