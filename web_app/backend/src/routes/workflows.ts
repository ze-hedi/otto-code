import { Router } from "express";
import { interfaceTools } from "../services/workflow-manager.js";
import { forwardTo } from "../services/pod-proxy.js";

// Workflows run in the project's runtime pod, mounted at /projects/:projectId/workflows.
// Only the interface defaults are answered here, they need no pod.
const router = Router({ mergeParams: true });

/**
 * GET /workflows/interface-defaults
 * Returns the hardcoded default values for each interface type.
 */
router.get("/interface-defaults", (_req, res) => {
  const paramDefaults: Record<string, Record<string, string>> = {
    delegate: {
      task: "a clear description of a task to be run. Be specific about expected inputs, outputs, files to create/modify, and acceptance criteria. For explorer tasks, specify the question to answer and the subfolder to explore. For verifier tasks, list every file the preceding workers touched so tests can be written for all of them.",
      agent: "which agent to assign this task to. Use 'explorer' to survey the codebase first, then 'worker' for implementation, and 'verifier' after every implementation batch.",
    },
    forward: {
      result: "the result of your work to forward to the next agent",
    },
    accumulate: {
      agent: "which agent produced this result",
      result: "the result produced by this agent to be accumulated into a single output",
    },
    route: {
      route: "which agent to route to",
      result: "the result/context to pass to the routed agent",
    },
  };

  const defaults: Record<string, { description: string; promptSnippet?: string; promptGuidelines?: string[]; paramDescriptions: Record<string, string> }> = {};

  for (const [key, tool] of interfaceTools.entries()) {
    defaults[key] = {
      description: tool.description,
      promptSnippet: tool.promptSnippet,
      promptGuidelines: tool.promptGuidelines,
      paramDescriptions: paramDefaults[key] ?? {},
    };
  }

  res.json(defaults);
});

// ── Live workflow routes: run in the project's runtime pod ──────────────────

const forward = forwardTo("/workflows");

for (const p of ["/status", "/events", "/agent-messages", "/:workflowId/sessions"]) {
  router.get(p, forward);
}
for (const p of ["/agents", "/compile", "/run", "/chat-agent", "/abort-agent", "/tool-approve", "/tool-reject"]) {
  router.post(p, forward);
}

export default router;
