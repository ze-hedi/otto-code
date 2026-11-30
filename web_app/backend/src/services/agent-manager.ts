import { v4 as uuidv4 } from "uuid";
import { EventEmitter } from "events";
import { Collection } from "mongodb";
import { Type } from "@sinclair/typebox";
import { RawPiAgent } from "../../../../agents/raw-pi-agent.js";
import type { RawPiAgentConfig, ToolInput } from "../../../../agents/pi-agent-configs.js";
import { getDb } from "../db/mongo.js";
import type { AgentDocument, AgentVersion, SerializableAgentConfig } from "../types.js";
import { createChildVersion, createRootVersion, deleteVersions, getVersion, rebuildConfig } from "./versions.js";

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

/** `parentVersionId` links the first version to another agent's version (used by clone). */
export async function createAgent(config: SerializableAgentConfig, parentVersionId: string | null = null): Promise<AgentDocument> {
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

  const root = await createRootVersion(agentId, config, parentVersionId);
  const doc: AgentDocument = {
    agent_id: agentId,
    config,
    status: "active",
    head_version_id: root.version_id,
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

/** Tears down the in-memory agent so it gets re-hydrated with the new config. */
async function deactivate(agentId: string): Promise<void> {
  const agent = activeAgents.get(agentId);
  if (agent) {
    await agent.disconnectMcp().catch(() => {});
    activeAgents.delete(agentId);
  }
}

/** The agent's head version, created from its current config for agents made before versioning. */
async function ensureHead(doc: AgentDocument): Promise<string> {
  if (doc.head_version_id) return doc.head_version_id;
  const root = await createRootVersion(doc.agent_id, doc.config);
  await getCollection().updateOne({ agent_id: doc.agent_id }, { $set: { head_version_id: root.version_id } });
  return root.version_id;
}

export async function updateAgent(agentId: string, config: SerializableAgentConfig, message?: string): Promise<AgentDocument | null> {
  const doc = await getCollection().findOne({ agent_id: agentId });
  if (!doc) return null;

  // Preserve the original playground — not editable
  const merged: SerializableAgentConfig = { ...config, playground: doc.config.playground };

  // Saving an unchanged config creates no version
  const headId = await ensureHead(doc);
  const version = await createChildVersion(agentId, headId, doc.config, merged, message);

  await deactivate(agentId);
  await getCollection().updateOne(
    { agent_id: agentId },
    { $set: { config: merged, head_version_id: version?.version_id ?? headId, updated_at: new Date() } },
  );

  return getCollection().findOne({ agent_id: agentId });
}

/** Moves the agent's head to an older version. The next edit branches from there; nothing is lost. */
export async function restoreVersion(agentId: string, versionId: string): Promise<AgentDocument | null> {
  const doc = await getCollection().findOne({ agent_id: agentId });
  const version = await getVersion(agentId, versionId);
  if (!doc || !version) return null;

  // The playground is not editable, so it never comes back from an old version
  const config: SerializableAgentConfig = { ...(await rebuildConfig(version)), playground: doc.config.playground };

  await deactivate(agentId);
  await getCollection().updateOne(
    { agent_id: agentId },
    { $set: { config, head_version_id: versionId, updated_at: new Date() } },
  );

  return getCollection().findOne({ agent_id: agentId });
}

/** The agent's head version id, creating it for agents made before versioning. */
export async function getHeadVersionId(agentId: string): Promise<string | null> {
  const doc = await getCollection().findOne({ agent_id: agentId });
  return doc ? ensureHead(doc) : null;
}

export async function getVersionConfig(agentId: string, versionId: string): Promise<{ version: AgentVersion; config: SerializableAgentConfig } | null> {
  const version = await getVersion(agentId, versionId);
  return version ? { version, config: await rebuildConfig(version) } : null;
}

export async function deleteAgent(agentId: string): Promise<boolean> {
  await deactivate(agentId);
  markIdle(agentId);
  // Clones keep a parent_id to these versions; that link is lineage only, their own root is a snapshot
  await deleteVersions(agentId);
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
