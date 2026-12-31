import React from "react";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { render } from "ink";
import { Agent, Storage } from "../../agent_loop/agent.js";
import type { AgentSettings } from "../../agent_loop/utils/configs.js";
import { createCodingTools } from "../../agent_loop/utils/tools.js";
import { AgentRuntime } from "../../agent_loop/utils/runtime.js";
import { createMcpTools } from "../../agent_loop/utils/mcp.js";
import type { SubagentConfig } from "../../agent_loop/patterns/subagents.js";
import { cliPathsFromArgs, loadAgentConfig, withRepo, loadModelOptions, modelContextWindow, type McpServers, type Permissions } from "./agent-config.js";
import { loadTranscript } from "./session.js";
import { readSession } from "../../agent_loop/utils/load.js";
import { App, type ApprovalBridge } from "./app.js";
import { UserApprovalStrategy } from "../../agent_loop/utils/guardrails.js";

const mcpConnections: { close: () => Promise<void> }[] = [];
// Connect before building the agent, so a server that is down fails at startup, not mid-run.
async function connectMcp(servers: McpServers | undefined, owner: string) {
  if (!servers) return [];
  try {
    const mcp = await createMcpTools(servers);
    mcpConnections.push(mcp);
    return mcp.tools;
  } catch (error) {
    const urls = Object.entries(servers).map(([name, server]) => `${name} (${server.url})`).join(", ");
    throw new Error(`${owner}: cannot connect to MCP server ${urls}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Runs the meri-code-web dev server on this folder's knowledge graph until Ctrl+C. */
async function webview(repo: string): Promise<void> {
  const app = resolve(import.meta.dirname, "../../meri-code-web");
  if (!existsSync(resolve(app, "node_modules"))) throw new Error(`Install the web viewer first: cd ${app} && npm install`);
  const vite = spawn("npx", ["vite", "--open"], { cwd: app, stdio: "inherit", env: { ...process.env, OTTO_REPO: repo } });
  // Ctrl+C reaches vite through the shared terminal; otto just waits for it to stop.
  process.on("SIGINT", () => {});
  const code = await new Promise<number | null>((done, fail) => vite.on("error", fail).on("exit", done));
  if (code) process.exitCode = code;
}

try {
  const { agent: agentPath, resume: resumePath, webview: web } = cliPathsFromArgs(process.argv.slice(2));
  if (web) {
    await webview(process.cwd());
    process.exit();
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("otto needs an interactive terminal");
  const cwd = process.cwd();
  const custom = agentPath ? withRepo(loadAgentConfig(agentPath), cwd) : undefined;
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
  const tools = [
    ...createCodingTools(cwd).filter(tool => !custom || custom.builtInTools.includes(tool.name as "read" | "write" | "edit" | "bash")),
    ...await connectMcp(custom?.mcpServers, "agent"),
  ];
  // The App installs the popup handler once it mounts; tool calls only start after that.
  const approvals: ApprovalBridge = { request: async () => false };
  const approval = (permissions: Permissions, agent?: string) => ({ tool_execution: [new UserApprovalStrategy(permissions.ask,
    (call, signal) => approvals.request(call, signal, agent), { allow: permissions.allowBash, deny: permissions.denyBash })] });
  const guardrails = approval(custom?.permissions ?? { ask: [], allowBash: [], denyBash: [] });
  // Each subagent asks through the same popup, labelled with its name.
  const subagents: SubagentConfig[] | undefined = custom?.subagents && [];
  for (const { permissions, mcpServers, ...subagent } of custom?.subagents ?? []) {
    const mcpTools = await connectMcp(mcpServers, `subagent ${subagent.name}`);
    subagents!.push({ ...subagent, contextWindow: subagent.contextWindow ?? listed(subagent.model),
      ...(mcpTools.length > 0 && { tools: [...subagent.tools ?? [], ...mcpTools] }),
      ...(permissions && { guardrails: approval(permissions, subagent.name) }) });
  }
  const settings: AgentSettings = saved ? { ...saved, contextWindow, tools, subagents, guardrails } : {
    storage: Storage.Disk,
    storagePath,
    model,
    // Leaving it out lets the provider decide; only Anthropic requires a limit.
    maxTokens: custom?.maxTokens ?? (model.startsWith("anthropic/") ? 4096 : undefined),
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
} finally {
  await Promise.allSettled(mcpConnections.map(mcp => mcp.close()));
}
