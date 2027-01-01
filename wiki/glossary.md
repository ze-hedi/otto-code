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
  - tui/src/agent-session.ts
  - agent_loop/utils/file-locks.ts
  - agent_loop/utils/mcp.ts
  - mcp/servers/knowledge-graph/app/store.py
  - tui/src/dashboard-tool.ts
  - tui/src/question-tool.ts
  - tui/src/agent-config.ts
  - tui/src/commands.ts
last_commit: c3b248b
---

# Glossary

**Summary:** The terms this repository uses in code, with the file that defines each one. Where a term means different things in the two agent stacks, both meanings are listed.
**Main code:** `agents/pi-agent.ts`, `agent_loop/agent.ts`, `agent_loop/utils/guardrails.ts`, `agent_loop/utils/file-locks.ts`, `agent_loop/utils/mcp.ts`, `agent_loop/utils/storage.ts`, `tui/src/agent-session.ts`, `tui/src/dashboard-tool.ts`, `tui/src/question-tool.ts`, `tui/src/agent-config.ts`, `mcp/servers/knowledge-graph/app/store.py`, `otto-backend/src/types.ts`
**Parent:** [Otto Code wiki](entry.md)
**Related:** [Architecture](architecture.md), [Agents](agents/entry.md), [Agent loop](agent-loop/entry.md), [TUI](tui.md), [Agent team](agent-team.md), [Knowledge graph](knowledge-graph.md), [Web App](otto-app/entry.md)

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
| **Built-in tools** | `read`, `write`, `edit`, `bash`. A card may restrict the set with `builtInTools`, which in the TUI may also name `ask_user` and the six dashboard tools; a sub-agent may only name the four coding tools. | `agent_loop/utils/tools.ts`, `tui/src/agent-config.ts` |
| **Guardrails** | Pre- and post-execution checks around a tool call: `allowExecution` before, `allowContext` after. | `agent_loop/utils/guardrails.ts` |
| **`UserApprovalStrategy`** | The guardrail strategy that asks a human; remembers "always allow" per tool or bash prefix for the session. | `agent_loop/utils/guardrails.ts` |
| **`ApprovalBridge`** | The interface between the agent loop and the TUI popup; the App replaces the default (deny-all) handler on mount. | `tui/src/app.tsx`, `tui/src/cli.tsx` |
| **Bash rules** | `allowBash` / `denyBash` prefix rules matched against each part of a command line; deny wins anywhere. | `agent_loop/utils/bash-rules.ts` |
| **`FileLocks`** | Lock table from file path to owner, so two agents cannot edit the same file; owners are hierarchical (`main`, `main/worker#3`). Only shared when the host passes one table through `AgentSettings.fileLocks`. | `agent_loop/utils/file-locks.ts` |
| **MCP process server** | An MCP server the TUI starts itself over stdin/stdout from a card's `mcpServers` entry (`command`, `args`, `cwd`, `env`, `callTimeoutMs`). A `url` entry instead points at an already-running HTTP server and is refused in a card. | `agent_loop/utils/mcp.ts`, `tui/src/agent-config.ts` |
| **`---pi-agent---` block** | Optional trailing block in an MCP tool description whose `snippet:` and `guidelines:` become the tool's `promptSnippet` and `promptGuidelines`, i.e. text in the system prompt. | `agent_loop/utils/mcp.ts` |
| **Skill** | A folder containing `SKILL.md` with YAML front matter (`name`, `description`). Only name, description and path reach the prompt. | `agent_loop/utils/skills.ts` |
| **Sub-agent / `explore_code`-style tool** | A tool whose execution starts a fresh child agent with its own playground and session. | `agent_loop/patterns/subagents.ts`, `agents/sub-agent-pattern.ts` |
| **`terminate` tool** | A tool marked `terminate: true` whose successful execution ends the run after its batch. | `agent_loop/models/model.ts`, `agent_loop/utils/runtime.ts` |
| **Parallel batch** | The set of tool calls executed together; only `executionMode: "parallel"` tools share one. | `agent_loop/utils/runtime.ts` |

## Terminal UI

