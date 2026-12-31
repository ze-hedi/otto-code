import assert from "node:assert/strict";
import test from "node:test";
import { columnWidths } from "../src/markdown.js";

test("table columns are as wide as their widest cell", () => {
  assert.deepEqual(columnWidths([["Name", "Calls"], ["bash", "1200"], ["read_file", ""]]), [9, 5]);
  assert.deepEqual(columnWidths([["", ""]]), [1, 1]);
});

test("a table too wide for the terminal shrinks its widest columns first", () => {
  const rows = [["Tool", "Calls", "Notes"], ["read", "1200", "x".repeat(80)]];
  assert.deepEqual(columnWidths(rows, 46), [4, 5, 31]);
  assert.deepEqual(columnWidths(rows, 10), [3, 3, 3]);
});
