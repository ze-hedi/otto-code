import assert from "node:assert/strict";
import test from "node:test";
import { UserApprovalStrategy, type ApprovalAnswer } from "../utils/guardrails.js";

const bash = (command: string) => ({ id: command, name: "bash", arguments: { command } });
const edit = { id: "e", name: "edit", arguments: { path: "a.ts" } };

function strategy(answer: ApprovalAnswer, tools = ["bash", "edit"]) {
  const asked: string[] = [];
  const guard = new UserApprovalStrategy(tools, async call => { asked.push(call.id); return answer; },
    { allow: ["git status", "ls"], deny: ["rm -rf /"] });
  return { guard, asked };
}

test("bash rules decide before the user is asked", async () => {
  const { guard, asked } = strategy(false);
  assert.equal(await guard.check(bash("git status -s")), true);
  assert.deepEqual(await guard.check(bash("sudo rm -rf /")), { reason: "The command matches a denied rule." });
  assert.equal(await guard.check(bash("npm install")), false);
  assert.deepEqual(asked, ["npm install"]);
});

test("denied commands are refused even when bash needs no approval", async () => {
  const { guard, asked } = strategy(true, ["edit"]);
  assert.equal(await guard.check(bash("npm install")), true);
  assert.deepEqual(await guard.check(bash("rm -rf /")), { reason: "The command matches a denied rule." });
  assert.deepEqual(asked, []);
});

test("the user's answer and refusal message pass through", async () => {
  assert.equal(await strategy(true).guard.check(edit), true);
  assert.deepEqual(await strategy({ reason: "Wrong file" }).guard.check(edit), { reason: "Wrong file" });
  assert.equal(await strategy(true).guard.check({ id: "r", name: "read", arguments: {} }), true);
});

test("always allow remembers the bash prefix or the tool for the session", async () => {
  const { guard, asked } = strategy("always");
  assert.equal(await guard.check(bash("npm run build")), true);
  assert.equal(await guard.check(bash("npm run test -- --watch")), true);
  assert.equal(await guard.check(bash("npm install")), true);
  assert.equal(await guard.check(edit), true);
  assert.equal(await guard.check({ ...edit, id: "e2" }), true);
  assert.deepEqual(asked, ["npm run build", "npm install", "e"]);
});
