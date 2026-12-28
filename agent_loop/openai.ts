import OpenAI from "openai";
import { getApiKey, toolParameters, toolSystemPrompt, validateModelConfig } from "./model.js";
import type { ModelApi, ModelConfig, StreamEvent, ToolInput } from "./model.js";

/** OpenAI-compatible configuration, also used by OpenRouter. */
export class OpenAIModel implements ModelApi {
  protected readonly provider: string = "openai";
  readonly client: OpenAI;
  private config?: ModelConfig;
  systemPrompt = "";
  private readonly toolInputs = new Map<string, ToolInput>();
  tools: OpenAI.Chat.Completions.ChatCompletionTool[] = [];

  constructor(baseURL?: string, apiKeyEnv = "OPENAI_API_KEY") {
    const apiKey = getApiKey(apiKeyEnv);
    this.client = new OpenAI({ apiKey, ...(baseURL ? { baseURL } : {}) });
  }

  set_config(config: ModelConfig): void {
    validateModelConfig(config);
    this.config = { ...config };
  }

  set_sys_prompt(prompt: string): void {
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

  async *stream(message: string): AsyncIterable<StreamEvent> {
    if (!this.config) throw new Error("Model configuration is required");
    const { model, maxTokens } = this.config;
    const systemPrompt = toolSystemPrompt(this.systemPrompt, this.toolInputs.values());
    const stream = await this.client.chat.completions.create({
      model,
      max_tokens: maxTokens,
      messages: [
        ...(systemPrompt ? [{ role: "system" as const, content: systemPrompt }] : []),
        { role: "user", content: message },
      ],
      ...(this.tools.length ? { tools: this.tools } : {}),
      stream: true,
    });
    const calls = new Map<number, { id: string; name: string; arguments: string }>();
    let finished = false;
    for await (const chunk of stream) {
      yield { type: "provider_event", provider: this.provider, event: chunk };
      const error = (chunk as unknown as { error?: { message?: string } }).error;
      if (error) throw new Error(error.message ?? `${this.provider} stream failed`);
      const choice = chunk.choices[0];
      if (!choice) continue;
      const delta = choice.delta;
      yield* this.reasoningEvents(delta);
      if (delta.content) yield { type: "text", text: delta.content };
      for (const call of delta.tool_calls ?? []) {
        const current = calls.get(call.index) ?? { id: "", name: "", arguments: "" };
        if (call.id) current.id += call.id;
        if (call.function?.name) current.name += call.function.name;
        if (call.function?.arguments) current.arguments += call.function.arguments;
        calls.set(call.index, current);
      }
      if (choice.finish_reason && !finished) {
        finished = true;
        const reason: string = choice.finish_reason;
        if (reason === "error") throw new Error(`${this.provider} stream failed`);
        if (choice.finish_reason === "tool_calls") {
          for (const call of calls.values()) {
            if (!call.id || !call.name) throw new Error("Incomplete tool call");
            try { JSON.parse(call.arguments); } catch { throw new Error(`Invalid tool arguments for ${call.name}`); }
            yield { type: "tool_call", ...call };
          }
        }
        yield { type: "finish", reason: choice.finish_reason };
      }
    }
    if (!finished) throw new Error(`${this.provider} stream ended without a finish reason`);
  }
}
