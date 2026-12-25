import { AppsV1Api, CoreV1Api, KubeConfig, type V1Deployment, type V1Service } from "@kubernetes/client-node";

export type RuntimeStatus = "stopped" | "starting" | "running";
/** main: chat and workflows. eval: observability, started only when used. */
export type RuntimeRole = "main" | "eval";
const ROLES: RuntimeRole[] = ["main", "eval"];

export interface OrchestratorOptions {
  namespace?: string;
  image?: string;
  /** Where the host playgrounds appear inside the kind node (extraMounts target) */
  nodePlaygroundRoot?: string;
  /** Host prefix replaced by nodePlaygroundRoot when building the hostPath */
  hostPlaygroundRoot: string;
  /** How the main server reaches NodePorts (kind maps them to localhost) */
  nodeHost?: string;
  controlPlaneUrl: string;
  /** Secret holding RUNTIME_TOKEN and the LLM API keys */
  secretName?: string;
}

/** Launches, stops and locates a project's runtime pods: one per role, behind one Service
 *  with a NodePort per role (a named port reaches only the pod declaring that name). */
export class Orchestrator {
  private apps: AppsV1Api;
  private core: CoreV1Api;
  private urls = new Map<string, string>(); // "projectId:role" → pod base URL
  private starting = new Map<string, Promise<string>>(); // "projectId:role" → start in progress
  private opts: Required<OrchestratorOptions>;

  constructor(opts: OrchestratorOptions) {
    const kc = new KubeConfig();
    kc.loadFromDefault(); // ~/.kube/config, same as kubectl
    this.apps = kc.makeApiClient(AppsV1Api);
    this.core = kc.makeApiClient(CoreV1Api);
    this.opts = {
      namespace: "otto",
      image: "otto-runtime:latest",
      nodePlaygroundRoot: "/playgrounds",
      nodeHost: "localhost",
      secretName: "otto-runtime-secrets",
      ...opts,
    };
  }

  // ── Public API ────────────────────────────────────────────────────────────

  /** Idempotent: creates what is missing, scales to 1, waits until ready.
   *  Concurrent calls for one project and role share the same start. */
  start(projectId: string, playground: string, role: RuntimeRole = "main"): Promise<string> {
    const key = `${projectId}:${role}`;
    let pending = this.starting.get(key);
    if (!pending) {
      pending = this.doStart(projectId, playground, role).finally(() => this.starting.delete(key));
      this.starting.set(key, pending);
    }
    return pending;
  }

  private async doStart(projectId: string, playground: string, role: RuntimeRole): Promise<string> {
    const name = deploymentName(projectId, role);
    const { namespace } = this.opts;

    let deployment = await this.readDeployment(name);
    // Made before roles existed: its selector can't change, so replace it
    if (deployment && !deployment.spec?.selector?.matchLabels?.role) {
      await this.apps.deleteNamespacedDeployment({ name, namespace });
      await this.waitGone(name);
      deployment = null;
    }
    if (!deployment) {
      await this.apps.createNamespacedDeployment({ namespace, body: this.deploymentSpec(projectId, playground, role) })
        .catch(alreadyExists);
    } else if (deployment.spec?.replicas !== 1) {
      await this.scale(name, 1);
    }

    await this.ensureService(projectId);
    await this.waitReady(name);
    return this.url(projectId, role);
  }

  /** Scales to 0; the Deployment and Service stay for a fast restart. */
  async stop(projectId: string, role: RuntimeRole = "main"): Promise<void> {
    const name = deploymentName(projectId, role);
    if (await this.readDeployment(name)) await this.scale(name, 0);
    this.urls.delete(`${projectId}:${role}`);
  }

  async status(projectId: string, role: RuntimeRole = "main"): Promise<RuntimeStatus> {
    const d = await this.readDeployment(deploymentName(projectId, role));
    if (!d || !d.spec?.replicas) return "stopped";
    return d.status?.readyReplicas ? "running" : "starting";
  }

  /** Base URL of the project's pod for `role`, e.g. http://localhost:31234 */
  async url(projectId: string, role: RuntimeRole = "main"): Promise<string> {
    const key = `${projectId}:${role}`;
    const cached = this.urls.get(key);
    if (cached) return cached;
    const svc = await this.readService(serviceName(projectId));
    const nodePort = svc?.spec?.ports?.find((p) => p.name === role)?.nodePort;
    if (!nodePort) throw new Error(`no ${role} port for project ${projectId}`);
    const url = `http://${this.opts.nodeHost}:${nodePort}`;
    this.urls.set(key, url);
    return url;
  }

  // ── Kubernetes helpers ──────────────────────────────────────────────────

