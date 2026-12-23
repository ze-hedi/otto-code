# Design — ClaudeAgent runtime

Facts below come from a 5-way exploration of the repo (pi SDK 0.70.6) and of
`@anthropic-ai/claude-agent-sdk@0.3.334` typings. Line refs are against the current
flat `agents/` layout (if spec 001's reorg lands first, paths move to `agents/core/`).

## 0. Auth & policy (hard rules)

- Auth = SDK-bundled Claude Code binary + `~/.claude/.credentials.json` from `claude login`.
- **An API key in env silently outranks the subscription.** Build the child env
  explicitly and drop `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`,
  `CLAUDE_CODE_USE_BEDROCK|VERTEX|FOUNDRY` (`Options.env` replaces `process.env`).
  Note: agent-manager.ts:70-82 maps `anthropic` → `ANTHROPIC_API_KEY`; skip that for claude.
- On `system/init`, assert `apiKeySource === "oauth"`; otherwise fail the chat with a
  clear error ("ClaudeAgent is not on the subscription login").
- Never copy pi-ai's OAuth/impersonation code (`pi-ai/dist/providers/anthropic.js`,
  `AuthStorage`); never touch tokens.
- Single user, own machine. Sharing the web app with others ⇒ switch that runtime to
  an API key.

## 1. Shared contract — `agents/otto-agent.ts` (P1)

The minimum surface used by production callers (usage matrix from exploration):

```ts
export type AgentRuntime = "piagent" | "claudeagent";
export interface OttoAgent {
  chat(msg: string, onEvent?: EventCallback, key?: string, images?: ImageContent[]): Promise<void>; // MUST emit agent_end
  execute(query: string, images?: ImageContent[], onEvent?: EventCallback, key?: string): Promise<void>;
  abort(key?: string): Promise<void>;
  getMessages(key?: string): Promise<AgentMessage[]>;        // pi shapes
  createNewSession(key: string): Promise<{ messages: AgentMessage[] }>;
  listSessions(): string[];
  loadSession(path: string): Promise<{ messages: AgentMessage[] }>; // routes/agents.ts:871 reads .messages.length
  compactSession(o?: { key?: string }): Promise<{ summary: string; tokensBefore: number }>;
  getSessionStats(): SessionStats;                            // sync, "main"
  getContextUsage(): ContextUsage | undefined;
  getSystemPrompt(): Promise<string>;
  getConfig(): ReturnType<PiAgent["getConfig"]>;
  onToolApprovalRequired(cb: (id: string, name: string, args: unknown) => void): void;
  approveToolCall(id: string): void;
  rejectToolCall(id: string, comment?: string): void;
  connectAllMcp(): Promise<Map<string, string[]>>;
  disconnectMcp(server?: string): Promise<void>;
  readonly fullSystemPrompt: string | undefined;
  _baseSystemPrompt: string | undefined;
}
export type OttoAgentConfig = RawPiAgentConfig & { runtime?: AgentRuntime };
export function createOttoAgent(cfg: OttoAgentConfig): OttoAgent; // runtime ?? "piagent"
```

Replace `new RawPiAgent(...)` at: agent-manager.ts:115,167 (merge into one
`buildAgent()`), workflow.ts:101, sub-agent-pattern.ts:99 (child inherits parent
runtime), raw-pi-agent.ts:42 (persistent sub-agents). Retype
`activeAgents: Map<string, OttoAgent>` (agent-manager.ts:11), `Workflow.getAgentById`
(workflow.ts:21,229-235). Also export the "phantom" types consumers import from the
wrong files (`ToolInput` from pi-agent-configs, `RawPiAgentConfig` from raw-pi-agent).

## 2. ClaudeAgent internals (P2)

### 2.1 Process model
- One **long-lived streaming-input `query()` per session key**
  (`prompt: AsyncIterable<SDKUserMessage>`), created lazily, kept in
  `Map<key, ClaudeSession>`. `chat()` pushes a user message and awaits the matching
  `result` (tag with `uuid`, match `result.user_message_uuids`).
