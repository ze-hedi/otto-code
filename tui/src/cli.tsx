import React from "react";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "ink";
import { Agent, Storage } from "../../agent_loop/agent.js";
import type { AgentSettings } from "../../agent_loop/utils/configs.js";
import { createCodingTools } from "../../agent_loop/utils/tools.js";
import { AgentRuntime } from "../../agent_loop/utils/runtime.js";
import { cliPathsFromArgs, loadAgentConfig, loadModelOptions, modelContextWindow } from "./agent-config.js";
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
  const listedWindow = (() => { try { return modelContextWindow(loadModelOptions(), model); } catch { return undefined; } })();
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
  const guardrails = { tool_execution: [new UserApprovalStrategy(custom?.permissions.ask ?? [], (call, signal) => approvals.request(call, signal),
    { allow: custom?.permissions.allowBash, deny: custom?.permissions.denyBash })] };
  const settings: AgentSettings = saved ? { ...saved, contextWindow, tools, subagents: custom?.subagents, guardrails } : {
    storage: Storage.Disk,
    storagePath,
    model,
    maxTokens: custom?.maxTokens ?? 4096,
    contextWindow,
    generation,
    skills: custom?.skills,
    subagents: custom?.subagents,
    systemPrompt: custom?.systemPrompt ?? `You are a coding agent working in ${cwd}. Read files before changing them. Make focused changes and report what you did.`,
    tools,
    guardrails,
  };
  const runtime = resumePath ? AgentRuntime.loadSession(storagePath, { tools, subagents: custom?.subagents, contextWindow, guardrails }) : new AgentRuntime(new Agent(settings));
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
