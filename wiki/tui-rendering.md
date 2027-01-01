---
title: TUI rendering
sources:
  - tui/src/session.ts
  - tui/src/app.tsx
  - tui/src/code-view.tsx
  - tui/src/highlight.ts
  - tui/src/markdown.tsx
  - tui/src/banner.tsx
last_commit: bbfaf37
---

# TUI rendering

**Summary:** The terminal UI turns `AgentEvent`s into blocks of an exchange, draws tool calls as collapsed rows with diff and file previews, colours code with highlight.js converted to ANSI, and animates a banner. Because Ink rewrites every text node on each frame, the page also blanks scrolled-away exchanges and memoises what it can.
**Main code:** `tui/src/session.ts`, `tui/src/app.tsx`, `tui/src/code-view.tsx`, `tui/src/highlight.ts`, `tui/src/markdown.tsx`, `tui/src/banner.tsx`
**Parent:** [Otto Code wiki](entry.md)
**Related:** [TUI](tui.md), [Agent team](agent-team.md), [Agent loop](agent-loop/entry.md), [Configuration](configuration.md)

## Purpose

Everything a `AgentRuntime` emits has to end up on a terminal screen that is redrawn from scratch on every frame. This page covers that layer: how events become transcript blocks, what a block looks like, how the view follows the newest output, how code and diffs are coloured, how the banner animates, and what keeps typing cheap in a long conversation.

## How it works

### From events to blocks

`tui/src/session.ts` maps each `AgentEvent` into `Block`s of an `Exchange`:

- `text` and `thinking` append to the trailing block of the same kind, which is what makes streaming text grow in place.
- `tool_call` pushes a tool block; `tool_execution_start` marks it running; `tool_result` (or `tool_execution_complete` for a parallel batch member) marks it done or error.
- `tool_execution_update` carrying `details.type === "subagent_event"` recurses into a nested `child` block list — the sub-agent panel — instead of overwriting the output.
- `compaction` becomes a pseudo tool block named `compact` showing the summary.
- An `ask_user` tool call is drawn by `QuestionsView` (`tui/src/question-view.tsx`) instead of the generic tool box: the question text, and the answer in green after `→ ` once the call has returned. The live popup an unfinished call shows is on [Agent team](agent-team.md).
- `retry` and `compaction_error` become yellow notice lines.

Tool blocks show a spinner while running and are collapsed by default; expanding one (`Tab` + `Enter`, or a mouse click) reveals arguments and output, the sub-agent panel, or a compaction summary. A `plan_edit` or `requirements_write` call has no summary text of its own, so its collapsed row shows only the tool name. `loadTranscript` rebuilds the same structure from a session file, and `failRunningTools` marks tool blocks that were still running when a session was interrupted.

### The look of a block

- The user's prompt line sits on a band: `Transcript` wraps `❯ <prompt>` in a `Box` with `backgroundColor={PROMPT_BG}` (`#333333`), `paddingX={1}` and `marginBottom={1}`. The text stays bold white. The band has no `width` prop and the column around it sets no `alignItems`, so it stretches across the transcript's content column — the viewport minus the content box's one-column padding on each side (inferred: it relies on Yoga's default stretch).
- `ResultBlock` draws the three non-tool blocks — text, thinking and notice — and wraps each in a column `Box` with `marginBottom={1}`, the margin `ToolBox` already had, so consecutive blocks no longer paste together. `SubagentPanel` renders its non-tool children through `ResultBlock`, so its entries gain the same blank row.

### Following the newest output

`ChatSpace` keeps one piece of scroll state, `requestedTop`: `null` follows the newest output, a number is the row the user chose. Every render turns it into a top row through two exported pure functions:

```text
transcriptTop(requestedTop, maxScroll, streaming)
  -> maxScroll                     when requestedTop is null OR a turn is streaming
  -> min(requestedTop, maxScroll)  otherwise

scrollStep(requestedTop, maxScroll, delta, streaming)
  -> requestedTop                  unchanged while streaming
  -> clamped into [0, maxScroll]
  -> null                          when the result reaches or passes maxScroll
```

