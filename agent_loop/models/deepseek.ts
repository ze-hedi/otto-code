import { deepseekUsage } from "./usage.js";
import { OpenAIModel } from "./openai.js";
import type { StreamEvent } from "./model.js";

/** DeepSeek exposes an OpenAI-compatible API. */
export class DeepSeekModel extends OpenAIModel {
  protected override readonly provider = "deepseek";
  protected override readonly usageAdapter = deepseekUsage;
  constructor() {
    super("https://api.deepseek.com", "DEEPSEEK_API_KEY");
  }

  protected override reasoningEvents(delta: unknown): StreamEvent[] {
    const text = (delta as { reasoning_content?: unknown }).reasoning_content;
    return typeof text === "string" && text ? [{ type: "thinking", text }] : [];
  }
}
