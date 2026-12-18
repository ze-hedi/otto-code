// meta.json in a sessions folder: session filename (or workflow session id) → the version that started it.
import fs from "fs";
import path from "path";

type Meta = Record<string, string>;

let queue: Promise<void> = Promise.resolve(); // writes run one after another

function metaPath(dir: string): string {
  return path.join(dir, "meta.json");
}

export function readSessionMeta(dir: string): Meta {
  try {
    return JSON.parse(fs.readFileSync(metaPath(dir), "utf-8"));
  } catch {
    return {};
  }
}

/** Read, change, then write via a temp file + rename so the file is never half-written. */
function update(dir: string, change: (meta: Meta) => boolean): Promise<void> {
  queue = queue.then(() => {
    const meta = readSessionMeta(dir);
    if (!change(meta)) return;
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${metaPath(dir)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2));
    fs.renameSync(tmp, metaPath(dir));
  }).catch((err) => console.error("[session-meta]", err));
  return queue;
}

/** Keeps the first version: a session started on v3 stays v3. */
export function recordSessionVersion(dir: string, filename: string, versionId: string): Promise<void> {
  return update(dir, (meta) => {
    if (meta[filename]) return false;
    meta[filename] = versionId;
    return true;
  });
}

export function removeSessionEntry(dir: string, filename: string): Promise<void> {
  return update(dir, (meta) => filename in meta && delete meta[filename]);
}
