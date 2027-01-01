import type { AgentEvent } from "../../agent_loop/utils/runtime.js";
import type { SubagentUpdate } from "../../agent_loop/patterns/subagents.js";
import type { CompactionResult } from "../../agent_loop/utils/compaction.js";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

export type Block =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tool"; id: string; name: string; args: unknown; status: "called" | "running" | "done" | "error"; output?: string; child?: Block[] }
  | { kind: "notice"; text: string };

export interface Exchange {
  id: number;
  prompt: string;
  blocks: Block[];
}

function displayResult(value: unknown): string {
  if (!value || typeof value !== "object") return String(value);
  const content = (value as { content?: unknown[] }).content;
  if (!Array.isArray(content)) return JSON.stringify(value);
  return content.map(item => {
    if (item && typeof item === "object" && "text" in item) return String(item.text);
    return typeof item === "string" ? item : JSON.stringify(item);
  }).join("\n");
}

function subagentEvent(value: unknown): AgentEvent | undefined {
  if (!value || typeof value !== "object") return;
  const details = (value as { details?: unknown }).details;
  if (!details || typeof details !== "object") return;
  const update = details as Partial<SubagentUpdate>;
  if (update.type !== "subagent_event" || !update.event || typeof update.event !== "object") return;
  return update.event;
}

export function applyEvent(exchange: Exchange, event: AgentEvent): Exchange {
  const blocks = exchange.blocks.map(block => ({ ...block }));
  if (event.type === "text" || event.type === "thinking") {
    const last = blocks.at(-1);
    if (last?.kind === event.type) last.text += event.text;
    else blocks.push({ kind: event.type, text: event.text });
  } else if (event.type === "tool_call") {
    blocks.push({ kind: "tool", id: event.call.id, name: event.call.name, args: event.call.arguments, status: "called" });
  } else if (event.type === "tool_execution_start" || event.type === "tool_execution_update" || event.type === "tool_execution_complete" || event.type === "tool_result") {
    const block = blocks.find(item => item.kind === "tool" && item.id === event.call.id);
    if (block?.kind === "tool") {
      if (event.type === "tool_execution_start") block.status = "running";
      if (event.type === "tool_execution_update") {
        block.status = "running";
        const childEvent = subagentEvent(event.partialResult);
        if (childEvent) {
          block.child = applyEvent({ id: 0, prompt: "", blocks: block.child ?? [] }, childEvent).blocks;
        } else {
          block.output = displayResult(event.partialResult);
        }
      }
      if (event.type === "tool_execution_complete") {
        block.status = event.result.status === "executed" && !event.result.result.isError ? "done" : "error";
        block.output = event.result.status === "blocked" ? "Blocked" : displayResult(event.result.result);
      }
      if (event.type === "tool_result") {
        block.status = event.result.status === "executed" && !event.result.result.isError ? "done" : "error";
        block.output = event.result.status === "blocked" ? "Blocked" : displayResult(event.result.result);
      }
    }
  } else if (event.type === "compaction") {
    blocks.push(compactionBlock(blocks.length, event.result));
  } else if (event.type === "retry") {
    const status = event.error.status ? ` ${event.error.status}` : "";
    blocks.push({ kind: "notice", text: `⟳ ${event.error.code}${status}: ${event.error.message} · retrying in ${(event.delayMs / 1000).toFixed(1)}s (${event.attempt}/${event.maxRetries})` });
  } else if (event.type === "compaction_error") {
    blocks.push({ kind: "notice", text: event.message });
  }
  return { ...exchange, blocks };
}

export function failRunningTools(exchange: Exchange, reason: string): Exchange {
  return { ...exchange, blocks: exchange.blocks.map(block =>
    block.kind === "tool" && (block.status === "called" || block.status === "running")
      ? { ...block, status: "error" as const, output: reason }
      : block) };
}

type SavedNode = Record<string, unknown> & { node_id: string; parent_id: string; type: string };

function savedBranch(path: string): SavedNode[] {
  const rows = readFileSync(path, "utf8").trimEnd().split("\n").slice(2).map(line => JSON.parse(line) as SavedNode);
  const nodes = new Map(rows.map(row => [row.node_id, row]));
  const branch: SavedNode[] = [];
  // Rollback markers point at the last completed turn. Show the interrupted
  // attempt too, even though the runtime will continue from that checkpoint.
  const last = rows.at(-1);
  const tip = last && (last.type === "aborted" || last.type === "failed") ? rows.at(-2) : last;
  for (let node = tip; node; node = nodes.get(node.parent_id)) branch.push(node);
  return branch.reverse();
}

