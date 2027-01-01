# meri-code-web-agents-and-sidebar

**Goal:** Turn the meri-code web viewer (meri-code-web, launched by `meri-code --webview`) into a small multi-view app with a left navigation rail: a new read-only "Agent Cards" view that lists the default agent cards of agents-cards/*.json as otto-frontend-style cards with a full read-only details panel, plus the existing Knowledge Graph view one click away. Agent Cards is the landing view. Nothing becomes editable: the web app stays read-only and writes nothing. After the code lands, the repository's knowledge graph (otto_agents) is brought up to date so it covers the new files.

## Assumptions

- Scope of 'default agent cards': the four JSON cards in agents-cards/ resolved by defaultAgentPaths() (coding-agent, kg-creator, planner, wiki-agent). `--webview` keeps rejecting any other argument, so `--agent <file> --webview` is NOT supported and the usage string stays byte-identical.
- Transport: the CLI writes a snapshot JSON file and passes its path in env var MERI_AGENT_CARDS_FILE; a Vite dev-server middleware serves it at GET /agent-cards. No new server process, no new npm dependency in either package, no change to the /kg proxy or port 5180.
- The cards show the TUI's validated and defaulted config (`withRepo(loadAgentConfig(path), repo)`): builtInTools defaulted, skills/playground resolved against the card file, {{REPO}} substituted — not raw JSON text.
- The meri-code card has no `status` and no `created_at` field, so the otto-frontend card fields status-dot and time-ago are dropped. The agent name comes from the card file name (agentName()).
- Navigation is hand-rolled (no react-router, no new dependency): view state lives in the URL query `?view=agents|kg`. Default view is agents, except when the URL carries `graph` and no `view` (deep link to the graph). Switching views preserves all other query params, notably `graph`.
- The Knowledge Graph page keeps its own KgSidebar untouched; the app rail is a narrow (≈60px) icon column to the left of it, so the graph page shows two sidebars side by side.
- Styling stays plain CSS with design tokens from meri-code-web/src/styles/index.css; new classes use an `ag-` prefix. Icons are inline SVG — no icon library is added.
- otto-frontend is untouched. The kg/model.ts, kg/layout.ts, kg/geometry.ts and Kg* components in meri-code-web are byte-identical copies of otto-frontend's and must not be edited by this work.
- The webview remains dev-server only: a produced `npm run build` bundle will not serve /agent-cards. That is accepted and out of scope.
- No new automated browser test infrastructure is added to meri-code-web (it has no test script today); verification is typecheck, build, and curl against the dev server.
- The knowledge graph update covers the whole drift, not just this feature: otto_agents is 23 commits behind HEAD (64 changed source files, 87 stale classes) and meri-code-web/ has 0 classes in it today, so meri-code-web/src is added as a new top-level path. The graph server on localhost:8100 is expected to be reachable; if it is down the task starts it per mcp/servers/knowledge-graph/README.md.

## Architecture impact

Two parts of the repo move together.

A. The web viewer
1. tui/src/cli.tsx (`webview()`, lines 39-47) — it currently spawns `npx vite --open` with OTTO_REPO. It gains reading the default agent cards and passing them to the dev server through a new env var MERI_AGENT_CARDS_FILE. It must never fail because of a bad card file (the graph viewer has to keep working). Public contract of tui/src/agent-config.ts (`cliPathsFromArgs`, USAGE, `defaultAgentPaths`, `loadAgentConfig`, `withRepo`, `agentName`) is reused, not changed.
2. meri-code-web/vite.config.ts — gains a dev-server middleware exposing GET /agent-cards (same origin as the page, so no proxy rule). Existing globals __OTTO_REPO__/__KG_URL__, port 5180 and the /kg proxy stay as they are.
3. meri-code-web frontend — main.tsx stops mounting KnowledgeGraphPage directly and mounts a new App shell (view switch + AppSidebar rail). KnowledgeGraphPage is mounted as a view and keeps its whole internal state, its KgSidebar and its `?graph=` handling; only its `chooseGraph` URL write is widened so it no longer wipes the `view` param. New: src/agents/* (types, page, card, details panel) and styles/App.css + styles/AgentsPage.css. styles/app.css changes `.wf-page` from `height: 100vh` to `height: 100%` because the shell now owns the viewport height.

B. The knowledge graph
The graph `otto_agents` (source_root /home/bouchehdahed/code/otto_code, server http://localhost:8100, MCP mounts /mcp, /mcp-extractor, /mcp-reader) stores TypeScript nodes for agent_loop, tui, otto-backend, otto-frontend, runtime, observability_tool, agents, common, observability — and nothing for meri-code-web. The update is class-driven: open_graph(source_root) → graph_status → list_classes(files=changed) → upsert_class / delete_class → finalize_graph(commit, paths). finalize_graph's default `paths` are the graph's own top-level dirs, so meri-code-web/src has to be passed explicitly or it is never checked for missing classes, and the commit is only recorded (marking the graph synced) once the run is complete.

New data interface (fixed by this plan, agents must match it exactly):
  File written by the CLI (path in env MERI_AGENT_CARDS_FILE):
    AgentCardsSnapshot = { repo: string, cards: AgentCardEntry[] }
    AgentCardEntry = { name: string, file: string, config: CliAgentConfig }   // loaded ok
                   | { name: string, file: string, error: string }            // failed to load
  HTTP: GET /agent-cards  ->  200 application/json
    AgentCardsResponse = { repo: string, cards: AgentCardEntry[] }  (same JSON; `error?: string` at the top level when the snapshot file is missing/unreadable, with cards: [], repo: __OTTO_REPO__)
  Where CliAgentConfig (tui/src/agent-config.ts:57) is: model, systemPrompt, description?, guidelines?, maxTokens?, contextWindow?, generation?, skills?, builtInTools, permissions{ask,allowBash,denyBash}, mcpServers?, subagents?. The frontend re-declares it as AgentCardConfig in meri-code-web/src/agents/types.ts (do not import from tui — different TS project, and never copy otto-frontend's differently-shaped AgentDoc).

Existing behaviour that must not break: `meri-code --webview` still starts the same Vite server on 5180; the Knowledge Graph still selects the graph by source_root === __OTTO_REPO__, still reads `?graph=`, still stores layout in localStorage under `meri-code-web:layout:<graph>`, and still polls /kg/graphs/<name>/overview. tui/tests/agent-config.test.ts (usage string, --webview arg rejection) must still pass. Readers of the graph (the planner and explorer agents use /mcp-reader) must keep working, so node kinds, naming (qualified_name `<file stem>::<name>` for TS services) and file:line accuracy must follow the existing conventions.

## Risks

- Making 'meri-code --webview' load agent cards can newly break the graph viewer if a card file is invalid. Mitigation is fixed in the plan: collectAgentCards never throws; a bad card becomes an `error` entry rendered on its card and the other cards plus the graph still work.
- Changing `.wf-page` from 100vh to 100% inside the new shell can break the knowledge-graph layout (its canvas is absolutely positioned, it has its own pan/zoom and a full-height .wf-body flex layout). Wrong assumption shows up as a collapsed or double-scrolled graph canvas — the riskiest visual change, so the shell task is done before the page task and must be checked on the graph view.
- The knowledge graph update is the heaviest and least safe step: 64 changed files / 87 stale classes plus a brand-new top-level path (meri-code-web/src). A wrong `file:line` makes upsert_class reject the payload, deleting the wrong node loses a class other agents read, and `finalize_graph(commit=HEAD)` on an incomplete run silently hides real changes from graph_status forever after. Mitigation: the task is last, scoped by graph_status and list_classes(files=...), and must finalize with no commit if gaps remain.
- The graph server on localhost:8100 or its Memgraph may be down when T4 runs; the task starts it per the README and reports rather than half-writing the graph.
- KnowledgeGraphPage.chooseGraph() does `window.history.replaceState(null, '', `?graph=...`)`, which would drop `view=kg` and bounce the user back to the agent cards every time they switch graph. Fixed explicitly in the shell task.
- Type drift: CliAgentConfig in tui/src/agent-config.ts and the re-declared AgentCardConfig in meri-code-web/src/agents/types.ts are two hand-written copies (a pattern this repo already repeats three times in otto-frontend). A field rename on one side silently renders blank in the UI; the details panel must render every field of the snapshot, and T1's snapshot test pins the shape.
- If /agent-cards answers a 4xx/5xx or is missing (for example the env var is not set, or the page was loaded from a built bundle), the page must say so plainly instead of showing an empty grid with no explanation.
- Reaching for otto-frontend's card records (AgentDoc, camelCase differences) instead of the meri-code card shape would produce a card that renders nothing; the plan pins the meri-code field names.
- Editing the meri-code-web copies of kg/*.ts or Kg*.tsx would silently diverge them from the byte-identical otto-frontend originals. The tasks say to leave them alone.

## T1: Serve the default agent cards to the webview (CLI snapshot + Vite /agent-cards endpoint)

**Agent:** coding-agent · **Depends on:** nothing

### Goal

Make the agent cards reachable over HTTP from the page: `meri-code --webview` writes a snapshot of the default agent cards and the meri-code-web dev server serves it at GET /agent-cards. This is the data contract every later task builds on, so it goes first.

### Context

Repository: /home/bouchehdahed/code/otto_code. Read first: tui/src/cli.tsx (webview() at lines 39-47, the agentPaths/defaultAgentPaths usage at 107-110), tui/src/agent-config.ts (agentName ~line 155, defaultAgentPaths ~line 160, loadAgentConfig ~line 185, withRepo, and the CliAgentConfig interface at lines 57-71), tui/package.json (scripts typecheck/test), tui/tests/agent-config.test.ts (the existing arg-contract test, which must keep passing), meri-code-web/vite.config.ts, meri-code-web/package.json, agents-cards/*.json (the four default cards).

Decisions already made (do not change them):
- The snapshot carries the VALIDATED and DEFAULTED config, built with the TUI's own helpers: `withRepo(loadAgentConfig(path), repo)`. Paths in the config (skills, subagent playground) are therefore already resolved and {{REPO}} already substituted. The frontend renders it as-is.
- Transport is a JSON snapshot file whose path the CLI passes in the env var MERI_AGENT_CARDS_FILE; the Vite dev server reads that file per request, so editing a card and reloading the page picks it up. No new npm dependency in either package, no extra server process, no change to port 5180, the /kg proxy, or the __OTTO_REPO__/__KG_URL__ globals.
- `--webview` still takes no other argument: do not touch cliPathsFromArgs, USAGE or the existing tests.

Interface to implement exactly:
1. New file tui/src/agent-cards.ts exporting:
   type AgentCardEntry = { name: string; file: string; config: CliAgentConfig } | { name: string; file: string; error: string }
   interface AgentCardsSnapshot { repo: string; cards: AgentCardEntry[] }
   collectAgentCards(paths: string[], repo: string): AgentCardsSnapshot   // NEVER throws: a card that loadAgentConfig rejects becomes { name, file, error: <message> }; name is agentName(path), file is the resolved absolute path
   writeAgentCardsSnapshot(paths: string[], repo: string, file: string): string  // writes the snapshot as JSON to `file` and returns that path
2. tui/src/cli.tsx webview(repo): build the snapshot from defaultAgentPaths() and write it to join(tmpdir(), 'meri-code-web-agent-cards.json') (overwritten on each start), then pass MERI_AGENT_CARDS_FILE=<that path> in the spawn env alongside OTTO_REPO. webview() must still start when agents-cards/ is missing or a card is invalid.
3. meri-code-web: a Vite plugin (inline in vite.config.ts is fine, or a sibling file imported there) whose configureServer(server) adds a middleware answering GET /agent-cards with 200 application/json and no-cache, body = the parsed snapshot file. Any other request falls through with next(). When MERI_AGENT_CARDS_FILE is unset, or the file is missing or unparsable, answer 200 with { repo: <the repo constant from vite.config.ts>, cards: [], error: '<one-line human-readable message>' } rather than a 4xx/5xx, so the page can show a sentence. Non-GET on /agent-cards: 405.
4. New test tui/tests/agent-cards.test.ts using node:test (the suite runs with `node --import tsx --test tests/*.test.ts`): point collectAgentCards at a temp dir holding one valid card and one invalid card, and assert the valid entry has a config with builtInTools and a substituted {{REPO}}, and that the invalid entry is an { name, file, error } entry while collectAgentCards still returns.

### Limits

Do not change cliPathsFromArgs, the USAGE string, or tui/tests/agent-config.test.ts. Do not add npm dependencies. Do not touch meri-code-web/src/** (another task owns the frontend) — your only meri-code-web file is vite.config.ts (plus an optional new plugin file next to it). Do not touch otto-frontend or otto-backend. Do not change port 5180 or the /kg proxy. Do not add an HTTP server of your own.

### Done when

- `cd tui && npm run typecheck` passes and `cd tui && npm test` passes (existing agent-config tests included, plus the new agent-cards test).
- A card that fails to load does not make `collectAgentCards` throw: the new test proves it with an invalid JSON card.
- `cd meri-code-web && npm run typecheck` passes.
- Serving check: write a snapshot fixture (e.g. `node --import tsx -e "...writeAgentCardsSnapshot(defaultAgentPaths(), '/tmp/repo', '/tmp/cards.json')"` or hand-write the JSON), start `MERI_AGENT_CARDS_FILE=/tmp/cards.json npx vite --port 5199` in meri-code-web, then `curl -s localhost:5199/agent-cards` returns JSON with `repo` and a `cards` array of the expected entries; stop the server afterwards.
- Missing-file check: with MERI_AGENT_CARDS_FILE unset, `curl -s localhost:5199/agent-cards` returns HTTP 200 with `cards: []` and a non-empty `error` string.

## T2: App shell with a left navigation rail and ?view= routing

**Agent:** coding-agent · **Depends on:** T1

### Goal

Give meri-code-web an app shell: a narrow left rail that switches between the new Agent Cards view (landing) and the existing Knowledge Graph view, with the view held in the URL. This proves the risky part — the graph page fitting inside a shell that owns the viewport height — before any agent-card UI exists.

### Context

Repository: /home/bouchehdahed/code/otto_code, package meri-code-web (React 19 + TS + Vite, no router, plain CSS). Read: meri-code-web/src/main.tsx, meri-code-web/src/KnowledgeGraphPage.tsx (the component starts ~line 79; chooseGraph ~line 83 does `window.history.replaceState(null, '', `?graph=${enc(graph)}`)`; the render shell is `<div className="wf-page kg-page">` with `.wf-header` and `.wf-body` from ~line 764), meri-code-web/src/styles/app.css (currently `.wf-page { height: 100vh }`), meri-code-web/src/styles/index.css (design tokens — reuse them, do not add new ones), meri-code-web/src/styles/WorkflowPage.css and KnowledgeGraphPage.css (the wf-*/kg-* shell classes), meri-code-web/src/components/KgSidebar.tsx (how the existing sidebar looks) and otto-frontend/src/components/Sidebar.tsx for a reference nav style.

