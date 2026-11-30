# Otto Code

Otto Code is a TypeScript platform for building and running LLM agents. It is built on the Pi
coding agent SDK (`@mariozechner/pi-coding-agent` and `@mariozechner/pi-ai`) and has two layers:

- **`agents/`** is a small library of building blocks: one configurable agent class, sub-agents
  exposed as tools, MCP tool bridging, human approval of tool calls, context compaction, and
  multi-agent patterns (graph workflows, meetings, swarms and a decision node).
- **`web_app/`** is an Express + MongoDB backend and a React frontend that turn those blocks into
  a product. You create agents per project, chat with them over Server-Sent Events, draw and run
  workflows on a canvas, review and grade their sessions, and distill sessions into long-term
  memory.

This README explains each building block, how the web app uses it, and how the pieces fit
together. For file-by-file notes, see the [wiki](wiki/entry.md).

## Contents

- [Repository map](#repository-map)
- [Quick start](#quick-start)
- [The big picture](#the-big-picture)
- [Part 1: Agent building blocks](#part-1-agent-building-blocks)
  - [1.1 Layers at a glance](#11-layers-at-a-glance)
  - [1.2 PiAgent: the core wrapper](#12-piagent-the-core-wrapper)
  - [1.3 RawPiAgent: owning the system prompt](#13-rawpiagent-owning-the-system-prompt)
  - [1.4 Sub-agents as tools](#14-sub-agents-as-tools)
  - [1.5 Events and how they are rendered](#15-events-and-how-they-are-rendered)
  - [1.6 MCP bridge](#16-mcp-bridge)
  - [1.7 Workflows: graphs of agents](#17-workflows-graphs-of-agents)
  - [1.8 Meeting: discussion until consensus](#18-meeting-discussion-until-consensus)
  - [1.9 Swarm: coordinator, meeting, task plan](#19-swarm-coordinator-meeting-task-plan)
  - [1.10 JevAgent: typed decisions](#110-jevagent-typed-decisions)
  - [1.11 Agents built from the blocks](#111-agents-built-from-the-blocks)
- [Part 2: The web app](#part-2-the-web-app)
  - [2.1 Architecture](#21-architecture)
  - [2.2 Running it](#22-running-it)
  - [2.3 Core concepts](#23-core-concepts)
  - [2.4 Backend internals](#24-backend-internals)
  - [2.5 Streaming protocol (SSE)](#25-streaming-protocol-sse)
  - [2.6 Walkthrough: one chat message](#26-walkthrough-one-chat-message)
  - [2.7 Walkthrough: build, compile and run a workflow](#27-walkthrough-build-compile-and-run-a-workflow)
  - [2.8 HTTP API reference](#28-http-api-reference)
  - [2.9 Frontend](#29-frontend)
  - [2.10 Observability](#210-observability)
  - [2.11 Sleeping mode: sessions to long-term memory](#211-sleeping-mode-sessions-to-long-term-memory)
  - [2.12 Knowledge graph and dashboards](#212-knowledge-graph-and-dashboards)
  - [2.13 Letting an agent build workflows](#213-letting-an-agent-build-workflows)
  - [2.14 What lands on disk](#214-what-lands-on-disk)
- [Part 3: Around the core](#part-3-around-the-core)
- [Known limitations](#known-limitations)
- [Further reading](#further-reading)

## Repository map

```
otto_code/
├── agents/                      The building blocks (TypeScript, run with tsx, no build step)
│   ├── pi-agent.ts              PiAgent: core wrapper around the Pi SDK
│   ├── raw-pi-agent.ts          RawPiAgent: PiAgent with a fully owned system prompt
│   ├── pi-agent-configs.ts      PiAgentConfig, RawPiAgentConfig
│   ├── pi-agent-types.ts        ToolInput, sub-agent configs, EventCallback
│   ├── pi-agent-utils.ts        Event rendering: terminal (handleEvent) and SSE (handleEventWithClient)
│   ├── sub-agent-pattern.ts     Volatile and persistent sub-agents as tools
│   ├── mcp-bridge.ts            Minimal MCP client over Streamable HTTP
│   ├── workflow.ts              Workflow: DAG of agents, execution levels, run loop
│   ├── workflow-interface.ts    Delegate, Forward, Accumulate and Route interfaces
│   ├── workflow-types.ts        AgentsStorage, InterfaceStorage, graph types
│   ├── meeting.ts               Meeting: round-robin discussion until consensus
│   ├── swarm.ts                 Swarm: coordinator, then meeting, then task plan
│   ├── jev-agent.ts             JevAgent: typed decision model through OpenRouter
│   └── jev-agent-configs.ts
├── web_app/
│   ├── backend/                 Express 5 + MongoDB API on port 4000
│   ├── frontend/                React 19 + Vite UI
│   └── skills/build-workflow/   Skill that lets an agent build workflows through the API
├── memory/                      Long-term memory: extractor agent and Qdrant store
├── observability_tool/          Agents that review sessions: titles, summaries, taxonomy, judges
├── mcp/                         MCP gateway (nginx + FastMCP) and MCP servers
├── examples/                    Runnable scripts, one or more per building block
├── tui/                         Python (Textual) terminal client for the backend
├── docs/                        Notes on the Pi SDK internals
└── wiki/                        File-by-file documentation
```

## Quick start

### Use the library from a script

```bash
npm install                      # Pi SDK, MCP SDK and the other dependencies of agents/
cp .env.example .env             # add the API keys of the providers you use
```

```ts
// hello.ts — run from the repo root with: npx tsx hello.ts
import "dotenv/config";
import { RawPiAgent } from "./agents/raw-pi-agent";
import { handleEvent } from "./agents/pi-agent-utils";

const agent = new RawPiAgent({
  name: "reviewer",
  model: "anthropic/claude-sonnet-4-6",
  apiKey: process.env.ANTHROPIC_API_KEY,
  systemPrompt: "You review code. Be direct and concrete.",
  playground: "/path/to/a/repo",           // the agent's tools run in this folder
  builtInTools: ["read", "bash"],
});

await agent.chat("What changed in the last commit? Any bugs?", handleEvent);
await agent.chat("Suggest a fix for the worst one.", handleEvent); // same session: it remembers
```

The [`examples/`](examples) folder has a script for each building block; run any of them with
`npx tsx examples/<file>.ts`.

### Run the web app

You need MongoDB on `localhost:27017`, then:

```bash
npm install                                          # at the repo root: the backend imports agents/
cd web_app/backend  && npm install && npm run dev    # API on http://localhost:4000
cd web_app/frontend && npm install && npm run dev    # UI on the Vite dev server (http://localhost:5173)
```

Environment variables and optional services are listed in [2.2 Running it](#22-running-it).

## The big picture

```
┌──────────────────────────────────────────────────────────────────────────────────────┐
│ web_app/frontend  React 19 + Vite                                                    │
│ Projects · Agents · Chat · Workflow builder · Observability · Sleeping · Knowledge   │
└──────────────┬────────────────────────────────────────────────────────▲──────────────┘
               │ REST (JSON)                                            │ SSE (data: {...})
┌──────────────▼────────────────────────────────────────────────────────┴──────────────┐
│ web_app/backend  Express 5 on :4000                                                  │
│ routes/    agents · workflows · workflow-store · projects · sleeping · dashboards ·  │
│            knowledge-graphs                                                          │
│ services/  agent-manager (live agents, busy state) · workflow-manager (compile, run) │
└──────┬──────────────────────┬──────────────────────┬──────────────────────┬──────────┘
       │                      │                      │                      │
┌──────▼─────────────┐ ┌──────▼─────────────┐ ┌──────▼─────────────┐ ┌──────▼──────────┐
│ agents/            │ │ observability_tool/│ │ memory/            │ │ MongoDB         │
│ PiAgent            │ │ title, summarizer, │ │ MemoryExtractor    │ │ (otto_web)      │
│ └─ RawPiAgent      │ │ taxonomy, judge    │ │ QdrantManager      │ │ projects,       │
│    ├─ sub-agents   │ │                    │ │   └─▶ Qdrant       │ │ agents,         │
│    ├─ Workflow     │ │ all built on       │ │                    │ │ workflows,      │
│    └─ Meeting/Swarm│ │ RawPiAgent         │ │                    │ │ signals, ...    │
└──────┬─────────────┘ └────────────────────┘ └────────────────────┘ └─────────────────┘
       │ Pi SDK: @mariozechner/pi-coding-agent · @mariozechner/pi-ai
       ▼
  LLM providers · MCP servers (mcp/ gateway on :8080, knowledge graph on :8100)
  project folder ("playground"): tools run there, sessions go to <playground>/.otto-sessions/
```

A few ideas run through the whole codebase:

- **Everything is a `RawPiAgent`.** Chat agents, workflow nodes, meeting participants, sub-agents,
  the memory extractor and the observability agents are all instances of the same class with a
  different system prompt and tool set.
- **Behaviour is composed from tools.** Hand-offs between workflow agents, consensus votes,
  clarifying questions, sub-agents and judgments are all tools. A tool marked `terminate: true`
  ends the agent's turn, which is how an agent "hands back control".
- **Conversations are files.** Each session is a JSONL file under the project folder. The web
  app lists, reloads, annotates and distills those files; MongoDB only stores configs and
  metadata.
- **The web app keeps live agents in memory.** Agent configs live in MongoDB; the backend builds
  a `RawPiAgent` the first time an agent is used and keeps it, so sessions stay warm between
  requests.

---

## Part 1: Agent building blocks

### 1.1 Layers at a glance

```
  @mariozechner/pi-coding-agent · @mariozechner/pi-ai
  (agent loop, sessions, built-in tools, skills, model registry, auto-compaction)
                         │
                         ▼
  PiAgent ────────────── config · sessions · custom tools · MCP · approvals · compaction
                         │ extends
                         ▼
  RawPiAgent ─────────── owns the whole system prompt · renders the tool catalog · sub-agents
                         │ used by
      ┌─────────────┬────┴─────────┬──────────────┬───────────────────┐
      ▼             ▼              ▼              ▼                   ▼
  Sub-agents    Workflow       Meeting        Swarm               web app, memory and
  (as tools)    (DAG + four    (round-robin   (coordinator,       observability agents
                interfaces)    to consensus)  meeting, tasks)

  JevAgent: standalone decision node (OpenRouter decisions API, no Pi SDK)
```

| Block | File | What it gives you |
| --- | --- | --- |
| `PiAgent` | `pi-agent.ts` | One configured agent: model, playground, tools, MCP servers, sessions, approvals, compaction |
| `RawPiAgent` | `raw-pi-agent.ts` | The same, but you write the whole system prompt; the tool catalog is generated for you |
| Volatile sub-agent | `sub-agent-pattern.ts` | A tool that spawns a fresh agent per call; several can run in parallel |
| Persistent sub-agent | `raw-pi-agent.ts`, `sub-agent-pattern.ts` | A tool backed by one long-lived agent that remembers earlier calls |
| MCP bridge | `mcp-bridge.ts` | Connects to an MCP server, lists its tools, calls them |
| Event renderers | `pi-agent-utils.ts` | Print agent events to a terminal, or translate them into SSE payloads |
| `Workflow` | `workflow*.ts` | Runs a DAG of agents linked by typed hand-off tools |
| `Meeting` | `meeting.ts` | Agents take turns on a goal until all of them declare consensus |
| `Swarm` | `swarm.ts` | A coordinator clarifies a request, runs a meeting, then writes a task plan to an MCP task manager |
| `JevAgent` | `jev-agent.ts` | Picks one option, with probabilities, using a decision model |

### 1.2 PiAgent: the core wrapper

`PiAgent` wraps the SDK's `createAgentSession`. You configure an agent once and talk to it as
often as you like; it takes care of model lookup, sessions, tools, MCP servers, approvals and
compaction. In practice you will almost always instantiate its subclass `RawPiAgent`
([1.3](#13-rawpiagent-owning-the-system-prompt)), which takes the same options plus a full
system prompt.

#### Configuration

`PiAgentConfig` (`agents/pi-agent-configs.ts`):

| Field | Default | Meaning |
| --- | --- | --- |
| `model` | required | `"provider/model-name"`, for example `"anthropic/claude-sonnet-4-6"` |
| `apiKey` | none | Runtime API key for the model's provider. Without it, the SDK's own key lookup is used |
| `name` | none | Display name. Also names the session files when `agentId` is not set |
| `agentId` | none | Stable id; names the session files (`<agentId>-<key>.jsonl`) |
| `playground` | `process.cwd()` | The folder the agent works in: cwd of its tools, root of its sessions and project context |
| `workingDir` | `process.cwd()` | Kept in the config; `playground` is what the agent actually uses |
| `systemPromptSuffix` | `""` | Text appended to the SDK's default system prompt (`PiAgent` only) |
| `thinkingLevel` | `"medium"` | `"off"`, `"low"`, `"medium"`, `"high"` or `"xhigh"` |
| `builtInTools` | `["read", "bash", "edit", "write"]` | Which SDK tools the agent may use. `[]` disables them all |
| `tools` | `[]` | Custom tools (`ToolInput[]`, see below) |
| `skills` | `[]` | Skill folders (each with a `SKILL.md`), or parent folders of several |
| `mcpServers` | `{}` | `{ serverName: url }` of MCP servers reachable over Streamable HTTP |
| `mcpConnectionTimeout` | `5000` | Timeout handed to the MCP bridge, in ms |
| `toolCallGuardrails` | `[]` | Tool names that wait for human approval before running |
| `subAgents` | `{}` | Volatile sub-agents, see [1.4](#14-sub-agents-as-tools) |
| `persistantSubAgents` | `{}` | Persistent sub-agents (note the spelling), see [1.4](#14-sub-agents-as-tools). Handled by `RawPiAgent` |
| `compaction` | SDK defaults | `{ enabled, reserveTokens, keepRecentTokens }` for automatic compaction. `customInstructions` is accepted but not forwarded yet |
| `interfaceTools` | none | Set by `Workflow`: the hand-off tools of a graph node |
| `workflowId`, `workflowSessionId` | none | Set by `Workflow`: put session files under `.otto-sessions/workflow-<id>/<sessionId>/` |

#### Models and API keys

The model string is split at the **first** slash. `"openrouter/moonshotai/kimi-k3"` means
provider `openrouter`, model `moonshotai/kimi-k3`. The model is looked up in the SDK's
`ModelRegistry`, then in `pi-ai`'s built-in catalog; an unknown model throws in the constructor.

Pass `apiKey` to set the key at runtime for that provider. The web app does this for you: it
reads the key from the environment variable that matches the provider prefix
(see [2.4](#24-backend-internals)).

#### Sessions

A session is one conversation: its context window and its history. An agent can hold several,
each addressed by a **key**. Calls without a key use `"main"`. Sessions are always written to
disk as JSONL:

```
<playground>/.otto-sessions/<agentId or name>-<key>.jsonl                               standalone agent
<playground>/.otto-sessions/workflow-<workflowId>/<workflowSessionId>/<name>-<key>.jsonl  agent inside a workflow
```

| Method | What it does |
| --- | --- |
| `chat(message, onEvent?, key?, images?)` | Sends a message on the session `key` and waits until the agent is done. Reuses the live session, so history carries over. Creates `"main"` on first use. Throws if the stream ends with an error |
| `execute(query, images?, onEvent?, key?)` | Rebuilds the session `key` from its file, then runs one prompt. To start from a clean slate, use a key (or an `agentId`) that has no file yet |
| `createNewSession(key)` | Adds a parallel conversation with the same model, tools and playground. Address it by passing `key` to `chat()` |
| `getSession(key?)`, `getCurrentSession(key?)` | Get a session (`getSession` creates `"main"` if needed) |
| `listSessions()`, `printSessions()` | Keys of the live sessions |
| `loadSession(path)` | Reopens a JSONL file as `"main"`, with its full history, compaction summaries included |
| `getMessages(key?)` | The raw messages of a session |
| `abort(key?)` | Stops the prompt running on that session |

```ts
await agent.chat("Summarize the open issues", handleEvent);              // session "main"
await agent.createNewSession("pr-42");
await agent.chat("Review PR 42", handleEvent, "pr-42");                  // separate context
```

#### Tools

A custom tool is a `ToolInput` (`agents/pi-agent-types.ts`):

```ts
interface ToolInput {
  name: string;                        // name the model calls
  label: string;                       // human-readable label
  description: string;                 // when and why to use it
  parameters?: TSchema;                // TypeBox schema of the arguments
  promptSnippet?: string;              // one line for the tool catalog in the system prompt
  promptGuidelines?: string[];         // usage rules for the system prompt
  executionMode?: "sequential" | "parallel";
  terminate?: boolean;                 // true: the agent's turn ends after this call
  execute: (toolCallId, params, signal?, onUpdate?) => Promise<{ content: any[]; details?: any }>;
}
```

```ts
import { Type } from "@sinclair/typebox";

const agent = new RawPiAgent({
  name: "support",
  model: "anthropic/claude-haiku-4-5",
  systemPrompt: "You answer questions about orders.",
  builtInTools: [],
  tools: [{
    name: "get_order",
    label: "Get order",
    description: "Look up an order by id",
    parameters: Type.Object({ orderId: Type.String() }),
    promptGuidelines: ["Call this before answering anything about an order"],
    execute: async (_id, { orderId }) => ({
      content: [{ type: "text", text: JSON.stringify(await lookupOrder(orderId)) }],
    }),
  }],
});
```

Things worth knowing:

- An exception thrown by `execute` is caught and returned to the model as an error result; it
  does not crash the agent.
- `terminate: true` ends the agent loop right after the call. Workflow hand-offs,
  `declare_consensus` in meetings, `synthesize_goal` in swarms and the judge's
  `submit_judgment` all use it.
- `executionMode: "parallel"` lets the SDK run several calls of the tool in the same turn.
- `registerTool(tool)` and `unregisterTool(name)` change the tool set at runtime. The change
  applies to sessions created afterwards.

#### Built-in tools, skills and project context

- **Built-in tools** come from the SDK: `read`, `bash`, `edit` and `write`. They run inside the
  playground. Restrict them with `builtInTools` (for example `["read", "bash"]` for an explorer,
  `[]` for a pure reasoning agent).
- **Skills** are folders with a `SKILL.md` (plus optional scripts and references). Pass skill
  folders, or a parent folder holding several, in `skills`. They are handed to the SDK as
  `additionalSkillPaths`, listed in the system prompt, and loaded by the agent when needed.
  Relative paths resolve from the process cwd; a missing path throws when the session is
  created.
- **Project context**: `PiAgent` loads `AGENTS.md` files, but only those inside the playground
  (the SDK would otherwise also pick up files from parent folders). `RawPiAgent` turns project
  context files off completely.

#### MCP servers

List MCP servers as `mcpServers: { name: url }`. Each tool of each server becomes a normal agent
tool whose calls are sent through that server's bridge ([1.6](#16-mcp-bridge)).

- `RawPiAgent` connects to every configured server when it builds a session. With a plain
  `PiAgent`, call `await agent.connectAllMcp()` (or `connectMcp(name, url?)`) before the first
  message: tools registered after a session exists only show up in new sessions.
- A live bridge for the same URL is reused across sessions; `connectMcp(name, url, true)` forces
  a reconnect. `disconnectMcp(name?)`, `isMcpConnected(name?)`, `getMcpTools(name?)` and
  `getMcpServerNames()` manage the connections.
- A tool whose name is already taken is skipped with a warning.

An MCP server can give Otto a prompt snippet and guidelines for a tool by ending the tool's
description with a `---pi-agent---` block. Otto strips the block from the description the model
sees and turns it into `promptSnippet` and `promptGuidelines`. From
`mcp/servers/project-dashboard/server.py`:

```
Create a new project dashboard with a name and optional description.

---pi-agent---
snippet: create_dashboard: create a new project board to track plans and tasks
guidelines:
  - call this only once per project; reuse the returned dashboard_id for all subsequent calls
  - store the dashboard_id immediately after creation — it is required by every other tool
---
```

#### Human approval of tool calls (guardrails)

`toolCallGuardrails` installs a `beforeToolCall` hook on the session. When the model calls a
listed tool, the agent fires its approval callback and waits:

```ts
const agent = new RawPiAgent({ /* ... */ toolCallGuardrails: ["bash", "write", "edit"] });

agent.onToolApprovalRequired((toolCallId, toolName, args) => {
  // show it to a human, then one of:
  agent.approveToolCall(toolCallId);                       // the tool runs
  agent.rejectToolCall(toolCallId, "Not on the main branch"); // the call is blocked
});
```

On rejection the model receives `Tool call rejected by user. Reason: <comment>` and carries on.
Pending approvals are tracked per agent, not per session, so do not run several guarded sessions
of the same agent at the same time. The web app uses this for the agent form's guardrails toggle
and for approving workflow hand-offs.

#### Compaction

Long conversations are compressed in two ways:

1. **Automatically**, by the SDK, when the context gets close to the model's window. The
   `compaction` option overrides its settings (`enabled`, `reserveTokens`, `keepRecentTokens`).
2. **On demand**, with `compactSession({ key?, model? })`. It summarizes every message since the
   last compaction into a structured checkpoint (Goal, Constraints & Preferences, Progress with
   Done / In Progress / Blocked, Key Decisions, Next Steps, Critical Context), merges it with
   the previous summary when there is one, and appends it to the session. The next prompt sees
   the system prompt, then the summary, then new messages. It returns
   `{ summary, tokensBefore }`. The web app exposes it as the `/compact` chat command.

#### Other methods

| Method | Returns |
| --- | --- |
| `getContextUsage()` | Token usage of the `"main"` session's context window |
| `getSessionStats()` | Totals of the `"main"` session: tokens, cost, turns |
| `getConfig()` | The resolved config, defaults included |
| `getSystemPrompt()` | The final system prompt the session sees |
| `getCompactionSettings()` | The `compaction` option, or `null` |
| `createSubAgentTool(key)` | A `ToolInput` built from one entry of `subAgents` |

#### Network proxy

`pi-agent.ts` (and `jev-agent.ts`) install undici's `EnvHttpProxyAgent` as the global fetch
dispatcher, so every outgoing request, LLM calls included, honours `HTTP_PROXY`, `HTTPS_PROXY`
and `NO_PROXY`.

### 1.3 RawPiAgent: owning the system prompt

`RawPiAgent` (`agents/raw-pi-agent.ts`) extends `PiAgent` for the case where you want to write
the whole system prompt yourself. It is the class everything else in the repository uses.

It takes the same options as `PiAgent`, minus `systemPromptSuffix`, plus `systemPrompt`. When a
session is created, the system prompt becomes:

```
<your systemPrompt>

# Available Tools
## read, ## bash, ...                    built-in tools: description and guidelines
<custom tools>                           description, snippet and guidelines
## <mcp tool> ...                        every tool of every MCP server (connected at this point)

# Available Volatile Subagents
## <name> ...                            one section per entry of subAgents

# Available persistant Subagents
## <name> ...                            one section per entry of persistantSubAgents
```

The SDK then appends the skills, the date and the cwd. `AGENTS.md` and `CLAUDE.md` files are
never loaded. If you leave `systemPrompt` out, the SDK's default prompt is used and no catalog is
generated.

`agent.fullSystemPrompt` (after a session exists) or `await agent.getSystemPrompt()` shows the
assembled prompt; the web app's chat page has a button for it.

### 1.4 Sub-agents as tools

A sub-agent is an agent that another agent calls like a tool. There are two kinds.

#### Volatile sub-agents (`subAgents`)

```ts
const lead = new RawPiAgent({
  name: "lead",
  model: "deepseek/deepseek-v4-pro",
  systemPrompt: "You are the lead engineer of this repository.",
  playground: "/path/to/repo",
  subAgents: {
    explorer: {                                  // the key becomes the tool name
      name: "explorer",
      description: "Explores the codebase and reports back",
      model: "deepseek/deepseek-v4-pro",
      systemPrompt: "You explore code. Read only. Answer concisely.",
      builtInTools: ["read", "bash"],
      playground: "/path/to/repo",
      promptGuidelines: ["Use it for questions that need reading many files"],
    },
  },
});
```

What happens on each call (`createSubAgentTool` in `sub-agent-pattern.ts`):

1. A brand-new `RawPiAgent` is built from the config, with `agentId = <name>-<toolCallId>`, so
   each call gets its own session file and parallel calls never collide.
2. The task is built from the call's arguments. The default schema is `{ task: string }`; with
   custom `parameters`, every argument is rendered as a `key: value` line. A `prepare(params)`
   function can instead build the task text and add per-call tools (the taxonomy agent's
   assigner uses it to give each batch a tool restricted to that batch).
3. The sub-agent runs; its last assistant text is returned as the tool result; its MCP
   connections are closed.

Volatile sub-agents run with `executionMode: "parallel"`, so the parent can fan out several in
one turn. Aborting the parent aborts them. Their events are forwarded through the parent's tool
updates (`details: { subagentEvent: true, event }`), which is how the web UI shows a sub-agent's
thinking, text and tool calls live inside the parent's tool call.

A sub-agent config (`SubAgentToolConfig`) takes `name`, `description`, `model`, `systemPrompt`,
and optionally `builtInTools`, `playground`, `skills`, `mcpServers`, `tools`, `prepare`,
`parameters`, `promptSnippet` and `promptGuidelines`.

#### Persistent sub-agents (`persistantSubAgents`)

```ts
const planner = new RawPiAgent({
  name: "planner",
  model: "deepseek/deepseek-v4-pro",
  systemPrompt: "You plan purchases.",
  persistantSubAgents: {
    budget: [
      // 1. the sub-agent itself (a RawPiAgentConfig)
      { name: "budget_analyzer", model: "deepseek/deepseek-v4-pro",
        systemPrompt: "You analyze ideas against a budget.", builtInTools: [] },
      // 2. how the parent sees it as a tool
      { name: "budget_analyzer", description: "Checks whether an idea fits the budget" },
    ],
  },
});
```

The sub-agent is built once, in the parent's constructor. Each call is a `chat()` on its
`"main"` session, so it remembers everything it was asked before. Calls are sequential.
`createPersistentSubAgentTool(toolConfig, agent)` in `sub-agent-pattern.ts` wraps any existing
agent the same way.

| | Volatile (`subAgents`) | Persistent (`persistantSubAgents`) |
| --- | --- | --- |
| Lifetime | One new agent per call | One agent for the parent's lifetime |
| Memory between calls | None | The whole conversation |
| Several calls in one turn | In parallel | One after the other |
| Live events in the parent's stream | Yes | No |
| Per-call task and tools | `prepare()` | No |
| Available in the web app form | Yes | No (code only) |

### 1.5 Events and how they are rendered

Every method that runs the model accepts an `onEvent` callback. It receives the SDK's
`AgentSessionEvent` union: `agent_start` / `agent_end`, `message_update` (text, thinking and
tool-call deltas, `done`, `error`), `tool_execution_start` / `_update` / `_end`, automatic
retries and compaction events.

`agents/pi-agent-utils.ts` has two consumers:

- **`handleEvent(event)`** prints a readable terminal transcript: dimmed thinking, streamed text,
  each tool call with its JSON input, results truncated to 500 characters, retries and errors.
- **`handleEventWithClient(event, send)`** turns events into the small JSON payloads the web app
  streams over SSE:

| SDK event | SSE payload |
| --- | --- |
| `message_update` / `text_delta` | `{ type: "delta", text }` |
| `message_update` / `thinking_delta` | `{ type: "thinking", text }` |
| `message_update` / `done` | `{ type: "done" }` (end of one assistant message) |
| `message_update` / `error` | `{ type: "error", message }` |
| `tool_execution_start` | `{ type: "tool_start", name, toolCallId, args }` |
| `tool_execution_update` carrying a sub-agent event | `{ type: "subagent_event", toolCallId, toolName, subType, ... }` with `subType` = `delta`, `thinking`, `tool_start` or `tool_end` |
| `tool_execution_end` | `{ type: "tool_end", name, toolCallId, result, isError }` |

### 1.6 MCP bridge

`createMcpBridge(url)` (`agents/mcp-bridge.ts`) connects with the official MCP SDK client over
Streamable HTTP, lists the server's tools once, and returns
`{ tools, callTool(name, args), close() }`. Three places use it:

- `PiAgent`, one bridge per configured server ([1.2](#mcp-servers));
- `Swarm`, directly, for its task manager ([1.9](#19-swarm-coordinator-meeting-task-plan));
- the web app's `POST /agents/mcp-check`, which tests a server URL from the agent form.

### 1.7 Workflows: graphs of agents

A workflow runs several agents as a directed acyclic graph. It lives in `agents/workflow.ts`,
`agents/workflow-interface.ts` and `agents/workflow-types.ts`.

#### Vocabulary

- **Agent node**: a `RawPiAgent`, built from a stored config. `AgentsStorage` maps node ids to
  `RawPiAgentConfig`s.
- **Interface node**: a typed hand-off between agents. `InterfaceStorage` maps node ids to
  `AgentInterface`s. An interface gives the agents before it a hand-off tool, and adds context
  to the prompts of the agents on both sides.
- **Edge**: `from → to`. Agents are linked only through interfaces: `agent → interface → agent`.

```
  level 0                              level 1 (runs in parallel)

  ┌───────────┐      ┌──────────┐      ┌────────────────────┐
  │ cv_reader │─────▶│ Delegate │──┬──▶│ technical_analyst  │
  └───────────┘      └──────────┘  │   └────────────────────┘
  calls delegation_tool            │   ┌────────────────────┐
  { tasks: [{ task, agent }] }     └──▶│ soft_skill_analyst │
                                       └────────────────────┘
```

#### The four interfaces

| Interface | Class | Shape | Tool of the upstream agent (web app name) | Arguments the model fills |
| --- | --- | --- | --- | --- |
| Delegate | `DelegationInterface` | one → many | `delegation_tool` | `{ tasks: [{ task, agent }] }`, `agent` is one of the downstream agents |
| Forward | `ForwardInterface` | one → one | `forward_tool` | `{ result }` |
| Accumulate | `AccumulateInterface` | many → one | `accumulate_tool` | `{ results: [{ agent, result }] }`, `agent` is one of the upstream agents |
| Route | `RouteInterface` | one → one of many | `route_tool` | `{ route, result }`, `route` is one of the downstream agents |

Each interface:

- takes a `ToolInput` (the hand-off tool) and replaces its `parameters` with the schema above;
  the agent names in that schema are literal unions, so the model can only pick real neighbours;
- writes an **input suffix** for the agents before it ("you will hand off to: ...") and an
  **output suffix** for the agents after it ("you will receive your input from: ..."), listing
  neighbours as `- <id> : <description>`. The Route input suffix turns its agent into a pure
  router: pick exactly one route, do not solve the task;
- checks its cardinality in the constructor (for example, a Forward with two inputs throws);
- accepts `paramDescriptions` to override the description of each argument (`task`, `agent`,
  `result`, `route`).

In the web app all four hand-off tools are `terminate: true`: calling one ends the agent's turn.

#### From graph to execution plan

`workflow.buildExecutionQueue()`:

1. drops edges that point to unknown nodes;
2. runs Kahn's algorithm and groups nodes into levels; a cycle throws
   `Cycle detected in workflow graph`;
3. removes interface nodes from the levels, which leaves the agent levels that will run, plus the
   predecessor and successor maps of every node;
4. builds every agent (`buildWorfklowAgents`): it appends the input suffix of each downstream
   interface and the output suffix of each upstream interface to the agent's prompt, gives it
   the downstream interfaces' tools, wraps each tool so a call records
   `[agentId, JSON(arguments)]` on the interface, optionally puts those tools under approval
   (`guardrailsOnInterfaces`), and points its session files to the workflow folder.

#### How a run flows

- **Level 0**: the first-level agents receive the input. `Workflow.run(inputs[])` takes one
  string per first-level agent; the web app sends the same message to all of them.
- **Level i > 0**: each agent looks at its upstream interface. If nothing was handed off there,
  the agent is skipped. Otherwise it receives one line per recorded hand-off,
  `[<upstream agent id>]: <JSON arguments>`.
- Agents of the same level run in parallel; levels run one after the other.
- `Workflow.run` prints events to the terminal. The web app has its own `runWorkflow` that
  streams them, and can start from any agent: it runs only that agent at its level, clears the
  recorded hand-offs from that level on, and continues downstream. This is how you re-run part
  of a graph.

#### Using it from code

```ts
import { Workflow } from "./agents/workflow";
import { AgentsStorage, InterfaceStorage } from "./agents/workflow-types";
import { DelegationInterface } from "./agents/workflow-interface";

const MODEL = "deepseek/deepseek-v4-pro";
const agents = new AgentsStorage(new Map([
  ["cv_reader",          { name: "cv_reader",          model: MODEL, systemPrompt: "You summarize CVs.",        builtInTools: ["read"] }],
  ["technical_analyst",  { name: "technical_analyst",  model: MODEL, systemPrompt: "You assess technical skills.", builtInTools: [] }],
  ["soft_skill_analyst", { name: "soft_skill_analyst", model: MODEL, systemPrompt: "You assess soft skills.",      builtInTools: [] }],
]));

const delegate = new DelegationInterface(
  delegationTool,                                        // a ToolInput with terminate: true
  [["cv_reader", "a recruiter who summarizes CVs"]],     // upstream: exactly one
  [["technical_analyst", "assesses technical skills"],   // downstream: one or more
   ["soft_skill_analyst", "assesses soft skills"]],
);
const interfaces = new InterfaceStorage(new Map([["delegates", delegate]]));

const workflow = new Workflow({
  components: [
    { id: "cv_reader", type: "agent", x: 0, y: 0 },
    { id: "delegates", type: "interface", x: 0, y: 0 },
    { id: "technical_analyst", type: "agent", x: 0, y: 0 },
    { id: "soft_skill_analyst", type: "agent", x: 0, y: 0 },
  ],
  connections: [
    { from: "cv_reader", fromSide: "right", to: "delegates", toSide: "left" },
    { from: "delegates", fromSide: "right", to: "technical_analyst", toSide: "left" },
    { from: "delegates", fromSide: "right", to: "soft_skill_analyst", toSide: "left" },
  ],
}, agents, interfaces);

workflow.buildExecutionQueue();      // levels: [cv_reader] then [technical_analyst, soft_skill_analyst]
await workflow.run(["Analyze this CV: ..."]);
```

The full version is `examples/workflow-interface-test.ts`.

#### Rules and current behaviour

- An agent-to-agent edge without an interface in between means the second agent never runs (it
  has no hand-off to read).
- An agent with several upstream interfaces only reads the first one.
- Delegate and Route do not filter at run time: every downstream agent of the interface is
  launched with the full payload (all delegated tasks, or the routing decision). Each agent has
  to pick out its own part.
- The web app checks cardinalities before building (see [2.4](#24-backend-internals)).

### 1.8 Meeting: discussion until consensus

`Meeting` (`agents/meeting.ts`) makes several agents discuss a goal in turns.

```ts
const meeting = new Meeting(
  [
    { agent: ceo,      name: "CEO",      description: "Startup CEO focused on shipping fast" },
    { agent: cto,      name: "CTO",      description: "CTO focused on technical quality" },
    { agent: designer, name: "Designer", description: "Product designer focused on UX" },
  ],
  "Decide whether to build the MVP with a no-code tool or custom code.",
);
const transcript = await meeting.run(20, handleEvent);   // maxRounds defaults to 10
// { goal, rounds, turns: [{ round, agentName, message }], reachedConsensus }
```

- **Setup.** For each participant, the meeting appends a `# Meeting` block (goal, participants,
  rules) to its prompt, registers a `declare_consensus` tool (`terminate: true`), and creates a
  dedicated `"meeting"` session. It then restores the original prompt, so the agent's other
  sessions are not affected.
- **Rounds.** Participants speak in order. The first one opens the discussion; each next speaker
  receives the previous turn as `[Name]: message`, in its own meeting session.
- **End.** The meeting stops as soon as every participant has called `declare_consensus`, or
  after `maxRounds` rounds.
- The session key is always `"meeting"`, so an agent instance can join one meeting.

### 1.9 Swarm: coordinator, meeting, task plan

`Swarm` (`agents/swarm.ts`) chains the blocks above into a planning pipeline that runs in a
terminal:

```ts
const swarm = new Swarm([
  { agent: backendDev,  name: "Backend",  description: "API and database work" },
  { agent: frontendDev, name: "Frontend", description: "React UI work" },
]);                                       // optional 2nd argument: the coordinator's config
await swarm.run("Add CSV export to the reports page", 5, handleEvent);
```

1. **Clarify and synthesize.** The coordinator (by default `deepseek/deepseek-v4-pro` with no
   built-in tools) gets `clarification_tool`, which asks questions on stdin, and
   `synthesize_goal` (`terminate: true`), which records the goal of the meeting.
2. **Meeting.** The coordinator and the specialists discuss the goal ([1.8](#18-meeting-discussion-until-consensus)).
3. **Task plan.** In a new session, the coordinator gets `add_task`, `get_tasks`, `update_task`
   and `get_project`, bound to a project it created on the task-manager MCP server
   (`http://localhost:3100`). It plans in rounds (workstreams, then subtasks, then a review)
   until it writes `TASK_PLANNING_COMPLETE`.

Specialist-side tools (`get_my_tasks`, `update_my_task`, `add_subtask`) are prepared in
`_buildAgentTools`, but no phase hands them out yet.

### 1.10 JevAgent: typed decisions

`JevAgent` (`agents/jev-agent.ts`) is not a chat agent. It answers one question about a context
by picking an option, and returns probabilities instead of text. It calls OpenRouter's decisions
API with TypeSafe's Jev model (`typesafe/jev-1.14`) and needs `OPENROUTER_API_KEY`.

```ts
const router = new JevAgent({ type: "choice", instructions: "Which agent should handle this request?" });
const { choice, confidence, probabilities } = await router.decide({
  context: "The checkout page returns a 500 since the last deploy.",
  options: [
    { id: "debugger", description: "Investigates bugs and failures" },
    { id: "writer",   description: "Writes documentation" },
  ],
});
```

- `type: "choice"` picks one option id.
- `type: "noul"` answers yes or no: the options must be exactly `"true"` and `"false"`, and
  `instructions` (the question) is required.
- Input is validated before any network call (non-empty, unique ids).

`JevChoice` in `jev-agent-configs.ts` maps choices to workflow agents, for a future routing node;
the web app does not use Jev yet.

### 1.11 Agents built from the blocks

Two folders next to `agents/` contain ready-made agents that the web app calls.

**`memory/`: long-term memory**

- `QdrantManager` (`qdrant.ts`) manages Qdrant collections and computes embeddings through an
  OpenAI-compatible endpoint (OpenRouter by default).
- `MemoryExtractor.run(messages)` (`MemoryExtractor.ts`) searches the top-K memories already
  stored for the same agent and session, asks a `RawPiAgent` with the
  `additive-extraction.md` prompt for new facts (it answers through a single
  `extract_memories` tool), and stores each fact with `attributed_to` (`user` or `assistant`)
  and optional `linked_memory_ids`.

**`observability_tool/`: agents that review sessions**

| Agent | File | Default model | Job |
| --- | --- | --- | --- |
| Title agent | `title_agent.ts` | `anthropic/claude-haiku-4-5` | Names a session from its first exchange |
| Summarizer | `summarizer_agent.ts` | `anthropic/claude-haiku-4-5` | Compacts the conversation that led to a flagged error |
| Taxonomy agent | `taxonomy_agent.ts` | `anthropic/claude-sonnet-4-6` | Finds failure categories in the flagged errors (`create_category`, `update_category`, `assign_category`, `get_progress`); with more than 150 errors it discovers categories from a sample of 100 |
| Assigner | volatile sub-agent of the taxonomy agent | `anthropic/claude-haiku-4-5` | Labels batches of about 20 errors, up to 3 batches in parallel, with an `assign_category` tool restricted to its batch |
| Judge | `judge_agent.ts` | `deepseek/deepseek-v4-pro` | Grades one error for a user-defined signal, through a `submit_judgment` tool whose schema is the signal's output (a bounded score or a note) |

---

## Part 2: The web app

### 2.1 Architecture

The web app has two processes and a database:

- **Backend** (`web_app/backend`): Express 5, TypeScript run by `tsx`, port 4000. It imports the
  `agents/`, `memory/` and `observability_tool/` code directly from the repository, keeps live
  agents in memory, and streams their events over SSE.
- **Frontend** (`web_app/frontend`): React 19, React Router 7 and Vite. Markdown rendering with
  `react-markdown`; graph layout with `elkjs`. It calls the backend at `http://localhost:4000`.
- **MongoDB** (database `otto_web`): projects, agent configs, workflows and observability
  metadata. Conversations are not stored there: they are JSONL files in each project folder.

Optional services plug into specific pages: Qdrant (sleeping mode), the knowledge-graph service
(knowledge graph page), the MCP gateway (agents that list it), and the project-dashboard MCP
server (dashboards).

### 2.2 Running it

```bash
npm install                                          # repo root: Pi SDK and the agents/ dependencies
cd web_app/backend  && npm install && npm run dev    # tsx watch, http://localhost:4000
cd web_app/frontend && npm install && npm run dev    # Vite dev server
```

MongoDB must be reachable at `mongodb://localhost:27017` (hardcoded in
`web_app/backend/src/db/mongo.ts`). The backend reads `.env` at the repository root.

| Variable | Used for |
| --- | --- |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_API_KEY`, `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY` | The key passed to an agent, chosen by the provider prefix of its model |
| `PORT` | Backend port (default `4000`) |
| `QDRANT_URL` | Sleeping mode: the local Qdrant (`http://localhost:6333`); `QDRANT_API_KEY` only for a secured instance |
| `OPENROUTER_API_KEY` | Sleeping mode embeddings (`openai/text-embedding-3-small`); JevAgent |
| `KG_URL` | Knowledge-graph service (default `http://localhost:8100`) |
| `MONGO_URI`, `DASHBOARD_DB` | Where the dashboards are read (defaults `mongodb://localhost:27017`, `project_dashboard`) |
| `HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY` | Outgoing requests of the agents ([1.2](#network-proxy)) |

| Optional service | Needed for | How to start it |
| --- | --- | --- |
| Qdrant | Sleeping mode | `docker compose -f memory/docker-compose.yml up -d` (container `otto-qdrant`, data in the `otto_qdrant_data` volume) |
| Knowledge-graph service | Knowledge graph page | `cd mcp/servers/knowledge-graph && docker compose up -d && uv run uvicorn app.main:app --host 127.0.0.1 --port 8100` |
| MCP gateway | Agents with `http://localhost:8080/mcp/` in their MCP servers | `cd mcp && docker compose up --build` |
| Project-dashboard MCP server | Dashboards page (agents write dashboards through it) | Part of the MCP gateway's compose file |

### 2.3 Core concepts

```
Project { name, path }                 path is the "playground" of everything below
├── Agents                             Mongo "agents", matched on config.playground == path
│   └── Sessions                       <path>/.otto-sessions/<agentId>-<sessionKey>.jsonl
│       └── Notes                      <path>/.otto-sessions/.notes/...
├── Workflows                          Mongo "workflows", matched on playground == path
│   └── Workflow sessions              <path>/.otto-sessions/workflow-<id>/<sessionId>/
└── Memories                           Qdrant collection named after project_id
```

- **Project**: a name and a folder (`path`). The folder is the playground of the project's
  agents: their tools run there and their sessions are written there.
- **Agent**: a MongoDB document `{ agent_id, config, status, created_at, updated_at }`. `config`
  is the serializable part of a `RawPiAgentConfig` (model, system prompt, playground, skills,
  built-in tools, MCP servers, guardrails, thinking level, volatile sub-agents, compaction),
  plus `description` and `clarificationTool`. An agent can be cloned into another project.
- **Session**: one conversation of an agent, `"main"` by default; "New chat" creates
  `chat-<timestamp>`. The backend remembers which session each agent is currently on.
- **Workflow**: a MongoDB document holding the canvas (nodes with positions, connections),
  per-interface overrides and its compile state. Compiling it builds live agents; each compile
  either starts a new workflow session (a folder) or continues an existing one.

### 2.4 Backend internals

```
web_app/backend/src/
├── index.ts                 loads <repo>/.env, connects MongoDB, mounts the routers, JSON limit 25 MB
├── types.ts                 SerializableAgentConfig, AgentDocument, WorkflowDocument, ...
├── db/mongo.ts              connection + workflows, session titles, observability agents, signals
├── services/
│   ├── agent-manager.ts     live agents, API keys, clarification tool, busy state
│   └── workflow-manager.ts  interface tools, validation, storages, runWorkflow
└── routes/
    ├── agents.ts            agents, sessions, chat (SSE), approvals, observability
    ├── workflows.ts         compile, run (SSE), workflow chat, approvals
    ├── workflow-store.ts    workflow CRUD
    ├── projects.ts          project CRUD
    ├── sleeping.ts          session distillation into Qdrant
    ├── dashboards.ts        read-only dashboards
    └── knowledge-graphs.ts  proxy to the knowledge-graph service + saved layouts
```

#### MongoDB collections (database `otto_web`)

| Collection | Written by | Content |
| --- | --- | --- |
| `projects` | `/projects` | Name, path, description |
| `agents` | agent-manager | Agent configs |
| `workflows` | `/workflow-store`, `/workflows/compile` | Canvas, interface overrides, `compiled`, `lastCompiledSchema` |
| `session_titles` | title agent | `(agent_id, session_key)` → title |
| `observability_agents` | `PUT /agents/title-agent` | Model, prompt and thinking level of the title agent |
| `signals`, `signal_results` | signal routes | Judge definitions, and one result per (signal, error note) |
| `kg_layouts` | `PUT /knowledge-graphs/:graph/layout` | Saved view of each knowledge graph |

#### agent-manager (`services/agent-manager.ts`)

- **Live agents.** A map `agentId → RawPiAgent`. `getOrActivateAgent` rebuilds an agent from
  MongoDB when it is not in memory (after a restart, for example). Updating or deleting an agent
  disconnects its MCP servers and drops the live instance, so the next use picks up the new
  config. The playground of an existing agent cannot be changed.
- **API keys.** The key comes from the environment variable that matches the model's provider:

  | Provider prefix | Variable |
  | --- | --- |
  | `anthropic/` | `ANTHROPIC_API_KEY` |
  | `openai/` | `OPENAI_API_KEY` |
  | `google/` | `GOOGLE_API_KEY` |
  | `deepseek/` | `DEEPSEEK_API_KEY` |
  | `openrouter/` | `OPENROUTER_API_KEY` |

- **Clarification tool.** With `clarificationTool: true`, the agent gets
  `clarification_tool({ questions: string[] })`. A call emits `clarification_required` on the
  chat stream and waits until `POST /agents/:id/clarification-answer` delivers the answers,
  which go back to the model as `Q: ... A: ...` pairs. Aborting the run cancels the wait.
- **Current session.** A map `agentId → sessionKey` (default `"main"`), changed by "New chat"
  and by loading a session.
- **Busy state.** `markBusy(agentId, sessionKey)` creates an event emitter for a streaming
  session. Every payload sent to the browser is also emitted on it, so a reloaded page can
  reattach through `GET /agents/:id/events`. `GET /agents/running` lists the agents with a
  streaming session (the sidebar's spinners).

#### workflow-manager (`services/workflow-manager.ts`)

- **Interface tools.** One template per interface type (`delegation_tool`, `forward_tool`,
  `accumulate_tool`, `route_tool`), all `terminate: true`. A workflow can override each tool's
  `description`, `promptSnippet`, `promptGuidelines` and argument descriptions
  (`interfaceConfigs`); `GET /workflows/interface-defaults` returns the defaults.
- **Validation** (`validateInterfaceRules`), before anything is built:

  | Interface | Inputs | Outputs |
  | --- | --- | --- |
  | Delegate | exactly 1 | 1 or more |
  | Forward | exactly 1 | exactly 1 |
  | Accumulate | 1 or more | exactly 1 |
  | Route | exactly 1 | 1 or more |

- **Storages.** `buildAgentsStorage(playground)` loads the project's agents from MongoDB as
  `RawPiAgentConfig`s. `buildInterfaceStorage(schema, agents, overrides)` builds one
  `AgentInterface` per interface node; neighbours are described by the first 120 characters of
  their system prompt.
- **`runWorkflow(message, workflow, sendEvent, startAgentId?)`**: the streaming run loop
  described in [1.7](#how-a-run-flows).

`routes/workflows.ts` keeps the compiled workflow in module-level variables (one per backend
process), with its own busy flag and event emitter.

### 2.5 Streaming protocol (SSE)

Five endpoints stream `text/event-stream`. Every message is one line `data: <json>` followed by a
blank line.

| Endpoint | Streams |
| --- | --- |
| `POST /agents/:id/chat` | One message to an agent, on its current session |
| `GET /agents/:id/events` | Reattach to the agent's running stream |
| `POST /workflows/run` | A workflow run from the first level |
| `POST /workflows/chat-agent` | A workflow run starting from one agent |
| `GET /workflows/events` | Reattach to the running workflow |

Payloads are the ones in [1.5](#15-events-and-how-they-are-rendered), plus:

| Payload | Sent when |
| --- | --- |
| `{ type: "tool_approval_required", toolCallId, name, args }` | A guarded tool is waiting for approval |
| `{ type: "clarification_required", toolCallId, questions }` | The clarification tool is waiting for answers |
| `{ type: "agent_idle" }` | `/agents/:id/events`: nothing is running, or the run just ended |
| `{ type: "workflow_done" }` | The workflow finished |
| `{ type: "workflow_idle" }` | `/workflows/events`: nothing is running, or the run just ended |
| `{ type: "error", message }` | The run failed |

In workflow streams every payload also carries `agentId`, so the UI can send it to the right
agent's panel.

Closing the browser does not stop a run. The backend keeps running the agent and emitting events
on the busy emitter; when the page comes back it asks for the status and reattaches. A second
chat message to an agent session that is still streaming gets `409`. Stopping is explicit:
`POST /agents/:id/stop` aborts the current session's run.

### 2.6 Walkthrough: one chat message

```
ChatPage (browser)                      backend (routes/agents.ts)                   RawPiAgent + Pi SDK
──────────────────                      ──────────────────────────                   ───────────────────
POST /agents/:id/chat {message} ──────▶ 409 if this session is streaming
                                        getOrActivateAgent(id)
                                        markBusy(id, sessionKey) → event emitter
                                        wire approval + clarification callbacks
                                        agent.chat(message, onEvent, key) ─────────▶ LLM turn ⇄ tools
◀── data: {"type":"thinking",...}       handleEventWithClient(event) ◀────────────── AgentSessionEvent
◀── data: {"type":"tool_start",...}     (each payload is also emitted for /events)
◀── data: {"type":"tool_approval_required",...}  ◀──────────────────────────────── beforeToolCall hook
POST /agents/:id/tool-approve ────────▶ agent.approveToolCall(toolCallId) ─────────▶ the tool runs
◀── data: {"type":"tool_end",...}
◀── data: {"type":"delta",...} ...
                                        agent_end → markIdle → end of response

page reloaded in the meantime?
GET /agents/:id/status, then /events ─▶ subscribe to the emitter → same payloads, then agent_idle
```

The chat input also understands `/compact`: instead of streaming, the backend runs
`compactSession()` on the current session and returns `{ type: "compaction_done", summary,
tokensBefore }`.

### 2.7 Walkthrough: build, compile and run a workflow

1. **Pick a workflow and a session.** The workflows page lists the project's workflows and, for
   each, its sessions (`GET /workflows/:workflowId/sessions`). New workflows are created there
   (`POST /workflow-store`). You open a workflow on a new session or on an existing one.
2. **Draw the graph.** The builder loads the project's agents (`POST /workflows/agents`). Drag
   agents and the four interfaces onto the canvas and connect their handles. Click an agent to
   see its config, click an interface to edit its tool text, or create a new agent without
   leaving the page. Interface edits are saved to the workflow right away; the graph itself is
   saved when it compiles successfully.
3. **Compile.** A dialog asks whether interface hand-offs need human approval. Then
   `POST /workflows/compile`:
   - reloads the project's agents and validates the interface rules;
   - with `sessionMode: "continue"`, resumes the chosen session only if the structure (agent ids
     and connections, not positions) is unchanged since the last compile; otherwise, or with
     `"new"`, it creates a new session id and keeps the old folders;
   - builds the `InterfaceStorage` and the `Workflow`, and computes the execution levels;
   - when continuing, reloads each agent's `<name>-main.jsonl` from the session folder;
   - returns the agents, interfaces, execution levels and session id.
4. **Run.** After a successful compile the page splits: graph on one side, chat panel on the
   other, with one tab per agent. Sending a message calls `POST /workflows/chat-agent` with the
   selected agent (by default the first agent of the first level), which runs it and everything
   downstream. Events arrive tagged with `agentId`. Approvals go to `/workflows/tool-approve` and
   `/workflows/tool-reject`. `POST /workflows/run` runs from the first level; the build-workflow
   skill uses it ([2.13](#213-letting-an-agent-build-workflows)).
5. **Come back later.** `GET /workflows/status` and `GET /workflows/events` reattach to a running
   workflow; `GET /workflows/agent-messages?agentId=` restores each agent's history.

### 2.8 HTTP API reference

All routes are relative to `http://localhost:4000`.

#### Projects: `/projects`

| Method and path | Body or query | Does |
| --- | --- | --- |
| `GET /projects` | | Lists projects, newest first |
| `POST /projects` | `{ name, path, description? }` | Creates a project; `409` if the path is already used |
| `PATCH /projects/:id` | `{ name?, description? }` | Renames or re-describes it |
| `DELETE /projects/:id` | | Deletes the project document |

#### Agents: `/agents`

Configuration and lifecycle:

| Method and path | Body or query | Does |
| --- | --- | --- |
| `POST /agents` | `SerializableAgentConfig` | Creates an agent. `model` is required; skill paths must be absolute and exist |
| `GET /agents` | `?playground=` | Lists agents, optionally of one project |
| `GET /agents/:id` | | The agent document |
| `PUT /agents/:id` | `SerializableAgentConfig`, `?message=` | Updates it (the playground is kept), records the change as a new version and drops the live instance |
| `DELETE /agents/:id` | | Deletes it |
| `POST /agents/:id/clone` | `{ playground }` | Copies the config into another project. Sub-agents that worked in the source folder move along; sessions and notes are not copied |
| `GET /agents/:id/versions` | | `{ head_version_id, versions }`: the version tree, each node with its `parent_id` and the ops it changed |
| `GET /agents/:id/versions/:versionId` | | `{ version, config }`, the config rebuilt for that version |
| `POST /agents/:id/versions/:versionId/restore` | | Makes that version current; the next edit branches from it |
| `POST /agents/mcp-check` | `{ url }` | Connects to an MCP server and lists its tools (10 s timeout) |
| `GET /agents/skills` | `?playground=` | Skill folders under `<playground>/.skills/` |
| `GET /agents/running` | | Agents with a streaming session |
| `GET /agents/:id/status` | | `{ busy, sessionKey, busySessions }` for the current session |
| `GET /agents/:id/system-prompt` | | The assembled system prompt |
| `GET /agents/:id/stats` | | Token and cost stats of the live agent |

Sessions and chat:

| Method and path | Body or query | Does |
| --- | --- | --- |
| `GET /agents/:id/sessions` | | Session files of the agent, with titles |
| `DELETE /agents/:id/sessions/:sessionKey` | | Deletes a session file (and its title) |
| `POST /agents/:id/new-session` | | Creates `chat-<timestamp>` and makes it current |
| `POST /agents/:id/load-session` | `{ filename }` | Makes a session current: switches to it if live, otherwise reopens it from disk |
| `GET /agents/:id/messages` | | History of the current session, as chat parts |
| `POST /agents/:id/chat` | `{ message, images? }` | **SSE.** `/compact` returns JSON instead |
| `GET /agents/:id/events` | | **SSE.** Reattach to a running stream |
| `POST /agents/:id/stop` | | Aborts the current session's run |
| `POST /agents/:id/tool-approve` | `{ toolCallId }` | Approves a guarded tool call |
| `POST /agents/:id/tool-reject` | `{ toolCallId, comment? }` | Rejects it; the model sees the comment |
| `POST /agents/:id/clarification-answer` | `{ toolCallId, answers[] }` | Answers the clarification tool |

Observability:

| Method and path | Body or query | Does |
| --- | --- | --- |
| `GET /agents/:id/sessions/:sessionKey/entries` | | Raw JSONL entries of a session |
| `GET /agents/:id/subagent-sessions/:toolCallId/entries` | | Session of one volatile sub-agent call |
| `POST /agents/:id/sessions/:sessionKey/title` | | Runs the title agent on the session |
| `GET`, `PUT /agents/title-agent` | `{ model, systemPrompt?, thinkingLevel? }` | Reads or edits the title agent |
| `GET`, `POST /agents/:id/sessions/:sessionKey/notes` | `{ entryId, kind: "error" \| "good", text }` | Lists or adds notes on entries |
| `DELETE /agents/:id/sessions/:sessionKey/notes/:noteId` | | Deletes a note |
| `GET /agents/:id/taxonomy/config` | | The three taxonomy agents and the error counts |
| `POST /agents/:id/taxonomy/run` | `{ models?: { summarizer, taxonomy, assigner } }` | Starts a taxonomy run in the background (`202`; `409` if one is running) |
| `GET /agents/:id/taxonomy` | | Run status, and the categories with their examples |
| `GET`, `POST /agents/:id/signals` | `{ name, prompt, outputType, maxScore?, model? }` | Lists or creates signals (LLM judges) |
| `PUT`, `DELETE /agents/:id/signals/:signalId` | | Edits (clears old results when the question changes) or deletes a signal |
| `POST /agents/:id/signals/:signalId/run` | | Judges every error note in the background, 4 at a time |

#### Workflow runtime: `/workflows`

| Method and path | Body or query | Does |
| --- | --- | --- |
| `POST /workflows/agents` | `{ playground? }` | Loads the project's agents; returns `{ id, name, model }[]` |
| `POST /workflows/compile` | `{ components, connections, workflowId?, sessionMode, sessionId?, guardrailsOnInterfaces?, playground?, interfaceConfigs? }` | Validates, picks the session, builds the workflow ([2.7](#27-walkthrough-build-compile-and-run-a-workflow)) |
| `GET /workflows/interface-defaults` | | Default text of the four interface tools |
| `GET /workflows/status` | | `{ compiled, busy }` |
| `GET /workflows/events` | | **SSE.** Reattach to the running workflow |
| `GET /workflows/:workflowId/sessions` | | Session folders of a workflow |
| `POST /workflows/run` | `{ message }` | **SSE.** Runs the compiled workflow from the first level |
| `POST /workflows/chat-agent` | `{ agentId, message }` | **SSE.** Runs from that agent downstream. `/compact` compacts that agent |
| `GET /workflows/agent-messages` | `?agentId=` | History of one workflow agent |
| `POST /workflows/tool-approve` | `{ agentId, toolCallId }` | Approves a hand-off |
| `POST /workflows/tool-reject` | `{ agentId, toolCallId, comment? }` | Rejects it |

#### Workflow store: `/workflow-store`

| Method and path | Body or query | Does |
| --- | --- | --- |
| `POST /workflow-store` | `{ name, description?, playground?, schema, interfaceConfigs? }` | Saves a workflow; returns `{ workflow_id }` |
| `GET /workflow-store` | `?playground=` | Lists workflows, last updated first |
| `GET /workflow-store/:id` | | One workflow |
| `PUT /workflow-store/:id` | `{ name?, description?, schema?, interfaceConfigs? }` | Updates it |
| `DELETE /workflow-store/:id` | | Deletes it and `<playground>/.otto-sessions/workflow-<id>/` |

#### Sleeping mode, dashboards, knowledge graphs

| Method and path | Body or query | Does |
| --- | --- | --- |
| `GET /sleeping/:projectId/sessions` | | `{ agentSessions, workflowSessions }` found on disk |
| `POST /sleeping/:projectId/distill` | `{ type: "agent" \| "workflow" \| "workflow-agent", filename?, workflowId?, sessionId? }` | Extracts memories from a session into Qdrant |
| `GET /sleeping/:projectId/memories` | `?agentId=&sessionId=` | Memories stored for one session |
| `GET /dashboards`, `GET /dashboards/:id` | | Dashboards written by the project-dashboard MCP server |
| `GET /knowledge-graphs` | | Graphs with their source root, synced commit and stats |
| `GET /knowledge-graphs/:graph/overview` | | Classes, members, `USES` edges, namespaces |
| `GET /knowledge-graphs/:graph/source` | `?file=&line=&context=` | Lines around a location of the graph's repository |
| `GET`, `PUT /knowledge-graphs/:graph/layout` | `{ groups?, nodes?, collapsed?, expanded?, hidden?, settings?, last_seen? }` | Saved view of a graph |

### 2.9 Frontend

```
web_app/frontend/src/
├── App.tsx                  routes + app shell
├── models.ts                models offered in the model pickers
├── components/              Sidebar, AgentFormContent, InterfaceFormContent, McpCheckButton,
│                            SessionStatsPanel, Kg* (knowledge graph pieces)
├── kg/                      knowledge graph model, ELK layout, geometry
└── pages/                   one component per route (below)
```

| Route | Page | What you do there |
| --- | --- | --- |
| `/` | `ProjectsPage` | List, create and delete projects |
| `/projects/new` | `CreateProjectForm` | Name a project and give its folder |
| `/projects/:projectId` | `ProjectHomePage` | The project hub: Agents, Workflows, Sleeping Mode, Knowledge Graph |
| `/projects/:projectId/agents` | `AgentsListPage` | Agents with their status and sessions; new chat, resume a session, clone, delete |
| `/projects/:projectId/create` | `CreateAgentForm` | Create an agent |
| `/projects/:projectId/agents/:agentId/edit` | `EditAgentForm` | Edit an agent |
| `/projects/:projectId/chat/:agentId` | `ChatPage` | Streaming chat with an agent |
| `/projects/:projectId/agents/:agentId/observability` | `ObservabilityPage` | Browse sessions, add notes, generate titles |
| `/projects/:projectId/agents/:agentId/taxonomy` | `TaxonomyPage` | Configure and start a taxonomy run |
| `/projects/:projectId/agents/:agentId/taxonomy/results` | `TaxonomyResultsPage` | Failure categories with their examples |
| `/projects/:projectId/agents/:agentId/signals` | `SignalsPage` | Define and run LLM judges |
| `/projects/:projectId/agents/:agentId/title-agent` | `TitleAgentForm` | Edit the title agent |
| `/projects/:projectId/workflows` | `WorkflowsListPage` | Workflows and their sessions |
| `/projects/:projectId/workflows/:workflowId` | `WorkflowPage` + `WorkflowChatPanel` | Build, compile and run a workflow |
| `/projects/:projectId/sleeping` | `SleepingModePage` | Distill sessions into memory and browse memories |
| `/projects/:projectId/knowledge-graph` | `KnowledgeGraphPage` | Explore code knowledge graphs |
| `/dashboards`, `/dashboards/:dashboardId` | `DashboardsPage`, `DashboardDetailPage` | Project dashboards written by agents |

Notable pieces:

- **`Sidebar`**: a collapsible list of running agents grouped by project. It polls
  `GET /agents/running` every 3 seconds.
- **`AgentFormContent`**: the agent form, shared by create, edit and the read-only popup of the
  workflow builder. Fields: name, description, model (presets from `models.ts` or any
  `provider/model` string), system prompt, playground, skills (chips found in
  `<playground>/.skills/`), thinking level, built-in tools, the clarification tool, a guardrails
  toggle (approval for `bash`, `write` and `edit`), MCP servers with a "check" button, and
  volatile sub-agents, each with its own model, prompt, tools, playground, skills and MCP
  servers.
- **`ChatPage`**: renders each assistant message as ordered parts: thinking, text (Markdown),
  tool calls with input and result, approval cards (approve, or reject with a comment),
  clarification forms, compaction summaries, and sub-agent panels that stream live and collapse
  when the sub-agent finishes. It also handles image attachments, stop, new chat, the system
  prompt viewer, session stats and reattaching after a reload.
- **`WorkflowPage`**: a pan-and-zoom canvas with a sidebar of agents and interfaces, drag to
  connect, an interface editor (`InterfaceFormContent`), inline agent creation, and the compile
  dialog. **`WorkflowChatPanel`** shows one tab per workflow agent, with a dot on the agents that
  are running.

### 2.10 Observability

Each agent has a review area, reached from the agents list:

1. **Sessions.** Browse any session entry by entry, including the session of each volatile
   sub-agent call (opened from the tool call).
2. **Notes.** Flag an entry as an **error** ("what went wrong") or a **good** response ("what
   makes this good"). Notes are stored as JSONL next to the session. Error notes feed the
   taxonomy and the signals; good notes are known-good examples for eval sets.
3. **Titles.** The title agent names a session from its first exchange. Its model, prompt and
   thinking level are editable.
4. **Taxonomy** (axial coding of failures). The summarizer compacts the conversation before
   each error note (cached next to the notes). The taxonomy agent then groups the errors into
   failure categories and hands batches to assigner sub-agents. The run happens in the
   background; the results page lists categories by size, with their examples.
5. **Signals.** LLM judges you define in plain words ("How rude is the assistant?"), answered as
   a score from 1 to `maxScore` or as a note, for every error note. Results show up on the
   taxonomy examples. Changing a signal's question or output type clears its old results.

The agents behind these features are described in [1.11](#111-agents-built-from-the-blocks).

### 2.11 Sleeping mode: sessions to long-term memory

The Sleeping Mode page lists the project's agent sessions and workflow sessions found in
`<path>/.otto-sessions/`. Distilling a session:

1. reads its user and assistant text messages;
2. splits them into batches of 10;
3. runs a `MemoryExtractor` on each batch (extractor model `deepseek/deepseek-v4-pro`), which
   compares the batch with the memories already stored and keeps only new facts;
4. stores the facts in the Qdrant collection named after the project id (embeddings:
   `openai/text-embedding-3-small` through OpenRouter, 1536 dimensions), tagged with the agent
   id and the session id.

A workflow session is distilled file by file, one per agent. The page can then list the memories
of any session.

### 2.12 Knowledge graph and dashboards

**Knowledge graph.** The page is the front end of the knowledge-graph service in
`mcp/servers/knowledge-graph`: a Memgraph database plus a FastAPI server on port 8100 that
serves a REST API and MCP endpoints. Agents build the graph (a creator agent extracts the
classes of a C++ or TypeScript repository) and read it (a code explorer agent). The backend
forwards the page's reads to the service and stores each graph's layout in MongoDB: positions,
collapsed, expanded and hidden groups, settings, and the time of the last visit, used to mark
classes added or changed since. The page lays the classes out with ELK, draws class cards with
their members and `USES` edges, and shows source code in a details panel.

**Dashboards.** A read-only view of the project dashboards (plans and tasks) that agents create
through the project-dashboard MCP server, which stores them in the MongoDB database
`project_dashboard`.

### 2.13 Letting an agent build workflows

`web_app/skills/build-workflow/` is a skill that teaches an agent to turn a plan into a workflow
through the backend API. Its `scripts/wf.sh` wraps the calls:

| Command | Calls |
| --- | --- |
| `wf.sh agents` | `GET /agents` |
| `wf.sh create-agent <file.json>` | `POST /agents` |
| `wf.sh validate <schema.json>` | Local checks of the schema |
| `wf.sh save "<name>" "<description>" <schema.json> [playground]` | `POST /workflow-store` |
| `wf.sh compile <workflow_id> <schema.json>` | `POST /workflows/compile` |
| `wf.sh run "<message>"` | `POST /workflows/run` (streams the events) |

The skill's references explain the schema, the interfaces and how to describe agents. Add the
folder to an agent's skills (or copy it into `<playground>/.skills/`) to let that agent split a
task across other agents.

### 2.14 What lands on disk

```
<project path>/.otto-sessions/
├── <agentId>-main.jsonl                       default session of an agent
├── <agentId>-chat-<timestamp>.jsonl           sessions created with "New chat"
├── <subAgentName>-<toolCallId>-main.jsonl     one per volatile sub-agent call (in the sub-agent's playground)
├── workflow-<workflowId>/
│   └── <workflowSessionId>/
│       └── <agentName>-main.jsonl             one per agent of the workflow
└── .notes/
    ├── <agentId>-<sessionKey>-notes.jsonl     error and good notes
    ├── <agentId>-<sessionKey>-summaries.jsonl summarizer cache
    └── <agentId>-taxonomy.json                taxonomy categories and assignments
```

A session file starts with a `session` header line, followed by one entry per line: messages,
tool results, compaction summaries. The format is documented in
[`docs/pi-agent-internals/03-session-jsonl.md`](docs/pi-agent-internals/03-session-jsonl.md).

---

## Part 3: Around the core

- **`mcp/`: MCP gateway and servers.** One entry point at `http://localhost:8080/mcp/` (nginx in
  front of a FastMCP gateway) exposes the tools of several MCP servers under prefixes: `tavily`
  (web search and extraction), `dashboard` (project dashboards), `github`, and `s2` (Semantic
  Scholar). Upstreams are listed in `mcp/gateway/config.yaml`; see `mcp/README.md`. The
  knowledge-graph server (`mcp/servers/knowledge-graph`) runs on its own, on port 8100, with
  separate endpoints for full access (`/mcp/`), extractor sub-agents (`/mcp-extractor/`) and
  read-only explorers (`/mcp-reader/`). The task-manager server used by `Swarm` is in
  `mcp/servers/task-manager`.
- **`tui/`**: a Python terminal client built with Textual that talks to the backend on port 4000.
- **`examples/`**: scripts to try each block, for example:

  | Script | Shows |
  | --- | --- |
  | `raw-agent-with-skill.ts` | A `RawPiAgent` with a skill folder |
  | `custom-tools.ts`, `pi_agent_with_terminate_tool.ts` | Custom tools, `terminate` |
  | `raw-agent-with-volatile-subagents.ts` | Volatile sub-agents in parallel |
  | `persistant-sub-agent.ts` | Persistent sub-agents |
  | `workflow-interface-test.ts`, `workflow-test.ts` | Workflows from code |
  | `meeting-test.ts`, `swarm-test.ts` | Meeting and Swarm |
  | `jev-agent-test.ts` | JevAgent |
  | `memory-extractor-test.ts`, `qdrant-test.ts` | The memory layer |
  | `coding-team.ts`, `coding_team/` | An orchestrator with explorer, worker and verifier agents |

  Some examples hardcode a playground path or a model; adjust them before running.
- **`docs/`**: notes on how the Pi SDK builds the LLM context, exposes messages and state, and
  stores sessions.
- **`wiki/`**: file-by-file documentation of `agents/`, `memory/` and `web_app/`.

## Known limitations

- **One compiled workflow per backend process.** Compiling a workflow replaces the previous one.
- **One interface of each type per workflow in the web app.** The canvas uses the interface type
  as the node id (`delegate`, `forward`, `accumulate`, `route`), and an agent's id as its node id,
  so each interface type and each agent appear at most once.
- **Workflow agents are built from a subset of the agent config.** `buildAgentsStorage` does not
  copy `skills`, the clarification tool or an explicit `apiKey` (the SDK's own key lookup is
  used). Their session files are named after the agent name, so two agents with the same name in
  one workflow share a file.
- **Delegate and Route do not filter at run time**, and an agent reads only its first upstream
  interface ([1.7](#rules-and-current-behaviour)).
- **Approvals are per agent**, not per session.
- **`mcpConnectionTimeout` is not enforced** by the bridge; only the form's MCP check has its own
  10 second timeout.
- **The frontend hardcodes `http://localhost:4000`.**
- **Stale scripts.** The root `npm test` and `npm run example:*` scripts point to files that no
  longer exist (so the local CI in `.github/workflows/local-ci.yml` fails at the test step); run
  examples with `npx tsx examples/<file>.ts`. Some examples still pass `sessionMode`, which is no
  longer an option: sessions are always written to disk.
- **`Swarm` is terminal-only**: it reads answers from stdin and expects the task manager at
  `http://localhost:3100`.

## Further reading

- [`wiki/entry.md`](wiki/entry.md): file-by-file documentation.
- [`docs/pi-agent-internals/`](docs/pi-agent-internals): how the Pi SDK works underneath.
- [`mcp/README.md`](mcp/README.md) and [`mcp/servers/knowledge-graph/README.md`](mcp/servers/knowledge-graph/README.md): the MCP layer.
- [`web_app/skills/build-workflow/`](web_app/skills/build-workflow): the workflow-building skill and its references.
