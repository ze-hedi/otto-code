import { Type, type Static } from "@sinclair/typebox";
import type { ToolInput } from "../../agent_loop/models/model.js";

const Option = Type.Object({
  label: Type.String({ minLength: 1, description: "The answer, in a few words" }),
  description: Type.Optional(Type.String({ description: "What choosing it means, in one line" })),
  recommended: Type.Optional(Type.Boolean({ description: "true for the option you recommend" })),
});

const Question = Type.Object({
  header: Type.String({ minLength: 1, maxLength: 12, description: "Tab label of at most 12 characters, e.g. Scope" }),
  question: Type.String({ minLength: 1, description: "The full question" }),
  options: Type.Array(Option, { minItems: 2, maxItems: 4, description: "The likely answers; the user can always write their own instead" }),
});

const Questions = Type.Object({
  questions: Type.Array(Question, { minItems: 1, maxItems: 5, description: "Every question you have, in one call" }),
});

export type Question = Static<typeof Question>;
/** written: the user typed it instead of picking an option. */
export interface Answer { text: string; written: boolean }
/** One entry per question; undefined where the user gave no answer. */
export type Answers = (Answer | undefined)[];
/** Shows the questions to the user and resolves with the answers, or undefined if the user closed them. */
export type AskUser = (questions: Question[], signal?: AbortSignal) => Promise<Answers | undefined>;

const ANSWER = "   → ";
const NO_ANSWER = "(no answer) decide yourself and list it as an assumption";

/** The answers as the agent reads them: each question, then its answer on a line of its own. */
export function answersText(questions: Question[], answers: Answers): string {
  return ["The user answered:", ...questions.flatMap((question, index) => {
    const answer = answers[index];
    return [`${index + 1}. ${question.header}: ${question.question}`,
      `${ANSWER}${!answer ? NO_ANSWER : answer.written ? `(their own words) ${answer.text}` : answer.text}`];
  })].join("\n");
}

/** The answers back from answersText's output, for the transcript; undefined for an unanswered question. */
export function readAnswers(output: string): Answers {
  return output.split("\n").filter(line => line.startsWith(ANSWER)).map(line => {
    const text = line.slice(ANSWER.length);
    if (text === NO_ANSWER) return undefined;
    const written = text.startsWith("(their own words) ");
    return { text: written ? text.slice("(their own words) ".length) : text, written };
  });
}

/** ask_user puts questions with options to the user through the TUI and returns the answers to the agent. */
export function createQuestionTool(ask: AskUser): ToolInput {
  return {
    name: "ask_user", label: "Ask the user",
    description: "Ask the user one or more questions, each with 2 to 4 options to pick from; the user can also write their own answer. Waits for the answers and returns them.",
    promptSnippet: "ask_user: Ask the user questions with options and wait for the answers",
    promptGuidelines: ["Put every question you have in one ask_user call.",
      "Give each question 2 to 4 options and mark the one you recommend; don't add an \"other\" option, the user can always write their own."],
    parameters: Questions,
    execute: async (_, input, signal) => {
      const { questions } = input as Static<typeof Questions>;
      const answers = await ask(questions, signal);
      signal?.throwIfAborted();
      const text = answers ? answersText(questions, answers) : "The user closed the questions without answering. End your turn and wait for their message.";
      return { content: [{ type: "text", text }] };
    },
  };
}
