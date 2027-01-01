---
title: Skills and MCP
sources:
  - agent_loop/utils/skills.ts
  - agent_loop/utils/mcp.ts
  - agent_loop/agent.ts
  - agent_loop/models/model.ts
  - agent_loop/run_deepseek.ts
  - tui/src/agent-config.ts
  - skills/frontend/SKILL.md
  - skills/web-design/SKILL.md
last_commit: c3b248b
---

# Skills and MCP

**Summary:** Skills and MCP are the two ways to give the loop capabilities it does not ship with: a skill is a folder of instructions advertised in the system prompt, while an MCP server contributes real tools discovered up front.
**Main code:** `agent_loop/utils/skills.ts`, `agent_loop/utils/mcp.ts`, `agent_loop/models/model.ts`, `agent_loop/agent.ts`, `agent_loop/run_deepseek.ts`, `skills/frontend/SKILL.md`, `skills/web-design/SKILL.md`, `tui/src/agent-config.ts`
**Parent:** [Agent loop](entry.md)
**Related:** [Agent loop](entry.md), [Tools and permissions](tools-and-permissions.md), [TUI](../tui.md), [MCP bridge](../agents/mcp-bridge.md)

## Purpose

Skills and MCP are the two ways to give the loop capabilities it does not ship with. A **skill** is a folder of instructions the model can read on demand; the loop only advertises it in the system prompt. An **MCP server** contributes real tools, which the loop discovers up front and exposes as ordinary `ToolInput`s.

## How it works

### Skills

1. `loadSkills(folders)` is synchronous. For each configured folder it reads `<folder>/SKILL.md` and parses the YAML frontmatter. Only `key: value` lines are supported — no nested YAML and no lists — and `#` comments and blank lines are skipped.
2. `name` (kebab-case) and `description` are required; duplicate names across folders throw.
3. The result per skill is only `{ name, description, path }`: **the body is not loaded**. `path` is the absolute path of the `SKILL.md`.
4. `skillSystemPrompt(prompt, skills)` appends an `## Available skills ##` section telling the model to read the `SKILL.md` of a matching skill before using it, and to resolve referenced files relative to the skill folder.
5. The `Agent` constructor composes the prompt in order: base prompt → skills section → sub-agent section → `## Available tools ##`. The model then reads the body with the ordinary `read` tool and runs any bundled scripts with `bash`.

The repository ships two sample skills, both referenced from `agents-cards/coding-agent.json`:

- `skills/frontend/SKILL.md` — how to modify frontend code: inspect the framework and routing first, implement complete interaction states, keep semantic elements and keyboard access, prefer existing dependencies and design tokens, run the smallest useful check.
- `skills/web-design/SKILL.md` — visual presentation: start from page purpose, define hierarchy through spacing and type scale, reuse a small set of colours, check both wide and narrow widths, review the rendered result.

`tests/fixtures/skills/list-files/` shows the pattern of a skill with a script next to it (`SKILL.md` plus `scripts/ls.sh`).

### MCP

