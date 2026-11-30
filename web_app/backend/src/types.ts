export interface SerializableSubAgentConfig {
  name: string;
  description: string;
  model: string;
  systemPrompt: string;
  builtInTools?: string[];
  playground?: string;
  skills?: string[];
  mcpServers?: Record<string, string>;
  promptSnippet?: string;
  promptGuidelines?: string[];
}

export interface SerializableAgentConfig {
  name?: string;
  description?: string;
  model: string;
  systemPrompt?: string;
  playground?: string;
  workingDir?: string;
  skills?: string[];
  builtInTools?: string[];
  mcpServers?: Record<string, string>;
  mcpConnectionTimeout?: number;
  toolCallGuardrails?: string[];
  clarificationTool?: boolean;
  thinkingLevel?: "off" | "low" | "medium" | "high" | "xhigh";
  subAgents?: Record<string, SerializableSubAgentConfig>;
  compaction?: {
    enabled?: boolean;
    reserveTokens?: number;
    keepRecentTokens?: number;
    customInstructions?: string;
  };
}

export interface AgentDocument {
  agent_id: string;
  config: SerializableAgentConfig;
  status: "active" | "stopped";
  /** The version `config` was built from. Missing on agents created before versioning. */
  head_version_id?: string;
  created_at: Date;
  updated_at: Date;
}

/** One change to a config. `path` is a key list, so keys containing dots stay unambiguous. */
export type ConfigOp =
  | { op: "set"; path: string[]; value: unknown }
  | { op: "unset"; path: string[] }
  /** A diff-match-patch text patch, used for long strings such as the system prompt. */
  | { op: "text"; path: string[]; patch: string };

/** A node of an agent's version tree (collection agent_versions). Snapshots hold the full config;
 *  deltas hold only the ops from their parent. */
export interface AgentVersion {
  version_id: string;
  agent_id: string;
  /** Null for the first version, or another agent's version when the agent was cloned. */
  parent_id: string | null;
  /** 1, 2, 3… in creation order within the agent. */
  number: number;
  kind: "snapshot" | "delta";
  /** Snapshots only. */
  config?: SerializableAgentConfig;
  /** The changes from the parent; missing only on root snapshots. */
  ops?: ConfigOp[];
  /** Number of deltas since the nearest snapshot. */
  depth: number;
  message?: string;
  created_at: Date;
}

export interface InterfaceConfig {
  description?: string;
  promptSnippet?: string;
  promptGuidelines?: string[];
  /** Per-parameter description overrides, keyed by param name (e.g. "task", "agent", "result", "route") */
  paramDescriptions?: Record<string, string>;
}

export interface WorkflowDocument {
  workflow_id: string;
  name: string;
  description?: string;
  playground?: string;
  schema: {
    components: { id: string; type: string; x: number; y: number }[];
    connections: { from: string; fromSide: string; to: string; toSide: string }[];
  };
  /** Structural snapshot of the last successfully compiled schema (agent IDs + connections). */
  lastCompiledSchema?: {
    agentIds: string[];
    connections: { from: string; to: string }[];
  };
  /** Whether this workflow has been successfully compiled at least once. */
  compiled?: boolean;
  interfaceConfigs?: Record<string, InterfaceConfig>;
  created_at: Date;
  updated_at: Date;
}

/** How the knowledge graph page shows one graph (one document per graph, collection kg_layouts). */
export interface KgLayoutDocument {
  graph: string;
  /** Group (source folder, namespaces lane...) origins, in canvas coordinates. */
  groups: { id: string; x: number; y: number }[];
  /** Node positions, relative to the group they were placed in. */
  nodes: { id: string; group: string; x: number; y: number }[];
  collapsed: string[];
  expanded: string[];
  hidden: string[];
  settings?: Record<string, unknown>;
  /** ISO time of the previous visit, to mark the classes added or changed since. */
  last_seen?: string;
  updated_at: Date;
}

export interface ProjectDocument {
  project_id: string;
  name: string;
  path: string;
  description?: string;
  created_at: Date;
  updated_at: Date;
}
