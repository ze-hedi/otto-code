import assert from "node:assert/strict";
import test from "node:test";
import { Value } from "@sinclair/typebox/value";
import { answersText, createQuestionTool, readAnswers, type Question } from "../src/question-tool.js";

const question = (header: string, labels = ["Yes", "No"]): Question => ({
  header, question: `${header}?`, options: labels.map((label, index) => ({ label, ...(index === 0 && { recommended: true }) })),
});
const text = (result: { content: unknown[] }) => (result.content[0] as { text: string }).text;

test("the schema takes 1 to 5 questions, each with a short header and 2 to 4 options", () => {
  const { parameters } = createQuestionTool(async () => []);
  const check = (questions: unknown) => Value.Check(parameters!, { questions });
  assert.equal(check([question("Scope"), question("Storage", ["Disk", "Memory", "Redis", "None"])]), true);
  assert.equal(check([]), false);
  assert.equal(check(Array.from({ length: 6 }, (_, i) => question(`Q${i}`))), false);
  assert.equal(check([question("A header far too long")]), false);
  assert.equal(check([question("Scope", ["Only one"])]), false);
  assert.equal(check([question("Scope", ["A", "B", "C", "D", "E"])]), false);
  assert.equal(check([{ ...question("Scope"), question: "" }]), false);
});

test("the agent reads each answer under its question, and the transcript reads them back", () => {
  const questions = [question("Scope"), question("Storage"), question("Limits")];
  const answers = [{ text: "Yes", written: false }, { text: "keep it in memory → for now", written: true }, undefined];
  const output = answersText(questions, answers);
  assert.equal(output, [
    "The user answered:",
    "1. Scope: Scope?", "   → Yes",
    "2. Storage: Storage?", "   → (their own words) keep it in memory → for now",
    "3. Limits: Limits?", "   → (no answer) decide yourself and list it as an assumption",
  ].join("\n"));
  assert.deepEqual(readAnswers(output), answers);
  assert.deepEqual(readAnswers("The user closed the questions without answering."), []);
});

test("ask_user waits for the answers, says when the user closed the questions, and stops when the run is cancelled", async () => {
  const asked: Question[][] = [];
  let reply: Awaited<ReturnType<Parameters<typeof createQuestionTool>[0]>> = [{ text: "No", written: false }];
  const tool = createQuestionTool(async questions => { asked.push(questions); return reply; });
  const input = { questions: [question("Scope")] };
  assert.equal(tool.terminate, undefined, "the agent goes on with the answers");
  assert.match(text(await tool.execute("1", input)), /1\. Scope: Scope\?\n {3}→ No$/);
  assert.deepEqual(asked, [input.questions]);
  reply = undefined;
  assert.match(text(await tool.execute("2", input)), /closed the questions without answering/);
  const controller = new AbortController();
  const cancelled = createQuestionTool(() => { controller.abort(new Error("cancelled")); return Promise.resolve(undefined); });
  await assert.rejects(cancelled.execute("3", input, controller.signal), /cancelled/);
});
