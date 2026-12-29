import { Agent } from "../agent.js";
import { readSession, type LoadOptions } from "./load.js";
import type { Conversation, StreamEvent, ToolReply, ToolResult } from "../models/model.js";

import { ChatExchange, type AgentMessage } from "./messages.js";
export type { AgentMessage } from "./messages.js";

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

export type AgentEvent = RunEvent
  | { type: "agent_start"; message: string }
  | { type: "turn_start"; turn: number }
  | { type: "turn_end"; turn: number; reason: string }
  | { type: "tool_execution_start"; call: ToolCall }
  | { type: "tool_execution_update"; call: ToolCall; partialResult: ToolResult }
  | { type: "agent_end"; reason: string };

export type EventCallback = (event: AgentEvent) => void | Promise<void>;

export class AgentRuntime {
  private history?: Conversation["history"];
  private readonly messages: AgentMessage[] = [];
  private chatting = false;
  private active = 0;
  private closed = false;
  private calls: ToolCall[] = [];

  constructor(private readonly agent: Agent) {}

  static loadSession(path: string, options: LoadOptions = {}): AgentRuntime {
    const saved = readSession(path, options);
    const runtime = new AgentRuntime(new Agent(saved.settings, saved.resume));
    runtime.history = saved.history;
    runtime.messages.push(...saved.messages);
    return runtime;
  }

  flush(): void {
    this.agent.flush();
  }

  /** Flush the final partial batch once, after all runs have finished. */
  closeSession(): void {
    if (this.closed) return;
    if (this.active || this.chatting) throw new Error("Cannot close an active session");
    this.flush();
    this.closed = true;
  }

  private begin(): void {
    if (this.closed) throw new Error("Session is closed");
    this.active++;
  }

  get toolCalls(): readonly ToolCall[] {
    return this.calls.slice();
  }

  async executeTool(call: ToolCall, signal?: AbortSignal) {
    this.begin();
    try {
      return await this.agent.executeTool(call, signal);
    } finally {
      this.active--;
    }
  }

  async *stream(message: string): AsyncIterable<RuntimeEvent> {
    this.begin();
    try {
      yield* this.collect(this.agent.stream(message), []);
    } finally {
      this.active--;
    }
  }

  /** Run tool rounds until the provider returns a terminal finish reason. */
  run(message: string): AsyncIterable<RunEvent> {
    return this.loop(message);
  }

  /** Start fresh without reading or changing the ongoing chat. */
  async execute(message: string, onEvent?: EventCallback): Promise<void> {
    await this.dispatch(message, {}, onEvent);
  }

  /** Snapshot of completed chat exchanges, excluding standalone executions. */
  async getMessages(): Promise<AgentMessage[]> {
    return structuredClone(this.messages);
  }

  /** Remember completed exchanges for the lifetime of this runtime. */
  async chat(message: string, onEvent?: EventCallback): Promise<void> {
    if (this.chatting) throw new Error("Wait for the current chat to finish");
    this.chatting = true;
    try {
      const conversation: Conversation = { history: this.history };
      const exchange = new ChatExchange();
      await this.dispatch(message, conversation, event => {
        exchange.record(event);
        return onEvent?.(event);
      });
      this.messages.push(...exchange.messages);
      this.history = conversation.history;
    } finally {
      this.chatting = false;
    }
  }

  private async dispatch(message: string, conversation: Conversation, onEvent?: EventCallback) {
    for await (const event of this.loop(message, onEvent, conversation)) {
      await onEvent?.(event);
    }
  }

  private async *loop(message: string, emit?: EventCallback, conversation: Conversation = {}): AsyncIterable<RunEvent> {
    this.begin();
    try {
      yield* this.rounds(message, conversation, emit);
    } finally {
      this.active--;
    }
  }

  private async *rounds(message: string, conversation: Conversation, emit?: EventCallback): AsyncIterable<RunEvent> {
    await emit?.({ type: "agent_start", message });
    let turn = 0;
    let events = this.agent.stream(message, conversation);
    while (true) {
      turn++;
      await emit?.({ type: "turn_start", turn });
      const calls: ToolCall[] = [];
      let reason: string | undefined;
      for await (const event of this.collect(events, calls)) {
        if (event.type === "finish") reason = event.reason;
        else yield event;
      }
      if (!reason) throw new Error("Missing finish reason");
      if (reason !== "tool_calls" && reason !== "tool_use") {
        await emit?.({ type: "turn_end", turn, reason });
        yield { type: "finish", reason };
        await emit?.({ type: "agent_end", reason });
        return;
      }
      if (!calls.length) throw new Error("Tool round ended without a call");

      const replies: ToolReply[] = [];
      for (const batch of this.batches(calls)) {
        for (const call of batch) await emit?.({ type: "tool_execution_start", call });
        const results = await this.executeWithUpdates(batch, emit);
        for (const [index, result] of results.entries()) {
          const call = batch[index];
          if (result.status === "blocked" || !result.injectIntoContext) {
            const content = result.status === "blocked" ? "Tool execution refused." : "Tool result withheld.";
            replies.push({ id: call.id, content, blocked: true });
          } else {
            replies.push({ id: call.id, content: JSON.stringify(result.result.content), blocked: false });
          }
          yield { type: "tool_result", call, result };
        }
      }
      await emit?.({ type: "turn_end", turn, reason });
      events = this.agent.continueWithTools(conversation, replies);
    }
  }

  // Sequential tools form barriers between adjacent parallel groups.
  private *batches(calls: ToolCall[]) {
    let parallel: ToolCall[] = [];
    for (const call of calls) {
      if (this.agent.canRunInParallel(call.name)) {
        parallel.push(call);
      } else {
        if (parallel.length) yield parallel;
        parallel = [];
        yield [call];
      }
    }
    if (parallel.length) yield parallel;
  }

  private async executeWithUpdates(batch: ToolCall[], emit?: EventCallback) {
    if (!emit) return this.agent.executeBatch(batch);
    // A tool may publish several updates without waiting for the listener.
    let updates = Promise.resolve();
    let active = true;
    try {
      return await this.agent.executeBatch(batch, undefined, (call, partialResult) => {
        if (!active) return;
        updates = updates.then(() => emit({ type: "tool_execution_update", call, partialResult }));
        // Observe rejections immediately, then propagate them when the queue drains.
        updates.catch(() => {});
      });
    } finally {
      active = false;
      await updates;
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
