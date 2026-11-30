import type { AgentsStorage, WorkflowSchema, WorkflowComponent, WorkflowConnection } from "../../../../agents/workflow-types.js";
import type { InterfaceConfig } from "../types.js";
import { getWorkflow } from "../db/mongo.js";

/** An agent of the flattened workflow, as the chat shows it. */
export interface FlatAgent {
  id: string;
  name: string;
  /** Name of the workflow block the agent comes from ("Outer / Inner" when nested). */
  group?: string;
}

export interface FlatWorkflow {
  schema: WorkflowSchema;
  interfaceConfigs: Record<string, InterfaceConfig>;
  agents: FlatAgent[];
}

/** A flattened agent: its id in the flat graph, the agent it is a copy of, and its block. */
interface AgentRef {
  id: string;
  agentId: string;
  group?: string;
}

interface Expanded {
  components: WorkflowComponent[];
  connections: WorkflowConnection[];
  interfaceConfigs: Record<string, InterfaceConfig>;
  agents: AgentRef[];
}

/**
 * Replaces every workflow block (component of type "workflow") with the agents and interfaces of
 * that workflow, recursively. Their ids get the prefix "<workflow_id>:" so they never clash with
 * the parent's. An edge into a block goes to the block's entry agents (no predecessor); an edge
 * out of a block leaves from its exit agents (no successor).
 *
 * Agents of a block are registered in `agentsStorage` under their new id, each with its own copy
 * of the config and an `agentId` so they get their own session file.
 */
export async function flattenSchema(
  schema: WorkflowSchema,
  interfaceConfigs: Record<string, InterfaceConfig> | undefined,
  agentsStorage: AgentsStorage,
): Promise<FlatWorkflow> {
  const flat = await expand(schema, interfaceConfigs ?? {}, "", [], undefined);

  const agents: FlatAgent[] = [];
  for (const ref of flat.agents) {
    const config = agentsStorage.getAgentByID(ref.agentId);
    if (!config) throw new Error(`Agent "${ref.agentId}" not found in this project`);
    if (ref.id !== ref.agentId) {
      agentsStorage.set(ref.id, { ...structuredClone(config), agentId: ref.id });
    }
    agents.push({ id: ref.id, name: config.name ?? ref.agentId, ...(ref.group && { group: ref.group }) });
  }

  return {
    schema: { components: flat.components, connections: flat.connections },
    interfaceConfigs: flat.interfaceConfigs,
    agents,
  };
}

async function expand(
  schema: WorkflowSchema,
  interfaceConfigs: Record<string, InterfaceConfig>,
  prefix: string,
  stack: string[],
  group: string | undefined,
): Promise<Expanded> {
  const out: Expanded = { components: [], connections: [], interfaceConfigs: {}, agents: [] };
  // Flat id of a block → the agents its incoming / outgoing edges attach to
  const blocks = new Map<string, { entries: string[]; exits: string[] }>();

  for (const c of schema.components) {
    const id = prefix + c.id;
    if (c.type === "agent") {
      out.components.push({ ...c, id });
      out.agents.push({ id, agentId: c.id, group });
    } else if (c.type === "interface") {
      out.components.push({ ...c, id, kind: c.kind ?? c.id });
      if (interfaceConfigs[c.id]) out.interfaceConfigs[id] = interfaceConfigs[c.id];
    } else if (c.type === "workflow") {
      if (stack.includes(c.id)) throw new Error("A workflow block contains its own workflow (directly or through another block)");
      const doc = await getWorkflow(c.id);
      if (!doc) throw new Error(`Workflow block "${c.id}" not found`);
      const sub = await expand(
        doc.schema,
        doc.interfaceConfigs ?? {},
        id + ":",
        [...stack, c.id],
        group ? `${group} / ${doc.name}` : doc.name,
      );
      const subAgents = sub.components.filter((s) => s.type === "agent").map((s) => s.id);
      if (subAgents.length === 0) throw new Error(`Workflow block "${doc.name}" has no agents`);
      blocks.set(id, {
        entries: subAgents.filter((a) => !sub.connections.some((e) => e.to === a)),
        exits: subAgents.filter((a) => !sub.connections.some((e) => e.from === a)),
      });
      out.components.push(...sub.components);
      out.connections.push(...sub.connections);
      Object.assign(out.interfaceConfigs, sub.interfaceConfigs);
      out.agents.push(...sub.agents);
    }
  }

  for (const e of schema.connections) {
    const from = prefix + e.from;
    const to = prefix + e.to;
    for (const f of blocks.get(from)?.exits ?? [from]) {
      for (const t of blocks.get(to)?.entries ?? [to]) {
        out.connections.push({ ...e, from: f, to: t });
      }
    }
  }

  return out;
}