| Term | Meaning | Defined at |
|---|---|---|
| **`meri-code`** | The TUI's command and npm package name (was `otto`); the environment variables keep the old name (`OTTO_MODEL`, `OTTO_REPO`). | `tui/package.json`, `tui/bin/meri-code.js` |
| **`AgentSession`** | One loaded agent plus its chat, held outside React so it keeps running while another agent is on screen. Holds the runtime, session file, settings, transcript, queue, context usage and the turn clock. | `tui/src/agent-session.ts` |
| **Agent bar** | The row of agent tabs above the input: current agent highlighted, running agent spinning, elapsed time per tab, click or `/agent` to switch. | `tui/src/agent-bar.tsx` |
| **Turn clock** | `startedAt` while a turn runs, converted to `lastTurnMs` when it ends; `elapsedLabel` and `formatElapsed` render it. | `tui/src/agent-session.ts`, `tui/src/agent-bar.tsx` |
| **`--webview`** | The TUI flag that starts the knowledge-graph viewer instead of the terminal UI; must be the only argument. | `tui/src/agent-config.ts`, `tui/src/cli.tsx` |
| **Agent card** | One agent's JSON file: the config fields plus a `description` and `guidelines` that the other agents see. The TUI loads every card in `agents-cards/` unless `--agent` names files. | `tui/src/agent-config.ts`, `agents-cards/` |
| **`{{AGENTS}}`** | Placeholder in a main agent's `systemPrompt`, replaced with a one-line card per other loaded agent. | `tui/src/agent-config.ts` |
| **Planner** | An agent card with no coding tools: `read`, `ask_user` and all six dashboard tools. | `agents-cards/planner.json` |
| **Dashboard / team board** | The planner's shared board on disk, `<cwd>/.meri-code/dashboard/`: one scratchpad per agent, the requirements summary and pages, and `plan.json`. Read and written only through the six dashboard tools. | `tui/src/dashboard-tool.ts` |
| **Goal** | One line of the plan: `{ id, title, status, owner?, notes?, updatedAt, updatedBy }`, status `todo`, `working`, `done` or `blocked`. | `tui/src/dashboard-tool.ts` |
| **`ask_user`** | The tool with which an agent asks the user one to five multiple-choice questions; the answers return as the tool's text result. | `tui/src/question-tool.ts`, `tui/src/question-view.tsx` |
| **`QuestionBridge`** | The interface between `ask_user` and the TUI popup, installed by `App` on mount; concurrent requests queue. | `tui/src/app.tsx`, `tui/src/cli.tsx` |
| **`/sessions`** | The panel that lists saved sessions per agent and loads one in place of that agent's chat; it replaced the `--resume` flag. | `tui/src/sessions-panel.tsx`, `tui/src/session.ts` |
| **Slash command registry** | `COMMANDS`, the single list behind the `/` dropdown, the status hint and the dispatch. | `tui/src/commands.ts` |

## Knowledge graph

| Term | Meaning | Defined at |
|---|---|---|
| **Knowledge graph** | A stored map of a codebase's classes, methods, attributes and namespaces, kept in Memgraph and served over REST and MCP on port `8100`, or over stdio for one agent. | `mcp/servers/knowledge-graph/app/main.py` |
| **`source_root`** | The absolute path of the repository a graph describes; it is the base for every source read and how a graph is found without a name. | `mcp/servers/knowledge-graph/app/store.py` |
| **`find_graph`** | The read-only MCP tool that returns a repository's graph without creating one; `open_graph` creates it. | `mcp/servers/knowledge-graph/app/store.py`, `mcp/servers/knowledge-graph/app/mcp_server.py` |
| **`app.stdio`** | The knowledge-graph server's stdin/stdout entry point: `python -m app.stdio` with `all`, `extractor` or `reader` runs one of the three MCP tool sets for a single agent. | `mcp/servers/knowledge-graph/app/stdio.py` |
| **`__OTTO_REPO__`, `__KG_URL__`** | Constants the viewer's Vite config bakes in: the repository to open and the graph server's address. | `meri-code-web/vite.config.ts` |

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
