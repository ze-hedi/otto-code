---
title: MCP bridge
sources:
  - agents/mcp-bridge.ts
last_commit: 9c6b0e2
---

# MCP bridge

**Summary:** A thin wrapper around the Model Context Protocol SDK client: connect over Streamable HTTP, list tools, call a tool. It is the lowest level of MCP access in the codebase.
**Main code:** `agents/mcp-bridge.ts`
**Parent:** [Agents](entry.md)
**Related:** [PiAgent](pi-agent.md)

## Purpose

`mcp-bridge.ts` is a thin wrapper around the Model Context Protocol SDK client. It connects to an MCP gateway over Streamable HTTP, lists the available tools, and exposes a simple `callTool` interface. It is the lowest level of MCP access in the codebase.

## How it works

1. `createMcpBridge(endpoint, timeoutMs)` creates a `StreamableHTTPClientTransport` from the endpoint URL and a `Client` named `pi-agent`.
2. It connects with an abort timeout (default 5000 ms), then calls `client.listTools()`.
3. It normalizes each tool into an `McpToolEntry` (`name`, `description`, `inputSchema`) and returns a `McpBridge` with `tools`, `callTool(name, args)`, and `close()`.

## Key code

- `agents/mcp-bridge.ts`
  - `createMcpBridge` — the factory that connects and lists tools.
  - `McpBridge` — the returned handle (`tools`, `callTool`, `close`).
  - `McpToolEntry` — a normalized tool description.

## Data & config

- `endpoint` — the MCP gateway URL (e.g. `http://localhost:3100`).
- `timeoutMs` — connection timeout, default 5000 ms.

## Gotchas

- This wrapper does not register tools with any agent; that is the job of `PiAgent.connectMcp`, which uses this module.
- `callTool` casts the MCP result content to `any[]`; no result validation happens here.

## Relevant tests

None. `agent_loop/tests/mcp.test.ts` exercises a different client (`agent_loop/utils/mcp.ts`) with an injected fake bridge, so no real MCP connection is tested anywhere in the repository. See [Testing](../testing.md).

## Where to make changes

| Task | Files and symbols |
|---|---|
| Change connection or timeout behaviour | `agents/mcp-bridge.ts` `createMcpBridge`, plus the callers `agents/pi-agent.ts` (`connectMcp`, `connectAllMcp`) and `runtime/src/server.ts` (`/mcp-servers`) |
| Add auth headers | `agents/mcp-bridge.ts` (used for every pod-side MCP connection) |

## Related

- [PiAgent](pi-agent.md) — registers MCP tools into agent sessions.
