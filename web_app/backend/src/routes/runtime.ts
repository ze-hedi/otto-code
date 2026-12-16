import { Router, type Request, type Response } from "express";
import os from "node:os";
import { getDb } from "../db/mongo.js";
import { Orchestrator } from "../services/orchestrator.js";
import type { ProjectDocument } from "../types.js";

// Start, stop and status of the project's runtime pod, mounted at /projects/:projectId/runtime.
const router = Router({ mergeParams: true });

// DECISION: env-driven, defaults fit a local kind cluster whose node mounts $HOME at /playgrounds
// and reaches the backend through the docker bridge gateway.
export const orchestrator = new Orchestrator({
  hostPlaygroundRoot: process.env.HOST_PLAYGROUND_ROOT || os.homedir(),
  controlPlaneUrl: process.env.CONTROL_PLANE_URL || "http://172.18.0.1:4000",
  ...(process.env.RUNTIME_NODE_HOST && { nodeHost: process.env.RUNTIME_NODE_HOST }),
  ...(process.env.RUNTIME_IMAGE && { image: process.env.RUNTIME_IMAGE }),
});

async function findProject(req: Request<{ projectId: string }>, res: Response): Promise<ProjectDocument | null> {
  const project = await getDb().collection<ProjectDocument>("projects").findOne({ project_id: req.params.projectId });
  if (!project) res.status(404).json({ error: "project not found" });
  return project;
}

function fail(res: Response, err: unknown) {
  console.error("[runtime]", err);
  res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
}

router.get("/", async (req: Request<{ projectId: string }>, res) => {
  const project = await findProject(req, res);
  if (!project) return;
  try {
    res.json({ status: await orchestrator.status(project.project_id) });
  } catch (err) {
    fail(res, err);
  }
});

// Blocks until the pod is ready (up to 2 min)
router.post("/start", async (req: Request<{ projectId: string }>, res) => {
  const project = await findProject(req, res);
  if (!project) return;
  try {
    const url = await orchestrator.start(project.project_id, project.path);
    res.json({ status: "running", url });
  } catch (err) {
    fail(res, err);
  }
});

router.post("/stop", async (req: Request<{ projectId: string }>, res) => {
  const project = await findProject(req, res);
  if (!project) return;
  try {
    await orchestrator.stop(project.project_id);
    res.json({ status: "stopped" });
  } catch (err) {
    fail(res, err);
  }
});

export default router;
