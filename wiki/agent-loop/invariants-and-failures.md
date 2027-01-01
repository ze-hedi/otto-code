---
title: Invariants, failures and precedence
sources:
  - agent_loop/agent.ts
  - agent_loop/utils/storage.ts
  - agent_loop/utils/load.ts
  - agent_loop/utils/runtime.ts
  - agent_loop/utils/errors.ts
  - agent_loop/utils/compaction.ts
  - agent_loop/utils/configs.ts
  - agent_loop/utils/guardrails.ts
  - agent_loop/utils/tools.ts
  - agent_loop/utils/messages.ts
  - agent_loop/utils/postgres.ts
  - agent_loop/utils/stats.ts
  - agent_loop/patterns/subagents.ts
  - agent_loop/patterns/workflow.ts
last_commit: fb79230
---

# Invariants, failures and precedence

**Summary:** Three invariants in `agent_loop/` hold everything else together: a session is an append-only `parent_id` chain in an exclusive (`wx`) file, the branch tip is the last row in file order, and every recorded `tool_call` gets exactly one reply. This page lists those invariants, the failure paths that follow from them (what is thrown versus what becomes an event), and the exact precedence rules used when a session is resumed.
**Main code:** `agent_loop/utils/storage.ts`, `agent_loop/utils/load.ts`, `agent_loop/utils/runtime.ts`, `agent_loop/agent.ts`, `agent_loop/utils/errors.ts`, `agent_loop/utils/compaction.ts`, `agent_loop/utils/configs.ts`
**Parent:** [Agent loop](entry.md)
**Related:** [Core loop](core-loop.md), [Sessions and storage](sessions-and-storage.md), [Compaction and stats](compaction-and-stats.md), [Providers](providers.md), [Patterns](patterns.md)

## Purpose

Most of `agent_loop/` is read as a happy path. This page records what a modification must not break and what a caller actually receives when something fails.

## Invariants

**Session files.** `SessionLog` has exactly two construction paths: resume, or create-with-`writeFileSync(..., { flag: "wx", mode: 0o600 })`. There is no truncate path, so a new `Agent` on an existing path throws `EEXIST` from the constructor. For DB sessions, `fromSeq` must equal the number of rows already stored; the in-memory store in `agent_loop/tests/db-storage.test.ts` asserts exactly that on every append.

**Node chain and tip.** `append()` assigns a fresh UUID and sets `parent_id` to the previously appended node, so the log is one chain unless a rollback intervenes. Parent ids must appear earlier in the file — a dangling or duplicate id throws on load, and that rule is what makes "take the last row and walk parents" always reach the root. The resumed tip is the **last row in file/entry order**, not the last node reachable from the root. `settings` rows live deliberately outside the tree (no `node_id`/`parent_id`) and the last one wins on resume.

**Rollback never deletes.** `checkpoint()` returns a closure that restores `parent` and the `callNodes` map and appends a marker node (`aborted`, `failed`, `standalone`). If nothing was appended since the checkpoint, no marker is written. Abandoned nodes stay in the file; because the marker becomes the last row, a later resume never walks the abandoned branch. The marker itself is a no-op during replay. A rollback is flushed lazily — only the next `flush()`, `flushed()` or `closeSession()` writes it.

**One reply per tool call.** `nativeHistory` throws on an unmatched result, on a non-result message while calls are pending, and on unresolved calls at the end. The live side keeps the rule by construction: results are logged in request order, `signal?.throwIfAborted()` fires before any result is logged, and calls skipped after a `terminate` still get a `tool_result` with `status: "skipped"`.

**Round boundaries.** `recordStream` writes a synthetic empty text node when the provider returns neither text nor usage before `finish`, so each round has at least one node. Consecutive `text`/`thinking` events are merged into one node by the pending buffer.

**Sub-agent isolation.** Legacy `subagent_call` nodes are validated and then ignored during replay, so child text never enters the parent transcript. New child runs write their own `sub-agents/<tool_call_node_id>.jsonl` file (or their own DB table pair). `subagentStorage` returns `undefined` when the tool call has no node (direct `executeTool` calls), which silently downgrades the child to memory-only.