- `maxScroll` is the content height minus the viewport height, both measured boxes, so it grows as a reply streams in and the pinned row moves down on the next render. That — not a scroll command — is what "follows the stream" means.
- `streaming` is derived, not stored: it is `waitingId !== null`, and `App` passes the running turn of the session on screen, so it becomes true the moment a message is accepted. An effect sets `requestedTop` back to `null` when `streaming` turns true, which is why sending a message from a scrolled-up position jumps to the end.
- Following stops on any scroll that leaves the view above the end, and resumes when a scroll lands on or past the end — an exact comparison, with no tolerance — or on `Ctrl+End`, which sets `null`. `Ctrl+Home` sets `0`.
- While a turn streams, `scrollStep` returns its input unchanged and `Ctrl+Home`/`Ctrl+End` are ignored, so the transcript takes no scroll input until the turn ends.
- Steps: arrow keys 3 rows, page keys `viewport.clientHeight - 2`, one wheel notch 3 rows.
- `SubagentPanel` keeps its own `requestedTop` and its own copy of these rules, so a sub-agent panel can still be scrolled during a turn while the transcript cannot.

### Code previews

`edit` and `write` calls always render their diff or preview (`EditView` / `WriteView` in `tui/src/code-view.tsx`), even while collapsed: 20 lines for an edit diff and 10 for a write preview. Both take the file `path` and highlight only when `languageFor(path)` resolves.

### Syntax highlighting

`tui/src/highlight.ts` has three exports: `normalizeLanguage`, `languageFor` and `codeToAnsi`.

- 22 languages are registered once at module load against the `highlight.js/lib/core` build: bash, c, cpp, csharp, css, diff, dockerfile, go, ini, java, javascript, json, makefile, markdown, php, python, ruby, rust, sql, typescript, xml, yaml.
- `normalizeLanguage` lowercases, takes the first token of a fence info string (so `ts title=greet` works) and resolves aliases (`ts`/`tsx`, `js`/`jsx`, `sh`/`shell`/`console`, `yml`, `html`/`vue`, `md`, `toml`, …). `languageFor` maps extensions and the names `Dockerfile` and `Makefile`. Neither ever falls back to auto-detection.
- `codeToAnsi` highlights one string, then converts highlight.js's `<span class="…">` markup into 24-bit ANSI itself, from a VS Code Dark+ palette. Every output line is self-contained: a colour is closed before the newline and re-opened on the next line, so Ink can wrap and measure lines independently.
- Text over 400 lines, an unknown language, or any highlighting error returns the input untouched. A fence labelled `klingon` therefore stays plain.
- The module keeps no cache; the React components memoise instead (`EditView`, `WriteView`, `CodeBlock`), and markdown fences go through `normalizeLanguage` first.

`tui/src/markdown.tsx` renders `marked` tokens to Ink: `Markdown` memoises the lexer on its children, `CodeBlock` memoises the highlighted lines, and the fence header prints the raw info string or `code`. `columnWidths` is the pure table helper.

### The banner

`tui/src/banner.tsx` draws a six-row ASCII title spelling `meri-code`, with `meri` in blue (`#5b9cf5`), the dash in gray and `code` in gold (`#dfb65e`), inside a rounded track. Two comets — one blue, one gold, half an orbit apart — travel the track with a decaying tail; their glow brightens nearby title letters and thickens the track cells they pass.

`bannerFrame(tick)` is a pure function from a tick number to rows of coloured segments, which is what the tests assert. `Banner` advances the tick every 90 ms, about 15 s per orbit. The banner also prints the version and `playground: <cwd>`. It is not hidden by a flag: it sits at the top of the transcript and scrolls away, and `ChatSpace` passes `animate={scrollTop < 16}` so the animation stops once it leaves the screen.

### Keeping typing cheap in a long conversation

Ink wraps and writes every text node on each frame, including the ones scrolled out of view, so a long transcript makes a keystroke expensive. Four mechanisms bound the cost:

1. **`PromptInput` owns the typed text** (`tui/src/app.tsx`). It was lifted out of `App` so a keystroke re-renders that one line and not the whole transcript. Restoring queued text after a cancel passes a `restore` object and remounts the inner `TextInput` to put the cursor at the end.
2. **`Offscreen` blanks far-away exchanges.** It measures its own subtree, remembers the height keyed by the `content` object, and when the exchange is more than a viewport away from the scroll position renders an empty box of that height instead of the children. The exchange keeps its scroll extent but emits no text nodes. It needs a saved height for the *same* `content` reference, so a streaming exchange — whose object changes on every event — is never blanked; a `pinned` exchange (the running one, or the one holding the selected tool) is always drawn.
3. **`Transcript` is memoised** with `React.memo`, and `ChatSpace` builds the register callbacks with `useCallback` instead of fresh closures per render.
4. **A width change invalidates saved heights**, because `Offscreen` is keyed by exchange id and terminal width, so wrapped heights are re-measured.

