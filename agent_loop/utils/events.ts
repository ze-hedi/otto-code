import type { AgentEvent, EventCallback } from "./runtime.js";

/** Keep output state local to one CLI invocation. */
export function terminalHandler(): EventCallback {
  let currentType: "text" | "thinking" | undefined;
  return event => {
    switch (event.type) {
      case "agent_start":
        console.log("User:", event.message);
        break;
      case "turn_start":
        console.log(`\n--- Model round ${event.turn} ---`);
        currentType = undefined;
        break;
      case "text":
      case "thinking":
        if (event.type !== currentType) {
          if (currentType) process.stdout.write("\n");
          process.stdout.write(event.type === "thinking" ? "Thinking: " : "Response: ");
          currentType = event.type;
        }
        process.stdout.write(event.text);
        break;
      case "tool_call":
        console.log("\nTool call:", event.call.name, JSON.stringify(event.call.arguments));
        break;
      case "tool_execution_update":
        console.log("Tool update:", event.call.name, JSON.stringify(event.partialResult.content));
        break;
      case "tool_result":
        console.log(`Tool result (${event.call.name}):`, event.result.status === "blocked"
          ? "Refused" : JSON.stringify(event.result.result.content));
        break;
      case "turn_end":
        if (event.reason === "tool_calls" || event.reason === "tool_use") {
          console.log("Sending tool results back to the model.");
        }
        break;
      case "agent_end":
        console.log("\nFinished:", event.reason);
        break;
    }
  };
}

/** Map public events to the chat client's SSE payloads. Never forward raw provider chunks. */
export function handleEventWithClient(event: AgentEvent, send: (payload: object) => void | Promise<void>) {
  switch (event.type) {
    case "text":
      return send({ type: "delta", text: event.text });
    case "thinking":
      return send({ type: "thinking", text: event.text });
    case "tool_execution_start":
      return send({ type: "tool_start", name: event.call.name, toolCallId: event.call.id, args: event.call.arguments });
    case "tool_execution_update":
      return send({ type: "tool_update", name: event.call.name, toolCallId: event.call.id, partialResult: event.partialResult });
    case "tool_result":
      return send({ type: "tool_end", name: event.call.name, toolCallId: event.call.id,
        result: event.result.status === "blocked" ? { status: "blocked" } : event.result.result,
        isError: event.result.status !== "executed" });
    case "agent_end":
      if (event.error) return send({ type: "error", ...event.error });
      if (event.reason === "aborted") return send({ type: "done", reason: "aborted" });
      return send({ type: "done" });
  }
}
