import { Router } from "express";
import fs from "fs";
import path from "path";
import readline from "readline";
import crypto from "crypto";
import { createAgent, updateAgent, deleteAgent, getActiveAgent, getOrActivateAgent, getAgentDoc, getAllAgentDocs, getSessionKey, setSessionKey, markBusy, markIdle, getAgentBusyState, getBusyAgentIds, getAgentEmitter, setClarificationCallback, resolveClarification, restoreVersion, getHeadVersionId, getVersionConfig } from "../services/agent-manager.js";
import { listVersions } from "../services/versions.js";
import { handleEventWithClient } from "../../../../agents/pi-agent-utils.js";
import { createMcpBridge } from "../../../../agents/mcp-bridge.js";
import { SUMMARIZER_DEFAULT_MODEL, SUMMARIZER_SYSTEM_PROMPT } from "../../../../observability_tool/summarizer_agent.js";
import { ASSIGNER_DEFAULT_MODEL, ASSIGNER_SYSTEM_PROMPT, TAXONOMY_DEFAULT_MODEL, TAXONOMY_SYSTEM_PROMPT, runTaxonomyAgent } from "../../../../observability_tool/taxonomy_agent.js";
import { createAssignerTools, createTaxonomyTools, loadTaxonomy } from "../../../../observability_tool/taxonomy-tools.js";
import { loadErrors, notesPathFor } from "../../../../observability_tool/load-errors.js";
import { summariesPathFor, summarizeErrors, type SummarizedError } from "../../../../observability_tool/summarize-errors.js";
import { firstExchange, runTitleAgent, TITLE_DEFAULT_MODEL, TITLE_SYSTEM_PROMPT, type TitleAgentConfig } from "../../../../observability_tool/title_agent.js";
import { DEFAULT_MAX_SCORE, JUDGE_DEFAULT_MODEL, runJudge } from "../../../../observability_tool/judge_agent.js";
import { clearSignalResults, deleteSessionTitle, deleteSignal, getObservabilityAgent, getSessionTitles, getSignal, getSignalResults, getSignals, saveObservabilityAgent, saveSignal, setSessionTitle, setSignalResult, type SignalDoc } from "../db/mongo.js";
import type { SerializableAgentConfig } from "../types.js";

const router = Router();

/** Returns an error message if any skill path (agent or subagent) is not an existing absolute path. */
function validateSkillPaths(config: SerializableAgentConfig): string | null {
  const entries: [string, string[] | undefined][] = [
    ["skills", config.skills],
    ...Object.entries(config.subAgents ?? {}).map(([key, sa]) => [`subAgents.${key}.skills`, sa.skills] as [string, string[] | undefined]),
  ];
  for (const [where, paths] of entries) {
    for (const p of paths ?? []) {
      if (!path.isAbsolute(p)) return `${where}: path must be absolute: ${p}`;
      if (!fs.existsSync(p)) return `${where}: path does not exist: ${p}`;
    }
  }
  return null;
}

router.post("/", async (req, res) => {
  const config: SerializableAgentConfig = req.body;

  if (!config.model) {
    res.status(400).json({ error: "model is required" });
    return;
  }
  const skillError = validateSkillPaths(config);
  if (skillError) {
    res.status(400).json({ error: skillError });
    return;
  }

  const doc = await createAgent(config);
  res.status(201).json({
    agent_id: doc.agent_id,
    status: doc.status,
    created_at: doc.created_at,
    description: doc.config.description,
  });
});

