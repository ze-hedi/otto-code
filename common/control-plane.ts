// Client for the control plane's /internal routes: the pod has no Mongo access, the backend reads and writes for it.
import { CONTROL_PLANE_URL, PROJECT_ID, RUNTIME_TOKEN } from "./config.js";

export interface AgentDoc {
  agent_id: string;
  config: any;
  head_version_id?: string;
}

/** Null on 404. */
async function call<T>(path: string, init: RequestInit = {}): Promise<T | null> {
  const res = await fetch(`${CONTROL_PLANE_URL}/internal${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${RUNTIME_TOKEN}`, "Content-Type": "application/json", ...init.headers },
  }).catch((err) => {
    throw new Error(`control plane unreachable at ${CONTROL_PLANE_URL}: ${err.cause?.message ?? err.message}`);
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`control plane: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

export function fetchAgentDoc(agentId: string): Promise<AgentDoc | null> {
  return call(`/agents/${agentId}`);
}

/** One version's full config, to reopen a session on the version it started on. Null on 404. */
export function fetchAgentVersion(agentId: string, versionId: string): Promise<{ config: any } | null> {
  return call(`/agents/${agentId}/versions/${versionId}`);
}

/** Every agent of this pod's project. */
export async function fetchProjectAgents(): Promise<AgentDoc[]> {
  return (await call<AgentDoc[]>(`/projects/${PROJECT_ID}/agents`)) ?? [];
}

export function fetchWorkflowDoc(workflowId: string): Promise<any | null> {
  return call(`/workflows/${workflowId}`);
}

export async function patchWorkflow(workflowId: string, patch: Record<string, unknown>): Promise<void> {
  await call(`/workflows/${workflowId}`, { method: "PATCH", body: JSON.stringify(patch) });
}

// ── Observability server ─────────────────────────────────────────────────

export function fetchSignal(agentId: string, signalId: string): Promise<any | null> {
  return call(`/agents/${agentId}/signals/${signalId}`);
}

export async function putSignalResult(agentId: string, signalId: string, noteId: string, judgment: object): Promise<void> {
  await call(`/agents/${agentId}/signals/${signalId}/results/${encodeURIComponent(noteId)}`, { method: "PUT", body: JSON.stringify(judgment) });
}

export async function putSessionTitle(agentId: string, sessionKey: string, title: string): Promise<void> {
  await call(`/agents/${agentId}/sessions/${encodeURIComponent(sessionKey)}/title`, { method: "PUT", body: JSON.stringify({ title }) });
}

/** Model/prompt overrides saved from the UI, null when none. */
export function fetchObservabilityAgent(key: string): Promise<{ model?: string; systemPrompt?: string; thinkingLevel?: string } | null> {
  return call(`/observability-agents/${key}`);
}
