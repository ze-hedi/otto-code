---
title: Agents
sources:
  - agents/**
last_commit: 9c6b0e2
---

# Agents

**Parent:** [Entry](../entry.md)

## Overview

`agents/` is the Pi-SDK agent library. It is a set of small TypeScript classes and factories around `@mariozechner/pi-coding-agent`: a core wrapper, a subclass with full system-prompt control, tool and sub-agent factories, an MCP client, an event-translation layer, and a graph workflow engine. Bigger behaviours such as workflows are composed from the smaller pieces rather than baked into the core agent.

This is the stack the web product runs: `runtime/` and `observability_tool/` install it, `otto-backend/` imports it, and the three Docker images copy it. It has **no** dependency on `agent_loop/` (the separate loop the TUI uses) and none on any other top-level directory.

## Main flow

1. The caller builds a config (`PiAgentConfig`) and instantiates `PiAgent` or `RawPiAgent`, which resolves the model and applies defaults ([PiAgent](pi-agent.md), [RawPiAgent](raw-pi-agent.md)).
2. Tools, sub-agent tools and connected MCP tools become `ToolDefinition`s; MCP access goes through `createMcpBridge` ([Sub-agents](sub-agents.md), [MCP bridge](mcp-bridge.md)).
3. `chat()` reuses the active session while `execute()` always starts a fresh one; skills and the system prompt are attached at session creation ([PiAgent](pi-agent.md)).
4. Session events are translated for the consumer — SSE payloads for the browser, or a colored transcript for a terminal ([Event handling](event-handling.md)).
5. For multi-agent work, `Workflow` wires `RawPiAgent` nodes through interface nodes and runs them in topological order ([Workflow](workflow.md)).

## Summary

| Page | What it covers | Read it when |
|---|---|---|
| [PiAgent](pi-agent.md) | The core wrapper: model resolution, sessions, tools, MCP lifecycle, approvals, compaction | When changing the base behaviour every Pi agent inherits |
| [RawPiAgent](raw-pi-agent.md) | Full control of the system prompt plus the generated "Available Tools" section | When changing what the model is told about its tools |
| [Config & types](config-and-types.md) | `PiAgentConfig` and the shared tool, sub-agent and callback types | When adding a configuration option or a tool shape |
| [Sub-agents](sub-agents.md) | Sub-agent configuration turned into tools: volatile and persistent flavours | When a parent agent must be able to call another agent |
| [MCP bridge](mcp-bridge.md) | The low-level MCP client over Streamable HTTP | When MCP connection, timeouts or tool listing misbehave |
| [Event handling](event-handling.md) | `AgentSessionEvent` → SSE payloads or terminal output | When adding an event the browser or a terminal should show |
| [Workflow](workflow.md) | The DAG engine and its interface nodes | When changing multi-agent pipelines the pods run |

## Where to start

- To understand the agent the web app runs, read [PiAgent](pi-agent.md) and [RawPiAgent](raw-pi-agent.md).
- To change what a pod's agent is told or can call, read [Config & types](config-and-types.md) and [Sub-agents](sub-agents.md).
- To see the events a browser receives, read [Event handling](event-handling.md).

## Gotchas

- There are two workflow engines in this repository (`agents/workflow.ts` and `agent_loop/patterns/workflow.ts`) and two sub-agent implementations (`agents/sub-agent-pattern.ts` and `agent_loop/patterns/subagents.ts`). They share no code.
- `agents/` is copied into three images (`runtime/Dockerfile`, `observability/Dockerfile`, `otto-backend/Dockerfile`), so a change here needs three rebuilds.
- The manual scripts under `tests/` and `examples/` are not a test suite, and several call methods this library no longer has — see [Testing](../testing.md).

## Relevant tests

No automated test covers `agents/`. `examples/workflow-test.ts` is the only script that constructs a `Workflow` and it passes one constructor argument where three are required. See [Testing](../testing.md).
