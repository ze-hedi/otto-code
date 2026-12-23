import { Router, type Response } from "express";
import { getDb } from "../db/mongo.js";
import type { KgLayoutDocument } from "../types.js";
import { mcpServers } from "./mcp-servers.js";

const router = Router();

// The knowledge graph service (mcp/servers/knowledge-graph) owns every query on the graphs;
// this route forwards the reads the graph page needs and keeps the page's layout per graph.
// Its pod by default (KG_URL=http://localhost:8100 for one run with uvicorn on the host)
const KG_URL = process.env.KG_URL || mcpServers.baseUrl("knowledge-graph");

async function forward(res: Response, path: string) {
  let upstream: globalThis.Response;
  try {
    upstream = await fetch(KG_URL + path);
  } catch {
    res.status(502).json({
      error: `The knowledge graph service is not reachable at ${KG_URL}. Start it from the Settings page.`,
    });
    return;
  }
  res.status(upstream.status).type("application/json").send(await upstream.text());
}

function queryString(originalUrl: string) {
  const i = originalUrl.indexOf("?");
  return i === -1 ? "" : originalUrl.slice(i);
}

/**
 * GET /knowledge-graphs
 * Every graph with its source_root, synced commit and stats.
 */
router.get("/", (_req, res) => forward(res, "/graphs"));

/**
 * GET /knowledge-graphs/:graph/overview
 * The whole graph: classes with their members, USES edges, namespaces, repository HEAD.
 */
router.get("/:graph/overview", (req, res) =>
  forward(res, `/graphs/${encodeURIComponent(req.params.graph)}/overview`),
);

/**
 * GET /knowledge-graphs/:graph/source?file=&line=&context=
 * Lines around a location of the graph's repository.
 */
router.get("/:graph/source", (req, res) =>
  forward(res, `/graphs/${encodeURIComponent(req.params.graph)}/source${queryString(req.originalUrl)}`),
);

/**
 * GET /knowledge-graphs/:graph/layout
 * The saved view of a graph (positions, collapsed modules, hidden classes...), or null.
 */
router.get("/:graph/layout", async (req, res) => {
  try {
    const doc = await getDb()
      .collection<KgLayoutDocument>("kg_layouts")
      .findOne({ graph: req.params.graph }, { projection: { _id: 0 } });
    res.json(doc);
  } catch (err: any) {
    console.error("[knowledge-graphs GET /:graph/layout]", err);
    res.status(500).json({ error: err?.message ?? String(err) });
  }
});

const LAYOUT_FIELDS = ["groups", "nodes", "collapsed", "expanded", "hidden", "settings", "last_seen"] as const;

/**
 * PUT /knowledge-graphs/:graph/layout
 * Body: any of groups, nodes, collapsed, expanded, hidden, settings, last_seen.
 * Sets the fields given, creating the layout on first save.
 */
router.put("/:graph/layout", async (req, res) => {
  try {
    const patch: Partial<KgLayoutDocument> = { updated_at: new Date() };
    for (const key of LAYOUT_FIELDS) {
      if (req.body?.[key] !== undefined) (patch as any)[key] = req.body[key];
    }
    await getDb()
      .collection<KgLayoutDocument>("kg_layouts")
      .updateOne({ graph: req.params.graph }, { $set: patch }, { upsert: true });
    res.json({ ok: true });
  } catch (err: any) {
    console.error("[knowledge-graphs PUT /:graph/layout]", err);
    res.status(500).json({ error: err?.message ?? String(err) });
  }
});

export default router;
