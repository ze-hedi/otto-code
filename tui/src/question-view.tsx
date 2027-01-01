import React, { useState } from "react";
import { Box, Text, useInput } from "ink";
import TextInput from "ink-text-input";
import type { Answer, Answers, Question } from "./question-tool.js";

export interface QuestionState {
  /** The open tab; questions.length is the Submit tab. */
  index: number;
  /** The highlighted row of each question; options.length is "Write my own answer". */
  cursors: number[];
  answers: Answers;
  /** What the user typed for each question, kept when they move to another one. */
  drafts: string[];
  writing: boolean;
}

/** A number picks that row, counted from 1. */
export type QuestionKey = "up" | "down" | "left" | "right" | "enter" | "escape" | number;

const replace = <T,>(items: T[], index: number, item: T) => items.map((previous, i) => i === index ? item : previous);
const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Every question starts on its recommended option. */
export function startQuestions(questions: Question[]): QuestionState {
  return {
    index: 0, cursors: questions.map(question => Math.max(0, question.options.findIndex(option => option.recommended))),
    answers: questions.map(() => undefined), drafts: questions.map(() => ""), writing: false,
  };
}

/** One key press: the next state, the answers to submit, or "dismiss" when the user closes the questions. */
export function questionStep(questions: Question[], state: QuestionState, key: QuestionKey): QuestionState | { submit: Answers } | "dismiss" {
  const { index } = state;
  if (state.writing) {
    if (key === "escape") return { ...state, writing: false };
    if (key !== "enter") return state;
    const text = state.drafts[index].trim();
    if (!text) return { ...state, writing: false };
    return { ...state, writing: false, answers: replace(state.answers, index, { text, written: true }), index: index + 1 };
  }
  if (key === "escape") return "dismiss";
  if (key === "left") return { ...state, index: Math.max(0, index - 1) };
  if (key === "right") return { ...state, index: Math.min(questions.length, index + 1) };
  const question = questions[index];
  if (!question) return key === "enter" ? { submit: state.answers } : state;
  const rows = question.options.length + 1;
  if (key === "up" || key === "down") {
    const cursor = Math.max(0, Math.min(rows - 1, state.cursors[index] + (key === "up" ? -1 : 1)));
    return { ...state, cursors: replace(state.cursors, index, cursor) };
  }
  const cursor = key === "enter" ? state.cursors[index] : key - 1;
  if (cursor < 0 || cursor >= rows) return state;
  const moved = { ...state, cursors: replace(state.cursors, index, cursor) };
  if (cursor === question.options.length) return { ...moved, writing: true };
  return { ...moved, answers: replace(state.answers, index, { text: question.options[cursor].label, written: false }), index: index + 1 };
}

function Tab({ label, mark, active, done }: { label: string; mark: string; active: boolean; done: boolean }) {
  return <Text color={active ? "cyan" : done ? "green" : "gray"} bold={active} inverse={active}>{` ${mark} ${label} `}</Text>;
}

function OptionRow({ number, active, chosen, label, description, recommended, children }: {
  number: number; active: boolean; chosen: boolean; label: string; description?: string; recommended?: boolean; children?: React.ReactNode;
}) {
  return <Box flexDirection="column">
    <Box>
      <Box width={2} flexShrink={0}><Text color="cyan">{active ? "❯" : " "}</Text></Box>
      <Box width={3} flexShrink={0}><Text color={active ? "cyan" : "gray"}>{number}.</Text></Box>
      <Box flexShrink={1}>{children || <Text color={active ? "cyan" : undefined} bold={active} wrap="wrap">{label}</Text>}</Box>
      {recommended && <Box flexShrink={0} marginLeft={1}><Text color="gray">(Recommended)</Text></Box>}
      {chosen && <Box flexShrink={0} marginLeft={1}><Text color="green">✓</Text></Box>}
    </Box>
    {description && <Box paddingLeft={5}><Text color="gray" wrap="wrap">{description}</Text></Box>}
  </Box>;
}

function answerLabel(answer: Answer | undefined, none: string) {
  return answer ? <Text wrap="wrap">{answer.written && <Text color="yellow">✎ </Text>}{answer.text}</Text> : <Text color="gray">{none}</Text>;
}

