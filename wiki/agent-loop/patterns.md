---
title: Patterns
sources:
  - agent_loop/patterns/subagents.ts
  - agent_loop/patterns/workflow.ts
  - agent_loop/run_workflow.ts
  - agent_loop/agent.ts
  - agent_loop/utils/stats.ts
  - agent_loop/utils/storage.ts
last_commit: fb79230
---

# Patterns

**Summary:** Two multi-agent patterns built on the loop: a sub-agent tool that runs a fresh child agent for one call, and a compiled workflow pipeline of agents and interface nodes. Both build their agents from ordinary `AgentSettings`.
**Main code:** `agent_loop/patterns/subagents.ts`, `agent_loop/patterns/workflow.ts`, `agent_loop/run_workflow.ts`, `agent_loop/agent.ts`, `agent_loop/utils/stats.ts`, `agent_loop/utils/storage.ts`
**Parent:** [Agent loop](entry.md)
**Related:** [Agent loop](entry.md), [Core loop](core-loop.md), [Tools and permissions](tools-and-permissions.md), [Sessions and storage](sessions-and-storage.md)

## Purpose

Two multi-agent patterns are built on the loop. A **sub-agent** is a tool that runs a fresh child agent for one call and returns its answer. A **workflow** is a compiled pipeline of agents and interface nodes, where each agent hands its result to the next through a terminating tool. Both create their agents from ordinary `AgentSettings`, so nothing new is needed in the loop itself.

## How it works

### Sub-agents

1. `createSubagentTools(configs, sessionStorage, { locks, owner })` validates every config up front — name (`^[a-zA-Z][a-zA-Z0-9_]*$`), non-empty description/model/systemPrompt/playground, positive `maxTokens`, no duplicate tool names — and returns one `ToolInput` per sub-agent.
2. Each tool is `executionMode: "parallel"` (so several sub-agent calls in one model round run concurrently) and `promptInTools: false` (so it is listed under `# Available subagents #` in the prompt instead of in the generic tool list). Its only parameter is `task`.
3. On a call, `execute` builds a **new** `Agent` and `AgentRuntime` for that call: model, `maxTokens`, `contextWindow`, system prompt, `reasoningEffort`, skills, the built-in tools filtered by `builtInTools`, and its own `guardrails`. The child is stateless — two calls of the same sub-agent share nothing.
4. The child's tool set is built with the parent's `FileLocks` and an owner of `<parent>/<name>#<toolCallId>` — a child of the parent in the hierarchical naming the lock table uses. A parent and its own sub-agents never block each other, siblings do, and unrelated agents do; the parent takes over a claim its sub-agent made, and `releaseAll` on the parent frees its sub-agents' files too. See [Tools and permissions](tools-and-permissions.md).
5. The child's events are forwarded to the parent's `onUpdate` channel as `{ type: "subagent_event", event }`, filtered to `agent_start`, `thinking`, `text`, `tool_call`, `tool_execution_start`, `tool_execution_update`, `tool_result`, `compaction`, `compaction_error` and `retry`. They never enter the parent's message list.
6. The tool returns the child's last assistant text plus a hidden `subagent_stats` report; an empty answer throws `Subagent <name> returned no final answer`, which the parent sees as an `error` tool result.
7. In `finally` the child's locks are released (`releaseAll` on the child owner), its session closed and flushed.

The child's session is separate: on disk `sub-agents/<parent tool call node id>.jsonl`, in Postgres its own session row. The parent's metrics file the run under `stats.subagents[name]` instead of counting it as an ordinary tool call.

### Workflow

1. `compileWorkflow(schema, agents, interfaces)` validates the graph: unique node ids, an agent config for every agent node, an interface config for every interface node, connections that join an agent and an interface, and the arity of each interface kind.
2. It runs Kahn's algorithm to get execution levels, keeps the agent ids per level, and throws `Cycle detected in workflow graph` if any node is left over.
3. The four interface kinds are `delegate` (1 → many), `route` (1 → many, exactly one chosen), `forward` (1 → 1) and `accumulate` (many → 1).
4. The compiled object exposes `promptFor(agentId)` — which sentences are appended to that agent's system prompt describing its inputs and its outgoing tool — and `toolsFor(agentId, outbox)`, which builds the interface tools that push messages into an in-memory `outbox`.
5. Each interface tool is declared `terminate: true`, so an agent hands off as its last action and the run ends with reason `tool_termination`. The parameter schema uses the downstream agent ids as enum literals, with their descriptions.
6. `run(inputs, onEvent, signal)` starts every first-level agent through one `Promise.all` (they run concurrently), then walks the levels: a later agent starts only if the outbox holds a message for it, and its input is `[<from>]: <content>` lines. It returns `Record<agentId, finalText>`; events are relabelled with `agentId`.

