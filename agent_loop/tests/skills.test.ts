import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent, Storage } from "../agent.js";
import { AgentRuntime } from "../utils/runtime.js";
import { DeepSeekModel } from "../models/deepseek.js";
import { loadSkills, skillSystemPrompt } from "../utils/skills.js";

test("skill folders add metadata to the prompt without adding the body", async t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-skills-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const folders = ["first", "second"].map(name => {
    const folder = join(dir, name);
    mkdirSync(folder);
    writeFileSync(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: Use ${name} for testing.\n---\nSECRET BODY ${name}\n`);
    return folder;
  });
  const skills = loadSkills(folders);
  assert.deepEqual(skills.map(skill => skill.name), ["first", "second"]);
  const prompt = skillSystemPrompt("Base", skills);
  assert.match(prompt, /Base/);
  assert.match(prompt, /first: Use first for testing/);
  assert.match(prompt, new RegExp(join(folders[1], "SKILL.md")));
  assert.doesNotMatch(prompt, /SECRET BODY/);

  const storagePath = join(dir, "session.jsonl");
  const agent = new Agent({ model: "deepseek/test", maxTokens: 100, systemPrompt: "Base", skills: folders,
    storage: Storage.Disk, storagePath });
  assert.equal(agent.systemPrompt, prompt);
  t.mock.method(DeepSeekModel.prototype, "stream", async function* () {
    yield { type: "text" as const, text: "hi" };
    yield { type: "finish" as const, reason: "stop" };
  });
  await new AgentRuntime(agent).chat("hello");
  assert.equal(JSON.parse(readFileSync(storagePath, "utf8").split("\n")[0]).system_prompt, prompt);
});

test("invalid and duplicate skills report clear errors", t => {
  const dir = mkdtempSync(join(tmpdir(), "otto-skills-invalid-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => loadSkills([dir]), /Cannot load skill from/);
  writeFileSync(join(dir, "SKILL.md"), "---\nname: bad\n---\nBody");
  assert.throws(() => loadSkills([dir]), /description is required/);
  writeFileSync(join(dir, "SKILL.md"), "---\nname: bad\ndescription: A skill\n---\nBody");
  assert.throws(() => loadSkills([dir, dir]), /Duplicate skill name/);
});