Decisions already made:
- No router dependency. View is a URL query param `?view=agents|kg`. Effective view = the `view` param when it is one of the two, else `kg` when the URL carries a `graph` param and no `view` param, else `agents` (Agent Cards is the landing view). Switching views updates the URL with window.history.replaceState and PRESERVES every other query param (notably `graph`).
- The Knowledge Graph page keeps its own KgSidebar and all of its internal state. The rail is a separate, narrow (~60px) column to the left of it, so the graph view shows two sidebars side by side.
- The rail has two entries, "Agent Cards" and "Knowledge Graph", each an inline SVG icon plus a short label, with a title tooltip and aria-current on the active one. No icon library.

Work:
1. New meri-code-web/src/App.tsx: owns the view state from the URL, renders <AppSidebar .../> plus the active view inside `.app-main`.
2. New meri-code-web/src/components/AppSidebar.tsx and meri-code-web/src/styles/App.css: `.app-shell { display:flex; height:100vh }`, `.app-main { flex:1 1 auto; min-width:0; height:100% }`, plus rail styling using the tokens from index.css.
3. meri-code-web/src/styles/app.css: `.wf-page { height: 100% }` so a page fills the shell instead of the viewport (update the comment above it, which currently says there is no app shell).
4. meri-code-web/src/main.tsx: mount <App/> instead of <KnowledgeGraphPage/>.
5. meri-code-web/src/KnowledgeGraphPage.tsx: make chooseGraph set only the `graph` param (build from new URLSearchParams(window.location.search) and set('graph', ...)) so it no longer drops `view=kg`. Nothing else in that file changes.
6. Create a placeholder meri-code-web/src/agents/AgentsPage.tsx exporting `export function AgentsPage()` that renders a one-line "Agent cards" placeholder — the next task replaces this file, it only exists so the shell compiles and the view can be exercised now.

