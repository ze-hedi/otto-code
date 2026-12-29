import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { agentPathFromArgs, loadAgentConfig } from "../src/agent-config.js";

test("agent argument accepts one JSON path", () => {
  assert.equal(agentPathFromArgs([]), undefined);
  assert.equal(agentPathFromArgs(["--agent", "my-agent.json"]), "my-agent.json");
  assert.throws(() => agentPathFromArgs(["--agent"]), /Usage/);
  assert.throws(() => agentPathFromArgs(["--agent", "a.json", "--agent", "b.json"]), /Usage/);
});

test("custom agent config loads tool selection and skill paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-config-"));
  const path = join(dir, "agent.json");
  writeFileSync(path, JSON.stringify({ model: "deepseek/deepseek-flash", systemPrompt: "Review code", maxTokens: 2000,
    builtInTools: ["read", "bash"], skills: ["./skills/reviewer"] }));
  assert.deepEqual(loadAgentConfig(path), {
    model: "deepseek/deepseek-flash", systemPrompt: "Review code", maxTokens: 2000,
    contextWindow: undefined, generation: undefined,
    builtInTools: ["read", "bash"], skills: [join(dir, "skills/reviewer")], subagents: undefined,
  });
});

test("invalid agent config reports the bad field", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-config-"));
  const path = join(dir, "agent.json");
  writeFileSync(path, JSON.stringify({ model: "deepseek/deepseek-flash", systemPrompt: "Review code", maxTokens: 2000,
    builtInTools: ["unknown"] }));
  assert.throws(() => loadAgentConfig(path), /builtInTools/);
});

test("subagent config resolves its playground and skills beside the JSON file", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-config-"));
  const path = join(dir, "agent.json");
  writeFileSync(path, JSON.stringify({ model: "deepseek/deepseek-flash", systemPrompt: "Lead", maxTokens: 2000,
    subagents: [{ name: "reviewer", description: "Review code", guidelines: ["Inspect first"],
      model: "deepseek/deepseek-flash", systemPrompt: "Review the task", maxTokens: 1000,
      playground: "./review", builtInTools: ["read"], skills: ["./skills/reviewer"] }] }));
  assert.deepEqual(loadAgentConfig(path).subagents, [{
    name: "reviewer", description: "Review code", guidelines: ["Inspect first"], model: "deepseek/deepseek-flash",
    systemPrompt: "Review the task", reasoningEffort: undefined, maxTokens: 1000,
    playground: join(dir, "review"), builtInTools: ["read"], skills: [join(dir, "skills/reviewer")],
  }]);
});
