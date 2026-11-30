---
title: Sub-agents
sources:
  - agents/sub-agent-pattern.ts
---

# Sub-agents

## Purpose

This module turns sub-agent configuration into `ToolInput`s so a parent agent can call a sub-agent like any other tool. It provides two flavours: a volatile sub-agent (a fresh, stateless `RawPiAgent` per call) and a persistent sub-agent (a single reused instance that keeps context between calls).

## How it works

1. `createSubAgentTool(config)` returns a tool whose `execute` builds a new `RawPiAgent` on every call. It names the agent `config.name` and sets a per-call `agentId` (`<name>-<toolCallId>`) so each call gets its own session file. It passes through `config.builtInTools`, `config.playground`, `config.skills`, `config.mcpServers`, and the merged `config.tools`.
2. Before running, it builds the task. If `config.prepare` is set, it calls it with the raw params and uses the returned `task` plus any extra `tools`; otherwise it flattens the params object into `key: value` lines.
3. It runs the sub-agent with `agent.execute(...)`, reads the last assistant message as the tool result, and returns it as text. It runs in `parallel` mode and forwards the sub-agent's events through `onUpdate` so the caller can observe them. On completion, error, or abort it disconnects the sub-agent's MCP connections.
4. If the parent tool call is aborted, the same `AbortSignal` aborts the sub-agent and the tool returns an "Aborted" result.
5. `createPersistentSubAgentTool(config, agent)` reuses an already-constructed agent (`agent.chat(task)`), then reads the last assistant message as the result. It runs in `sequential` mode because it mutates a shared agent; it also wires the parent's abort signal to `agent.abort()`.

## Key code

- `agents/sub-agent-pattern.ts`
  - `createSubAgentTool` — volatile, stateless sub-agent tool.
  - `createPersistentSubAgentTool` — persistent, stateful sub-agent tool.

## Data & config

- Consumes `SubAgentToolConfig` and `PersistantSubAgentToolConfig` from [Config & types](config-and-types.md).
- No direct file or environment access: it delegates skill loading and MCP connection to `RawPiAgent`.

## Gotchas

- The volatile sub-agent is stateless in memory but still writes one session JSONL per call under `<playground>/.otto-sessions/` (named via its per-call `agentId`). History does not leak between calls.
- `createSubAgentTool` wraps errors as `Error: subagent didn't get launched <message>` in the tool result rather than throwing.
- `createPersistentSubAgentTool` here is duplicated in `PiAgent._createPersistentSubAgentTool`; the two copies can drift.
- Sub-agent events are re-emitted to the parent with `details.subagentEvent = true`, which [event handling](event-handling.md) translates into `subagent_event` SSE messages.

## Related

- [Config & types](config-and-types.md) — the sub-agent config shapes.
- [RawPiAgent](raw-pi-agent.md) — where sub-agent tools are injected into the system prompt.
- [PiAgent](pi-agent.md) — exposes `createSubAgentTool(key)` for configured sub-agents.
