import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import React from "react";
import { render } from "ink";
import type { AgentRuntime } from "../../agent_loop/utils/runtime.js";
import { App } from "../src/app.js";
import { AgentSession } from "../src/agent-session.js";
import type { Exchange } from "../src/session.js";
import { FakeTerminal, sleep, SETTLE_MS } from "./fake-tty.js";

const BUTTON = "↓ Latest";

/** A runtime that never runs a turn: this test is about the view, not what an agent does. */
const fakeRuntime = () => ({
  getContextWindow: () => ({ used: 0, estimated: true }),
  getSystemPrompt: () => "prompt",
  getSessionStats: () => ({}),
  closeSession: () => {}, abort: () => {}, chat: async () => {},
}) as unknown as AgentRuntime;

// Far more than a screenful, so the transcript scrolls.
const exchanges: Exchange[] = Array.from({ length: 12 }, (_, index) => ({
  id: index + 1, prompt: `question ${index + 1}`, blocks: [{ kind: "text", text: `TOKEN${index + 1} end of the line` }],
}));

/** Mounts the real App with a scrolled-length transcript on a fake terminal. */
async function withApp(body: (terminal: FakeTerminal) => Promise<void>) {
  const terminal = new FakeTerminal();
  const cwd = mkdtempSync(join(tmpdir(), "otto-jump-to-end-"));
  const session = new AgentSession("coding-agent", "coding-agent", 0, fakeRuntime(), { model: "m" }, undefined, join(cwd, "live.jsonl"), exchanges);
  const instance = render(React.createElement(App, { sessions: [session], cwd }), {
    stdin: terminal.stdin as unknown as NodeJS.ReadableStream,
    stdout: terminal.stdout as unknown as NodeJS.WritableStream,
    stderr: { write: () => true } as unknown as NodeJS.WritableStream,
    debug: true, exitOnCtrlC: false, patchConsole: false, interactive: true,
  });
  try {
    await sleep(SETTLE_MS);
    await body(terminal);
  } finally {
    instance.unmount();
    terminal.close();
  }
}

test("the input offers a way back to the end while the transcript is scrolled up", async () => {
  await withApp(async terminal => {
    assert.equal(terminal.find(BUTTON), undefined, "no button while the newest output is on screen");

    await terminal.press("\x1b[A");
    await terminal.press("\x1b[A");
    const button = terminal.find(BUTTON);
    assert.ok(button, "scrolling up shows the button beside the input");

    terminal.click(button.column + 1, button.row);
    await sleep(SETTLE_MS);
    assert.equal(terminal.find(BUTTON), undefined, "clicking it goes back to the end and hides it again");
    assert.match(terminal.stdout.screen(), /question 12/, "the newest exchange is on screen again");
  });
});

test("Ctrl+End hides it too, and it comes back when the transcript is scrolled up again", async () => {
  await withApp(async terminal => {
    await terminal.press("\x1b[A");
    assert.ok(terminal.find(BUTTON));
    await terminal.press("\x1b[1;5F");
    await sleep(SETTLE_MS);
    assert.equal(terminal.find(BUTTON), undefined, "Ctrl+End returns to the end");

    await terminal.press("\x1b[A");
    assert.ok(terminal.find(BUTTON), "and scrolling up offers it again");
  });
});
