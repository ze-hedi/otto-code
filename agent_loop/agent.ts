import { Compactor, estimateTokens, type SummaryRequest } from "./utils/compaction.js";
export type { CompactionSettings, CompactionResult, SummaryRequest } from "./utils/compaction.js";
import { Value } from "@sinclair/typebox/value";
import { ProviderError, RETRYABLE_CODES } from "./utils/errors.js";
export { ProviderError } from "./utils/errors.js";
import { SessionLog, Storage, type ResumePoint } from "./utils/storage.js";
import { toolSystemPrompt } from "./models/model.js";
export { Storage } from "./utils/storage.js";
export type { SessionInfo, SessionStore } from "./utils/storage.js";
import { AnthropicModel } from "./models/anthropic.js";
import { DeepSeekModel } from "./models/deepseek.js";
import { OpenAIModel } from "./models/openai.js";
import { OpenRouterModel } from "./models/openrouter.js";
import { validateModelConfig } from "./utils/configs.js";
import type { AgentSettings, GenerationSettings, ModelConfig } from "./utils/configs.js";
import { convertHistory } from "./utils/history.js";
import type { Conversation, ModelApi, ToolReply, StreamEvent, ToolInput } from "./models/model.js";
import type { ToolResult } from "./models/model.js";
import type { ToolCall } from "./utils/runtime.js";
import { Guardrails } from "./utils/guardrails.js";
import { loadSkills, skillSystemPrompt } from "./utils/skills.js";
import { createSubagentTools, subagentSystemPrompt } from "./patterns/subagents.js";
import { FileLocks } from "./utils/file-locks.js";

export type { TokenUsage, UsageAdapter } from "./models/usage.js";
export type { AgentSettings } from "./utils/configs.js";

/** Makes a single streaming model request per call. */
export class Agent {
  contextWindow?: number;
  compactor: Compactor;
  private readonly compaction?: AgentSettings["compaction"];
  private readonly summarize: (request: SummaryRequest) => Promise<string>;
  readonly storage: Storage;
  private readonly log?: SessionLog;
  private streaming = false;
  readonly guardrails: Guardrails;
  private model: ModelApi;
  private config: ModelConfig;
  private modelName: string;
  /** A model, effort or max tokens change waiting for the next user message, so a running turn keeps its provider. */
  private pending?: { model: string; generation?: GenerationSettings; maxTokens?: number };
  private readonly tools = new Map<string, ToolInput>();
  private readonly maxRetries: number;
  readonly systemPrompt: string;
  /** The prompt the model receives, including injected skills, subagents, and tool guidelines. */
  readonly assembledSystemPrompt: string;

  constructor(settings: AgentSettings, resume?: ResumePoint) {
    if (settings.contextWindow !== undefined && (!Number.isSafeInteger(settings.contextWindow) || settings.contextWindow <= 0)) {
      throw new Error("contextWindow must be a positive integer");
    }
    this.contextWindow = settings.contextWindow;
    this.compaction = settings.compaction;
    this.compactor = new Compactor(settings.contextWindow, settings.compaction);
    this.summarize = async ({ systemPrompt, prompt, maxTokens, signal, reportUsage }) => {
      const agent = new Agent({ model: this.modelName, maxTokens, systemPrompt,
        maxRetries: settings.maxRetries, timeoutMs: settings.timeoutMs });
      let text = "";
      for await (const event of agent.stream(prompt, undefined, signal)) {
        if (event.type === "usage") reportUsage?.(event.usage);
        if (event.type === "text") text += event.text;
        if (event.type === "finish" && !["stop", "end_turn"].includes(event.reason)) {
          throw new Error("Incomplete summary: " + event.reason);
        }
      }
      return text;
    };
    this.guardrails = new Guardrails(settings.guardrails);
    this.maxRetries = settings.maxRetries ?? 3;
    this.modelName = settings.model;
    const { config, api } = Agent.modelApi(settings.model, { maxTokens: settings.maxTokens, generation: settings.generation,
      maxRetries: settings.maxRetries, timeoutMs: settings.timeoutMs });
    this.config = config;
    this.model = api;

    const subagentTools = createSubagentTools(settings.subagents ?? [], settings.storage && settings.storage !== Storage.None
      ? toolCallId => this.log?.subagentStorage(toolCallId) : undefined, settings.fileLocks ?? { locks: new FileLocks(), owner: "main" });
    const configuredTools = settings.tools ?? [];
    const names = new Set(configuredTools.map(tool => tool.name));
    for (const tool of subagentTools) {
      if (names.has(tool.name)) throw new Error(`Subagent name conflicts with a tool: ${tool.name}`);
      names.add(tool.name);
    }
    this.systemPrompt = resume ? settings.systemPrompt ?? "" : subagentSystemPrompt(
      skillSystemPrompt(settings.systemPrompt ?? "", loadSkills(settings.skills)), settings.subagents ?? []);
    if (this.systemPrompt) this.model.set_sys_prompt(this.systemPrompt, !!resume);
    for (const tool of [...configuredTools, ...subagentTools]) this.set_tool(tool);
    this.assembledSystemPrompt = resume ? this.systemPrompt : toolSystemPrompt(this.systemPrompt, this.tools.values());
    this.storage = settings.storage ?? Storage.None;
    if (this.storage !== Storage.None) {
      this.log = new SessionLog(settings, this.assembledSystemPrompt, resume);
    }
  }

