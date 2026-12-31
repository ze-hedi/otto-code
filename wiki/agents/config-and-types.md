---
title: Config & types
sources:
  - agents/pi-agent-configs.ts
  - agents/pi-agent-types.ts
last_commit: 9c6b0e2
---

# Config & types

**Summary:** These two files define the configuration and type surface shared across the agent classes: how to construct a `PiAgent` or `RawPiAgent`, and the building-block types for tools, sub-agents and callbacks.
**Main code:** `agents/pi-agent-configs.ts`, `agents/pi-agent-types.ts`
**Parent:** [Agents](entry.md)
**Related:** [PiAgent](pi-agent.md), [RawPiAgent](raw-pi-agent.md), [Sub-agents](sub-agents.md)

## Purpose

These two files define the configuration and type surface shared across the agent classes. `pi-agent-configs.ts` describes how to construct a `PiAgent` or `RawPiAgent`; `pi-agent-types.ts` defines the building-block types for tools, sub-agents, and event callbacks. Skill inputs are now plain folder paths (`string[]`), not a dedicated type.

## How it works

- `PiAgentConfig` is the public config interface consumed by `PiAgent`. Its fields control the model, system prompt suffix, thinking level, working directory/playground, skills (folder paths), custom tools, workflow interfaces, tool guardrails, MCP servers, built-in tools, sub-agents, compaction, and session file layout.
- `RawPiAgentConfig` derives from `PiAgentConfig`: it drops `systemPromptSuffix` and adds a full `systemPrompt` override.
- `pi-agent-types.ts` provides `ToolInput`, `PersistantSubAgentToolConfig`, `SubAgentToolConfig`, and `EventCallback`.

## Key code

- `agents/pi-agent-configs.ts`
  - `PiAgentConfig` — full agent configuration, including `mcpServers`, `builtInTools`, `subAgents`, `persistantSubAgents`, `compaction`, `workflowId`, and `workflowSessionId`.
  - `RawPiAgentConfig` — `Omit<PiAgentConfig, "systemPromptSuffix">` plus a full `systemPrompt`.
- `agents/pi-agent-types.ts`
  - `ToolInput` — a tool's name, label, description, TypeBox schema, prompt hints, execution mode, `terminate` flag, and `execute` handler.
  - `SubAgentToolConfig` — config for a volatile (stateless) sub-agent tool, including optional `skills`, `mcpServers`, `tools`, and a `prepare` hook.
  - `PersistantSubAgentToolConfig` — config for a persistent (stateful) sub-agent tool.
  - `EventCallback` — a callback receiving the full `AgentSessionEvent` union.

## Data & config

- None of these files read or write anything; they are pure type declarations.

## Gotchas

- The `persistantSubAgents` field maps a key to a tuple `[RawPiAgentConfig, PersistantSubAgentToolConfig]` — the first element is the nested agent's own config.
- "Persistant" is misspelled throughout the codebase (e.g. `PersistantSubAgentToolConfig`, `persistantSubAgents`). Match the typo when writing config.
- `ToolInput.terminate` (when `true`) ends the agent loop after the tool runs; the `terminate` field is also returned by `PiAgent._createToolDefinition`.
- `SubAgentToolConfig` is the richer shape: it adds `skills`, `mcpServers`, `tools`, and a per-call `prepare` hook. `PersistantSubAgentToolConfig` stays minimal and only describes the tool wrapper.
- `skills` changed from `SkillInput[]` to `string[]` (skill folder paths). The old `SkillInput` interface has been removed.

## Relevant tests

No automated test covers these files. The only consumers are the manual scripts in `tests/` and `examples/`, and several of those pass a `sessionMode` option that `PiAgentConfig` no longer declares. See [Testing](../testing.md).

## Where to make changes

| Task | Files and symbols |
|---|---|
| Add a configuration option to the Pi-SDK agent | `agents/pi-agent-configs.ts` `PiAgentConfig`, then read it in `agents/pi-agent.ts` (or `raw-pi-agent.ts`) |
| Add a tool or sub-agent shape | `agents/pi-agent-types.ts` |
| Keep the web app in sync | `otto-backend/src/types.ts` `SerializableAgentConfig`, and **both** translators `runtime/src/agents.ts` `buildAgent` and `runtime/src/workflow-manager.ts` `buildAgentsStorage` |

## Related

- [PiAgent](pi-agent.md) — consumes `PiAgentConfig`.
- [RawPiAgent](raw-pi-agent.md) — consumes `RawPiAgentConfig`.
- [Sub-agents](sub-agents.md) — consumes `SubAgentToolConfig` and `PersistantSubAgentToolConfig`.
