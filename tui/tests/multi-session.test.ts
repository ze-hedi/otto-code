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

/** Mounts the real App with live sessions on a fake terminal. */
async function withApp(cwd: string, body: (app: Harness) => Promise<void>,
  sessions = [session("coding-agent", join(cwd, ".meri-code/live.jsonl"))]) {
  const terminal = new FakeTerminal();
  const opened: Harness["opened"] = [];
  const open = async (slot: number, path?: string) => {
    opened.push({ slot, path });
    return session(`coding-agent (${opened.length + 1})`, path ?? join(cwd, `.meri-code/new-${opened.length}.jsonl`));
  };
  const instance = render(React.createElement(App, { sessions, cwd, open }), {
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
    assert.match(after, /Message coding-agent \(2\)/, "the resumed session is selected");
    const bar = after.split("\n").find(line => line.trimStart().startsWith("Agent "))!;
    assert.equal(bar.match(/coding-agent/g)?.length, 1, "both sessions share a tab");
    assert.doesNotMatch(bar, /coding-agent \(/, "idle sessions do not count");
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

test("switching tabs follows only the selected stream and displays buffered text", async () => {
  const cwd = tmpdir();
  function streaming(label: string, slot: number) {
    const item = new AgentSession(label, label, slot, fakeRuntime(), { model: "m" }, undefined, join(cwd, label + ".jsonl"));
    let emit: (text: string) => void;
    let finish: () => void;
    item.runtime.chat = async (_, onEvent) => new Promise<void>(resolve => {
      emit = text => onEvent?.({ type: "text", text });
      finish = resolve;
    });
    // The app reads the selected session's context on each render. Spinner ticks are local.
    let renders = 0;
    item.context = { ...item.context, get used() { renders++; return 0; } };
    return { item, send: (text: string) => emit(text), finish: () => finish(), renders: () => renders };
  }
  const a = streaming("alpha", 0);
  const b = streaming("beta", 1);
  await withApp(cwd, async ({ terminal }) => {
    a.item.send("first");
    b.item.send("second");
    a.send("visible");
    await sleep(SETTLE_MS);
    assert.ok(terminal.find("visible"));
    const before = a.renders();
    b.send("buffered");
    await sleep(SETTLE_MS);
    assert.equal(a.renders(), before);
    const tab = terminal.find("beta")!;
    terminal.click(tab.column, tab.row);
    await sleep(SETTLE_MS);
    assert.ok(terminal.find("buffered"));
    b.send(" live");
    await sleep(SETTLE_MS);
    assert.ok(terminal.find("buffered live"));
    const after = b.renders();
    a.send(" hidden");
    await sleep(SETTLE_MS);
    assert.equal(b.renders(), after);
    a.finish();
    await sleep(SETTLE_MS);
    assert.ok(b.renders() > after, "background completion updates the tabs");
    assert.deepEqual(a.item.completed[0].blocks, [{ kind: "text", text: "visible hidden" }]);
    b.finish();
    await sleep(SETTLE_MS);
  }, [a.item, b.item]);
});

test("one tab counts running chats and returns to the last viewed chat", async () => {
  const cwd = tmpdir();
  const first = session("coding-agent", join(cwd, "first.jsonl"));
  const planner = new AgentSession("planner", "planner", 1, fakeRuntime(), { model: "m" }, undefined, join(cwd, "planner.jsonl"));
  const second = session("coding-agent (2)", join(cwd, "second.jsonl"));
  let finishFirst!: () => void;
  let finishSecond!: () => void;
  first.runtime.chat = () => new Promise(resolve => { finishFirst = resolve; });
  second.runtime.chat = () => new Promise(resolve => { finishSecond = resolve; });
  await withApp(cwd, async ({ terminal }) => {
    const bar = () => terminal.stdout.screen().split("\n").find(line => line.trimStart().startsWith("Agent "))!;
    const click = async (label: string) => {
      const tab = terminal.find(label)!;
      terminal.click(tab.column, tab.row);
      await sleep(SETTLE_MS);
    };
    await terminal.type("/agent coding-agent (2)");
    await terminal.press("\r");
    first.send("first task");
    second.send("second task");
    await sleep(SETTLE_MS);
    assert.ok(terminal.find("second task"));
    assert.equal(bar().match(/coding-agent/g)?.length, 1);
    assert.match(bar(), /coding-agent \(2\)/);
    await click("planner");
    assert.ok(terminal.find("Message planner"));
    finishFirst();
    await sleep(SETTLE_MS);
    assert.match(bar(), /[◐◓◑◒] coding-agent \(1\)/);
    await click("coding-agent");
    assert.ok(terminal.find("second task"));
    finishSecond();
    await sleep(SETTLE_MS);
    assert.match(bar(), /○ coding-agent/);
    assert.doesNotMatch(bar(), /coding-agent \(/);
  }, [first, planner, second]);
});
