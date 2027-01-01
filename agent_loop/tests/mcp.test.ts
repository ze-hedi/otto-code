import assert from "node:assert/strict";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Agent } from "../agent.js";
import { connectMcpServer, createMcpTools, type McpBridge, type McpHttpServer } from "../utils/mcp.js";
import { AgentRuntime } from "../utils/runtime.js";

const echoServer = join(import.meta.dirname, "fixtures", "echo-mcp-server.mjs");

test("MCP discovery namespaces tools and routes execution through runtime", async t => {
  const calls: string[] = [];
  const closes: string[] = [];
  const mcp = await createMcpTools({ alpha: { url: "http://a/mcp" }, beta: { url: "http://b/mcp" } }, async config => {
    const server = new URL((config as McpHttpServer).url).host;
    return {
      tools: [{ name: "lookup", description: "Find a value", inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] } }],
      async callTool(name, args, signal) {
        assert.equal(signal?.aborted, false);
        calls.push(`${server}:${name}:${args.key}`);
        return { content: [{ type: "text", text: String(args.key) }], isError: server === "b" };
      },
      async close() { closes.push(server); },
    } satisfies McpBridge;
  });
  t.after(() => mcp.close());
  assert.deepEqual(mcp.tools.map(tool => tool.name), ["alpha__lookup", "beta__lookup"]);
  const runtime = new AgentRuntime(new Agent({ model: "deepseek/test", maxTokens: 100, tools: mcp.tools }));
  const ok = await runtime.executeTool({ id: "1", name: "alpha__lookup", arguments: { key: "x" } });
  assert.equal(ok.status, "executed");
  const failed = await runtime.executeTool({ id: "2", name: "beta__lookup", arguments: { key: "y" } });
  assert.equal(failed.status, "error");
  const invalid = await runtime.executeTool({ id: "3", name: "alpha__lookup", arguments: {} });
  assert.equal(invalid.status, "error");
  assert.deepEqual(calls, ["a:lookup:x", "b:lookup:y"]);
  const guarded = new AgentRuntime(new Agent({ model: "deepseek/test", maxTokens: 100, tools: mcp.tools,
    guardrails: { tool_execution: [{ check: async () => false }] } }));
  assert.equal((await guarded.executeTool({ id: "4", name: "alpha__lookup", arguments: { key: "z" } })).status, "blocked");
  assert.equal(calls.length, 2);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(runtime.executeTool({ id: "5", name: "alpha__lookup", arguments: { key: "z" } }, aborted.signal));
  assert.equal(calls.length, 2);
  await mcp.close();
  assert.deepEqual(closes, ["a", "b"]);
  await mcp.close();
  assert.equal(closes.length, 2);
});

test("failed discovery closes already connected MCP servers", async () => {
  let closed = false;
  await assert.rejects(createMcpTools({ good: { url: "http://a" }, bad: { url: "http://b" } }, async config => ({
    tools: [{ name: "lookup", inputSchema: (config as McpHttpServer).url.endsWith("b") ? {} : { type: "object" } }],
    async callTool() { return { content: [] }; },
    async close() { closed = true; },
  })), /Invalid schema/);
  assert.equal(closed, true);
});

test("a server given as a command is started, called over stdio and stopped on close", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "otto-mcp-"));
  const bridge = await connectMcpServer({ command: process.execPath, args: [echoServer], env: { ECHO_PREFIX: "> " }, cwd });
  assert.deepEqual(bridge.tools.map(tool => tool.name), ["echo"]);
  assert.deepEqual((await bridge.callTool("echo", { text: "hi" })).content, [{ type: "text", text: `> hi from ${realpathSync(cwd)}` }]);
  await bridge.close();
  await assert.rejects(bridge.callTool("echo", { text: "hi" }), /Not connected/);
});

test("a server that cannot start reports what it printed", async () => {
  await assert.rejects(connectMcpServer({ command: process.execPath, args: ["-e", "console.error('memgraph is down'); process.exit(1)"] }),
    /Connection closed\nmemgraph is down/);
  await assert.rejects(connectMcpServer({ command: "no-such-mcp-server" }), /ENOENT/);
});

test("a pi-agent block in the description becomes the tool's prompt snippet and guidelines", async () => {
  const description = `Write one class.

    ---pi-agent---
    snippet: upsert_class(graph, cls): write one complete class
    guidelines:
      - Never count lines yourself.
      - Always send the complete class.
    ---
    `;
  const mcp = await createMcpTools({ knowledge_graph: { url: "http://kg/mcp" } }, async () => ({
    tools: [{ name: "upsert_class", description, inputSchema: { type: "object" } },
      { name: "graph_status", description: "Plain description", inputSchema: { type: "object" } }],
    async callTool() { return { content: [] }; },
    async close() {},
  }));
  const [upsert, status] = mcp.tools;
  assert.equal(upsert.description, "Write one class.");
  assert.equal(upsert.promptSnippet, "knowledge_graph__upsert_class: upsert_class(graph, cls): write one complete class");
  assert.deepEqual(upsert.promptGuidelines, ["Never count lines yourself.", "Always send the complete class."]);
  assert.equal(status.description, "Plain description");
  assert.equal(status.promptSnippet, undefined);
  await mcp.close();
});
