import React from "react";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "ink";
import { Agent, Storage } from "../../agent_loop/agent.js";
import type { AgentSettings } from "../../agent_loop/utils/configs.js";
import { createCodingTools } from "../../agent_loop/utils/tools.js";
import { AgentRuntime } from "../../agent_loop/utils/runtime.js";
import { cliPathsFromArgs, loadAgentConfig, loadModelOptions, modelContextWindow, type Permissions } from "./agent-config.js";
import { loadTranscript } from "./session.js";
import { readSession } from "../../agent_loop/utils/load.js";
import { App, type ApprovalBridge } from "./app.js";
import { UserApprovalStrategy } from "../../agent_loop/utils/guardrails.js";

try {
  const { agent: agentPath, resume: resumePath } = cliPathsFromArgs(process.argv.slice(2));
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("otto needs an interactive terminal");
  const cwd = process.cwd();
  const custom = agentPath ? loadAgentConfig(agentPath) : undefined;
  const storagePath = resumePath ? resolve(cwd, resumePath) : resolve(cwd, `.otto-sessions/${randomUUID()}.jsonl`);
  const saved = resumePath ? readSession(storagePath, {}).settings : undefined;
  const model = saved ? saved.model : custom?.model ?? process.env.OTTO_MODEL ?? "deepseek/deepseek-flash";
  const listed = (name: string) => { try { return modelContextWindow(loadModelOptions(), name); } catch { return undefined; } };
  const listedWindow = listed(model);
  const contextWindow = saved ? saved.contextWindow ?? listedWindow : custom?.contextWindow ?? listedWindow;
  // DECISION: default effort to medium; Anthropic has no reasoningEffort setting yet.
  const generation = model.startsWith("anthropic/") || custom?.generation?.reasoningEffort
    ? custom?.generation
    : { ...custom?.generation, reasoningEffort: "medium" as const };
  const effort = saved ? saved.generation?.reasoningEffort : generation?.reasoningEffort;
  const initialExchanges = resumePath ? loadTranscript(storagePath) : [];
  const tools = createCodingTools(cwd).filter(tool => !custom || custom.builtInTools.includes(tool.name as "read" | "write" | "edit" | "bash"));
  // The App installs the popup handler once it mounts; tool calls only start after that.
  const approvals: ApprovalBridge = { request: async () => false };
  const approval = (permissions: Permissions, agent?: string) => ({ tool_execution: [new UserApprovalStrategy(permissions.ask,
    (call, signal) => approvals.request(call, signal, agent), { allow: permissions.allowBash, deny: permissions.denyBash })] });
  const guardrails = approval(custom?.permissions ?? { ask: [], allowBash: [], denyBash: [] });
  // Each subagent asks through the same popup, labelled with its name.
  const subagents = custom?.subagents?.map(({ permissions, ...subagent }) =>
    ({ ...subagent, contextWindow: subagent.contextWindow ?? listed(subagent.model),
      ...(permissions && { guardrails: approval(permissions, subagent.name) }) }));
  const settings: AgentSettings = saved ? { ...saved, contextWindow, tools, subagents, guardrails } : {
    storage: Storage.Disk,
    storagePath,
    model,
    maxTokens: custom?.maxTokens ?? 4096,
    contextWindow,
    generation,
    skills: custom?.skills,
    subagents,
    systemPrompt: custom?.systemPrompt ?? `You are a coding agent working in ${cwd}. Read files before changing them. Make focused changes and report what you did.`,
    tools,
    guardrails,
  };
  const runtime = resumePath ? AgentRuntime.loadSession(storagePath, { tools, subagents, contextWindow, guardrails }) : new AgentRuntime(new Agent(settings));
  try {
    const app = render(<App runtime={runtime} cwd={cwd} model={model} effort={effort} agent={settings} agentPath={agentPath} approvals={approvals} initialExchanges={initialExchanges} />, { exitOnCtrlC: false, alternateScreen: true });
    await app.waitUntilExit();
  } finally {
    runtime.closeSession();
    if (existsSync(storagePath)) console.log(`Resume this session with: otto${agentPath ? ` --agent ${resolve(cwd, agentPath)}` : ""} --resume ${storagePath}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
