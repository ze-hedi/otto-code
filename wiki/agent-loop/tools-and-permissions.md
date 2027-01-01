---
title: Tools and permissions
sources:
  - agent_loop/utils/tools.ts
  - agent_loop/utils/guardrails.ts
  - agent_loop/utils/bash-rules.ts
  - agent_loop/utils/file-locks.ts
  - agent_loop/utils/messages.ts
  - agent_loop/agent.ts
last_commit: bbfaf37
---

# Tools and permissions

**Summary:** `createCodingTools` returns the four local tools (`read`, `write`, `edit`, `bash`), `Guardrails` can refuse a call before it runs or withhold its result after, and the approval decision is supplied by the host so the loop stays UI-agnostic.
**Main code:** `agent_loop/utils/tools.ts`, `agent_loop/utils/guardrails.ts`, `agent_loop/utils/bash-rules.ts`, `agent_loop/utils/file-locks.ts`, `agent_loop/utils/messages.ts`, `agent_loop/agent.ts`
**Parent:** [Agent loop](entry.md)
**Related:** [Agent loop](entry.md), [Core loop](core-loop.md), [Skills and MCP](skills-and-mcp.md), [TUI](../tui.md)

## Purpose

`createCodingTools(cwd, lock?)` returns the four local tools the loop ships with — `read`, `write`, `edit` and `bash`. Before any tool runs, `Guardrails` gets a chance to refuse it, and after it runs, a second hook can withhold its result from the model. The approval decision itself is supplied by the host (the TUI asks the user), so `agent_loop/` stays UI-agnostic.

## How it works

1. `Agent.invokeTool` first validates the call: an unknown tool name, non-object arguments or a schema failure become ordinary tool results and never reach the approval step. MCP tools supply their own `validateArguments`; the built-ins use TypeBox.
2. `guardrails.allowExecution(call, signal)` runs the `tool_execution` strategies in order and stops at the first verdict that is not `true`. A block returns `{ status: "blocked", reason? }` and the tool never executes.
3. Otherwise `tool.execute(id, args, signal, onUpdate)` runs. A thrown error becomes a result whose content is the message, with status `error`.
4. `guardrails.allowContext(call, result, signal)` runs the `tool_call` strategies; returning `false` makes the model see `Tool result withheld.`.
5. `toolReply` in `utils/messages.ts` turns the outcome into what the model reads: a refusal becomes `Tool execution refused. <reason>`, so the user's own refusal message reaches the model.

`UserApprovalStrategy` is the strategy the TUI installs. Its `check` runs in this order:

```text
signal already aborted            -> throw
bash command + bashVerdict:
    "deny"                        -> refused, without asking (reason: "The command matches a denied rule.")
    "allow"                       -> allowed, without asking
    "ask"                         -> fall through
tool not in the ask list, or already allowed -> allowed
otherwise                         -> requestApproval(call, signal)
    true                          -> allowed
    { reason }                    -> refused with that reason
    "always"                      -> remembered for this session, then allowed
```

Approval is a plain async callback, `requestApproval(call, signal)`. Its answer is `true`, `false`, `{ reason }` or the string `"always"`. "Always" is remembered inside the strategy instance: for a bash command it pushes the command prefix into that instance's allow list, for any other tool it records the tool name. Nothing is persisted, so a resumed session asks again.

`bash-rules.ts` classifies a command in a fixed order:

1. Stream merges like `2>&1` are stripped.
2. If any part of the command (split on `&&`, `||`, `;`, `|`, `&`, newline) contains a deny entry, the verdict is `deny`. Deny wins over everything, even inside a command substitution.
3. If the command contains `$(`, a backtick or `>`, the verdict is `ask`.
4. If every part starts with an allow entry, the verdict is `allow`.
5. Otherwise `ask`.

Matching is plain string comparison, not regex or globs: allow entries are whole-word prefixes (`git status` matches `git status -s` but not `git statusx`), deny entries are whole-word substrings, which is why `rm -rf /` matches `sudo rm -rf /`.

### File locks

`FileLocks` tracks either one writer or a count of active reads per owner for each resolved absolute path. The TUI shares one table across agents and sub-agents.

