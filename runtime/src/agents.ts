import { EventEmitter } from "events";
import { RawPiAgent } from "../../agents/raw-pi-agent.js";
import type { RawPiAgentConfig } from "../../agents/pi-agent-configs.js";
import { fetchAgentDoc, fetchAgentVersion } from "./control-plane.js";

export const WORKSPACE = process.env.WORKSPACE ?? "/workspace";

/** A live agent built from one version of its config; null for agents saved before versioning. */
interface LiveAgent {
  agent: RawPiAgent;
  agentId: string;
  versionId: string | null;
}

const liveAgents = new Map<string, LiveAgent>(); // `${agentId}@${versionId}` → agent
const headAgents = new Map<string, string>(); // agentId → live key of the agent built from its head
const sessionOwners = new Map<string, string>(); // `${agentId}/${sessionKey}` → live key of the agent holding it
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

/** The provider's key from the pod env (the otto-runtime-secrets secret) */
export function apiKeyFor(model: string): string | undefined {
  return process.env[API_KEY_ENV[model.split("/")[0]] ?? ""];
}

function liveKey(agentId: string, versionId: string | null): string {
  return `${agentId}@${versionId ?? "head"}`;
}

function buildAgent(agentId: string, c: any): RawPiAgent {
  // The project's playground is mounted at WORKSPACE, whatever its path on the host
  const subAgents = c.subAgents && Object.fromEntries(
    Object.entries(c.subAgents).map(([k, sa]: [string, any]) => [k, { ...sa, playground: WORKSPACE }]),
  );
  const rawConfig: RawPiAgentConfig = {
    name: c.name,
    agentId,
    model: c.model,
    apiKey: apiKeyFor(c.model),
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
  return new RawPiAgent(rawConfig);
}

function register(agentId: string, versionId: string | null, agent: RawPiAgent): LiveAgent {
  const live = { agent, agentId, versionId };
  liveAgents.set(liveKey(agentId, versionId), live);
  return live;
}

/** The agent built from the head version, which new sessions run on. */
async function getOrActivateHead(agentId: string): Promise<LiveAgent | null> {
  const key = headAgents.get(agentId);
  if (key && liveAgents.has(key)) return liveAgents.get(key)!;

  const doc = await fetchAgentDoc(agentId);
  if (!doc) return null;
  const versionId = doc.head_version_id ?? null;
  // An older session may have built this version already
  const live = liveAgents.get(liveKey(agentId, versionId)) ?? register(agentId, versionId, buildAgent(agentId, doc.config));
  headAgents.set(agentId, liveKey(agentId, versionId));
  return live;
}

/** The agent built from `versionId`, or from the head when the version is unknown. */
async function getOrActivateVersion(agentId: string, versionId: string | null): Promise<LiveAgent | null> {
  const existing = versionId && liveAgents.get(liveKey(agentId, versionId));
  if (existing) return existing;
  const head = await getOrActivateHead(agentId);
  if (!head || !versionId || head.versionId === versionId) return head;

  const version = await fetchAgentVersion(agentId, versionId);
  if (!version) return head;
  return register(agentId, versionId, buildAgent(agentId, version.config));
}

/** The head agent, which new sessions run on. */
export async function getOrActivateAgent(agentId: string): Promise<RawPiAgent | null> {
  return (await getOrActivateHead(agentId))?.agent ?? null;
}

function ownerOf(agentId: string, sessionKey: string): LiveAgent | undefined {
  const key = sessionOwners.get(`${agentId}/${sessionKey}`);
  return key ? liveAgents.get(key) : undefined;
}

/** The agent holding `sessionKey`, if it is live. */
export function getLiveSessionAgent(agentId: string, sessionKey: string): RawPiAgent | undefined {
  return ownerOf(agentId, sessionKey)?.agent;
}

/** The agent `sessionKey` runs on: the one holding it, else the head (new sessions). */
export async function getSessionAgent(agentId: string, sessionKey: string): Promise<{ agent: RawPiAgent; versionId: string | null } | null> {
  const live = ownerOf(agentId, sessionKey) ?? (await getOrActivateHead(agentId));
  if (!live) return null;
  sessionOwners.set(`${agentId}/${sessionKey}`, liveKey(agentId, live.versionId));
  return { agent: live.agent, versionId: live.versionId };
}

/** The agent to open a stored session on: the version it started on, or the head when none is recorded. */
export async function getAgentForVersion(agentId: string, versionId: string | null): Promise<RawPiAgent | null> {
  return (await getOrActivateVersion(agentId, versionId))?.agent ?? null;
}

/** Records that `sessionKey` lives on `agent`, so later calls on the session reach it. */
export function setSessionOwner(agentId: string, sessionKey: string, agent: RawPiAgent): void {
  for (const [key, live] of liveAgents) {
    if (live.agent === agent) sessionOwners.set(`${agentId}/${sessionKey}`, key);
  }
}

/** The agent's config changed: new sessions get the new head. Open sessions keep the version they run;
 *  agents no session holds are dropped. */
export async function deactivate(agentId: string): Promise<void> {
  headAgents.delete(agentId);
  const held = new Set(
    [...sessionOwners].filter(([k]) => k.startsWith(`${agentId}/`)).map(([, v]) => v),
  );
  for (const [key, live] of liveAgents) {
    if (live.agentId !== agentId || held.has(key)) continue;
    await live.agent.disconnectMcp().catch(() => {});
    liveAgents.delete(key);
  }
}

export async function shutdownAgents(): Promise<void> {
  await Promise.all([...liveAgents.values()].map((l) => l.agent.disconnectMcp().catch(() => {})));
  liveAgents.clear();
  headAgents.clear();
  sessionOwners.clear();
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
