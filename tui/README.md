# Otto TUI

Requires Node.js 22+ and an API key for the selected provider (for the default model, `DEEPSEEK_API_KEY`).

```bash
cd tui
npm install
npm link
```

Run `otto` from the directory you want the agent to work in. The session is saved under that directory's `.otto-sessions/`. Set `OTTO_MODEL=provider/model` to choose another supported model.

The full-screen chat keeps the message input at the bottom. Scroll with the mouse wheel, Up/Down, or Page Up/Page Down. Ctrl+Home jumps to the top and Ctrl+End returns to the latest message. Tool calls start collapsed; click a tool row to expand or collapse its arguments and output. Tab selects a tool and Enter toggles it. During a turn, press Escape or Ctrl+C to cancel. Enter `/exit` to leave. For development, run `npm start` in `tui/`.
