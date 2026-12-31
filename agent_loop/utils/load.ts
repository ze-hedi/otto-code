import { SessionMetrics } from "./stats.js";
import type { AgentEvent } from "./runtime.js";
import { readFileSync } from "node:fs";
import type Anthropic from "@anthropic-ai/sdk";
import type OpenAI from "openai";
import type { AgentSettings } from "./configs.js";
import type { Conversation, ToolReply } from "../models/model.js";
import { ChatExchange, toolReply, type AgentMessage } from "./messages.js";
import { convertHistory } from "./history.js";
import { Storage, type NodeData, type SessionStore } from "./storage.js";

export type LoadOptions = Pick<AgentSettings, "tools" | "subagents" | "guardrails" | "maxRetries" | "timeoutMs" | "compaction" | "contextWindow" | "fileLocks"> & { maxTokens?: number };

type Node = NodeData & { node_id: string; parent_id: string };

export function readSession(path: string, options: LoadOptions) {
  const file = readFileSync(path, "utf8");
  return parseSession(file.trimEnd().split("\n").map(line => JSON.parse(line)), options,
    { storage: Storage.Disk, storagePath: path }, { needsNewline: !file.endsWith("\n") });
}

export async function readDbSession(store: SessionStore, sessionId: string, options: LoadOptions) {
  const entries = await store.readSession(sessionId);
  if (!entries.length) throw new Error(`Session not found: ${sessionId}`);
  return parseSession(entries, options, { storage: Storage.Db, store, sessionId }, { seq: entries.length });
}

type StorageSettings = { storage: Storage.Disk; storagePath: string } | { storage: Storage.Db; store: SessionStore; sessionId: string };

function parseSession(entries: any[], options: LoadOptions, storage: StorageSettings,
  resume: { needsNewline?: boolean; seq?: number }) {
  const [header, root, ...all] = entries;
  const rows = all.filter(row => row?.type !== "settings");
  const latest = all.filter(row => row?.type === "settings").at(-1);
  if (header?.type !== "session" || typeof header.model !== "string" || typeof header.system_prompt !== "string"
    || root?.type !== "root" || root.parent_id !== null || typeof root.node_id !== "string" || !root.node_id) {
    throw new Error("Invalid session header or root");
  }
  const nodes = new Map<string, Node>();
  let tip: string = root.node_id;
  for (const row of rows) {
    if (typeof row?.node_id !== "string" || !row.node_id || row.node_id === root.node_id || nodes.has(row.node_id)
      || (row.parent_id !== root.node_id && !nodes.has(row.parent_id))) {
      throw new Error("Invalid session node or parent");
    }
    if (row.type === "subagent_call") {
      const call = nodes.get(row.tool_call_node_id);
      if (call?.type !== "tool_call" || call.tool_call_id !== row.tool_call_id || call.tool_name !== row.subagent_name
        || !row.session || !Array.isArray(row.session.events)) {
        throw new Error("Invalid subagent call node");
      }
    }
    nodes.set(row.node_id, row);
    tip = row.node_id;
  }
  const branch: Node[] = [];
  for (let node = nodes.get(tip); node; node = nodes.get(node.parent_id)) branch.push(node);
  const settings: AgentSettings = {
    ...storage, model: latest?.model ?? header.model, systemPrompt: header.system_prompt,
    agentId: header.agent_id, agentVersion: header.agent_version,
    maxRetries: options.maxRetries ?? header.maxRetries, timeoutMs: options.timeoutMs ?? header.timeoutMs,
    maxTokens: options.maxTokens ?? header.max_tokens,
    generation: latest ? latest.generation : header.generation ?? (header.effort ? { reasoningEffort: header.effort } : undefined),
    contextWindow: options.contextWindow ?? latest?.contextWindow ?? header.contextWindow,
    compaction: { ...header.compaction, ...options.compaction },
    tools: options.tools, subagents: options.subagents, guardrails: options.guardrails, fileLocks: options.fileLocks,
  };
  const metrics = new SessionMetrics();
  const checkpoint = branch.find(node => node.type === "compaction");
  const ordered = branch.reverse();
  const transcript = replay(ordered, metrics);
  const suffix = checkpoint ? replay(ordered.slice(ordered.indexOf(checkpoint) + 1)) : transcript;
  const history = nativeHistory(settings.model, suffix.messages, suffix.replies);
  if (checkpoint) {
    const saved = checkpoint.history;
    if (!checkpoint.summary?.trim() || !Array.isArray(saved?.messages) || !saved.messages.length) {
      throw new Error("Invalid compaction checkpoint");
    }
    // The model may have changed since the checkpoint was written.
    const retained = convertHistory(saved, settings.model);
    if (history.format === "openai" && retained.format === "openai") history.messages.unshift(...retained.messages);
    else if (history.format === "anthropic" && retained.format === "anthropic") history.messages.unshift(...retained.messages);
    else throw new Error("Invalid compaction provider");
  }
  return { settings, metrics, usage: metrics.usage, resume: { tip, ...resume },
    messages: transcript.messages, history, summary: checkpoint?.summary };
}