  private static modelApi(name: string, settings: Omit<ModelConfig, "model">): { config: ModelConfig; api: ModelApi } {
    const separator = name.indexOf("/");
    const provider = name.slice(0, separator);
    const model = name.slice(separator + 1);
    if (separator <= 0 || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*(\/[a-zA-Z0-9][a-zA-Z0-9._:-]*)*$/.test(model)) {
      throw new Error('Model must use the format "provider/model"');
    }
    const config = { ...settings, model };
    validateModelConfig(config);
    let api: ModelApi;
    switch (provider) {
      case "openai": api = new OpenAIModel(); break;
      case "anthropic": api = new AnthropicModel(); break;
      case "openrouter": api = new OpenRouterModel(); break;
      case "deepseek": api = new DeepSeekModel(); break;
      default: throw new Error(`Unknown model provider: ${provider}`);
    }
    api.set_config(config);
    return { config, api };
  }

  /** The model the next user message goes to. */
  get modelId(): string {
    return this.pending?.model ?? this.modelName;
  }

  get generation(): GenerationSettings | undefined {
    return this.pending ? this.pending.generation : this.config.generation;
  }

  /** The output token limit; undefined means the provider default. */
  get maxTokens(): number | undefined {
    return this.pending ? this.pending.maxTokens : this.config.maxTokens;
  }

  /** The model, effort, context window and output limit the next user message goes to. */
  getModel(): { model: string; generation: GenerationSettings | undefined; contextWindow?: number; maxTokens?: number } {
    return { model: this.modelId, generation: this.generation, contextWindow: this.contextWindow, maxTokens: this.maxTokens };
  }

  /** Switches model from the next user message; history is converted when the provider format changes.
   * A context window, when given, applies at once so the context meter and compaction use it. */
  setModel(model: string, contextWindow?: number): void {
    if (contextWindow !== undefined && (!Number.isSafeInteger(contextWindow) || contextWindow <= 0)) {
      throw new Error("contextWindow must be a positive integer");
    }
    // Anthropic takes thinking budgets, not an effort level.
    const { reasoningEffort, ...rest } = this.generation ?? {};
    const generation = model.startsWith("anthropic/") ? rest : { ...rest, ...(reasoningEffort && { reasoningEffort }) };
    this.change(model, Object.keys(generation).length ? generation : undefined, contextWindow, this.maxTokens);
    if (contextWindow !== undefined) {
      this.contextWindow = contextWindow;
      this.compactor = new Compactor(contextWindow, this.compaction);
    }
  }

  setEffort(effort: NonNullable<GenerationSettings["reasoningEffort"]>): void {
    this.change(this.modelId, { ...this.generation, reasoningEffort: effort }, this.contextWindow, this.maxTokens);
  }

  /** Sets the output token limit from the next user message; 0 removes it so the provider default applies. */
  setMaxTokens(maxTokens: number): void {
    if (!Number.isSafeInteger(maxTokens) || maxTokens < 0) throw new Error("maxTokens must be a non-negative integer");
    this.change(this.modelId, this.generation, this.contextWindow, maxTokens === 0 ? undefined : maxTokens);
  }