### Limits

Do not implement the agent cards themselves (no fetching, no card markup, no card CSS) — the next task owns meri-code-web/src/agents/** and styles/AgentsPage.css. Do not create the /agent-cards endpoint or touch the tui package. Do not modify kg/model.ts, kg/layout.ts, kg/geometry.ts, components/Kg*.tsx, or the existing kg-*/wf-* layout rules other than the one `.wf-page` height change. Do not change tokens in styles/index.css. Do not add npm dependencies. Do not touch otto-frontend.

### Done when

- `cd meri-code-web && npm run typecheck` and `cd meri-code-web && npm run build` pass.
- `npm run dev` in meri-code-web serves the app; loading http://localhost:5180/ (no query) shows the rail with Agent Cards active and the placeholder page; clicking Knowledge Graph switches to the graph page with `?view=kg` in the URL; reload keeps the view.
- Deep links work: `?graph=<some graph>` with no `view` opens the graph view; `?view=kg&graph=<g>` and `?view=agents` both behave as specified.
- On the graph view, switching the graph in the page's own graph <select> keeps `view=kg` in the URL (no bounce back to Agent Cards), and the graph canvas still fills the window with no double scrollbar and no collapsed canvas — the pan/zoom, KgSidebar, details panel and localStorage layout restore still work.
- The graph view visually shows the narrow rail on the far left and the KgSidebar next to it, both full height.

