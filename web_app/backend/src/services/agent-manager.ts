import { v4 as uuidv4 } from "uuid";
import { Collection } from "mongodb";
import { getDb } from "../db/mongo.js";
import type { AgentDocument, AgentVersion, SerializableAgentConfig } from "../types.js";
import { createChildVersion, createRootVersion, deleteVersions, getVersion, rebuildConfig } from "./versions.js";

function getCollection(): Collection<AgentDocument> {
  return getDb().collection<AgentDocument>("agents");
}

/** `parentVersionId` links the first version to another agent's version (used by clone). */
export async function createAgent(config: SerializableAgentConfig, parentVersionId: string | null = null): Promise<AgentDocument> {
  const agentId = uuidv4();
  const now = new Date();

  const root = await createRootVersion(agentId, config, parentVersionId);
  const doc: AgentDocument = {
    agent_id: agentId,
    config,
    status: "active",
    head_version_id: root.version_id,
    created_at: now,
    updated_at: now,
  };

  await getCollection().insertOne(doc);
  return doc;
}

export async function getAgentDoc(agentId: string): Promise<AgentDocument | null> {
  return getCollection().findOne({ agent_id: agentId });
}

export async function getAllAgentDocs(playground?: string): Promise<AgentDocument[]> {
  const filter = playground ? { "config.playground": playground } : {};
  return getCollection().find(filter).toArray();
}

/** The agent's head version, created from its current config for agents made before versioning. */
async function ensureHead(doc: AgentDocument): Promise<string> {
  if (doc.head_version_id) return doc.head_version_id;
  const root = await createRootVersion(doc.agent_id, doc.config);
  await getCollection().updateOne({ agent_id: doc.agent_id }, { $set: { head_version_id: root.version_id } });
  return root.version_id;
}

export async function updateAgent(agentId: string, config: SerializableAgentConfig, message?: string): Promise<AgentDocument | null> {
  const doc = await getCollection().findOne({ agent_id: agentId });
  if (!doc) return null;

  // Preserve the original playground — not editable
  const merged: SerializableAgentConfig = { ...config, playground: doc.config.playground };

  // Saving an unchanged config creates no version
  const headId = await ensureHead(doc);
  const version = await createChildVersion(agentId, headId, doc.config, merged, message);

  await getCollection().updateOne(
    { agent_id: agentId },
    { $set: { config: merged, head_version_id: version?.version_id ?? headId, updated_at: new Date() } },
  );

  return getCollection().findOne({ agent_id: agentId });
}

/** Moves the agent's head to an older version. The next edit branches from there; nothing is lost. */
export async function restoreVersion(agentId: string, versionId: string): Promise<AgentDocument | null> {
  const doc = await getCollection().findOne({ agent_id: agentId });
  const version = await getVersion(agentId, versionId);
  if (!doc || !version) return null;

  // The playground is not editable, so it never comes back from an old version
  const config: SerializableAgentConfig = { ...(await rebuildConfig(version)), playground: doc.config.playground };

  await getCollection().updateOne(
    { agent_id: agentId },
    { $set: { config, head_version_id: versionId, updated_at: new Date() } },
  );

  return getCollection().findOne({ agent_id: agentId });
}

/** The agent's head version id, creating it for agents made before versioning. */
export async function getHeadVersionId(agentId: string): Promise<string | null> {
  const doc = await getCollection().findOne({ agent_id: agentId });
  return doc ? ensureHead(doc) : null;
}

export async function getVersionConfig(agentId: string, versionId: string): Promise<{ version: AgentVersion; config: SerializableAgentConfig } | null> {
  const version = await getVersion(agentId, versionId);
  return version ? { version, config: await rebuildConfig(version) } : null;
}

export async function deleteAgent(agentId: string): Promise<boolean> {
  // Clones keep a parent_id to these versions; that link is lineage only, their own root is a snapshot
  await deleteVersions(agentId);
  const result = await getCollection().deleteOne({ agent_id: agentId });
  return result.deletedCount > 0;
}
