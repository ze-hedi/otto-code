---
title: Core loop
sources:
  - agent_loop/agent.ts
  - agent_loop/utils/runtime.ts
  - agent_loop/utils/events.ts
  - agent_loop/utils/errors.ts
  - agent_loop/utils/messages.ts
  - agent_loop/utils/history.ts
last_commit: fb79230
---

# Core loop

**Summary:** `Agent` makes one streaming provider request and runs the tools it asked for; `AgentRuntime` owns everything that spans rounds — history, summary, message snapshot, metrics and abort controllers. Everything a UI sees arrives as an `AgentEvent`.
**Main code:** `agent_loop/agent.ts`, `agent_loop/utils/runtime.ts`, `agent_loop/utils/events.ts`, `agent_loop/utils/errors.ts`, `agent_loop/utils/messages.ts`, `agent_loop/utils/history.ts`
**Parent:** [Agent loop](entry.md)
**Related:** [Agent loop](entry.md), [Providers](providers.md), [Sessions and storage](sessions-and-storage.md), [Compaction and stats](compaction-and-stats.md)

## Purpose

`Agent` (`agent_loop/agent.ts`) makes exactly one streaming provider request per call, retries it, and runs the tool calls it asked for. `AgentRuntime` (`agent_loop/utils/runtime.ts`) owns everything that spans rounds: provider history, the summary, the provider-neutral message snapshot, session metrics and the active abort controllers. Everything a UI sees arrives as an `AgentEvent` on a single callback.

## How it works

1. `runtime.chat(message, onEvent, signal)` forks the metrics, builds a `Conversation` (`{ history, summary }`) and a `ChatExchange`, then calls `dispatch`.
2. `dispatch` calls `beginRun(signal)`, which creates an internal `AbortController`, combines it with the caller's signal through `AbortSignal.any`, and takes a session-log checkpoint (`agent.checkpoint()`).
3. `rounds()` emits `agent_start`, then calls `agent.stream(...)`. `Agent.stream` applies any pending model switch, wraps the adapter call in the retry wrapper, and records the stream to the session log.
4. Each round emits `turn_start` and consumes the stream. `text`, `thinking`, `provider_event`, `retry` and `tool_call` events are forwarded; `usage` and `finish` are captured locally.
5. When the finish reason is not `tool_calls` or `tool_use`, the runtime compacts if needed, emits `turn_end`, `finish` and `agent_end`, and returns.
6. Otherwise the collected tool calls are split into batches. `executionMode: "parallel"` tools share a batch; every other tool is a barrier of its own.
7. For each batch: emit `tool_execution_start` per call, run the batch through `executeBatch` (validation, guardrails, execution, context check), then emit a `tool_result` per call.
8. A successfully executed tool with `terminate: true` ends the run (`tool_termination`). The remaining calls of the run are answered with `skipTool` replies, because providers need one reply per requested call, and no further request is made.
9. Otherwise `agent.continueWithTools(...)` starts the next round, compaction runs after the tool results, and the loop repeats.
10. On success `chat()` publishes the exchange: messages are appended, and `history`, `summary` and `metrics` are replaced. On failure nothing is published and the session log is rewound.

```text
runtime.chat() in utils/runtime.ts
  -> dispatch() -> beginRun() (abort controller + log checkpoint)
  -> rounds()
       -> agent.stream()  (agent.ts)  -> provider adapter
       -> batches() -> agent.executeBatch() -> invokeTool()
            -> guardrails.allowExecution -> tool.execute -> guardrails.allowContext
       -> agent.continueWithTools()  -> next round
  -> commit messages/history/summary/metrics
```

## Key code

- `agent_loop/agent.ts`
  - `Agent` — constructor validates `contextWindow`, builds the `Compactor`, the summarizer, the `Guardrails`, the model adapter, the sub-agent tools and the assembled system prompt.
  - `Agent.stream` / `Agent.continueWithTools` — the two streaming entry points.
  - `Agent.setModel` / `setEffort` / `setMaxTokens` — defer the switch to the next request; `setModel` also rebuilds the `Compactor` immediately when a `contextWindow` is passed. `getModel()` reports model, effort, context window and output limit.
  - `Agent.maxTokens` / `setMaxTokens` — the output limit; `setMaxTokens(0)` removes it so the provider default applies, which `anthropic/*` models reject with `Anthropic requires maxTokens`.
  - `Agent.executeBatch` / `invokeTool` — validate arguments, call guardrails, execute, and decide whether the result may enter the model's context.
  - `Agent.compact` — delegate to the `Compactor` and write a compaction checkpoint.
