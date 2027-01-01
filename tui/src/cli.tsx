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
import { createQuestionTool } from "./question-tool.js";
import { createDashboardTools } from "./dashboard-tool.js";
import { loadTranscript, sessionsDir } from "./session.js";
import { readSession } from "../../agent_loop/utils/load.js";
import { App, type ApprovalBridge, type QuestionBridge } from "./app.js";
import { AgentSession, sessionLabel } from "./agent-session.js";
import { FileLocks } from "../../agent_loop/utils/file-locks.js";
import { UserApprovalStrategy } from "../../agent_loop/utils/guardrails.js";

const mcpConnections: { close: () => Promise<void> }[] = [];
// One connection per server block, keyed by what the block says: a second session of an agent
// reuses the servers its first session started instead of spawning them again.
const mcpByServers = new Map<string, Promise<NonNullable<AgentSettings["tools"]>>>();
// Start the servers before building the agent, so one that cannot start fails at startup, not mid-run.
async function connectMcp(servers: McpServers | undefined, owner: string) {
  if (!servers) return [];
  const key = JSON.stringify(servers);
  let pending = mcpByServers.get(key);
  if (!pending) {
    pending = createMcpTools(servers).then(mcp => { mcpConnections.push(mcp); return mcp.tools; });
    // A server that failed to start is not cached, so the next attempt reports its own error.
    pending.catch(() => { mcpByServers.delete(key); });
    mcpByServers.set(key, pending);
  }
  try {
    return await pending;
  } catch (error) {
    const commands = Object.entries(servers).map(([name, server]) => `${name} (${[server.command, ...server.args ?? []].join(" ")})`).join(", ");
    throw new Error(`${owner}: cannot start MCP server ${commands}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Opens this folder's graph and the default agent cards in meri-code-web until Ctrl+C. */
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
 * Builds one session of an agent from its config (or the default coding agent) for the TUI. team: the other loaded agents.
 * resumePath: a saved session to continue, picked in /sessions; without it the agent starts a new one.
 * slot and label place it among the live sessions: several may run the same agent, each with its own runtime.
 */
async function loadAgent(cwd: string, name: string, label: string, slot: number, agentPath: string | undefined, config: CliAgentConfig | undefined,
  team: TeamMember[], resumePath: string | undefined, locks: FileLocks, approvals: ApprovalBridge, questions: QuestionBridge): Promise<AgentSession> {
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
  // Every session claims the files it writes, so no two turns edit the same file at once.
  const fileLocks = { locks, owner: label };
  const tools = [
    ...createCodingTools(cwd, fileLocks).filter(tool => !custom || custom.builtInTools.includes(tool.name as AgentTool)),
    ...custom?.builtInTools.includes("ask_user") ? [createQuestionTool((items, signal) => questions.ask(items, signal, label))] : [],
    ...createDashboardTools(cwd, name).filter(tool => custom?.builtInTools.includes(tool.name as AgentTool)),
    ...await connectMcp(custom?.mcpServers, label),
  ];
  const approval = (permissions: Permissions, agent?: string) => ({ tool_execution: [new UserApprovalStrategy(permissions.ask,
    (call, signal) => approvals.request(call, signal, agent), { allow: permissions.allowBash, deny: permissions.denyBash })] });
  // The popup names the session asking; App drops the label while a single session is live.
  const guardrails = approval(custom?.permissions ?? { ask: [], allowBash: [], denyBash: [] }, label);
  // Each subagent asks through the same popup, labelled with its name.
  const subagents: SubagentConfig[] | undefined = custom?.subagents && [];
  for (const { permissions, mcpServers, ...subagent } of custom?.subagents ?? []) {
    const child = `${label} › ${subagent.name}`;
    const mcpTools = await connectMcp(mcpServers, `subagent ${child}`);
    subagents!.push({ ...subagent, contextWindow: subagent.contextWindow ?? listed(subagent.model),
      ...(mcpTools.length > 0 && { tools: [...subagent.tools ?? [], ...mcpTools] }),
      ...(permissions && { guardrails: approval(permissions, child) }) });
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
  return new AgentSession(name, label, slot, runtime, settings, agentPath, storagePath, initialExchanges);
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
  // One session per agent card at startup; /sessions adds more of the same agent alongside them.
  const build = async (slot: number, resumePath?: string) => {
    const member = team[slot];
    const name = member?.name ?? "main";
    const session = await loadAgent(cwd, name, sessionLabel(name, sessions.map(item => item.label)), slot, configs[slot], member?.config,
      team.filter(other => other !== member), resumePath, locks, approvals, questions);
    sessions.push(session);
    return session;
  };
  for (const slot of configs.keys()) await build(slot);
  // Every session built is closed on exit (closing twice is fine).
  const open = (slot: number, path?: string) => build(slot, path);
  try {
    const app = render(<App sessions={sessions.slice()} cwd={cwd} approvals={approvals} questions={questions} open={open} />, { exitOnCtrlC: false, alternateScreen: true });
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