The ticker in the agent bar still re-renders the bar every 150 ms while an agent runs (inferred: its state lives in the bar, so the transcript is not re-rendered).

## Key components

| Name | Location | Role |
|---|---|---|
| `applyEvent`, `failRunningTools`, `loadTranscript` | `tui/src/session.ts` | Event → block mapping, interrupted rows, reload from a session file |
| `EditView`, `WriteView`, `diffLines`, `fullLines` | `tui/src/code-view.tsx` | Diff and file previews with a collapsed line budget |
| `normalizeLanguage`, `languageFor`, `codeToAnsi` | `tui/src/highlight.ts` | highlight.js markup → per-line ANSI |
| `Markdown`, `columnWidths` | `tui/src/markdown.tsx` | Markdown, tables and code fences |
| `bannerFrame`, `Banner` | `tui/src/banner.tsx` | Pure frame generator and the animated banner |
| `PromptInput`, `Offscreen`, `Transcript` | `tui/src/app.tsx` | The three pieces that bound the cost of a keystroke |
| `transcriptTop`, `scrollStep`, `ChatSpace` | `tui/src/app.tsx` | The scroll position: follow the newest output, or hold the row the user chose |
| `Transcript`, `ResultBlock`, `ToolBox`, `PROMPT_BG` | `tui/src/app.tsx` | The prompt band and the one-blank-row spacing between blocks |

## Configuration

| Name | Default | Read at | Effect |
|---|---|---|---|
| `MAX_LINES` | `400` | `tui/src/highlight.ts` | Longer texts are not highlighted |
| `PREVIEW_LINES` | `10`, `20` for an edit diff | `tui/src/code-view.tsx` | Collapsed preview length |
| `frameMs` | `90` | `tui/src/banner.tsx` | Banner animation tick |
| banner `animate` | `scrollTop < 16` | `tui/src/app.tsx` | Stops the banner ticking once it scrolls away |
| `PROMPT_BG` | `"#333333"` | `tui/src/app.tsx` `Transcript` | Background colour of the user-prompt band |
| transcript scroll step | 3 rows per arrow key or wheel notch; a page is `viewport.clientHeight - 2` | `tui/src/app.tsx` `ChatSpace` | How far one scroll gesture moves |
| agent-bar ticker | `150` ms | `tui/src/agent-bar.tsx` | Spinner and turn-clock refresh while an agent runs |

## Edge cases and unusual behavior

- Highlighting never guesses: an unregistered language, a file whose extension is unknown, or a text over 400 lines is returned unchanged, and `EditView`/`WriteView` skip the pass entirely when `languageFor` returns nothing.
- `codeToAnsi` converts the HTML itself instead of using a terminal highlighter, and unescapes entities in a fixed order so nothing is decoded twice. Unknown `hljs-*` classes inherit the enclosing colour.
- Caching lives only in the React layer; calling `codeToAnsi` twice on the same text does the work twice.
- The transcript rebuilds an `ask_user` call from its arguments, which keeps only the option labels: descriptions and the `(Recommended)` flag do not reappear there. If the output carries no `   → ` answer line, the raw output is shown instead.
- A streaming exchange is never blanked, so a very long running exchange is still fully drawn (inferred from the `content`-identity rule).
- Mouse handling depends on `ChatSpace` enabling SGR mouse reporting on mount and disabling it on unmount; the agent bar's click handler relies on that.
- There is no hysteresis, so a view parked one row above the end still counts as the user's own position and new output grows away from it (inferred from the exact comparison in `scrollStep`).
- `transcriptTop` clamps the row it draws but does not write the clamped value back into `requestedTop`; `scrollStep` does. A remembered row larger than the current content survives until the next scroll.
- Keyboard scrolling is off while a popup or the command suggestion list is open (`paused`), but the mouse wheel and clicks were never gated by it.
- `SubagentPanel` duplicates the scroll rules instead of calling `transcriptTop` / `scrollStep`, so the two can drift apart.

## Open questions

- The commit message for the performance change reports ~220 ms per key dropping to ~13 ms on a 40-exchange transcript; those numbers were the author's measurement and were not re-timed.
