import { RawPiAgent } from "../agents/raw-pi-agent.js";
import { randomUUID } from "crypto";
import { readFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";
import { readJsonl, toChatMessage } from "./load-errors.js";
import type { RawPiAgentConfig } from "../agents/pi-agent-configs.js";
import type { ChatMessage } from "./summarizer_agent.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export const TITLE_SYSTEM_PROMPT = readFileSync(resolve(__dirname, "./title-prompt.md"), "utf-8");

export const TITLE_DEFAULT_MODEL = "anthropic/claude-haiku-4-5";

const MAX_MESSAGE_CHARS = 2000;

/** First user message and first assistant message with text, from a session JSONL. */
export function firstExchange(sessionPath: string): ChatMessage[] {
  const messages = readJsonl(sessionPath)
    .map(toChatMessage)
    .filter((m): m is ChatMessage => m !== null && m.content.trim() !== "");
  const user = messages.find((m) => m.role === "user");
  const assistant = messages.find((m) => m.role === "assistant");
  return [user, assistant].filter((m): m is ChatMessage => m !== undefined);
}

export interface TitleAgentConfig {
  model?: string;
  systemPrompt?: string;
  thinkingLevel?: RawPiAgentConfig["thinkingLevel"];
}

export async function runTitleAgent(
  messages: ChatMessage[],
  config: TitleAgentConfig = {}
): Promise<string> {
  const agent = new RawPiAgent({
    name: "titler",
    model: config.model ?? TITLE_DEFAULT_MODEL,
    systemPrompt: config.systemPrompt ?? TITLE_SYSTEM_PROMPT,
    thinkingLevel: config.thinkingLevel ?? "off",
    builtInTools: [],
    playground: process.cwd(),
    tools: [],
  });

  // A fresh key per call: execute() reopens `<name>-<key>.jsonl`, so a shared key would
  // carry earlier sessions' messages into this title.
  const key = randomUUID();
  await agent.execute(
    messages.map((m) => `${m.role}: ${m.content.slice(0, MAX_MESSAGE_CHARS)}`).join("\n\n"),
    undefined,
    undefined,
    key
  );

  const all = await agent.getMessages(key);
  const last = [...all].reverse().find((m: any) => m.role === "assistant") as any;
  if (last?.stopReason === "error") throw new Error(last.errorMessage ?? "Title agent failed");
  return (last?.content ?? [])
    .filter((b: any) => b.type === "text")
    .map((b: any) => b.text)
    .join(" ")
    .trim()
    .replace(/^["'«]+|["'».]+$/g, "");
}
