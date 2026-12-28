import { AnthropicModel } from "./anthropic.js";
import { DeepSeekModel } from "./deepseek.js";
import { OpenAIModel } from "./openai.js";
import { OpenRouterModel } from "./openrouter.js";
import { validateModelConfig } from "./model.js";
import type { ModelApi, StreamEvent, ToolInput } from "./model.js";

export interface AgentSettings {
  model: string;
  maxTokens: number;
  systemPrompt?: string;
  tools?: ToolInput[];
}

/** Makes a single streaming model request per call. */
export class Agent {
  private readonly model: ModelApi;
  private readonly tools = new Map<string, ToolInput>();

  constructor(settings: AgentSettings) {
    const separator = settings.model.indexOf("/");
    const provider = settings.model.slice(0, separator);
    const model = settings.model.slice(separator + 1);
    if (separator <= 0 || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*(\/[a-zA-Z0-9][a-zA-Z0-9._:-]*)*$/.test(model)) {
      throw new Error('Model must use the format "provider/model"');
    }
    validateModelConfig({ model, maxTokens: settings.maxTokens });

    switch (provider) {
      case "openai": this.model = new OpenAIModel(); break;
      case "anthropic": this.model = new AnthropicModel(); break;
      case "openrouter": this.model = new OpenRouterModel(); break;
      case "deepseek": this.model = new DeepSeekModel(); break;
      default: throw new Error(`Unknown model provider: ${provider}`);
    }

    this.model.set_config({ model, maxTokens: settings.maxTokens });
    if (settings.systemPrompt !== undefined) this.model.set_sys_prompt(settings.systemPrompt);
    for (const tool of settings.tools ?? []) this.set_tool(tool);
  }

  set_tool(tool: ToolInput): void {
    this.model.set_tool(tool);
    this.tools.set(tool.name, tool);
  }

  stream(message: string): AsyncIterable<StreamEvent> {
    return this.model.stream(message);
  }
}
