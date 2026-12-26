// Observability LLM jobs, served by the observability server (the project's eval pod).
// Copied from web_app/backend/src/routes/agents.ts; sessions are read from WORKSPACE,
// and Mongo reads/writes go through the control plane.
import { Router } from "express";
import fs from "fs";
import path from "path";
import { runJudge } from "../../observability_tool/judge_agent.js";
import { loadErrors, notesPathFor } from "../../observability_tool/load-errors.js";
import { summariesPathFor, summarizeErrors, type SummarizedError } from "../../observability_tool/summarize-errors.js";
import { runTaxonomyAgent } from "../../observability_tool/taxonomy_agent.js";
import { firstExchange, runTitleAgent, TITLE_DEFAULT_MODEL, TITLE_SYSTEM_PROMPT, type TitleAgentConfig } from "../../observability_tool/title_agent.js";
import { WORKSPACE } from "../../common/config.js";
import { fetchObservabilityAgent, fetchSignal, putSessionTitle, putSignalResult } from "../../common/control-plane.js";

const router = Router();
const SESSION_DIR = path.join(WORKSPACE, ".otto-sessions");

/** Session files of this agent that have a notes file next to them. */
function sessionsWithNotes(agentId: string): string[] {
  if (!fs.existsSync(SESSION_DIR)) return [];
  return fs.readdirSync(SESSION_DIR)
    .filter((f) => f.startsWith(`${agentId}-`) && f.endsWith(".jsonl"))
    .map((f) => path.join(SESSION_DIR, f))
    .filter((p) => fs.existsSync(notesPathFor(p)));
}

/** Every error note of the agent, summarized (summaries are cached next to the notes). */
async function loadSummarizedErrors(agentId: string, summarizerModel?: string): Promise<SummarizedError[]> {
  const errors: SummarizedError[] = [];
  for (const session of sessionsWithNotes(agentId)) {
    const records = loadErrors(session);
    if (records.length) errors.push(...(await summarizeErrors(records, summariesPathFor(notesPathFor(session)), summarizerModel)));
  }
  return errors;
}

// ── Session title ─────────────────────────────────────────────────────────

router.post("/:id/sessions/:sessionKey/title", async (req, res) => {
  const filename = `${req.params.id}-${req.params.sessionKey}.jsonl`;
  if (path.basename(filename) !== filename) {
    res.status(400).json({ error: "Invalid session key" });
    return;
  }
  const filePath = path.join(SESSION_DIR, filename);
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: "Session file not found" });
    return;
  }
  const exchange = firstExchange(filePath);
  if (!exchange.some((m) => m.role === "user")) {
    res.status(400).json({ error: "Session has no user message yet" });
    return;
  }
  try {
    const saved = await fetchObservabilityAgent("titler");
    const title = await runTitleAgent(exchange, {
      name: "Title agent",
      model: saved?.model ?? TITLE_DEFAULT_MODEL,
      systemPrompt: saved?.systemPrompt ?? TITLE_SYSTEM_PROMPT,
      thinkingLevel: (saved?.thinkingLevel ?? "off") as TitleAgentConfig["thinkingLevel"],
    });
    if (!title) throw new Error("Title agent returned no text");
    await putSessionTitle(req.params.id, req.params.sessionKey, title);
    res.json({ title });
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Failed to create title" });
  }
});

// ── Taxonomy: runs take minutes, so they go in the background and the control plane polls ──

const taxonomyRuns = new Map<string, { status: "running" | "error"; error?: string }>();

router.get("/:id/taxonomy/run", (req, res) => {
  res.json(taxonomyRuns.get(req.params.id) ?? { status: "idle" });
});

router.post("/:id/taxonomy/run", async (req, res) => {
  const agentId = req.params.id;
  if (taxonomyRuns.get(agentId)?.status === "running") {
    res.status(409).json({ error: "A taxonomy run is already in progress" });
    return;
  }
  const models = (req.body?.models ?? {}) as Record<string, string | undefined>;

  taxonomyRuns.set(agentId, { status: "running" });
  res.status(202).json({ status: "running" });

  try {
    const errors = await loadSummarizedErrors(agentId, models.summarizer);
    if (errors.length === 0) throw new Error("No error notes to classify");
    await runTaxonomyAgent(errors, path.join(SESSION_DIR, ".notes", `${agentId}-taxonomy.json`), {
      model: models.taxonomy,
      assignerModel: models.assigner,
    });
    taxonomyRuns.delete(agentId);
  } catch (e: any) {
    console.error(`Taxonomy run failed for ${agentId}:`, e);
    taxonomyRuns.set(agentId, { status: "error", error: e?.message ?? String(e) });
  }
});

// ── Signals (LLM-as-judge over error notes) ───────────────────────────────

const SIGNAL_CONCURRENCY = 4;
type SignalRun = { agentId: string; status: "running" | "error"; done: number; total: number; error?: string };
const signalRuns = new Map<string, SignalRun>(); // signal_id → run

/** Runs of the agent's signals, keyed by signal id. */
router.get("/:id/signals/runs", (req, res) => {
  res.json(Object.fromEntries([...signalRuns].filter(([, run]) => run.agentId === req.params.id)));
});

// The control plane clears a finished run's error when the signal is edited
router.delete("/:id/signals/:signalId/run", (req, res) => {
  if (signalRuns.get(req.params.signalId)?.status === "running") {
    res.status(409).json({ error: "The signal is running" });
    return;
  }
  signalRuns.delete(req.params.signalId);
  res.json({ ok: true });
});

router.post("/:id/signals/:signalId/run", async (req, res) => {
  const signal = await fetchSignal(req.params.id, req.params.signalId);
  if (!signal) {
    res.status(404).json({ error: "Signal not found" });
    return;
  }
  if (signalRuns.get(signal.signal_id)?.status === "running") {
    res.status(409).json({ error: "The signal is already running" });
    return;
  }
  const run: SignalRun = { agentId: req.params.id, status: "running", done: 0, total: 0 };
  signalRuns.set(signal.signal_id, run);
  res.status(202).json({ status: "running" });

  try {
    // Summaries are usually cached by the taxonomy run; missing ones use the judge's model.
    const errors = await loadSummarizedErrors(req.params.id, signal.model);
    run.total = errors.length;
    const failures: string[] = [];
    let next = 0;
    const worker = async () => {
      while (next < errors.length) {
        const error = errors[next++];
        try {
          const judgment = await runJudge(signal, error);
          await putSignalResult(req.params.id, signal.signal_id, error.noteId, judgment);
        } catch (e: any) {
          failures.push(e?.message ?? String(e));
        }
        run.done++;
      }
    };
    await Promise.all(Array.from({ length: SIGNAL_CONCURRENCY }, worker));
    if (failures.length) throw new Error(`${failures.length} of ${errors.length} judgments failed: ${failures[0]}`);
    signalRuns.delete(signal.signal_id);
  } catch (e: any) {
    console.error(`Signal run failed for ${signal.name}:`, e);
    run.status = "error";
    run.error = e?.message ?? String(e);
  }
});

export default router;
