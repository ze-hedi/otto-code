import { requestOptions, validateGenerationSettings, validateModelConfig } from "../utils/configs.js";
import type { ModelConfig } from "../utils/configs.js";
import { anthropicUsage } from "./usage.js";
import Anthropic from "@anthropic-ai/sdk";
import { getApiKey, toolParameters, toolSystemPrompt } from "./model.js";
import type { Conversation, ModelApi, StreamEvent, ToolInput } from "./model.js";

export class AnthropicModel implements ModelApi {
  readonly client: Anthropic;
  private config?: ModelConfig;
  systemPrompt = "";
  private assembled = false;
  private readonly toolInputs = new Map<string, ToolInput>();
  tools: Anthropic.Tool[] = [];

  constructor() {
    this.client = new Anthropic({ apiKey: getApiKey("ANTHROPIC_API_KEY") });
  }

  set_config(config: ModelConfig): void {
    validateModelConfig(config);
    validateGenerationSettings(config.generation, "anthropic");
    if (config.maxTokens === undefined) throw new Error("Anthropic requires maxTokens");
    if (config.generation?.thinking?.type === "enabled" && config.generation.thinking.budgetTokens! >= config.maxTokens) {
      throw new Error("Anthropic thinking budgetTokens must be less than maxTokens");
    }
    this.config = { ...config };
  }

  set_sys_prompt(prompt: string, assembled = false): void {
    this.assembled = assembled;
    this.systemPrompt = prompt;
  }

  set_tool(tool: ToolInput): void {
    const providerTool: Anthropic.Tool = {
      name: tool.name,
      description: tool.description,
      input_schema: { ...toolParameters(tool), type: "object" },
    };
    const index = this.tools.findIndex((existing) => existing.name === tool.name);
    if (index === -1) this.tools.push(providerTool);
    else this.tools[index] = providerTool;
    this.toolInputs.set(tool.name, tool);
  }

  stream(message: string, conversation?: Conversation, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    const history = conversation?.history;
    const previous = history?.format === "anthropic" ? history.messages : [];
    return this.request([...previous, { role: "user", content: message }], conversation, signal);
  }

  private async *request(messages: Anthropic.MessageParam[], conversation?: Conversation, signal?: AbortSignal): AsyncIterable<StreamEvent> {
    if (!this.config) throw new Error("Model configuration is required");
    const { model, maxTokens, generation: g = {} } = this.config;
    const systemPrompt = this.assembled ? this.systemPrompt : toolSystemPrompt(this.systemPrompt, this.toolInputs.values());
    const stream = this.client.messages.stream({
      model,
      max_tokens: maxTokens!,
      ...(g.temperature !== undefined && { temperature: g.temperature }),
      ...(g.topP !== undefined && { top_p: g.topP }),
      ...(g.topK !== undefined && { top_k: g.topK }),
      ...(g.stop !== undefined && { stop_sequences: typeof g.stop === "string" ? [g.stop] : g.stop }),
      ...(g.thinking !== undefined && { thinking: g.thinking.type === "enabled"
        ? { type: "enabled" as const, budget_tokens: g.thinking.budgetTokens! }
        : { type: "disabled" as const } }),
      ...(systemPrompt ? { system: systemPrompt } : {}),
      messages: [...messages],
      ...(this.tools.length ? { tools: this.tools } : {}),
    }, requestOptions(this.config, signal));
    const calls = new Map<number, { id: string; name: string; arguments: string }>();
    let stopReason: string | null = null;
    let finished = false;
    for await (const event of stream) {
      yield { type: "provider_event", provider: "anthropic", event };
      if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
        calls.set(event.index, { id: event.content_block.id, name: event.content_block.name, arguments: "" });
      } else if (event.type === "content_block_delta") {
        if (event.delta.type === "text_delta") yield { type: "text", text: event.delta.text };
        else if (event.delta.type === "thinking_delta") yield { type: "thinking", text: event.delta.thinking };
        else if (event.delta.type === "input_json_delta") {
          const call = calls.get(event.index);
          if (!call) throw new Error("Tool arguments arrived without a tool call");
          call.arguments += event.delta.partial_json;
        }
      } else if (event.type === "message_delta") {
        stopReason = event.delta.stop_reason ?? stopReason;
      } else if (event.type === "message_stop") {
        if (!stopReason) throw new Error("Anthropic stream ended without a stop reason");
        if (stopReason === "tool_use") {
          for (const call of calls.values()) {
            if (!call.arguments) call.arguments = "{}";
            yield { type: "tool_call", ...call };
          }
        }
        finished = true;
      }
    }
    if (!finished || !stopReason) throw new Error("Anthropic stream ended without a message stop");
    // The SDK merges cumulative output deltas into the final message.
    const assistant = await stream.finalMessage();
    const usage = assistant.usage && anthropicUsage.normalize(assistant.usage);
    if (usage) yield { type: "usage", usage };
    yield { type: "finish", reason: stopReason };
    if (conversation) {
      // Preserve the original content blocks, including signed thinking blocks.
      messages.push({ role: "assistant", content: assistant.content });
      if (stopReason !== "tool_use") {
        conversation.history = { format: "anthropic", messages };
        return;
      }
      conversation.next = results => {
        messages.push({ role: "user", content: results.map(result => ({
          type: "tool_result" as const, tool_use_id: result.id,
          content: result.content, is_error: result.blocked,
        })) });
        conversation.history = { format: "anthropic", messages };
        // Resolve history after the runtime has had a chance to compact the tool round.
        return { [Symbol.asyncIterator]: () => {
          const history = conversation.history;
          if (history?.format !== "anthropic") throw new Error("Missing tool history");
          return this.request(history.messages, conversation, signal)[Symbol.asyncIterator]();
        } };
      };
    }
  }
}
