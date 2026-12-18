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
