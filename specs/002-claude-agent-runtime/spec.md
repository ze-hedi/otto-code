---
id: "002"
kind: parent
status: draft
version: 1
depends_on: []
priority: P1
---

# Goal

1. Add a `ClaudeAgent` class, built on `@anthropic-ai/claude-agent-sdk`, that is a
   drop-in replacement for `RawPiAgent` (the class every production caller uses:
   web_app backend, workflows, observability_tool, gepa, volatile sub-agents).
2. In the web_app, creating an agent starts on a page that asks for the runtime:
   **Pi agent** or **Claude agent**.

`ClaudeAgent` runs on the user's own `claude login` (Pro subscription) through the
SDK's bundled, unmodified Claude Code binary. It never reads, stores or forwards
OAuth tokens. Personal, single-user use only (see design.md §0).

# Core idea (why this is small)

Callers don't only use PiAgent's methods: they also read **pi's event union**, **pi's
message shapes** and **pi's session JSONL files** (routes/agents.ts, workflows.ts,
observability_tool, gepa, ObservabilityPage). Instead of touching all of them,
`ClaudeAgent` *speaks pi* at its boundary:

- it emits pi `AgentSessionEvent`s (translated from `SDKMessage`s),
- `getMessages()` returns pi `AgentMessage`s,
- it mirrors every session into `<playground>/.otto-sessions/<agentId>-<key>.jsonl`
  in pi's v3 format, **written by pi's own `SessionManager`** (`appendMessage`,
  `appendCustomEntry`, `appendCompaction`).

Result: routes, SSE mapping (`handleEventWithClient`), frontend chat, observability,
titles, notes and gepa work unchanged for Claude agents.

# Phases (each ends runnable; don't start N+1 before N's checks in verify.md pass)

| # | Phase | Main files | Depends |
|---|-------|-----------|---------|
| P0 | Deps + spike script proving the 6 risky SDK behaviours | package.json, `examples/claude-sdk-spike.ts` | — |
| P1 | Extract `OttoAgent` interface + `createOttoAgent()` factory; route every `new RawPiAgent` through it (no behaviour change) | `agents/otto-agent.ts` (new), agent-manager.ts, workflow.ts, sub-agent-pattern.ts, raw-pi-agent.ts | — |
| P2 | `ClaudeAgent` core: chat/execute/abort, keyed sessions, event translator, pi JSONL mirror, getMessages, system prompt, built-in tools, auth guard | `agents/claude-agent.ts`, `agents/claude-agent-events.ts` (new) | P0, P1 |
| P3 | Tools: custom `ToolInput`s, MCP servers, guardrails, `terminate`, `onUpdate`, volatile + persistent sub-agents, skills | claude-agent.ts | P2 |
| P4 | Session ops: createNewSession, listSessions, loadSession, compactSession, getSessionStats, getContextUsage | claude-agent.ts | P2 |
| P5 | Backend: `runtime` config field, validation, keep on update/restore, factory, workflow guard | web_app/backend/src/{types.ts, services/agent-manager.ts, services/workflow-manager.ts, routes/agents.ts} | P1 (P2 to run) |
| P6 | Frontend: runtime choice page + form tweaks + badges | App.tsx, `pages/RuntimeChoicePage.tsx/.css` (new), CreateAgentForm.tsx, AgentFormContent.tsx, models.ts, AgentsListPage.tsx | P5 field only, can run in parallel with P2–P4 |
| P7 | End-to-end in the web app (verify.md §P7) | — | all |

Detailed mapping, decisions and risks: `design.md`. Acceptance checks: `verify.md`.

# Out of scope (v1)

- Claude agents inside **workflows** (blocked with a clear error in P5; enable later —
  the factory makes it a one-line change once P7 passes).
- Using Claude Code's native subagents (`agents` option / `Agent` tool): otto's own
  sub-agent tools are kept so events, files and UI stay identical.
- Multi-user use of a subscription login (not permitted — needs an API key).
- `PiAgent` (non-raw) parity; `getSession()` returning a full pi `AgentSession`
  (only examples use it).
