// A stdio MCP server for the tests: one echo tool, which also returns the ECHO_PREFIX it was started with.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

console.error("echo server starting");
const server = new Server({ name: "echo", version: "1.0.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{ name: "echo", description: "Echo the text", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }],
}));
server.setRequestHandler(CallToolRequestSchema, async request => ({
  content: [{ type: "text", text: `${process.env.ECHO_PREFIX ?? ""}${request.params.arguments?.text} from ${process.cwd()}` }],
}));
await server.connect(new StdioServerTransport());
