# Verify — acceptance checks per phase

Always: `npm run typecheck` (root) and the backend/frontend typecheck pass.

## P0 — spike (`examples/claude-sdk-spike.ts`, run with `npx tsx`)
1. Init message shows `apiKeySource: "oauth"` with `ANTHROPIC_API_KEY` set in the
   parent env (proves the env scrub).
2. Two turns over one streaming-input `query()`; partial `text_delta`s arrive.
3. A custom tool defined with a **raw JSON Schema** is callable (else: zod fallback works).
4. PreToolUse sees `tool_use_id`; the in-process handler can be matched to it.
5. PostToolUse `{continue:false}` ends the turn right after the tool result.
6. `interrupt()` mid-turn yields an error result and the next turn on the same query works.
7. `resume: sessionId` in a new process remembers the previous turns.

## P1 — interface + factory
- No behaviour change: existing tests (`tests/test-pi-agent*.ts`) and a web chat with a
  pi agent behave as before. `grep -rn "new RawPiAgent" web_app agents` only hits
  `otto-agent.ts`.

## P2 — ClaudeAgent core (`tests/test-claude-agent.ts`)
- `chat("hi")` emits, in order: `agent_start`, `turn_start`, user `message_start/end`,
  assistant `message_start`, ≥1 `text_delta`, `message_end`, `turn_end`, `agent_end`.
- A Bash call produces `tool_execution_start/end` with `toolName: "bash"`.
- `.otto-sessions/<agentId>-main.jsonl` exists, starts with `{"type":"session","version":3`,
  contains user/assistant/toolResult `message` entries and a `claude_session` custom entry.
- `getMessages()` returns pi shapes that `transformMessages` (routes/agents.ts:1110) renders.
- A new `ClaudeAgent` with the same agentId resumes the conversation.
- `abort()` mid-turn still emits `agent_end`. A non-anthropic model throws in the constructor.

## P3 — tools
- A custom `ToolInput` (TypeBox params) is called and its result reaches the model.
- An MCP server from `mcpServers` works; its tool appears with the bare name in events.
- Guardrailed `bash`: `onToolApprovalRequired` fires; approve → runs; reject → model
  sees the rejection reason.
- A `terminate:true` tool ends the run after its result.
- A volatile sub-agent streams `tool_execution_update{details.subagentEvent}` and writes
  `<name>-<toolCallId>-main.jsonl`.

## P4 — sessions
- `createNewSession("chat-1")` + chat → separate file; `listSessions()` includes it.
- `loadSession(<claude-made file>)` resumes; `loadSession(<pi-made file>)` continues with context.
- `compactSession()` returns a summary, writes a `compaction` entry, next chat still knows the context.
- `getSessionStats()` returns non-zero tokens/cost in pi's shape.

## P5 — backend
- `POST /agents {runtime:"claudeagent", model:"openai/gpt-4o"}` → 400.
- `PUT /agents/:id` without `runtime` keeps the stored runtime.
- Compiling a workflow containing a claude agent → clear error.
- `GET /agents/runtimes/claude/health` → `{ok:true, apiKeySource:"oauth"}`.

## P6 — frontend
- "+ New Agent" → choice page → each card → form with the right subtitle and model list.
- `/projects/x/create/bogus` redirects to the choice page. Back link returns to it.
- Editing a claude agent and saving keeps `runtime: "claudeagent"`.

## P7 — end to end (web app)
Create a Claude agent → chat with streaming text + a tool call → guardrail approve and
reject → stop mid-run → new session → reload page mid-run (reconnect via `/events`) →
load an old session → `/compact` → stats panel → Observability page renders the
session → session title generated. Repeat a short chat with a pi agent (no regression).
