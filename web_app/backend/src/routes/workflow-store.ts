import fs from "fs";
import path from "path";
import { Router } from "express";
import { getWorkflow, getAllWorkflows } from "../db/mongo.js";
import {
  createWorkflow, deleteWorkflowAndVersions, getWorkflowHeadVersionId, getWorkflowVersionContent,
  restoreWorkflowVersion, updateWorkflowContent,
} from "../services/workflow-store.js";
import { workflowVersions } from "../services/versions.js";
import type { WorkflowContent, WorkflowDocument } from "../types.js";

const router = Router();

/**
 * POST /workflow-store
 * Body: { name, description?, playground?, schema }
 * Creates a new workflow document. Returns the generated workflow_id.
 */
router.post("/", async (req, res) => {
  try {
    const { name, description, playground, schema, interfaceConfigs } = req.body as Partial<WorkflowDocument>;
    if (!name) {
      res.status(400).json({ error: "name is required" });
      return;
    }
    if (!schema?.components || !schema?.connections) {
      res.status(400).json({ error: "schema.components and schema.connections are required" });
      return;
    }
    const doc = await createWorkflow({ name, description, playground, schema, interfaceConfigs });
    res.json({ workflow_id: doc.workflow_id });
  } catch (err: any) {
    console.error("[workflow-store POST]", err);
    res.status(500).json({ error: err?.message ?? String(err) });
  }
});

/**
 * GET /workflow-store?playground=<path>
 * Lists all workflows, optionally filtered by playground.
 */
router.get("/", async (req, res) => {
  try {
    const playground = req.query.playground as string | undefined;
    const docs = await getAllWorkflows(playground);
    res.json(docs);
  } catch (err: any) {
    console.error("[workflow-store GET /]", err);
    res.status(500).json({ error: err?.message ?? String(err) });
  }
});

/**
 * GET /workflow-store/:id
 * Returns a single workflow by ID.
 */
router.get("/:id", async (req, res) => {
  try {
    const doc = await getWorkflow(req.params.id);
    if (!doc) {
      res.status(404).json({ error: "Workflow not found" });
      return;
    }
    res.json(doc);
  } catch (err: any) {
    console.error("[workflow-store GET /:id]", err);
    res.status(500).json({ error: err?.message ?? String(err) });
  }
});

/**
 * PUT /workflow-store/:id?message=<label>
 * Body: { name?, description?, schema?, interfaceConfigs? }
 * Stores the edit as a new version (none when nothing changed) and returns the workflow.
 */
router.put("/:id", async (req, res) => {
  try {
    const { name, description, schema, interfaceConfigs } = req.body as Partial<WorkflowContent>;
    const patch: Partial<WorkflowContent> = {};
    if (name !== undefined) patch.name = name;
    if (description !== undefined) patch.description = description;
    if (schema !== undefined) patch.schema = schema;
    if (interfaceConfigs !== undefined) patch.interfaceConfigs = interfaceConfigs;
    const message = typeof req.query.message === "string" ? req.query.message : undefined;
    const doc = await updateWorkflowContent(req.params.id, patch, message);
    if (!doc) {
      res.status(404).json({ error: "Workflow not found" });
      return;
    }
    res.json(doc);
  } catch (err: any) {
    console.error("[workflow-store PUT /:id]", err);
    res.status(500).json({ error: err?.message ?? String(err) });
  }
});

// ── Versions ──────────────────────────────────────────────────────────────

/** The workflow's version tree: every node with its parent link and ops, plus the current head. */
router.get("/:id/versions", async (req, res) => {
  const headVersionId = await getWorkflowHeadVersionId(req.params.id);
  if (!headVersionId) {
    res.status(404).json({ error: "Workflow not found" });
    return;
  }
  res.json({ head_version_id: headVersionId, versions: await workflowVersions.list(req.params.id) });
});

/** One version with its full, rebuilt content. */
router.get("/:id/versions/:versionId", async (req, res) => {
  const result = await getWorkflowVersionContent(req.params.id, req.params.versionId);
  if (!result) {
    res.status(404).json({ error: "Version not found" });
    return;
  }
  res.json({ version: result.version, config: result.content });
});

router.post("/:id/versions/:versionId/restore", async (req, res) => {
  const doc = await restoreWorkflowVersion(req.params.id, req.params.versionId);
  if (!doc) {
    res.status(404).json({ error: "Workflow or version not found" });
    return;
  }
  res.json(doc);
});

/**
 * DELETE /workflow-store/:id
 * Removes the workflow document, its versions and the agent sessions it created
 * (<playground>/.otto-sessions/workflow-<id>/).
 */
router.delete("/:id", async (req, res) => {
  try {
    const id = req.params.id;
    const doc = await getWorkflow(id);
    if (!doc) {
      res.status(404).json({ error: "Workflow not found" });
      return;
    }

    if (doc.playground) {
      const sessionsRoot = path.resolve(doc.playground, ".otto-sessions");
      const sessionDir = path.resolve(sessionsRoot, `workflow-${doc.workflow_id}`);
      if (path.dirname(sessionDir) === sessionsRoot && fs.existsSync(sessionDir)) {
        fs.rmSync(sessionDir, { recursive: true, force: true });
        console.log(`[workflow-store DELETE] Removed sessions: ${sessionDir}`);
      }
    }

    await deleteWorkflowAndVersions(id);
    res.json({ ok: true });
  } catch (err: any) {
    console.error("[workflow-store DELETE /:id]", err);
    res.status(500).json({ error: err?.message ?? String(err) });
  }
});

export default router;