## T3: Agent Cards page: card grid + full read-only details panel

**Agent:** coding-agent · **Depends on:** T2

### Goal

Replace the placeholder with the real read-only Agent Cards view: a grid of cards modeled on otto-frontend's agent cards, and a slide-over details panel showing every field of the agent card config. Read-only — no editing, no saving, no deleting anywhere.

### Context

Repository: /home/bouchehdahed/code/otto_code, package meri-code-web (React 19 + TS + Vite, plain CSS, no state library, no test script). Read first: meri-code-web/src/agents/AgentsPage.tsx (the placeholder you replace), meri-code-web/src/App.tsx and App.css (the shell and rail from the previous task), meri-code-web/src/styles/index.css (design tokens — reuse, do not add), meri-code-web/src/components/KgDetailsPanel.tsx + styles/KnowledgeGraphPage.css (how a side panel already looks in this app), and the visual reference in otto-frontend: src/pages/AgentsListPage.tsx lines 294-358 (the card JSX) and src/pages/AgentsListPage.css lines 56-195 (the card CSS), src/pages/ChatPage.tsx lines 485-600 and src/pages/ChatPage.css lines 566-940 (the read-only details slide-over and its .detail-field/.detail-label/.detail-value/.detail-chip classes).

Data contract (implemented by the earlier tasks; do not change it):
  GET /agent-cards (same origin as the page, no /kg prefix) -> 200 JSON
  { repo: string, cards: AgentCardEntry[], error?: string }
  AgentCardEntry = { name: string, file: string, config: AgentCardConfig } | { name: string, file: string, error: string }
  AgentCardConfig mirrors tui's CliAgentConfig (tui/src/agent-config.ts:57-71), already defaulted and with {{REPO}} substituted:
    model: string; systemPrompt: string; description?: string; guidelines?: string[]; maxTokens?: number; contextWindow?: number;
    generation?: { reasoningEffort?: 'none'|'minimal'|'low'|'medium'|'high'|'xhigh'|'max'; temperature?: number; topP?: number; topK?: number; thinking?: { type: 'enabled'; budgetTokens?: number } | { type: 'disabled' }; [other provider generation fields] };
    skills?: string[];  builtInTools: string[];  permissions: { ask: string[]; allowBash: string[]; denyBash: string[] };
    mcpServers?: Record<string, { url: string; callTimeoutMs?: number }>;
    subagents?: Array<{ name: string; description: string; model: string; systemPrompt: string; playground: string; guidelines?: string[]; reasoningEffort?: string; maxTokens?: number; contextWindow?: number; builtInTools?: string[]; skills?: string[]; permissions?: { ask: string[]; allowBash: string[]; denyBash: string[] }; mcpServers?: Record<string, { url: string; callTimeoutMs?: number }> }>
  There is NO status and NO created_at field — the card has no status dot and no time-ago.

