import Anthropic from "@anthropic-ai/sdk";
import { getApiKey, validateModelConfig } from "./model.js";
import type { ModelApi, ModelConfig, Tool } from "./model.js";

export class AnthropicModel implements ModelApi {
  readonly client: Anthropic;
  private config?: ModelConfig;
  systemPrompt = "";
  tools: Anthropic.Tool[] = [];

  constructor() {
    this.client = new Anthropic({ apiKey: getApiKey("ANTHROPIC_API_KEY") });
  }

  set_config(config: ModelConfig): void {
    validateModelConfig(config);
    this.config = { ...config };
  }

  set_sys_prompt(prompt: string): void {
    this.systemPrompt = prompt;
  }

  set_tool(tool: Tool): void {
    const providerTool: Anthropic.Tool = {
      name: tool.name,
      description: tool.description,
      input_schema: { ...tool.parameters, type: "object" },
    };
    const index = this.tools.findIndex((existing) => existing.name === tool.name);
    if (index === -1) this.tools.push(providerTool);
    else this.tools[index] = providerTool;
  }

  async *stream(message: string): AsyncIterable<string> {
    if (!this.config) throw new Error("Model configuration is required");
    const { model, maxTokens } = this.config;
    const stream = this.client.messages.stream({
      model,
      max_tokens: maxTokens,
      ...(this.systemPrompt ? { system: this.systemPrompt } : {}),
      messages: [{ role: "user", content: message }],
      ...(this.tools.length ? { tools: this.tools } : {}),
    });
    for await (const event of stream) {
      if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
        yield event.delta.text;
      }
    }
  }
}
