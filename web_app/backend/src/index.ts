import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

// Resolve .env relative to the repo root (two levels up from web_app/backend/)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, "..", "..", "..", ".env");
console.log("[env] loading from:", envPath);
dotenv.config({ path: envPath });

console.log("[env] DEEPSEEK_API_KEY:", process.env.DEEPSEEK_API_KEY ? "SET" : "NOT SET");

import express from "express";
import cors from "cors";
import { connectDb } from "./db/mongo.js";
import agentRoutes from "./routes/agents.js";
import workflowRoutes from "./routes/workflows.js";
import workflowStoreRoutes from "./routes/workflow-store.js";
import projectRoutes from "./routes/projects.js";
import dashboardRoutes from "./routes/dashboards.js";
import knowledgeGraphRoutes from "./routes/knowledge-graphs.js";
import bendersRoutes from "./routes/benders.js";
import projectFilesRoutes from "./routes/project-files.js";

const app = express();
app.use(cors());
app.use(express.json({ limit: "25mb" }));

app.use("/agents", agentRoutes);
app.use("/workflows", workflowRoutes);
app.use("/workflow-store", workflowStoreRoutes);
app.use("/projects/:projectId/files", projectFilesRoutes);
app.use("/projects", projectRoutes);
app.use("/dashboards", dashboardRoutes);
app.use("/knowledge-graphs", knowledgeGraphRoutes);
app.use("/benders", bendersRoutes);

const PORT = process.env.PORT || 4000;

// The Benders solver posts its run to the root of this port (POST /set, /get_data, ...), the
// port of the former benders_tui/ts-plotter server, so the solver needs no change.
const BENDERS_INGEST_PORT = Number(process.env.BENDERS_INGEST_PORT || 3123);

async function main() {
  await connectDb();
  app.listen(PORT, () => {
    console.log(`Backend listening on http://localhost:${PORT}`);
  });

  const ingest = express();
  ingest.use(express.json({ limit: "25mb" }));
  ingest.use("/", bendersRoutes);
  // Express 5 hands a listen error to the callback. The ts-plotter server may still hold the
  // port; the rest of the backend keeps running.
  ingest.listen(BENDERS_INGEST_PORT, (err?: NodeJS.ErrnoException) => {
    if (err) {
      console.error(`[benders] cannot receive runs on port ${BENDERS_INGEST_PORT}: ${err.code ?? err.message}`);
    } else {
      console.log(`Benders runs received on http://localhost:${BENDERS_INGEST_PORT}`);
    }
  });
}

main().catch(console.error);
