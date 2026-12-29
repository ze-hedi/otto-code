import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Agent, Storage } from "./agent.js";
import { createMcpTools, type McpServerConfig } from "./utils/mcp.js";
import { toolSystemPrompt } from "./models/model.js";
import { createCodingTools } from "./utils/tools.js";
import { terminalHandler } from "./utils/events.js";
import { AgentRuntime } from "./utils/runtime.js";

const playground = process.cwd();
// Optional JSON map: {"filesystem":{"url":"http://localhost:3001/mcp"}}
const mcpServers = JSON.parse(process.env.OTTO_MCP_SERVERS || "{}") as Record<string, McpServerConfig>;
const mcp = await createMcpTools(mcpServers);
const tools = [...createCodingTools(playground), ...mcp.tools];
const systemPrompt = `You are a coding agent working in ${playground}. Read files before changing them. Make focused changes and report what you did.`;
const storagePath = resolve(process.env.OTTO_SESSION_PATH || `.otto-sessions/deepseek-${randomUUID()}.jsonl`);
const agent = new Agent({
  storage: Storage.Disk,
  storagePath,
  model: "deepseek/deepseek-flash",
  maxTokens: 4096,
  systemPrompt,
  tools,
});
const runtime = new AgentRuntime(agent);
const input = createInterface({ input: process.stdin, output: process.stdout });

console.log("--- System prompt ---");
console.log(toolSystemPrompt(agent.systemPrompt, tools));
console.log();

try {
  while (true) {
    const message = (await input.question("You: ")).trim();
    if (!message) continue;
    if (message === "/exit" || message === "/quit") break;
    try {
      await runtime.chat(message, terminalHandler());
    } catch (error) {
      console.error("DeepSeek request failed:", error instanceof Error ? error.message : error);
    }
  }
} finally {
  input.close();
  runtime.closeSession();
  await mcp.close();
  console.error(`Session saved to ${storagePath}`);
}
