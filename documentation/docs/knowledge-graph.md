# Knowledge graph

The knowledge graph is a map of the code in the project's playground: its **classes**, their
**methods** and **attributes**, and which classes **use** which. Each element points to its
file and line, so you can go from the map to the code in one click.

An agent builds the graph, and you browse it on this page. Other agents can also read the
graph to answer questions about the code. It covers C++ and TypeScript repositories.

Open a project, then click **Knowledge graph**.

![A knowledge graph](img/knowledge_graph.png)

The screenshot shows the graph of a C++ repository after searching for `BendersBase`. The map
zoomed in on the class, the classes linked to it are highlighted, and the details panel on the
right lists what it uses and what uses it.

## Where the graph comes from

The page shows the graph built from the project's playground folder. Two agents work with it:

- the **knowledge graph creator** reads the repository (its wiki and its code) and writes
  every class into the graph. Run it again after code changes: it only re-reads what changed
  since the last run;
- the **code explorer** answers questions about the code ("where is X done?", "what would
  changing Y touch?") by searching the graph first and reading only the lines it needs.

Both appear as ordinary agents in the project's [Agents](agents.md) section, and you chat
with them like any other agent. They are set up with the knowledge graph service's script
(see `mcp/servers/knowledge-graph/README.md`), and the knowledge graph service must be
running on `localhost:8100`.

If the project has no graph yet, the page says **No knowledge graph for this project yet**
and lists the graphs of other repositories you can open instead. If the graph is empty, the
agent may still be building it: turn on **Live** to watch classes appear.

## Reading the map

**Folders** are drawn as boxes. Each box holds the classes of one folder of the code, and its
header shows the folder name and how many classes it has.

**Class cards** show the class name. Click the toggle on a card to show its members:
attributes (◆) and methods (ƒ). A `<T>` chip marks a template class. A `new` or `changed` tag
marks a class added or changed since your last visit.

**Namespaces** used by the classes appear as pills. Hover one to see whether it is declared
in the repository or comes from an external library.

**Edges** show how one class uses another. There are five kinds, each drawn differently; the
**Relations** legend in the sidebar shows them:

| Kind | Meaning |
| --- | --- |
| `inherits` | the other class is a base class |
| `implements` | the other class is an interface it implements |
| `member` | one of its attributes has the other class's type |
| `signature` | a method takes or returns the other class |
| `body` | a method uses the other class inside its code |

Base classes are drawn below the classes that inherit from them.

Edges between two folders are **bundled** into one thick arrow by default. Hover it to see
how many uses it carries, and click it for the full list.

## The header

| Element | Meaning |
| --- | --- |
| Graph name | Pick another graph in the list when the project has several. |
| **✓ synced abc1234** | The graph matches the repository's latest commit. |
| **⚠ N commits behind HEAD** | The code changed since the graph was built. Run the knowledge graph creator again. |
| **⚠ not finalized** | No build of the graph has finished yet. |
| **⚠ N unresolved** | Classes used by others that the agent has not extracted yet. |
| Counts | Classes, methods, attributes, uses and namespaces in the graph. |
| **Fit** | Fit the whole map in the window (shortcut **F**). |
| **Collapse all / Expand all** | Fold or unfold every folder box. |
| **Re-layout** | Recompute the layout. A **N new · Re-layout** button appears when new classes were placed under their folders. |
| **Live** | Reload the graph every few seconds, to watch the agent build it. |

## Exploring

| To... | Do this |
| --- | --- |
| Pan / zoom | Drag the empty background / use the mouse wheel. The zoom level shows in a corner. |
| Find a class or a member | Type in the sidebar search (shortcut **/**) and click a result. |
| See a class in detail | Click its card (see below). |
| Fold or unfold a folder | Click the ▾ / ▸ toggle of its box, or double-click its header. |
| Move things around | Drag a card or a folder box. Your layout is saved for next time. |
| Hide a class | Click the hide button on its card, or its ● button in the sidebar's folder list. To show it again, click its ◌ button in the list or drag it back onto the map. |
| Show fewer edges | Untick kinds in **Relations**. Under **Between folders**, choose `bundled`, `individual` or `hidden` for edges that cross folders. |
| Show every namespace link | Tick **namespace links** (by default only those of the focused class are drawn). |

The **Folders** list in the sidebar mirrors the boxes on the map, and the **Namespaces**
list shows every namespace with whether it belongs to the repository or to a library.

## The details panel

Clicking a class opens a panel on the right with:

- **Center** (bring the class to the middle of the map), **Show members** (unfold its card)
  and **Hide from map**;
- its full name, description and location;
- **Uses** and **Used by**: the classes it depends on and those that depend on it. Click one
  to jump to it on the map;
- **Namespaces** it uses;
- **Attributes** and **Methods**, each with its type or signature, description and
  `file:line`. Click a location to read the code right in the panel.

Clicking an edge opens the same panel for that relation. **Esc** closes the panel.

## Using the graph with agents

The graph is most useful as context for agents. To let an agent read it, add the knowledge
graph service's read-only MCP endpoint (`http://localhost:8100/mcp-reader/`) under **MCP
Servers** in its [form](agents.md#advanced-settings). The agent can then search classes,
read their members and follow their uses before opening any file, which makes its answers
faster and more precise. The code explorer is set up this way, and you can use it as a
sub-agent or as a step of a [workflow](workflows.md).