/** Connects to an MCP server and returns its tools, so the form can verify the server is reachable. */
router.post("/mcp-check", async (req, res) => {
  const url = req.body?.url as string | undefined;
  if (!url) {
    res.status(400).json({ error: "url is required" });
    return;
  }
  try {
    const bridge = await Promise.race([
      createMcpBridge(url),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Timed out after 10s")), 10000)),
    ]);
    const tools = bridge.tools.map(({ name, description }) => ({ name, description }));
    await bridge.close().catch(() => {});
    res.json({ tools });
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

/** Lists skill folders (those containing SKILL.md) under <playground>/.skills. Empty if the folder doesn't exist. */
router.get("/skills", (req, res) => {
  const playground = req.query.playground as string | undefined;
  if (!playground || !path.isAbsolute(playground)) {
    res.json([]);
    return;
  }
  const skillsDir = path.join(playground, ".skills");
  if (!fs.existsSync(skillsDir)) {
    res.json([]);
    return;
  }
  const skills = fs.readdirSync(skillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(skillsDir, d.name, "SKILL.md")))
    .map((d) => ({ name: d.name, path: path.join(skillsDir, d.name) }));
  res.json(skills);
});

router.get("/", async (req, res) => {
  const playground = req.query.playground as string | undefined;
  const agents = await getAllAgentDocs(playground);
  res.json(agents);
});

// ── Title agent config (edited from the agent form; falls back to the hardcoded defaults) ──

async function titleAgentConfig() {
  const saved = await getObservabilityAgent("titler");
  return {
    name: "Title agent",
    model: saved?.model ?? TITLE_DEFAULT_MODEL,
    systemPrompt: saved?.systemPrompt ?? TITLE_SYSTEM_PROMPT,
    thinkingLevel: (saved?.thinkingLevel ?? "off") as TitleAgentConfig["thinkingLevel"],
  };
}

router.get("/title-agent", async (_req, res) => {
  res.json(await titleAgentConfig());
});

router.put("/title-agent", async (req, res) => {
  const { model, systemPrompt, thinkingLevel } = req.body ?? {};
  if (typeof model !== "string" || !model) {
    res.status(400).json({ error: "model is required" });
    return;
  }
  await saveObservabilityAgent("titler", {
    model,
    ...(typeof systemPrompt === "string" && systemPrompt.trim() && { systemPrompt }),
    ...(typeof thinkingLevel === "string" && { thinkingLevel }),
  });
  res.json({ agent_id: "titler" });
});

// Must stay above "/:id" or "running" is treated as an agent id.
router.get("/running", async (_req, res) => {
  const docs = await Promise.all(getBusyAgentIds().map((id) => getAgentDoc(id)));
  res.json(
    docs.flatMap((d) =>
      d ? [{ agent_id: d.agent_id, name: d.config.name ?? "Unnamed Agent", playground: d.config.playground }] : [],
    ),
  );
});

router.get("/:id", async (req, res) => {
  const doc = await getAgentDoc(req.params.id);
  if (!doc) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  res.json(doc);
});

// ── Update agent ──────────────────────────────────────────────────────────

router.put("/:id", async (req, res) => {
  const config: SerializableAgentConfig = req.body;
  if (!config.model) {
    res.status(400).json({ error: "model is required" });
    return;
  }
  const skillError = validateSkillPaths(config);
  if (skillError) {
    res.status(400).json({ error: skillError });
    return;
  }
  // An optional ?message= labels the version this edit creates
  const message = typeof req.query.message === "string" ? req.query.message : undefined;
  const doc = await updateAgent(req.params.id, config, message);
  if (!doc) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  res.json(doc);
});

// ── Versions ──────────────────────────────────────────────────────────────

/** The agent's version tree: every node with its parent link and ops, plus the current head. */
router.get("/:id/versions", async (req, res) => {
  const headVersionId = await getHeadVersionId(req.params.id);
  if (!headVersionId) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  res.json({ head_version_id: headVersionId, versions: await listVersions(req.params.id) });
});

/** One version with its full, rebuilt config. */
router.get("/:id/versions/:versionId", async (req, res) => {
  const result = await getVersionConfig(req.params.id, req.params.versionId);
  if (!result) {
    res.status(404).json({ error: "Version not found" });
    return;
  }
  res.json(result);
});

router.post("/:id/versions/:versionId/restore", async (req, res) => {
  const doc = await restoreVersion(req.params.id, req.params.versionId);
  if (!doc) {
    res.status(404).json({ error: "Agent or version not found" });
    return;
  }
  res.json(doc);
});

// ── Delete agent ──────────────────────────────────────────────────────────

router.delete("/:id", async (req, res) => {
  const deleted = await deleteAgent(req.params.id);
  if (!deleted) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  res.json({ deleted: true });
});

// ── Clone agent ───────────────────────────────────────────────────────────

/** Copies an agent's config (instructions, model, tools, skills, sub-agents) into another
 *  playground under a new id. Its sessions, notes and observability data are not copied. */
router.post("/:id/clone", async (req, res) => {
  const playground = req.body?.playground;
  if (typeof playground !== "string" || !playground) {
    res.status(400).json({ error: "playground is required" });
    return;
  }
  const source = await getAgentDoc(req.params.id);
  if (!source) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  const { subAgents } = source.config;
  const config: SerializableAgentConfig = {
    ...source.config,
    playground,
    // sub-agents that worked in the source playground move with the agent
    ...(subAgents && {
      subAgents: Object.fromEntries(
        Object.entries(subAgents).map(([key, sa]) => [
          key,
          sa.playground === source.config.playground ? { ...sa, playground } : sa,
        ]),
      ),
    }),
  };
  const skillError = validateSkillPaths(config);
  if (skillError) {
    res.status(400).json({ error: skillError });
    return;
  }
  // The clone's first version links to the source's current version
  res.status(201).json(await createAgent(config, await getHeadVersionId(source.agent_id)));
});

// ── Agent busy status ──────────────────────────────────────────────────────

router.get("/:id/status", (req, res) => {
  res.json(getAgentBusyState(req.params.id, getSessionKey(req.params.id)));
});

// ── Full system prompt (includes tool snippets) ────────────────────────────

router.get("/:id/system-prompt", async (req, res) => {
  const agent = await getOrActivateAgent(req.params.id);
  if (!agent) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  const prompt = (agent as any).fullSystemPrompt ?? (agent as any)._baseSystemPrompt ?? null;
  res.json({ systemPrompt: prompt });
});

// ── List sessions on disk ─────────────────────────────────────────────────

router.get("/:id/sessions", async (req, res) => {
  const doc = await getAgentDoc(req.params.id);
  if (!doc) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  const playground = doc.config.playground;
  if (!playground) {
    res.json([]);
    return;
  }

  const sessionDir = path.join(playground, ".otto-sessions");
  if (!fs.existsSync(sessionDir)) {
    res.json([]);
    return;
  }

  const prefix = `${doc.agent_id}-`;

  const files = fs.readdirSync(sessionDir).filter(
    (f) => f.startsWith(prefix) && f.endsWith(".jsonl"),
  );
  const titles = await getSessionTitles(doc.agent_id);

  const sessions = await Promise.all(
    files.map(async (filename) => {
      const filePath = path.join(sessionDir, filename);
      const stat = fs.statSync(filePath);
      const sessionKey = filename.slice(prefix.length, -".jsonl".length);

      // Read first line to get session header
      let sessionId: string | null = null;
      let createdAt: string | null = null;
      try {
        const rl = readline.createInterface({
          input: fs.createReadStream(filePath),
          crlfDelay: Infinity,
        });
        for await (const line of rl) {
          const parsed = JSON.parse(line);
          if (parsed.type === "session") {
            sessionId = parsed.id ?? null;
            createdAt = parsed.timestamp ?? null;
          }
          rl.close();
          break;
        }
      } catch {}

      return {
        filename,
        sessionKey,
        title: titles.get(sessionKey) ?? null,
        sessionId,
        createdAt,
        sizeBytes: stat.size,
      };
    }),
  );

  res.json(sessions);
});

// ── Delete a session file ─────────────────────────────────────────────────

router.delete("/:id/sessions/:sessionKey", async (req, res) => {
  const doc = await getAgentDoc(req.params.id);
  if (!doc) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  const playground = doc.config.playground;
  if (!playground) {
    res.status(400).json({ error: "Agent has no playground configured" });
    return;
  }

  const sessionDir = path.join(playground, ".otto-sessions");
  const filename = `${doc.agent_id}-${req.params.sessionKey}.jsonl`;
  const filePath = path.join(sessionDir, filename);

  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: "Session file not found" });
    return;
  }

  // If this is the active session, reset to "main"
  const activeKey = getSessionKey(req.params.id);
  if (activeKey === req.params.sessionKey) {
    setSessionKey(req.params.id, "main");
  }

  fs.unlinkSync(filePath);
  await deleteSessionTitle(doc.agent_id, req.params.sessionKey);
  res.json({ ok: true });
});

