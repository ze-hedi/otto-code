import { SessionLog, Storage, type ResumePoint } from "./utils/storage.js";
import { toolSystemPrompt } from "./models/model.js";
export { Storage } from "./utils/storage.js";
import { AnthropicModel } from "./models/anthropic.js";
import { DeepSeekModel } from "./models/deepseek.js";
import { OpenAIModel } from "./models/openai.js";
import { OpenRouterModel } from "./models/openrouter.js";
import { validateModelConfig } from "./utils/configs.js";
import type { AgentSettings } from "./utils/configs.js";
import type { Conversation, ModelApi, ToolReply, StreamEvent, ToolInput } from "./models/model.js";
import type { ToolResult } from "./models/model.js";
import type { ToolCall } from "./utils/runtime.js";
import { Guardrails } from "./utils/guardrails.js";

export type { AgentSettings } from "./utils/configs.js";

/** Makes a single streaming model request per call. */
export class Agent {
  readonly storage: Storage;
  private readonly log?: SessionLog;
  private streaming = false;
  readonly guardrails: Guardrails;
  private readonly model: ModelApi;
  private readonly tools = new Map<string, ToolInput>();

  constructor(settings: AgentSettings, resume?: ResumePoint) {
    this.guardrails = new Guardrails(settings.guardrails);
    const separator = settings.model.indexOf("/");
    const provider = settings.model.slice(0, separator);
    const model = settings.model.slice(separator + 1);
    if (separator <= 0 || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*(\/[a-zA-Z0-9][a-zA-Z0-9._:-]*)*$/.test(model)) {
      throw new Error('Model must use the format "provider/model"');
    }
    const config = { model, maxTokens: settings.maxTokens, generation: settings.generation,
      maxRetries: settings.maxRetries, timeoutMs: settings.timeoutMs };
    validateModelConfig(config);

    switch (provider) {
      case "openai": this.model = new OpenAIModel(); break;
      case "anthropic": this.model = new AnthropicModel(); break;
      case "openrouter": this.model = new OpenRouterModel(); break;
      case "deepseek": this.model = new DeepSeekModel(); break;
      default: throw new Error(`Unknown model provider: ${provider}`);
    }

    this.model.set_config(config);
    if (settings.systemPrompt !== undefined) this.model.set_sys_prompt(settings.systemPrompt, !!resume);
    for (const tool of settings.tools ?? []) this.set_tool(tool);
    this.storage = settings.storage ?? Storage.None;
    if (settings.storage === Storage.Disk) {
      this.log = new SessionLog(settings.storagePath, settings,
        toolSystemPrompt(settings.systemPrompt ?? "", this.tools.values()), resume);
    }
  }

  set_tool(tool: ToolInput): void {
    this.model.set_tool(tool);
    this.tools.set(tool.name, tool);
  }

  stream(message: string, conversation?: Conversation): AsyncIterable<StreamEvent> {
    const events = this.model.stream(message, conversation);
    return this.log ? this.recordStream(events, this.log, message) : events;
  }

  continueWithTools(conversation: Conversation, results: ToolReply[]): AsyncIterable<StreamEvent> {
    if (!conversation.next) throw new Error("Missing tool continuation");
    const events = conversation.next(results);
    conversation.next = undefined;
    return this.log ? this.recordStream(events, this.log) : events;
  }

  private async *recordStream(events: AsyncIterable<StreamEvent>, log: SessionLog, message?: string): AsyncIterable<StreamEvent> {
    if (this.streaming) throw new Error("Finish the current stream before starting another disk-backed turn");
    this.streaming = true;
    try {
      let finished = false;
      if (message !== undefined) log.user(message);
      for await (const event of events) {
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

  flush(): void {
    this.log?.flush();
  }

  canRunInParallel(name: string): boolean {
    return this.tools.get(name)?.executionMode === "parallel";
  }

  async executeTool(call: ToolCall, signal?: AbortSignal, onUpdate?: (partial: ToolResult) => void) {
    const [result] = await this.executeBatch([call], signal, onUpdate && ((_, partial) => onUpdate(partial)));
    return result;
  }

  async executeBatch(calls: ToolCall[], signal?: AbortSignal, onUpdate?: (call: ToolCall, partial: ToolResult) => void) {
    if (calls.length > 1 && calls.some(call => !this.canRunInParallel(call.name))) {
      throw new Error("Only parallel tools may share a batch");
    }
    // Drain every started tool before releasing the session, even on failure.
    const settled = await Promise.allSettled(calls.map(call =>
      this.invokeTool(call, signal, onUpdate && (partial => onUpdate(call, partial)))));
    for (const [index, outcome] of settled.entries()) {
      if (outcome.status === "rejected") continue;
      const result = outcome.value;
      if (result.status === "blocked") this.log?.toolResult(calls[index]);
      else this.log?.toolResult(calls[index], result.result, result.injectIntoContext);
    }
    return settled.map(outcome => {
      if (outcome.status === "rejected") throw outcome.reason;
      return outcome.value;
    });
  }

  private async invokeTool(call: ToolCall, signal?: AbortSignal, onUpdate?: (partial: ToolResult) => void): Promise<
    { status: "blocked" } | { status: "executed"; result: ToolResult; injectIntoContext: boolean }
  > {
    const tool = this.tools.get(call.name);
    if (!tool) throw new Error(`Unknown tool: ${call.name}`);
    if (signal?.aborted) throw signal.reason;
    if (!(await this.guardrails.allowExecution(call, signal))) {
      return { status: "blocked" };
    }
    if (signal?.aborted) throw signal.reason;
    const result = await tool.execute(call.id, call.arguments, signal, onUpdate);
    if (signal?.aborted) throw signal.reason;
    const injectIntoContext = await this.guardrails.allowContext(call, result, signal);
    return { status: "executed", result, injectIntoContext };
  }
}
