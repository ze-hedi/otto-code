import express, { Router } from "express";
import fs from "node:fs";
import path from "node:path";
import { insideFolder, projectPath } from "./project-files.js";

// Benders run monitor, ported from benders_tui/ts-plotter/server.ts. The solver posts the run
// (POST /set, /get_data, /micro_iter, ... /end) and the Benders page polls the GET routes.
// One run at a time, held in memory. The solver posts to the root of BENDERS_INGEST_PORT
// (see index.ts); the page reads under /benders on the main port. Both use this router.
const router = Router();

// Set by POST /end when the algorithm finishes. Every response carries it as the X-Ended
// header, so the page stops polling after one last (complete) fetch.
let ended = false;
router.use((_req, res, next) => {
  res.setHeader("X-Ended", String(ended));
  res.setHeader("Access-Control-Expose-Headers", "X-Ended");
  next();
});

router.post("/end", (_req, res) => {
  ended = true;
  console.log("[benders POST end] algorithm finished, page polling will stop");
  // The run is complete: save automatically, to the name and project chosen when the stream started.
  const file = saveDir && savePath(saveDir, currentSaveName);
  const err = file ? saveSnapshot(file) : "no project chosen on the Benders page";
  if (err) console.error(`[benders POST end] auto-save failed: ${err}`);
  res.json({ ok: true, saved: !err });
});

const data: { iteration: number[]; lb: number[]; ub: number[]; best_ub: number[] } = {
  iteration: [], lb: [], ub: [], best_ub: [],
};

router.post("/get_data", (req, res) => {
  const { iteration, lb, ub, best_ub } = req.body ?? {};
  if ([iteration, lb, ub, best_ub].some((v) => typeof v !== "number")) {
    res.status(400).json({ error: "iteration (int), lb, ub, best_ub (doubles) required" });
    return;
  }
  data.iteration.push(iteration);
  data.lb.push(lb);
  data.ub.push(ub);
  data.best_ub.push(best_ub);
  res.json({ ok: true, points: data.iteration.length });
});

router.get("/data", (_req, res) => {
  res.json(data);
});

function since(query: unknown) {
  return Math.max(0, Number.parseInt(String(query ?? "0"), 10) || 0);
}

// Micro-iterations, posted by MicroIterationsHttpSender. Times may arrive as strings; stored as numbers.
interface MicroIter {
  rank: number;
  sub_name: string;
  num_master_iter: number;
  num_micro_iter: number;
  nb_added_constraints: number;
  solving_time: number;
  elapsed_time: number;
  n_saturated_constraints: number;
  n_all_constraints: number;
  n_added_constraints_N: number;
  n_added_constraints_NK: number;
}
const microIters: MicroIter[] = [];

router.post("/micro_iter", (req, res) => {
  const b = req.body ?? {};
  const solving_time = Number(b.solving_time);
  const elapsed_time = Number(b.elapsed_time);
  const ints = [
    b.rank,
    b.num_master_iter,
    b.num_micro_iter,
    b.nb_added_constraints,
    b.n_saturated_constraints,
    b.n_all_constraints,
    b.n_added_constraints_N,
    b.n_added_constraints_NK,
  ];
  if (
    typeof b.sub_name !== "string" ||
    ints.some((v) => !Number.isInteger(v)) ||
    Number.isNaN(solving_time) ||
    Number.isNaN(elapsed_time)
  ) {
    res.status(400).json({
      error:
        "rank, num_master_iter, num_micro_iter, nb_added_constraints, n_saturated_constraints, n_all_constraints, n_added_constraints_N, n_added_constraints_NK (int), sub_name (string), solving_time, elapsed_time (numeric) required",
    });
    return;
  }
  microIters.push({
    rank: b.rank,
    sub_name: b.sub_name,
    num_master_iter: b.num_master_iter,
    num_micro_iter: b.num_micro_iter,
    nb_added_constraints: b.nb_added_constraints,
    solving_time,
    elapsed_time,
    n_saturated_constraints: b.n_saturated_constraints,
    n_all_constraints: b.n_all_constraints,
    n_added_constraints_N: b.n_added_constraints_N,
    n_added_constraints_NK: b.n_added_constraints_NK,
  });
  res.json({ ok: true, points: microIters.length });
});

