import { RawPiAgent } from "../agents/raw-pi-agent.js";
import { Type } from "@sinclair/typebox";
import { randomUUID } from "crypto";
import { readFileSync } from "fs";
import { dirname, resolve } from "path";
import { fileURLToPath } from "url";
import type { ToolInput } from "../agents/pi-agent-types.js";
import type { SummarizedError } from "./summarize-errors.js";
import { formatErrors } from "./taxonomy_agent.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

export const JUDGE_SYSTEM_PROMPT = readFileSync(resolve(__dirname, "./judge-prompt.md"), "utf-8");

export const JUDGE_DEFAULT_MODEL = "deepseek/deepseek-v4-pro";
export const DEFAULT_MAX_SCORE = 10;

/** A user-defined signal: what to judge, and the shape of the answer. */
export interface Signal {
  name: string;
  prompt: string;
  outputType: "score" | "note";
  maxScore?: number;
  model?: string;
}

export interface Judgment {
  score?: number;
  note?: string;
  reason?: string;
}

const text = (s: string) => ({ content: [{ type: "text", text: s }] });

/** The tool's schema is the signal's output: a bounded score, or a free-text note. */
function submitJudgmentTool(signal: Signal, onSubmit: (j: Judgment) => void): ToolInput {
  if (signal.outputType === "note") {
    return {
      name: "submit_judgment",
      label: "Submit Judgment",
      description: `Record your note on "${signal.name}" for this error.`,
      parameters: Type.Object({
        note: Type.String({ description: "Your note, written like a human reviewer's comment" }),
      }),
      terminate: true,
      execute: async (_id, { note }) => {
        onSubmit({ note });
        return text("Recorded");
      },
    };
  }
  const max = signal.maxScore ?? DEFAULT_MAX_SCORE;
  return {
    name: "submit_judgment",
    label: "Submit Judgment",
    description: `Record the "${signal.name}" score for this error, from 0 to ${max}.`,
    parameters: Type.Object({
      score: Type.Integer({ minimum: 0, maximum: max, description: `0 = none, ${max} = extreme` }),
      reason: Type.String({ description: "One or two sentences that justify the score" }),
    }),
    terminate: true,
    execute: async (_id, { score, reason }) => {
      if (!Number.isInteger(score) || score < 0 || score > max) {
        return text(`Error: score must be an integer from 0 to ${max}`);
      }
      onSubmit({ score, reason });
      return text("Recorded");
    },
  };
}

export async function runJudge(signal: Signal, error: SummarizedError): Promise<Judgment> {
  let judgment: Judgment | null = null;
  const agent = new RawPiAgent({
    name: "judge",
    model: signal.model ?? JUDGE_DEFAULT_MODEL,
    systemPrompt: `${JUDGE_SYSTEM_PROMPT}\n## Signal: ${signal.name}\n${signal.prompt}`,
    builtInTools: [],
    playground: process.cwd(),
    tools: [submitJudgmentTool(signal, (j) => { judgment = j; })],
  });

  // A fresh key per call: judges run in parallel and must not share a session file.
  const key = randomUUID();
  await agent.execute(formatErrors([error]), undefined, undefined, key);
  if (judgment) return judgment;

  const messages = await agent.getMessages(key);
  const last = [...messages].reverse().find((m: any) => m.role === "assistant") as any;
  throw new Error(last?.stopReason === "error" ? last.errorMessage ?? "Judge failed" : "Judge did not call submit_judgment");
}
