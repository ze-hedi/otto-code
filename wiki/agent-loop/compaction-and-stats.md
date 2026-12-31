---
title: Compaction and stats
sources:
  - agent_loop/utils/compaction.ts
  - agent_loop/utils/stats.ts
  - agent_loop/utils/runtime.ts
  - agent_loop/agent.ts
last_commit: 9c6b0e2
---

# Compaction and stats

**Summary:** Compaction replaces the older part of a long conversation with a summary written by a separate request and recorded as a checkpoint, so resume can rebuild the history. `SessionMetrics` turns the same event stream into the token, tool and context-window numbers the TUI shows.
**Main code:** `agent_loop/utils/compaction.ts`, `agent_loop/utils/stats.ts`, `agent_loop/utils/runtime.ts`, `agent_loop/agent.ts`
**Parent:** [Agent loop](entry.md)
**Related:** [Agent loop](entry.md), [Core loop](core-loop.md), [Sessions and storage](sessions-and-storage.md), [TUI](../tui.md)

## Purpose

Long conversations do not fit in a model's context, so the loop replaces the older part of the history with a written summary. Compaction is done by a separate summarizer request and recorded as a checkpoint, so resume can rebuild the pre-checkpoint history exactly. In parallel, `SessionMetrics` turns the event stream into the numbers the TUI shows: token totals, model rounds, tool outcomes, per-sub-agent breakdowns and a context-window meter.

## How it works

### Triggers

- **Automatic.** Inside a chat run, after the model finishes a turn and again after tool results, the runtime estimates the context (`usage.context` from the last usage event plus an estimate of the tool replies, or an estimate of the history when no usage was reported). It compacts only when that count exceeds `compactor.threshold`.
- **Manual.** `AgentRuntime.compact(instructions?, signal?)` compacts on demand with `keepRecentTokens = 0`, which summarises every completed message. The TUI exposes this as `/compact`.

`threshold` defaults to `contextWindow - reserveTokens`. With no `contextWindow`, or with `enabled: false`, the threshold is `Infinity`, so nothing happens automatically — manual compaction still works.

### What gets summarised

`Compactor.compact` walks backwards from the end of the history, accumulating the estimated size of the messages it will *keep*, until that tail reaches `keepRecentTokens`. The cut is then where the summary boundary goes. When the message before the cut is a tool result (OpenAI `role: "tool"` or an Anthropic user message holding a `tool_result` block), the walk continues back to the assistant message that issued the call, so a tool result never enters the kept tail without its matching assistant message. If a previous summary exists, the boundary starts after it, so the summary prefix is never re-summarised.

The summarizer prompt contains the transcript as JSON (`thinking` blocks stripped), the previous summary when there is one, a fixed merging instruction with headings such as `Goal`, `Constraints & Preferences`, `Progress`, `Key Decisions`, `Next Steps`, `Critical Context`, and one `Additional focus:` line for each of `compaction.instructions` and the per-call instructions. Summary output is capped at `floor(reserveTokens * 0.8)`.

Failures raise `SummaryError` (a rejected summarizer, or an empty summary). The runtime treats that as recoverable: it emits a `compaction_error` event and continues the run. Any other error propagates and fails the run.

### Results and checkpoints

`compact()` returns `{ history, summary, summaryUsage?, tokensBefore, tokensAfter }`, where `history` is a user message `Summary of earlier conversation: <summary>` followed by the kept messages. `Agent.compact` writes the checkpoint to the session log and flushes **before** swapping the conversation's history and summary.

### Stats

`SessionMetrics.record(event)` is a pure reducer over `AgentEvent`s, used both live and on replay, which is why a resumed session reports the same numbers.

- `agent_start` counts a chat; `turn_start` counts a model request.
- `usage` feeds the context meter and is added to the cumulative `tokens`.
- `tool_result` increments `toolCalls`, the per-status counts and the per-tool counters — **unless** the result carries a `subagent_stats` report, in which case the child's `SessionStats` are merged into `stats.subagents[name]` and the parent's counters stay untouched.
- `compaction` counts a compaction, adds its `summaryUsage` to `summaryTokens`, and resets the meter so it falls back to an estimate.

