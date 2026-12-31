---
title: Skills and MCP
sources:
  - agent_loop/utils/skills.ts
  - agent_loop/utils/mcp.ts
  - agent_loop/agent.ts
  - agent_loop/run_deepseek.ts
  - skills/frontend/SKILL.md
  - skills/web-design/SKILL.md
last_commit: 9c6b0e2
---

# Skills and MCP

**Summary:** Skills and MCP are the two ways to give the loop capabilities it does not ship with: a skill is a folder of instructions advertised in the system prompt, while an MCP server contributes real tools discovered up front.
**Main code:** `agent_loop/utils/skills.ts`, `agent_loop/utils/mcp.ts`, `agent_loop/agent.ts`, `agent_loop/run_deepseek.ts`, `skills/frontend/SKILL.md`, `skills/web-design/SKILL.md`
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

The repository ships two sample skills, both referenced from `coding-agent.json`:

- `skills/frontend/SKILL.md` — how to modify frontend code: inspect the framework and routing first, implement complete interaction states, keep semantic elements and keyboard access, prefer existing dependencies and design tokens, run the smallest useful check.
- `skills/web-design/SKILL.md` — visual presentation: start from page purpose, define hierarchy through spacing and type scale, reuse a small set of colours, check both wide and narrow widths, review the rendered result.

`tests/fixtures/skills/list-files/` shows the pattern of a skill with a script next to it (`SKILL.md` plus `scripts/ls.sh`).

### MCP

1. `connectMcpServer(config)` opens an MCP `Client` over `StreamableHTTPClientTransport` (HTTP/HTTPS only). `connectionTimeoutMs` (default 5000) bounds both `connect` and `listTools`; `callTimeoutMs` (default 60000) bounds each tool call.
2. `createMcpTools(servers)` iterates the configured servers **sequentially**, all before any `Agent` is constructed. Server names and remote tool names must match `^[a-zA-Z][a-zA-Z0-9_]*$`, be unique, and the remote `inputSchema` must be an object schema.
3. Each remote tool becomes a `ToolInput` named `<server>__<tool>` (double underscore) whose `validateArguments` runs Ajv against the remote JSON Schema, and whose parameters are passed through to the model as-is.
4. `execute` closes over the server's bridge and the remote tool name, so dispatch never re-parses the namespaced name. After `close()`, a call throws `MCP server <name> is closed`.
5. If discovery fails part-way, every bridge already opened is closed before the error propagates.

MCP is **not** part of `AgentSettings`: the caller discovers the tools and passes them in `tools`. The only configured example is `agent_loop/run_deepseek.ts`, which reads a JSON map from `OTTO_MCP_SERVERS`, for example `{"filesystem":{"url":"http://localhost:3001/mcp"}}`, and closes the bridges in a `finally`.

## Key code

- `agent_loop/utils/skills.ts` — `loadSkills`, `skillSystemPrompt`.
- `agent_loop/utils/mcp.ts` — `McpServerConfig`, `connectMcpServer`, `createMcpTools`.
- `agent_loop/agent.ts` — the prompt composition that puts the skills section in place.
- `agent_loop/run_deepseek.ts` — the one caller that wires MCP tools by hand.

## Data & config

| Name | Default | Read at | Effect |
|---|---|---|---|
| `skills` (agent setting) | unset | `agent_loop/utils/skills.ts` | Folders whose `SKILL.md` metadata is advertised |
| `McpServerConfig.connectionTimeoutMs` | `5000` | `agent_loop/utils/mcp.ts` | Connect and `listTools` timeout |
| `McpServerConfig.callTimeoutMs` | `60000` | `agent_loop/utils/mcp.ts` | Per tool call timeout |
| `OTTO_MCP_SERVERS` | `{}` | `agent_loop/run_deepseek.ts` | JSON map of MCP servers (script only) |

## Gotchas

- Only a file named exactly `SKILL.md` is recognised, and only in a folder listed explicitly in `skills`; subdirectories are not scanned.
- A malformed `SKILL.md` is fatal: skill loading throws while the agent is being constructed, so one bad folder prevents the agent from starting.
- Nothing validates that files a skill mentions actually exist — the reference is prompt text only.
- The TUI has no MCP setting, so MCP is reachable from `agent_loop/` but not from the shipped TUI (inferred from the absence of any MCP key in the TUI config).
- MCP tools are sequential (no `executionMode`) and have no `promptSnippet`, so they appear with the default `<name>: <description>` line in the prompt.
- Sub-agent `permissions.ask` entries must name tools from the sub-agent's `builtInTools`, which can never include an MCP tool name (inferred from the two code paths in the TUI validator).

## Failure paths

Skill loading is synchronous and strict: a missing `SKILL.md`, a malformed front-matter line, a non-kebab-case name, a missing description or a duplicate name throws during `new Agent(...)`. MCP: `connectMcpServer` closes the client and rethrows; `createMcpTools` closes every bridge already opened before rethrowing; later tool failures are ordinary tool errors; calling a tool after `close()` throws `MCP server <name> is closed`. See [Invariants, failures and precedence](invariants-and-failures.md).

## Relevant tests

- `agent_loop/tests/skills.test.ts` — metadata in the prompt (body excluded), session header, three load errors.
- `agent_loop/tests/mcp.test.ts` — namespacing, execution outcomes, guardrail block, cleanup after failed discovery — with an injected fake bridge.
- Not covered: `connectMcpServer` (`agent_loop/utils/mcp.ts`) and the Stack A bridge `agents/mcp-bridge.ts`.

## Where to make changes

| Task | Files and symbols |
|---|---|
| Change skill parsing or prompt rendering | `agent_loop/utils/skills.ts` `loadSkills`, `skillSystemPrompt` |
| Change MCP connection rules | `agent_loop/utils/mcp.ts` `connectMcpServer`, `createMcpTools` |
| Change how MCP tools look to the model | `agent_loop/utils/mcp.ts` namespacing and schema checks |
| Change the skill folders the TUI loads | `coding-agent.json` `skills`, validated by `tui/src/agent-config.ts` `loadAgentConfig` |

## Related

- [Agent loop](entry.md)
- [Tools and permissions](tools-and-permissions.md)
- [TUI](../tui.md)
- [MCP bridge](../agents/mcp-bridge.md) — the equivalent client in the Pi-based loop
