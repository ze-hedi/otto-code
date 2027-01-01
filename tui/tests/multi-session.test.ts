import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import React from "react";
import { render } from "ink";
import type { AgentRuntime } from "../../agent_loop/utils/runtime.js";
import { App } from "../src/app.js";
import { AgentSession } from "../src/agent-session.js";
import { sessionsDir } from "../src/session.js";
import { FakeTerminal, sleep, SETTLE_MS } from "./fake-tty.js";

/** A runtime that never runs a turn: these tests are about which sessions exist, not what they do. */
const fakeRuntime = () => ({
  getContextWindow: () => ({ used: 0, estimated: true }),
  getSystemPrompt: () => "prompt",
  getSessionStats: () => ({}),
  getModel: () => ({ model: "m", generation: {}, contextWindow: 1000, maxTokens: 100 }),
  setModel: () => {}, setEffort: () => {}, setMaxTokens: () => {},
  closeSession: () => {}, abort: () => {}, chat: async () => {},
}) as unknown as AgentRuntime;

const session = (label: string, storagePath: string) =>
  new AgentSession("coding-agent", label, 0, fakeRuntime(), { model: "m" }, undefined, storagePath);

/** A saved session of coding-agent, with the one user message listSessions needs to list it. */
function saveSession(cwd: string, index: number, prompt: string) {
  const dir = sessionsDir(cwd);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `coding-agent-0000000${index}-0000-4000-8000-000000000000.jsonl`);
  writeFileSync(path, [{ type: "session", model: "m", system_prompt: "s" }, { type: "root", node_id: "root", parent_id: null },
    { node_id: "u", parent_id: "root", type: "message", role: "user", text: prompt }].map(row => JSON.stringify(row)).join("\n") + "\n");
  return path;
}

type Harness = {
  terminal: FakeTerminal;
  /** What the TUI asked to build: the agent slot and the saved session it was given. */
  opened: { slot: number; path: string | undefined }[];
};

/** Mounts the real App with one live session of coding-agent on a fake terminal. */
async function withApp(cwd: string, body: (app: Harness) => Promise<void>) {
  const terminal = new FakeTerminal();
  const opened: Harness["opened"] = [];
  const open = async (slot: number, path?: string) => {
    opened.push({ slot, path });
    return session(`coding-agent (${opened.length + 1})`, path ?? join(cwd, `.meri-code/new-${opened.length}.jsonl`));
  };
  const first = session("coding-agent", join(cwd, ".meri-code/live.jsonl"));
  const instance = render(React.createElement(App, { sessions: [first], cwd, open }), {
    stdin: terminal.stdin as unknown as NodeJS.ReadableStream,
    stdout: terminal.stdout as unknown as NodeJS.WritableStream,
    stderr: { write: () => true } as unknown as NodeJS.WritableStream,
    debug: true, exitOnCtrlC: false, patchConsole: false, interactive: true,
  });
  try {
    await sleep(SETTLE_MS);
    await body({ terminal, opened });
  } finally {
    instance.unmount();
    terminal.close();
  }
}

test("/sessions opens a saved session as another live session, beside the one already running", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "otto-multi-session-"));
  const saved = saveSession(cwd, 1, "Carry on with the graph work");
  await withApp(cwd, async ({ terminal, opened }) => {
    assert.match(terminal.stdout.screen(), /Agent .*coding-agent/, "one session to start with");
    assert.doesNotMatch(terminal.stdout.screen(), /coding-agent \(2\)/);

    await terminal.type("/sessions");
    await terminal.press("\r");
    assert.match(terminal.stdout.screen(), /Sessions › coding-agent/, "the panel opens on the agent's saved sessions");

    await terminal.press("\r");
    assert.deepEqual(opened, [{ slot: 0, path: saved }], "the agent's own slot was asked to open the file");
    const after = terminal.stdout.screen();
    assert.match(after, /coding-agent \(2\)/, "the new session gets its own tab");
    assert.match(after, /coding-agent(?! \(2\))/, "and the session that was already running keeps its own");
  });
});

test("a session file already open in a live session is switched to, not opened twice", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "otto-multi-session-"));
  saveSession(cwd, 1, "Carry on with the graph work");
  await withApp(cwd, async ({ terminal, opened }) => {
    await terminal.type("/sessions");
    await terminal.press("\r");
    await terminal.press("\r");
    assert.equal(opened.length, 1);

    // The panel closed on the new session; open it again and pick the same file.
    await terminal.type("/sessions");
    await terminal.press("\r");
    assert.match(terminal.stdout.screen(), /Sessions › coding-agent/);
    await terminal.press("\r");
    assert.equal(opened.length, 1, "the file is already live, so nothing new was built");
  });
});
