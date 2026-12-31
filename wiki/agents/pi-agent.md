---
title: PiAgent
sources:
  - agents/pi-agent.ts
last_commit: 9c6b0e2
---

# PiAgent

**Summary:** `PiAgent` turns a declarative `PiAgentConfig` into a runnable agent: it resolves the model, manages sessions, registers tools and MCP servers, loads skills, enforces tool approvals, exposes `chat()`/`execute()`, and can compact a long session.
**Main code:** `agents/pi-agent.ts`
**Parent:** [Agents](entry.md)
**Related:** [Config & types](config-and-types.md), [RawPiAgent](raw-pi-agent.md), [MCP bridge](mcp-bridge.md), [Event handling](event-handling.md)

## Purpose

`PiAgent` is the core wrapper around the Pi coding agent SDK (`@mariozechner/pi-coding-agent`). It turns a declarative `PiAgentConfig` into a runnable agent: it resolves the model, manages sessions (including multiple parallel sessions), registers tools and MCP servers, loads skills, enforces tool-approval guardrails, exposes `chat()` / `execute()`, and can compact long sessions into a summary.

## How it works

1. The constructor splits the `model` string on the first `/` into provider and model name, validates both, and resolves the model through `ModelRegistry.find(...)` first, falling back to `getModel(...)`. It sets up `AuthStorage` and `ModelRegistry`, and applies defaults (thinking level `medium`, built-in tools `read/bash/edit/write`, MCP timeout 5000 ms).
2. Tools from config, workflow interfaces, and connected MCP servers are converted to `ToolDefinition`s and stored in `toolDefinitions`.
3. The first `chat()` / `execute()` call creates a session through `_createSessionWith`, which builds a `DefaultResourceLoader` scoped to `playground`, filters parent `AGENTS.md` files, validates each configured skill folder, and passes them as `additionalSkillPaths`. It also injects the system prompt or suffix when provided.
4. `chat()` reuses the active session (continuous conversation); `execute()` always creates a fresh session. Both accept optional `images`, subscribe to the session to catch stream errors, and forward events to an optional callback.

## Key code

- `agents/pi-agent.ts`
  - `PiAgent` — the wrapper class; constructor and public API.
  - `_createToolDefinition` / `_createMcpToolDefinition` / `_parseMcpDescription` — convert `ToolInput`s and MCP tools into SDK tool definitions. `_parseMcpDescription` reads an optional `---pi-agent---` block (`snippet` + `guidelines`) embedded in an MCP tool description.
  - `_createSessionWith` — builds the resource loader and settings, then calls the SDK's `createAgentSession`.
  - `connectMcp` / `connectAllMcp` / `disconnectMcp` / `_disconnectServer` — MCP lifecycle and tool registration.
  - `chat` / `execute` / `abort` / `getMessages` — running the agent (`chat` and `execute` accept optional `images`).
  - `getSession` / `createNewSession` / `loadSession` / `listSessions` — multi-session management.
  - `getSystemPrompt` / `getCompactionSettings` / `compactSession` — system-prompt inspection and outer-loop context compaction.
  - `registerTool` / `unregisterTool` / `createSubAgentTool` — runtime tool management.
  - `onToolApprovalRequired` / `approveToolCall` / `rejectToolCall` — the tool-approval guardrail API.

## Data & config

- Sessions are persisted as JSONL files under `<playground>/.otto-sessions/`. With `workflowId` set, they go to `.otto-sessions/workflow-<workflowId>/`, and with `workflowSessionId` also set, one level deeper.
- `config.skills` are resolved to absolute paths at construction. Before session creation each path is checked with `fs.existsSync`; a missing path throws.
- `compactSession` summarizes messages after the last compaction, then calls `appendCompaction` so later prompts see the summary instead of the old messages.
- Reads proxy settings through `EnvHttpProxyAgent` (the `HTTP_PROXY` / `HTTPS_PROXY` / `no_proxy` environment variables).
- The API key comes from config or the provider's auth storage; otherwise no key is set.
- See [Config & types](config-and-types.md) for the full `PiAgentConfig` surface.

## Gotchas

- MCP tools are registered on the agent, but existing sessions do not pick them up — a new session is required after connecting.
- Key-less calls (`chat(message)`, `getSession()`) resolve to the session under `"main"`. Other sessions must be addressed by key and created with `createNewSession` first.
- Tool-approval guardrails are agent-level, not session-level: the code warns against running guarded sessions concurrently.
- The `_createPersistentSubAgentTool` method here duplicates the one in [sub-agent-pattern](sub-agents.md); [RawPiAgent](raw-pi-agent.md) inherits this copy rather than defining its own.
- `config.skills` must point to existing folders (or parent folders) that contain `SKILL.md`; a missing path fails before the session starts.

## Relevant tests

None. The scripts in `tests/` are live demos that need an Anthropic key, and several call methods this class no longer has (`hasTool`, `addTool`, `getRegisteredTools`) or pass a removed `sessionMode` option. See [Testing](../testing.md).

## Where to make changes

| Task | Files and symbols |
|---|---|
| Change session creation, prompts or tool registration | `agents/pi-agent.ts` (`_createSessionWith`, `_createToolDefinition`, `registerTool`) |
| Change session file naming | `agents/pi-agent.ts` — this is the only producer of session filenames; five other files parse them (see [Architecture](../architecture.md)) |
| Change compaction from the outside | `compactSession`, `getCompactionSettings` |

## Related

- [Config & types](config-and-types.md) — the `PiAgentConfig` and `ToolInput` shapes used here.
- [RawPiAgent](raw-pi-agent.md) — the subclass that overrides system-prompt behaviour.
- [MCP bridge](mcp-bridge.md) — the client used by `connectMcp`.
- [Event handling](event-handling.md) — how `AgentSessionEvent`s are rendered.