/** The popup for one ask_user call: a tab per question, the open question, and a Submit tab that reviews the answers. */
export function QuestionCard({ questions, agent, state, onDraft, onSave }: {
  questions: Question[];
  agent?: string;
  state: QuestionState;
  onDraft: (text: string) => void;
  onSave: () => void;
}) {
  const { index, answers } = state;
  const question = questions[index];
  const unanswered = answers.filter(answer => !answer).length;
  const headerWidth = Math.max(...questions.map(item => item.header.length)) + 4;
  const hint = state.writing ? "Enter save · Esc stop writing"
    : question ? "↑/↓ choose · Enter select · ←/→ question · Esc dismiss"
    : `Enter submit${unanswered ? ` (${unanswered} unanswered: the agent decides)` : ""} · ←/→ question · Esc dismiss`;
  return <Box flexDirection="column" paddingX={1} flexShrink={0} borderStyle="round" borderColor="cyan">
    <Text color="cyan" bold>? {agent ?? "The agent"} asks {count(questions.length, "question")}</Text>
    <Box flexWrap="wrap" columnGap={1} marginTop={1}>
      {questions.map((item, i) => <Tab key={i} label={item.header} mark={answers[i] ? "✓" : "○"} active={i === index} done={!!answers[i]} />)}
      <Tab label="Submit" mark="▸" active={!question} done={false} />
    </Box>
    {question ? <Box flexDirection="column" marginTop={1}>
      <Text bold wrap="wrap">{question.question}</Text>
      <Box flexDirection="column" marginTop={1}>
        {question.options.map((option, i) => <OptionRow key={i} number={i + 1} active={state.cursors[index] === i} label={option.label}
          description={option.description || undefined} recommended={option.recommended} chosen={answers[index]?.written === false && answers[index]?.text === option.label} />)}
        <OptionRow number={question.options.length + 1} active={state.cursors[index] === question.options.length} chosen={answers[index]?.written === true}
          label={answers[index]?.written ? `✎ ${answers[index].text}` : "✎ Write my own answer"}>
          {state.writing && <TextInput value={state.drafts[index]} placeholder="Type your answer" onChange={onDraft} onSubmit={onSave} />}
        </OptionRow>
      </Box>
    </Box> : <Box flexDirection="column" marginTop={1}>
      <Text bold>Review your answers</Text>
      {questions.map((item, i) => <Box key={i}>
        <Box width={headerWidth} flexShrink={0}><Text color={answers[i] ? "green" : "gray"}>{answers[i] ? "✓" : "○"} {item.header}</Text></Box>
        <Box flexShrink={1}>{answerLabel(answers[i], "No answer: the agent decides")}</Box>
      </Box>)}
    </Box>}
    <Box marginTop={1}><Text color="gray">{hint}</Text></Box>
  </Box>;
}

/** QuestionCard with its keys: one question at a time, Enter picks and moves on, Submit sends every answer. */
export function QuestionPrompt({ questions, agent, onSubmit, onDismiss }: {
  questions: Question[];
  agent?: string;
  onSubmit: (answers: Answers) => void;
  onDismiss: () => void;
}) {
  const [state, setState] = useState(() => startQuestions(questions));
  const apply = (key: QuestionKey) => {
    const next = questionStep(questions, state, key);
    if (next === "dismiss") onDismiss();
    else if ("submit" in next) onSubmit(next.submit);
    else setState(next);
  };
  useInput((input, keys) => {
    if (keys.escape) return apply("escape");
    // The text box takes every other key; its Enter comes through onSave.
    if (state.writing) return;
    if (keys.upArrow) return apply("up");
    if (keys.downArrow) return apply("down");
    if (keys.leftArrow || (keys.shift && keys.tab)) return apply("left");
    if (keys.rightArrow || keys.tab) return apply("right");
    if (keys.return) return apply("enter");
    if (/^[1-9]$/.test(input)) apply(Number(input));
  });
  return <QuestionCard questions={questions} agent={agent} state={state} onSave={() => apply("enter")}
    onDraft={text => setState(previous => ({ ...previous, drafts: replace(previous.drafts, previous.index, text) }))} />;
}

const text = (value: unknown) => typeof value === "string" ? value : "";

/** An ask_user call's questions, with missing fields left empty; undefined for other arguments. */
export function readQuestions(args: unknown): Question[] | undefined {
  const questions = (args as { questions?: unknown } | undefined)?.questions;
  if (!Array.isArray(questions)) return undefined;
  return questions.filter((item): item is Record<string, unknown> => !!item && typeof item === "object").map(item => ({
    header: text(item.header), question: text(item.question),
    options: (Array.isArray(item.options) ? item.options : []).filter((option): option is Record<string, unknown> => !!option && typeof option === "object")
      .map(option => ({ label: text(option.label) })),
  }));
}

/** An ask_user call in the transcript: each question's answer, and with expanded (or before the answers come), the questions. */
export function QuestionsView({ questions, answers, expanded }: { questions: Question[]; answers: Answers | undefined; expanded: boolean }) {
  const width = Math.max(0, ...questions.map(item => item.header.length)) + 2;
  return <Box flexDirection="column">
    {questions.map((item, i) => <Box key={i}>
      <Box width={width} flexShrink={0}><Text bold>{item.header}</Text></Box>
      <Box flexDirection="column" flexShrink={1}>
        {(expanded || !answers) && <Text color="gray" wrap="wrap">{item.question}</Text>}
        {answers && <Box><Text color="green">→ </Text>{answerLabel(answers[i], "no answer")}</Box>}
      </Box>
    </Box>)}
  </Box>;
}
