---
title: Otto Code
sources:
  - agents/
  - otto-backend/
  - otto-frontend/
last_commit: b5deab45812c1c01392113655d1af2153dbc17e4
ignored:
  - "*.db"
  - "*.swp"
  - ".env*"
  - ".gitignore"
  - "node_modules/**"
  - ".claude/**"
  - ".github/**"
  - ".otto-sessions/**"
  - "docs/**"
  - "examples/**"
  - "mcp/**"
  - "slack-clone/**"
  - "tests/**"
  - "tui/**"
  - "otto-backend/*.jsonl"
  - "otto-backend/.otto-sessions/**"
  - "otto-backend/memory.db"
  - "otto-backend/package.json"
  - "otto-backend/package-lock.json"
  - "otto-backend/tsconfig.json"
  - "otto-frontend/.com.microsoft.*"
  - "otto-frontend/.gitignore"
  - "otto-frontend/.oxlintrc.json"
  - "otto-frontend/.vscode-cpptools*/**"
  - "otto-frontend/README.md"
  - "otto-frontend/dist/**"
  - "otto-frontend/package.json"
  - "otto-frontend/package-lock.json"
  - "otto-frontend/public/**"
  - "otto-frontend/src/**/*.css"
  - "otto-frontend/src/assets/**"
  - "otto-frontend/tsconfig*.json"
  - "storage/**"
  - "package.json"
  - "package-lock.json"
  - "tsconfig.json"
  - "README.md"
  - "TOOL_EXECUTION_GUIDE.md"
  - "to-rethink.md"
  - "result.txt"
  - "quick-start.ts"
---

# Otto Code

Otto Code is an agentic platform built on top of the Pi coding agent SDK (`@mariozechner/pi-coding-agent`). It wraps the SDK in clean TypeScript classes so you can configure an agent once, run it repeatedly, wire several agents together into workflows, and stream events to a terminal or a web frontend.

This wiki documents two parts of the repository. The `agents/` folder contains the platform's building blocks: the core agent wrapper, sub-agents, MCP bridging, and a graph workflow engine. The `otto-backend/` and `otto-frontend/` folders contain the full-stack web UI: an Express/Mongo backend and a React frontend for managing projects, agents, and workflows. Other parts of the repository (the TUI, the MCP servers, examples) are not yet documented here.

## How to run

- `npm install` — install dependencies.
- `npm run build` or `npm run typecheck` — type-check the TypeScript (`tsc --noEmit`).
- `npm run example:*` — run the included examples (require an Anthropic API key).

## Parts

- [Agents](agents/entry.md) — the building blocks of the platform: the core agent, sub-agents, MCP, and workflows.
- [Web App](otto-app/entry.md) — the full-stack browser UI: an Express/Mongo backend and a React frontend for projects, agents, chat, and workflows.

## How the parts connect

The core [`PiAgent`](agents/pi-agent.md) wraps the SDK and is the base for everything. [`RawPiAgent`](agents/raw-pi-agent.md) extends it to take full control of the system prompt, which is what the higher-level patterns use. [`Workflow`](agents/workflow.md) builds a graph of `RawPiAgent`s connected by interface nodes. [`mcp-bridge`](agents/mcp-bridge.md) is the low-level MCP client the agent uses for MCP servers.

The [Web App](otto-app/entry.md) sits on top of these pieces: its [backend](otto-backend.md) instantiates `RawPiAgent`s to power one-on-one chat, and its [workflow service](otto-backend-workflows.md) builds the same `Workflow`/`AgentsStorage`/`InterfaceStorage` objects to run multi-agent graphs. The [frontend](otto-frontend.md) renders those agents' SSE events and lets users build workflow graphs visually.
