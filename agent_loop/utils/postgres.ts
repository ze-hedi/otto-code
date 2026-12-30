import pg from "pg";
import type { SessionInfo, SessionStore } from "./storage.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_sessions (
  session_id text PRIMARY KEY,
  agent_id text,
  agent_version text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS agent_session_entries (
  session_id text NOT NULL REFERENCES agent_sessions ON DELETE CASCADE,
  seq integer NOT NULL,
  entry jsonb NOT NULL,
  PRIMARY KEY (session_id, seq)
);
CREATE TABLE IF NOT EXISTS agent_subagent_sessions (
  session_id text PRIMARY KEY,
  parent_session_id text NOT NULL REFERENCES agent_sessions ON DELETE CASCADE,
  tool_call_node_id text NOT NULL,
  agent_id text,
  agent_version text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_subagent_sessions_parent ON agent_subagent_sessions (parent_session_id);
CREATE TABLE IF NOT EXISTS agent_subagent_entries (
  session_id text NOT NULL REFERENCES agent_subagent_sessions ON DELETE CASCADE,
  seq integer NOT NULL,
  entry jsonb NOT NULL,
  PRIMARY KEY (session_id, seq)
);`;

// Subagent sessions live in their own tables, attached to the parent's tool-call node.
const tables = (session: SessionInfo) => session.parentSessionId
  ? { sessions: "agent_subagent_sessions", entries: "agent_subagent_entries" }
  : { sessions: "agent_sessions", entries: "agent_session_entries" };

// One statement per batch; ON CONFLICT makes a retried batch harmless.
const insertEntries = (table: string) => `
INSERT INTO ${table} (session_id, seq, entry)
SELECT $1, $2::int + ord::int - 1, value FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS t(value, ord)
ON CONFLICT DO NOTHING`;

/** Postgres-backed sessions: one row per session, one row per JSONL entry. */
export class PostgresStore implements SessionStore {
  private constructor(private readonly pool: pg.Pool) {}

  /** Connects and creates the tables; throws if the database is unreachable. */
  static async connect(config: string | pg.PoolConfig): Promise<PostgresStore> {
    const pool = new pg.Pool(typeof config === "string" ? { connectionString: config } : config);
    try {
      await pool.query(SCHEMA);
    } catch (error) {
      await pool.end().catch(() => undefined);
      throw new Error(`Storage.Db unavailable: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    return new PostgresStore(pool);
  }

  async createSession(session: SessionInfo, entries: object[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      const table = tables(session);
      await client.query("BEGIN");
      if (session.parentSessionId) {
        if (!session.toolCallNodeId) throw new Error("A subagent session requires toolCallNodeId");
        await client.query(`INSERT INTO ${table.sessions} (session_id, parent_session_id, tool_call_node_id, agent_id, agent_version)
          VALUES ($1, $2, $3, $4, $5)`, [session.sessionId, session.parentSessionId, session.toolCallNodeId,
          session.agentId ?? null, session.agentVersion ?? null]);
      } else {
        await client.query(`INSERT INTO ${table.sessions} (session_id, agent_id, agent_version) VALUES ($1, $2, $3)`,
          [session.sessionId, session.agentId ?? null, session.agentVersion ?? null]);
      }
      await client.query(insertEntries(table.entries), [session.sessionId, 0, JSON.stringify(entries)]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async append(session: SessionInfo, fromSeq: number, entries: object[]): Promise<void> {
    const table = tables(session);
    await this.pool.query(`WITH touched AS (UPDATE ${table.sessions} SET updated_at = now() WHERE session_id = $1)
      ${insertEntries(table.entries)}`, [session.sessionId, fromSeq, JSON.stringify(entries)]);
  }

  readSession(sessionId: string): Promise<object[]> {
    return this.read("agent_session_entries", sessionId);
  }

  readSubagentSession(sessionId: string): Promise<object[]> {
    return this.read("agent_subagent_entries", sessionId);
  }

  private async read(table: string, sessionId: string): Promise<object[]> {
    const { rows } = await this.pool.query<{ entry: object }>(
      `SELECT entry FROM ${table} WHERE session_id = $1 ORDER BY seq`, [sessionId]);
    return rows.map(row => row.entry);
  }

  close(): Promise<void> {
    return this.pool.end();
  }
}
