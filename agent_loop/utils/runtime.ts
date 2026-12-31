import { SessionMetrics, type ContextWindow, type SessionStats } from "./stats.js";
export type { ContextWindow, SessionStats } from "./stats.js";
import { SummaryError, estimateTokens, type CompactionResult } from "./compaction.js";
import { Agent, ProviderError, Storage } from "../agent.js";
import { readDbSession, readSession, type LoadOptions } from "./load.js";
import type { SessionStore } from "./storage.js";
import type { TokenUsage } from "../models/usage.js";
import type { Conversation, StreamEvent, ToolReply, ToolResult } from "../models/model.js";

import { ChatExchange, toolReply, type AgentMessage } from "./messages.js";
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
  result: Awaited<ReturnType<Agent["executeTool"]>> | ReturnType<Agent["skipTool"]>;
};

export type AgentEvent = RunEvent
  | { type: "compaction"; result: CompactionResult }
  | { type: "compaction_error"; message: string }
  | { type: "agent_start"; message: string }
  | { type: "turn_start"; turn: number }
  | { type: "turn_end"; turn: number; reason: string }
  | { type: "tool_execution_start"; call: ToolCall }
  | { type: "tool_execution_update"; call: ToolCall; partialResult: ToolResult }
  | { type: "tool_execution_complete"; call: ToolCall; result: Awaited<ReturnType<Agent["executeTool"]>> }
  | { type: "agent_end"; reason: string; error?: { code: string; status?: number } };

export type EventCallback = (event: AgentEvent) => void | Promise<void>;

export class AgentRuntime {
  private metrics = new SessionMetrics();
  private summary?: string;
  private history?: Conversation["history"];
  private readonly messages: AgentMessage[] = [];
  private chatting = false;
  private readonly active = new Set<AbortController>();
  private closed = false;
  private calls: ToolCall[] = [];

  constructor(private readonly agent: Agent) {}

  static loadSession(path: string, options: LoadOptions = {}): AgentRuntime {
    return AgentRuntime.fromSaved(readSession(path, options));
  }

  /** Resume a Storage.Db session on any process that can reach the store. */
  static async loadDbSession(store: SessionStore, sessionId: string, options: LoadOptions = {}): Promise<AgentRuntime> {
    return AgentRuntime.fromSaved(await readDbSession(store, sessionId, options));
  }

  private static fromSaved(saved: ReturnType<typeof readSession>): AgentRuntime {
    const runtime = new AgentRuntime(new Agent(saved.settings, saved.resume));
    runtime.summary = saved.summary;
    runtime.history = saved.history;
    runtime.metrics = saved.metrics;
    runtime.messages.push(...saved.messages);
    return runtime;
  }

  flush(): void {
    this.agent.flush();
  }

  /** Resolves once all session writes have reached storage. */
  flushed(): Promise<void> {
    return this.agent.flushed();
  }

  /** Flush the final partial batch once, after all runs have finished. */
  closeSession(): void {
    if (this.closed) return;
    if (this.active.size || this.chatting) throw new Error("Cannot close an active session");
    this.flush();
    this.closed = true;
  }

  /** Cancel all current operations on this runtime. Future runs start fresh. */
  abort(reason?: unknown): void {
    for (const controller of this.active) controller.abort(reason);
  }

  private begin(external?: AbortSignal) {
    if (this.closed) throw new Error("Session is closed");
    external?.throwIfAborted();
    const controller = new AbortController();
    const signal = external ? AbortSignal.any([controller.signal, external]) : controller.signal;
    this.active.add(controller);
    return { controller, signal };
  }

  get toolCalls(): readonly ToolCall[] {
    return this.calls.slice();
  }

  async executeTool(call: ToolCall, external?: AbortSignal) {
    const { controller, signal } = this.begin(external);
    try {
      return await this.agent.executeTool(call, signal);
    } finally {
      this.active.delete(controller);
    }
  }

  stream(message: string, signal?: AbortSignal): AsyncIterable<RuntimeEvent> {
    return this.withCancellation(signal, current =>
      this.collect(this.agent.stream(message, undefined, current, true), [], current));
  }

  /** Run tool rounds until the provider returns a terminal finish reason. */
  run(message: string, signal?: AbortSignal): AsyncIterable<RunEvent> {
    return this.withCancellation(signal, current => this.rounds(message, {}, current));
  }

  /** Start fresh without reading or changing the ongoing chat. */
  async execute(message: string, onEvent?: EventCallback, signal?: AbortSignal): Promise<void> {
    await this.dispatch(message, undefined, onEvent, signal);
  }

  /** Latest completed chat round only. Standalone executions report usage via events. */
  getContextUsage(): TokenUsage | undefined {
    return this.metrics.usage && { ...this.metrics.usage };
  }

  /** Takes effect on the next user message; a running turn keeps its model. */
  setModel(model: string, contextWindow?: number): void {
    this.agent.setModel(model, contextWindow);
  }