Work:
1. New meri-code-web/src/agents/types.ts: the types above plus `const API = '/agent-cards'`.
2. meri-code-web/src/agents/AgentsPage.tsx: fetch on mount, show loading / fetch-error (mention the /agent-cards endpoint and the MERI_AGENT_CARDS_FILE env var in the error text) / top-level `error` string / empty-list states, then a scrolling grid of cards. Clicking a card selects it and opens the details panel; Escape and the panel's close button deselect. Keep the header consistent with the graph page's wf-header look (title, a small count like "4 agent cards", and the repo path from the response).
3. meri-code-web/src/agents/AgentCard.tsx: name, model, description, tool chips (builtInTools plus each MCP server name suffixed "(MCP)", plus ask_user/submit_plan if present), a reasoning-effort chip when generation.reasoningEffort is set, and a subagent count. An entry carrying `error` renders as an error card showing its name, file and the message, and is not clickable.
4. meri-code-web/src/agents/AgentDetailsPanel.tsx: read-only slide-over from the right, sections in a stable order — name, model, description, reasoning effort / generation settings, maxTokens, contextWindow, builtInTools chips, skills, MCP servers (name + url + callTimeoutMs), permissions (ask / allowBash / denyBash, omitting empty groups), guidelines, subagents as expandable blocks with their own fields incl. their systemPrompt in a dark <pre>, the agent's systemPrompt in a dark <pre>, and the card file path in mono at the bottom. Every field of AgentCardConfig and of each subagent must render somewhere; render nothing at all for absent optional fields. No inputs, no save/edit/delete buttons — a close button only.
5. New meri-code-web/src/styles/AgentsPage.css with `ag-` prefixed classes, adapting the otto-frontend card and detail classes to the tokens in index.css (surface, border, accent, mono, radius, shadow).

