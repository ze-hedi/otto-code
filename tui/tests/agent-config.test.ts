import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { agentName, cliPathsFromArgs, defaultAgentPaths, loadAgentConfig, saveAgentMaxTokens, withRepo, withTeam } from "../src/agent-config.js";

test("--agent can be given several times", () => {
  assert.deepEqual(cliPathsFromArgs([]), { agents: [] });
  assert.deepEqual(cliPathsFromArgs(["--agent", "my-agent.json"]), { agents: ["my-agent.json"] });
  assert.deepEqual(cliPathsFromArgs(["--agent", "a.json", "--agent", "dir/b.json"]), { agents: ["a.json", "dir/b.json"] });
  assert.throws(() => cliPathsFromArgs(["--agent"]), /Usage/);
  assert.throws(() => cliPathsFromArgs(["--agent", "a.json", "--agent", "other/a.json"]), /named a/);
  assert.equal(agentName("/x/kg-creator.json"), "kg-creator");
});

test("--resume is gone: saved sessions open from /sessions", () => {
  assert.throws(() => cliPathsFromArgs(["--resume", "run.jsonl"]), /Usage: meri-code \[--agent <file>\.json\]\.\.\. \| meri-code --webview/);
  assert.throws(() => cliPathsFromArgs(["--agent", "agent.json", "--resume", "run.jsonl"]), /Usage/);
});

test("custom agent config loads tool selection and skill paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-config-"));
  const path = join(dir, "agent.json");
  writeFileSync(path, JSON.stringify({ model: "deepseek/deepseek-flash", systemPrompt: "Review code", maxTokens: 2000,
    builtInTools: ["read", "bash"], permissions: { ask: [], allowBash: [], denyBash: [] }, skills: ["./skills/reviewer"] }));
  assert.deepEqual(loadAgentConfig(path), {
    model: "deepseek/deepseek-flash", systemPrompt: "Review code", maxTokens: 2000,
    contextWindow: undefined, generation: undefined,
    builtInTools: ["read", "bash"], permissions: { ask: [], allowBash: [], denyBash: [] }, skills: [join(dir, "skills/reviewer")], subagents: undefined,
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

test("subagent config may omit an output token limit", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-config-"));
  const path = join(dir, "agent.json");
  writeFileSync(path, JSON.stringify({ model: "deepseek/test", systemPrompt: "Lead", maxTokens: 2000,
    subagents: [{ name: "explorer", description: "Explore", model: "deepseek/test",
      systemPrompt: "Inspect", playground: "." }] }));
  assert.equal(loadAgentConfig(path).subagents?.[0].maxTokens, undefined);
});

test("subagent config accepts a positive context window", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-config-"));
  const path = join(dir, "agent.json");
  const subagent = { name: "explorer", description: "Explore", model: "deepseek/test", systemPrompt: "Inspect", playground: "." };
  writeFileSync(path, JSON.stringify({ model: "deepseek/test", systemPrompt: "Lead", maxTokens: 2000,
    subagents: [{ ...subagent, contextWindow: 64000 }] }));
  assert.equal(loadAgentConfig(path).subagents?.[0].contextWindow, 64000);
  writeFileSync(path, JSON.stringify({ model: "deepseek/test", systemPrompt: "Lead", maxTokens: 2000,
    subagents: [{ ...subagent, contextWindow: 0 }] }));
  assert.throws(() => loadAgentConfig(path), /subagents\[0\]\.contextWindow must be a positive integer/);
});

test("permissions accept bash rules and the legacy requireApproval list", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-config-"));
  const path = join(dir, "agent.json");
  const base = { model: "deepseek/test", systemPrompt: "Lead", maxTokens: 2000 };
  writeFileSync(path, JSON.stringify({ ...base, permissions: { ask: ["bash"], allowBash: ["git status"], denyBash: ["rm -rf /"] } }));
  assert.deepEqual(loadAgentConfig(path).permissions, { ask: ["bash"], allowBash: ["git status"], denyBash: ["rm -rf /"] });
  writeFileSync(path, JSON.stringify({ ...base, requireApproval: ["write"] }));
  assert.deepEqual(loadAgentConfig(path).permissions, { ask: ["write"], allowBash: [], denyBash: [] });
  writeFileSync(path, JSON.stringify({ ...base, permissions: { ask: ["bash"], allow: [] } }));
  assert.throws(() => loadAgentConfig(path), /Unknown permissions field: allow/);
  writeFileSync(path, JSON.stringify({ ...base, permissions: { allowBash: [""] } }));
  assert.throws(() => loadAgentConfig(path), /permissions.allowBash/);
  writeFileSync(path, JSON.stringify({ ...base, permissions: {}, requireApproval: [] }));
  assert.throws(() => loadAgentConfig(path), /permissions.ask/);
});

