import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createInterface } from "node:readline";
import { Agent, Storage } from "./agent.js";
import { UserApprovalStrategy } from "./utils/guardrails.js";
import { AgentRuntime } from "./utils/runtime.js";
import { Type } from "@sinclair/typebox";
import type { ToolInput } from "./models/model.js";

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
const agent = new Agent({
  storage: Storage.Disk,
  storagePath,
  model: "deepseek/deepseek-flash",
  maxTokens: 1024,
  systemPrompt: "Weather data is simulated. If a tool is refused, stop calling tools and explain what you could complete.",
  tools,
  guardrails: { tool_execution: [approval] },
});
const runtime = new AgentRuntime(agent);

try {
  console.log("User:", message);
  let round = 1;
  let pending = 0;
  console.log("\n--- Model round 1 ---");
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
      pending++;
      console.log("\nTool call:", event.call.name, JSON.stringify(event.call.arguments));
      currentType = undefined;
    } else if (event.type === "tool_result") {
      const { call, result } = event;
      console.log(`Tool result (${call.name}):`, result.status === "blocked"
        ? "Refused" : JSON.stringify(result.result.content));
      if (--pending === 0) {
        console.log("Sending tool results back to DeepSeek.");
        console.log(`\n--- Model round ${++round} ---`);
      }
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
