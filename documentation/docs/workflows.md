# Workflows

A workflow connects several agents of the project so they work as a team: one agent splits a
task, others work on the parts in parallel, another one puts the results together. You draw
the workflow on a canvas, **compile** it, then chat with it.

A workflow is built from the project's [agents](agents.md). Create the agents you need
first, or create them from the canvas as you go.

## Key ideas

A workflow has two kinds of blocks:

- **Agents**: the agents of your project.
- **Interfaces**: the hand-offs between agents. Agents never connect directly: an arrow
  always goes **agent → interface → agent**.

An interface gives the agent before it a hand-off tool. When that agent is done, it calls the
tool to pass its work on, which ends its turn. The interface also tells each agent who its
neighbours are, using their **descriptions**, so write good agent descriptions.

There are four interfaces:

| Interface | Shape | The agent before it... | Use it to |
| --- | --- | --- | --- |
| 🔀 **Delegate** | One → Many | writes a list of tasks, each addressed to one of the next agents | split a job across specialists |
| ➡️ **Forward** | One → One | passes its result to the next agent | chain two steps |
| 🔃 **Accumulate** | Many → One | each of several agents sends its result to the same next agent | merge parallel results |
| 🔂 **Route** | One → one of many | picks exactly one of the next agents and passes it the context | send a request to the right specialist |

An agent placed before a **Route** becomes a pure router: it chooses where the request goes
and does not try to solve it.

## The workflows page

Open a project, then click **Workflows**. The page lists the project's workflows.

- Click **+ New workflow**, give it a **Name** (and optionally a **Description**), and
  create it.
- Click a workflow to open it. A popup lists its saved **sessions** (past runs). Pick one to
  continue it, or click **New session** to start fresh. If the workflow is running, a banner
  *"Workflow is running..."* takes you back to it.