`agent_loop/run_workflow.ts` is a four-agent demo — planner → delegate → optimist and pessimist → accumulate → writer — using `deepseek/deepseek-flash`, no tools, and interface tool names `plan` and `collect`. It prints each agent's events and finally `outputs.writer`.

## Key code

- `agent_loop/patterns/subagents.ts` — `SubagentConfig`, `SubagentUpdate`, `subagentSystemPrompt`, `subagentTools`, `subagentAssembledSystemPrompt`, `createSubagentTools`.
- `agent_loop/patterns/workflow.ts` — `InterfaceKind`, `InterfaceConfig`, `WorkflowAgent`, `WorkflowSchema`, `compileWorkflow`, `CompiledWorkflow` (`promptFor`, `toolsFor`, `run`).
- `agent_loop/run_workflow.ts` — the demo pipeline.
- `agent_loop/agent.ts` — creates the sub-agent tools (rejecting a name that collides with a tool) and passes them the lock table from `AgentSettings.fileLocks`, falling back to a private one owned by `main`.
- `agent_loop/utils/stats.ts` — `SubagentReport` and the branch that keeps sub-agent stats out of the parent's counters.

## Data & config

Per sub-agent (the JSON form is in `coding-agent.json`, validated by the [TUI](../tui.md)): `name`, `description`, `model`, `systemPrompt`, `playground` (required); `guidelines`, `reasoningEffort`, `maxTokens`, `contextWindow`, `builtInTools`, `skills`, `permissions` (optional).

| Behaviour | Default |
|---|---|
| `builtInTools` | unset means **no** built-in tools for the child |
| `contextWindow` | unset means no child context meter and no automatic compaction |
| `guidelines` | no bullet lines under the agent in the parent prompt |
| interface tool name | the interface node id |
| interface tool description | a per-kind default sentence |
| workflow agent tools | only the interface tools, unless `settings.tools` is set |

## Gotchas

- A sub-agent never inherits the parent's guardrails; a child without its own `permissions` runs unguarded. In `coding-agent.json` only `worker` and `tester` declare permissions.
- A child cannot spawn sub-agents: `subagents` is not passed through.
- `tool_execution_complete` is not forwarded from a child to the parent's update channel.
- Routing in a workflow is decided by the model, not enforced by the graph: an agent that finishes with plain text starts no downstream agent, and a later agent with no message is skipped with no entry in the output map.
- The `outbox` is never filtered by level, so a message written several levels earlier is still visible to any later agent it addressed.
- `terminate: true` means an agent cannot delegate and then keep working.
- The workflow pattern has no production consumer: only `run_workflow.ts` and its test use it.
- These are **not** the classes the web app runs. `runtime/` and `otto-backend/` use the Pi-based [sub-agents](../agents/sub-agents.md) and [workflow](../agents/workflow.md); the event envelope key also differs (`details.type === "subagent_event"` here, `details.subagentEvent` there).

## Failure paths

Sub-agent config is validated at construction: an invalid, duplicate or tool-clashing name throws. A child that produces no final answer yields a tool result with `status: "error"`; a failed or aborted child still gets its own session file, and the parent branch rolls back. Workflow graphs are validated by `compileWorkflow`: duplicate nodes, missing agents or interfaces, wrong connection degrees and cycles all throw. See [Invariants, failures and precedence](invariants-and-failures.md).

## Relevant tests

- `agent_loop/tests/subagents.test.ts` — stateless child, child session files, resume, error and abort children, per-subagent guardrails, stats isolation.
- `agent_loop/tests/workflow.test.ts` — execution levels, prompts, output string, and the four graph validation errors.
- Not covered: two workflow agents sharing a `storagePath` (they would collide on the exclusive file create).

## Where to make changes

| Task | Files and symbols |
|---|---|
| Change sub-agent behaviour | `agent_loop/patterns/subagents.ts` `createSubagentTools` |
| Change the workflow graph model or validation | `agent_loop/patterns/workflow.ts` `compileWorkflow`, `CompiledWorkflow` |
| Change the demo pipeline | `agent_loop/run_workflow.ts` |
