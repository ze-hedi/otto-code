import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { AppsV1Api, CoreV1Api, KubeConfig, type V1Deployment, type V1EnvVar, type V1Service } from "@kubernetes/client-node";
import { alreadyExists, notFound, type RuntimeStatus } from "./orchestrator.js";

/** One MCP server run as a pod: one Deployment and one NodePort Service named otto-mcp-<id>. */
interface McpServerSpec {
  id: string;
  label: string;
  description: string;
  image: string;
  /** The port the server listens on in its container */
  port: number;
  /** Fixed, so its URL never changes. Taken in 30000–30085, the band Kubernetes keeps for chosen
   *  ports, so a project pod's random NodePort never takes it. */
  nodePort: number;
  /** MCP endpoints, appended to http://<node>:<nodePort> */
  paths: string[];
  args?: string[];
  env?: V1EnvVar[];
  /** Folders of the host (under the home dir, which the kind node mounts) → path in the container */
  mounts?: { host: string; path: string; readOnly?: boolean }[];
  /** Run as the backend's user, so files written to the mounts belong to you on the host */
  asHostUser?: boolean;
  /** Servers started before this one, and stopped with it */
  needs?: string[];
  /** Not listed on the settings page: started through `needs` only */
  hidden?: boolean;
  /** What to run when a mount or a file is missing; without it, the backend creates the folders as you */
  setup?: string;
  /** Host files the server cannot start without */
  files?: string[];
}

/** The runtime Secret already holds the API keys; a server only receives the ones it names. */
function secretEnv(...keys: string[]): V1EnvVar[] {
  return keys.map((name) => ({
    name,
    valueFrom: { secretKeyRef: { name: "otto-runtime-secrets", key: name, optional: true } },
  }));
}

export interface McpServersOptions {
  namespace?: string;
  /** The home dir on the host, seen at nodePlaygroundRoot inside the kind node */
  hostPlaygroundRoot: string;
  nodePlaygroundRoot?: string;
  /** The kind node's IP: the URLs use it, since both the host and the pods reach it */
  nodeHost: string;
  /** The host as seen from the pods (docker bridge gateway), for Mongo */
  hostFromPods: string;
}

export interface McpServerInfo {
  id: string;
  label: string;
  description: string;
  status: RuntimeStatus;
  urls: string[];
}

export class McpServers {
  private apps: AppsV1Api;
  private core: CoreV1Api;
  private opts: Required<McpServersOptions>;
  private specs: Map<string, McpServerSpec>;
  private starting = new Map<string, Promise<void>>();

  constructor(opts: McpServersOptions) {
    const kc = new KubeConfig();
    kc.loadFromDefault();
    this.apps = kc.makeApiClient(AppsV1Api);
    this.core = kc.makeApiClient(CoreV1Api);
    this.opts = { namespace: "otto", nodePlaygroundRoot: "/playgrounds", ...opts };
    this.specs = new Map(this.catalog().map((s) => [s.id, s]));
  }

