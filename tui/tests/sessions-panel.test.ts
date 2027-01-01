import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import React from "react";
import { renderToString } from "ink";
import { sessionsDir } from "../src/session.js";
import { formatWhen, SessionsPanel, type SessionAgent } from "../src/sessions-panel.js";

const dir = sessionsDir(mkdtempSync(join(tmpdir(), "otto-sessions-panel-")));
mkdirSync(dir, { recursive: true });
const when = new Date(2027, 0, 1, 14, 5);
const save = (agent: string, n: number, prompt: string, edited: Date) => {
  const path = join(dir, `${agent}-0000000${n}-0000-4000-8000-000000000000.jsonl`);
  writeFileSync(path, [{ type: "session", model: "m", system_prompt: "s" }, { type: "root", node_id: "root", parent_id: null },
    { node_id: "u", parent_id: "root", type: "message", role: "user", text: prompt }].map(row => JSON.stringify(row)).join("\n") + "\n");
  utimesSync(path, edited, edited);
  return path;
};
const inChat = save("planner", 1, "Plan the\n/sessions panel", when);
const second = save("planner", 2, "Plan the ask_user tool", new Date(2026, 11, 31, 9, 10));
const render = (agents: SessionAgent[]) => stripVTControlCharacters(renderToString(React.createElement(SessionsPanel,
  { agents, dir, current: 0, onLoad: async () => {}, onClose: () => {} }), { columns: 100 }));

test("dates show in local time to the minute", () => {
  assert.equal(formatWhen(when), "2027-01-01 14:05");
});

test("/sessions first lists the agents with their session count and last edit", () => {
  const panel = render([{ name: "planner", live: [inChat] }, { name: "coding-agent", live: [] }]);
  assert.match(panel, /❯ 1 planner {6} 2 sessions · last edited 2027-01-01 14:05/);
  assert.match(panel, / {2}2 coding-agent {2}no saved sessions/);
  assert.match(panel, /Enter or 1-9 open · Esc close/);
});

test("with one agent it opens on that agent's sessions, the one in chat marked", () => {
  const panel = render([{ name: "planner", live: [inChat] }]);
  assert.match(panel, /Sessions › planner/);
  assert.match(panel, /❯ 2027-01-01 14:05 ● in chat {2}Plan the \/sessions panel/);
  assert.match(panel, / {2}2026-12-31 09:10 {2}Plan the ask_user tool/);
  assert.match(panel, /Enter load session · Esc close/);
  assert.doesNotMatch(panel, /← agents/, "there is no agent list to go back to");
  assert.match(render([{ name: "main", live: [join(dir, "new.jsonl")] }]), /No saved sessions for main yet/);
});

test("every live session of an agent marks its file, so two of its sessions both show as in chat", () => {
  const panel = render([{ name: "planner", live: [inChat, second] }]);
  assert.match(panel, /❯ 2027-01-01 14:05 ● in chat {2}Plan the \/sessions panel/);
  assert.match(panel, / {2}2026-12-31 09:10 ● in chat {2}Plan the ask_user tool/);
});
