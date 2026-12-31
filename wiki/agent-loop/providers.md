---
title: Providers
sources:
  - agent_loop/models/model.ts
  - agent_loop/models/anthropic.ts
  - agent_loop/models/openai.ts
  - agent_loop/models/deepseek.ts
  - agent_loop/models/openrouter.ts
  - agent_loop/models/usage.ts
  - agent_loop/utils/configs.ts
last_commit: 9c6b0e2
---

# Providers

**Summary:** Every provider sits behind one interface, `ModelApi` (`set_config`, `set_sys_prompt`, `set_tool`, `stream`), so retries, logging, tools, compaction and events all live above it. A new provider only has to produce the `StreamEvent` union.
**Main code:** `agent_loop/models/model.ts`, `agent_loop/models/anthropic.ts`, `agent_loop/models/openai.ts`, `agent_loop/models/deepseek.ts`, `agent_loop/models/openrouter.ts`, `agent_loop/models/usage.ts`, `agent_loop/utils/configs.ts`
**Parent:** [Agent loop](entry.md)
**Related:** [Agent loop](entry.md), [Core loop](core-loop.md), [Compaction and stats](compaction-and-stats.md), [PiAgent](../agents/pi-agent.md)

## Purpose

Every model provider is hidden behind one small interface, `ModelApi` in `agent_loop/models/model.ts`: `set_config`, `set_sys_prompt`, `set_tool` and `stream`, where `stream` returns an `AsyncIterable<StreamEvent>`. Retries, session logging, tool execution, compaction and events all live above this line, so a new provider only has to produce the `StreamEvent` union.

## How it works

1. `Agent.modelApi` splits the model string at the **first** `/` into provider and wire model name, so `openrouter/nvidia/nemotron-3-ultra-550b-a55b:free` works. The remainder may itself contain slashes.
2. A `switch` builds the adapter: `openai` → `OpenAIModel`, `anthropic` → `AnthropicModel`, `openrouter` → `OpenRouterModel`, `deepseek` → `DeepSeekModel`. Anything else throws `Unknown model provider`.
3. Each adapter reads its API key from a fixed environment variable in its constructor and throws if it is blank (`getApiKey` in `models/model.ts`).
4. `set_config` validates the generation settings against a per-provider allow-list.
5. `stream()` yields `provider_event` for every raw SDK chunk, then interpreted events: `text`, `thinking`, `tool_call`, `usage` and finally `finish` with the raw provider stop reason (`stop`, `tool_calls`, `end_turn`, `tool_use`, …).
6. When a tool round ends, the adapter writes the assistant message and its tool calls into `conversation.history` and sets `conversation.next`. That continuation is lazy: it re-reads `conversation.history` when the loop iterates it, which lets the loop compact the tool round before the next request is built.
7. Errors from the SDK or from the stream propagate out of `stream()` and are classified by `ProviderError` in `agent_loop/utils/errors.ts` before the retry wrapper sees them.

DeepSeek and OpenRouter are thin subclasses of the OpenAI-compatible adapter: they only override the provider name, the base URL, the usage mapping, and a hook that turns reasoning deltas into `thinking` events.

## Key code

- `agent_loop/models/model.ts` — `StreamEvent` (the event union), `ModelApi`, `Conversation` (tagged native history plus the `next` continuation), `ToolReply`, `toolParameters`, `toolSystemPrompt`, `getApiKey`.
- `agent_loop/models/openai.ts` — `OpenAIModel`; the request builder, the chunk loop, tool-call accumulation by stream index, and the in-stream error check.
- `agent_loop/models/anthropic.ts` — `AnthropicModel`; `content_block_start` / `input_json_delta` handling, and usage read from `stream.finalMessage()`.
- `agent_loop/models/deepseek.ts` / `openrouter.ts` — base URL, key variable, usage adapter, `reasoningEvents` hook.
- `agent_loop/models/usage.ts` — `TokenUsage` plus one normalizer per provider.
- `agent_loop/utils/configs.ts` — `GenerationSettings`, `requestOptions` (forces `maxRetries: 0` on the SDK), `validateGenerationSettings`, `validateModelConfig`.

