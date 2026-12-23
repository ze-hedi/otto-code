import { Router, type Request, type Response } from "express";
import os from "node:os";
import { McpServers } from "../services/mcp-servers.js";

// The MCP servers run as pods (settings page): one pod and one fixed NodePort each, shared by
// every project. Their URLs use the kind node's IP, reachable from the host and from the pods.
const router = Router();

export const mcpServers = new McpServers({
  hostPlaygroundRoot: process.env.HOST_PLAYGROUND_ROOT || os.homedir(),
  nodeHost: process.env.RUNTIME_NODE_HOST || "localhost",
  // The pods already reach the backend there
  hostFromPods: new URL(process.env.CONTROL_PLANE_URL || "http://172.18.0.1:4000").hostname,
});

function known(req: Request<{ id: string }>, res: Response): boolean {
  if (mcpServers.has(req.params.id)) return true;
  res.status(404).json({ error: `unknown MCP server ${req.params.id}` });
  return false;
}

function fail(res: Response, err: unknown) {
  console.error("[mcp-servers]", err);
  res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
}

router.get("/", async (_req, res) => {
  try {
    res.json(await mcpServers.list());
  } catch (err) {
    fail(res, err);
  }
});

// Blocks until the pod is ready (up to 2 min)
router.post("/:id/start", async (req: Request<{ id: string }>, res) => {
  if (!known(req, res)) return;
  try {
    await mcpServers.start(req.params.id);
    res.json({ status: "running", urls: mcpServers.urls(req.params.id) });
  } catch (err) {
    fail(res, err);
  }
});

router.post("/:id/stop", async (req: Request<{ id: string }>, res) => {
  if (!known(req, res)) return;
  try {
    await mcpServers.stop(req.params.id);
    res.json({ status: "stopped" });
  } catch (err) {
    fail(res, err);
  }
});

export default router;
