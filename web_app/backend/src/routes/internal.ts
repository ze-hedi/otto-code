import { Router } from "express";
import { getAgentDoc, getAllAgentDocs } from "../services/agent-manager.js";
import { getDb, getWorkflow, updateWorkflow } from "../db/mongo.js";
import type { ProjectDocument } from "../types.js";

// Called by the runtime pods (Bearer RUNTIME_TOKEN), which have no access to Mongo
const router = Router();

router.use((req, res, next) => {
  if (req.headers.authorization !== `Bearer ${process.env.RUNTIME_TOKEN}`) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  next();
});

// The pod builds the agent from this config
router.get("/agents/:id", async (req, res) => {
  const doc = await getAgentDoc(req.params.id);
  if (!doc) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  res.json(doc);
});

// The project's agents, for a workflow's AgentsStorage (agents are scoped by playground path)
router.get("/projects/:projectId/agents", async (req, res) => {
  const project = await getDb().collection<ProjectDocument>("projects").findOne({ project_id: req.params.projectId });
  if (!project) {
    res.status(404).json({ error: "Project not found" });
    return;
  }
  res.json(await getAllAgentDocs(project.path));
});

router.get("/workflows/:id", async (req, res) => {
  const doc = await getWorkflow(req.params.id);
  if (!doc) {
    res.status(404).json({ error: "Workflow not found" });
    return;
  }
  res.json(doc);
});

// The pod saves the compiled state (lastCompiledSchema, compiled)
router.patch("/workflows/:id", async (req, res) => {
  await updateWorkflow(req.params.id, req.body);
  res.json({ ok: true });
});

export default router;
