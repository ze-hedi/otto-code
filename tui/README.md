# Otto TUI

Requires Node.js 22+ and an API key for the selected provider (for the default model, `DEEPSEEK_API_KEY`).

```bash
cd tui
npm install
npm link
```

Run `meri-code` from the directory you want the agent to work in. The session is saved under that directory's `.otto-sessions/`. Set `OTTO_MODEL=provider/model` to choose another supported model.

Run `meri-code --webview` to open the knowledge graph and agent editor. Select a JSON file under **Agents** in the left sidebar. **Settings** lets you change the main agent’s or a subagent’s model, description and system prompt. **JSON** exposes the whole card. **Save** (Ctrl/Cmd+S) updates the file in Meri Code’s `agents-cards/` directory. Start a new Meri Code process to load the changes.

Resume a saved session with `meri-code --resume .otto-sessions/<session-id>.jsonl`. The TUI restores the selected conversation branch, tool results, and available subagent logs, then appends new turns to the same file. Run it from the original working directory so coding tools use the same project. If the session used custom subagents or tool selection, pass its config too: `meri-code --agent ./agent.json --resume .otto-sessions/<session-id>.jsonl`.

To load a custom agent, run `meri-code --agent ./agent.json`. Repeat `--agent` to load several agents at once (`meri-code --agent a.json --agent b.json`): each runs its own session in parallel, `/agents` shows which are running, and Tab there switches the chat to the highlighted agent. They share file locks, so two agents never edit the same file at once. The working directory remains the coding playground. Example `agent.json`:

```json
{
  "model": "deepseek/deepseek-flash",
  "systemPrompt": "You are a coding agent. Inspect the project before editing.",
  "maxTokens": 4096,
  "builtInTools": ["read", "write", "edit", "bash"]
}
```

Optional fields are `contextWindow`, `generation`, and `skills` (folder paths relative to the JSON file). Omit `builtInTools` to enable all four coding tools.

The footer shows the current context tokens, the configured context window, and the percentage used. Set `contextWindow` to your model's token limit in the agent config to enable the percentage; without it, the limit appears as `?`. A `~` before the used count means it is estimated. Resumed sessions use the window saved in their session file.

Add stateless subagents with `subagents`. Each subagent call starts a fresh agent in its own playground. Its live thinking, messages, and tool activity appear in a compact scrollable panel in the parent chat; the panel collapses when the call finishes. Scroll inside the panel with the mouse wheel, or select its header with Tab and use Up/Down or Page Up/Page Down.

```json
{
  "model": "deepseek/deepseek-flash",
  "systemPrompt": "Delegate code reviews when useful.",
  "maxTokens": 4096,
  "subagents": [{
    "name": "reviewer",
    "description": "Review source files and report issues",
    "guidelines": ["Use for code review tasks"],
    "model": "deepseek/deepseek-flash",
    "systemPrompt": "Review the requested code and report concrete issues.",
    "maxTokens": 2048,
    "playground": ".",
    "builtInTools": ["read", "bash"]
  }]
}
```

Subagent `playground` and `skills` paths are relative to the JSON file. Optional subagent fields are `guidelines`, `reasoningEffort`, `contextWindow`, `builtInTools`, and `skills`. Without `contextWindow`, the subagent uses its model's `context_window` from `models.json`; with a limit set, the subagent compacts automatically near it, like the main agent. Omit `builtInTools` for a subagent with no built-in coding tools.
`maxTokens` is optional for the agent and its subagents. Omitting it leaves the output limit to the provider for OpenAI-compatible providers, including DeepSeek. Anthropic needs a limit: subagents must set one, and the main agent falls back to 4096.

In `/agents`, open an agent to edit its rows. Its first row, **▶ Chat with this agent**, puts it in the chat on Enter; the other agents keep running. Enter on Model or Effort opens a picker; Enter on Max tokens opens a numeric input, where `0` or an empty value clears the limit so the provider default applies again. Changes are written to the agent's JSON file: a main-agent edit applies from the next message, a subagent edit on the next start.

Disk sessions save each child run in `.otto-sessions/sub-agents/<tool-call-node-id>.jsonl`, beside the main session file. The filename matches the main session's `tool_call` node ID (distinct from the provider's `tool_call_id`). The main JSONL keeps only its own tool call and result. Older sessions with embedded `subagent_call` nodes still load.

The full-screen chat keeps the message input at the bottom. Typing `/` opens a filtered command list just above the input: Up/Down choose, Tab completes the highlighted command, Enter runs it and Escape dismisses the list. The agent bar shows one tab per agent. A spinner and count show how many sessions are running, and the timer tracks the longest active turn. Clicking a tab or using `/agent <name>` returns to the last chat you viewed for that agent. Scroll with the mouse wheel, Up/Down, or Page Up/Page Down. Ctrl+Home jumps to the top and Ctrl+End returns to the latest message. Sending a message brings a scrolled-up view back to the end and keeps it on the newest output while the turn streams; scrolling works again once the turn ends. Tool calls start collapsed; click a tool row to expand or collapse its arguments and output. Tab selects a tool and Enter toggles it. During a turn, press Escape or Ctrl+C to cancel. You can keep typing while the agent works: Enter queues the message, shown above the input, and it starts as the next turn when the current one ends. `/agents`, `/stats` and `/exit` act at once instead; the turn keeps streaming behind the panel, and `/exit` cancels the turn before leaving. Cancelling puts queued messages back in the input so you can edit or resend them. Enter `/compact` to summarize older context, or `/compact Keep the API decisions` to give the summary extra instructions. Enter `/stats` to see the session's numbers: context use, model calls, tokens (input, output, cache), tool calls per tool and outcome, and one row per subagent. A subagent row sums all of its runs and shows how full its context was when its latest run ended; press Enter on it to see that subagent's own tokens and tools. Use `/sessions` to open a saved chat or switch between sessions of the same agent. Other sessions continue running in the background. Enter `/exit` to leave. For development, run `npm start` in `tui/`.

`edit`/`write` previews and markdown code fences are syntax-highlighted from the file extension (highlight.js, no colors when the type is unknown).