// ── Read session entries (observability) ──────────────────────────────────

function readJsonl(filePath: string): unknown[] {
  return fs.readFileSync(filePath, "utf-8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      try { return JSON.parse(l); } catch { return { type: "unparseable", raw: l }; }
    });
}

router.get("/:id/sessions/:sessionKey/entries", async (req, res) => {
  const doc = await getAgentDoc(req.params.id);
  if (!doc?.config.playground) {
    res.status(404).json({ error: "Agent or playground not found" });
    return;
  }
  // basename guard: sessionKey must not escape the sessions dir
  const filename = `${doc.agent_id}-${req.params.sessionKey}.jsonl`;
  if (path.basename(filename) !== filename) {
    res.status(400).json({ error: "Invalid session key" });
    return;
  }
  const filePath = path.join(doc.config.playground, ".otto-sessions", filename);
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: "Session file not found" });
    return;
  }
  res.json(readJsonl(filePath));
});

// ── Session title: a raw agent names the session from its first exchange ──

router.post("/:id/sessions/:sessionKey/title", async (req, res) => {
  const doc = await getAgentDoc(req.params.id);
  if (!doc?.config.playground) {
    res.status(404).json({ error: "Agent or playground not found" });
    return;
  }
  const filename = `${doc.agent_id}-${req.params.sessionKey}.jsonl`;
  if (path.basename(filename) !== filename) {
    res.status(400).json({ error: "Invalid session key" });
    return;
  }
  const filePath = path.join(doc.config.playground, ".otto-sessions", filename);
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
    const title = await runTitleAgent(exchange, await titleAgentConfig());
    if (!title) throw new Error("Title agent returned no text");
    await setSessionTitle(doc.agent_id, req.params.sessionKey, title);
    res.json({ title });
  } catch (err: any) {
    res.status(500).json({ error: err?.message ?? "Failed to create title" });
  }
});

// ── Session notes (error analysis + known-good responses for eval sets) ──
// Stored next to the session: .otto-sessions/.notes/<agent_id>-<sessionKey>-notes.jsonl

const NOTE_KINDS = ["error", "good"] as const;
type NoteKind = (typeof NOTE_KINDS)[number];

interface SessionNote {
  id: string;
  entryId: string;
  kind: NoteKind;
  text: string;
  createdAt: string;
}

async function notesPath(agentId: string, sessionKey: string): Promise<string | null> {
  const doc = await getAgentDoc(agentId);
  if (!doc?.config.playground) return null;
  const filename = `${doc.agent_id}-${sessionKey}-notes.jsonl`;
  if (path.basename(filename) !== filename) return null;
  return path.join(doc.config.playground, ".otto-sessions", ".notes", filename);
}

