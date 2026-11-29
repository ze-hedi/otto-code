import { v4 as uuidv4 } from "uuid";
import { EventEmitter } from "events";
import { Collection } from "mongodb";
import { Type } from "@sinclair/typebox";
import { RawPiAgent } from "../../../../agents/raw-pi-agent.js";
import type { RawPiAgentConfig, ToolInput } from "../../../../agents/pi-agent-configs.js";
import { getDb } from "../db/mongo.js";
import type { AgentDocument, SerializableAgentConfig } from "../types.js";

const activeAgents = new Map<string, RawPiAgent>();
const sessionKeys = new Map<string, string>();
const busySessions = new Map<string, Map<string, EventEmitter>>(); // agentId → (streaming sessionKey → event bus)

// ── Clarification tool plumbing ───────────────────────────────────────────────

type ClarificationCallback = (toolCallId: string, questions: string[]) => void;
const clarificationCallbacks = new Map<string, ClarificationCallback>();
const pendingClarifications = new Map<string, (answers: string[]) => void>();

export function setClarificationCallback(agentId: string, cb: ClarificationCallback): void {
  clarificationCallbacks.set(agentId, cb);
}

export function resolveClarification(toolCallId: string, answers: string[]): boolean {
  const resolve = pendingClarifications.get(toolCallId);
  if (!resolve) return false;
  pendingClarifications.delete(toolCallId);
  resolve(answers);
  return true;
}

function makeClarificationTool(agentId: string): ToolInput {
  return {
    name: "clarification_tool",
    label: "clarification tool",
    description: "a tool that should be called to ask for clarification from the user",
    parameters: Type.Object({
      questions: Type.Array(Type.String({ description: "a question that helps you gather clarifications about what to do" }))
    }, { description: "a set of questions that will help get more context for an optimal response" }),
    promptSnippet: "clarification tool that helps you get more context from the user through questions",
    promptGuidelines: ["call this tool when you need more details to help you orient your response to the optimal response"],
    executionMode: "sequential",
    execute: async (toolCallId, params, signal) => {
      const questions: string[] = params.questions;
      const answers = await new Promise<string[]>((resolve, reject) => {
        if (signal?.aborted) { reject(new Error("aborted")); return; }
        pendingClarifications.set(toolCallId, resolve);
        const cb = clarificationCallbacks.get(agentId);
        cb?.(toolCallId, questions);
        signal?.addEventListener("abort", () => {
          pendingClarifications.delete(toolCallId);
          reject(new Error("aborted"));
        }, { once: true });
      });
      const result = questions.map((q, i) => `Q: ${q}\nA: ${answers[i] ?? ""}`).join("\n\n");
      return { content: [{ type: "text", text: result }] };
    },
  };
}

export function getSessionKey(agentId: string): string {
  return sessionKeys.get(agentId) ?? "main";
}

export function setSessionKey(agentId: string, key: string): void {
  sessionKeys.set(agentId, key);
}

