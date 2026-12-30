import { requestOptions, validateGenerationSettings, validateModelConfig } from "../utils/configs.js";
import { providerMessage } from "../utils/errors.js";
import type { ModelConfig } from "../utils/configs.js";
import { openaiUsage, type TokenUsage } from "./usage.js";
import OpenAI from "openai";
import { getApiKey, toolParameters, toolSystemPrompt } from "./model.js";
import type { Conversation, ModelApi, StreamEvent, ToolInput } from "./model.js";

/** OpenAI-compatible configuration, also used by OpenRouter. */
export class OpenAIModel implements ModelApi {
  protected readonly provider: string = "openai";
  protected readonly usageAdapter = openaiUsage;
  readonly client: OpenAI;
  private config?: ModelConfig;
  systemPrompt = "";
  private assembled = false;
  private readonly toolInputs = new Map<string, ToolInput>();
  tools: OpenAI.Chat.Completions.ChatCompletionTool[] = [];

  constructor(baseURL?: string, apiKeyEnv = "OPENAI_API_KEY") {
    const apiKey = getApiKey(apiKeyEnv);
    this.client = new OpenAI({ apiKey, ...(baseURL ? { baseURL } : {}) });
  }

  set_config(config: ModelConfig): void {
    validateModelConfig(config);
    validateGenerationSettings(config.generation, this.provider);
    this.config = { ...config };
  }

  set_sys_prompt(prompt: string, assembled = false): void {
    this.assembled = assembled;
    this.systemPrompt = prompt;
  }

  set_tool(tool: ToolInput): void {
    const providerTool: OpenAI.Chat.Completions.ChatCompletionTool = {
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: toolParameters(tool) },
    };
    const index = this.tools.findIndex((existing) => existing.function.name === tool.name);
    if (index === -1) this.tools.push(providerTool);
    else this.tools[index] = providerTool;
    this.toolInputs.set(tool.name, tool);
  }

  protected reasoningEvents(_delta: unknown): StreamEvent[] {
    return [];
  }

  stream(message: string, conversation?: Conversation, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const history = conversation?.history;
    const previous = history?.format === "openai" ? history.messages : [];
    return this.request([...previous, { role: "user", content: message }], conversation, signal);
  }

  private async *request(messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[], conversation?: Conversation, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    if (!this.config) throw new Error("Model configuration is required");
    const { model, maxTokens, generation: g = {} } = this.config;
    const options = {
      ...(g.temperature !== undefined && { temperature: g.temperature }),
      ...(g.topP !== undefined && { top_p: g.topP }),
      ...(g.topK !== undefined && { top_k: g.topK }),
      ...(g.frequencyPenalty !== undefined && { frequency_penalty: g.frequencyPenalty }),
      ...(g.presencePenalty !== undefined && { presence_penalty: g.presencePenalty }),
      ...(g.repetitionPenalty !== undefined && { repetition_penalty: g.repetitionPenalty }),
      ...(g.minP !== undefined && { min_p: g.minP }),
      ...(g.topA !== undefined && { top_a: g.topA }),
      ...(g.seed !== undefined && { seed: g.seed }),
      ...(g.stop !== undefined && { stop: g.stop }),
      ...(g.logprobs !== undefined && { logprobs: g.logprobs }),
      ...(g.topLogprobs !== undefined && { top_logprobs: g.topLogprobs }),
      ...(g.logitBias !== undefined && { logit_bias: g.logitBias }),
      // The compatible providers support newer effort values than this SDK's types.
      ...(g.reasoningEffort !== undefined && { reasoning_effort: g.reasoningEffort as OpenAI.ReasoningEffort }),
      ...(g.thinking !== undefined && { thinking: { type: g.thinking.type } }),
    };
    const systemPrompt = this.assembled ? this.systemPrompt : toolSystemPrompt(this.systemPrompt, this.toolInputs.values());
    const stream = await this.client.chat.completions.create({
      model,
      ...(maxTokens !== undefined && (this.provider === "openai" ? { max_completion_tokens: maxTokens } : { max_tokens: maxTokens })),
      ...options,
      messages: [
        ...(systemPrompt ? [{ role: "system" as const, content: systemPrompt }] : []),
        ...messages,
      ],
      ...(this.tools.length ? { tools: this.tools } : {}),
      stream: true,
      ...(this.provider === "openai" && { stream_options: { include_usage: true } }),
    }, requestOptions(this.config, signal));
    const calls = new Map<number, { id: string; name: string; arguments: string }>();
    let text = "";
    let reasoning = "";
    const details: unknown[] = [];
    let finishReason: string | undefined;
    let usage: TokenUsage | undefined;
    for await (const chunk of stream) {
      // Check before yielding so an error-only first chunk leaves the attempt retryable.
      const error = (chunk as unknown as { error?: { message?: string; code?: unknown } }).error;
      if (error) {
        const status = typeof error.code === "number" ? error.code : undefined;
        throw Object.assign(new Error(providerMessage(error.message ?? `${this.provider} stream failed`, error)), { status });
      }
      yield { type: "provider_event", provider: this.provider, event: chunk };
      // OpenAI can send usage after the finish reason with an empty choices array.
      if (chunk.usage) usage = this.usageAdapter.normalize(chunk.usage);
      const choice = chunk.choices[0];
      if (!choice) continue;
      const delta = choice.delta;
      if (conversation) {
        text += delta.content ?? "";
        const extra = delta as { reasoning_content?: string; reasoning_details?: unknown[] };
        reasoning += extra.reasoning_content ?? "";
        if (extra.reasoning_details) details.push(...extra.reasoning_details);
      }
      yield* this.reasoningEvents(delta);
      if (delta.content) yield { type: "text", text: delta.content };
      for (const call of delta.tool_calls ?? []) {
        const current = calls.get(call.index) ?? { id: "", name: "", arguments: "" };
        if (call.id) current.id += call.id;
        if (call.function?.name) current.name += call.function.name;
        if (call.function?.arguments) current.arguments += call.function.arguments;
        calls.set(call.index, current);
      }
      if (choice.finish_reason && !finishReason) {
        finishReason = choice.finish_reason;
        const reason: string = choice.finish_reason;
        if (reason === "error") throw new Error(`${this.provider} stream failed`);
        if (choice.finish_reason === "tool_calls") {
          if (conversation) {
            messages.push({
              role: "assistant", content: text || null,
              ...(reasoning && { reasoning_content: reasoning }),
              ...(details.length && { reasoning_details: details }),
              tool_calls: Array.from(calls.values(), ({ id, name, arguments: args }) => ({
                id, type: "function" as const, function: { name, arguments: args },
              })),
            });
            conversation.next = results => {
              for (const result of results) {
                messages.push({ role: "tool", tool_call_id: result.id, content: result.content });
              }
              conversation.history = { format: "openai", messages };
              // Resolve history after the runtime has had a chance to compact the tool round.
              return { [Symbol.asyncIterator]: () => {
                const history = conversation.history;
                if (history?.format !== "openai") throw new Error("Missing tool history");
                return this.request(history.messages, conversation, signal)[Symbol.asyncIterator]();
              } };
            };
          }
          for (const call of calls.values()) {
            if (!call.id || !call.name) throw new Error("Incomplete tool call");
            yield { type: "tool_call", ...call };
          }
        } else if (conversation) {
          messages.push({ role: "assistant", content: text });
          conversation.history = { format: "openai", messages };
        }
      }
    }
    if (!finishReason) throw new Error(`${this.provider} stream ended without a finish reason`);
    if (usage) yield { type: "usage", usage };
    yield { type: "finish", reason: finishReason };
  }
}