// ?since=N returns only the records after the first N (incremental polling); same for the lists below.
router.get("/micro_iter", (req, res) => {
  res.json({ total: microIters.length, items: microIters.slice(since(req.query.since)) });
});

// Master iteration times, posted once per master iteration by rank 0.
interface MasterTime {
  num_master_iter: number;
  elapsed_time: number;
  master_resolution_time: number;
}
const masterTimes: MasterTime[] = [];

router.post("/master_times", (req, res) => {
  const b = req.body ?? {};
  const elapsed_time = Number(b.elapsed_time);
  const master_resolution_time = Number(b.master_resolution_time);
  if (!Number.isInteger(b.num_master_iter) || Number.isNaN(elapsed_time) || Number.isNaN(master_resolution_time)) {
    res.status(400).json({
      error: "num_master_iter (int), elapsed_time, master_resolution_time (numeric) required",
    });
    return;
  }
  masterTimes.push({ num_master_iter: b.num_master_iter, elapsed_time, master_resolution_time });
  res.json({ ok: true, points: masterTimes.length });
});

router.get("/master_times", (req, res) => {
  res.json({ total: masterTimes.length, items: masterTimes.slice(since(req.query.since)) });
});

// Cuts added to the master at each iteration (one entry per POST, in arrival order).
const addedCuts: number[] = [];

router.post("/added_cuts", (req, res) => {
  const n = req.body?.n_cuts_added;
  if (!Number.isInteger(n) || n < 0) {
    res.status(400).json({ error: "n_cuts_added (non-negative int) required" });
    return;
  }
  addedCuts.push(n);
  res.json({ ok: true, points: addedCuts.length });
});

router.get("/added_cuts", (req, res) => {
  res.json({ total: addedCuts.length, items: addedCuts.slice(since(req.query.since)) });
});

// Subproblem values, posted once per master iteration as a JSON array of
// [sub_name, master_value_approx, sub_value] tuples (one entry per POST, in arrival order).
type SubproblemValue = [sub_name: string, master_value_approx: number, sub_value: number];
const subproblemValues: SubproblemValue[][] = [];

router.post("/subproblems_values", (req, res) => {
  const b = req.body;
  if (
    !Array.isArray(b) ||
    b.some(
      (t) =>
        !Array.isArray(t) ||
        t.length !== 3 ||
        typeof t[0] !== "string" ||
        typeof t[1] !== "number" ||
        typeof t[2] !== "number",
    )
  ) {
    res.status(400).json({
      error: "body must be a JSON array of [sub_name (string), master_value_approx, sub_value (numeric)] tuples",
    });
    return;
  }
  subproblemValues.push(b.map((t: SubproblemValue) => [t[0], t[1], t[2]]));
  res.json({ ok: true, points: subproblemValues.length });
});

router.get("/subproblems_values", (req, res) => {
  res.json({ total: subproblemValues.length, items: subproblemValues.slice(since(req.query.since)) });
});

// Constraints added per micro-iteration, posted by every rank. Each record holds only that
// micro-iteration's new constraints; it matches the /micro_iter record with the same
// (rank, sub_name, num_master_iter, num_micro_iter).
interface AddedConstraints {
  rank: number;
  sub_name: string;
  num_master_iter: number;
  num_micro_iter: number;
  constraints: { name: string; is_N: boolean; is_inc: boolean; n_constraints: number }[];
  active_constraints: string[]; // names of the saturated constraints at this micro-iteration
}
const addedConstraints: AddedConstraints[] = [];

router.post("/added_constraints", (req, res) => {
  const b = req.body ?? {};
  const ints = [b.rank, b.num_master_iter, b.num_micro_iter];
  if (
    typeof b.sub_name !== "string" ||
    ints.some((v) => !Number.isInteger(v)) ||
    !Array.isArray(b.constraints) ||
    !Array.isArray(b.active_constraints) ||
    b.active_constraints.some((n: unknown) => typeof n !== "string") ||
    b.constraints.some(
      (c: any) =>
        typeof c !== "object" ||
        c === null ||
        typeof c.name !== "string" ||
        typeof c.is_N !== "boolean" ||
        typeof c.is_inc !== "boolean" ||
        !Number.isInteger(c.n_constraints),
    )
  ) {
    res.status(400).json({
      error:
        "rank, num_master_iter, num_micro_iter (int), sub_name (string), constraints ({ name: string, is_N: boolean, is_inc: boolean, n_constraints: int }[]), active_constraints (string[]) required",
    });
    return;
  }
  addedConstraints.push({
    rank: b.rank,
    sub_name: b.sub_name,
    num_master_iter: b.num_master_iter,
    num_micro_iter: b.num_micro_iter,
    constraints: b.constraints.map((c: AddedConstraints["constraints"][number]) => ({
      name: c.name,
      is_N: c.is_N,
      is_inc: c.is_inc,
      n_constraints: c.n_constraints,
    })),
    active_constraints: [...b.active_constraints],
  });
  res.json({ ok: true, points: addedConstraints.length });
});