  private change(model: string, generation: GenerationSettings | undefined, contextWindow: number | undefined,
    maxTokens: number | undefined): void {
    // Build once to validate; the real swap waits for the next user message.
    Agent.modelApi(model, { ...this.config, generation, maxTokens });
    this.pending = { model, generation, maxTokens };
    this.log?.settings(model, generation, contextWindow);
    if (!this.streaming) this.log?.flush();
  }

  private applyPending(conversation?: Conversation): void {
    if (!this.pending) return;
    const { model, generation, maxTokens } = this.pending;
    this.pending = undefined;
    const { config, api } = Agent.modelApi(model, { ...this.config, generation, maxTokens });
    if (this.assembledSystemPrompt) api.set_sys_prompt(this.assembledSystemPrompt, true);
    for (const tool of this.tools.values()) api.set_tool(tool);
    this.model = api;
    this.config = config;
    this.modelName = model;
    if (conversation?.history) conversation.history = convertHistory(conversation.history, model);
  }

  set_tool(tool: ToolInput): void {
    this.model.set_tool(tool);
    this.tools.set(tool.name, tool);
  }

  async compact(conversation: Conversation, signal: AbortSignal, tokens?: number, instructions?: string,
    keepRecentTokens?: number) {
    const history = conversation.history;
    if (!history) return;
    const checkpoint = await this.compactor.compact(history, conversation.summary,
      tokens ?? estimateTokens(history.messages), signal, this.summarize, instructions, keepRecentTokens);
    if (!checkpoint) return;
    signal.throwIfAborted();
    this.log?.compact({ type: "compaction", ...checkpoint });
    const { history: retained, ...result } = checkpoint;
    conversation.history = retained;
    conversation.summary = result.summary;
    return result;
  }

  stream(message: string, conversation?: Conversation, signal?: AbortSignal, standalone = false): AsyncIterable<StreamEvent> {
    this.applyPending(conversation);
    const events = this.providerStream(() => this.model.stream(message, conversation, signal), signal);
    return this.log ? this.recordStream(events, this.log, message, standalone) : events;
  }

  continueWithTools(conversation: Conversation, results: ToolReply[], signal?: AbortSignal): AsyncIterable<StreamEvent> {
    if (!conversation.next) throw new Error("Missing tool continuation");
    // next() appends the tool results once; its iterable starts a fresh request each time it is iterated.
    const continuation = conversation.next(results);
    const events = this.providerStream(() => continuation, signal);
    conversation.next = undefined;
    return this.log ? this.recordStream(events, this.log) : events;
  }

  /** Retries failed requests until output starts; later failures would duplicate streamed output. */
  private async *providerStream(request: () => AsyncIterable<StreamEvent>, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    for (let attempt = 1; ; attempt++) {
      let started = false;
      let failure: ProviderError;
      try {
        for await (const event of request()) {
          started = true;
          yield event;
        }
        return;
      } catch (error) {
        failure = error instanceof ProviderError ? error : new ProviderError(error);
      }
      if (started || signal?.aborted || attempt > this.maxRetries || !RETRYABLE_CODES.has(failure.code)) throw failure;
      // Exponential backoff with jitter, unless the server said how long to wait.
      const delayMs = Math.min(failure.retryAfterMs ?? 1000 * 2 ** (attempt - 1) * (0.8 + Math.random() * 0.4), 60_000);
      yield { type: "retry", attempt, maxRetries: this.maxRetries, delayMs: Math.round(delayMs),
        error: { code: failure.code, status: failure.status, message: failure.message } };
      await new Promise<void>((done, fail) => {
        const timer = setTimeout(() => { signal?.removeEventListener("abort", abort); done(); }, delayMs);
        const abort = () => { clearTimeout(timer); fail(signal!.reason); };
        signal?.addEventListener("abort", abort, { once: true });
      });
    }
  }

  private async *recordStream(events: AsyncIterable<StreamEvent>, log: SessionLog, message?: string, standalone = false): AsyncIterable<StreamEvent> {
    if (this.streaming) throw new Error("Finish the current stream before starting another stored turn");
    this.streaming = true;
    try {
      let finished = false;
      let recorded = false;
      if (message !== undefined) log.user(message, standalone);
      for await (const event of events) {
        // Preserve a round boundary even when the SDK returns neither text nor usage.
        if (event.type === "finish" && !recorded) log.event({ type: "text", text: "" });
        if (event.type === "retry") { yield event; continue; }
        if (event.type !== "provider_event") recorded = true;
        log.event(event);
        if (event.type === "finish" && !finished) {
          finished = true;
          log.completeTurn();
        }
        yield event;
      }
      if (!finished) log.completeTurn();
    } finally {
      this.streaming = false;
    }
  }

