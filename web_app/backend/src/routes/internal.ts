import { Router } from "express";
import { getAgentDoc } from "../services/agent-manager.js";

// Called by the runtime pods (Bearer RUNTIME_TOKEN), which have no access to Mongo
const router = Router();

router.use((req, res, next) => {
  if (req.headers.authorization !== `Bearer ${process.env.RUNTIME_TOKEN}`) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  next();
});

// The pod builds the agent from this config
router.get("/agents/:id", async (req, res) => {
  const doc = await getAgentDoc(req.params.id);
  if (!doc) {
    res.status(404).json({ error: "Agent not found" });
    return;
  }
  res.json(doc);
});

export default router;
