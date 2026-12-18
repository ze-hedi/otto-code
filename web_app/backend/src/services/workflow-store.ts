import { v4 as uuidv4 } from "uuid";
import { deleteWorkflow, getWorkflow, saveWorkflow, setWorkflowContent, updateWorkflow } from "../db/mongo.js";
import type { WorkflowContent, WorkflowDocument, WorkflowVersion } from "../types.js";
import { workflowVersions } from "./versions.js";

/** The versioned part of a workflow. Empty optional fields count as absent, so they never make a version. */
function contentOf(doc: Partial<WorkflowContent>): WorkflowContent {
  return {
    name: doc.name ?? "",
    ...(doc.description && { description: doc.description }),
    schema: doc.schema ?? { components: [], connections: [] },
    ...(doc.interfaceConfigs && Object.keys(doc.interfaceConfigs).length > 0 && { interfaceConfigs: doc.interfaceConfigs }),
  };
}

export async function createWorkflow(input: WorkflowContent & { playground?: string }): Promise<WorkflowDocument> {
  const workflowId = uuidv4();
  const content = contentOf(input);
  const root = await workflowVersions.createRoot(workflowId, content);
  const now = new Date();
  const doc: WorkflowDocument = {
    workflow_id: workflowId,
    ...content,
    playground: input.playground,
    head_version_id: root.version_id,
    created_at: now,
    updated_at: now,
  };
  await saveWorkflow(doc);
  return doc;
}

/** The workflow's head version, created from its current content for workflows made before versioning. */
async function ensureHead(doc: WorkflowDocument): Promise<string> {
  if (doc.head_version_id) return doc.head_version_id;
  const root = await workflowVersions.createRoot(doc.workflow_id, contentOf(doc));
  await updateWorkflow(doc.workflow_id, { head_version_id: root.version_id });
  return root.version_id;
}

/** Applies `patch` to the content and stores it as a new version. Saving unchanged content creates none. */
export async function updateWorkflowContent(
  workflowId: string,
  patch: Partial<WorkflowContent>,
  message?: string,
): Promise<WorkflowDocument | null> {
  const doc = await getWorkflow(workflowId);
  if (!doc) return null;

  const current = contentOf(doc);
  const next = contentOf({ ...current, ...patch });
  const headId = await ensureHead(doc);
  const version = await workflowVersions.createChild(workflowId, headId, current, next, message);

  await setWorkflowContent(workflowId, next, version?.version_id ?? headId);
  return getWorkflow(workflowId);
}

/** Moves the head to an older version. The next edit branches from there; nothing is lost. */
export async function restoreWorkflowVersion(workflowId: string, versionId: string): Promise<WorkflowDocument | null> {
  const version = await workflowVersions.get(workflowId, versionId);
  if (!version || !(await getWorkflow(workflowId))) return null;
  await setWorkflowContent(workflowId, await workflowVersions.rebuild(version), versionId);
  return getWorkflow(workflowId);
}

/** The workflow's head version id, creating it for workflows made before versioning. */
export async function getWorkflowHeadVersionId(workflowId: string): Promise<string | null> {
  const doc = await getWorkflow(workflowId);
  return doc ? ensureHead(doc) : null;
}

export async function getWorkflowVersionContent(
  workflowId: string,
  versionId: string,
): Promise<{ version: WorkflowVersion; content: WorkflowContent } | null> {
  const version = await workflowVersions.get(workflowId, versionId);
  return version ? { version, content: await workflowVersions.rebuild(version) } : null;
}

export async function deleteWorkflowAndVersions(workflowId: string): Promise<void> {
  await workflowVersions.deleteAll(workflowId);
  await deleteWorkflow(workflowId);
}
