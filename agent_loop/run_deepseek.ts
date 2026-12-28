import { Agent } from "./agent.js";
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

const agent = new Agent({
  model: "deepseek/deepseek-flash",
  maxTokens: 1024,
  tools: [weatherTool],
});
const runtime = new AgentRuntime(agent);

try {
  let currentType: "text" | "thinking" | undefined;
  for await (const event of runtime.stream(message)) {
    if (event.type === "text" || event.type === "thinking") {
      if (event.type !== currentType) {
        if (currentType) process.stdout.write("\n");
        process.stdout.write(event.type === "thinking" ? "Thinking: " : "Response: ");
        currentType = event.type;
      }
      process.stdout.write(event.text);
    } else if (event.type === "tool_call") {
      console.log("\nTool call:", JSON.stringify(event.call, null, 2));
      if (event.call.name === weatherTool.name) {
        const result = await weatherTool.execute(event.call.id, event.call.arguments);
        console.log("Tool result:", JSON.stringify(result, null, 2));
      }
      currentType = undefined;
    }
  }
  process.stdout.write("\n");
} catch (error) {
  console.error("DeepSeek request failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