  private async readDeployment(name: string): Promise<V1Deployment | null> {
    return this.apps.readNamespacedDeployment({ name, namespace: this.opts.namespace }).catch(notFound);
  }

  private async readService(name: string): Promise<V1Service | null> {
    return this.core.readNamespacedService({ name, namespace: this.opts.namespace }).catch(notFound);
  }

  /** Creates the project's Service, or replaces one made before it had a port per role. */
  private async ensureService(projectId: string): Promise<void> {
    const name = serviceName(projectId);
    const { namespace } = this.opts;
    const svc = await this.readService(name);
    const names = svc?.spec?.ports?.map((p) => p.name) ?? [];
    if (svc && ROLES.every((r) => names.includes(r))) return;
    if (svc) {
      await this.core.deleteNamespacedService({ name, namespace });
      for (const r of ROLES) this.urls.delete(`${projectId}:${r}`);
    }
    await this.core.createNamespacedService({ namespace, body: this.serviceSpec(projectId) }).catch(alreadyExists);
  }

  private async waitGone(name: string, timeoutMs = 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (!(await this.readDeployment(name))) return;
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`${name} still exists after ${timeoutMs / 1000}s`);
  }

  private async scale(name: string, replicas: number): Promise<void> {
    await this.apps.replaceNamespacedDeploymentScale({
      name,
      namespace: this.opts.namespace,
      body: { metadata: { name, namespace: this.opts.namespace }, spec: { replicas } },
    });
  }

  private async waitReady(name: string, timeoutMs = 120_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const d = await this.readDeployment(name);
      if (d?.status?.readyReplicas) return;
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error(`${name} not ready after ${timeoutMs / 1000}s`);
  }

  // ── Specs ───────────────────────────────────────────────────────────────

  private deploymentSpec(projectId: string, playground: string, role: RuntimeRole): V1Deployment {
    const name = deploymentName(projectId, role);
    const labels = { app: "otto-runtime", project: projectId, role };
    return {
      metadata: { name, labels },
      spec: {
        replicas: 1,
        selector: { matchLabels: labels },
        template: {
          metadata: { labels },
          spec: {
            serviceAccountName: "rt-mcp-connector", // lists the MCP servers' Services in otto-mcps
            securityContext: { runAsUser: process.getuid?.(), runAsGroup: process.getgid?.() },
            containers: [{
              name: "runtime",
              image: this.opts.image,
              imagePullPolicy: "IfNotPresent", // image is loaded with `kind load`, never pulled
              ports: [{ containerPort: 8080, name: role }], // the Service's port of the same name lands here
              env: [
                { name: "PROJECT_ID", value: projectId },
                { name: "ROLE", value: role },
                { name: "CONTROL_PLANE_URL", value: this.opts.controlPlaneUrl },
              ],
              envFrom: [{ secretRef: { name: this.opts.secretName } }],
              readinessProbe: { httpGet: { path: "/healthz", port: 8080 }, periodSeconds: 2 },
              volumeMounts: [{ name: "workspace", mountPath: "/workspace" }],
            }],
            volumes: [{
              name: "workspace",
              hostPath: { path: this.nodePath(playground), type: "Directory" },
            }],
          },
        },
      },
    };
  }

  private serviceSpec(projectId: string): V1Service {
    return {
      metadata: { name: serviceName(projectId), labels: { app: "otto-runtime", project: projectId } },
      spec: {
        type: "NodePort", // Kubernetes picks a node port per entry (30000–32767)
        selector: { app: "otto-runtime", project: projectId }, // both pods; each port keeps only its own
        ports: ROLES.map((role, i) => ({ name: role, port: 8080 + i, targetPort: role })),
      },
    };
  }

  /** Host playground path → same path as seen inside the kind node */
  private nodePath(playground: string): string {
    const { hostPlaygroundRoot, nodePlaygroundRoot } = this.opts;
    if (!playground.startsWith(hostPlaygroundRoot)) {
      throw new Error(`playground ${playground} is outside ${hostPlaygroundRoot}`);
    }
    return nodePlaygroundRoot + playground.slice(hostPlaygroundRoot.length);
  }
}

/** Kubernetes names must be lowercase DNS labels */
function serviceName(projectId: string): string {
  return `otto-rt-${projectId.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`.slice(0, 57);
}

function deploymentName(projectId: string, role: RuntimeRole): string {
  return role === "main" ? serviceName(projectId) : `${serviceName(projectId)}-${role}`;
}

export function notFound(err: any): null {
  if (err?.code === 404) return null;
  throw err;
}

/** Another caller (e.g. a second backend) created it first: fine */
export function alreadyExists(err: any): void {
  if (err?.code === 409) return;
  throw err;
}
