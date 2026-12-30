import { Type } from "@sinclair/typebox";
import type { ToolInput } from "../models/model.js";
import type { AgentSettings } from "../utils/configs.js";
import type { AgentEvent } from "../utils/runtime.js";

/**
 * A workflow is a DAG of agents joined by interface nodes. An interface is a tool given to the
 * agents before it; what they send through it becomes the input of the agents after it.
 * Agents never connect to each other directly.
 *
 * - delegate (1 → many): send tasks to any subset of the next agents.
 * - route (1 → many): pick exactly one next agent.
 * - forward (1 → 1): pass a result to the next agent.
 * - accumulate (many → 1): every previous agent sends its result to one next agent.
 */
export type InterfaceKind = "delegate" | "route" | "forward" | "accumulate";

export interface InterfaceConfig {
  kind: InterfaceKind;
  /** Name of the tool the previous agents call. Defaults to the interface id. */
  toolName?: string;
  description?: string;
}

export interface WorkflowAgent {
  settings: AgentSettings;
  /** Shown to neighbouring agents in their prompts. */
  description: string;
}

export interface WorkflowSchema {
  components: { id: string; type: "agent" | "interface" }[];
  connections: { from: string; to: string }[];
}

export type WorkflowEvent = AgentEvent & { agentId: string };

interface Message { from: string; to: string; content: string }

interface Link { id: string; config: InterfaceConfig; inputs: string[]; outputs: string[] }

const toolNamePattern = /^[a-zA-Z][a-zA-Z0-9_]*$/;
const listAgents = (ids: string[], agents: Record<string, WorkflowAgent>) =>
  ids.map(id => `- ${id}: ${agents[id].description}`).join("\n");

/** Validate the graph, order agents in levels (Kahn) and wire each interface into its agents. */
export function compileWorkflow(schema: WorkflowSchema, agents: Record<string, WorkflowAgent>,
  interfaces: Record<string, InterfaceConfig>): CompiledWorkflow {
  const types = new Map<string, "agent" | "interface">();
  for (const { id, type } of schema.components) {
    if (types.has(id)) throw new Error(`Duplicate workflow node: ${id}`);
    if (type === "agent" && !agents[id]) throw new Error(`No agent settings for ${id}`);
    if (type === "interface" && !interfaces[id]) throw new Error(`No interface config for ${id}`);
    types.set(id, type);
  }

  const incoming = new Map([...types.keys()].map(id => [id, [] as string[]]));
  const outgoing = new Map([...types.keys()].map(id => [id, [] as string[]]));
  for (const { from, to } of schema.connections) {
    if (!types.has(from) || !types.has(to)) throw new Error(`Connection ${from} → ${to} references an unknown node`);
    if (types.get(from) === types.get(to)) throw new Error(`Connection ${from} → ${to} must join an agent and an interface`);
    outgoing.get(from)!.push(to);
    incoming.get(to)!.push(from);
  }

  const links = [...types].filter(([, type]) => type === "interface").map(([id]): Link => {
    const config = interfaces[id];
    const link = { id, config, inputs: incoming.get(id)!, outputs: outgoing.get(id)! };
    if (!link.inputs.length || !link.outputs.length) throw new Error(`Interface ${id} needs agents on both sides`);
    const many = config.kind === "accumulate" ? link.outputs.length > 1
      : config.kind === "forward" ? link.inputs.length > 1 || link.outputs.length > 1
      : link.inputs.length > 1;
    if (many) throw new Error(`Interface ${id} (${config.kind}) has too many connections`);
    if (!toolNamePattern.test(config.toolName ?? id)) throw new Error(`Invalid tool name for interface ${id}`);
    return link;
  });

  // Kahn's algorithm over every node; levels then keep agents only.
  const degree = new Map([...incoming].map(([id, from]) => [id, from.length]));
  const levels: string[][] = [];
  let current = [...types.keys()].filter(id => degree.get(id) === 0);
  let visited = 0;
  while (current.length) {
    visited += current.length;
    const agentsHere = current.filter(id => types.get(id) === "agent");
    if (agentsHere.length) levels.push(agentsHere);
    const next: string[] = [];
    for (const id of current) for (const to of outgoing.get(id)!) {
      degree.set(to, degree.get(to)! - 1);
      if (degree.get(to) === 0) next.push(to);
    }
    current = next;
  }
  if (visited < types.size) throw new Error("Cycle detected in workflow graph");

  return new CompiledWorkflow(levels, links, agents);
}

export class CompiledWorkflow {
  constructor(
    /** Agent ids grouped by level; agents in one level run in parallel. */
    readonly levels: string[][],
    private readonly links: Link[],
    private readonly agents: Record<string, WorkflowAgent>,
  ) {}

