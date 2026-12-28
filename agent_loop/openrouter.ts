import { OpenAIModel } from "./openai.js";

/** OpenRouter exposes an OpenAI-compatible API. */
export class OpenRouterModel extends OpenAIModel {
  constructor() {
    super("https://openrouter.ai/api/v1", "OPENROUTER_API_KEY");
  }
}
