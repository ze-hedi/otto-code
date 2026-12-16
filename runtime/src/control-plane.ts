// Client for the control plane's /internal routes: the pod has no Mongo access, the backend reads and writes for it.

const CONTROL_PLANE_URL = process.env.CONTROL_PLANE_URL!;
const RUNTIME_TOKEN = process.env.RUNTIME_TOKEN!;
const PROJECT_ID = process.env.PROJECT_ID!;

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
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`control plane: ${res.status} ${await res.text()}`);
  return res.json() as Promise<T>;
}

export function fetchAgentDoc(agentId: string): Promise<AgentDoc | null> {
  return call(`/agents/${agentId}`);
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
