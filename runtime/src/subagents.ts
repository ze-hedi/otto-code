import { Router } from "express";
import { runSubAgent } from "../../agents/sub-agent-pattern.js";
import type { SubAgentToolConfig } from "../../agents/pi-agent-types.js";

// Volatile sub-agents run on the pod of their own playground, so each one only sees its own project.
// Parent pod → control plane (finds the project, starts its pod) → that pod's POST /subagents/run,
// whose SSE answer streams back the same way.

const CONTROL_PLANE_URL = process.env.CONTROL_PLANE_URL!;
const RUNTIME_TOKEN = process.env.RUNTIME_TOKEN!;
const PROJECT_ID = process.env.PROJECT_ID!;
// Not imported from agents.ts, which imports this file
const WORKSPACE = process.env.WORKSPACE ?? "/workspace";

/** The parent side: sub-agents of a stored config, each run on its playground's pod. */
export function remoteSubAgents(subAgents: Record<string, any> | undefined): Record<string, SubAgentToolConfig> | undefined {
  return subAgents && Object.fromEntries(
    Object.entries(subAgents).map(([k, sa]) => [k, { ...sa, run: remoteRun({ ...sa, name: k }) }]),
  );
}

function remoteRun(config: any): NonNullable<SubAgentToolConfig["run"]> {
  return async (task, toolCallId, onEvent, signal) => {
    const res = await fetch(`${CONTROL_PLANE_URL}/internal/subagents/run`, {
      method: "POST",
      headers: { Authorization: `Bearer ${RUNTIME_TOKEN}`, "Content-Type": "application/json" },
      // No playground: the sub-agent works in this pod's project
      body: JSON.stringify({ config, task, toolCallId, projectId: PROJECT_ID }),
      signal,
    });
    if (!res.ok || !res.body) throw new Error(`${res.status} ${await res.text()}`);

    let buffer = "";
    for await (const chunk of res.body.pipeThrough(new TextDecoderStream())) {
      buffer += chunk;
      let end: number;
      while ((end = buffer.indexOf("\n\n")) !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (!line.startsWith("data: ")) continue; // ": ping" keep-alives
        const msg = JSON.parse(line.slice(6));
        if (msg.type === "event") onEvent(msg.event);
        else if (msg.type === "result") return msg.text;
        else if (msg.type === "error") throw new Error(msg.message);
      }
    }
    throw new Error("sub-agent stream ended without a result");
  };
}

/** Only what the parent shows of a sub-agent's run; message_update carries the whole partial message otherwise. */
function slim(event: any): object | null {
  switch (event.type) {
    case "message_update": {
      const e = event.assistantMessageEvent;
      if (e.type !== "text_delta" && e.type !== "thinking_delta") return null;
      return { type: event.type, assistantMessageEvent: { type: e.type, delta: e.delta } };
    }
    case "tool_execution_start":
      return { type: event.type, toolName: event.toolName, args: event.args };
    case "tool_execution_end":
      return { type: event.type, toolName: event.toolName, result: event.result, isError: event.isError };
    default:
      return null;
  }
}

// ── The sub pod side ─────────────────────────────────────────────────────────

const router = Router();

router.post("/run", async (req, res) => {
  const { config, task, toolCallId } = req.body ?? {};
  if (!config?.name || typeof task !== "string" || typeof toolCallId !== "string") {
    res.status(400).json({ error: "config, task and toolCallId are required" });
    return;
  }

  const abort = new AbortController();
  let closed = false;
  res.on("close", () => { closed = true; abort.abort(); }); // the parent stopped or left

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.flushHeaders();
  const write = (chunk: string) => { if (!closed) res.write(chunk); };
  const send = (payload: object) => write(`data: ${JSON.stringify(payload)}\n\n`);
  // fetch drops a body silent for 5 minutes; a long tool call must not cut the stream
  const ping = setInterval(() => write(": ping\n\n"), 30_000);

  try {
    const text = await runSubAgent({ ...config, playground: WORKSPACE }, task, toolCallId, (event) => {
      const e = slim(event);
      if (e) send({ type: "event", event: e });
    }, abort.signal);
    send({ type: "result", text });
  } catch (err) {
    send({ type: "error", message: err instanceof Error ? err.message : String(err) });
  } finally {
    clearInterval(ping);
    res.end();
  }
});

export default router;
