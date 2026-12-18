# Projects

A project is the starting point of everything in otto. It has a **name** and a **playground
directory**: a folder on your machine, usually the repository you want agents to work on.

The playground matters because:

- every agent of the project runs its tools (reading files, running commands, editing code)
  inside that folder;
- every conversation is saved inside it, in `<playground>/.otto-sessions/`;
- the knowledge graph shown for the project is the one built from that folder.

## The projects page

The home page (`/`) lists your projects as cards. Each card shows the name, the playground
path, the description and when the project was last updated. Click a card to open the
project.

## Create a project

1. On the projects page, click **New project**.
2. Fill in the form:

    | Field | Required | What to enter |
    | --- | --- | --- |
    | **Name** | yes | A name you will recognize, e.g. `My Code Assistant`. |
    | **Playground directory** | yes | The **absolute** path of the folder, e.g. `/home/me/code/my-repo`. |
    | **Description** | no | What the project is for. Shown on the card and the project page. |

3. Click **Create project**. You land on the new project's page.

!!! tip
    Point the playground at the root of a repository. Agents can then read any file of it,
    and the knowledge graph can track it against git.

## The project page

The project page shows the name, the playground path and the description, then three
sections:

| Section | What you do there | Guide |
| --- | --- | --- |
| **Agents** | Create and manage individual AI agents with custom tools and instructions. | [Agents](agents.md) |
| **Workflows** | Design multi-step pipelines that chain agents together. | [Workflows](workflows.md) |
| **Knowledge graph** | Explore the code graph the knowledge graph creator agent built. | [Knowledge graph](knowledge-graph.md) |

Use the breadcrumb at the top (**Projects**) to go back to the list.

## Delete a project

On the projects page, click the delete icon of a card and confirm. This removes the project
from otto only:

- the files in the playground directory are **not** touched;
- the agents and workflows are not deleted either. They are tied to the playground path, so
  creating a new project on the same folder shows them again.

## Next steps

With a project open, go on with any of the three sections:

- [Agents](agents.md) — most people start here;
- [Workflows](workflows.md) — once you have two or more agents;
- [Knowledge graph](knowledge-graph.md) — to see the structure of the code.