  setEffort(effort: Parameters<Agent["setEffort"]>[0]): void {
    this.agent.setEffort(effort);
  }

  /** 0 removes the limit, so the provider default applies. Takes effect on the next user message. */
  setMaxTokens(maxTokens: number): void {
    this.agent.setMaxTokens(maxTokens);
  }

  /** Includes a change not yet applied to a running turn. */
  getModel(): { model: string; generation: Agent["generation"]; contextWindow?: number; maxTokens?: number } {
    return this.agent.getModel();
  }

  getSystemPrompt(): string {
    return this.agent.assembledSystemPrompt;
  }

  getContextWindow(): ContextWindow {
    return this.metrics.window(this.agent.contextWindow, this.history);
  }

  getSessionStats(): SessionStats {
    return this.metrics.snapshot();
  }

  /** Snapshot of completed chat exchanges, excluding standalone executions. */
  async getMessages(): Promise<AgentMessage[]> {
    return structuredClone(this.messages);
  }

  /** Force a checkpoint if there is history outside the retained tail. */
  async compact(instructions?: string, external?: AbortSignal): Promise<CompactionResult | undefined> {
    if (this.chatting) throw new Error("Wait for the current chat to finish");
    const run = this.beginRun(external);
    this.chatting = true;
    try {
      const conversation = { history: this.history, summary: this.summary };
      const result = await this.agent.compact(conversation, run.signal, this.getContextWindow().used, instructions, 0);
      if (result) {
        this.history = conversation.history;
        this.summary = conversation.summary;
        this.metrics.record({ type: "compaction", result });
      }
      return result;
    } catch (error) {
      throw run.fail(error);
    } finally {
      this.chatting = false;
      run.close();
    }
  }

  /** Remember completed exchanges for the lifetime of this runtime. */
  async chat(message: string, onEvent?: EventCallback, signal?: AbortSignal): Promise<void> {
    if (this.chatting) throw new Error("Wait for the current chat to finish");
    this.chatting = true;
    try {
      const conversation: Conversation = { history: this.history, summary: this.summary };
      const exchange = new ChatExchange();
      const metrics = this.metrics.fork();
      await this.dispatch(message, conversation, event => {
        metrics.record(event);
        exchange.record(event);
        return onEvent?.(event);
      }, signal);
      this.messages.push(...exchange.messages);
      this.history = conversation.history;
      this.summary = conversation.summary;
      this.metrics = metrics;
    } finally {
      this.chatting = false;
    }
  }

  private async dispatch(message: string, conversation: Conversation | undefined, onEvent?: EventCallback, signal?: AbortSignal) {
    const run = this.beginRun(signal);
    let turn: number | undefined;
    let ended = false;
    const emit: EventCallback = event => {
      if (event.type === "turn_start") turn = event.turn;
      if (event.type === "turn_end") turn = undefined;
      if (event.type === "agent_end") ended = true;
      return onEvent?.(event);
    };
    try {
      for await (const event of this.rounds(message, conversation ?? {}, run.signal, emit, !!conversation)) {
        run.signal.throwIfAborted();
        await emit(event);
        run.signal.throwIfAborted();
      }
      if (!conversation) run.detach();
    } catch (error) {
      const failure = run.fail(error);
      if (!ended) {
        const timeout = failure instanceof Error && failure.name === "TimeoutError";
        const aborted = run.signal.aborted && !timeout;
        const reason = aborted ? "aborted" : "error";
        const info = failure instanceof ProviderError
          ? { code: failure.code, status: failure.status }
          : { code: timeout ? "timeout" : "runtime" };
        // A failing listener must not hide the original error or prevent the final event.
        if (turn !== undefined) {
          try { await emit({ type: "turn_end", turn, reason }); } catch { /* preserve failure */ }
        }
        try {
          await emit({ type: "agent_end", reason, ...(!aborted && { error: info }) });
        } catch { /* preserve failure */ }
      }
      throw failure;
    } finally {
      run.close();
    }
  }

  private beginRun(external?: AbortSignal) {
    if (this.active.size && this.agent.storage !== Storage.None) {
      throw new Error("Finish the current stored run first");
    }
    const { controller, signal } = this.begin(external);
    const rollback = this.agent.checkpoint();
    return {
      signal,
      close: () => this.active.delete(controller),
      detach: () => rollback?.("standalone"),
      fail(error: unknown) {
        rollback?.(signal.aborted && signal.reason?.name !== "TimeoutError" ? "aborted" : "failed");
        return signal.aborted ? signal.reason : error;
      },
    };
  }

  private async *withCancellation<T>(external: AbortSignal | undefined, start: (signal: AbortSignal) => AsyncIterable<T>) {
    const run = this.beginRun(external);
    try {
      for await (const event of start(run.signal)) {
        run.signal.throwIfAborted();
        yield event;
        run.signal.throwIfAborted();
      }
      run.signal.throwIfAborted();
    } catch (error) {
      throw run.fail(error);
    } finally {
      run.close();
    }
  }

