import "./env.js";
import express from "express";
import cors from "cors";
import { connectDb } from "./db/mongo.js";
import agentRoutes from "./routes/agents.js";
import workflowRoutes from "./routes/workflows.js";
import workflowStoreRoutes from "./routes/workflow-store.js";
import projectRoutes from "./routes/projects.js";
import dashboardRoutes from "./routes/dashboards.js";
import bendersRoutes from "./routes/benders.js";
import projectFilesRoutes from "./routes/project-files.js";
import runtimeRoutes from "./routes/runtime.js";
import internalRoutes from "./routes/internal.js";
import { proxy } from "./services/pod-proxy.js";

const app = express();
app.use(cors());
app.use(express.json({ limit: "25mb" }));

app.use("/agents", agentRoutes);
app.use("/workflows", workflowRoutes);
app.use("/projects/:projectId/workflows", workflowRoutes);
app.use("/workflow-store", workflowStoreRoutes);
app.use("/projects/:projectId/files", projectFilesRoutes);
app.use("/projects/:projectId/runtime", runtimeRoutes);
app.use("/projects/:projectId/agents", agentRoutes);
app.use("/internal", internalRoutes);
// The MCP servers the project's runtime finds in otto-mcps
app.get("/projects/:projectId/mcp-servers", (req, res) => proxy(req, res, req.params.projectId, "/mcp-servers"));
app.use("/projects", projectRoutes);
app.use("/dashboards", dashboardRoutes);
app.use("/benders", bendersRoutes);

const PORT = process.env.PORT || 4000;

// The Benders solver posts its run to the root of this port (POST /set, /get_data, ...), the
// port of the former benders_tui/ts-plotter server, so the solver needs no change.
const BENDERS_INGEST_PORT = Number(process.env.BENDERS_INGEST_PORT || 3123);

async function main() {
  await connectDb(process.env.MONGO_URI);
  app.listen(PORT, () => {
    console.log(`Backend listening on http://localhost:${PORT}`);
  });

}

main().catch(console.error);