**Order inside a tool call.** `invokeTool` runs: abort check → unknown tool / argument parsing / schema validation → `guardrails.allowExecution` → `tool.execute` → `guardrails.allowContext`. `allowExecution` runs before the tool and is not applied to refusals; `allowContext` applies to error results too. Nothing `tool.execute` throws escapes.

**Termination.** Termination is evaluated only after a batch fully resolves, and only for `status === "executed"`. A `terminate` tool therefore cannot stop its siblings in the same parallel batch, a blocked or failed terminal tool does not end the run, and a terminated round skips both compaction and the next model request.

**Concurrency.** One recorded stream per `Agent` (`"Finish the current stream before starting another stored turn"`); one active run per stored session (`"Finish the current stored run first"`), but memory-only agents may run concurrently; `chat` and `compact` are mutually exclusive, `execute` is not; a second continuation throws `"Missing tool continuation"`; `executeBatch` refuses a mixed parallel/sequential batch and drains every started tool with `Promise.allSettled`.

## Failure paths

### Provider errors and retries

`ProviderError` carries `code` (`timeout`, `connection`, `rate_limit`, `authentication`, `server`, `request`, `stream`), an optional `status`, and `retryAfterMs` read from `retry-after-ms` or `retry-after`. Only `rate_limit`, `server`, `timeout` and `connection` are retried. `providerStream` wraps *any* thrown value in a `ProviderError` first.

Retry facts: `maxRetries` defaults to `3` **in `Agent` only** and means retries, not attempts; SDK retries are always disabled (`maxRetries: 0`) so every attempt is visible; a retry is abandoned once any event has been yielded (`started`); backoff is `2**(attempt-1) * (0.8 + random*0.4)`, overridden by `retryAfterMs`, and capped at 60 s in both cases; waiting is abort-aware, so an abort during the sleep rejects with `signal.reason` and escapes the loop. `retry` events reach listeners but are never written to the session log.

### Abort

`beginRun` builds `AbortSignal.any([controller.signal, callerSignal])`. `run.fail(error)` is the single funnel: it rolls back and returns `signal.aborted ? signal.reason : error`, so **the caller receives the abort reason**, not the wrapped error — by default a `DOMException` named `AbortError`, or whatever the caller passed. A reason named `TimeoutError` is deliberately treated as an error (marker `failed`, `agent_end` carries `code: "timeout"`). Abort reaches guardrails (`check` throws `signal.reason` before and after asking the user), coding tools, and the SDK request.

### Listener throws

Every `emit` is awaited and checks the signal, so a listener exception fails the run. The two terminal emits (`turn_end`, `agent_end`) are best-effort so a throwing listener cannot hide the original error, and the caller still sees both events. A throw inside the `tool_execution_update`/`tool_execution_complete` chain is re-thrown from a `finally`, which means it replaces any error the batch itself would have thrown.

### Compaction

`Compactor.compact` wraps summarizer failures in `SummaryError`, including an empty summary; the built-in summarizer requires a `stop`/`end_turn` finish reason. Automatic compaction (only inside `chat()`) swallows `SummaryError` and emits `compaction_error`, then continues; manual `compact()` throws it to the caller. `execute()`/`run()`/`stream()` never auto-compact and never emit `compaction_error`.

### Validation

All validation is a synchronous throw from a constructor, before any event exists. Order in the `Agent` constructor: `contextWindow` → `Compactor` (`keepRecentTokens`, `reserveTokens`, threshold) → `maxRetries`/model (format, provider, API key, generation settings) → sub-agent config → skill loading → `SessionLog` (storage settings, `EEXIST`). `validateGenerationSettings` is per-provider: unknown keys are rejected, DeepSeek `topP > 0`, `topLogprobs` requires `logprobs` and ≤ 20, Anthropic `budgetTokens ≥ 1024` and rejected for DeepSeek. Anthropic additionally throws `Anthropic requires maxTokens` and `thinking budgetTokens must be less than maxTokens`.

### MCP

