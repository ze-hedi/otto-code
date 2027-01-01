import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import React from "react";
import { renderToString } from "ink";
import type { Question } from "../src/question-tool.js";
import { QuestionCard, QuestionsView, questionStep, readQuestions, startQuestions, type QuestionKey, type QuestionState } from "../src/question-view.js";

const questions: Question[] = [
  { header: "Scope", question: "Which agents can ask questions?", options: [
    { label: "Every main agent", description: "Sub-agents can't reach the user" }, { label: "Only the planner", recommended: true }] },
  { header: "Storage", question: "Where do the answers go?", options: [{ label: "The tool result", recommended: true }, { label: "A user message" }] },
];

/** Presses keys from the start; fails if one of them submits or dismisses. */
function press(...keys: QuestionKey[]): QuestionState {
  return keys.reduce((state, key) => {
    const next = questionStep(questions, state, key);
    assert.ok(typeof next === "object" && !("submit" in next), `${String(key)} keeps the questions open`);
    return next;
  }, startQuestions(questions));
}
const typed = (state: QuestionState, text: string) => ({ ...state, drafts: state.drafts.map((draft, i) => i === state.index ? text : draft) });
const render = (node: React.ReactElement) => stripVTControlCharacters(renderToString(node, { columns: 80 }));
const card = (state: QuestionState) => render(React.createElement(QuestionCard, { questions, agent: "planner", state, onDraft: () => {}, onSave: () => {} }));

test("each question opens on its recommended option; Enter or a number picks and moves to the next one", () => {
  assert.deepEqual(startQuestions(questions).cursors, [1, 0]);
  const state = press("enter");
  assert.equal(state.index, 1);
  assert.deepEqual(state.answers, [{ text: "Only the planner", written: false }, undefined]);
  assert.deepEqual(press("enter", 2).answers, [{ text: "Only the planner", written: false }, { text: "A user message", written: false }]);
  assert.equal(press("enter", 2).index, 2, "the last answer opens the Submit tab");
  assert.equal(press(9).index, 0, "a number with no row does nothing");
});

test("arrows move within a question and between questions, never past either end", () => {
  assert.equal(press("up", "up").cursors[0], 0);
  assert.equal(press("down", "down", "down").cursors[0], 2, "the last row writes an answer");
  assert.equal(press("left").index, 0);
  assert.equal(press("right", "right", "right").index, 2);
  assert.deepEqual(press("right", "left").answers, [undefined, undefined], "moving alone answers nothing");
});

test("the last row writes an answer; Esc stops writing, an empty answer is not saved", () => {
  const writing = press(3);
  assert.equal(writing.writing, true);
  assert.deepEqual(questionStep(questions, typed(writing, "Also the coding agent"), "left"), typed(writing, "Also the coding agent"), "arrows belong to the text box");
  const saved = questionStep(questions, typed(writing, "  Also the coding agent "), "enter") as QuestionState;
  assert.deepEqual(saved.answers[0], { text: "Also the coding agent", written: true });
  assert.equal(saved.index, 1);
  assert.deepEqual(questionStep(questions, typed(writing, " "), "enter"), { ...typed(writing, " "), writing: false });
  assert.deepEqual(questionStep(questions, writing, "escape"), { ...writing, writing: false });
});

test("Enter on the Submit tab sends every answer, unanswered ones as undefined; Esc closes the questions", () => {
  assert.deepEqual(questionStep(questions, press("enter", "right"), "enter"), { submit: [{ text: "Only the planner", written: false }, undefined] });
  assert.equal(questionStep(questions, startQuestions(questions), "escape"), "dismiss");
  assert.equal(questionStep(questions, press("right", "right"), "escape"), "dismiss");
});

test("the card shows one question with its options, then a review of the answers", () => {
  const first = card(startQuestions(questions));
  for (const line of ["? planner asks 2 questions", " ○ Scope   ○ Storage   ▸ Submit ", "Which agents can ask questions?",
    "  1. Every main agent", "     Sub-agents can't reach the user", "❯ 2. Only the planner (Recommended)", "  3. ✎ Write my own answer",
    "↑/↓ choose · Enter select · ←/→ question · Esc dismiss"]) {
    assert.ok(first.includes(line), `first question shows: ${line}`);
  }
  const second = card(press("enter"));
  assert.ok(second.includes(" ✓ Scope "), "an answered question gets a tick");
  assert.doesNotMatch(second, /Which agents/);
  const writing = card(typed(press(3), "Also the coding agent"));
  assert.ok(writing.includes("❯ 3. Also the coding agent"));
  assert.ok(writing.includes("Enter save · Esc stop writing"));
  const saved = questionStep(questions, typed(press(3), "Also the coding agent"), "enter") as QuestionState;
  const review = card(questionStep(questions, saved, "right") as QuestionState);
  for (const line of ["Review your answers", "✓ Scope    ✎ Also the coding agent", "○ Storage  No answer: the agent decides",
    "Enter submit (1 unanswered: the agent decides) · ←/→ question · Esc dismiss"]) {
    assert.ok(review.includes(line), `review shows: ${line}`);
  }
});

test("the transcript shows each answer, and the questions when expanded or still unanswered", () => {
  const asked = readQuestions({ questions })!;
  const answers = [{ text: "Only the planner", written: false }, undefined];
  const collapsed = render(React.createElement(QuestionsView, { questions: asked, answers, expanded: false }));
  assert.match(collapsed, /Scope +→ Only the planner/);
  assert.match(collapsed, /Storage +→ no answer/);
  assert.doesNotMatch(collapsed, /Which agents/);
  assert.match(render(React.createElement(QuestionsView, { questions: asked, answers, expanded: true })), /Scope +Which agents can ask questions\?\n +→ Only the planner/);
  assert.match(render(React.createElement(QuestionsView, { questions: asked, answers: undefined, expanded: false })), /Storage +Where do the answers go\?/);
  assert.equal(readQuestions({ task: "explore" }), undefined);
  assert.deepEqual(readQuestions({ questions: [{ header: "Scope", options: [{ label: "A" }, null] }, 3] }), [{ header: "Scope", question: "", options: [{ label: "A" }] }]);
});
