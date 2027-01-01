import assert from "node:assert/strict";
import test from "node:test";
import { COMMANDS, commandHint, completeCommand, moveHighlight, startingHighlight, suggestCommands } from "../src/commands.js";

const names = (matches: { name: string }[]) => matches.map(command => command.name);

test("the registry has unique names and covers every command the app dispatches", () => {
  const all = names(COMMANDS);
  assert.equal(new Set(all).size, all.length, "no command name is listed twice");
  for (const name of ["agent", "agents", "sessions", "stats", "compact", "exit"]) {
    assert.ok(all.includes(name), `/${name} is in the registry`);
  }
});

test("the hint line lists the registry in order", () => {
  assert.equal(commandHint(), "/agent · /agents · /sessions · /stats · /compact · /exit");
});

test("the dropdown opens on a bare slash with every command", () => {
  const suggestion = suggestCommands("/", 0, false);
  assert.equal(suggestion.open, true);
  assert.equal(suggestion.query, "");
  assert.deepEqual(names(suggestion.matches), ["agent", "agents", "sessions", "stats", "compact", "exit"]);
  assert.equal(suggestion.highlight, 0);
});

test("it filters by prefix, ignoring case", () => {
  assert.deepEqual(names(suggestCommands("/ag", 0, false).matches), ["agent", "agents"]);
  assert.deepEqual(names(suggestCommands("/AG", 0, false).matches), ["agent", "agents"]);
  assert.deepEqual(names(suggestCommands("/st", 0, false).matches), ["stats"]);
  assert.equal(suggestCommands("/AG", 0, false).query, "AG");
});

test("an alias matches too", () => {
  assert.deepEqual(names(suggestCommands("/qui", 0, false).matches), ["exit"]);
  assert.equal(suggestCommands("/QUIT", 0, false).open, true);
});

test("it stays closed for plain text, for an argument, for no match, and once dismissed", () => {
  const shut = suggestCommands("hello", 0, false);
  assert.deepEqual(shut, { open: false, query: "ello", matches: [], highlight: 0 });
  assert.equal(suggestCommands("/agent foo", 0, false).open, false, "whitespace means the name is finished");
  assert.equal(suggestCommands("/zz", 0, false).open, false, "no command starts with zz");
  assert.equal(suggestCommands("/", 0, true).open, false, "Esc keeps it shut until the text changes");
  assert.deepEqual(suggestCommands("/agent foo", 0, false).matches, []);
});

test("the highlight is clamped when the match list shrinks", () => {
  assert.equal(suggestCommands("/ag", 5, false).highlight, 1);
  assert.equal(suggestCommands("/ag", -3, false).highlight, 0);
  // An exact match is not forced here: the caller resets it, so the arrow keys can move away.
  assert.deepEqual(names(suggestCommands("/ag", 1, false).matches), ["agent", "agents"]);
  assert.equal(suggestCommands("/ag", 1, false).highlight, 1);
});

test("a new text starts the highlight on the exact match, else on the first match", () => {
  assert.equal(startingHighlight("/agent"), 0, "agent, not agents");
  assert.equal(startingHighlight("/agents"), 0);
  assert.equal(startingHighlight("/stats"), 0);
  assert.equal(startingHighlight("/quit"), 0, "the alias names the exit command");
  assert.equal(startingHighlight("/"), 0);
  assert.equal(startingHighlight("/zz"), 0);
  assert.equal(startingHighlight("/compact "), 0, "an argument has no exact match");
});

test("the highlight wraps both ways and survives a short or empty list", () => {
  assert.equal(moveHighlight(0, -1, 3), 2);
  assert.equal(moveHighlight(2, 1, 3), 0);
  assert.equal(moveHighlight(1, 1, 3), 2);
  assert.equal(moveHighlight(0, 1, 1), 0);
  assert.equal(moveHighlight(9, 0, 3), 2, "out of range is clamped first");
  assert.equal(moveHighlight(9, 1, 3), 0, "clamped to 2, then wrapped");
  assert.equal(moveHighlight(0, 1, 0), 0);
  assert.equal(moveHighlight(-1, -1, 0), 0);
});

test("completion adds a trailing space only where the command takes an argument", () => {
  const byName = (name: string) => COMMANDS.find(command => command.name === name)!;
  assert.equal(completeCommand(byName("agent")), "/agent ");
  assert.equal(completeCommand(byName("compact")), "/compact ");
  assert.equal(completeCommand(byName("stats")), "/stats");
  assert.equal(completeCommand(byName("exit")), "/exit");
});