test("subagent permissions only list tools the subagent has", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-config-"));
  const path = join(dir, "agent.json");
  const tester = { name: "tester", description: "Test", model: "deepseek/test", systemPrompt: "Test", playground: ".", builtInTools: ["read", "bash"] };
  const write = (permissions: unknown) => writeFileSync(path, JSON.stringify({ model: "deepseek/test", systemPrompt: "Lead", maxTokens: 2000,
    subagents: [{ ...tester, permissions }, { ...tester, name: "explorer" }] }));
  write({ ask: ["bash"], allowBash: ["npm test"] });
  const [asking, free] = loadAgentConfig(path).subagents!;
  assert.deepEqual(asking.permissions, { ask: ["bash"], allowBash: ["npm test"], denyBash: [] });
  assert.equal(free.permissions, undefined);
  write({ ask: ["edit"] });
  assert.throws(() => loadAgentConfig(path), /subagents\[0\]\.permissions\.ask lists edit/);
});

test("agent and subagents load the MCP servers they start, cwd relative to the card", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-config-"));
  const path = join(dir, "agent.json");
  const server = (tools: string) => ({ command: "uv", args: ["run", "python", "-m", "app.stdio", tools], cwd: "../kg" });
  writeFileSync(path, JSON.stringify({ model: "deepseek/deepseek-flash", systemPrompt: "Build the graph",
    mcpServers: { knowledge_graph: { ...server("all"), env: { MEMGRAPH_URI: "bolt://db:7687" }, callTimeoutMs: 300000 } },
    subagents: [{ name: "class_extractor", description: "Extracts classes", model: "deepseek/deepseek-flash",
      systemPrompt: "Extract", playground: ".", mcpServers: { knowledge_graph: { command: "kg-server" } } }] }));
  const config = loadAgentConfig(path);
  assert.deepEqual(config.mcpServers, { knowledge_graph: { ...server("all"), cwd: resolve(dir, "../kg"),
    env: { MEMGRAPH_URI: "bolt://db:7687" }, callTimeoutMs: 300000 } });
  assert.deepEqual(config.subagents?.[0].mcpServers, { knowledge_graph: { command: "kg-server" } });
});

test("invalid MCP servers report the bad field", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-config-"));
  const path = join(dir, "agent.json");
  const write = (mcpServers: unknown) => writeFileSync(path, JSON.stringify({ model: "deepseek/deepseek-flash", systemPrompt: "x", mcpServers }));
  write({ "bad-name": { command: "kg" } });
  assert.throws(() => loadAgentConfig(path), /invalid server name/);
  write({ kg: { url: "http://localhost:8100/mcp/" } });
  assert.throws(() => loadAgentConfig(path), /mcpServers\.kg\.url: meri-code starts its MCP servers itself/);
  write({ kg: { args: ["serve"] } });
  assert.throws(() => loadAgentConfig(path), /mcpServers\.kg\.command/);
  write({ kg: { command: "kg", args: "serve" } });
  assert.throws(() => loadAgentConfig(path), /mcpServers\.kg\.args must be an array/);
  write({ kg: { command: "kg", env: { PORT: 8100 } } });
  assert.throws(() => loadAgentConfig(path), /mcpServers\.kg\.env must map variable names to strings/);
  write({ kg: { command: "kg", callTimeoutMs: 0 } });
  assert.throws(() => loadAgentConfig(path), /callTimeoutMs/);
  write({ kg: { command: "kg", headers: {} } });
  assert.throws(() => loadAgentConfig(path), /Unknown mcpServers\.kg field: headers/);
});

test("{{REPO}} is filled with the launch folder in prompts and subagent playgrounds", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-config-"));
  const path = join(dir, "agent.json");
  writeFileSync(path, JSON.stringify({ model: "deepseek/deepseek-flash", systemPrompt: "Open {{REPO}}",
    subagents: [{ name: "x", description: "d", model: "deepseek/deepseek-flash", systemPrompt: "Read {{REPO}}", playground: "{{REPO}}" }] }));
  const config = withRepo(loadAgentConfig(path), "/work/repo");
  assert.equal(config.systemPrompt, "Open /work/repo");
  assert.equal(config.subagents?.[0].systemPrompt, "Read /work/repo");
  assert.equal(config.subagents?.[0].playground, "/work/repo");
});

test("--webview runs alone", () => {
  assert.deepEqual(cliPathsFromArgs(["--webview"]), { agents: [], webview: true });
  assert.throws(() => cliPathsFromArgs(["--webview", "--agent", "a.json"]), /meri-code --webview/);
});

