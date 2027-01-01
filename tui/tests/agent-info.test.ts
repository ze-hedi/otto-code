import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import React from "react";
import { Box, render } from "ink";
import type { AgentSettings } from "../../agent_loop/utils/configs.js";
import { AgentsPanel, type LoadedAgent } from "../src/agent-info.js";

/** The slice of a TTY stdin that ink reads: chunks are queued, then announced. */
class FakeStdin extends EventEmitter {
  isTTY = true;
  #queue: string[] = [];
  ref() { return this; }
  unref() { return this; }
  setEncoding() { return this; }
  setRawMode() { return this; }
  read() { return this.#queue.shift() ?? null; }
  send(chunk: string) { this.#queue.push(chunk); this.emit("readable"); }
}

/** A TTY stdout that keeps every write; with debug, each write is a whole frame. */
class FakeStdout extends EventEmitter {
  isTTY = true;
  columns = 100;
  rows = 40;
  writes: string[] = [];
  write(chunk: string, callback?: () => void) {
    if (chunk) this.writes.push(chunk);
    if (typeof callback === "function") callback();
    return true;
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const agent = (name: string, systemPrompt: string): LoadedAgent => ({ name, systemPrompt, running: false,
  settings: { model: "deepseek/test", generation: { reasoningEffort: "medium" }, tools: [{ name: "read" }] } as unknown as AgentSettings });

test("an agent with a long system prompt still shows its rows; the prompt is cut instead", async () => {
  const stdin = new FakeStdin();
  const stdout = new FakeStdout();
  const long = Array.from({ length: 200 }, (_, line) => `Prompt line ${line + 1}`).join("\n");
  const app = render(React.createElement(Box, { height: 30, flexDirection: "column" }, React.createElement(AgentsPanel, {
    agents: [agent("coder", "Code."), agent("planner", long)], current: 0, models: [],
    onModelChange: () => undefined, onEffortChange: () => undefined, onMaxTokensChange: () => undefined, onSwitch: () => {}, onClose: () => {},
  })), { stdin: stdin as never, stdout: stdout as never, debug: true, exitOnCtrlC: false, patchConsole: false });
  try {
    await sleep(50);
    stdin.send("\x1b[B");
    await sleep(50);
    stdin.send("\r");
    await sleep(100);
    const lines = stripVTControlCharacters(stdout.writes.at(-1) ?? "").split("\n");
    const row = (text: string) => lines.filter(line => line.includes(text)).length;
    assert.equal(row("Agents › planner"), 1);
    assert.equal(row("▶ Chat with this agent"), 1);
    for (const label of ["Model ", "Effort ", "Max tokens ", "Context window ", "Tools "]) assert.equal(row(label), 1, `${label.trim()} row`);
    // Each editable row once, none drawn over another.
    assert.equal(lines.join("\n").match(/\(Enter to change\)/g)?.length, 3);
    assert.equal(row("Prompt line 1 "), 1);
    assert.equal(row("Prompt line 200 "), 0, "the prompt is cut at the bottom");
    assert.equal(row("↑↓ navigate · Esc back"), 1, "the help line stays");
    assert.equal(lines.length, 30);
  } finally {
    app.unmount();
  }
});
