import { Router } from "express";
import path from "path";
import { getAgentDoc, getAllAgentDocs, getVersionConfig } from "../services/agent-manager.js";
import {
  getDb, getObservabilityAgent, getSignal, getWorkflow, setSessionTitle, setSignalResult, updateWorkflow,
} from "../db/mongo.js";
import { proxy } from "../services/pod-proxy.js";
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

// One version's config, so a session reopens on the version it started on
router.get("/agents/:id/versions/:versionId", async (req, res) => {
  const result = await getVersionConfig(req.params.id, req.params.versionId);
  if (!result) {
    res.status(404).json({ error: "Version not found" });
    return;
  }
  res.json({ config: result.config });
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

// The pod saves the compiled state only; edits go through PUT /workflow-store/:id, which versions them
router.patch("/workflows/:id", async (req, res) => {
  const { lastCompiledSchema, compiled } = req.body;
  await updateWorkflow(req.params.id, {
    ...(lastCompiledSchema !== undefined && { lastCompiledSchema }),
    ...(compiled !== undefined && { compiled }),
  });
  res.json({ ok: true });
});

// A volatile sub-agent runs on the pod of the project owning its playground (the caller's without one);
// its SSE answer streams back through here to the calling pod.
router.post("/subagents/run", async (req, res) => {
  const { config, projectId } = req.body ?? {};
  let target = projectId as string | undefined;
  if (config?.playground) {
    const wanted = path.resolve(config.playground);
    const projects = await getDb().collection<ProjectDocument>("projects").find().toArray();
    target = projects.find((p) => path.resolve(p.path) === wanted)?.project_id;
    if (!target) {
      res.status(404).json({ error: `No project has the playground ${config.playground}: create one for this sub-agent` });
      return;
    }
  }
  await proxy(req, res, target, "/subagents/run");
});

// ── Observability: the eval pod runs the LLM jobs, Mongo stays here ──────

router.get("/agents/:id/signals/:signalId", async (req, res) => {
  const signal = await getSignal(req.params.id, req.params.signalId);
  if (!signal) {
    res.status(404).json({ error: "Signal not found" });
    return;
  }
  res.json(signal);
});

// One judgment of a signal run
router.put("/agents/:id/signals/:signalId/results/:noteId", async (req, res) => {
  const { id: agent_id, signalId: signal_id, noteId: note_id } = req.params;
  await setSignalResult({ ...req.body, signal_id, agent_id, note_id });
  res.json({ ok: true });
});

router.put("/agents/:id/sessions/:sessionKey/title", async (req, res) => {
  if (typeof req.body?.title !== "string") {
    res.status(400).json({ error: "title is required" });
    return;
  }
  await setSessionTitle(req.params.id, req.params.sessionKey, req.body.title);
  res.json({ ok: true });
});

// Model and prompt overrides saved from the UI (e.g. "titler"); the pod applies the defaults
router.get("/observability-agents/:key", async (req, res) => {
  const doc = await getObservabilityAgent(req.params.key);
  if (!doc) {
    res.status(404).json({ error: "No overrides saved" });
    return;
  }
  res.json(doc);
});

export default router;