`connectMcpServer` closes the client and rethrows on failure; `createMcpTools` closes every bridge already opened, so a partially connected set is never returned. Tool-call failures afterwards are ordinary tool failures (`Tool error: [...]`). Calling a tool after `close()` throws `MCP server <name> is closed`.

### Storage writes

A disk `appendFileSync` failure throws out of `flush()`, which is called from `completeTurn()` inside the stream, so it propagates to the caller and the run is rolled back; the first failure is remembered. DB writes are queued and the **first** failure is kept while later writes are skipped; it surfaces as `Session storage write failed` with a `cause` from the next `flush()` or from `flushed()`.

### What the caller receives

| Situation | Events | Thrown to caller |
|---|---|---|
| Provider error after retries exhausted | `turn_end` + `agent_end`, `reason: "error"`, `error: {code, status}` | the `ProviderError` |
| Abort | `turn_end` + `agent_end`, `reason: "aborted"`, no `error` field | `signal.reason` |
| Timeout (`name === "TimeoutError"`) | `reason: "error"`, `error: {code: "timeout"}` | the failure |
| Any other failure (listener throw, missing finish reason, write failure) | `reason: "error"`, `error: {code: "runtime"}` | the original error |
| Tool throws, guardrail refuses | `tool_result` with `status: "error"` / `"blocked"` | nothing |
| Auto-compaction summarizer fails | `compaction_error` | nothing |
| Validation, `EEXIST`, write failure at construction | — | synchronous throw |

## Configuration precedence

On resume, per setting: `LoadOptions` → the last `settings` row → the session header.

| Setting | Default | On resume |
|---|---|---|
| `model` | required | session only — `LoadOptions` has no `model` field |
| `generation` | provider defaults | `settings` row, else header; a row present with `generation: undefined` is authoritative, so an effort from the header is **not** resurrected after switching to Anthropic |
| `systemPrompt` | `""` | always the stored assembled prompt; `options` cannot set it |
| `maxTokens` | `undefined` | `options.maxTokens ?? header.max_tokens` (Anthropic throws when absent) |
| `contextWindow` | `undefined` | `options.contextWindow ?? settings row ?? header` |
| `compaction` | reserve 16384, keep 20000, threshold = window − reserve | per-key merge, options win |
| `maxRetries` | `3` | `options ?? header` |
| `timeoutMs` | `undefined` | `options ?? header` |
| `tools`, `subagents`, `guardrails`, `skills`, `fileLocks` | empty | **not persisted** — the caller must re-supply them |

`setModel(model, contextWindow?)` applies `contextWindow` immediately (rebuilding the `Compactor`) and defers `model`/`generation` to the next request through `pending`; `setMaxTokens` defers its value the same way, with `0` stored as `undefined` (no limit). `setEffort` throws for Anthropic because `reasoningEffort` is not an Anthropic generation key. A compaction header containing a `summarizer` function loses it on resume, because the header is JSON-serialised.

## State ownership

| Owner | State | Survives resume |
|---|---|---|
| `Agent` | `contextWindow`, `compactor`, `compaction`, `maxRetries`, `systemPrompt`, `tools` map, `fileLocks`, `pending`, `streaming`, `log` | only what `parseSession` re-derives; `pending`, `streaming`, the tool map and `fileLocks` start fresh |
| `SessionLog` | `parent` (tip), `entries`, `pending` text, `callNodes`, `seq`, write queue, `failure` | `parent`, `newline`, `seq`; the rest start empty, `failure` unset |
| `AgentRuntime` | `metrics`, `summary`, `history`, `messages`, `chatting`, `active`, `closed`, `calls` | metrics, summary, history and messages are restored; the rest start fresh |
| `SessionMetrics` | counters, usage, trailing window | rebuilt by replaying the restored branch |
| `UserApprovalStrategy` | "always allow" lists | not restored — resuming resets them |
| `patterns/subagents.ts` | nothing durable; the shared `FileLocks` reference it was given | n/a |
| `Compactor` | threshold, keep, reserve | re-created from restored settings |

## Edge cases and unusual behaviour

