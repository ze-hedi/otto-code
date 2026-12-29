import React from "react";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { render } from "ink";
import { Agent, Storage } from "../../agent_loop/agent.js";
import { createCodingTools } from "../../agent_loop/utils/tools.js";
import { AgentRuntime } from "../../agent_loop/utils/runtime.js";
import { agentPathFromArgs, loadAgentConfig } from "./agent-config.js";
import { App } from "./app.js";

try {
  const agentPath = agentPathFromArgs(process.argv.slice(2));
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("otto needs an interactive terminal");
  const cwd = process.cwd();
  const custom = agentPath ? loadAgentConfig(agentPath) : undefined;
  const model = custom?.model ?? process.env.OTTO_MODEL ?? "deepseek/deepseek-flash";
  const storagePath = resolve(cwd, `.otto-sessions/${randomUUID()}.jsonl`);
  const runtime = new AgentRuntime(new Agent({
    storage: Storage.Disk,
    storagePath,
    model,
    maxTokens: custom?.maxTokens ?? 4096,
    contextWindow: custom?.contextWindow,
    generation: custom?.generation,
    skills: custom?.skills,
    subagents: custom?.subagents,
    systemPrompt: custom?.systemPrompt ?? `You are a coding agent working in ${cwd}. Read files before changing them. Make focused changes and report what you did.`,
    tools: createCodingTools(cwd).filter(tool => !custom || custom.builtInTools.includes(tool.name as "read" | "write" | "edit" | "bash")),
  }));
  try {
    const app = render(<App runtime={runtime} cwd={cwd} model={model} />, { exitOnCtrlC: false, alternateScreen: true });
    await app.waitUntilExit();
  } finally {
    runtime.closeSession();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
