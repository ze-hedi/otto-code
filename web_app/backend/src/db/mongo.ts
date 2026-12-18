import { MongoClient, Db } from "mongodb";
import type { WorkflowContent, WorkflowDocument } from "../types.js";

let client: MongoClient;
let db: Db;

export async function connectDb(uri = "mongodb://localhost:27017", dbName = "otto_web"): Promise<Db> {
  client = new MongoClient(uri);
  await client.connect();
  db = client.db(dbName);
  console.log(`Connected to MongoDB: ${dbName}`);
  return db;
}

export function getDb(): Db {
  if (!db) throw new Error("Database not connected. Call connectDb() first.");
  return db;
}

// ── Workflow CRUD ─────────────────────────────────────────────────────────────

function workflowsCol() {
  return getDb().collection<WorkflowDocument>("workflows");
}

export async function saveWorkflow(doc: WorkflowDocument): Promise<void> {
  await workflowsCol().insertOne(doc as any);
}

export async function getWorkflow(id: string): Promise<WorkflowDocument | null> {
  return workflowsCol().findOne({ workflow_id: id }, { projection: { _id: 0 } });
}

export async function getAllWorkflows(playground?: string): Promise<WorkflowDocument[]> {
  const filter: Record<string, any> = {};
  if (playground) filter.playground = playground;
  return workflowsCol().find(filter, { projection: { _id: 0 } }).sort({ updated_at: -1 }).toArray();
}

export async function updateWorkflow(id: string, patch: Partial<WorkflowDocument>): Promise<void> {
  await workflowsCol().updateOne(
    { workflow_id: id },
    { $set: { ...patch, updated_at: new Date() } },
  );
}

/** Replaces the edited fields with `content`; optional fields it lacks are removed. */
export async function setWorkflowContent(id: string, content: WorkflowContent, headVersionId: string): Promise<void> {
  const unset: Record<string, ""> = {};
  if (content.description === undefined) unset.description = "";
  if (content.interfaceConfigs === undefined) unset.interfaceConfigs = "";
  await workflowsCol().updateOne(
    { workflow_id: id },
    {
      $set: { ...content, head_version_id: headVersionId, updated_at: new Date() },
      ...(Object.keys(unset).length > 0 && { $unset: unset }),
    },
  );
}

export async function deleteWorkflow(id: string): Promise<void> {
  await workflowsCol().deleteOne({ workflow_id: id });
}

// ── Session titles (observability) ────────────────────────────────────────────

interface SessionTitleDoc {
  agent_id: string;
  session_key: string;
  title: string;
  updated_at: Date;
}

function sessionTitlesCol() {
  return getDb().collection<SessionTitleDoc>("session_titles");
}

export async function getSessionTitles(agentId: string): Promise<Map<string, string>> {
  const docs = await sessionTitlesCol().find({ agent_id: agentId }).toArray();
  return new Map(docs.map((d) => [d.session_key, d.title]));
}

export async function setSessionTitle(agentId: string, sessionKey: string, title: string): Promise<void> {
  await sessionTitlesCol().updateOne(
    { agent_id: agentId, session_key: sessionKey },
    { $set: { title, updated_at: new Date() } },
    { upsert: true },
  );
}

export async function deleteSessionTitle(agentId: string, sessionKey: string): Promise<void> {
  await sessionTitlesCol().deleteOne({ agent_id: agentId, session_key: sessionKey });
}

// ── Observability agent overrides (model / prompt edited from the agent form) ──

export interface ObservabilityAgentDoc {
  key: string;
  model?: string;
  systemPrompt?: string;
  thinkingLevel?: string;
  updated_at: Date;
}

function observabilityAgentsCol() {
  return getDb().collection<ObservabilityAgentDoc>("observability_agents");
}

export async function getObservabilityAgent(key: string): Promise<ObservabilityAgentDoc | null> {
  return observabilityAgentsCol().findOne({ key }, { projection: { _id: 0 } });
}

export async function saveObservabilityAgent(key: string, patch: Omit<ObservabilityAgentDoc, "key" | "updated_at">): Promise<void> {
  await observabilityAgentsCol().updateOne(
    { key },
    { $set: { ...patch, updated_at: new Date() } },
    { upsert: true },
  );
}

// ── Signals (LLM-as-judge over error notes) ───────────────────────────────────

export interface SignalDoc {
  signal_id: string;
  agent_id: string;
  name: string;
  /** What the judge looks for, e.g. "How rude is the assistant?" */
  prompt: string;
  outputType: "score" | "note";
  /** Upper bound of the score; only for outputType "score". */
  maxScore?: number;
  model: string;
  updated_at: Date;
}

export interface SignalResultDoc {
  signal_id: string;
  agent_id: string;
  note_id: string;
  score?: number;
  note?: string;
  reason?: string;
  updated_at: Date;
}

function signalsCol() {
  return getDb().collection<SignalDoc>("signals");
}

function signalResultsCol() {
  return getDb().collection<SignalResultDoc>("signal_results");
}

export async function getSignals(agentId: string): Promise<SignalDoc[]> {
  return signalsCol().find({ agent_id: agentId }, { projection: { _id: 0 } }).sort({ name: 1 }).toArray();
}

export async function getSignal(agentId: string, signalId: string): Promise<SignalDoc | null> {
  return signalsCol().findOne({ agent_id: agentId, signal_id: signalId }, { projection: { _id: 0 } });
}

export async function saveSignal(doc: Omit<SignalDoc, "updated_at">): Promise<void> {
  await signalsCol().updateOne(
    { agent_id: doc.agent_id, signal_id: doc.signal_id },
    { $set: { ...doc, updated_at: new Date() } },
    { upsert: true },
  );
}

export async function deleteSignal(agentId: string, signalId: string): Promise<void> {
  await signalsCol().deleteOne({ agent_id: agentId, signal_id: signalId });
  await clearSignalResults(agentId, signalId);
}

export async function clearSignalResults(agentId: string, signalId: string): Promise<void> {
  await signalResultsCol().deleteMany({ agent_id: agentId, signal_id: signalId });
}

export async function getSignalResults(agentId: string): Promise<SignalResultDoc[]> {
  return signalResultsCol().find({ agent_id: agentId }, { projection: { _id: 0 } }).toArray();
}

export async function setSignalResult(doc: Omit<SignalResultDoc, "updated_at">): Promise<void> {
  await signalResultsCol().updateOne(
    { agent_id: doc.agent_id, signal_id: doc.signal_id, note_id: doc.note_id },
    { $set: { ...doc, updated_at: new Date() } },
    { upsert: true },
  );
}
