# Agents

An agent is one LLM set up for a job: a model, a system prompt that tells it what to do, and
the tools it may use. You chat with it, and it can read and change files in the project's
playground.

Open a project, then click **Agents**.

## The agents page

Each agent is a card showing:

- its **name** and a **status dot** (whether it is working right now);
- its **model**, e.g. `anthropic/claude-sonnet-4-6`;
- its **description**;
- its **tools** as small chips (`read`, `bash`, ...) and when it was created.

The icons on a card:

| Icon | Action |
| --- | --- |
| Pencil | **Edit agent**: open the same form as at creation. |
| Clock | **Version history**: see earlier versions of the agent and restore one. |
| Bin | **Delete agent**. |

The buttons at the top of the page:

| Button | Action |
| --- | --- |
| **+ New Agent** | Open the agent form. |
| **Clone Agent** | Copy an agent from another project into this one (see [Clone an agent](#clone-an-agent)). |
| **Title Sessions** | Give a readable title to every untitled conversation, so sessions are easier to find. |

## Create an agent

Click **+ New Agent** to open the agent form. The screenshot shows it filled in for a real
agent, the *knowledge graph creator*, with **Advanced Settings** open: two tools, an MCP
server and one sub-agent.

![The agent form](img/agent.png)

### Main fields

| Field | What it does |
| --- | --- |
| **Agent Name** | How the agent appears everywhere: cards, chat, workflow canvas. Short and descriptive, e.g. `code-reviewer`. |
| **Description** | One or two sentences on what the agent does. Other agents read it: in a workflow, it is how an agent learns what its neighbours are for. Write it well. |
| **Model** *(required)* | Pick a preset, or choose **Custom...** and type any `provider/model-name`. The provider's API key must be set on the backend. |
| **System Prompt** | The agent's instructions: its role, how it should work, what it must not do. This is the most important field. |
| **Playground Directory** | Locked to the project's playground. The agent's tools run in this folder. |
| **Skills** | Chips for the skill folders found in `<playground>/.skills/`. Click a chip to give that skill to the agent. A skill is a folder of instructions (and sometimes scripts) the agent can load when it needs it. |
| **Thinking Level** | How much the model reasons before answering: `off`, `low`, `medium`, `high`, `xhigh`. Higher is slower and costs more, and helps on hard tasks. |

### Tools

Click a chip to toggle a tool on (✓) or off (+):

| Tool | Lets the agent |
| --- | --- |
| `read` | Read files in the playground. |
| `bash` | Run shell commands in the playground. |
| `edit` | Change parts of existing files. |
| `write` | Create or overwrite files. |
| `clarify` | Stop and ask you questions in a small form before going on. |

Give an agent only the tools its job needs. A reviewer that only reads code needs `read`
(and maybe `bash` to run `git` or `grep`), not `edit` or `write`.

### Tool Guardrails

Turn on **Tool Guardrails** to approve the agent's risky actions yourself. When the agent
calls `bash`, `write` or `edit`, the chat shows an approval card with the arguments, and the
call waits until you click **Approve** or **Reject** (you can add a comment to explain a
rejection). `read` never needs approval.

Turn it on while you are still testing an agent's prompt.

### Advanced Settings

Click **Advanced Settings** to open two more sections.

**MCP Servers** connect the agent to external tools (a database, a search engine, a
knowledge graph...). For each server, enter a name and its URL (e.g.
`http://localhost:3001/mcp`), then click the check button to confirm otto can reach it and
list its tools.

**Volatile Subagents** are helper agents your agent can call like a tool. Each call starts a
fresh helper with no memory of earlier calls, so the task it receives must contain everything
it needs. Use them to split work, for example a `explorer` helper that searches the code while
the main agent plans. Each sub-agent has:

| Field | What it does |
| --- | --- |
| **Tool Key** *(required)* | The tool name the main agent calls, e.g. `explorer`. |
| **Name** *(required)* | A display name, e.g. `Code Explorer`. |
| **Description** | What the sub-agent does; the main agent reads it to decide when to call it. |
| **Model** *(required)* | Can differ from the main agent's, e.g. a cheaper model for simple searches. |
| **System Prompt** *(required)* | The sub-agent's own instructions. |
| **Playground Directory**, **Skills**, **MCP Servers**, **Built-in Tools** | Same as for the main agent, for the sub-agent only. |
| **Prompt Snippet** | Extra text added to the main agent's prompt about this tool. |
| **Guidelines** | One rule per line telling the main agent how to call it, e.g. `Always return structured JSON`. |

Click **Create Agent**. otto opens a chat with the new agent.

## Chat with an agent

Click an agent card. A popup offers two choices:

- **Sessions**: resume a previous conversation, or click **+ New Chat** to start a new one.
  If the agent is busy, a banner *"Agent is working..."* takes you straight to the running
  chat.
- **Observability**: review past sessions (see [Review an agent](#review-an-agent)).

In the chat, type a message and send it. The answer streams in as it is written, in parts:

- **Thinking**: the model's reasoning, folded; click to read it.
- **Text**: the answer, rendered as Markdown.
- **Tool calls**: each call with its input and its result, folded.
- **Approval cards** (with guardrails on): **Approve** or **Reject** the call.
- **Clarification forms** (with `clarify` on): answer the agent's questions and click
  **Submit Answers**.
- **Sub-agent panels**: a sub-agent's work streams live in its own panel, which folds when
  it finishes.
- **Context compacted**: shown when a long conversation was summarized to fit the model's
  context.

You can also attach images, **stop** the agent mid-answer, start a **new chat**, view the
agent's full **system prompt**, and open the **session stats** (tokens and cost).

Conversations are kept. Leave the page, or reload it: the chat reattaches to the running
agent, and the sidebar on the left lists every agent that is working right now, grouped by
project.

## Edit an agent and its versions

Click the pencil on a card to edit any field. The playground cannot change after creation.
Each save keeps the previous version: click the clock icon to see the history and restore an
older version if a prompt change made things worse.

## Clone an agent

Click **Clone Agent** to reuse an agent from another project. The popup lists the agents of
your other projects; click **Clone** next to one. Its instructions, model and tools are
copied into this project; its conversations stay with the original.

## Review an agent

Choose **Observability** in the agent's popup to look back at its sessions:

- browse any session step by step: messages, tool calls, thinking, tokens;
- flag a step as an **error** ("what went wrong") or as a **good** answer;
- group the errors into failure categories with a **taxonomy** run;
- define **signals**: questions an LLM judge answers about every flagged error, such as
  "Did the agent ignore the user's constraint?".

This is how you find out why an agent fails and what to change in its prompt.

## Tips for a good agent

- One agent, one job. Split a large job across agents in a [workflow](workflows.md), or across
  sub-agents.
- Write the **Description** for other agents to read, not only for you.
- Start with few tools and guardrails on; open up once the agent behaves.