  /** System prompt additions for an agent: where its input comes from and where its output goes. */
  promptFor(id: string): string {
    const parts: string[] = [];
    for (const link of this.links) {
      if (link.outputs.includes(id)) parts.push(`You are part of a workflow. Your input comes from:\n${listAgents(link.inputs, this.agents)}`);
      if (!link.inputs.includes(id)) continue;
      const tool = link.config.toolName ?? link.id;
      const targets = listAgents(link.outputs, this.agents);
      parts.push({
        delegate: `You are part of a workflow. Once you have enough information, delegate work with the ${tool} tool to a subset (or all) of these agents:\n${targets}`,
        route: `You are the routing step of a workflow. Do not solve the task yourself; call ${tool} with exactly one of these agents, even if the match is imperfect:\n${targets}`,
        forward: `You are part of a workflow. When done, send your result with the ${tool} tool to:\n${targets}`,
        accumulate: `You are part of a workflow. When done, send your result with the ${tool} tool; it is combined with other agents' results for:\n${targets}`,
      }[link.config.kind]);
    }
    return parts.join("\n\n");
  }

  /** Interface tools for an agent; calls append to `outbox` and end the agent's run. */
  toolsFor(id: string, outbox: Message[]): ToolInput[] {
    return this.links.filter(link => link.inputs.includes(id)).map((link): ToolInput => {
      const targets = Type.Union(link.outputs.map(out => Type.Literal(out, { description: this.agents[out].description })));
      const send = (to: string, content: string) => outbox.push({ from: id, to, content });
      const kind = link.config.kind;
      return {
        name: link.config.toolName ?? link.id,
        label: link.id,
        description: link.config.description ?? {
          delegate: "Delegate tasks to the next agents in the workflow",
          route: "Route the work to one next agent in the workflow",
          forward: "Forward your result to the next agent in the workflow",
          accumulate: "Send your result to be combined for the next agent in the workflow",
        }[kind],
        terminate: true,
        parameters: kind === "delegate"
          ? Type.Object({ tasks: Type.Array(Type.Object({
              agent: targets,
              task: Type.String({ minLength: 1, description: "Self-contained task: inputs, expected output, acceptance criteria" }),
            }), { minItems: 1 }) })
          : kind === "route"
            ? Type.Object({ route: targets, result: Type.String({ description: "Context to pass to the chosen agent" }) })
            : Type.Object({ result: Type.String({ description: "The result of your work" }) }),
        async execute(_toolCallId, params) {
          const args = params as { tasks?: { agent: string; task: string }[]; route?: string; result?: string };
          if (kind === "delegate") for (const { agent, task } of args.tasks!) send(agent, task);
          else if (kind === "route") send(args.route!, args.result!);
          else for (const out of link.outputs) send(out, args.result!);
          return { content: [{ type: "text" as const, text: "Sent." }] };
        },
      };
    });
  }

  /**
   * Run level by level. `inputs` holds the user message of each first-level agent. Later agents
   * start only if something was sent to them. Returns each agent's final text.
   */
  async run(inputs: Record<string, string>, onEvent?: (event: WorkflowEvent) => void | Promise<void>,
    signal?: AbortSignal): Promise<Record<string, string>> {
    const [first = [], ...rest] = this.levels;
    for (const id of first) if (!inputs[id]) throw new Error(`Missing input for first-level agent ${id}`);
    const { Agent } = await import("../agent.js");
    const { AgentRuntime } = await import("../utils/runtime.js");
    const outbox: Message[] = [];
    const outputs: Record<string, string> = {};

    const runAgent = async (id: string, message: string) => {
      const { settings } = this.agents[id];
      const agent = new Agent({
        ...settings,
        systemPrompt: [settings.systemPrompt, this.promptFor(id)].filter(Boolean).join("\n\n"),
        tools: [...settings.tools ?? [], ...this.toolsFor(id, outbox)],
      });
      const runtime = new AgentRuntime(agent);
      try {
        await runtime.chat(message, event => onEvent?.({ ...event, agentId: id }), signal);
        const last = (await runtime.getMessages()).filter(m => m.role === "assistant").at(-1);
        outputs[id] = last?.role === "assistant"
          ? last.content.filter(block => block.type === "text").map(block => block.text).join("").trim() : "";
      } finally {
        runtime.closeSession();
        await agent.flushed();
      }
    };

    await Promise.all(first.map(id => runAgent(id, inputs[id])));
    for (const level of rest) {
      await Promise.all(level.flatMap(id => {
        const received = outbox.filter(message => message.to === id);
        if (!received.length) return [];
        return [runAgent(id, received.map(message => `[${message.from}]: ${message.content}`).join("\n\n"))];
      }));
    }
    return outputs;
  }
}
