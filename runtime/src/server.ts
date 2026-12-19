import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import { shutdownAgents } from "./agents.js";
import agentRoutes from "./routes.js";
import evalRoutes from "./eval-routes.js";
import workflowRoutes from "./workflow-routes.js";
import subAgentRoutes from "./subagents.js";

const PORT = Number(process.env.PORT ?? 8080);
const RUNTIME_TOKEN = process.env.RUNTIME_TOKEN;
const ROLE = process.env.ROLE ?? "main"; // main: chat and workflows; eval: observability
if (!process.env.PROJECT_ID || !process.env.CONTROL_PLANE_URL || !RUNTIME_TOKEN) {
  throw new Error("PROJECT_ID, CONTROL_PLANE_URL and RUNTIME_TOKEN are required");
}

const app = express();
app.use(express.json({ limit: "10mb" }));

app.get("/healthz", (_req, res) => {
  res.json({ ok: true, project: process.env.PROJECT_ID, role: ROLE });
});

// Only the control plane may call the routes below
app.use((req, res, next) => {
  if (req.headers.authorization !== `Bearer ${RUNTIME_TOKEN}`) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  next();
});

// Same paths as the backend, so the control plane forwards them unchanged
if (ROLE === "eval") {
  // The observability agents write their own sessions to the cwd: keep them in the project, apart from the chats
  const evalDir = path.join(process.env.WORKSPACE ?? "/workspace", ".otto-eval");
  fs.mkdirSync(evalDir, { recursive: true });
  process.chdir(evalDir);
  app.use("/agents", evalRoutes);
} else {
  app.use("/agents", agentRoutes);
  app.use("/workflows", workflowRoutes);
  app.use("/subagents", subAgentRoutes);
}

const server = app.listen(PORT, () => {
  console.log(`[runtime] ${ROLE} pod of project ${process.env.PROJECT_ID} on :${PORT}`);
});

process.on("SIGTERM", async () => {
  server.close();
  await shutdownAgents();
  process.exit(0);
});
