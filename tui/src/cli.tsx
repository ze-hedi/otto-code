import React from "react";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { render } from "ink";
import { Agent, Storage } from "../../agent_loop/agent.js";
import type { AgentSettings } from "../../agent_loop/utils/configs.js";
import { createCodingTools } from "../../agent_loop/utils/tools.js";
import { AgentRuntime } from "../../agent_loop/utils/runtime.js";
import { createMcpTools } from "../../agent_loop/utils/mcp.js";
import type { SubagentConfig } from "../../agent_loop/patterns/subagents.js";
import { agentName, cliPathsFromArgs, defaultAgentPaths, loadAgentConfig, withRepo, withTeam, loadModelOptions, modelContextWindow,
  type AgentTool, type CliAgentConfig, type McpServers, type Permissions, type TeamMember } from "./agent-config.js";
import { createPlanTool } from "./plan-tool.js";
import { createQuestionTool } from "./question-tool.js";
import { createDashboardTools } from "./dashboard-tool.js";
import { loadTranscript, sessionsDir } from "./session.js";
import { readSession } from "../../agent_loop/utils/load.js";
import { App, type ApprovalBridge, type QuestionBridge } from "./app.js";
import { AgentSession } from "./agent-session.js";
import { FileLocks } from "../../agent_loop/utils/file-locks.js";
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
  // Ctrl+C reaches vite through the shared terminal; meri-code just waits for it to stop.
  process.on("SIGINT", () => {});
  const code = await new Promise<number | null>((done, fail) => vite.on("error", fail).on("exit", done));
  if (code) process.exitCode = code;
}

/**
 * Builds one agent from its config (or the default coding agent) and wraps it in a session for the TUI. team: the other loaded agents.
 * resumePath: a saved session to continue, picked in /sessions; without it the agent starts a new one.
 */
async function loadAgent(cwd: string, name: string, agentPath: string | undefined, config: CliAgentConfig | undefined, team: TeamMember[],
  resumePath: string | undefined, locks: FileLocks, approvals: ApprovalBridge, questions: QuestionBridge, labelled: boolean): Promise<AgentSession> {
  const custom = config && withTeam(withRepo(config, cwd), team);
  const storagePath = resumePath ? resolve(cwd, resumePath) : join(sessionsDir(cwd), `${name}-${randomUUID()}.jsonl`);
  const saved = resumePath ? readSession(storagePath, {}).settings : undefined;
  const model = saved ? saved.model : custom?.model ?? process.env.OTTO_MODEL ?? "deepseek/deepseek-flash";
  const listed = (name: string) => { try { return modelContextWindow(loadModelOptions(), name); } catch { return undefined; } };
  const listedWindow = listed(model);
  const contextWindow = saved ? saved.contextWindow ?? listedWindow : custom?.contextWindow ?? listedWindow;
  // DECISION: default effort to medium; Anthropic has no reasoningEffort setting yet.
  const generation = model.startsWith("anthropic/") || custom?.generation?.reasoningEffort
    ? custom?.generation
    : { ...custom?.generation, reasoningEffort: "medium" as const };
  const initialExchanges = resumePath ? loadTranscript(storagePath) : [];
  // Every agent claims the files it writes, so two agents never edit the same file at once.
  const fileLocks = { locks, owner: name };
  const tools = [
    ...createCodingTools(cwd, fileLocks).filter(tool => !custom || custom.builtInTools.includes(tool.name as AgentTool)),
    ...custom?.builtInTools.includes("submit_plan") ? [createPlanTool(cwd, team.map(member => member.name))] : [],
    ...custom?.builtInTools.includes("ask_user") ? [createQuestionTool((items, signal) => questions.ask(items, signal, labelled ? name : undefined))] : [],
    ...createDashboardTools(cwd, name).filter(tool => custom?.builtInTools.includes(tool.name as AgentTool)),
    ...await connectMcp(custom?.mcpServers, labelled ? name : "agent"),
  ];
  const approval = (permissions: Permissions, agent?: string) => ({ tool_execution: [new UserApprovalStrategy(permissions.ask,
    (call, signal) => approvals.request(call, signal, agent), { allow: permissions.allowBash, deny: permissions.denyBash })] });
  // With several agents, every popup names the agent asking.
  const guardrails = approval(custom?.permissions ?? { ask: [], allowBash: [], denyBash: [] }, labelled ? name : undefined);
  // Each subagent asks through the same popup, labelled with its name.
  const subagents: SubagentConfig[] | undefined = custom?.subagents && [];
  for (const { permissions, mcpServers, ...subagent } of custom?.subagents ?? []) {
    const label = labelled ? `${name} › ${subagent.name}` : subagent.name;
    const mcpTools = await connectMcp(mcpServers, `subagent ${label}`);
    subagents!.push({ ...subagent, contextWindow: subagent.contextWindow ?? listed(subagent.model),
      ...(mcpTools.length > 0 && { tools: [...subagent.tools ?? [], ...mcpTools] }),
      ...(permissions && { guardrails: approval(permissions, label) }) });
  }
  const settings: AgentSettings = saved ? { ...saved, contextWindow, tools, subagents, guardrails, fileLocks } : {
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
    fileLocks,
  };
  const runtime = resumePath ? AgentRuntime.loadSession(storagePath, { tools, subagents, contextWindow, guardrails, fileLocks }) : new AgentRuntime(new Agent(settings));
  return new AgentSession(name, runtime, settings, agentPath, storagePath, initialExchanges, () => locks.releaseAll(name));
}

try {
  const { agents: givenPaths, webview: web } = cliPathsFromArgs(process.argv.slice(2));
  // Without --agent, every card in agents-cards/ is loaded.
  const agentPaths = givenPaths.length ? givenPaths : defaultAgentPaths();
  if (web) {
    await webview(process.cwd());
    process.exit();
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("meri-code needs an interactive terminal");
  const cwd = process.cwd();
  const locks = new FileLocks();
  // The App installs the popup handler once it mounts; tool calls only start after that.
  const approvals: ApprovalBridge = { request: async () => false };
  const questions: QuestionBridge = { ask: async () => undefined };
  const sessions: AgentSession[] = [];
  // Every config is read before any agent is built: each agent's {{AGENTS}} lists the others.
  const team: TeamMember[] = agentPaths.map(path => ({ name: agentName(path), config: loadAgentConfig(path) }));
  const configs = agentPaths.length ? agentPaths : [undefined];
  const build = (index: number, resumePath?: string) => {
    const member = team[index];
    return loadAgent(cwd, member?.name ?? "main", configs[index], member?.config, team.filter(other => other !== member),
      resumePath, locks, approvals, questions, configs.length > 1);
  };
  for (const index of configs.keys()) sessions.push(await build(index));
  // /sessions rebuilds an agent on a saved session; every session built is closed on exit (closing twice is fine).
  const resume = async (index: number, path: string) => {
    const session = await build(index, path);
    sessions.push(session);
    return session;
  };
  try {
    const app = render(<App sessions={sessions.slice()} cwd={cwd} approvals={approvals} questions={questions} resume={resume} />, { exitOnCtrlC: false, alternateScreen: true });
    await app.waitUntilExit();
  } finally {
    for (const session of sessions) session.runtime.closeSession();
    console.log(`Sessions are saved in ${sessionsDir(cwd)}; reopen one with /sessions`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await Promise.allSettled(mcpConnections.map(mcp => mcp.close()));
}