### Limits

Read-only: no form inputs, no mutate calls, no POST/PUT/DELETE, nothing written to disk or localStorage. Do not rename or change the /agent-cards contract or the shell/rail from the previous task. Do not modify styles/index.css tokens, kg/**, components/Kg*.tsx, KnowledgeGraphPage.tsx, vite.config.ts or anything in tui/. Do not copy files into otto-frontend (it has its own, different, Mongo-backed agent model). Do not add npm dependencies (no icon library, no state library, no CSS framework).

### Done when

- `cd meri-code-web && npm run typecheck` and `cd meri-code-web && npm run build` pass.
- With the dev server running and a card snapshot served (start `meri-code --webview` from a repo, or set MERI_AGENT_CARDS_FILE to a snapshot and run `npx vite` in meri-code-web), the default route shows one card per card in the snapshot (four for agents-cards/), each showing name, model, description, tool chips and subagent count.
- Clicking a card opens the details panel showing systemPrompt, guidelines, permissions, skills, mcpServers, generation/effort and the expandable subagents; Escape closes it; the Knowledge Graph view is unaffected.
- The page contains no input, textarea, select or contenteditable element, and no edit/delete/save button.
- Failure states are exercised and readable: with MERI_AGENT_CARDS_FILE unset so /agent-cards returns cards: [] plus an error, the page shows that message rather than an empty grid; also check the fetch-error path (make /agent-cards return 404 or stop the dev server).
- The new .ag-* classes do not restyle the graph view (switch views and confirm nothing in kg-*/wf-* changed).