// Optional ?sub_name= and ?num_master_iter= filters.
router.get("/added_constraints", (req, res) => {
  let items = addedConstraints.slice(since(req.query.since));
  if (typeof req.query.sub_name === "string") {
    items = items.filter((r) => r.sub_name === req.query.sub_name);
  }
  if (req.query.num_master_iter !== undefined) {
    const m = Number.parseInt(String(req.query.num_master_iter), 10);
    items = items.filter((r) => r.num_master_iter === m);
  }
  res.json({ total: addedConstraints.length, items });
});

// Subproblem names, posted once by rank 0 as a JSON array; the index is the subproblem id.
let subproblemNames: string[] = [];

// Open pages listen here (SSE); a POST /set means a new run started, so they reload.
const eventClients = new Set<express.Response>();
router.get("/events", (req, res) => {
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.flushHeaders();
  res.write(": connected\n\n");
  eventClients.add(res);
  req.on("close", () => eventClients.delete(res));
});

router.post("/set", (req, res) => {
  const names = req.body;
  if (!Array.isArray(names) || names.some((n) => typeof n !== "string")) {
    res.status(400).json({ error: "body must be a JSON array of strings" });
    return;
  }
  clearState();
  subproblemNames = names;
  for (const c of eventClients) c.write("event: new-run\ndata: {}\n\n");
  console.log(`[benders POST set] new run, ${names.length} subproblems`);
  res.json({ ok: true, count: names.length });
});

router.get("/set", (_req, res) => {
  res.json(subproblemNames);
});

function clearState() {
  ended = false;
  subproblemNames = [];
  data.iteration.length = 0;
  data.lb.length = 0;
  data.ub.length = 0;
  data.best_ub.length = 0;
  microIters.length = 0;
  masterTimes.length = 0;
  addedCuts.length = 0;
  subproblemValues.length = 0;
  addedConstraints.length = 0;
}

router.post("/reset", (_req, res) => {
  clearState();
  res.json({ ok: true });
});

// Save/load: snapshots of everything above, stored as <name>.json at the root of the otto
// project's folder (the page sends its project id) so they can be committed and shared.
const DEFAULT_SAVE_NAME = "benders_save";

// Chosen on the Benders page when starting a stream; /end auto-saves there.
let currentSaveName = DEFAULT_SAVE_NAME;
let saveDir: string | null = null;

async function projectDir(projectId: unknown): Promise<string | null> {
  return typeof projectId === "string" && projectId ? projectPath(projectId) : null;
}

// Maps a user-supplied name to a file in dir; null if the name is not a plain file name.
function savePath(dir: string, name: unknown): string | null {
  const base = (typeof name === "string" && name.trim() ? name.trim() : DEFAULT_SAVE_NAME).replace(/\.json$/i, "");
  if (!/^[\w. -]+$/.test(base) || base.startsWith(".")) return null;
  return path.join(dir, `${base}.json`);
}

// Returns an error message, or null on success.
function saveSnapshot(file: string): string | null {
  const snapshot = { data, subproblemNames, microIters, masterTimes, addedConstraints, addedCuts, subproblemValues };
  try {
    fs.writeFileSync(file, JSON.stringify(snapshot));
  } catch (e) {
    return `could not write save file: ${(e as Error).message}`;
  }
  console.log(`[benders save] ${file}`);
  return null;
}

const INVALID_NAME = "invalid file name (letters, digits, space, _ - . only)";

router.post("/save_name", async (req, res) => {
  const dir = await projectDir(req.body?.project);
  if (!dir) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  const file = savePath(dir, req.body?.name);
  if (!file) {
    res.status(400).json({ error: INVALID_NAME });
    return;
  }
  saveDir = dir;
  currentSaveName = path.basename(file, ".json");
  res.json({ ok: true, name: currentSaveName });
});

