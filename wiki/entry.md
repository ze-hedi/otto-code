---
title: Otto Code
sources:
  - agents/
  - agent_loop/
  - tui/
  - otto-backend/
  - otto-frontend/
last_commit: 8989b409e4a17f8bcecd8940e7b22aa3ee02cad7
last_updated: 2026-12-31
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

Otto Code is an agentic platform for running coding agents from a terminal or a browser. It contains two independent agent implementations — one built on the Pi coding agent SDK (`@mariozechner/pi-coding-agent`) and one written from scratch — plus a terminal UI, an Express control plane, a React web UI, and the per-project runtime pods that do the actual agent work.

This wiki documents four parts of the repository: the `agents/` folder (the Pi-SDK building blocks), the `agent_loop/` folder (the from-scratch loop and everything it ships with), the `tui/` folder (the terminal UI that drives `agent_loop/`), and the web app (`otto-backend/` + `otto-frontend/`). Other parts of the repository — the `runtime/` and `observability/` pod servers, the MCP servers, the examples and the `specs/` planning documents — are not yet documented here.

## How to run

- **Terminal UI:** `cd tui && npm install`, then `npm start`, or `npm link` and run `otto` with `--agent coding-agent.json` from the project you want the agent to work in. Sessions are written to `.otto-sessions/`; a provider API key is needed in the repo-root `.env`.
- **Web app:** `cd otto-backend && npm install && npm run dev` starts Express on port 4000 against MongoDB (`MONGO_URI`); `cd otto-frontend && npm install && npm run dev` starts the Vite dev server, which calls `http://${OTTO_NODE_ADDR}`. Agent execution is delegated to a Kubernetes pod per project, so the backend needs a cluster (see [Backend](otto-app/backend.md)).
- **Shared:** `npm install` at the repository root, then `npm run build` or `npm run typecheck`, and `npm run example:*` for the Pi-SDK examples (they need an Anthropic API key).

## Parts

- [Agents](agents/entry.md) — the Pi-SDK building blocks: the core agent, sub-agents, MCP, workflows.
- [Agent loop](agent-loop/entry.md) — the from-scratch loop: providers, tools and permissions, skills, MCP, sessions, compaction, patterns.
- [TUI](tui.md) — the terminal UI: startup and config, transcript rendering, approvals, `/agents` and `/stats` panels.
- [Web App](otto-app/entry.md) — the Express/Mongo control plane and the React frontend for projects, agents, chat, workflows, knowledge graphs and observability.
- [Configuration](configuration.md) — which file or environment variable controls what.

## How the parts connect

The two agent implementations are separate and share no code. The [`agents/`](agents/entry.md) folder wraps the Pi SDK: `PiAgent` is the base class, [`RawPiAgent`](agents/raw-pi-agent.md) takes full control of the system prompt, [`Workflow`](agents/workflow.md) builds a graph of `RawPiAgent`s, and [`mcp-bridge`](agents/mcp-bridge.md) is the low-level MCP client. That folder is what the [runtime](otto-app/backend.md) pods use, and therefore what the web app runs.

The [`agent_loop/`](agent-loop/entry.md) folder is a self-contained loop with its own provider adapters, tool set, permission checks, session files and compaction. It is imported only by the [TUI](tui.md), which drives one `AgentRuntime` and renders its events.

The [web app](otto-app/entry.md) sits on top of the Pi-SDK side. Its [backend](otto-app/backend.md) keeps configuration and metadata in MongoDB, creates one Kubernetes pod per project to run that project's agents and workflows, and reverse-proxies HTTP and SSE requests to it; the pods call back on internal routes because they have no database access. The [frontend](otto-app/frontend.md) renders the backend's REST and SSE endpoints and lets users build workflow graphs visually.
