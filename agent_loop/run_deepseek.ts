import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { Agent, Storage } from "./agent.js";
import { UserApprovalStrategy } from "./utils/guardrails.js";
import { AgentRuntime } from "./utils/runtime.js";
import { Type } from "@sinclair/typebox";
import type { ToolInput } from "./models/model.js";

const message = process.argv.slice(2).join(" ");
if (!message) {
  console.error('Usage: node --import tsx agent_loop/run_deepseek.ts "Your message"');
  process.exit(1);
}

const weatherTool: ToolInput = {
  name: "get_weather",
  label: "Get weather",
  description: "Get the current weather for a city.",
  parameters: Type.Object({ city: Type.String({ description: "The city to check" }) }),
  promptSnippet: "Use get_weather to check the weather for a city.",
  execute: async () => ({
    content: [{ type: "text", text: "Sunny, 22°C." }],
  }),
};

const input = createInterface({ input: process.stdin, output: process.stdout });
const answers = input[Symbol.asyncIterator]();
const approval = new UserApprovalStrategy([weatherTool.name], async (call) => {
  process.stdout.write(`Run ${call.name}? Type yes to approve: `);
  const answer = await answers.next();
  return !answer.done && answer.value === "yes";
});

const storagePath = resolve(process.env.OTTO_SESSION_PATH || `.otto-sessions/deepseek-${randomUUID()}.jsonl`);
const agent = new Agent({
  storage: Storage.Disk,
  storagePath,
  model: "deepseek/deepseek-flash",
  maxTokens: 1024,
  tools: [weatherTool],
  guardrails: { tool_execution: [approval] },
});
const runtime = new AgentRuntime(agent);

try {
  let currentType: "text" | "thinking" | undefined;
  for await (const event of runtime.run(message)) {
    if (event.type === "text" || event.type === "thinking") {
      if (event.type !== currentType) {
        if (currentType) process.stdout.write("\n");
        process.stdout.write(event.type === "thinking" ? "Thinking: " : "Response: ");
        currentType = event.type;
      }
      process.stdout.write(event.text);
    } else if (event.type === "tool_call") {
      console.log("\nTool call:", JSON.stringify(event.call, null, 2));
      currentType = undefined;
    } else if (event.type === "tool_result") {
      console.log("Tool result:", JSON.stringify(event.result, null, 2));
    } else if (event.type === "finish") {
      console.log("\nFinished:", event.reason);
    }
  }
  process.stdout.write("\n");
} catch (error) {
  console.error("DeepSeek request failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  input.close();
  agent.flush();
  console.error(`Session saved to ${storagePath}`);
}
