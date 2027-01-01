---
title: Sessions and storage
sources:
  - agent_loop/utils/storage.ts
  - agent_loop/utils/postgres.ts
  - agent_loop/utils/load.ts
  - agent_loop/utils/configs.ts
  - agent_loop/run_db.ts
last_commit: fb79230
---

# Sessions and storage

**Summary:** A session is an append-only node tree written as JSONL or to Postgres, where each entry points at its predecessor with `parent_id`. The same log feeds resume: history, metrics and the message list are rebuilt from it.
**Main code:** `agent_loop/utils/storage.ts`, `agent_loop/utils/postgres.ts`, `agent_loop/utils/load.ts`, `agent_loop/utils/configs.ts`, `agent_loop/run_db.ts`
**Parent:** [Agent loop](entry.md)
**Related:** [Agent loop](entry.md), [Core loop](core-loop.md), [Compaction and stats](compaction-and-stats.md), [Configuration](../configuration.md)

## Purpose

A session is persisted as an append-only **node tree written as JSONL**, either to one file per session or to Postgres. Each entry carries a `node_id` and points at its predecessor with `parent_id`, so the newest node is the branch tip. The same data feeds resume: the loop rebuilds history, metrics and the message list from the log instead of keeping them only in memory.

## How it works

### Storage modes

`Storage` has three values, and `AgentSettings` is a union keyed on it:

- `Storage.None` (the default) — nothing is recorded, no `SessionLog` is created.
- `Storage.Disk` — requires `storagePath`; the path is resolved to an absolute path.
- `Storage.Db` — requires `store` (a `SessionStore`, e.g. `PostgresStore`) and `sessionId`, and optionally `parentSessionId` + `toolCallNodeId` to mark a sub-agent session.

A new session writes two lines first: a `session` header (`model`, `system_prompt`, `agent_id`, `agent_version`, `max_tokens`, `maxRetries`, `timeoutMs`, `generation`, `contextWindow`, `compaction`, `effort`) and a `root` node. Fresh disk sessions keep these records and any settings changes in memory until the first user message. That message and the buffered records are written together before inference starts. Exclusive creation (`flag: "wx"`) rejects an existing path at that point. Resumed sessions append to the existing file.

### Entry kinds

| `type` | Content |
|---|---|
| `message` | a user message (with an optional `standalone` flag) or an assistant message |
| `thinking` | a buffered reasoning block |
| `tool_call` | `tool_name`, `tool_call_id`, parsed `arguments` |
| `tool_result` | `tool_name`, `tool_call_id`, `status` (`executed`/`blocked`/`error`/`skipped`), `result`, `reason` |
| `usage` | one `TokenUsage` record |
| `compaction` | `summary`, token counts, `summaryUsage`, and the native `history` at that point |
| `settings` | model, generation and context window after a change; written outside the tree so "latest row wins" |
| `aborted` / `failed` / `standalone` | rollback markers with no payload |

Text and thinking deltas are buffered in memory and only become nodes when the run type changes or the log flushes. `provider_event` stream events are dropped. The log flushes at the end of every model turn, right after a compaction checkpoint, when settings change, and on `flush()` / `closeSession()`.

### Checkpoint and rollback

`checkpoint()` returns a callback that rewinds the writer: the tip pointer goes back to where it was and a marker node (`aborted`, `failed` or `standalone`) is appended. Nothing is rewritten, so an interrupted attempt stays in the file as a branch that resume never walks. `AgentRuntime.beginRun` takes a checkpoint for every run and uses the callback on failure or abort.

### Sub-agent sessions

`SessionLog.subagentStorage(toolCallId)` derives a child session from the parent tool-call node: on disk `<session dir>/sub-agents/<toolCallNodeId>.jsonl`, in the database a separate session row keyed by the same id with `parentSessionId`. When the parent call was never recorded (a direct `executeTool`), it returns `undefined` and the child runs with `Storage.None`.

### Postgres storage

`PostgresStore.connect(connectionStringOrPoolConfig)` runs the schema DDL and returns a `SessionStore`. Four tables: `agent_sessions` / `agent_session_entries` for parent sessions and `agent_subagent_sessions` / `agent_subagent_entries` for sub-agents; entries are `jsonb` rows keyed by `(session_id, seq)`. Batches are inserted with `ON CONFLICT DO NOTHING`, so a retried batch is harmless, and each append bumps `updated_at`. Writes are queued in the background rather than blocking; the first failure is remembered and surfaces on the next `flush()` or `flushed()` as `Session storage write failed`.

### Resume

`readSession(path, options)` and `readDbSession(store, sessionId, options)` both delegate to `parseSession`:

1. Split off the header and root; lift `settings` rows out of the node set.
2. Validate strictly: header fields, a root with `parent_id: null`, unique node ids whose parents exist, and legacy `subagent_call` nodes that match their tool call.
3. Pick the tip as the last node in file order and walk `parent_id` back to build the branch, then reverse it. If the last node is a rollback marker, its parent — the last completed exchange — is what the branch starts from.
4. Rebuild `AgentSettings`: caller options win over the latest `settings` row, which wins over the header. `tools`, `subagents`, `guardrails`, `fileLocks` and `compaction.summarizer` are functions or live objects, so they can never be stored and must be supplied again by the caller; `fileLocks` is part of `LoadOptions` for that reason.
5. Replay the branch into a `ChatExchange` and `SessionMetrics`, so the numbers a resumed session reports are identical to the live ones.
6. If the branch contains a compaction checkpoint, its saved `history` is converted to the current model's format and prepended to the replayed suffix.

