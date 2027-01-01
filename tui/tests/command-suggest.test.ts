import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import React from "react";
import { renderToString } from "ink";
import { CommandSuggest } from "../src/command-suggest.js";
import { COMMANDS, type Command } from "../src/commands.js";

const many: Command[] = Array.from({ length: 8 }, (_, index) => (
  { name: `cmd${index + 1}`, description: `does thing ${index + 1}` }
));

/** Raw output: colors survive only where the terminal supports them (chalk level 0 drops them). */
const raw = (props: { matches: Command[]; cursor: number; start: number; size: number }) =>
  renderToString(React.createElement(CommandSuggest, props), { columns: 100 });
const render = (props: { matches: Command[]; cursor: number; start: number; size: number }) =>
  stripVTControlCharacters(raw(props));

test("a row shows the command with its argument hint and its description", () => {
  const dropdown = render({ matches: COMMANDS, cursor: 0, start: 0, size: COMMANDS.length });
  assert.match(dropdown, /\/agent <name> {2,}Switch to another agent/);
  assert.match(dropdown, /\/compact \[instructions\] {2}Compact the conversation now/);
  assert.match(dropdown, /\/stats {2,}Show tokens, tool calls and subagent totals/);
  // Every label is padded to the widest one, so the descriptions line up.
  const starts = COMMANDS.map(command => dropdown.split("\n")
    .find(line => line.includes(command.description))!.indexOf(command.description));
  assert.equal(new Set(starts).size, 1, "every description starts in the same column");
});

test("the pointer sits on the highlighted row only", () => {
  const dropdown = render({ matches: COMMANDS, cursor: 1, start: 0, size: COMMANDS.length });
  const rows = dropdown.split("\n").filter(line => line.includes("/"));
  assert.equal(dropdown.split("❯").length - 1, 1, "one pointer");
  assert.match(rows[1], /❯ \/agents/);
  for (const row of rows.filter(row => !row.includes("❯"))) assert.match(row, /^ {3}\//);
});

test("the footer carries the key hint, and a counter only when the list scrolls", () => {
  const all = render({ matches: COMMANDS, cursor: 0, start: 0, size: COMMANDS.length });
  assert.match(all, /↑↓ choose · Tab complete · Enter run · Esc close/);
  assert.doesNotMatch(all, /\(1\/6\)/, "no counter when every command fits");
});

test("with more matches than rows only the window renders, and the counter shows the position", () => {
  const dropdown = render({ matches: many, cursor: 2, start: 0, size: 6 });
  assert.match(dropdown, /\/cmd1 /);
  assert.match(dropdown, /❯ \/cmd3 /);
  assert.match(dropdown, /\/cmd6 /);
  assert.doesNotMatch(dropdown, /\/cmd7/);
  assert.doesNotMatch(dropdown, /\/cmd8/);
  assert.match(dropdown, /\(3\/8\) · ↑↓ choose/);
  // Scrolled to the end: the first rows drop out, the counter counts absolute positions.
  const scrolled = render({ matches: many, cursor: 7, start: 2, size: 6 });
  assert.doesNotMatch(scrolled, /\/cmd1 /);
  assert.doesNotMatch(scrolled, /\/cmd2 /);
  assert.match(scrolled, /❯ \/cmd8 /);
  assert.match(scrolled, /\(8\/8\) · ↑↓ choose/);
});

test("the highlighted row's raw output differs from the same row unhighlighted", () => {
  const row = (cursor: number) => raw({ matches: COMMANDS, cursor, start: 0, size: COMMANDS.length })
    .split("\n").find(line => stripVTControlCharacters(line).includes("/agents "))!;
  const highlighted = row(1);
  assert.notEqual(highlighted, row(0), "the bytes change with the cursor, pointer included");
  // renderToString drops SGR codes without a terminal; where they survive, the highlight is cyan.
  if (highlighted.includes("\u001b[")) assert.match(highlighted, /\u001b\[36m❯ /);
});
