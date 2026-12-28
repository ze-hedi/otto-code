import { OpenAIModel } from "./openai.js";

/** DeepSeek exposes an OpenAI-compatible API. */
export class DeepSeekModel extends OpenAIModel {
  constructor() {
    super("https://api.deepseek.com", "DEEPSEEK_API_KEY");
  }
}
