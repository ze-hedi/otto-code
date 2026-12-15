import { EventEmitter } from "events";
import { RawPiAgent } from "../../agents/raw-pi-agent.js";
import type { RawPiAgentConfig } from "../../agents/pi-agent-configs.js";

const CONTROL_PLANE_URL = process.env.CONTROL_PLANE_URL!;
const RUNTIME_TOKEN = process.env.RUNTIME_TOKEN!;
export const WORKSPACE = process.env.WORKSPACE ?? "/workspace";

const activeAgents = new Map<string, RawPiAgent>();
const sessionKeys = new Map<string, string>();
const busySessions = new Map<string, Map<string, EventEmitter>>(); // agentId → (streaming sessionKey → event bus)

// ── Session keys ──────────────────────────────────────────────────────────────

export function getSessionKey(agentId: string): string {
  return sessionKeys.get(agentId) ?? "main";
}

export function setSessionKey(agentId: string, key: string): void {
  sessionKeys.set(agentId, key);
}

// ── Agents, loaded from the control plane (which owns Mongo) ─────────────────

const API_KEY_ENV: Record<string, string> = {
  deepseek: "DEEPSEEK_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

/** Null when the agent is unknown. */
async function fetchAgentDoc(agentId: string): Promise<{ agent_id: string; config: any } | null> {
  const res = await fetch(`${CONTROL_PLANE_URL}/internal/agents/${agentId}`, {
    headers: { Authorization: `Bearer ${RUNTIME_TOKEN}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`control plane: ${res.status} ${await res.text()}`);
  return res.json();
}

export function getActiveAgent(agentId: string): RawPiAgent | undefined {
  return activeAgents.get(agentId);
}

export async function getOrActivateAgent(agentId: string): Promise<RawPiAgent | null> {
  const existing = activeAgents.get(agentId);
  if (existing) return existing;

  const doc = await fetchAgentDoc(agentId);
  if (!doc) return null;

  const c = doc.config;
  // The project's playground is mounted at WORKSPACE, whatever its path on the host
  const subAgents = c.subAgents && Object.fromEntries(
    Object.entries(c.subAgents).map(([k, sa]: [string, any]) => [k, { ...sa, playground: WORKSPACE }]),
  );
  const rawConfig: RawPiAgentConfig = {
    name: c.name,
    agentId: doc.agent_id,
    model: c.model,
    apiKey: process.env[API_KEY_ENV[c.model.split("/")[0]] ?? ""],
    systemPrompt: c.systemPrompt,
    playground: WORKSPACE,
    workingDir: WORKSPACE,
    skills: c.skills,
    builtInTools: c.builtInTools,
    mcpServers: c.mcpServers,
    mcpConnectionTimeout: c.mcpConnectionTimeout,
    toolCallGuardrails: c.toolCallGuardrails,
    thinkingLevel: c.thinkingLevel,
    compaction: c.compaction,
    ...(subAgents && { subAgents }),
  };

  const agent = new RawPiAgent(rawConfig);
  activeAgents.set(agentId, agent);
  return agent;
}

/** Drops the in-memory agent so the next call loads the new config. */
export async function deactivate(agentId: string): Promise<void> {
  const agent = activeAgents.get(agentId);
  if (!agent) return;
  await agent.disconnectMcp().catch(() => {});
  activeAgents.delete(agentId);
}

export async function shutdownAgents(): Promise<void> {
  await Promise.all([...activeAgents.keys()].map(deactivate));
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
