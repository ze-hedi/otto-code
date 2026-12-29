import { openrouterUsage } from "./usage.js";
import { OpenAIModel } from "./openai.js";
import type { StreamEvent } from "./model.js";

/** OpenRouter exposes an OpenAI-compatible API. */
export class OpenRouterModel extends OpenAIModel {
  protected override readonly provider = "openrouter";
  protected override readonly usageAdapter = openrouterUsage;
  constructor() {
    super("https://openrouter.ai/api/v1", "OPENROUTER_API_KEY");
  }

  protected override reasoningEvents(delta: unknown): StreamEvent[] {
    const details = (delta as { reasoning_details?: unknown }).reasoning_details;
    if (!Array.isArray(details)) return [];
    const events: StreamEvent[] = [];
    for (const detail of details) {
      if (detail && typeof detail === "object") {
        const text = detail.type === "reasoning.text" ? detail.text
          : detail.type === "reasoning.summary" ? detail.summary : undefined;
        if (typeof text === "string" && text) events.push({ type: "thinking", text });
      }
    }
    return events;
  }
}
