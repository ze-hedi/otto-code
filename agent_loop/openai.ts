import OpenAI from "openai";
import { getApiKey, validateModelConfig } from "./model.js";
import type { ModelApi, ModelConfig, Tool } from "./model.js";

/** OpenAI-compatible configuration, also used by OpenRouter. */
export class OpenAIModel implements ModelApi {
  readonly client: OpenAI;
  private config?: ModelConfig;
  systemPrompt = "";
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

  set_tool(tool: Tool): void {
    const providerTool: OpenAI.Chat.Completions.ChatCompletionTool = {
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    };
    const index = this.tools.findIndex((existing) => existing.function.name === tool.name);
    if (index === -1) this.tools.push(providerTool);
    else this.tools[index] = providerTool;
  }

  async *stream(message: string): AsyncIterable<string> {
    if (!this.config) throw new Error("Model configuration is required");
    const { model, maxTokens } = this.config;
    const stream = await this.client.chat.completions.create({
      model,
      max_tokens: maxTokens,
      messages: [
        ...(this.systemPrompt ? [{ role: "system" as const, content: this.systemPrompt }] : []),
        { role: "user", content: message },
      ],
      ...(this.tools.length ? { tools: this.tools } : {}),
      stream: true,
    });
    for await (const chunk of stream) {
      const text = chunk.choices[0]?.delta.content;
      if (text) yield text;
    }
  }
}