- A saved workflow opens with the **Compile Workflow** dialog already showing (see
  [Compile](#compile)). To look at or change the graph first, close it with **✕**: **No**
  also compiles, just without approvals.
- The bin icon deletes a workflow.

## The workflow builder

![The workflow builder](img/workflow.png)

The screenshot shows a two-step workflow: the *wiki agent* updates the project's wiki, then a
**Forward** hands its result to the *knowledge graph creator*, which updates the graph.

The builder has a header, a sidebar on the left and the canvas.

**Header**: **← Back** to the list, the workflow name, **Compile**, and **Clear** (empties the
canvas).

**Sidebar** (◀ / ▶ folds it):

- **Agents**: every agent of the project, with its model. Drag one onto the canvas to add it.
  **+ Create Agent** opens the [agent form](agents.md#create-an-agent) without leaving the
  page.
- **Interfaces**: Delegate, Forward, Accumulate and Route. Drag one onto the canvas.

**Canvas**:

| To... | Do this |
| --- | --- |
| Add a block | Drag it from the sidebar. |
| Move a block | Drag it. |
| Connect two blocks | Drag from a block's handle (the dot on its left or right side) to another block's handle. |
| Remove a connection | Click the arrow. |
| Remove a block | Click the **x** on the block. |
| See an agent's settings | Click the agent. A read-only copy of its form opens. |
| Edit an interface's wording | Click the interface (see [Fine-tune an interface](#fine-tune-an-interface)). |
| Pan / zoom | Drag the empty canvas / use the mouse wheel. |

## Build a workflow, step by step

The example below reviews a CV: one agent reads the CV and splits the analysis between two
specialists, then a third agent writes the final report.

```
                          ┌──────────────────┐
                     ┌──▶ │ technical_analyst│ ──┐
┌──────────┐  ┌──────┴─┐  └──────────────────┘   │  ┌────────────┐  ┌───────────────┐
│ cv_reader│─▶│Delegate│                         ├─▶│ Accumulate │─▶│ report_writer │
└──────────┘  └──────┬─┘  ┌──────────────────┐   │  └────────────┘  └───────────────┘
                     └──▶ │soft_skill_analyst│ ──┘
                          └──────────────────┘
```

1. **Create the agents.** In the [Agents](agents.md) section (or with **+ Create Agent** in
   the sidebar), create `cv_reader`, `technical_analyst`, `soft_skill_analyst` and
   `report_writer`. Give each a clear description, such as "assesses technical skills from a
   CV".
2. **Place them.** Drag the four agents onto the canvas, left to right.
3. **Add the hand-offs.** Drag a **Delegate** between `cv_reader` and the two analysts, and an
   **Accumulate** between the analysts and `report_writer`.
4. **Connect.** `cv_reader` → Delegate; Delegate → each analyst; each analyst → Accumulate;
   Accumulate → `report_writer`.
5. **Compile** (see below).
6. **Run.** Send the CV in the chat panel and watch each agent work in turn.

## Compile

Click **Compile**. A dialog asks:

> *Enable human-in-the-loop guardrails on interface transitions?*

- **Yes**: each time an agent hands off, the run pauses on an approval card. You read what
  it is passing on and **Approve** or **Reject** it.
- **No**: hand-offs go through on their own.

Compiling checks the graph. If something is wrong, a **Compilation Error** popup explains it,
for example:

- *Forward: expected 1 output but got 2.* — a Forward links exactly one agent to exactly one
  agent;
- *Delegate: expected 1 input but got 0.* — every Delegate, Forward and Route needs exactly
  one agent before it; an Accumulate needs exactly one agent after it;
- *Cycle detected in workflow graph* — arrows must not loop back.

A successful compile saves the graph and splits the screen: canvas on one side, chat on the
other.

!!! note "Sessions and changes"
    If you opened an existing session and the graph's structure (its agents and connections)
    has not changed, compiling continues that session with each agent's history. If you
    changed the structure, compiling starts a new session; the old one is kept. Moving blocks
    around does not count as a change.

## Run and chat

The chat panel has one **tab per agent**. A dot marks the agents working right now.

- Type a message in *"Send a message to start the workflow..."*. It goes to the selected
  agent (by default the first one), which runs, hands off, and the next agents follow.
- Agents at the same depth run **in parallel**; the next depth starts when they are done.
- Click a tab to read what that agent did: its thinking, tool calls, hand-offs and
  approvals, shown as in the [agent chat](agents.md#chat-with-an-agent).
- Select a later agent's tab and send a message to **re-run from that agent**: only it and
  the agents after it run again. Useful to retry the end of a workflow without redoing the
  start.
- **Workflow complete** appears when the last agent has finished. The stats button shows the
  session's tokens and cost.
- ▶ folds the chat panel to give the canvas more room.

You can leave the page while a workflow runs; reopen it from the workflows list to reattach.

## Fine-tune an interface

Click an interface on the canvas to change the words the agents see:

| Field | What it changes |
| --- | --- |
| **Tool Description** | How the hand-off tool is described to the agent before the interface. |
| **Prompt Snippet** | Extra text added to that agent's prompt about the hand-off. |
| **Prompt Guidelines** | Rules, one per line, on when and how to hand off. |
| **Tool Parameter Descriptions** | What each field of the hand-off should contain: the task and target agent for Delegate, the result for Forward, and so on. |

Leave a field empty to keep the default shown in grey. Changes are saved right away.

!!! warning
    These settings apply to **every interface of that type** in the workflow: editing one
    Delegate changes all the Delegates of this workflow.

## Rules to keep in mind

- Always put an interface between two agents. An agent linked straight to another agent
  never runs, because it receives no hand-off.
- Give an agent a single incoming interface. If it has several, it only reads the first.
- After a **Delegate** or a **Route**, every next agent receives the full hand-off (all the
  tasks, or the routing decision) and picks out its own part. Say so in their system prompts,
  e.g. "Only handle the tasks addressed to you."
- An agent whose interface received nothing is skipped. This is what makes a Route send work
  to only one branch.
