---
title: Glossary
sources:
  - agents/pi-agent.ts
  - agent_loop/agent.ts
  - agent_loop/utils/guardrails.ts
  - agent_loop/utils/storage.ts
  - tui/src/agent-config.ts
  - otto-backend/src/types.ts
  - otto-backend/src/services/orchestrator.ts
  - runtime/src/routes.ts
last_commit: 9c6b0e2
---

# Glossary

**Summary:** The terms this repository uses in code, with the file that defines each one. Where a term means different things in the two agent stacks, both meanings are listed.
**Main code:** `agents/pi-agent.ts`, `agent_loop/agent.ts`, `agent_loop/utils/guardrails.ts`, `agent_loop/utils/storage.ts`, `otto-backend/src/types.ts`
**Parent:** [Otto Code wiki](entry.md)
**Related:** [Architecture](architecture.md), [Agents](agents/entry.md), [Agent loop](agent-loop/entry.md), [Web App](otto-app/entry.md)

## Agent stacks

| Term | Meaning | Defined at |
|---|---|---|
| **Stack A / `agents/`** | The Pi-SDK based agent library. This is what the web product runs. | `agents/pi-agent.ts` |
| **Stack B / `agent_loop/`** | The from-scratch loop on the raw provider SDKs. Only the TUI uses it. | `agent_loop/agent.ts` |
| **`PiAgent`** | Base class of Stack A: resolves a model, manages sessions, registers tools and MCP servers, enforces approvals. | `agents/pi-agent.ts` |
| **`RawPiAgent`** | Subclass of `PiAgent` that takes full control of the system prompt. What the pods instantiate. | `agents/raw-pi-agent.ts` |
| **`Agent`** (Stack B) | One model plus provider instance: retries, records the session log, runs guardrails and tools. | `agent_loop/agent.ts` |
| **`AgentRuntime`** | Stack B's per-session conductor: history, summary, metrics, abort controllers, tool batches. | `agent_loop/utils/runtime.ts` |
| **Turn / round** | One provider request and the tool executions that answer it. A *turn* is what a `turn_start`/`turn_end` event pair bounds. | `agent_loop/utils/runtime.ts` |
| **`AgentEvent`** | The single event union a UI consumes from Stack B (`agent_start`, `turn_start`, `text`, `thinking`, `tool_call`, `tool_result`, `usage`, `finish`, `retry`, `compaction`, `compaction_error`, `turn_end`, `agent_end`, …). | `agent_loop/models/model.ts` |
| **`ChatExchange`** | Stack B's provider-neutral record of one turn; `toolReply` decides what the model sees for each tool outcome. | `agent_loop/utils/messages.ts` |

## Tools, permissions, skills

| Term | Meaning | Defined at |
|---|---|---|
| **Built-in tools** | `read`, `write`, `edit`, `bash`. A config may restrict the set with `builtInTools`. | `agent_loop/utils/tools.ts`, `tui/src/agent-config.ts` |
| **Guardrails** | Pre- and post-execution checks around a tool call: `allowExecution` before, `allowContext` after. | `agent_loop/utils/guardrails.ts` |
| **`UserApprovalStrategy`** | The guardrail strategy that asks a human; remembers "always allow" per tool or bash prefix for the session. | `agent_loop/utils/guardrails.ts` |
| **`ApprovalBridge`** | The interface between the agent loop and the TUI popup; the App replaces the default (deny-all) handler on mount. | `tui/src/app.tsx`, `tui/src/cli.tsx` |
| **Bash rules** | `allowBash` / `denyBash` prefix rules matched against each part of a command line; deny wins anywhere. | `agent_loop/utils/bash-rules.ts` |
| **`FileLocks`** | Per-`Agent` lock table so two sub-agents cannot edit the same path; holders are named `<subagent>#<toolCallId>`. | `agent_loop/utils/file-locks.ts` |
| **Skill** | A folder containing `SKILL.md` with YAML front matter (`name`, `description`). Only name, description and path reach the prompt. | `agent_loop/utils/skills.ts` |
| **Sub-agent / `explore_code`-style tool** | A tool whose execution starts a fresh child agent with its own playground and session. | `agent_loop/patterns/subagents.ts`, `agents/sub-agent-pattern.ts` |
| **`terminate` tool** | A tool marked `terminate: true` whose successful execution ends the run after its batch. | `agent_loop/models/model.ts`, `agent_loop/utils/runtime.ts` |
| **Parallel batch** | The set of tool calls executed together; only `executionMode: "parallel"` tools share one. | `agent_loop/utils/runtime.ts` |

