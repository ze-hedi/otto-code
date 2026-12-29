import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { Agent, Storage } from "./agent.js";
import { UserApprovalStrategy } from "./utils/guardrails.js";
import { terminalHandler } from "./utils/events.js";
import { AgentRuntime } from "./utils/runtime.js";
import { Type } from "@sinclair/typebox";
import { toolSystemPrompt, type ToolInput } from "./models/model.js";

const message = process.argv.slice(2).join(" ").trim() ||
  "Use get_weather for Paris. Wait for its result, then use to_fahrenheit on the returned Celsius value. " +
  "Finally summarize the sample weather in both units.";

const weatherTool: ToolInput = {
  name: "get_weather",
  label: "Get weather",
  description: "Get simulated weather for a city.",
  parameters: Type.Object({ city: Type.String({ description: "The city to check" }) }),
  promptSnippet: "Use get_weather to check simulated weather for a city.",
  execute: async () => ({
    content: [{ type: "text", text: "Sunny, 22°C." }],
  }),
};

const conversionTool: ToolInput = {
  name: "to_fahrenheit",
  label: "Convert Celsius to Fahrenheit",
  description: "Convert a temperature in degrees Celsius to Fahrenheit.",
  parameters: Type.Object({ celsius: Type.Number() }),
  execute: async (_, args) => {
    const { celsius } = args as { celsius: number };
    return { content: [{ type: "text", text: `${(celsius * 1.8 + 32).toFixed(1)}°F` }] };
  },
};

const tools = [weatherTool, conversionTool];
const input = createInterface({ input: process.stdin, output: process.stdout });
const answers = input[Symbol.asyncIterator]();
const approval = new UserApprovalStrategy(tools.map(tool => tool.name), async (call) => {
  process.stdout.write(`Run ${call.name}(${JSON.stringify(call.arguments)})? Type yes to approve: `);
  const answer = await answers.next();
  return !answer.done && answer.value === "yes";
});

const storagePath = resolve(process.env.OTTO_SESSION_PATH || `.otto-sessions/deepseek-${randomUUID()}.jsonl`);
const systemPrompt = "Weather data is simulated. If a tool is refused, stop calling tools and explain what you could complete.";
const agent = new Agent({
  storage: Storage.Disk,
  storagePath,
  model: "deepseek/deepseek-flash",
  maxTokens: 1024,
  systemPrompt,
  tools,
  guardrails: { tool_execution: [approval] },
});
const runtime = new AgentRuntime(agent);

try {
  console.log("--- System prompt ---");
  console.log(toolSystemPrompt(systemPrompt, tools));
  console.log();
  await runtime.execute(message, terminalHandler());
} catch (error) {
  console.error("DeepSeek request failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  input.close();
  runtime.closeSession();
  console.error(`Session saved to ${storagePath}`);
}