router.get("/:id/sessions/:sessionKey/notes", async (req, res) => {
  const filePath = await notesPath(req.params.id, req.params.sessionKey);
  if (!filePath) {
    res.status(404).json({ error: "Agent or session not found" });
    return;
  }
  res.json(fs.existsSync(filePath) ? readJsonl(filePath) : []);
});

router.post("/:id/sessions/:sessionKey/notes", async (req, res) => {
  const filePath = await notesPath(req.params.id, req.params.sessionKey);
  const { entryId, text, kind } = req.body ?? {};
  if (!filePath) {
    res.status(404).json({ error: "Agent or session not found" });
    return;
  }
  if (typeof entryId !== "string" || typeof text !== "string" || !text.trim()) {
    res.status(400).json({ error: "entryId and text are required" });
    return;
  }
  if (!NOTE_KINDS.includes(kind)) {
    res.status(400).json({ error: `kind must be one of: ${NOTE_KINDS.join(", ")}` });
    return;
  }
  const note: SessionNote = { id: crypto.randomUUID(), entryId, kind, text: text.trim(), createdAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, JSON.stringify(note) + "\n");
  res.json(note);
});

router.delete("/:id/sessions/:sessionKey/notes/:noteId", async (req, res) => {
  const filePath = await notesPath(req.params.id, req.params.sessionKey);
  if (!filePath || !fs.existsSync(filePath)) {
    res.status(404).json({ error: "Notes not found" });
    return;
  }
  const remaining = (readJsonl(filePath) as SessionNote[]).filter((n) => n.id !== req.params.noteId);
  fs.writeFileSync(filePath, remaining.map((n) => JSON.stringify(n) + "\n").join(""));
  res.json({ ok: true });
});

// ── Taxonomy (axial coding over error notes) ──────────────────────────────
// The two agents are hardcoded in observability_tool/; this only describes them.

router.get("/:id/taxonomy/config", async (req, res) => {
  const doc = await getAgentDoc(req.params.id);
  if (!doc?.config.playground) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  const notesDir = path.join(doc.config.playground, ".otto-sessions", ".notes");
  const notesFiles = fs.existsSync(notesDir)
    ? fs.readdirSync(notesDir).filter((f) => f.startsWith(`${doc.agent_id}-`) && f.endsWith("-notes.jsonl"))
    : [];
  let errorNotes = 0;
  let sessionsWithErrors = 0;
  for (const f of notesFiles) {
    // Older notes predate kinds and are treated as errors.
    const n = (readJsonl(path.join(notesDir, f)) as SessionNote[]).filter((note) => (note.kind ?? "error") === "error").length;
    errorNotes += n;
    if (n) sessionsWithErrors++;
  }

  const describe = (tools: { name: string; description: string }[]) => tools.map((t) => ({ name: t.name, description: t.description }));
  res.json({
    errorNotes,
    sessionsWithErrors,
    agents: [
      {
        key: "summarizer",
        name: "Summarizer",
        role: "Compacts the conversation before each flagged error.",
        defaultModel: SUMMARIZER_DEFAULT_MODEL,
        systemPrompt: SUMMARIZER_SYSTEM_PROMPT,
        tools: [],
      },
      {
        key: "taxonomy",
        name: "Taxonomy agent",
        role: "Orchestrator: discovers the failure categories, then delegates assignment.",
        defaultModel: TAXONOMY_DEFAULT_MODEL,
        systemPrompt: TAXONOMY_SYSTEM_PROMPT,
        tools: describe(createTaxonomyTools("", new Set())),
      },
      {
        key: "assigner",
        name: "Assigner",
        role: "Volatile sub-agent of the taxonomy agent: labels batches of ~20 errors, up to 3 in parallel.",
        parent: "taxonomy",
        defaultModel: ASSIGNER_DEFAULT_MODEL,
        systemPrompt: ASSIGNER_SYSTEM_PROMPT,
        tools: describe(createAssignerTools("", new Set())),
      },
    ],
  });
});

// Runs take minutes, so they go in the background and the page polls GET /:id/taxonomy.
const taxonomyRuns = new Map<string, { status: "running" | "error"; error?: string }>();

function taxonomyPathFor(playground: string, agentId: string): string {
  return path.join(playground, ".otto-sessions", ".notes", `${agentId}-taxonomy.json`);
}

/** Session files of this agent that have a notes file next to them. */
function sessionsWithNotes(playground: string, agentId: string): string[] {
  const dir = path.join(playground, ".otto-sessions");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => f.startsWith(`${agentId}-`) && f.endsWith(".jsonl"))
    .map((f) => path.join(dir, f))
    .filter((p) => fs.existsSync(notesPathFor(p)));
}

/** Every error note of the agent, summarized (summaries are cached next to the notes). */
async function loadSummarizedErrors(playground: string, agentId: string, summarizerModel?: string): Promise<SummarizedError[]> {
  const errors: SummarizedError[] = [];
  for (const session of sessionsWithNotes(playground, agentId)) {
    const records = loadErrors(session);
    if (records.length) errors.push(...(await summarizeErrors(records, summariesPathFor(notesPathFor(session)), summarizerModel)));
  }
  return errors;
}