- A second `chat()` on a busy key throws `Agent is already processing` (same as pi).
- Close idle processes after `CLAUDE_IDLE_MS` (default 10 min); next `chat()` re-spawns
  with `resume: claudeSessionId` (each process is ~400 MB).
- If the process dies (`error_during_execution`), re-spawn with `resume` on next call.
- `abort(key)` → `q.interrupt()`, then await the pending result (session stays alive).
- `execute()` = same path; matches pi's real semantics (reopens the key's file).

### 2.2 Fixed `Options`
```ts
{
  cwd: playground, model, env: subscriptionEnv(),
  systemPrompt: fullSystemPrompt,          // plain string = full replacement
  settingSources: [], strictMcpConfig: true, // no ~/.claude hooks/plugins/CLAUDE.md leak
  tools: mappedBuiltins,                   // [] when builtInTools = []
  allowedTools: [...mappedBuiltins, ...nonGuardedMcp],
  permissionMode: "default",               // never omit (default is now "auto")
  hooks: { PreToolUse, PostToolUse },      // guardrails, terminate, tool events
  mcpServers: { otto: inProcessServer, ...httpServers },
  includePartialMessages: true, verbatimPrompts: true,
  thinking / effort: from thinkingLevel (§2.6),
  resume: claudeSessionId | undefined, stderr: log,
}
```

### 2.3 Event translation `SDKMessage → AgentSessionEvent` (`claude-agent-events.ts`)
Pure function + small per-run state, unit-testable with recorded SDK messages.

