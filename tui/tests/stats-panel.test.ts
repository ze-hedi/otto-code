import assert from "node:assert/strict";
import test from "node:test";
import { barCells, compact, contextCell, layout } from "../src/stats-panel.js";

test("token counts shorten to k, M and B", () => {
  assert.deepEqual([0, 950, 1234, 45210, 3_400_000, 2e9].map(compact), ["0", "950", "1.2k", "45k", "3.4M", "2.0B"]);
});

test("table layout aligns names left, numbers right and dots out zeros", () => {
  assert.deepEqual(layout(["", "Calls", "Error"], [["bash", 9, 0], ["read", 1200, 3]]), [
    ["    ", "Calls", "Error"],
    ["bash", "    9", "    ·"],
    ["read", " 1.2k", "    3"],
  ]);
});

test("context bar fills in proportion and stays inside its width", () => {
  assert.equal(barCells(undefined), 0);
  assert.equal(barCells(50, 24), 12);
  assert.equal(barCells(140, 24), 24);
});

test("subagent context cell marks estimates and unknown limits", () => {
  assert.equal(contextCell({ capacity: 64000, used: 12400, remaining: 51600, utilizationPercent: 19.4, estimated: false }), "12k / 64k 19%");
  assert.equal(contextCell({ capacity: undefined, used: 3100, remaining: undefined, utilizationPercent: undefined, estimated: true }), "~3.1k / ?");
});
