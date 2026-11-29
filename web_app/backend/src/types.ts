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
  created_at: Date;
  updated_at: Date;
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

export interface ProjectDocument {
  project_id: string;
  name: string;
  path: string;
  description?: string;
  created_at: Date;
  updated_at: Date;
}