## Sessions and storage

| Term | Meaning | Defined at |
|---|---|---|
| **Session log** | Append-only node tree linked by `parent_id`, keyed by the header/root pair; written as JSONL (Disk) or to Postgres (Db). | `agent_loop/utils/storage.ts` |
| **Session header** | The first row: model, assembled system prompt, token/retry/timeout settings, `contextWindow`, `compaction`. | `agent_loop/utils/storage.ts` |
| **`settings` row** | A non-tree row written on a model or effort switch; the last one wins on resume. | `agent_loop/utils/storage.ts` |
| **Checkpoint / rollback marker** | `checkpoint()` returns a function that restores the previous tip and appends an `aborted`, `failed` or `standalone` row. | `agent_loop/utils/storage.ts` |
| **`tip`** | The `parent_id` the next node attaches to — the last row in file order, not the last node reachable from the root. | `agent_loop/utils/load.ts` |
| **Compaction** | Replacing old messages with a summary node once the context crosses a threshold. | `agent_loop/utils/compaction.ts` |
| **Context window / context meter** | Capacity and current usage reported by `getContextWindow()`; undefined capacity disables automatic compaction. | `agent_loop/utils/stats.ts` |
| **`sessionKey`** | The second half of a Stack A session filename (`<agentId>-<sessionKey>.jsonl`); `main` for an agent's default session. | `agents/pi-agent.ts` |
| **`meta.json`** | The session→version map inside `.otto-sessions`, written only by the runtime pod. | `runtime/src/session-meta.ts` |
| **Error note** | A user-authored note on a session, stored in `.otto-sessions/.notes/`, that the eval pod reads. | `runtime/src/routes.ts`, `observability_tool/load-errors.ts` |

## Web stack

| Term | Meaning | Defined at |
|---|---|---|
| **Control plane** | `otto-backend`: the only process with MongoDB access; also creates pods. | `otto-backend/src/index.ts` |
| **Pod / runtime / eval** | The two per-project server roles: `runtime` (chat, workflows) and `observability` (titles, taxonomy, judges). | `otto-backend/src/services/orchestrator.ts` |
| **Playground** | The host project directory mounted into a pod as `WORKSPACE`. | `otto-backend/src/services/orchestrator.ts`, `common/config.ts` |
| **`/internal`** | The bearer-guarded backend routes pods use in place of MongoDB. | `otto-backend/src/routes/internal.ts` |
| **Version tree** | The snapshot/delta history in `agent_versions` and `workflow_versions`; restoring moves the head without creating a version. | `otto-backend/src/services/versions.ts` |
| **Signal** | A saved LLM-as-judge question over error notes, with per-note results in `signal_results`. | `otto-backend/src/db/mongo.ts`, `observability_tool/judge_agent.ts` |
| **Taxonomy run** | The eval job that groups error notes into mistake categories. | `observability/src/routes.ts` |
| **Interface node** | A workflow node that is not an agent; it connects two agents and is where a guardrail can be attached. | `agents/workflow-interface.ts` |
| **`lastCompiledSchema`** | The compiled form of a workflow, written back by the pod through `PATCH /internal/workflows/:id`. | `otto-backend/src/routes/internal.ts` |

## Open questions

- `specs/002-claude-agent-runtime/spec.md` describes a `ClaudeAgent` class that does not exist in the code; no glossary entry was created for it.