test("saveAgentMaxTokens writes the limit and deletes the key when cleared", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-config-"));
  const path = join(dir, "agent.json");
  writeFileSync(path, JSON.stringify({ model: "deepseek/test", systemPrompt: "Lead", maxTokens: 2000,
    subagents: [{ name: "explorer", description: "Explore", model: "deepseek/test", systemPrompt: "Inspect", playground: ".", maxTokens: 1000 }] }));
  saveAgentMaxTokens(path, 4096);
  assert.equal(loadAgentConfig(path).maxTokens, 4096);
  saveAgentMaxTokens(path, 0);
  assert.equal("maxTokens" in JSON.parse(readFileSync(path, "utf8")), false);
  assert.equal(loadAgentConfig(path).maxTokens, undefined);
  saveAgentMaxTokens(path, 2048, 0);
  assert.equal(loadAgentConfig(path).subagents?.[0].maxTokens, 2048);
  saveAgentMaxTokens(path, undefined, 0);
  assert.equal("maxTokens" in JSON.parse(readFileSync(path, "utf8")).subagents[0], false);
  assert.equal(loadAgentConfig(path).subagents?.[0].maxTokens, undefined);
  assert.throws(() => saveAgentMaxTokens(path, 1024, 3), /No subagent 3 in/);
  assert.throws(() => saveAgentMaxTokens(path, -1), /non-negative integer/);
});

test("an agent card loads its description and guidelines, and ask_user and the dashboard tools are main-agent tools only", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-config-"));
  const path = join(dir, "planner.json");
  writeFileSync(path, JSON.stringify({ model: "deepseek/test", systemPrompt: "Plan", description: "Plans features. Does not write code.",
    guidelines: ["Give it the whole feature"], builtInTools: ["read", "ask_user", "plan_edit"] }));
  const config = loadAgentConfig(path);
  assert.equal(config.description, "Plans features. Does not write code.");
  assert.deepEqual(config.guidelines, ["Give it the whole feature"]);
  assert.deepEqual(config.builtInTools, ["read", "ask_user", "plan_edit"]);
  writeFileSync(path, JSON.stringify({ model: "deepseek/test", systemPrompt: "Plan", description: " " }));
  assert.throws(() => loadAgentConfig(path), /description must be a non-empty string/);
  writeFileSync(path, JSON.stringify({ model: "deepseek/test", systemPrompt: "Plan",
    subagents: [{ name: "explorer", description: "Explore", model: "deepseek/test", systemPrompt: "Inspect", playground: ".", builtInTools: ["plan_edit"] }] }));
  assert.throws(() => loadAgentConfig(path), /subagents\[0\]\.builtInTools/);
  writeFileSync(path, JSON.stringify({ model: "deepseek/test", systemPrompt: "Plan",
    subagents: [{ name: "explorer", description: "Explore", model: "deepseek/test", systemPrompt: "Inspect", playground: ".", builtInTools: ["ask_user"] }] }));
  assert.throws(() => loadAgentConfig(path), /subagents\[0\]\.builtInTools/);
});

test("{{AGENTS}} is filled with the cards of the other agents", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-config-"));
  const path = join(dir, "coder.json");
  writeFileSync(path, JSON.stringify({ model: "deepseek/test", systemPrompt: "Code", description: "Writes code.",
    guidelines: ["Give it the files to change"], builtInTools: ["read", "edit"], mcpServers: { knowledge_graph: { command: "kg-server" } },
    subagents: [{ name: "tester", description: "Test", model: "deepseek/test", systemPrompt: "Test", playground: "." }] }));
  writeFileSync(join(dir, "bare.json"), JSON.stringify({ model: "deepseek/test", systemPrompt: "Bare", builtInTools: [] }));
  const team = [{ name: "coder", config: loadAgentConfig(path) }, { name: "bare", config: loadAgentConfig(join(dir, "bare.json")) }];
  const planner = { model: "deepseek/test", systemPrompt: "Team:\n{{AGENTS}}", builtInTools: [], permissions: { ask: [], allowBash: [], denyBash: [] } };
  assert.equal(withTeam(planner, team).systemPrompt, [
    "Team:",
    "- coder: Writes code. Tools: read, edit, knowledge_graph (MCP). Subagents: tester.",
    "  - Give it the files to change",
    "- bare: (no description) Tools: none.",
  ].join("\n"));
  assert.equal(withTeam(planner, []).systemPrompt, "Team:\n(no other agents are loaded)");
  const coder = team[0].config;
  assert.equal(withTeam(coder, team), coder);
});

test("without --agent, every JSON card in the folder loads, sorted by name", () => {
  const dir = mkdtempSync(join(tmpdir(), "otto-agent-cards-"));
  for (const file of ["wiki.json", "coder.json", "notes.md"]) writeFileSync(join(dir, file), "{}");
  mkdirSync(join(dir, "old.json"));
  assert.deepEqual(defaultAgentPaths(dir), [join(dir, "coder.json"), join(dir, "wiki.json")]);
  assert.deepEqual(defaultAgentPaths(join(dir, "missing")), []);
});

test("the repository's agent cards all load and their skill folders exist", () => {
  const paths = defaultAgentPaths();
  assert.ok(paths.map(agentName).includes("planner"), "agents-cards/ holds planner.json");
  for (const path of paths) {
    const config = withRepo(loadAgentConfig(path), "/repo");
    assert.ok(config.description, `${agentName(path)} has a description`);
    for (const skill of [...config.skills ?? [], ...config.subagents?.flatMap(subagent => subagent.skills ?? []) ?? []]) {
      assert.ok(existsSync(skill), `${agentName(path)}: skill folder ${skill} exists`);
    }
  }
});