  checkpoint() {
    return this.log?.checkpoint();
  }

  flush(): void {
    this.log?.flush();
  }

  /** Resolves once all session writes have reached storage; rejects if any failed. */
  async flushed(): Promise<void> {
    await this.log?.flushed();
  }

  terminatesRun(name: string): boolean {
    return this.tools.get(name)?.terminate === true;
  }

  skipTool(call: ToolCall): { status: "skipped"; injectIntoContext: boolean; result: ToolResult } {
    const outcome = { status: "skipped" as const, injectIntoContext: true,
      result: { content: ["Skipped because a previous tool ended the run."] } };
    this.log?.toolResult(call, outcome);
    return outcome;
  }

  canRunInParallel(name: string): boolean {
    return this.tools.get(name)?.executionMode === "parallel";
  }

  async executeTool(call: ToolCall, signal?: AbortSignal, onUpdate?: (partial: ToolResult) => void) {
    const [result] = await this.executeBatch([call], signal, onUpdate && ((_, partial) => onUpdate(partial)));
    return result;
  }

  async executeBatch(calls: ToolCall[], signal?: AbortSignal, onUpdate?: (call: ToolCall, partial: ToolResult) => void,
    onComplete?: (call: ToolCall, result: Awaited<ReturnType<Agent["executeTool"]>>) => void) {
    if (calls.length > 1 && calls.some(call => !this.canRunInParallel(call.name))) {
      throw new Error("Only parallel tools may share a batch");
    }
    // Drain every started tool before releasing the session, even on failure.
    const settled = await Promise.allSettled(calls.map(call =>
      this.invokeTool(call, signal, onUpdate && (partial => onUpdate(call, partial)))
        .then(result => { onComplete?.(call, result); return result; })));
    signal?.throwIfAborted();
    for (const [index, outcome] of settled.entries()) {
      if (outcome.status === "rejected") continue;
      const result = outcome.value;
      this.log?.toolResult(calls[index], result);
    }
    return settled.map(outcome => {
      if (outcome.status === "rejected") throw outcome.reason;
      return outcome.value;
    });
  }

  private async invokeTool(call: ToolCall, signal?: AbortSignal, onUpdate?: (partial: ToolResult) => void): Promise<
    { status: "blocked"; reason?: string } | { status: "executed" | "error"; result: ToolResult; injectIntoContext: boolean }
  > {
    signal?.throwIfAborted();
    const tool = this.tools.get(call.name);
    let status: "error" | "executed" = "error";
    let result: ToolResult;
    const args = call.arguments;
    if (!tool) {
      result = { content: [`Unknown tool: ${call.name}`] };
    } else if (!args || typeof args !== "object" || Array.isArray(args)) {
      result = { content: ["Invalid tool arguments. Expected a JSON object."] };
    } else {
      const customIssue = tool.validateArguments?.(args);
      const typeboxIssue = !tool.validateArguments && tool.parameters && !Value.Check(tool.parameters, args)
        ? Value.Errors(tool.parameters, args).First() : undefined;
      if (customIssue || typeboxIssue) {
        result = { content: [customIssue ? `Invalid tool arguments: ${customIssue}`
          : `Invalid tool arguments at ${typeboxIssue?.path || "/"}: ${typeboxIssue?.message}`] };
      } else {
      const allowed = await this.guardrails.allowExecution(call, signal);
      if (allowed !== true) return { status: "blocked", ...allowed };
      signal?.throwIfAborted();
      try {
        result = await tool.execute(call.id, args, signal, onUpdate);
        status = result.isError ? "error" : "executed";
      } catch (error) {
        result = { content: [error instanceof Error ? error.message : "Tool execution failed."] };
      }
      }
    }
    // Apply the same disclosure policy to errors as to successful tool output.
    signal?.throwIfAborted();
    const injectIntoContext = await this.guardrails.allowContext(call, result, signal);
    signal?.throwIfAborted();
    return { status, result, injectIntoContext };
  }
}