## Data & config

| Provider | Adapter | API key | Base URL |
|---|---|---|---|
| `openai` | `OpenAIModel` | `OPENAI_API_KEY` | SDK default |
| `anthropic` | `AnthropicModel` | `ANTHROPIC_API_KEY` | SDK default |
| `deepseek` | `DeepSeekModel` | `DEEPSEEK_API_KEY` | `https://api.deepseek.com` |
| `openrouter` | `OpenRouterModel` | `OPENROUTER_API_KEY` | `https://openrouter.ai/api/v1` |

- `maxTokens` is **required** for Anthropic ("Anthropic requires maxTokens") and optional for the other three, where the field is simply left out of the request.
- `generation.reasoningEffort` is sent as `reasoning_effort` for the three OpenAI-compatible providers and is **rejected** for Anthropic, which uses `generation.thinking.budgetTokens` instead (`budgetTokens` ≥ 1024 and below `maxTokens`).
- `stream_options: { include_usage: true }` is sent only for the `openai` provider.
- `TokenUsage` is a fixed five-field record: `{ input, output, cacheRead, cacheWrite, context }` with `context = input + output` and cache tokens counted *inside* `input`. Anthropic's `input_tokens` excludes cache traffic, so the Anthropic normalizer adds the cache counts into `input`.

## Gotchas

- Anthropic and `reasoningEffort` are mutually exclusive. `Agent.setModel` strips the effort when switching to an `anthropic/` model, and the TUI avoids defaulting it there; calling `setEffort` on an Anthropic model revalidates the config and throws (inferred from that code path).
- Because the API key is read in the adapter constructor, a missing key hides a bad generation setting.
- Only the first failure is retried, and the OpenAI adapter checks for an in-stream `error` payload *before* yielding anything — that ordering is what keeps an error-only stream retryable.
- Malformed tool-call argument JSON is no longer rejected in the adapters; it is noticed downstream, where it falls back to `{}`.
- Anthropic ignores usage from the stream events and re-derives usage after `message_stop`; DeepSeek and OpenRouter usage is opportunistic, so a missing `usage` chunk means no usage event at all.
- `import "dotenv/config"` in `models/model.ts` makes loading the repo `.env` a side effect of importing the provider layer.
- A base URL cannot be configured from `ModelConfig` or an environment variable; it is hard-coded in the adapter subclass.
- Usage numbers that are negative or non-integer cause the whole usage event to be dropped; the published model list and context windows live in the TUI's `models.json`, not here.

## Failure paths

A provider failure is wrapped in `ProviderError`; `authentication` and `request` fail immediately while `rate_limit`, `server`, `timeout` and `connection` are retried. Anthropic throws `Anthropic requires maxTokens` and `thinking budgetTokens must be less than maxTokens` from `set_config`. OpenAI-compatible adapters send no output limit when `maxTokens` is undefined. See [Invariants, failures and precedence](invariants-and-failures.md).

## Relevant tests

- `agent_loop/tests/usage.test.ts` — usage normalisation across four providers and `stream_options.include_usage`.
- `agent_loop/tests/errors.test.ts` — status-to-code mapping for openai and anthropic, OpenRouter metadata in the message.
- `agent_loop/tests/loop.test.ts` — Anthropic native tool blocks and DeepSeek `reasoning_content` forwarding.

## Where to make changes

| Task | Files and symbols |
|---|---|
| Add a provider | new class in `agent_loop/models/`, register in `agent_loop/agent.ts` `modelApi`; implement `ModelApi` |
| Change a request parameter | the adapter's `stream` / `set_config` (`agent_loop/models/openai.ts`, `anthropic.ts`) from `agent_loop/utils/configs.ts` |
| Change usage normalisation | `agent_loop/models/usage.ts`, consumed by `agent_loop/utils/stats.ts` |
| Change generation-setting validation | `agent_loop/utils/configs.ts` `validateGenerationSettings` |

## Related

- [Agent loop](entry.md)
- [Core loop](core-loop.md)
- [Compaction and stats](compaction-and-stats.md)
- [PiAgent](../agents/pi-agent.md) — the Pi SDK wrapper used by the other loop