  private catalog(): McpServerSpec[] {
    const home = this.opts.hostPlaygroundRoot;
    return [
      {
        id: "knowledge-graph",
        label: "Knowledge graph",
        description: "Code knowledge graphs on Memgraph. /mcp/ has every tool, /mcp-extractor/ the extractor's, /mcp-reader/ the read-only ones.",
        image: "otto-mcp-knowledge-graph:latest",
        port: 8100,
        nodePort: 30010,
        paths: ["/mcp/", "/mcp-extractor/", "/mcp-reader/"],
        env: [{ name: "MEMGRAPH_URI", value: "bolt://otto-mcp-memgraph:7687" }],
        // Graphs store their repo's host path: the home dir is mounted at the same path
        mounts: [{ host: home, path: home, readOnly: true }],
        asHostUser: true,
        needs: ["memgraph"],
      },
      {
        id: "memgraph",
        label: "Memgraph",
        description: "Database of the knowledge graph server",
        image: "memgraph/memgraph:3.14.0",
        port: 7687,
        nodePort: 30011, // for Memgraph Lab or a client on the host
        paths: [],
        args: ["--telemetry-enabled=false", "--log-level=WARNING"],
        // Owned by the image's memgraph user (uid 101), so made by the setup script
        mounts: [{ host: path.join(home, ".otto/memgraph"), path: "/var/lib/memgraph" }],
        setup: "mcp/servers/knowledge-graph/scripts/move_memgraph_data.sh (run it once)",
        hidden: true,
      },
      {
        id: "project-dashboard",
        label: "Project dashboard",
        description: "Dashboards of plans and tasks, shown on the Dashboards page",
        image: "otto-mcp-project-dashboard:latest",
        port: 3200,
        nodePort: 30020,
        paths: ["/mcp"],
        env: [{ name: "MONGO_URI", value: `mongodb://${this.opts.hostFromPods}:27017` }],
      },
      {
        id: "openalex",
        label: "OpenAlex",
        description: "Scientific literature search (OpenAlex), plus web search restricted to scientific sources",
        image: "otto-mcp-openalex:latest",
        port: 8000,
        nodePort: 30030,
        paths: ["/mcp"],
        env: secretEnv("TAVILY_API_KEY", "OPENALEX_API_KEY"),
      },
      {
        id: "arxiv",
        label: "arXiv",
        description: "Search, download and read arXiv papers",
        image: "otto-mcp-arxiv:latest",
        port: 8000,
        nodePort: 30040,
        paths: ["/mcp/"],
        // Its DNS rebinding check only lets known Host headers through
        env: [{ name: "ALLOWED_HOSTS", value: `${this.opts.nodeHost}:30040` }],
        // Shared with Claude Code's arxiv server
        mounts: [{ host: path.join(home, ".arxiv-mcp-server/papers"), path: "/papers" }],
        asHostUser: true,
      },
      {
        id: "gmail",
        label: "Gmail",
        description: "Read, send and trash emails. Needs ~/.otto/gmail/credentials.json and token.json",
        image: "otto-mcp-gmail:latest",
        port: 8000,
        nodePort: 30050,
        paths: ["/mcp"],
        mounts: [{ host: path.join(home, ".otto/gmail"), path: "/gmail" }],
        files: [path.join(home, ".otto/gmail/credentials.json"), path.join(home, ".otto/gmail/token.json")],
        setup: "the first login on the host (documentation/docs/architecture/backend.md, \"Images\")",
        asHostUser: true,
      },
    ];
  }

  // ── Public API ────────────────────────────────────────────────────────────

  async list(): Promise<McpServerInfo[]> {
    const visible = [...this.specs.values()].filter((s) => !s.hidden);
    return Promise.all(visible.map(async (s) => ({
      id: s.id,
      label: s.label,
      description: s.description,
      status: await this.status(s.id),
      urls: this.urls(s.id),
    })));
  }

  /** Listed on the settings page */
  has(id: string): boolean {
    const spec = this.specs.get(id);
    return !!spec && !spec.hidden;
  }

  /** Base URL of a server, e.g. http://172.20.0.2:30010 */
  baseUrl(id: string): string {
    return `http://${this.opts.nodeHost}:${this.spec(id).nodePort}`;
  }

  urls(id: string): string[] {
    return this.spec(id).paths.map((p) => this.baseUrl(id) + p);
  }

  /** Idempotent; concurrent calls share the same start. Resolves once the pod is ready. */
  start(id: string): Promise<void> {
    let pending = this.starting.get(id);
    if (!pending) {
      pending = this.doStart(this.spec(id)).finally(() => this.starting.delete(id));
      this.starting.set(id, pending);
    }
    return pending;
  }

  async stop(id: string): Promise<void> {
    const spec = this.spec(id);
    for (const s of [spec.id, ...(spec.needs ?? [])]) {
      if (await this.readDeployment(name(s))) await this.scale(name(s), 0);
    }
  }

  async status(id: string): Promise<RuntimeStatus> {
    const d = await this.readDeployment(name(this.spec(id).id));
    if (!d || !d.spec?.replicas) return "stopped";
    return d.status?.readyReplicas ? "running" : "starting";
  }

  // ── Kubernetes helpers ──────────────────────────────────────────────────

  private spec(id: string): McpServerSpec {
    const spec = this.specs.get(id);
    if (!spec) throw new Error(`unknown MCP server ${id}`);
    return spec;
  }

