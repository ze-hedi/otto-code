import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { Agent, Storage } from "./agent.js";
import { createCodingTools } from "./utils/tools.js";
import { terminalHandler } from "./utils/events.js";
import { PostgresStore } from "./utils/postgres.js";
import { AgentRuntime } from "./utils/runtime.js";

// Usage: npx tsx run_db.ts [session-id]   (pass an id to resume that session)
const store = await PostgresStore.connect(process.env.DATABASE_URL || "postgres://postgres@localhost:5432/otto_agents");
const resumeId = process.argv[2];
const playground = process.cwd();
const tools = createCodingTools(playground);
const sessionId = resumeId ?? randomUUID();
const runtime = resumeId
  ? await AgentRuntime.loadDbSession(store, resumeId, { tools })
  : new AgentRuntime(new Agent({
    storage: Storage.Db,
    store,
    sessionId,
    agentId: "coding-agent",
    model: "deepseek/deepseek-flash",
    systemPrompt: `You are a coding agent working in ${playground}. Read files before changing them. Make focused changes and report what you did.`,
    tools,
  }));
const input = createInterface({ input: process.stdin, output: process.stdout });

console.log(`${resumeId ? "Resumed" : "New"} session ${sessionId}`);
for (const message of await runtime.getMessages()) {
  if (message.role === "user") console.log(`You: ${message.content}`);
}

try {
  while (true) {
    const message = (await input.question("You: ")).trim();
    if (!message) continue;
    if (message === "/exit" || message === "/quit") break;
    try {
      await runtime.chat(message, terminalHandler());
    } catch (error) {
      console.error("Request failed:", error instanceof Error ? error.message : error);
    }
  }
} finally {
  input.close();
  runtime.closeSession();
  await runtime.flushed();
  await store.close();
  console.error(`Session stored in Postgres: ${sessionId} (resume with: npx tsx run_db.ts ${sessionId})`);
}