// Rebuild visible messages without executing any recorded calls.
function replay(branch: Node[], metrics?: SessionMetrics) {
  const exchange = new ChatExchange();
  function record(event: AgentEvent) {
    exchange.record(event);
    metrics?.record(event);
  }
  const replies: ToolReply[] = [];
  let assistant = false;
  let standalone = false;
  let turn = 0;
  for (const node of branch) {
    // Low-level run/stream calls share the audit log but have no chat history.
    if (node.type === "message" && node.role === "user") standalone = !!node.standalone;
    if (standalone && node.type !== "compaction") continue;
    if (node.type === "compaction") {
      metrics?.record({ type: "compaction", result: node });
      continue;
    }
    if (node.type === "subagent_call") continue;
    if (node.type === "usage") {
      if (!assistant) record({ type: "turn_start", turn: ++turn });
      assistant = true;
      metrics?.record(node);
      continue;
    }
    if (node.type === "aborted" || node.type === "failed" || node.type === "standalone") continue;
    if (node.type === "message" && node.role === "user") {
      assistant = false;
      record({ type: "agent_start", message: node.text });
    } else if (node.type === "tool_result") {
      assistant = false;
      const call = { id: node.tool_call_id, name: node.tool_name, arguments: {} };
      if (node.status !== "blocked" && !Array.isArray(node.result?.content)) throw new Error("Invalid recorded tool result");
      // Legacy logs did not record whether the context guardrail approved this result.
      const result = node.status === "blocked" ? { status: node.status, reason: node.reason } :
        { status: node.status, result: node.result!, injectIntoContext: node.injectIntoContext === true };
      record({ type: "tool_result", call, result });
      replies.push(toolReply(call.id, result));
    } else {
      if (!assistant) record({ type: "turn_start", turn: ++turn });
      assistant = true;
      if (node.type === "tool_call") {
        record({ type: "tool_call", call: { id: node.tool_call_id, name: node.tool_name, arguments: node.arguments } });
      } else if (node.type === "thinking" || node.type === "message") {
        if (node.type === "message" && !node.text) continue;
        record({ type: node.type === "thinking" ? "thinking" : "text", text: node.text });
      } else throw new Error("Unknown session node type");
    }
  }
  return { messages: exchange.messages, replies };
}

function nativeHistory(model: string, messages: AgentMessage[], replies: ToolReply[]): NonNullable<Conversation["history"]> {
  const anthropic = model.startsWith("anthropic/");
  const claude: Anthropic.MessageParam[] = [];
  const openai: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];
  let results: Anthropic.ToolResultBlockParam[] = [];
  let index = 0;
  const pending = new Set<string>();
  for (const message of messages) {
    if (message.role === "toolResult") {
      const reply = replies[index++];
      if (!pending.delete(reply.id)) throw new Error("Unmatched tool result");
      if (anthropic) results.push({ type: "tool_result", tool_use_id: reply.id, content: reply.content, is_error: reply.blocked });
      else openai.push({ role: "tool", tool_call_id: reply.id, content: reply.content });
      continue;
    }
    if (pending.size) throw new Error("Missing tool result in session");
    if (results.length) claude.push({ role: "user", content: results });
    results = [];
    if (message.role === "user") {
      if (anthropic) claude.push(message);
      else openai.push(message);
      continue;
    }
    const calls = message.content.filter(block => block.type === "toolCall");
    for (const call of calls) pending.add(call.id);
    if (anthropic) {
      // Older logs contain visible thinking but no signatures for replay.
      const content = message.content.filter(block => block.type !== "thinking").map(block =>
        block.type === "text" ? block : { type: "tool_use" as const, id: block.id, name: block.name, input: block.arguments });
      if (content.length) claude.push({ role: "assistant", content });
    } else {
      const text = message.content.filter(b => b.type === "text").map(b => b.text).join("");
      const reasoning = message.content.filter(b => b.type === "thinking").map(b => b.thinking).join("");
      openai.push({ role: "assistant", content: calls.length ? text || null : text,
        ...(calls.length && model.startsWith("deepseek/") && reasoning && { reasoning_content: reasoning }),
        ...(calls.length && { tool_calls: calls.map(call => ({ id: call.id, type: "function" as const,
          function: { name: call.name, arguments: JSON.stringify(call.arguments) } })) }),
      });
    }
  }
  if (pending.size) throw new Error("Session ends with unresolved tool calls");
  if (results.length) claude.push({ role: "user", content: results });
  return anthropic ? { format: "anthropic", messages: claude } : { format: "openai", messages: openai };
}