- `setModel` is not atomic: the `settings` row and `pending` are written before the `Compactor` is rebuilt, which can throw, leaving a new `contextWindow` with a stale `threshold`.
- A resumed session whose stored system prompt is empty never sets the provider's `assembled` flag, so the provider appends the tool list to an empty prompt at request time.
- `toolReply` treats `skipped` as a failure: skipped calls are sent as blocked with `Tool error: ["Skipped because a previous tool ended the run."]`.
- `executeBatch` rethrows only the **first** rejection in call order.
- A guardrail strategy that throws a non-abort error *after* the tool ran loses the result: no `tool_result` node is written.
- The lock table is per `Agent` unless the caller passes `AgentSettings.fileLocks`: without it, an agent's own `write`/`edit` claim into a private table and only its sub-agents are protected from each other. The TUI does share one table across its agents.
- `claim()` throws inside the tool and becomes a tool error the model sees; `write` claims the lock before creating the parent directory and keeps the claim even if the write fails.
- `setMaxTokens(0)` throws on an `anthropic/*` model, because a change is validated by building the provider API straight away and Anthropic requires a limit; nothing is recorded in that case.
- A `settings` row written by `setModel` without a context window carries no `contextWindow`, so a later resume takes the header's original value.
- `subagentAssembledSystemPrompt` in `patterns/subagents.ts` has no caller in the repository.
- Sub-agent `tool_execution_complete` events are emitted only for parallel batches (`batch.length > 1`); in a parallel batch a `terminate` tool cannot stop its siblings, while a sequential sequence makes each tool its own barrier.
- `readDbSession` drops `parentSessionId` / `toolCallNodeId`, so a resumed sub-agent DB session would write to the parent tables; nothing in `agent_loop/` reads sub-agent sessions today.
- Workflow agents inherit `...settings` verbatim, so two parallel agents configured with the same `storagePath` would collide on the `wx` create.
- In `patterns/subagents.ts` locks are released before the child session is closed and flushed, so a sibling can claim a file while the finished child's log is still being written.

## Relevant tests

- `agent_loop/tests/storage.test.ts` — header shape, 16-node chain, `EEXIST`, resume of the last branch, `Tool result withheld.` replay, `/active session/`, dangling `parent_id`.
- `agent_loop/tests/errors.test.ts` — retry tuples, abort during backoff, tool-error messages, withheld results, rollback of partial history.
- `agent_loop/tests/loop.test.ts` — parallel trace ordering, 15-event order, `terminate` skipping, abort with a custom reason.
- `agent_loop/tests/compaction.test.ts` — threshold math, incremental checkpoints, `SummaryError` → `compaction_error`, abort during manual compaction.
- `agent_loop/tests/db-storage.test.ts` — `fromSeq` ordering, `flushed()` rejection.
- `agent_loop/tests/switch-model.test.ts` — `settings` rows, resumed model, capacity.
- `agent_loop/tests/subagents.test.ts` — child session files, guardrails, error/abort children.
- `agent_loop/tests/approval.test.ts`, `agent_loop/tests/bash-rules.test.ts` — guardrail and bash-rule decisions.

Not covered: the empty-prompt resume case, a failing `setModel`, workflow agents sharing a `storagePath`, `subagentAssembledSystemPrompt`.

## Where to make changes

- **New persisted setting:** add it to the header literal in `agent_loop/utils/storage.ts`, to the precedence chain in `agent_loop/utils/load.ts`, and to `LoadOptions` if callers may override it.
- **New node type:** extend `NodeData` in `storage.ts`, add a case in `load.ts` `replay`, and re-check `nativeHistory` pairing. Unknown node types throw `Unknown session node type`.
- **Tool execution order:** keep the one-reply rule, including the `skipTool` and terminate paths.
- **`setModel`:** make the `settings` row, `pending` and `Compactor` rebuild consistent to close the current window.
- **Resume:** remember that tools, guardrails and skills are never restored; `tui/src/cli.tsx` is the reference caller that re-supplies them.

## Open questions

- Whether `readDbSession` dropping `parentSessionId` is intentional (sub-agent sessions are never resumed) or an oversight.
- Whether workflow agents are meant to carry storage settings at all.
- The intended behaviour of an empty stored system prompt on resume.

See [Testing](../testing.md) for how to run the suite.
