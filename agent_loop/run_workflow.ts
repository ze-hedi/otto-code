// Small end-to-end check of patterns/workflow.ts with DeepSeek Flash:
// planner → delegate → (optimist, pessimist) → accumulate → writer
import { compileWorkflow, type WorkflowAgent } from "./patterns/workflow.js";

const agent = (description: string, systemPrompt: string): WorkflowAgent =>
  ({ description, settings: { model: "deepseek/deepseek-flash", maxTokens: 2048, systemPrompt } });

const workflow = compileWorkflow(
  {
    components: [
      { id: "planner", type: "agent" }, { id: "plan", type: "interface" },
      { id: "optimist", type: "agent" }, { id: "pessimist", type: "agent" },
      { id: "collect", type: "interface" }, { id: "writer", type: "agent" },
    ],
    connections: [
      { from: "planner", to: "plan" }, { from: "plan", to: "optimist" }, { from: "plan", to: "pessimist" },
      { from: "optimist", to: "collect" }, { from: "pessimist", to: "collect" }, { from: "collect", to: "writer" },
    ],
  },
  {
    planner: agent("Splits a question into tasks", "You plan. Give each next agent one short task about the user's question."),
    optimist: agent("Argues the upsides", "You list 3 upsides, one line each."),
    pessimist: agent("Argues the downsides", "You list 3 downsides, one line each."),
    writer: agent("Writes the final answer", "You write a balanced 4-sentence answer from the arguments you receive."),
  },
  { plan: { kind: "delegate" }, collect: { kind: "accumulate" } },
);

console.log("levels:", workflow.levels.map(level => level.join(", ")).join("  →  "));
const question = process.argv[2] ?? "Should a small team rewrite its backend in Rust?";
const outputs = await workflow.run({ planner: question }, event => {
  if (event.type === "agent_start") console.log(`\n▶ ${event.agentId} got:\n${event.message}`);
  else if (event.type === "tool_call") console.log(`  ${event.agentId} → ${event.call.name} ${JSON.stringify(event.call.arguments)}`);
  else if (event.type === "retry") console.log(`  ${event.agentId} retry ${event.attempt}/${event.maxRetries}: ${event.error.message}`);
  else if (event.type === "agent_end" && event.error) console.log(`  ${event.agentId} failed: ${event.reason}`);
});
console.log("\n=== writer ===\n" + outputs.writer);