## T4: Bring the otto_agents knowledge graph up to date with the new code

**Agent:** kg-creator · **Depends on:** T1, T2, T3

### Goal

Leave the repository's knowledge graph (otto_agents) matching the working tree again: it is 23 commits behind HEAD with 87 stale classes, and meri-code-web/ currently has zero classes in it, so the new App shell, sidebar and agent-card components from T1-T3 are not in the graph at all. After this task graph_status reports HEAD as the synced commit and the classes of this feature are queryable.

### Context

Repository: /home/bouchehdahed/code/otto_code. Graph server: FastAPI + Memgraph on http://localhost:8100, MCP mounts /mcp (all 10 tools), /mcp-extractor (upsert_class, list_classes, get_class, query_graph), /mcp-reader. Graph name: `otto_agents`, bound to source_root /home/bouchehdahed/code/otto_code — resolve it with open_graph(source_root="/home/bouchehdahed/code/otto_code"), do not invent another graph. The graph is 100% TypeScript (no C++): node kinds are class, interface and service, `qualified_name` for a TS service/component/hook is `<file stem>::<name>`, tests and .d.ts are skipped.

Read before starting: mcp/servers/knowledge-graph/README.md (run commands :17-18, tool table :60-72, update loop :111-112, audit :113-114), mcp/servers/knowledge-graph/agent/knowledge-graph-creator.md ("Update mode" lines 75-86), mcp/servers/knowledge-graph/agent/class-extractor.md, mcp/servers/knowledge-graph/agent/skills/typescript/SKILL.md (node kinds, naming, batching, payload rules).

State at the start (verify it yourself): GET http://localhost:8100/graphs/otto_agents/status -> synced cf97fcf, HEAD 46d8990, 23 commits behind, 64 changed source files, 87 stale classes. If the server is down, start it per README lines 17-18 (`docker compose up -d` then `uv run uvicorn app.main:app --host 127.0.0.1 --port 8100` in mcp/servers/knowledge-graph); if it cannot be started, stop and report instead of writing a partial graph.

The loop (there is no 're-extract files' call — writes are per class):
1. open_graph(source_root=...) and graph_status(graph) for the list of changed files and stale classes.
2. list_classes(graph, files=[...]) over the changed, added and deleted files, to get the classes the graph thinks live there. Files from this feature to make sure you cover: tui/src/agent-cards.ts (new), tui/src/cli.tsx, meri-code-web/src/App.tsx (new), meri-code-web/src/components/AppSidebar.tsx (new), meri-code-web/src/agents/{types.ts,AgentsPage.tsx,AgentCard.tsx,AgentDetailsPanel.tsx} (new), meri-code-web/vite.config.ts and meri-code-web/src/KnowledgeGraphPage.tsx.
3. upsert_class with a full, replaced payload read from the current source (every file:line is verified against the file, and a wrong line rejects the whole payload), delete_class for nodes whose code is gone, rename = delete + add.
4. finalize_graph(graph, commit=<HEAD short sha>, paths=[...]). IMPORTANT: the default `paths` come from the graph's own top-level dirs, so pass the directories to scan explicitly and include `meri-code-web/src` — otherwise the new top-level path is never checked for missing classes. Record the commit only when the run is complete (as the tool text warns); if missing_from_graph still lists real gaps, finalize WITHOUT `commit` and report them.
5. Report: final graph_status, the counts of upserted/deleted classes, anything left unresolved (stubs, missing_from_graph), and whether meri-code-web/src was added as a scanned path.