  private async doStart(spec: McpServerSpec): Promise<void> {
    for (const dep of spec.needs ?? []) await this.start(dep);
    for (const f of [...(spec.files ?? []), ...(spec.setup ? (spec.mounts ?? []).map((m) => m.host) : [])]) {
      if (!existsSync(f)) throw new Error(`${f} is missing: see ${spec.setup}`);
    }
    for (const m of spec.mounts ?? []) {
      // Made here as your user: missing, the kubelet would create it as root
      if (!m.readOnly) await mkdir(m.host, { recursive: true });
    }

    const { namespace } = this.opts;
    const body = this.deploymentSpec(spec);
    // Replaced on every start, so a change to the catalog applies at the next start
    if (await this.readDeployment(name(spec.id))) {
      await this.apps.replaceNamespacedDeployment({ name: name(spec.id), namespace, body });
    } else {
      await this.apps.createNamespacedDeployment({ namespace, body }).catch(alreadyExists);
    }
    if (!(await this.readService(name(spec.id)))) {
      await this.core.createNamespacedService({ namespace, body: this.serviceSpec(spec) }).catch(alreadyExists);
    }
    await this.waitReady(name(spec.id));
  }

  private async readDeployment(n: string): Promise<V1Deployment | null> {
    return this.apps.readNamespacedDeployment({ name: n, namespace: this.opts.namespace }).catch(notFound);
  }

  private async readService(n: string): Promise<V1Service | null> {
    return this.core.readNamespacedService({ name: n, namespace: this.opts.namespace }).catch(notFound);
  }

  private async scale(n: string, replicas: number): Promise<void> {
    await this.apps.replaceNamespacedDeploymentScale({
      name: n,
      namespace: this.opts.namespace,
      body: { metadata: { name: n, namespace: this.opts.namespace }, spec: { replicas } },
    });
  }

  private async waitReady(n: string, timeoutMs = 120_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const d = await this.readDeployment(n);
      if (d?.status?.readyReplicas) return;
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`${n} not ready after ${timeoutMs / 1000}s: kubectl describe pod -n ${this.opts.namespace} -l mcp=${n.slice(9)}`);
  }

  // ── Specs ───────────────────────────────────────────────────────────────

  private deploymentSpec(spec: McpServerSpec): V1Deployment {
    const labels = { app: "otto-mcp", mcp: spec.id };
    const mounts = spec.mounts ?? [];
    return {
      metadata: { name: name(spec.id), labels },
      spec: {
        replicas: 1,
        selector: { matchLabels: labels },
        template: {
          metadata: { labels },
          spec: {
            ...(spec.asHostUser && { securityContext: { runAsUser: process.getuid?.(), runAsGroup: process.getgid?.() } }),
            containers: [{
              name: "server",
              image: spec.image,
              imagePullPolicy: "IfNotPresent", // loaded with `kind load` (mcp/build-images.sh), never pulled
              ...(spec.args && { args: spec.args }),
              ports: [{ containerPort: spec.port }],
              // A user with no home dir in the image still gets a writable one
              env: [...(spec.asHostUser ? [{ name: "HOME", value: "/tmp" }] : []), ...(spec.env ?? [])],
              readinessProbe: { tcpSocket: { port: spec.port }, periodSeconds: 2 },
              volumeMounts: mounts.map((m, i) => ({ name: `m${i}`, mountPath: m.path, readOnly: m.readOnly })),
            }],
            volumes: mounts.map((m, i) => ({ name: `m${i}`, hostPath: { path: this.nodePath(m.host), type: "Directory" } })),
          },
        },
      },
    };
  }

  private serviceSpec(spec: McpServerSpec): V1Service {
    return {
      metadata: { name: name(spec.id), labels: { app: "otto-mcp", mcp: spec.id } },
      spec: {
        type: "NodePort",
        selector: { app: "otto-mcp", mcp: spec.id },
        ports: [{ port: spec.port, targetPort: spec.port, nodePort: spec.nodePort }],
      },
    };
  }

  /** Host path → same path as seen inside the kind node */
  private nodePath(hostPath: string): string {
    const { hostPlaygroundRoot, nodePlaygroundRoot } = this.opts;
    if (!hostPath.startsWith(hostPlaygroundRoot)) throw new Error(`${hostPath} is outside ${hostPlaygroundRoot}`);
    return nodePlaygroundRoot + hostPath.slice(hostPlaygroundRoot.length);
  }
}

function name(id: string): string {
  return `otto-mcp-${id}`;
}
