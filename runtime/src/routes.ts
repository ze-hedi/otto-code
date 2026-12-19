// Agent routes that need a live agent or the playground on disk.
// Copied from web_app/backend/src/routes/agents.ts; the playground is always WORKSPACE here.
import { Router } from "express";
import fs from "fs";
import path from "path";
import readline from "readline";
import crypto from "crypto";
import { handleEventWithClient } from "../../agents/pi-agent-utils.js";
import {
  WORKSPACE, deactivate, getOrActivateAgent, getSessionKey, setSessionKey, markBusy, markIdle,
  getAgentBusyState, getBusyAgentIds, getAgentEmitter, getSessionAgent, getLiveSessionAgent, getAgentForVersion,
  setSessionOwner,
} from "./agents.js";
import { readSessionMeta, recordSessionVersion, removeSessionEntry } from "./session-meta.js";

const router = Router();
const SESSION_DIR = path.join(WORKSPACE, ".otto-sessions");

/** Path of `<agentId>-<sessionKey><suffix>` in `dir`, or null if the key escapes the dir. */
function sessionFile(dir: string, agentId: string, sessionKey: string, suffix = ".jsonl"): string | null {
  const filename = `${agentId}-${sessionKey}${suffix}`;
  return path.basename(filename) === filename ? path.join(dir, filename) : null;
}

function readJsonl(filePath: string): unknown[] {
  return fs.readFileSync(filePath, "utf-8")
    .split("\n")
    .filter((l) => l.trim())
    .map((l) => {
      try { return JSON.parse(l); } catch { return { type: "unparseable", raw: l }; }
    });
}

// ── Control plane: an agent's config changed ───────────────────────────────

router.post("/:id/deactivate", async (req, res) => {
  await deactivate(req.params.id);
  res.json({ ok: true });
});

// ── Agent busy status ──────────────────────────────────────────────────────

router.get("/running", (_req, res) => {
  res.json(getBusyAgentIds());
});

router.get("/:id/status", (req, res) => {
  res.json(getAgentBusyState(req.params.id, getSessionKey(req.params.id)));
});

// ── Full system prompt (includes tool snippets) ────────────────────────────

router.get("/:id/system-prompt", async (req, res) => {
  const agent = (await getSessionAgent(req.params.id, getSessionKey(req.params.id)))?.agent;
  if (!agent) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  const prompt = (agent as any).fullSystemPrompt ?? (agent as any)._baseSystemPrompt ?? null;
  res.json({ systemPrompt: prompt });
});

// ── Sessions on disk ──────────────────────────────────────────────────────

// Titles live in Mongo: the control plane adds them
router.get("/:id/sessions", async (req, res) => {
  if (!fs.existsSync(SESSION_DIR)) {
    res.json([]);
    return;
  }

  const prefix = `${req.params.id}-`;
  const files = fs.readdirSync(SESSION_DIR).filter(
    (f) => f.startsWith(prefix) && f.endsWith(".jsonl"),
  );

  const meta = readSessionMeta(SESSION_DIR);
  const sessions = await Promise.all(
    files.map(async (filename) => {
      const filePath = path.join(SESSION_DIR, filename);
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

      return { filename, sessionKey, title: null, sessionId, createdAt, sizeBytes: stat.size, versionId: meta[filename] ?? null };
    }),
  );

  res.json(sessions);
});

// The control plane deletes the session title
router.delete("/:id/sessions/:sessionKey", async (req, res) => {
  const filePath = sessionFile(SESSION_DIR, req.params.id, req.params.sessionKey);
  if (!filePath || !fs.existsSync(filePath)) {
    res.status(404).json({ error: "Session file not found" });
    return;
  }

  // If this is the active session, reset to "main"
  if (getSessionKey(req.params.id) === req.params.sessionKey) {
    setSessionKey(req.params.id, "main");
  }

  fs.unlinkSync(filePath);
  await removeSessionEntry(SESSION_DIR, path.basename(filePath));
  res.json({ ok: true });
});

