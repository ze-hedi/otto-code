# Backend architecture

This part explains how the backend runs agents. It is written for developers working on otto;
to learn how to use the app, read the [user guide](../index.md).

## 1. Projects as the isolation unit

### What a project is

Knowledge work splits naturally into projects. A project is the environment an agent works
in: the artifacts and knowledge it can read and act on. That can be a code base, a collection
of documents, a database, or a mix of them. On disk, a project is a folder, its
**playground**.

otto builds agents at the scope of a project: every agent belongs to one project and works on
that project's playground only.

### Why isolate

Models are getting more reliable, but an agent still runs commands and edits files on its
own. A wrong command, a misread instruction, or an instruction hidden in a document it reads
can cause damage. Running agents directly on the host machine would let that damage reach
anything on it.

So agents never run on the host. Each project gets its own isolated environment, mounted on
its own folder only. If something goes wrong, it stays contained in that project.

### How: a local Kubernetes cluster

The runtime is a Kubernetes cluster created with [kind](https://kind.sigs.k8s.io/)
("Kubernetes in Docker"). Locally it has a single node, which does both jobs: it runs the
cluster's control plane and the projects' pods.

!!! info "Kubernetes terms used on this page"
    - **Node**: a machine that runs pods. With kind, the node is a Docker container
      (`kind-control-plane`).
    - **Pod**: one or more containers that run together. Here, each pod has one container
      built from the `otto-runtime` image.
    - **Deployment**: keeps a given number of copies of a pod running, its *replicas*. otto
      sets it to 1 to run a pod and 0 to stop it.
    - **Service**: a stable address in front of pods. Pods get a new IP each time they
      restart; the Service does not change.
    - **NodePort**: a port opened on the node that forwards to a Service, so programs
      outside the cluster can reach it.

Each project gets **two pods and one Service**:

![otto runtime architecture: the backend reaches each project's main and eval pods through one NodePort Service, and the project folder is mounted into both pods](../img/otto-runtime-architecture.png)

All of this lives in the `otto` namespace and is managed by the backend's `Orchestrator`
(`web_app/backend/src/services/orchestrator.ts`).

### Two pods per project

A project's work falls into two use cases, each with its own pod:

| Pod | Runs | Started |
| --- | --- | --- |
| **main** | the project's agent sessions: chats and workflow runs | when the project is used |
| **eval** | evaluation and observability jobs (LLM calls that analyse past sessions) | only when observability is used |

Both pods run the same image and mount the same folder; the `ROLE` environment variable tells
each one which job it has. Keeping them apart means a long evaluation job never slows down a
live conversation, and the eval pod costs nothing until someone uses it.

### One Service, two NodePorts

The backend runs on the host, outside the cluster, so it reaches the pods through NodePorts.
Each project has one Service with one port per role. Kubernetes picks a free node port
(30000–32767) for each.

The Service selects both pods of the project, yet each port reaches only one of them: a port
named `main` forwards only to the pod that declares a container port named `main`, and the
same for `eval`. To call a pod, the backend reads the Service, takes the node port of the role
it needs and builds `http://<node IP>:<nodePort>`. The node IP comes from
`RUNTIME_NODE_HOST`.

### How a project folder reaches a pod

The playground goes through two mounts:

```
/home/<you>/code/my-repo           on the host
  → /playgrounds/code/my-repo      inside the node   (extraMounts in runtime/kind.yaml)
  → /workspace                     inside the pod    (hostPath volume of the Deployment)
```

The pod runs with your user ID, so the files an agent writes belong to you on the host.

### Lifecycle

| Action | What the backend does |
| --- | --- |
| **start** | Creates the Deployment and the Service if missing, sets replicas to 1, then waits until the pod answers on `/healthz`. |
| **stop** | Sets replicas to 0. The pod is removed; the Deployment and Service stay, so the next start is fast and keeps the same ports. |
| **crash** | Kubernetes restarts the container by itself. Files in `/workspace` survive (they are on the host); anything held in memory is lost. |

### What the isolation covers, and what it does not

Covered:

- **Files.** A pod sees only its project's playground. It cannot read or change other projects
  or the rest of the host.
- **Processes.** Commands an agent runs stay inside its pod.

Not covered (acceptable for a local setup):

- All pods share one node, and that node shares the host's Linux kernel.
- Pods can reach the network.
- Every pod receives the LLM API keys, from the `otto-runtime-secrets` Secret.

## 2. MCP servers as pods

The MCP servers agents use run in the same cluster, one pod each, shared by every project. The
**Settings** page lists them; its switch starts or stops a server, and shows the URLs to give an
agent. The backend's `McpServers` (`web_app/backend/src/services/mcp-servers.ts`) holds the list
and creates, for each server, a Deployment and a Service named `otto-mcp-<id>`.

### One fixed NodePort per server

A project pod's NodePort is picked by Kubernetes; an MCP server's is chosen, so its URL never
changes and can be saved in agent configs. The ports are in 30000–30085, the band Kubernetes
keeps for chosen ports, so a project's random port never takes one.

| Server | NodePort | URLs |
| --- | --- | --- |
| Knowledge graph | 30010 | `/mcp/`, `/mcp-extractor/`, `/mcp-reader/` (the REST API for the graph page is at `/`) |
| Memgraph (started with the knowledge graph) | 30011 | bolt, for Memgraph Lab |
| Project dashboard | 30020 | `/mcp` |
| OpenAlex | 30030 | `/mcp` |
| arXiv | 30040 | `/mcp/` |
| Gmail | 30050 | `/mcp` |

A URL is `http://<node IP>:<nodePort>/...`, the node IP being `RUNTIME_NODE_HOST`. The same URL
works for an agent on the host and for one in a project pod, since both reach the node.

### What each server needs

| Server | Needs |
| --- | --- |
| Knowledge graph | Memgraph, reached at `otto-mcp-memgraph:7687` (cluster DNS). The home dir, mounted read-only **at the same path**, since each graph stores its repository's host path. |
| Memgraph | Its data in `~/.otto/memgraph`, owned by the image's `memgraph` user. `mcp/servers/knowledge-graph/scripts/move_memgraph_data.sh` moves the graphs there from the `docker compose` volume, once. |
| Project dashboard | Mongo on the host, at the docker gateway (the host of `CONTROL_PLANE_URL`). mongod must listen there too: `--bind_ip 127.0.0.1,172.20.0.1`. |
| OpenAlex | `TAVILY_API_KEY` and `OPENALEX_API_KEY` from `otto-runtime-secrets`. |
| arXiv | Papers in `~/.arxiv-mcp-server/papers`, shared with Claude Code's arxiv server. |
| Gmail | `~/.otto/gmail/credentials.json` (a Google OAuth client) and `token.json`. A pod cannot open a browser, so the first login runs on the host (see below). |

### Images

`mcp/build-images.sh [server…]` builds `otto-mcp-<id>:latest` and loads it into kind (Memgraph
uses its official image). A start always recreates the Deployment from the backend's list, so a
rebuilt image is picked up by turning the server off and on.

The Gmail server is stdio only: its image runs it behind `mcp-proxy`, which serves it over
Streamable HTTP. Its first login, on the host:

```bash
mkdir -p ~/.otto/gmail   # put the OAuth client there as credentials.json
uvx --from git+https://github.com/jasonsum/gmail-mcp-server gmail \
  --creds-file-path ~/.otto/gmail/credentials.json --token-path ~/.otto/gmail/token.json
# log in in the browser, then Ctrl+C: token.json is written
```