// Lists the JSON files at the root of the project (newest first) for the Load page.
router.get("/saves", async (req, res) => {
  try {
    const dir = await projectDir(req.query.project);
    if (!dir) {
      res.status(404).json({ error: "project not found" });
      return;
    }
    const saves = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".json") && savePath(dir, f))
      .map((f) => {
        const st = fs.statSync(path.join(dir, f));
        return { name: f.replace(/\.json$/, ""), modified: st.mtimeMs, size: st.size };
      })
      .sort((a, b) => b.modified - a.modified);
    res.json(saves);
  } catch (e) {
    res.status(500).json({ error: `could not list save folder: ${(e as Error).message}` });
  }
});

router.post("/save", async (req, res) => {
  const dir = await projectDir(req.body?.project);
  if (!dir) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  const file = savePath(dir, req.body?.name);
  if (!file) {
    res.status(400).json({ error: INVALID_NAME });
    return;
  }
  const err = saveSnapshot(file);
  if (err) {
    res.status(500).json({ error: err });
    return;
  }
  res.json({ ok: true, file, points: data.iteration.length });
});

// Replaces the run with the saved snapshot and flags it as ended so a (re)connecting page does
// not wait for more data. Responds with the snapshot.
router.post("/load", async (req, res) => {
  const dir = await projectDir(req.body?.project);
  if (!dir) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  const file = savePath(dir, req.body?.name);
  if (!file) {
    res.status(400).json({ error: "invalid file name" });
    return;
  }
  let snap: any;
  try {
    snap = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    const missing = (e as NodeJS.ErrnoException).code === "ENOENT";
    res.status(missing ? 404 : 500).json({
      error: missing ? "no save file found, click Save first" : `could not read save file: ${(e as Error).message}`,
    });
    return;
  }
  if (!Array.isArray(snap?.data?.iteration)) {
    res.status(400).json({ error: "not a Benders save file" });
    return;
  }
  data.iteration = snap.data.iteration;
  data.lb = snap.data.lb ?? [];
  data.ub = snap.data.ub ?? [];
  data.best_ub = snap.data.best_ub ?? [];
  subproblemNames = snap.subproblemNames ?? [];
  microIters.splice(0, microIters.length, ...(snap.microIters ?? []));
  masterTimes.splice(0, masterTimes.length, ...(snap.masterTimes ?? []));
  addedConstraints.splice(0, addedConstraints.length, ...(snap.addedConstraints ?? []));
  addedCuts.splice(0, addedCuts.length, ...(snap.addedCuts ?? []));
  subproblemValues.splice(0, subproblemValues.length, ...(snap.subproblemValues ?? []));
  ended = true;
  res.setHeader("X-Ended", "true");
  console.log(`[benders POST load] ${file} (${data.iteration.length} points)`);
  res.json({ data, subproblemNames, microIters, masterTimes, addedConstraints, addedCuts, subproblemValues });
});

// Returns a snapshot from the project's .experiments folder (opened from Files in the sidebar)
// without touching the run, so viewing one during a live run does not overwrite that run
// (unlike POST /load).
router.get("/experiment", async (req, res) => {
  const rel = req.query.path;
  if (typeof rel !== "string" || !rel.toLowerCase().endsWith(".json")) {
    res.status(400).json({ error: "path to a .json file required" });
    return;
  }
  const dir = await projectDir(req.query.project);
  if (!dir) {
    res.status(404).json({ error: "project not found" });
    return;
  }
  let snap: any;
  try {
    const file = insideFolder(path.join(dir, ".experiments"), rel);
    if (!file) {
      res.status(400).json({ error: "path outside .experiments" });
      return;
    }
    snap = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    res.status(404).json({ error: `could not read ${rel}: ${(e as Error).message}` });
    return;
  }
  if (!Array.isArray(snap?.data?.iteration)) {
    res.status(400).json({ error: "not a Benders save file" });
    return;
  }
  res.json({
    data: snap.data,
    subproblemNames: snap.subproblemNames ?? [],
    microIters: snap.microIters ?? [],
    masterTimes: snap.masterTimes ?? [],
    addedConstraints: snap.addedConstraints ?? [],
    addedCuts: snap.addedCuts ?? [],
    subproblemValues: snap.subproblemValues ?? [],
  });
});

export default router;