router.post("/:id/taxonomy/run", async (req, res) => {
  const doc = await getAgentDoc(req.params.id);
  if (!doc?.config.playground) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  const agentId = doc.agent_id;
  if (taxonomyRuns.get(agentId)?.status === "running") {
    res.status(409).json({ error: "A taxonomy run is already in progress" });
    return;
  }
  const playground = doc.config.playground;
  const models = (req.body?.models ?? {}) as Record<string, string | undefined>;

  taxonomyRuns.set(agentId, { status: "running" });
  res.status(202).json({ status: "running" });

  try {
    const errors = await loadSummarizedErrors(playground, agentId, models.summarizer);
    if (errors.length === 0) throw new Error("No error notes to classify");
    await runTaxonomyAgent(errors, taxonomyPathFor(playground, agentId), {
      model: models.taxonomy,
      assignerModel: models.assigner,
    });
    taxonomyRuns.delete(agentId);
  } catch (e: any) {
    console.error(`Taxonomy run failed for ${agentId}:`, e);
    taxonomyRuns.set(agentId, { status: "error", error: e?.message ?? String(e) });
  }
});

/** The taxonomy with each category's errors as examples. */
router.get("/:id/taxonomy", async (req, res) => {
  const doc = await getAgentDoc(req.params.id);
  if (!doc?.config.playground) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  const agentId = doc.agent_id;
  const playground = doc.config.playground;
  const run = taxonomyRuns.get(agentId);
  const taxonomy = loadTaxonomy(taxonomyPathFor(playground, agentId));

  const signals = await getSignals(agentId);
  const signalResults = await getSignalResults(agentId);
  const examples = new Map<string, unknown[]>();
  const unassigned: unknown[] = [];
  for (const session of sessionsWithNotes(playground, agentId)) {
    const summariesPath = summariesPathFor(notesPathFor(session));
    const summaries = new Map<string, string>(
      fs.existsSync(summariesPath) ? (readJsonl(summariesPath) as any[]).map((s) => [s.noteId, s.summary]) : []
    );
    for (const r of loadErrors(session)) {
      const example = {
        noteId: r.noteId,
        sessionKey: r.sessionKey.slice(agentId.length + 1),
        entryId: r.entryId,
        remark: r.remark,
        message: r.message,
        summary: summaries.get(r.noteId) ?? null,
        signals: signals.flatMap((sig) => {
          const result = signalResults.find((x) => x.signal_id === sig.signal_id && x.note_id === r.noteId);
          return result ? [{ name: sig.name, maxScore: sig.maxScore ?? null, score: result.score ?? null, note: result.note ?? null, reason: result.reason ?? null }] : [];
        }),
      };
      const categoryId = taxonomy.assignments[r.noteId];
      if (categoryId) examples.set(categoryId, [...(examples.get(categoryId) ?? []), example]);
      else unassigned.push(example);
    }
  }

  res.json({
    status: run?.status ?? "idle",
    error: run?.error ?? null,
    categories: taxonomy.categories
      .map((c) => ({ ...c, examples: examples.get(c.id) ?? [] }))
      .sort((a, b) => b.examples.length - a.examples.length),
    unassigned,
  });
});

// ── Signals (LLM-as-judge over error notes) ───────────────────────────────

const SIGNAL_CONCURRENCY = 4;
const signalRuns = new Map<string, { status: "running" | "error"; done: number; total: number; error?: string }>();

/** Validates a signal body; returns the fields to save, or an error message. */
function parseSignal(body: any): Omit<SignalDoc, "signal_id" | "agent_id" | "updated_at"> | string {
  const name = String(body?.name ?? "").trim();
  const prompt = String(body?.prompt ?? "").trim();
  const model = String(body?.model ?? "").trim() || JUDGE_DEFAULT_MODEL;
  const outputType = body?.outputType;
  if (!name) return "Name is required";
  if (!prompt) return "Prompt is required";
  if (outputType !== "score" && outputType !== "note") return "outputType must be 'score' or 'note'";
  if (outputType === "note") return { name, prompt, model, outputType };
  const maxScore = Number(body?.maxScore ?? DEFAULT_MAX_SCORE);
  if (!Number.isInteger(maxScore) || maxScore < 1 || maxScore > 100) return "maxScore must be an integer from 1 to 100";
  return { name, prompt, model, outputType, maxScore };
}

router.get("/:id/signals", async (req, res) => {
  const doc = await getAgentDoc(req.params.id);
  if (!doc?.config.playground) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  const agentId = doc.agent_id;
  const errors = sessionsWithNotes(doc.config.playground, agentId).flatMap((session) =>
    loadErrors(session).map((r) => ({ noteId: r.noteId, sessionKey: r.sessionKey.slice(agentId.length + 1), remark: r.remark }))
  );
  const signals = await getSignals(agentId);
  res.json({
    defaultModel: JUDGE_DEFAULT_MODEL,
    signals: signals.map((sig) => ({ ...sig, run: signalRuns.get(sig.signal_id) ?? null })),
    errors,
    results: await getSignalResults(agentId),
  });
});