router.get("/:id/sessions/:sessionKey/entries", (req, res) => {
  const filePath = sessionFile(SESSION_DIR, req.params.id, req.params.sessionKey);
  if (!filePath) {
    res.status(400).json({ error: "Invalid session key" });
    return;
  }
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: "Session file not found" });
    return;
  }
  res.json(readJsonl(filePath));
});

// ── Session notes: .otto-sessions/.notes/<agent_id>-<sessionKey>-notes.jsonl ──

const NOTE_KINDS = ["error", "good"] as const;
type NoteKind = (typeof NOTE_KINDS)[number];

interface SessionNote {
  id: string;
  entryId: string;
  kind: NoteKind;
  text: string;
  createdAt: string;
}

const NOTES_DIR = path.join(SESSION_DIR, ".notes");

router.get("/:id/sessions/:sessionKey/notes", (req, res) => {
  const filePath = sessionFile(NOTES_DIR, req.params.id, req.params.sessionKey, "-notes.jsonl");
  if (!filePath) {
    res.status(404).json({ error: "Agent or session not found" });
    return;
  }
  res.json(fs.existsSync(filePath) ? readJsonl(filePath) : []);
});

router.post("/:id/sessions/:sessionKey/notes", (req, res) => {
  const filePath = sessionFile(NOTES_DIR, req.params.id, req.params.sessionKey, "-notes.jsonl");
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

router.delete("/:id/sessions/:sessionKey/notes/:noteId", (req, res) => {
  const filePath = sessionFile(NOTES_DIR, req.params.id, req.params.sessionKey, "-notes.jsonl");
  if (!filePath || !fs.existsSync(filePath)) {
    res.status(404).json({ error: "Notes not found" });
    return;
  }
  const remaining = (readJsonl(filePath) as SessionNote[]).filter((n) => n.id !== req.params.noteId);
  fs.writeFileSync(filePath, remaining.map((n) => JSON.stringify(n) + "\n").join(""));
  res.json({ ok: true });
});

// Volatile sub-agents write `${name}-${toolCallId}-<key>.jsonl`; find it by tool call id.
router.get("/:id/subagent-sessions/:toolCallId/entries", (req, res) => {
  const toolCallId = req.params.toolCallId;
  if (toolCallId.includes("/") || toolCallId.includes("..") || !fs.existsSync(SESSION_DIR)) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  const match = fs.readdirSync(SESSION_DIR).find((f) => f.includes(`-${toolCallId}-`) && f.endsWith(".jsonl"));
  if (!match) {
    res.status(404).json({ error: "No sub-agent session for this tool call" });
    return;
  }
  res.json(readJsonl(path.join(SESSION_DIR, match)));
});

// ── Load a session from disk ──────────────────────────────────────────────

router.post("/:id/load-session", async (req, res) => {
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
  const prefix = `${req.params.id}-`;
  const key = filename.startsWith(prefix) ? filename.slice(prefix.length, -".jsonl".length) : null;
  if (key && getLiveSessionAgent(req.params.id, key)?.listSessions().includes(key)) {
    setSessionKey(req.params.id, key);
    res.json({ loaded: true });
    return;
  }

  const filePath = path.join(SESSION_DIR, filename);
  if (!fs.existsSync(filePath)) {
    res.status(404).json({ error: "Session file not found" });
    return;
  }

  // Reopen on the version the session started on, so it keeps that prompt, tools and skills
  const agent = await getAgentForVersion(req.params.id, readSessionMeta(SESSION_DIR)[filename] ?? null);
  if (!agent) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  try {
    if (key) {
      // Reopen under its own key so it doesn't replace another session
      if (!agent.listSessions().includes(key)) await agent.createNewSession(key);
      setSessionKey(req.params.id, key);
      setSessionOwner(req.params.id, key, agent);
    } else {
      await agent.loadSession(filePath);
      setSessionKey(req.params.id, "main");
      setSessionOwner(req.params.id, "main", agent);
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
  setSessionOwner(req.params.id, key, agent);
  res.json({ sessionKey: key });
});

// ── Chat SSE endpoint ──────────────────────────────────────────────────────

router.post("/:id/chat", async (req, res) => {
  // Guard: reject if this session is already streaming (other sessions of the agent may run)
  const sessionKey = getSessionKey(req.params.id);
  if (getAgentBusyState(req.params.id, sessionKey).busy) {
    res.status(409).json({ error: "This conversation is already processing a message" });
    return;
  }

  const sessionAgent = await getSessionAgent(req.params.id, sessionKey);
  if (!sessionAgent) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  const { agent, versionId } = sessionAgent;

  const { message, images } = req.body;
  if (!message) {
    res.status(400).json({ error: "message is required" });
    return;
  }

  // ── /compact command: run compaction and return JSON (no SSE) ──────────
  if (message.trim() === "/compact") {
    try {
      const result = await agent.compactSession({ key: sessionKey });
      res.json({ type: "compaction_done", ...result });
    } catch (err: any) {
      console.error("[chat] compaction error:", err);
      res.status(500).json({ error: err?.message ?? "Compaction failed" });
    }
    return;
  }

  const file = sessionFile(SESSION_DIR, req.params.id, sessionKey);
  if (versionId && file) await recordSessionVersion(SESSION_DIR, path.basename(file), versionId);

  const emitter = markBusy(req.params.id, sessionKey);

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  let closed = false;
  res.on("close", () => { closed = true; });

  const send = (payload: object) => {
    if (!closed) {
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

  const agent = getLiveSessionAgent(req.params.id, state.sessionKey);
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
  const agent = getLiveSessionAgent(req.params.id, getSessionKey(req.params.id));
  if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
  const { toolCallId } = req.body as { toolCallId?: string };
  if (!toolCallId) { res.status(400).json({ error: "toolCallId is required" }); return; }
  agent.approveToolCall(toolCallId);
  res.json({ success: true });
});

router.post("/:id/tool-reject", (req, res) => {
  const agent = getLiveSessionAgent(req.params.id, getSessionKey(req.params.id));
  if (!agent) { res.status(404).json({ error: "Agent not found" }); return; }
  const { toolCallId, comment } = req.body as { toolCallId?: string; comment?: string };
  if (!toolCallId) { res.status(400).json({ error: "toolCallId is required" }); return; }
  agent.rejectToolCall(toolCallId, comment);
  res.json({ success: true });
});

// ── SSE reconnection endpoint ──────────────────────────────────────────────

router.get("/:id/events", (req, res) => {
  const state = getAgentBusyState(req.params.id, getSessionKey(req.params.id));
  const emitter = state.busy ? getAgentEmitter(req.params.id, state.sessionKey) : undefined;

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders();

  if (!emitter) {
    res.write(`data: ${JSON.stringify({ type: "agent_idle" })}\n\n`);
    res.end();
    return;
  }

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
  const agent = (await getSessionAgent(req.params.id, getSessionKey(req.params.id)))?.agent;
  if (!agent) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }

  try {
    const messages = await agent.getMessages(getSessionKey(req.params.id));
    res.json(transformMessages(messages));
  } catch (err) {
    console.error(`[messages] Error:`, err);
    res.json([]);
  }
});

router.get("/:id/stats", (req, res) => {
  const agent = getLiveSessionAgent(req.params.id, getSessionKey(req.params.id));
  if (!agent) {
    res.status(404).json({ error: "Agent not running" });
    return;
  }
  try {
    res.json(agent.getSessionStats());
  } catch (err) {
    console.error(`[stats] Error:`, err);
    res.status(503).json({ error: "No active session. Send a message first." });
  }
});

export default router;
