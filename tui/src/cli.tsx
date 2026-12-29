import React from "react";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { render } from "ink";
import { Agent, Storage } from "../../agent_loop/agent.js";
import { createCodingTools } from "../../agent_loop/utils/tools.js";
import { AgentRuntime } from "../../agent_loop/utils/runtime.js";
import { App } from "./app.js";

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error("otto needs an interactive terminal");
  process.exitCode = 1;
} else {
  const cwd = process.cwd();
  const model = process.env.OTTO_MODEL || "deepseek/deepseek-flash";
  const storagePath = resolve(cwd, `.otto-sessions/${randomUUID()}.jsonl`);
  try {
    const runtime = new AgentRuntime(new Agent({
      storage: Storage.Disk,
      storagePath,
      model,
      maxTokens: 4096,
      systemPrompt: `You are a coding agent working in ${cwd}. Read files before changing them. Make focused changes and report what you did.`,
      tools: createCodingTools(cwd),
    }));
    const app = render(<App runtime={runtime} cwd={cwd} model={model} />, { exitOnCtrlC: false, alternateScreen: true });
    await app.waitUntilExit();
    runtime.closeSession();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