router.post("/:id/signals", async (req, res) => {
  const doc = await getAgentDoc(req.params.id);
  if (!doc) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  const fields = parseSignal(req.body);
  if (typeof fields === "string") {
    res.status(400).json({ error: fields });
    return;
  }
  const signal = { ...fields, signal_id: crypto.randomUUID(), agent_id: doc.agent_id };
  await saveSignal(signal);
  res.status(201).json(signal);
});

router.put("/:id/signals/:signalId", async (req, res) => {
  const existing = await getSignal(req.params.id, req.params.signalId);
  if (!existing) {
    res.status(404).json({ error: "Signal not found" });
    return;
  }
  const fields = parseSignal(req.body);
  if (typeof fields === "string") {
    res.status(400).json({ error: fields });
    return;
  }
  // Old results answer a different question once the prompt or output changes.
  if (fields.prompt !== existing.prompt || fields.outputType !== existing.outputType || fields.maxScore !== existing.maxScore) {
    await clearSignalResults(existing.agent_id, existing.signal_id);
  }
  await saveSignal({ ...fields, signal_id: existing.signal_id, agent_id: existing.agent_id });
  res.json({ ok: true });
});

router.delete("/:id/signals/:signalId", async (req, res) => {
  if (signalRuns.get(req.params.signalId)?.status === "running") {
    res.status(409).json({ error: "The signal is running" });
    return;
  }
  await deleteSignal(req.params.id, req.params.signalId);
  signalRuns.delete(req.params.signalId);
  res.json({ ok: true });
});

