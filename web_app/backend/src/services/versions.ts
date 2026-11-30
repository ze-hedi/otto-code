import { v4 as uuidv4 } from "uuid";
import { Collection } from "mongodb";
import DiffMatchPatch from "diff-match-patch";
import { getDb } from "../db/mongo.js";
import type { AgentVersion, ConfigOp, SerializableAgentConfig } from "../types.js";

/** Every SNAPSHOT_EVERY deltas a full copy is stored, so a rebuild never applies more than that. */
const SNAPSHOT_EVERY = 20;
/** Strings longer than this (e.g. the system prompt) are stored as a text diff, not a full copy. */
const TEXT_DIFF_MIN = 500;

const dmp = new DiffMatchPatch();

function getCollection(): Collection<AgentVersion> {
  return getDb().collection<AgentVersion>("agent_versions");
}

// ── Diff / apply ──────────────────────────────────────────────────────────────

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => isEqual((a as any)[k], (b as any)[k]));
}

/** The ops that turn `from` into `to`. Objects are walked key by key; arrays are replaced whole. */
export function diffConfig(from: unknown, to: unknown, path: string[] = []): ConfigOp[] {
  if (isEqual(from, to)) return [];
  if (isPlainObject(from) && isPlainObject(to)) {
    const ops: ConfigOp[] = [];
    for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
      if (to[key] === undefined) {
        if (from[key] !== undefined) ops.push({ op: "unset", path: [...path, key] });
      } else {
        ops.push(...diffConfig(from[key], to[key], [...path, key]));
      }
    }
    return ops;
  }
  if (typeof from === "string" && typeof to === "string" && Math.max(from.length, to.length) >= TEXT_DIFF_MIN) {
    return [{ op: "text", path, patch: dmp.patch_toText(dmp.patch_make(from, to)) }];
  }
  return [{ op: "set", path, value: to }];
}

/** Applies ops to a copy of `config`. */
export function applyOps(config: SerializableAgentConfig, ops: ConfigOp[]): SerializableAgentConfig {
  const result = structuredClone(config) as Record<string, any>;
  for (const op of ops) {
    const parent = op.path.slice(0, -1).reduce((obj, key) => (obj[key] ??= {}), result);
    const key = op.path[op.path.length - 1];
    if (op.op === "unset") {
      delete parent[key];
    } else if (op.op === "set") {
      parent[key] = structuredClone(op.value);
    } else {
      const [text, applied] = dmp.patch_apply(dmp.patch_fromText(op.patch), parent[key] ?? "");
      if (applied.some((ok) => !ok)) throw new Error(`text patch failed at ${op.path.join(".")}`);
      parent[key] = text;
    }
  }
  return result as SerializableAgentConfig;
}

// ── Version tree ──────────────────────────────────────────────────────────────

/** Stores the first version of an agent. `parentId` may point at another agent's version (clone). */
export async function createRootVersion(
  agentId: string,
  config: SerializableAgentConfig,
  parentId: string | null = null,
  message?: string,
): Promise<AgentVersion> {
  const version: AgentVersion = {
    version_id: uuidv4(),
    agent_id: agentId,
    parent_id: parentId,
    number: 1,
    kind: "snapshot",
    config,
    depth: 0,
    ...(message && { message }),
    created_at: new Date(),
  };
  await getCollection().insertOne(version);
  return version;
}

/** Stores `to` as a child of `parentId`, or returns null when nothing changed. */
export async function createChildVersion(
  agentId: string,
  parentId: string,
  from: SerializableAgentConfig,
  to: SerializableAgentConfig,
  message?: string,
): Promise<AgentVersion | null> {
  const ops = diffConfig(from, to);
  if (ops.length === 0) return null;
  const parent = await getCollection().findOne({ version_id: parentId });
  if (!parent) throw new Error(`version not found: ${parentId}`);
  const snapshot = parent.depth + 1 >= SNAPSHOT_EVERY;
  const version: AgentVersion = {
    version_id: uuidv4(),
    agent_id: agentId,
    parent_id: parentId,
    number: (await getCollection().countDocuments({ agent_id: agentId })) + 1,
    // A snapshot keeps its ops too, so every version can show what changed
    ops,
    ...(snapshot ? { kind: "snapshot", config: to, depth: 0 } : { kind: "delta", depth: parent.depth + 1 }),
    ...(message && { message }),
    created_at: new Date(),
  };
  await getCollection().insertOne(version);
  return version;
}

/** Lists an agent's versions, oldest first. Each carries its parent link and ops, enough to draw the tree. */
export async function listVersions(agentId: string): Promise<AgentVersion[]> {
  return getCollection()
    .find({ agent_id: agentId }, { projection: { _id: 0 } })
    .sort({ number: 1 })
    .toArray();
}

export async function getVersion(agentId: string, versionId: string): Promise<AgentVersion | null> {
  return getCollection().findOne({ agent_id: agentId, version_id: versionId }, { projection: { _id: 0 } });
}

/** Rebuilds the full config of a version: walks up to the nearest snapshot, then replays the deltas. */
export async function rebuildConfig(version: AgentVersion): Promise<SerializableAgentConfig> {
  const chain: AgentVersion[] = [];
  let node: AgentVersion | null = version;
  while (node && node.kind === "delta") {
    chain.push(node);
    node = await getCollection().findOne({ version_id: node.parent_id! });
  }
  if (!node) throw new Error(`broken version chain for ${version.version_id}`);
  return chain.reverse().reduce((config, v) => applyOps(config, v.ops!), node.config!);
}

export async function deleteVersions(agentId: string): Promise<void> {
  await getCollection().deleteMany({ agent_id: agentId });
}