Because the agent is built with a resume point, the system prompt is taken verbatim from the header instead of being re-assembled — newly added skills or tools do not appear in it. The file is only appended to, never rewritten.

## Key code

- `agent_loop/utils/storage.ts` — `Storage`, `SessionInfo`, `SessionStore`, `NodeData`, `ResumePoint`, `SessionLog` (`user`, `event`, `toolResult`, `compact`, `settings`, `checkpoint`, `flush`, `flushed`, `subagentStorage`).
- `agent_loop/utils/postgres.ts` — `SCHEMA` and `PostgresStore`.
- `agent_loop/utils/load.ts` — `readSession`, `readDbSession`, `parseSession`, `replay`, `nativeHistory`.
- `agent_loop/utils/configs.ts` — `AgentSettings`, `RequestSettings`, `ModelConfig`, `validateModelConfig`.
- `agent_loop/run_db.ts` — the Postgres demo: `DATABASE_URL` (default `postgres://postgres@localhost:5432/otto_agents`), resume by id, `runtime.chat(message, terminalHandler())`.

## Data & config

| Field | Required | Default | Notes |
|---|---|---|---|
| `storage` | no | `Storage.None` | Selects the union arm |
| `storagePath` | Disk only | — | Resolved to an absolute path |
| `store`, `sessionId` | Db only | — | `sessionId` must not be blank |
| `parentSessionId`, `toolCallNodeId` | no | — | Mark a sub-agent session |
| `model` | yes | — | Must be `provider/model` |
| `systemPrompt` | no | `""` | On resume the recorded prompt wins |
| `maxTokens` | no | provider default | Positive integer if given |
| `contextWindow` | no | unset | Positive integer; enables the meter and auto compaction |
| `maxRetries` | no | `3` | Non-negative integer |
| `timeoutMs` | no | unset | Positive 32-bit integer |
| `compaction` | no | `{}` | See [Compaction and stats](compaction-and-stats.md) |
| `skills`, `subagents`, `tools`, `guardrails` | no | empty | `guardrails` is validated by the strategies themselves |
| `fileLocks` | no | private table, owner `main` | `{ locks, owner }` shared by several agents; carried through `LoadOptions` on resume |
| `agentId`, `agentVersion` | no | — | Recorded in the session header only |

`generation` accepts `temperature`, `topP`, `topK`, `frequencyPenalty`, `presencePenalty`, `repetitionPenalty`, `minP`, `topA`, `seed`, `stop`, `logprobs`, `topLogprobs`, `logitBias`, `reasoningEffort` and `thinking`; each provider rejects the keys it does not support.

## Gotchas

- A session truncated in the middle of a tool round is **rejected** at load time ("Session ends with unresolved tool calls", "Unmatched tool result") rather than partially restored.
- Only the first compaction checkpoint on the branch is used when rebuilding history.
- `checkpoint()` writes no marker when the run produced no nodes at all.
- `settings` rows sit outside the node tree on purpose, so a model change survives regardless of which branch is restored.
- Legacy `subagent_call` nodes are still accepted and rendered, but `replay` skips them, so their embedded events never enter history or stats.
- `maxTokens` is **not** written to the `settings` row, so an output-limit change made during a session is restored from the session header on resume unless the caller passes `options.maxTokens`.
- A `setModel` call without a context window writes a `settings` row with no `contextWindow`, so a later resume falls back to the header's original window.
- `readSubagentSession` exists on the `SessionStore` interface and in `PostgresStore`, but nothing in `agent_loop/` or the TUI calls it (unknown whether it is reserved or dead).

## Failure paths

A new `Agent` on an existing session path throws `EEXIST` from the `SessionLog` constructor. A disk write failure throws out of `flush()` inside the turn and rolls the run back; a DB write failure is remembered and surfaces as `Session storage write failed` from `flushed()`. A dangling or duplicate `parent_id`, an unmatched tool result, or unresolved tool calls make `readSession` throw. Details: [Invariants, failures and precedence](invariants-and-failures.md).

## Relevant tests

- `agent_loop/tests/storage.test.ts` — header shape, 16-node chain, `EEXIST`, resume of the last branch, withheld-result replay, dangling `parent_id`.
- `agent_loop/tests/db-storage.test.ts` — `fromSeq` ordering, resume, `flushed()` rejection (with an in-memory store, not Postgres).
- `tui/tests/session.test.ts` — transcript reload from a session file, including the rollback marker.
- `agent_loop/tests/subagents.test.ts` — child session files under `sub-agents/`.

## Where to make changes

| Task | Files and symbols |
|---|---|
| Add a persisted setting | header literal in `agent_loop/utils/storage.ts`, precedence chain in `agent_loop/utils/load.ts`, and `LoadOptions` if callers may override it |
| Add a node type | `NodeData` in `storage.ts` and `replay` in `load.ts`; unknown types throw |
| Change the DB layout | `agent_loop/utils/postgres.ts` (DDL, `fromSeq`) and both table pairs |
| Change resume behaviour | `parseSession`, `nativeHistory` in `agent_loop/utils/load.ts` |