const API_KEY_ENV: Record<string, string> = {
  deepseek: "DEEPSEEK_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

function resolveApiKey(model: string): string | undefined {
  const provider = model.split("/")[0];
  const envVar = API_KEY_ENV[provider];
  return envVar ? process.env[envVar] : undefined;
}

function getCollection(): Collection<AgentDocument> {
  return getDb().collection<AgentDocument>("agents");
}

export async function createAgent(config: SerializableAgentConfig): Promise<AgentDocument> {
  const agentId = uuidv4();
  const now = new Date();

  const rawConfig: RawPiAgentConfig = {
    name: config.name,
    agentId,
    model: config.model,
    apiKey: resolveApiKey(config.model),
    systemPrompt: config.systemPrompt,
    playground: config.playground,
    workingDir: config.workingDir,
    skills: config.skills,
    builtInTools: config.builtInTools,
    mcpServers: config.mcpServers,
    mcpConnectionTimeout: config.mcpConnectionTimeout,
    toolCallGuardrails: config.toolCallGuardrails,
    thinkingLevel: config.thinkingLevel,
    compaction: config.compaction,
    ...(config.subAgents && { subAgents: config.subAgents }),
  };

  if (config.clarificationTool) {
    rawConfig.tools = [...(rawConfig.tools ?? []), makeClarificationTool(agentId)];
  }

  const agent = new RawPiAgent(rawConfig);
  activeAgents.set(agentId, agent);

  const doc: AgentDocument = {
    agent_id: agentId,
    config,
    status: "active",
    created_at: now,
    updated_at: now,
  };

  await getCollection().insertOne(doc);
  return doc;
}

export function getActiveAgent(agentId: string): RawPiAgent | undefined {
  return activeAgents.get(agentId);
}

/** Get or re-hydrate an agent: if not in memory, recreate from DB doc. */
export async function getOrActivateAgent(agentId: string): Promise<RawPiAgent | null> {
  const existing = activeAgents.get(agentId);
  if (existing) return existing;

  const doc = await getCollection().findOne({ agent_id: agentId });
  if (!doc) return null;

  const config = doc.config;
  const rawConfig: RawPiAgentConfig = {
    name: config.name,
    agentId: doc.agent_id,
    model: config.model,
    apiKey: resolveApiKey(config.model),
    systemPrompt: config.systemPrompt,
    playground: config.playground,
    workingDir: config.workingDir,
    skills: config.skills,
    builtInTools: config.builtInTools,
    mcpServers: config.mcpServers,
    mcpConnectionTimeout: config.mcpConnectionTimeout,
    toolCallGuardrails: config.toolCallGuardrails,
    thinkingLevel: config.thinkingLevel,
    compaction: config.compaction,
    ...(config.subAgents && { subAgents: config.subAgents }),
  };

  if (config.clarificationTool) {
    rawConfig.tools = [...(rawConfig.tools ?? []), makeClarificationTool(agentId)];
  }

  const agent = new RawPiAgent(rawConfig);
  activeAgents.set(agentId, agent);
  return agent;
}

export async function getAgentDoc(agentId: string): Promise<AgentDocument | null> {
  return getCollection().findOne({ agent_id: agentId });
}

export async function getAllAgentDocs(playground?: string): Promise<AgentDocument[]> {
  const filter = playground ? { "config.playground": playground } : {};
  return getCollection().find(filter).toArray();
}

export async function updateAgent(agentId: string, config: SerializableAgentConfig): Promise<AgentDocument | null> {
  const doc = await getCollection().findOne({ agent_id: agentId });
  if (!doc) return null;

  // Preserve the original playground — not editable
  const merged: SerializableAgentConfig = { ...config, playground: doc.config.playground };

  // Tear down the old in-memory agent so it gets re-hydrated with the new config
  const agent = activeAgents.get(agentId);
  if (agent) {
    await agent.disconnectMcp().catch(() => {});
    activeAgents.delete(agentId);
  }

  await getCollection().updateOne(
    { agent_id: agentId },
    { $set: { config: merged, updated_at: new Date() } },
  );

  return getCollection().findOne({ agent_id: agentId });
}

export async function deleteAgent(agentId: string): Promise<boolean> {
  const agent = activeAgents.get(agentId);
  if (agent) {
    await agent.disconnectMcp().catch(() => {});
    activeAgents.delete(agentId);
  }
  markIdle(agentId);
  const result = await getCollection().deleteOne({ agent_id: agentId });
  return result.deletedCount > 0;
}

// ── Busy state & event bus ──────────────────────────────────────────────────

export function markBusy(agentId: string, sessionKey: string): EventEmitter {
  const emitter = new EventEmitter();
  if (!busySessions.has(agentId)) busySessions.set(agentId, new Map());
  busySessions.get(agentId)!.set(sessionKey, emitter);
  return emitter;
}

/** Marks one session idle, or every session of the agent when no key is given. */
export function markIdle(agentId: string, sessionKey?: string): void {
  const sessions = busySessions.get(agentId);
  if (!sessions) return;
  for (const [key, emitter] of sessions) {
    if (sessionKey !== undefined && key !== sessionKey) continue;
    emitter.emit("done");
    emitter.removeAllListeners();
    sessions.delete(key);
  }
  if (sessions.size === 0) busySessions.delete(agentId);
}

/** Whether `sessionKey` is streaming, plus every streaming session of the agent. */
export function getAgentBusyState(agentId: string, sessionKey: string): { busy: boolean; sessionKey: string; busySessions: string[] } {
  const sessions = busySessions.get(agentId);
  return { busy: !!sessions?.has(sessionKey), sessionKey, busySessions: [...(sessions?.keys() ?? [])] };
}

export function getBusyAgentIds(): string[] {
  return [...busySessions.keys()];
}

export function getAgentEmitter(agentId: string, sessionKey: string): EventEmitter | undefined {
  return busySessions.get(agentId)?.get(sessionKey);
}