- `read` allows concurrent readers. Each call counts separately, including parallel reads by the same agent.
- `write` and `edit` require exclusive access. An active writer blocks all other calls on that path.
- Conflicts immediately return a tool error naming one blocking owner. [Issue #22](https://github.com/ze-hedi/otto-code/issues/22) tracks queueing requests instead.
- Each successful claim is released in `finally` on completion, failure or cancellation. A file can change between calls. Bash and MCP tools bypass the table.

The table is only shared when the host shares it: `AgentSettings.fileLocks = { locks, owner }` is optional, and an `Agent` without it falls back to a private table with owner `main` — which then only guards an agent against its own sub-agents. The TUI creates one `FileLocks` for the whole process and passes it to every agent ([TUI](../tui.md)); the three CLI runners pass nothing.

## Key code

- `agent_loop/utils/tools.ts` — `createCodingTools` and the four tools; `bounded` caps output at 50 KB and 200 lines.
- `agent_loop/utils/guardrails.ts` — `ExecutionVerdict`, `ApprovalAnswer`, `ToolExecutionStrategy`, `ToolCallStrategy`, `UserApprovalStrategy`, `Guardrails.allowExecution` / `allowContext`.
- `agent_loop/utils/bash-rules.ts` — `bashParts`, `bashVerdict`, `bashPrefix`.
- `agent_loop/utils/file-locks.ts` — `FileLocks.claim(path, owner, mode)` / `release(path, owner, mode)`.
- `agent_loop/utils/messages.ts` — `refusal()` and `toolReply()`.
- `agent_loop/agent.ts` — `Agent.invokeTool`, `terminatesRun`, `canRunInParallel`, and the fallback `FileLocks` used when `AgentSettings.fileLocks` is not supplied.

## Data & config

| Tool | Parameters | Limits | Parallel |
|---|---|---|---|
| `read` | `path`, `offset` (default 1), `limit` (default 200) | 200 lines per call, 50 KB | yes |
| `write` | `path`, `content` | creates parent directories | no |
| `edit` | `path`, `oldText`, `newText` | `oldText` must match exactly once | no |
| `bash` | `command`, `timeout` (seconds) | 600 s default (`0` = no timeout), last 200 lines / 50 KB kept | no |

- Only `read` sets `executionMode: "parallel"`, so `write`, `edit` and `bash` always form a barrier in a tool batch.
- None of the four built-ins sets `terminate: true`; a `terminate` tool only ends the run when its call succeeds.
- The TUI's JSON `permissions` block (`ask`, `allowBash`, `denyBash`) is converted into one `UserApprovalStrategy` per agent; see [TUI](../tui.md).

## Gotchas

- A non-zero bash exit code is **not** an error result: the tool resolves with `[Exit code: 1]` appended and status `executed`, so the model has to read the text to notice the failure.
- Substitutions and redirects (`$(`, backtick, `>`) force `ask` even when the command starts with an allowed prefix.
- `FileLocks` protects nothing unless the host shares one table: without `AgentSettings.fileLocks` an agent only guards itself against its own sub-agents, and its own `read`/`write`/`edit` claim into a private table. `bash` never claims either way.
- A blocked result with no reason reaches the model as just `Tool execution refused.` — `allowExecution` normalizes a `false` verdict to an empty object.
- `allowContext` also runs for validation failures, so a strategy can withhold "unknown tool" errors too.
- The "always" memory lives in the strategy instance; `bashPrefix` returns `undefined` for an empty command, in which case nothing is remembered and the same call asks again.

## Failure paths

Validation, unknown tools and bad arguments become `tool_result` errors the model can read, never thrown errors; a guardrail refusal returns `status: "blocked"`; a lock conflict throws inside the tool and becomes a tool error naming the holder. A guardrail strategy that throws a non-abort error after the tool ran loses the result entirely. Details: [Invariants, failures and precedence](invariants-and-failures.md).

## Relevant tests

- `agent_loop/tests/approval.test.ts` — bash rules deciding before the user is asked, deny without asking, refusal message passthrough, "always allow".
- `agent_loop/tests/bash-rules.test.ts` — command splitting, whole-word prefix matching, wrappers and redirects forcing `ask`, deny anywhere.
- `agent_loop/tests/tools.test.ts` — `read` caps and offsets, `edit` uniqueness, `bash` exit marker, and the lock table: read sharing with per-owner counts, a writer blocking readers and vice versa, a parent and its workers blocking each other, owner-only release, and release after success, failure and cancellation.
- `agent_loop/tests/subagents.test.ts` — per-subagent guardrails.
- Not covered: `ApprovalBridge` and the TUI popup (`tui/src/app.tsx`).

## Where to make changes

| Task | Files and symbols |
|---|---|
| Add or change a built-in tool | `agent_loop/utils/tools.ts` `createCodingTools`, plus the per-call timeout/limits |
| Change refusal or disclosure rules | `agent_loop/utils/guardrails.ts` `Guardrails`, `UserApprovalStrategy` |
| Change bash prefix matching | `agent_loop/utils/bash-rules.ts` `bashParts`, `bashPrefix`, `bashVerdict` |
| Change file locking | `agent_loop/utils/file-locks.ts` (rules), `agent_loop/utils/tools.ts` (`withFileLock`), wiring in `agent_loop/patterns/subagents.ts` and `agent_loop/agent.ts`, and the host that shares the table (`tui/src/cli.tsx`) |
| Change the approval UI | `tui/src/app.tsx` `ApprovalPrompt` and the `ApprovalBridge` handler |

## Related

- [Agent loop](entry.md)
- [Core loop](core-loop.md)
- [Skills and MCP](skills-and-mcp.md)
- [TUI](../tui.md) — the approval popup that answers these requests
