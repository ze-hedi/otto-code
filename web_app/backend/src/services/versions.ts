import { v4 as uuidv4 } from "uuid";
import { Collection } from "mongodb";
import DiffMatchPatch from "diff-match-patch";
import { getDb } from "../db/mongo.js";
import type { ConfigOp, SerializableAgentConfig, VersionNode, WorkflowContent } from "../types.js";

/** Every SNAPSHOT_EVERY deltas a full copy is stored, so a rebuild never applies more than that. */
const SNAPSHOT_EVERY = 20;
/** Strings longer than this (e.g. the system prompt) are stored as a text diff, not a full copy. */
const TEXT_DIFF_MIN = 500;

const dmp = new DiffMatchPatch();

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
export function applyOps<C>(config: C, ops: ConfigOp[]): C {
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
  return result as C;
}

// ── Version tree ──────────────────────────────────────────────────────────────

/** The version tree of one kind of document, stored in `collection` and keyed by `ownerKey`. */
function versionStore<C extends object, K extends string>(collection: string, ownerKey: K) {
  type V = VersionNode<C> & Record<K, string>;
  // The owner key is a type parameter, so filters on it go through `any`
  const col = (): Collection<V> => getDb().collection<V>(collection);
  const owned = (ownerId: string): any => ({ [ownerKey]: ownerId });

  return {
    /** Stores the first version. `parentId` may point at another owner's version (clone). */
    async createRoot(ownerId: string, config: C, parentId: string | null = null, message?: string): Promise<V> {
      const version = {
        version_id: uuidv4(),
        [ownerKey]: ownerId,
        parent_id: parentId,
        number: 1,
        kind: "snapshot",
        config,
        depth: 0,
        ...(message && { message }),
        created_at: new Date(),
      } as V;
      await col().insertOne(version as any);
      return version;
    },

    /** Stores `to` as a child of `parentId`, or returns null when nothing changed. */
    async createChild(ownerId: string, parentId: string, from: C, to: C, message?: string): Promise<V | null> {
      const ops = diffConfig(from, to);
      if (ops.length === 0) return null;
      const parent = await col().findOne({ version_id: parentId } as any);
      if (!parent) throw new Error(`version not found: ${parentId}`);
      const snapshot = parent.depth + 1 >= SNAPSHOT_EVERY;
      const version = {
        version_id: uuidv4(),
        [ownerKey]: ownerId,
        parent_id: parentId,
        number: (await col().countDocuments(owned(ownerId))) + 1,
        // A snapshot keeps its ops too, so every version can show what changed
        ops,
        ...(snapshot ? { kind: "snapshot", config: to, depth: 0 } : { kind: "delta", depth: parent.depth + 1 }),
        ...(message && { message }),
        created_at: new Date(),
      } as V;
      await col().insertOne(version as any);
      return version;
    },

    /** Lists the versions, oldest first. Each carries its parent link and ops, enough to draw the tree. */
    async list(ownerId: string): Promise<V[]> {
      return (await col().find(owned(ownerId), { projection: { _id: 0 } }).sort({ number: 1 }).toArray()) as V[];
    },

    async get(ownerId: string, versionId: string): Promise<V | null> {
      return (await col().findOne({ ...owned(ownerId), version_id: versionId }, { projection: { _id: 0 } })) as V | null;
    },

    /** Rebuilds the full config of a version: walks up to the nearest snapshot, then replays the deltas. */
    async rebuild(version: V): Promise<C> {
      const chain: V[] = [];
      let node: V | null = version;
      while (node && node.kind === "delta") {
        chain.push(node);
        node = (await col().findOne({ version_id: node.parent_id! } as any)) as V | null;
      }
      if (!node) throw new Error(`broken version chain for ${version.version_id}`);
      return chain.reverse().reduce((config, v) => applyOps(config, v.ops!), node.config!);
    },

    async deleteAll(ownerId: string): Promise<void> {
      await col().deleteMany(owned(ownerId));
    },
  };
}

export const agentVersions = versionStore<SerializableAgentConfig, "agent_id">("agent_versions", "agent_id");
export const workflowVersions = versionStore<WorkflowContent, "workflow_id">("workflow_versions", "workflow_id");