/** Judges every error note with the signal, in the background; GET /:id/signals shows progress. */
router.post("/:id/signals/:signalId/run", async (req, res) => {
  const doc = await getAgentDoc(req.params.id);
  const signal = await getSignal(req.params.id, req.params.signalId);
  if (!doc?.config.playground || !signal) {
    res.status(404).json({ error: "Signal not found" });
    return;
  }
  if (signalRuns.get(signal.signal_id)?.status === "running") {
    res.status(409).json({ error: "The signal is already running" });
    return;
  }
  const run: { status: "running" | "error"; done: number; total: number; error?: string } = { status: "running", done: 0, total: 0 };
  signalRuns.set(signal.signal_id, run);
  res.status(202).json({ status: "running" });

  try {
    // Summaries are usually cached by the taxonomy run; missing ones use the judge's model.
    const errors = await loadSummarizedErrors(doc.config.playground, doc.agent_id, signal.model);
    run.total = errors.length;
    const failures: string[] = [];
    let next = 0;
    const worker = async () => {
      while (next < errors.length) {
        const error = errors[next++];
        try {
          const judgment = await runJudge(signal, error);
          await setSignalResult({ signal_id: signal.signal_id, agent_id: doc.agent_id, note_id: error.noteId, ...judgment });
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

// Volatile sub-agents write `${name}-${toolCallId}-<key>.jsonl`; find it by tool call id.
router.get("/:id/subagent-sessions/:toolCallId/entries", async (req, res) => {
  const doc = await getAgentDoc(req.params.id);
  const toolCallId = req.params.toolCallId;
  if (!doc?.config.playground || toolCallId.includes("/") || toolCallId.includes("..")) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const playgrounds = new Set([
    doc.config.playground,
    ...Object.values(doc.config.subAgents ?? {}).map((sa: any) => sa.playground).filter(Boolean),
  ]);
  for (const pg of playgrounds) {
    const dir = path.join(pg, ".otto-sessions");
    if (!fs.existsSync(dir)) continue;
    const match = fs.readdirSync(dir).find((f) => f.includes(`-${toolCallId}-`) && f.endsWith(".jsonl"));
    if (match) {
      res.json(readJsonl(path.join(dir, match)));
      return;
    }
  }
  res.status(404).json({ error: "No sub-agent session for this tool call" });
});

// ── Load a session from disk ──────────────────────────────────────────────

router.post("/:id/load-session", async (req, res) => {
  const agent = await getOrActivateAgent(req.params.id);
  if (!agent) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  const doc = await getAgentDoc(req.params.id);
  if (!doc?.config.playground) {
    res.status(400).json({ error: "Agent has no playground configured" });
    return;
  }

  const { filename } = req.body;
  if (!filename || typeof filename !== "string" || !filename.endsWith(".jsonl")) {
    res.status(400).json({ error: "Invalid filename" });
    return;
  }

  // Prevent path traversal
  if (filename.includes("/") || filename.includes("\\") || filename.includes("..")) {
    res.status(400).json({ error: "Invalid filename" });
    return;
  }

  // <agentId>-<key>.jsonl belongs to session <key>: switch to it if it's live (it may still be streaming)
  const prefix = `${doc.agent_id}-`;
  const key = filename.startsWith(prefix) ? filename.slice(prefix.length, -".jsonl".length) : null;
  if (key && agent.listSessions().includes(key)) {
    setSessionKey(req.params.id, key);
    console.log(`[load-session] Switched to live session "${key}"`);
    res.json({ loaded: true });
    return;
  }

  const filePath = path.join(doc.config.playground, ".otto-sessions", filename);
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: "Session file not found" });
    return;
  }

  try {
    console.log(`[load-session] Loading session from: ${filePath}`);
    if (key) {
      // Reopen under its own key so it doesn't replace another session
      await agent.createNewSession(key);
      setSessionKey(req.params.id, key);
    } else {
      const session = await agent.loadSession(filePath);
      setSessionKey(req.params.id, "main");
      console.log(`[load-session] Session loaded, messages count: ${session.messages.length}`);
    }
    res.json({ loaded: true });
  } catch (err: any) {
    console.error(`[load-session] Error:`, err);
    res.status(500).json({ error: err?.message ?? "Failed to load session" });
  }
});

// ── Create a fresh session (avoids resuming old "main") ───────────────────

router.post("/:id/new-session", async (req, res) => {
  const agent = await getOrActivateAgent(req.params.id);
  if (!agent) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  const key = `chat-${Date.now()}`;
  await agent.createNewSession(key);
  setSessionKey(req.params.id, key);
  console.log(`[new-session] Created session "${key}" for agent ${req.params.id}`);
  res.json({ sessionKey: key });
});

// ── Chat SSE endpoint ──────────────────────────────────────────────────────

router.post("/:id/chat", async (req, res) => {
  console.log(`[chat] POST /agents/${req.params.id}/chat`);

  // Guard: reject if this session is already streaming (other sessions of the agent may run)
  const sessionKey = getSessionKey(req.params.id);
  if (getAgentBusyState(req.params.id, sessionKey).busy) {
    res.status(409).json({ error: "This conversation is already processing a message" });
    return;
  }

  const agent = await getOrActivateAgent(req.params.id);
  if (!agent) {
    console.log(`[chat] Agent not found: ${req.params.id}`);
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  const { message, images } = req.body;
  console.log(`[chat] message: "${message}"`);
  if (!message) {
    res.status(400).json({ error: "message is required" });
    return;
  }

  // ── /compact command: run compaction and return JSON (no SSE) ──────────
  if (message.trim() === "/compact") {
    try {
      const result = await agent.compactSession({ key: sessionKey });
      console.log(`[chat] compaction done — tokensBefore=${result.tokensBefore}`);
      res.json({ type: "compaction_done", ...result });
    } catch (err: any) {
      console.error("[chat] compaction error:", err);
      res.status(500).json({ error: err?.message ?? "Compaction failed" });
    }
    return;
  }

  const emitter = markBusy(req.params.id, sessionKey);

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  let closed = false;
  res.on("close", () => { closed = true; console.log("[chat] client disconnected"); });

  const send = (payload: object) => {
    if (!closed) {
      console.log("[chat] SSE send:", JSON.stringify(payload).slice(0, 200));
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
      (res.socket as any)?.flush?.();
      (res as any).flush?.();
    }
  };

  // Wire tool approval SSE event
  agent.onToolApprovalRequired((toolCallId, toolName, args) => {
    const payload = { type: 'tool_approval_required', toolCallId, name: toolName, args };
    send(payload);
    emitter.emit("event", payload);
  });

  // Wire clarification tool SSE event
  setClarificationCallback(req.params.id, (toolCallId, questions) => {
    const payload = { type: 'clarification_required', toolCallId, questions };
    send(payload);
    emitter.emit("event", payload);
  });

  try {
    await new Promise<void>((resolve, reject) => {
      agent.chat(message, (event) => {
        handleEventWithClient(event, send);
        // Broadcast to event bus so reconnecting clients receive events
        handleEventWithClient(event, (payload) => emitter.emit("event", payload));
        if (event.type === "agent_end") resolve();
      }, sessionKey, images).catch(reject);
    });
  } catch (err: any) {
    console.error("[chat] error:", err);
    send({ type: "error", message: err?.message ?? String(err) });
  } finally {
    markIdle(req.params.id, sessionKey);
    res.end();
  }
});

// ── Stop streaming endpoint ───────────────────────────────────────────────

router.post("/:id/stop", async (req, res) => {
  const state = getAgentBusyState(req.params.id, getSessionKey(req.params.id));
  if (!state.busy) {
    res.json({ stopped: false, reason: "not busy" });
    return;
  }

  const agent = getActiveAgent(req.params.id);
  if (!agent) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  try {
    await agent.abort(state.sessionKey);
  } catch (err: any) {
    console.error("[stop] abort error:", err);
  }

  res.json({ stopped: true });
});

// ── Tool approval endpoints ───────────────────────────────────────────────

router.post("/:id/tool-approve", (req, res) => {
  const agent = getActiveAgent(req.params.id);
  if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
  const { toolCallId } = req.body as { toolCallId?: string };
  if (!toolCallId) { res.status(400).json({ error: "toolCallId is required" }); return; }
  agent.approveToolCall(toolCallId);
  res.json({ success: true });
});

router.post("/:id/tool-reject", (req, res) => {
  const agent = getActiveAgent(req.params.id);
  if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
  const { toolCallId, comment } = req.body as { toolCallId?: string; comment?: string };
  if (!toolCallId) { res.status(400).json({ error: "toolCallId is required" }); return; }
  agent.rejectToolCall(toolCallId, comment);
  res.json({ success: true });
});

// ── Clarification answer endpoint ─────────────────────────────────────────────

router.post("/:id/clarification-answer", (req, res) => {
  const { toolCallId, answers } = req.body as { toolCallId?: string; answers?: string[] };
  if (!toolCallId || !Array.isArray(answers)) {
    res.status(400).json({ error: "toolCallId and answers[] are required" });
    return;
  }
  const resolved = resolveClarification(toolCallId, answers);
  res.json({ success: resolved });
});

// ── SSE reconnection endpoint ──────────────────────────────────────────────

router.get("/:id/events", (req, res) => {
  const state = getAgentBusyState(req.params.id, getSessionKey(req.params.id));
  if (!state.busy) {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders();
    res.write(`data: ${JSON.stringify({ type: "agent_idle" })}\n\n`);
    res.end();
    return;
  }

  const emitter = getAgentEmitter(req.params.id, state.sessionKey);
  if (!emitter) {
    res.setHeader("Content-Type", "text/event-stream");
    res.flushHeaders();
    res.write(`data: ${JSON.stringify({ type: "agent_idle" })}\n\n`);
    res.end();
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  const onEvent = (payload: object) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
    (res.socket as any)?.flush?.();
    (res as any).flush?.();
  };

  const onDone = () => {
    res.write(`data: ${JSON.stringify({ type: "agent_idle" })}\n\n`);
    res.end();
  };

  emitter.on("event", onEvent);
  emitter.once("done", onDone);

  res.on("close", () => {
    emitter.off("event", onEvent);
    emitter.off("done", onDone);
  });
});

// ── Message history endpoint ────────────────────────────────────────────────

interface ChatPart {
  type: "thinking" | "text" | "tool" | "compaction";
  content?: string;
  name?: string;
  input?: string;
  result?: string;
  isError?: boolean;
  status?: "running" | "done";
}

interface ChatMsg {
  role: "user" | "assistant";
  content: string;
  parts: ChatPart[];
}

function transformMessages(rawMessages: any[]): ChatMsg[] {
  const out: ChatMsg[] = [];

  // Collect tool results keyed by toolCallId for look-ahead attachment
  const toolResults = new Map<string, { content: string; isError: boolean }>();
  for (const msg of rawMessages) {
    if (msg.role === "toolResult") {
      const text = Array.isArray(msg.content)
        ? msg.content.map((c: any) => c.text ?? "").join("\n")
        : String(msg.content ?? "");
      const trimmed = text.length > 1500 ? text.slice(0, 1500) + "\n... (truncated)" : text;
      toolResults.set(msg.toolCallId, { content: trimmed, isError: !!msg.isError });
    }
  }

  for (const msg of rawMessages) {
    if (msg.role === "user") {
      const text = typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content.map((c: any) => c.text ?? "").join("\n")
          : "";
      out.push({ role: "user", content: text, parts: [] });
    } else if (msg.role === "assistant") {
      const parts: ChatPart[] = [];
      for (const block of msg.content ?? []) {
        if (block.type === "thinking") {
          parts.push({ type: "thinking", content: block.thinking });
        } else if (block.type === "text") {
          parts.push({ type: "text", content: block.text });
        } else if (block.type === "toolCall") {
          const tr = toolResults.get(block.id);
          parts.push({
            type: "tool",
            name: block.name,
            input: JSON.stringify(block.arguments, null, 2),
            result: tr?.content,
            isError: tr?.isError,
            status: "done",
          });
        }
      }
      out.push({ role: "assistant", content: "", parts });
    } else if (msg.role === "compactionSummary") {
      out.push({ role: "assistant", content: "", parts: [{ type: "compaction", content: msg.summary ?? "" }] });
    }
    // skip toolResult, bashExecution, etc.
  }

  return out;
}

router.get("/:id/messages", async (req, res) => {
  const agent = await getOrActivateAgent(req.params.id);
  if (!agent) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  try {
    const sessionKey = getSessionKey(req.params.id);
    const messages = await agent.getMessages(sessionKey);
    const transformed = transformMessages(messages);
    console.log(`[messages] Raw: ${messages.length}, Transformed: ${transformed.length}`);
    if (messages.length > 0) {
      console.log(`[messages] First raw role: ${(messages[0] as any).role}`);
    }
    res.json(transformed);
  } catch (err) {
    console.error(`[messages] Error:`, err);
    res.json([]);
  }
});

// GET /agents/:id/stats
router.get("/:id/stats", async (req, res) => {
  const agent = getActiveAgent(req.params.id);
  if (!agent) {
    res.status(404).json({ error: "Agent not running" });
    return;
  }
  try {
    const stats = agent.getSessionStats();
    res.json(stats);
  } catch (err) {
    console.error(`[stats] Error:`, err);
    res.status(503).json({ error: "No active session. Send a message first." });
  }
});

export default router;
