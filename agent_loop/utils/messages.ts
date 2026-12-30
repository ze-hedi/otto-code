import type { ToolReply } from "../models/model.js";
import type { AgentEvent, ToolCall, RunEvent } from "./runtime.js";

type TextBlock = { type: "text"; text: string };
type AssistantBlock = TextBlock | { type: "thinking"; thinking: string } | ({ type: "toolCall" } & ToolCall);

export type AgentMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: AssistantBlock[] }
  | { role: "toolResult"; toolCallId: string; toolName: string; content: TextBlock[]; isError: boolean };

function asText(value: unknown): TextBlock {
  if (typeof value === "object" && value && "text" in value && typeof value.text === "string") {
    return { type: "text", text: value.text };
  }
  return { type: "text", text: typeof value === "string" ? value : JSON.stringify(value) ?? "" };
}

/** Build the chat route's message format from one exchange, independent of provider. */
export class ChatExchange {
  readonly messages: AgentMessage[] = [];
  private blocks: AssistantBlock[] = [];

  record(event: AgentEvent): void {
    const last = this.blocks.at(-1);
    switch (event.type) {
      case "agent_start":
        this.messages.push({ role: "user", content: event.message });
        break;
      case "turn_start":
        this.blocks = [];
        this.messages.push({ role: "assistant", content: this.blocks });
        break;
      case "text":
        if (last?.type === "text") last.text += event.text;
        else this.blocks.push({ type: "text", text: event.text });
        break;
      case "thinking":
        if (last?.type === "thinking") last.thinking += event.text;
        else this.blocks.push({ type: "thinking", thinking: event.text });
        break;
      case "tool_call":
        this.blocks.push({ type: "toolCall", ...structuredClone(event.call) });
        break;
      case "tool_result": {
        const { call, result } = event;
        const content = result.status === "blocked" ? [refusal(result.reason)]
          : result.injectIntoContext ? result.result.content : ["Tool result withheld."];
        this.messages.push({
          role: "toolResult", toolCallId: call.id, toolName: call.name,
          content: content.map(asText), isError: result.status !== "executed",
        });
        break;
      }
    }
  }
}

function refusal(reason?: string): string {
  return reason ? `Tool execution refused by the user: ${reason}` : "Tool execution refused.";
}

/** Use identical provider replies for live execution and JSONL replay. */
export function toolReply(id: string, outcome: Extract<RunEvent, { type: "tool_result" }>["result"]): ToolReply {
  if (outcome.status === "blocked") return { id, blocked: true, content: refusal(outcome.reason) };
  if (!outcome.injectIntoContext) return { id, blocked: true, content: "Tool result withheld." };
  const failed = outcome.status !== "executed";
  const content = JSON.stringify(outcome.result.content);
  return { id, blocked: failed, content: failed ? "Tool error: " + content : content };
}
