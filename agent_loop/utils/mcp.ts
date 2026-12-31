import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Type } from "@sinclair/typebox";
import { Ajv } from "ajv";
import type { ToolInput, ToolResult } from "../models/model.js";

export interface McpServerConfig {
  url: string;
  connectionTimeoutMs?: number;
  callTimeoutMs?: number;
}

export interface McpBridge {
  tools: { name: string; description?: string; inputSchema: Record<string, unknown> }[];
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult>;
  close(): Promise<void>;
}

export async function connectMcpServer(config: McpServerConfig): Promise<McpBridge> {
  const url = new URL(config.url);
  if (!(["http:", "https:"].includes(url.protocol))) throw new Error("MCP URL must use HTTP or HTTPS");
  const timeout = config.connectionTimeoutMs ?? 5000;
  const callTimeout = config.callTimeoutMs ?? 60000;
  if (!Number.isSafeInteger(timeout) || timeout <= 0 || !Number.isSafeInteger(callTimeout) || callTimeout <= 0) {
    throw new Error("MCP timeouts must be positive integers");
  }
  const client = new Client({ name: "otto-agent-loop", version: "1.0.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(url), { timeout });
    const listed = await client.listTools(undefined, { timeout });
    return {
      tools: listed.tools.map(tool => ({ name: tool.name, description: tool.description,
        inputSchema: tool.inputSchema as Record<string, unknown> })),
      async callTool(name, args, signal) {
        const result = await client.callTool({ name, arguments: args }, undefined, { signal, timeout: callTimeout });
        if (!Array.isArray(result.content)) throw new Error(`MCP tool ${name} returned invalid content`);
        return { content: result.content, isError: result.isError === true,
          ...(result.structuredContent !== undefined && { details: { structuredContent: result.structuredContent } }) };
      },
      close: () => client.close(),
    };
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
}

/**
 * Splits an optional `---pi-agent---` block off the end of a tool description:
 *
 *   ---pi-agent---
 *   snippet: <one line for the system prompt>
 *   guidelines:
 *     - <rule for the system prompt>
 *   ---
 */
export function parseToolDescription(raw: string): { description: string; snippet?: string; guidelines?: string[] } {
  const match = raw.match(/\n?---pi-agent---([\s\S]*?)---\s*$/);
  if (!match) return { description: raw.trim() };
  const block = match[1];
  const snippet = block.match(/^[ \t]*snippet:[ \t]*(.+)$/m)?.[1].trim();
  const list = block.match(/guidelines:[ \t]*((?:\n[ \t]*-[ \t]*.+)+)/)?.[1];
  const guidelines = list?.split("\n").map(line => line.replace(/^[ \t]*-[ \t]*/, "").trim()).filter(Boolean);
  return { description: raw.slice(0, match.index).trim(), snippet, guidelines };
}

/** Discover all servers before constructing an Agent. Namespacing avoids local and cross-server collisions. */
export async function createMcpTools(
  servers: Record<string, McpServerConfig>,
  connect: (config: McpServerConfig) => Promise<McpBridge> = connectMcpServer,
): Promise<{ tools: ToolInput[]; close: () => Promise<void> }> {
  const bridges: McpBridge[] = [];
  const tools: ToolInput[] = [];
  const ajv = new Ajv({ strict: false });
  let closed = false;
  try {
    for (const [serverName, config] of Object.entries(servers)) {
      if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(serverName)) throw new Error(`Invalid MCP server name: ${serverName}`);
      const bridge = await connect(config);
      bridges.push(bridge);
      const names = new Set<string>();
      for (const remote of bridge.tools) {
        if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(remote.name)) throw new Error(`Invalid MCP tool name: ${remote.name}`);
        if (names.has(remote.name)) throw new Error(`Duplicate MCP tool on ${serverName}: ${remote.name}`);
        names.add(remote.name);
        if (!remote.inputSchema || remote.inputSchema.type !== "object") throw new Error(`Invalid schema for ${serverName}/${remote.name}`);
        const validate = ajv.compile(remote.inputSchema);
        const name = `${serverName}__${remote.name}`;
        const parsed = parseToolDescription(remote.description ?? "");
        const description = parsed.description || remote.name;
        tools.push({ name, label: `${serverName}: ${remote.name}`, description,
          // The snippet uses the remote name; lead with the name the model must call.
          ...(parsed.snippet && { promptSnippet: `${name}: ${parsed.snippet}` }),
          ...(parsed.guidelines?.length && { promptGuidelines: parsed.guidelines }),
          parameters: Type.Unsafe(remote.inputSchema),
          validateArguments: args => validate(args) ? undefined : ajv.errorsText(validate.errors),
          execute: async (_id, params, signal) => {
            if (closed) throw new Error(`MCP server ${serverName} is closed`);
            return bridge.callTool(remote.name, params as Record<string, unknown>, signal);
          },
        });
      }
    }
  } catch (error) {
    await Promise.allSettled(bridges.map(bridge => bridge.close()));
    throw error;
  }
  return { tools, async close() {
    if (closed) return;
    closed = true;
    await Promise.allSettled(bridges.map(bridge => bridge.close()));
  } };
}