`window(capacity, history)` builds the context meter: `used` is the last `usage.context` plus the estimated size of tool output produced after it, or an estimate of the whole history when no usage arrived; `remaining` and `utilizationPercent` are `undefined` when no `contextWindow` was configured; `estimated` is true when anything is guessed.

## Key code

- `agent_loop/utils/compaction.ts` — `CompactionSettings`, `Compactor` (`threshold`, `compact`), `estimateTokens`, `SummaryError`.
- `agent_loop/utils/stats.ts` — `ContextWindow`, `SessionStats`, `SubagentStats`, `SubagentReport`, `SessionMetrics` (`record`, `window`, `snapshot`, `fork`).
- `agent_loop/utils/runtime.ts` — the compaction trigger inside `rounds`, `AgentRuntime.compact`, and the stats getters.
- `agent_loop/agent.ts` — the default summarizer (a fresh, memory-only `Agent` with no tools) and `Agent.compact`.

## Data & config

| Setting | Default | Effect |
|---|---|---|
| `compaction.enabled` | `true` | `false` makes the automatic threshold `Infinity`; manual compaction still works |
| `compaction.thresholdTokens` | `contextWindow - reserveTokens` | Exact trigger point; must be a positive integer |
| `compaction.reserveTokens` | `16384` | Offset from the window and the size of the summary request (`* 0.8`) |
| `compaction.keepRecentTokens` | `20000` | Token budget of the kept tail; `0` summarises everything |
| `compaction.instructions` | unset | Appended as `Additional focus` to every summary prompt |
| `compaction.summarizer` | built-in Agent | Replaces the summarizer; a function, so it cannot be stored in a session |
| `estimateTokens(value)` | — | `ceil(JSON.stringify(value).length / 4)` |

## Gotchas

- There is no cost field in `SessionMetrics`: `total` is `input + output`, and cache tokens are counted inside `input` rather than on top.
- Compaction only runs for chat runs; `run`, `stream` and `execute` never compact.
- The summarizer's own retry events are invisible: the summarizer only inspects `usage`, `text` and `finish` from the nested agent, so a summary failure surfaces as one `ProviderError` or `compaction_error`.
- A default `reserveTokens` larger than the configured `contextWindow` produces the error "Set a positive thresholdTokens or a contextWindow larger than reserveTokens".
- An abort during summarisation rethrows the abort reason instead of `SummaryError`, so no checkpoint is written.
- `compaction.summarizer` is silently lost on resume unless the caller passes it again.
- `merge` for sub-agent stats only adds numbers; that is why the sub-agent context window is replaced outright instead of merged.

## Failure paths

A summarizer failure becomes `SummaryError`. Automatic compaction (inside `chat()` only) emits `compaction_error` and continues; manual `compact()` throws it. An empty summary and a finish reason other than `stop`/`end_turn` are both failures. A terminated round never compacts. See [Invariants, failures and precedence](invariants-and-failures.md).

## Relevant tests

- `agent_loop/tests/compaction.test.ts` — threshold math, auto and manual compaction, incremental checkpoints, `compaction_error`, Anthropic signed-thinking retention, abort during summarization.
- `agent_loop/tests/usage.test.ts` — per-provider usage normalisation, clamped utilization, `estimated` flag, stats snapshot independence.
- `tui/tests/stats-panel.test.ts` — number compaction and the context cell strings.

## Where to make changes

| Task | Files and symbols |
|---|---|
| Change defaults or threshold math | `agent_loop/utils/compaction.ts` `Compactor` |
| Change the summary prompt or summarizer | `agent_loop/agent.ts` `summarize`, `Compactor.compact` |
| Change the trigger conditions | `agent_loop/utils/runtime.ts` `compact` |
| Change the metrics shown in the UI | `agent_loop/utils/stats.ts` `SessionMetrics`, then `tui/src/stats-panel.tsx` |

## Related

- [Agent loop](entry.md)
- [Core loop](core-loop.md)
- [Sessions and storage](sessions-and-storage.md)
- [TUI](../tui.md) — the `/stats` and `/compact` front ends
