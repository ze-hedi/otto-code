import type Anthropic from "@anthropic-ai/sdk";
import type OpenAI from "openai";
import type { Conversation } from "../models/model.js";

type History = NonNullable<Conversation["history"]>;
type OpenAIMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;

/** Rewrites native history for another provider's model. Thinking is dropped: it cannot be replayed elsewhere. */
export function convertHistory(history: History, model: string): History {
  const anthropic = model.startsWith("anthropic/");
  if (history.format === "anthropic") return anthropic ? history : { format: "openai", messages: toOpenAI(history.messages) };
  if (anthropic) return { format: "anthropic", messages: toAnthropic(history.messages) };
  // DeepSeek replays reasoning_content on tool calls; other OpenAI-style APIs do not accept it.
  if (model.startsWith("deepseek/")) return history;
  return { format: "openai", messages: history.messages.map(message => {
    if (message.role !== "assistant" || !("reasoning_content" in message)) return message;
    const { reasoning_content: _, ...rest } = message as OpenAIMessage & { reasoning_content?: string };
    return rest;
  }) };
}

const text = (content: unknown) => typeof content === "string" ? content
  : Array.isArray(content) ? content.filter(part => part.type === "text").map(part => part.text).join("") : "";

function toAnthropic(messages: OpenAIMessage[]): Anthropic.MessageParam[] {
  const result: Anthropic.MessageParam[] = [];
  let results: Anthropic.ToolResultBlockParam[] = [];
  const flushResults = () => {
    if (results.length) result.push({ role: "user", content: results });
    results = [];
  };
  for (const message of messages) {
    if (message.role === "tool") {
      results.push({ type: "tool_result", tool_use_id: message.tool_call_id, content: text(message.content) });
      continue;
    }
    flushResults();
    if (message.role === "user") result.push({ role: "user", content: text(message.content) });
    else if (message.role === "assistant") {
      const content: Anthropic.ContentBlockParam[] = [];
      const body = text(message.content);
      if (body) content.push({ type: "text", text: body });
      for (const call of message.tool_calls ?? []) {
        if (call.type !== "function") continue;
        let input: unknown;
        try { input = JSON.parse(call.function.arguments || "{}"); } catch { input = {}; }
        content.push({ type: "tool_use", id: call.id, name: call.function.name, input });
      }
      if (content.length) result.push({ role: "assistant", content });
    }
  }
  flushResults();
  return result;
}

function toOpenAI(messages: Anthropic.MessageParam[]): OpenAIMessage[] {
  const result: OpenAIMessage[] = [];
  for (const message of messages) {
    const blocks = typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
    if (message.role === "user") {
      for (const block of blocks) {
        if (block.type === "tool_result") result.push({ role: "tool", tool_call_id: block.tool_use_id, content: text(block.content) });
      }
      const body = text(blocks);
      if (body) result.push({ role: "user", content: body });
      continue;
    }
    const calls = blocks.filter(block => block.type === "tool_use");
    const body = text(blocks);
    result.push({ role: "assistant", content: calls.length ? body || null : body,
      ...(calls.length && { tool_calls: calls.map(call => ({ id: call.id, type: "function" as const,
        function: { name: call.name, arguments: JSON.stringify(call.input) } })) }) });
  }
  return result;
}