1. `connectMcpServer(config)` picks a transport from the shape of the config. A config with a `url` opens an MCP `Client` over `StreamableHTTPClientTransport` (HTTP/HTTPS only); a config with a `command` spawns that program and speaks MCP over its stdin and stdout with `StdioClientTransport`. `connectionTimeoutMs` (default 5000) bounds both `connect` and `listTools`; `callTimeoutMs` (default 60000) bounds each tool call.
2. In the stdio case the child is started with `command`, `args`, `cwd` and `env`, and its stderr is piped into a rolling tail of the last 2000 characters instead of reaching the terminal. That tail explains a server that fails to start: it is appended to the connection error.
3. A failed connect closes the client first. When the child printed anything to stderr, the tail is appended to the error the caller sees; when it printed nothing, the original error is rethrown unchanged.
4. `createMcpTools(servers)` iterates the configured servers **sequentially**, all before any `Agent` is constructed. Server names and remote tool names must match `^[a-zA-Z][a-zA-Z0-9_]*$`, be unique, and the remote `inputSchema` must be an object schema.
5. Each remote tool becomes a `ToolInput` named `<server>__<tool>` (double underscore) whose `validateArguments` runs Ajv against the remote JSON Schema, and whose parameters are passed through to the model as-is.
6. `parseToolDescription` splits an optional `---pi-agent---` block off the end of the remote description. Inside that block a `snippet:` line becomes the tool's `promptSnippet` (with the callable name prepended) and a `guidelines:` bullet list becomes its `promptGuidelines`. Whatever is left is the description the provider sees; a description that was only a block falls back to the remote tool name.
7. Because `promptSnippet` and `promptGuidelines` are the same fields the built-in tools use, that text is rendered by `toolSystemPrompt` into the `## Available tools ##` section of the system prompt instead of into the tool description.
8. `execute` closes over the server's bridge and the remote tool name, so dispatch never re-parses the namespaced name. After `close()`, a call throws `MCP server <name> is closed`; closing the client ends the child's stdin, then sends `SIGTERM`, then `SIGKILL`.
9. If discovery fails part-way, every bridge already opened is closed before the error propagates.

MCP is **not** part of `AgentSettings`: the caller discovers the tools and passes them in `tools`. Two kinds of caller exist: the [TUI](../tui.md), which starts a server per agent and per sub-agent from the card's `mcpServers` entries and closes them all on exit, and the script `agent_loop/run_deepseek.ts`, which reads a JSON map from `OTTO_MCP_SERVERS`, for example `{"filesystem":{"url":"http://localhost:3001/mcp"}}`, and closes the bridges in a `finally`. Every agent card in `agents-cards/` uses the `command` form; only the script still uses `url`.

## Key code

- `agent_loop/utils/skills.ts` — `loadSkills`, `skillSystemPrompt`.
- `agent_loop/utils/mcp.ts` — `McpServerConfig`, `connectMcpServer`, `createMcpTools`, `parseToolDescription`.
- `agent_loop/agent.ts` — the prompt composition that puts the skills section in place.
- `agent_loop/run_deepseek.ts` — the one caller that wires MCP tools by hand.

## Data & config

| Name | Default | Read at | Effect |
|---|---|---|---|
| `skills` (agent setting) | unset | `agent_loop/utils/skills.ts` | Folders whose `SKILL.md` metadata is advertised |
| `McpServerConfig.connectionTimeoutMs` | `5000` | `agent_loop/utils/mcp.ts` | Connect and `listTools` timeout; not settable from a card |
| `McpServerConfig.callTimeoutMs` | `60000` | `agent_loop/utils/mcp.ts` | Per tool call timeout |
| `McpProcessServer.command` / `args` / `cwd` / `env` | — | `agent_loop/utils/mcp.ts`, parsed in `tui/src/agent-config.ts` | The program to spawn; `cwd` is resolved relative to the card file |
| child `stderr` | piped, last 2000 characters kept | `agent_loop/utils/mcp.ts` | Server logs stay out of the terminal and only explain a startup failure |
| `OTTO_MCP_SERVERS` | `{}` | `agent_loop/run_deepseek.ts` | JSON map of MCP servers (script only) |
| `---pi-agent---` block | absent | `agent_loop/utils/mcp.ts` | Optional trailing block in an MCP tool description; its `snippet:`/`guidelines:` become the tool's prompt text |
| `promptSnippet` / `promptGuidelines` on an MCP tool | absent | `agent_loop/utils/mcp.ts` → `agent_loop/models/model.ts` | Without a snippet the prompt falls back to `<name>: <description>` |

## Gotchas

