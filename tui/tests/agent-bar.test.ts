import assert from "node:assert/strict";
import test from "node:test";
import { elapsedLabel, formatElapsed, type AgentTab } from "../src/agent-bar.js";

test("a turn's time reads in seconds, then minutes and seconds", () => {
  assert.equal(formatElapsed(0), "0s");
  assert.equal(formatElapsed(999), "0s");
  assert.equal(formatElapsed(12_400), "12s");
  assert.equal(formatElapsed(60_000), "1m 0s");
  assert.equal(formatElapsed(83_500), "1m 23s");
});

test("the tab shows a running turn's time, and what the last one took once it ends", () => {
  const now = 1_000_000;
  const tab = (extra: Partial<AgentTab>): AgentTab => ({ name: "otto", running: false, model: "m", ...extra });

  assert.equal(elapsedLabel(tab({ running: true, startedAt: now - 4_000 }), now), "4s");
  assert.equal(elapsedLabel(tab({ running: true, startedAt: now - 95_000 }), now), "1m 35s");
  // Finished turns keep their time; a running turn never falls back to the previous one.
  assert.equal(elapsedLabel(tab({ lastTurnMs: 7_000 }), now), "7s");
  assert.equal(elapsedLabel(tab({ running: true, startedAt: now - 1_000, lastTurnMs: 7_000 }), now), "1s");
  // Nothing to show before an agent has run.
  assert.equal(elapsedLabel(tab({}), now), null);
  assert.equal(elapsedLabel(tab({ running: true }), now), null);
});
