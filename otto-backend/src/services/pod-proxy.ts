import type { Request, Response } from "express";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { getDb } from "../db/mongo.js";
import { orchestrator } from "../routes/runtime.js";
import type { RuntimeRole } from "./orchestrator.js";
import type { ProjectDocument } from "../types.js";

// Proxy to the project's runtime pod, shared by the agents and workflows routers.

export function podHeaders(): Record<string, string> {
  return { Authorization: `Bearer ${process.env.RUNTIME_TOKEN}` };
}

/** Request to the project's `role` pod (started if needed) at `podPath`; null for an unknown project. */
export async function podResponse(
  projectId: string | undefined, podPath: string, init: RequestInit = {}, role: RuntimeRole = "main",
): Promise<globalThis.Response | null> {
  const project = projectId && (await getDb().collection<ProjectDocument>("projects").findOne({ project_id: projectId }));
  if (!project) return null;
  const base = await orchestrator.start(project.project_id, project.path, role);
  return fetch(`${base}${podPath}`, { ...init, headers: { ...podHeaders(), ...init.headers } });
}

/** Handler sending the request to `<prefix><same path>` on the pod and streaming the answer back (SSE included). */
export function forwardTo(prefix: string, role: RuntimeRole = "main") {
  return (req: Request, res: Response): Promise<void> =>
    proxy(req, res, req.params.projectId as string | undefined, prefix + req.url, role);
}

/** Sends the request to `podPath` on the project's pod and streams the answer back (SSE included). */
export async function proxy(
  req: Request, res: Response, projectId: string | undefined, podPath: string, role: RuntimeRole = "main",
): Promise<void> {
  const abort = new AbortController();
  res.on("close", () => abort.abort()); // the caller left: stop the pod request
  try {
    const hasBody = req.method === "POST" || req.method === "PUT";
    const pod = await podResponse(projectId, podPath, {
      method: req.method,
      ...(hasBody && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(req.body ?? {}) }),
      signal: abort.signal,
    }, role);
    if (!pod) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    res.status(pod.status);
    for (const h of ["content-type", "cache-control"]) {
      const v = pod.headers.get(h);
      if (v) res.setHeader(h, v);
    }
    res.flushHeaders();
    if (pod.body) await pipeline(Readable.fromWeb(pod.body as any), res);
    else res.end();
  } catch (err) {
    if (abort.signal.aborted) return;
    console.error("[forward]", req.method, req.originalUrl, err);
    if (!res.headersSent) res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
    else res.end();
  }
}
