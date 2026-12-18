# otto user guide

otto is a web app for building LLM agents, chaining them into workflows, and exploring the
code they work on. This guide walks through each part of the app in the order you meet them.

## How the pieces fit

Everything lives inside a **project**. A project is a name and a folder on your machine, and
that folder is where the project's agents work. Inside a project you find three sections:

```
Project                     a name + a folder (the "playground")
├── Agents                  one LLM with its instructions, model and tools
│   └── Sessions            each conversation you had with that agent
├── Workflows               a graph of the project's agents that hand work to each other
│   └── Sessions            each run of that graph
└── Knowledge graph         a map of the classes in the project's code, built by an agent
```

The three sections are siblings: you can use any of them once the project exists. Workflows
are built from the project's agents, so you usually create a few agents before your first
workflow.

## Reading order

1. [Projects](projects.md): create the project that holds everything else. Start here.
2. Then, in any order:
    - [Agents](agents.md): create an agent and chat with it.
    - [Workflows](workflows.md): connect agents on a canvas and run them together.
    - [Knowledge graph](knowledge-graph.md): browse the classes of your code and how they use
      each other.

## Before you start

The app runs locally. Three processes must be up (see the repository README for setup):

| Process | Address | Needed for |
| --- | --- | --- |
| MongoDB | `localhost:27017` | everything |
| Backend | `http://localhost:4000` | everything |
| Frontend | `http://localhost:5173` | everything; open this address in your browser |
| Knowledge graph service | `http://localhost:8100` | the knowledge graph section only |

If a page says *"The backend on localhost:4000 may be down"*, start the backend and reload.
