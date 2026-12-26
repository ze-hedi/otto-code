// The project's runtime server: chat, workflows and sub-agents. Observability has its own server.
import { CoreV1Api, KubeConfig } from "@kubernetes/client-node";
import { createMcpBridge } from "../../agents/mcp-bridge.js";
import { createServer, start } from "../../common/server.js";
import { shutdownAgents } from "./agents.js";
import agentRoutes from "./routes.js";
import workflowRoutes from "./workflow-routes.js";
import subAgentRoutes from "./subagents.js";

const app = createServer("runtime");

// The MCP servers of otto-mcps (read with the rt-mcp-connector service account): every Service
// there listens on port 80 at /mcp. One with no pod behind fails tools/list and is left out.
const MCP_NAMESPACE = "otto-mcps";
app.get("/mcp-servers", async (_req, res) => {
  const kc = new KubeConfig();
  kc.loadFromCluster();
  const { items } = await kc.makeApiClient(CoreV1Api).listNamespacedService({ namespace: MCP_NAMESPACE });
  const servers = await Promise.all(items.map(async (svc) => {
    const name = svc.metadata!.name!;
    const url = `http://${name}.${MCP_NAMESPACE}.svc.cluster.local/mcp`;
    try {
      const bridge = await createMcpBridge(url);
      await bridge.close().catch(() => {});
      return { name, url };
    } catch {
      return null;
    }
  }));
  res.json(servers.filter((s) => s !== null));
});

// Same paths as the backend, so the control plane forwards them unchanged
app.use("/agents", agentRoutes);
app.use("/workflows", workflowRoutes);
app.use("/subagents", subAgentRoutes);

start(app, "runtime", shutdownAgents);