| SDK input | pi events emitted |
|---|---|
| `chat()` called | `agent_start`, `turn_start`, `message_start`+`message_end` (user msg) |
| `stream_event` `message_start` (main thread, `parent_tool_use_id===null`) | `message_start` (assistant, empty partial) |
| `content_block_delta` `text_delta` / `thinking_delta` | `message_update{assistantMessageEvent:{type:"text_delta"\|"thinking_delta", delta, partial}}` |
| `assistant` message blocks (same `message.id`) | accumulate into pi `AssistantMessage` (`text`, `thinking`, `tool_use`→`{type:"toolCall",id,name,arguments}`) |
| `stream_event` `message_stop` | `message_end` (assistant, with `usage`, `stopReason` `toolUse`/`stop`) |
| PreToolUse hook (`tool_use_id`, `tool_name`, `tool_input`) | `tool_execution_start{toolCallId,toolName,args}` |
| in-process tool `onUpdate` | `tool_execution_update{partialResult}` (§3.4) |
| `user` msg `tool_result` blocks | `tool_execution_end{result:{content,details:{}},isError}`, `message_start/end` (toolResult), then `turn_end` + `turn_start` |
| `rate_limit_event` `rejected` / assistant `error` / `result.is_error` | final assistant msg with `stopReason:"error"`, `errorMessage` (incl. reset time); also `message_update{assistantMessageEvent:{type:"error",reason:"error",error}}` so `handleEventWithClient` shows `{type:'error'}` in the UI |
| `result` | `turn_end`, `agent_end{messages}` — **always**, also on error/abort (else the SSE request at routes/agents.ts:975 hangs) |
| `system/api_retry` | `auto_retry_start` / `auto_retry_end` |
| `system/compact_boundary` | `compaction_start` / `compaction_end` |
| anything with `parent_tool_use_id !== null` | ignored (we don't use native subagents) |

**Tool-name normalisation** (events, messages, guardrails, history): Claude → pi
`Read→read, Bash→bash, Edit→edit, Write→write, Grep→grep, Glob→find`, and strip
`mcp__otto__` / `mcp__<server>__`. Reverse map for `tools`/`allowedTools`.
pi `ls` → no direct equivalent: map to `Glob` (+ Bash). Arg shapes differ
(`file_path` vs `path`, Bash timeout ms vs s): leave args as Claude sends them;
the UI only JSON-stringifies them.

### 2.4 Persistence — pi JSONL mirror
- File: `<playground>/.otto-sessions/[workflow-…/]<safe(agentId??name)>-<safe(key)>.jsonl`
  (same function as pi-agent.ts:359-380 — extract it into a shared helper).
- Writer: `SessionManager.open(file, dir, playground)` from pi-coding-agent; append
  user / assistant / toolResult via `appendMessage()` as they complete;
  `appendModelChange("anthropic", model)` at creation.
- Link to Claude: `appendCustomEntry("claude_session", { sessionId })` on every new
  Claude `session_id`; on reopen, the last such entry gives `resume`.
- Assistant messages carry `api:"claude-agent-sdk"`, `provider:"anthropic"`, `model`,
  `usage` (per-message usage from the assistant `BetaMessage`; `cost.total` from
  `result.total_cost_usd` on the last message — it's an estimate at list prices).
- `getMessages(key)` = `sessionManager.buildSessionContext().messages` (same as pi).

### 2.5 System prompt
- `_baseSystemPrompt` = config.systemPrompt.
- `fullSystemPrompt` = base + tools section + skills list + date/cwd — reuse
  `RawPiAgent._buildToolsSection` logic (raw-pi-agent.ts:57-173), moved to a shared
  helper that takes a "tool descriptor" list so both runtimes render it. Built-in tool
  descriptions come from a small static table for the Claude names.
- `promptSnippet` / `promptGuidelines` / `---pi-agent---` MCP blocks are rendered there
  (the SDK has no equivalent).
- Computed in the constructor + after `connectAllMcp()`, so `fullSystemPrompt` is set
  before the first chat (better than pi, where it is only set after session creation).

### 2.6 Model & thinking
- `model: "anthropic/<id>"` → strip prefix; any other provider → constructor throws
  `ClaudeAgent supports anthropic/* models only`.
- `thinkingLevel`: `off` → `thinking:{type:"disabled"}`; `low|medium|high|xhigh` →
  `thinking:{type:"adaptive"}` + `effort` with the same name.
- `apiKey` is ignored (logged once) — subscription only.
- Images: `{type:"image",data,mimeType}` → `{type:"image",source:{type:"base64",media_type,data}}`.

## 3. Tools (P3)

### 3.1 Custom `ToolInput`s
- One in-process MCP server `otto` holding all custom tools, `alwaysLoad: true`
  (else Claude first has to call ToolSearch).
- Schemas are TypeBox = JSON Schema. **Primary:** build the server with the low-level
  `@modelcontextprotocol/sdk` `McpServer`/`Server` and raw JSON Schema, pass it as
  `{ type: "sdk", name: "otto", instance }`. **Fallback:** convert with zod v4
  `z.fromJSONSchema()` and use `tool()` + `createSdkMcpServer()`. Spike decides (P0).
- Handler: call `toolInput.execute(toolCallId, params, signal, onUpdate)`; map
  `{content}` → MCP `CallToolResult`; thrown error → `isError:true`.
- `executionMode:"parallel"` → `annotations.readOnlyHint: true` (the SDK only runs
  read-only tools concurrently; needed for parallel volatile sub-agents).

### 3.2 toolCallId correlation
The in-process handler doesn't get the Claude `tool_use_id`. The PreToolUse hook does.
Keep a per-tool-name FIFO: PreToolUse pushes `{tool_use_id, input}`, the handler
shifts the entry whose input deep-equals its args. Parallel calls with identical
args are interchangeable anyway. (Spike: check if `extra._meta` already carries it.)

### 3.3 External MCP servers
`mcpServers: Record<name, url>` → `{ [name]: { type: "http", url } }` straight into
the SDK (no `mcp-bridge` needed). `connectAllMcp()` still uses `createMcpBridge` to
*list* tools for the prompt section and for `getMcpTools()`; tool calls go through the
SDK. On a bare-name collision, warn and skip, like pi.

### 3.4 Guardrails, terminate, onUpdate
- **Guardrails** (`toolCallGuardrails` in pi names): PreToolUse hook for matching
  tools → call `_onToolApprovalRequired(tool_use_id, piName, input)`, await the pending
  promise (keyed by `tool_use_id`, same maps as pi-agent.ts:451-506) → return
  `permissionDecision: "allow"` or `"deny"` with
  `Tool call rejected by user. Reason: …`. Unlike pi, abort rejects pending approvals
  (honour `signal`).
- **terminate**: PostToolUse hook; if every tool of the current batch has
  `terminate:true`, return `{ continue: false }` (pi semantics: agent-loop.js:305).
  The workflow interface tools and judge_agent rely on this.
- **onUpdate**: the handler runs in our process, so `onUpdate(partial)` directly emits
  `tool_execution_update{toolCallId, toolName, partialResult: partial}` to the current
  run's `onEvent`. Volatile sub-agents (`details.subagentEvent`) then stream into the UI
  unchanged.

### 3.5 Sub-agents & skills
- Volatile/persistent sub-agents keep otto's own tool implementation
  (sub-agent-pattern.ts) and go through `createOttoAgent` with the parent's runtime.
  Child files stay `<name>-<toolCallId>-main.jsonl` (routes/agents.ts:795-813 depends on it).
- Skills: render name + description + `SKILL.md` path into the prompt (what pi does);
  the agent reads them with Read. Validate paths exist, like pi (pi-agent.ts:417).

## 4. Session ops (P4)

| Method | Claude implementation |
|---|---|
| `createNewSession(key)` | throw if exists; open mirror file; no Claude session until first chat |
| `listSessions()` | keys of the map |
| `loadSession(path)` | open pi file into `"main"`. If it has a `claude_session` entry → `resume`. Else (a pi-native file) → new Claude session whose first turn is prefixed with `serializeConversation(convertToLlm(messages))` as context |
| `compactSession({key})` | summarise with a **one-shot `query()`** (no tools, same subscription env, pi's `COMPACTION_SYSTEM_PROMPT`); `sm.appendCompaction(summary, …, tokensBefore, …, true)`; close the live query and start a fresh Claude session seeded with the summary. Returns `{summary, tokensBefore}`. No pi-ai `completeSimple` (that would need an API key). |
| `getSessionStats()` | counters + token sums accumulated from `result.usage`/`modelUsage`, `total_cost_usd`; same shape as pi `SessionStats` |
| `getContextUsage()` | cached from `await q.getContextUsage()` after each result (method is sync in pi) |
| `getSystemPrompt()` | `fullSystemPrompt` |
| `getConfig()` | same shape; `hasApiKey:false` |

Claude-side auto-compaction (`compact_boundary`) is left on; it only affects the
Claude transcript. The mirror keeps the full history (that's what the UI shows).

## 5. Backend (P5)

- `types.ts:14` `SerializableAgentConfig.runtime?: "piagent" | "claudeagent"`
  (missing = piagent ⇒ no migration). Versioning picks it up automatically.
- `routes/agents.ts:37` validate the enum; for `claudeagent` reject non-`anthropic/` models.
- `agent-manager.ts`: single `buildAgent(agentId, config)` → `createOttoAgent`; skip the
  API-key env map for claude; in `updateAgent` (:203) and `restoreVersion` (:225) keep
  `runtime` from the stored doc like `playground` (runtime is immutable after creation —
  history files would mix formats otherwise).
- Clone (`routes/agents.ts:221-254`) copies config ⇒ runtime is inherited. OK.
- `workflow-manager.ts:87-110` `buildAgentsStorage`: if a node's agent is
  `claudeagent`, throw `Claude agents are not supported in workflows yet`.
- `workflow-manager.ts:15` / `pi-agent-utils.ts`: keep the `AgentSessionEvent` type —
  ClaudeAgent emits it.
- New `GET /agents/runtimes/claude/health` → spawns a short query, returns
  `{ok, apiKeySource, account}` (used by the choice page to show "logged in as …" /
  "run `claude login`").

## 6. Frontend (P6)

- `App.tsx:39`: `/projects/:projectId/create` → new `RuntimeChoicePage`;
  add `/projects/:projectId/create/:runtime` → `CreateAgentForm`. Existing links
  (AgentsListPage.tsx:258, :275) and Sidebar highlight (Sidebar.tsx:138) keep working.
- `RuntimeChoicePage.tsx/.css`: `page page-narrow` + `page-header` + `Breadcrumbs`
  (pattern of ProjectHomePage.tsx:97-168); two `card card-interactive` tiles with
  `icon-tile` + `ChevronRight` (ui.css:522-634), prefixed `.rt-*` rules.
  - **Pi agent** — "Any provider (Anthropic, OpenAI, DeepSeek, OpenRouter…), API keys."
  - **Claude agent** — "Runs on your Claude subscription via Claude Code. Anthropic
    models only. Personal use." + health badge from `/runtimes/claude/health`.
  - Use `useProject` from the untracked `hooks/useNames.ts`.
- `CreateAgentForm.tsx`: read `:runtime`, redirect to the choice page if invalid,
  runtime-dependent subtitle (:40), back link → choice page.
- `AgentFormContent.tsx`: prop `runtime`, add to `AgentFormData` and to the body
  (:226); **keep `initialData.runtime` on edit** (the PUT replaces the whole config).
  For claude: model list = `MODELS_BY_RUNTIME.claudeagent` (anthropic only),
  built-in tool chips add `grep`, `find`; everything else unchanged.
- `models.ts`: `MODELS_BY_RUNTIME = { piagent: MODELS, claudeagent: [anthropic ids] }`.
- `WorkflowPage.tsx:724` create-agent modal: piagent only (v1).
- Runtime badge: AgentsListPage.tsx:330 next to the model, ChatPage details panel.

## 7. Dependencies (P0)

- `npm i @anthropic-ai/claude-agent-sdk@0.3.334` (pinned, root package.json; the
  backend resolves agents/ deps from the root node_modules).
- Peer deps: `zod ^4`, `@anthropic-ai/sdk >=0.93`, `@modelcontextprotocol/sdk ^1.29`.
  - `@anthropic-ai/sdk` 0.40.1 is imported nowhere in TS → bump it.
  - `zod` 3.25 is used only by examples/coding_team/scrum-tool.ts and
    mcp/servers/task-manager; MCP SDK accepts `^3.25 || ^4` → bump to zod 4 and fix
    those two if needed. Avoid `--legacy-peer-deps`.
- Pin `@mariozechner/pi-*` (currently `"latest"`) to `0.70.6` — ClaudeAgent now depends
  on pi's `SessionManager` and type shapes; an upstream bump must be deliberate.
- The SDK ships its own binary (`claudeCodeVersion 2.1.334`); the global
  `claude` 2.1.310 is only used for `claude login`.

## 8. Risks

| Risk | Mitigation |
|---|---|
| Pro limits (5 h window + weekly) hit fast with sub-agents | surface `rate_limit_event` as UI error with reset time; recommend Haiku for sub-agents |
| ~400 MB per live process; one per agent × session key | idle close (§2.1); one live session per agent by default |
| First-token latency (process spawn + MCP init) | long-lived streaming query; optional `startup()` pre-warm on agent activation |
| toolCallId correlation for in-process tools (§3.2) | spike; FIFO fallback |
| Raw JSON Schema MCP server accepted as `type:"sdk"` (§3.1) | spike; zod fallback |
| pi's `SessionManager` defers writes until first assistant message | fine — same behaviour as today |
| Subscription vs API key mix-up | env scrub + `apiKeySource` assert (§0) |
| Existing bugs found during exploration (not fixed here): tools return `isError:true` instead of throwing (pi-agent.ts:189,334,344; sub-agent-pattern.ts) so errors look like success; `mcpConnectionTimeout` unused (mcp-bridge.ts:26); `/stats` ignores session key; SessionStatsPanel expects `contextUsage:{used,total}` but pi returns `{tokens,contextWindow,percent}`; DashboardsPage.tsx (uncommitted) still calls removed `useNavigate` | track separately |