- `agent_loop/utils/runtime.ts`
  - `AgentRuntime` — `chat`, `execute` (stateless one-shot), `compact`, `abort`, `getMessages`, `getContextUsage`, `getContextWindow`, `getSessionStats`, `getModel`, `setModel`, `setEffort`, `setMaxTokens`, `closeSession`, `flush`, `flushed`.
  - `AgentRuntime.loadSession` / `loadDbSession` — rebuild a runtime from a saved session.
  - `AgentRuntime.rounds` / `batches` / `collect` — the loop itself.
- `agent_loop/utils/messages.ts` — `ChatExchange` builds the provider-neutral `AgentMessage` list from events; `toolReply` decides what the model sees for each tool outcome (refusal text, "Tool result withheld.", error text, or JSON content).
- `agent_loop/utils/history.ts` — `convertHistory` rewrites the native history when the provider changes (Anthropic ↔ OpenAI, and reasoning-block stripping).
- `agent_loop/utils/errors.ts` — `ProviderError` classifies failures and extracts a server `retry-after`.
- `agent_loop/utils/events.ts` — two ready-made consumers: `terminalHandler()` (console) and `handleEventWithClient(event, send)` (SSE payloads). The TUI renders in its own code instead.

## Data & config

| Setting | Default | Where | Effect |
|---|---|---|---|
| `maxRetries` | `3` | `agent_loop/agent.ts` | Retries per provider request; total attempts = 1 + `maxRetries` |
| `timeoutMs` | unset | `agent_loop/utils/configs.ts` | Per-attempt SDK timeout; no default from `agent_loop` |
| `contextWindow` | unset | `agent_loop/agent.ts` | Positive integer; drives the context meter and the compaction threshold |
| `maxTokens` | unset | `agent_loop/agent.ts` | Output token limit; unset means the provider default. Changeable at runtime with `setMaxTokens`, `0` meaning "no limit" |
| `generation` | unset | adapters | Sampling and reasoning settings, validated per provider |
| `storage` | `Storage.None` | `agent_loop/agent.ts` | Enables the session log; when set, only one run may be active at a time |

## Gotchas

- Retries only happen while no event has been yielded from the request. Once any output has streamed, a failure is surfaced rather than replayed.
- Retry backoff is exponential with ±20 % jitter, capped at 60 s, and a server `retry-after` / `retry-after-ms` header overrides it. `retry` events are forwarded to listeners but never written to the session log.
- A model, effort or `maxTokens` change applies at the next user message, so a running turn keeps its provider and limit. `contextWindow` is the exception: it changes immediately.
- `setMaxTokens` rejects a negative or non-integer value. Because a change is validated by building the provider API straight away, `setMaxTokens(0)` throws synchronously on an `anthropic/*` model and records nothing.
- `setModel` and `setEffort` carry the current `maxTokens` with them, so a chained change does not lose a pending limit.
- `chat` and `compact` are single-flight ("Wait for the current chat to finish"); `execute` is not. When storage is enabled, a second concurrent run is refused outright.
- A `terminate: true` tool only ends the run when it *succeeds* — a blocked or failed call leaves the model free to recover.
- Tool arguments that fail to parse keep their raw string instead of crashing the run; the model then receives "Invalid tool arguments. Expected a JSON object.".
- A listener that throws aborts the run and rolls back the partial history, but a closing `turn_end` and `agent_end` are still attempted with the original error.
- Event order is fixed: `agent_start`, then per round `turn_start`, content and `tool_call` events, `tool_execution_start`, `tool_execution_update`*, `tool_result`, `turn_end`; and finally `finish` then `agent_end`.

## Failure paths

Provider failures become a `ProviderError` and are retried only while no event has been yielded; tool failures never propagate (they become a `tool_result` with `status: "error"`); a listener that throws aborts the run. On abort the caller receives `signal.reason`, not the wrapped error. The full table of what the caller receives, and the abort, retry and listener rules, are on [Invariants, failures and precedence](invariants-and-failures.md).

## Relevant tests

- `agent_loop/tests/loop.test.ts` — 15-event order, parallel batch trace, `terminate`, abort, `chat` vs `execute`.
- `agent_loop/tests/errors.test.ts` — retry tuples, per-attempt timeout, tool failure shapes, rollback on a throwing listener.
- `agent_loop/tests/switch-model.test.ts` — `setModel` / `setEffort` and the deferred switch.

## Where to make changes

| Task | Files and symbols |
|---|---|
| Change the round loop or event order | `agent_loop/utils/runtime.ts` `AgentRuntime.rounds`, `batches`, `collect`, `dispatch` |
| Change retry or error classification | `agent_loop/agent.ts` `providerStream`, `agent_loop/utils/errors.ts` `ProviderError`, `RETRYABLE_CODES` |
| Change what the model sees for a tool outcome | `agent_loop/utils/messages.ts` `toolReply`, `ChatExchange` |
| Change validation of settings | `agent_loop/utils/configs.ts` `validateModelConfig`, `validateGenerationSettings` |
| Change history conversion on a model switch | `agent_loop/utils/history.ts` `convertHistory` |