/** Restore the visible branch without executing recorded calls. */
export function loadTranscript(path: string): Exchange[] {
  const exchanges: Exchange[] = [];
  let current: Exchange | undefined;
  const toolBlock = (id: string) => current?.blocks.find(block => block.kind === "tool" && block.id === id);
  for (const node of savedBranch(path)) {
    if (node.type === "message" && node.role === "user") {
      if (node.standalone) continue;
      current = { id: exchanges.length + 1, prompt: String(node.text), blocks: [] };
      exchanges.push(current);
    } else if (!current) continue;
    else if (node.type === "message" && node.role === "assistant" || node.type === "thinking") {
      current = applyEvent(current, { type: node.type === "thinking" ? "thinking" : "text", text: String(node.text) });
      exchanges[exchanges.length - 1] = current;
    } else if (node.type === "tool_call") {
      const id = String(node.tool_call_id);
      current = applyEvent(current, { type: "tool_call", call: { id, name: String(node.tool_name), arguments: node.arguments } });
      exchanges[exchanges.length - 1] = current;
      const block = current.blocks.at(-1);
      const childPath = join(dirname(path), "sub-agents", `${node.node_id}.jsonl`);
      if (existsSync(childPath) && block?.kind === "tool") {
        block.child = loadTranscript(childPath).flatMap(exchange => [{ kind: "notice" as const, text: `❯ ${exchange.prompt}` }, ...exchange.blocks]);
      }
    } else if (node.type === "subagent_call") {
      const block = toolBlock(String(node.tool_call_id));
      if (block?.kind === "tool" && Array.isArray((node.session as { events?: unknown[] })?.events)) {
        let child: Exchange = { id: 0, prompt: "", blocks: [] };
        for (const event of (node.session as { events: AgentEvent[] }).events) child = applyEvent(child, event);
        block.child = child.blocks;
      }
    } else if (node.type === "tool_result") {
      const block = toolBlock(String(node.tool_call_id));
      if (block?.kind === "tool") {
        block.status = node.status === "executed" && !(node.result as { isError?: boolean })?.isError ? "done" : "error";
        block.output = node.status === "blocked" ? "Blocked" : displayResult(node.result);
      }
    } else if (node.type === "compaction") current.blocks.push(compactionBlock(current.blocks.length, node as unknown as CompactionResult));
  }
  for (const exchange of exchanges) {
    const finished = failRunningTools(exchange, "Interrupted before session was resumed");
    exchange.blocks = finished.blocks;
  }
  return exchanges;
}

// Compactions render as a pseudo tool block so the summary can be expanded like tool output.
export function compactionBlock(index: number, result: CompactionResult): Block {
  return { kind: "tool", id: `compaction-${index}`, name: "compact", status: "done", output: result.summary,
    args: { task: `Context compacted (${result.tokensBefore} → ${result.tokensAfter} tokens)` } };
}

/** Where meri-code keeps the sessions of a folder: one <agent>-<uuid>.jsonl per agent and run. */
export function sessionsDir(cwd: string): string {
  return join(cwd, ".meri-code", "sessions");
}

/** prompt: the first message of the session, as its title. */
export interface SavedSession { path: string; modified: Date; prompt: string }

/** The agent's sessions in dir, last edited first; a session with no message yet is left out. */
export function listSessions(dir: string, agent: string): SavedSession[] {
  if (!existsSync(dir)) return [];
  const prefix = `${agent}-`;
  return readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && entry.name.startsWith(prefix) && /^[0-9a-f-]{36}\.jsonl$/.test(entry.name.slice(prefix.length)))
    .flatMap(entry => {
      const path = join(dir, entry.name);
      const prompt = firstPrompt(path);
      return prompt === undefined ? [] : [{ path, modified: statSync(path).mtime, prompt }];
    })
    .sort((a, b) => b.modified.getTime() - a.modified.getTime());
}

// Only the user's message rows are parsed; JSON escapes quotes inside strings, so no other row has this text.
function firstPrompt(path: string): string | undefined {
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.includes('"role":"user"')) continue;
    try {
      const row = JSON.parse(line);
      if (row.type === "message" && !row.standalone) return String(row.text);
    } catch {
      return undefined;
    }
  }
  return undefined;
}
