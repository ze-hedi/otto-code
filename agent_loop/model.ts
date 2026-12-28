import "dotenv/config";

export function getApiKey(name: string): string {
  const key = process.env[name];
  if (!key?.trim()) throw new Error(`${name} is missing`);
  return key;
}

/** A tool described using JSON Schema, independent of any provider. */
export interface Tool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ModelConfig {
  model: string;
  maxTokens: number;
}

export function validateModelConfig(config: ModelConfig): void {
  if (!config.model.trim()) throw new Error("A model name is required");
  if (!Number.isInteger(config.maxTokens) || config.maxTokens <= 0) {
    throw new Error("maxTokens must be a positive integer");
  }
}

/** Configuration shared by model providers. */
export interface ModelApi {
  set_config(config: ModelConfig): void;
  set_sys_prompt(prompt: string): void;
  set_tool(tool: Tool): void;
  stream(message: string): AsyncIterable<string>;
}
