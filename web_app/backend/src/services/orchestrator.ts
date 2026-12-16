import { AppsV1Api, CoreV1Api, KubeConfig, type V1Deployment, type V1Service } from "@kubernetes/client-node";

export type RuntimeStatus = "stopped" | "starting" | "running";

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

/** Launches, stops and locates one runtime pod per project. */
export class Orchestrator {
  private apps: AppsV1Api;
  private core: CoreV1Api;
  private urls = new Map<string, string>(); // projectId → runtime base URL
  private starting = new Map<string, Promise<string>>(); // projectId → start in progress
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
   *  Concurrent calls for one project share the same start. */
  start(projectId: string, playground: string): Promise<string> {
    let pending = this.starting.get(projectId);
    if (!pending) {
      pending = this.doStart(projectId, playground).finally(() => this.starting.delete(projectId));
      this.starting.set(projectId, pending);
    }
    return pending;
  }

  private async doStart(projectId: string, playground: string): Promise<string> {
    const name = resourceName(projectId);
    const { namespace } = this.opts;

    const deployment = await this.readDeployment(name);
    if (!deployment) {
      await this.apps.createNamespacedDeployment({ namespace, body: this.deploymentSpec(projectId, playground) })
        .catch(alreadyExists);
    } else if (deployment.spec?.replicas !== 1) {
      await this.scale(name, 1);
    }

    if (!(await this.readService(name))) {
      await this.core.createNamespacedService({ namespace, body: this.serviceSpec(projectId) }).catch(alreadyExists);
    }

    await this.waitReady(name);
    return this.url(projectId);
  }

  /** Scales to 0; the Deployment and Service stay for a fast restart. */
  async stop(projectId: string): Promise<void> {
    const name = resourceName(projectId);
    if (await this.readDeployment(name)) await this.scale(name, 0);
    this.urls.delete(projectId);
  }

  async status(projectId: string): Promise<RuntimeStatus> {
    const d = await this.readDeployment(resourceName(projectId));
    if (!d || !d.spec?.replicas) return "stopped";
    return d.status?.readyReplicas ? "running" : "starting";
  }

  /** Base URL of the project's runtime, e.g. http://localhost:31234 */
  async url(projectId: string): Promise<string> {
    const cached = this.urls.get(projectId);
    if (cached) return cached;
    const svc = await this.readService(resourceName(projectId));
    const nodePort = svc?.spec?.ports?.[0]?.nodePort;
    if (!nodePort) throw new Error(`no service for project ${projectId}`);
    const url = `http://${this.opts.nodeHost}:${nodePort}`;
    this.urls.set(projectId, url);
    return url;
  }

  // ── Kubernetes helpers ──────────────────────────────────────────────────

  private async readDeployment(name: string): Promise<V1Deployment | null> {
    return this.apps.readNamespacedDeployment({ name, namespace: this.opts.namespace }).catch(notFound);
  }

  private async readService(name: string): Promise<V1Service | null> {
    return this.core.readNamespacedService({ name, namespace: this.opts.namespace }).catch(notFound);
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

  private deploymentSpec(projectId: string, playground: string): V1Deployment {
    const name = resourceName(projectId);
    const labels = { app: "otto-runtime", project: projectId };
    return {
      metadata: { name, labels },
      spec: {
        replicas: 1,
        selector: { matchLabels: labels },
        template: {
          metadata: { labels },
          spec: {
            securityContext: { runAsUser: process.getuid?.(), runAsGroup: process.getgid?.() },
            containers: [{
              name: "runtime",
              image: this.opts.image,
              imagePullPolicy: "IfNotPresent", // image is loaded with `kind load`, never pulled
              ports: [{ containerPort: 8080 }],
              env: [
                { name: "PROJECT_ID", value: projectId },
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
      metadata: { name: resourceName(projectId), labels: { app: "otto-runtime", project: projectId } },
      spec: {
        type: "NodePort", // Kubernetes picks the port (30000–32767)
        selector: { app: "otto-runtime", project: projectId },
        ports: [{ port: 8080, targetPort: 8080 }],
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
function resourceName(projectId: string): string {
  return `otto-rt-${projectId.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`.slice(0, 63);
}

function notFound(err: any): null {
  if (err?.code === 404) return null;
  throw err;
}

/** Another caller (e.g. a second backend) created it first: fine */
function alreadyExists(err: any): void {
  if (err?.code === 409) return;
  throw err;
}