  private async *rounds(message: string, conversation: Conversation, signal: AbortSignal, listener?: EventCallback, chat = false): AsyncIterable<RunEvent> {
    const emit: EventCallback = async event => {
      signal.throwIfAborted();
      await listener?.(event);
      signal.throwIfAborted();
    };
    await emit({ type: "agent_start", message });
    let turn = 0;
    let events = this.agent.stream(message, conversation, signal, !chat);
    while (true) {
      turn++;
      await emit({ type: "turn_start", turn });
      const calls: ToolCall[] = [];
      let tokens: number | undefined;
      const compact = async (replies?: ToolReply[]) => {
        if (!chat || !conversation.history || !Number.isFinite(this.agent.compactor.threshold)) return;
        const count = tokens === undefined ? estimateTokens(conversation.history.messages)
          : tokens + (replies ? estimateTokens(replies) : 0);
        if (count <= this.agent.compactor.threshold) return;
        let result;
        try {
          result = await this.agent.compact(conversation, signal, count);
        } catch (error) {
          signal.throwIfAborted();
          if (!(error instanceof SummaryError)) throw error;
          await emit({ type: "compaction_error", message: String(error) });
          return;
        }
        if (result) await emit({ type: "compaction", result });
      };
      let reason: string | undefined;
      for await (const event of this.collect(events, calls, signal)) {
        if (event.type === "usage") tokens = event.usage.context;
        if (event.type === "finish") reason = event.reason;
        else yield event;
      }
      if (!reason) throw new Error("Missing finish reason");
      if (reason !== "tool_calls" && reason !== "tool_use") {
        await compact();
        await emit({ type: "turn_end", turn, reason });
        yield { type: "finish", reason };
        await emit({ type: "agent_end", reason });
        return;
      }
      if (!calls.length) throw new Error("Tool round ended without a call");

      let terminated = false;
      const replies: ToolReply[] = [];
      for (const batch of this.batches(calls)) {
        if (terminated) {
          // Providers require one reply per requested call, even for skipped work.
          for (const call of batch) {
            const result = this.agent.skipTool(call);
            replies.push(toolReply(call.id, result));
            yield { type: "tool_result", call, result };
          }
          continue;
        }
        for (const call of batch) await emit({ type: "tool_execution_start", call });
        const results = await this.executeWithUpdates(batch, signal, listener && emit);
        for (const [index, result] of results.entries()) {
          const call = batch[index];
          if (result.status === "executed" && this.agent.terminatesRun(call.name)) terminated = true;
          replies.push(toolReply(call.id, result));
          yield { type: "tool_result", call, result };
        }
      }
      if (terminated) {
        // Native providers attach replies synchronously. The next request is lazy.
        conversation.next?.(replies);
        conversation.next = undefined;
        reason = "tool_termination";
        await emit({ type: "turn_end", turn, reason });
        yield { type: "finish", reason };
        await emit({ type: "agent_end", reason });
        return;
      }
      await emit({ type: "turn_end", turn, reason });
      events = this.agent.continueWithTools(conversation, replies, signal);
      await compact(replies);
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

  private async executeWithUpdates(batch: ToolCall[], signal: AbortSignal, emit?: EventCallback) {
    if (!emit) return this.agent.executeBatch(batch, signal);
    // A tool may publish several updates without waiting for the listener.
    let updates = Promise.resolve();
    let active = true;
    try {
      return await this.agent.executeBatch(batch, signal, (call, partialResult) => {
        if (!active || signal.aborted) return;
        updates = updates.then(() => emit({ type: "tool_execution_update", call, partialResult }));
        // Observe rejections immediately, then propagate them when the queue drains.
        updates.catch(() => {});
      }, batch.length > 1 ? (call, result) => {
        if (!active || signal.aborted) return;
        updates = updates.then(() => emit({ type: "tool_execution_complete", call, result }));
        updates.catch(() => {});
      } : undefined);
    } finally {
      active = false;
      await updates;
    }
  }

  private async *collect(events: AsyncIterable<StreamEvent>, calls: ToolCall[], signal: AbortSignal): AsyncIterable<RuntimeEvent> {
    this.calls = calls;
    for await (const event of events) {
      signal.throwIfAborted();
      if (event.type !== "tool_call") {
        yield event;
        continue;
      }
      if (!event.id) throw new Error("Provider returned a tool call without an ID");
      // Preserve malformed input for diagnostics. invokeTool rejects non-object arguments.
      let args: unknown;
      try { args = JSON.parse(event.arguments); } catch { args = event.arguments; }
      const call: ToolCall = { id: event.id, name: event.name, arguments: args };
      calls.push(call);
      yield { type: "tool_call", call };
    }
  }
}