- Only a file named exactly `SKILL.md` is recognised, and only in a folder listed explicitly in `skills`; subdirectories are not scanned.
- A malformed `SKILL.md` is fatal: skill loading throws while the agent is being constructed, so one bad folder prevents the agent from starting.
- Nothing validates that files a skill mentions actually exist — the reference is prompt text only.
- An `mcpServers` entry in a TUI agent card is a process to start: `command`, `args`, `cwd`, `env` and `callTimeoutMs`. There is no `url` (the card parser rejects it), no `headers`, no `connectionTimeoutMs` and no per-server prompt text. The prompt text comes from the tool descriptions the server advertises.
- A spawned MCP server does not inherit your shell environment: only `HOME`, `LOGNAME`, `PATH`, `SHELL`, `TERM` and `USER` are passed, plus the card's `env` (from the SDK, inferred for the runtime effect).
- One server process is started per agent and per sub-agent definition, not per tool call, and it starts at startup — so a slow first `uv run` can exceed the fixed 5 s connect timeout (inferred).
- MCP tools are sequential (no `executionMode`). They appear in the prompt as their `promptSnippet` plus guidelines when the description has a `---pi-agent---` block, and as `<name>: <description>` otherwise.
- The block must be at the very end of the description and must use the exact lowercase `snippet:` / `guidelines:` keys; a stray `---` inside the block truncates it (inferred from the regex).
- A resumed session keeps the prompt it was stored with, so a server that later changes its tool descriptions does not change an already-recorded prompt.
- Sub-agent `permissions.ask` entries must name tools from the sub-agent's `builtInTools`, which can never include an MCP tool name (inferred from the two code paths in the TUI validator).

## Failure paths

Skill loading is synchronous and strict: a missing `SKILL.md`, a malformed front-matter line, a non-kebab-case name, a missing description or a duplicate name throws during `new Agent(...)`. MCP: `connectMcpServer` closes the client and rethrows, appending the child's stderr tail when it printed one — so a server that dies with `memgraph is down` produces `Connection closed\nmemgraph is down`, and a missing binary produces `ENOENT`; `createMcpTools` closes every bridge already opened before rethrowing; a timeout arrives as `Request timed out`; later tool failures are ordinary tool errors the model receives; calling a tool after `close()` throws `MCP server <name> is closed` (or the SDK's `Not connected`). See [Invariants, failures and precedence](invariants-and-failures.md).

## Relevant tests

- `agent_loop/tests/skills.test.ts` — metadata in the prompt (body excluded), session header, three load errors.
- `agent_loop/tests/mcp.test.ts` — namespacing, execution outcomes, guardrail block, cleanup after failed discovery and the `---pi-agent---` block, with an injected fake bridge; plus the real stdio path, which starts the fixture `agent_loop/tests/fixtures/echo-mcp-server.mjs`, checks that `env` and `cwd` reach the child, that a call after `close()` fails, and that a failing server's error carries the stderr tail.
- Not covered: `connectMcpServer`'s `url` branch and its timeout validation, and the Stack A bridge `agents/mcp-bridge.ts`.

## Where to make changes

| Task | Files and symbols |
|---|---|
| Change skill parsing or prompt rendering | `agent_loop/utils/skills.ts` `loadSkills`, `skillSystemPrompt` |
| Change MCP connection rules | `agent_loop/utils/mcp.ts` `connectMcpServer`, `createMcpTools` |
| Change which MCP servers an agent starts | the `mcpServers` entries in `agents-cards/*.json`, parsed by `tui/src/agent-config.ts` `parseMcpServers`; the server side is [Knowledge graph](../knowledge-graph.md) |
| Change how MCP tools look to the model | `agent_loop/utils/mcp.ts` namespacing, schema checks and `parseToolDescription`; the prompt section is rendered in `agent_loop/models/model.ts` `toolSystemPrompt` |
| Change the skill folders the TUI loads | `agents-cards/coding-agent.json` `skills`, validated by `tui/src/agent-config.ts` `loadAgentConfig` |

## Related

- [Agent loop](entry.md)
- [Tools and permissions](tools-and-permissions.md)
- [TUI](../tui.md)
- [MCP bridge](../agents/mcp-bridge.md) — the equivalent client in the Pi-based loop