### Limits

Only the graph changes. Do not edit, create or delete any repository file (no source, no docs, no agents-cards/*.json, no wiki). Do not run finalize_graph with a commit while gaps remain, and never delete a class you did not verify is gone from the source. Do not create a second graph or rename otto_agents; do not switch the graph to C++. Do not touch the graph server's code or its tests.

### Done when

- graph_status(graph='otto_agents') reports synced_commit == the current `git rev-parse --short HEAD` and stale_classes is empty, OR the task's report lists exactly what remains and why, with the commit left unrecorded in that case.
- list_classes(graph='otto_agents', files=['meri-code-web/src/App.tsx', 'meri-code-web/src/components/AppSidebar.tsx', 'meri-code-web/src/agents/AgentsPage.tsx', 'meri-code-web/src/agents/AgentCard.tsx', 'meri-code-web/src/agents/AgentDetailsPanel.tsx', 'tui/src/agent-cards.ts']) returns a node for each of these files.
- get_class on one of the new meri-code-web nodes returns the expected methods/attributes and file:line values that match the current source (`grep -n` spot-check).
- `git status --short` shows no modified or untracked file outside the previous tasks' code changes — the graph work touched no file in the repo.
- Optional but preferred: `uv run python -m scripts.audit otto_agents --sample 20` in mcp/servers/knowledge-graph runs without file:line mismatches.

## T5: Update the wiki pages that describe meri-code-web and the --webview path

**Agent:** wiki-agent · **Depends on:** T1, T2, T3

### Goal

Keep the repository wiki truthful after the feature: the meri-code-web page must describe the app shell, the left rail, the Agent Cards view and the /agent-cards dev endpoint, and the TUI page must mention how --webview now hands the agent cards to the web app.

### Context

Repository: /home/bouchehdahed/code/otto_code. Read the current wiki/meri-code-web.md (it has a frontmatter `sources:` list capped at the files it covers, a Summary line, a 'How it works' flow diagram and a 'Key components' section), wiki/entry.md, and wiki/tui.md. Then read the changed code: tui/src/cli.tsx (webview()), the new tui/src/agent-cards.ts and tui/tests/agent-cards.test.ts, meri-code-web/vite.config.ts, meri-code-web/src/App.tsx, meri-code-web/src/components/AppSidebar.tsx, meri-code-web/src/main.tsx, meri-code-web/src/agents/** (types, AgentsPage, AgentCard, AgentDetailsPanel), meri-code-web/src/styles/app.css and App.css, and the chooseGraph change in meri-code-web/src/KnowledgeGraphPage.tsx.

What to write: update wiki/meri-code-web.md in the wiki's existing voice — add the new files to its `sources:` frontmatter, describe the app shell (rail with Agent Cards and Knowledge Graph views, view held in ?view= with the graph-on-?graph= default rule), the Agent Cards view (read-only card grid plus details slide-over, data from agents-cards/*.json through the TUI loader), and the /agent-cards dev-server endpoint with its MERI_AGENT_CARDS_FILE env var and JSON shape. Update the flow diagram so `meri-code --webview` shows the new steps. In wiki/tui.md, correct/extend whatever it says about the --webview launch so it mentions the card snapshot hand-off. Refresh the `last_commit` frontmatter field if the wiki convention does that (check other pages).

### Limits

Change only Markdown under wiki/. Do not touch any code, config, or the agents-cards/*.json files. Do not claim behaviour you did not read in the code — in particular do not document a built/preview mode serving /agent-cards (only the dev server does).

### Done when

- wiki/meri-code-web.md documents the app shell, the left rail, the two views, ?view= defaulting, the read-only Agent Cards view with its details panel, and the GET /agent-cards endpoint including MERI_AGENT_CARDS_FILE, with every file it mentions present in its `sources:` frontmatter.
- wiki/tui.md's description of `meri-code --webview` matches the current tui/src/cli.tsx.
- No file outside wiki/ was modified (verify with git status).
