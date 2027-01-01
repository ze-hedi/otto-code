import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import React from "react";
import { render } from "ink";
import { PromptInput } from "../src/app.js";
import { COMMANDS } from "../src/commands.js";

// Keys as a terminal sends them: Enter is CR, the arrows are CSI sequences, Tab is HT, Ctrl+U is NAK.
const KEY = { up: "\x1b[A", down: "\x1b[B", enter: "\r", tab: "\t", shiftTab: "\x1b[Z", escape: "\x1b", ctrlU: "\x15" };
// Ink holds a lone Esc back for 20 ms (App.js pendingInputFlushDelayMilliseconds) before emitting it.
const ESCAPE_FLUSH_MS = 150;
// Room for ink's render, React's effects and the input parser between keystrokes.
const SETTLE_MS = 20;
const PROMPT = "❯ ";
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * The slice of a TTY stdin that ink uses: it attaches a `'readable'` listener, drains `read()`
 * until empty, asks for raw mode and refs the stream. The test pushes chunks and announces them.
 */
class FakeStdin extends EventEmitter {
  isTTY = true;
  rawMode: boolean | undefined;
  encoding: string | undefined;
  #queue: string[] = [];
  ref() { return this; }
  unref() { return this; }
  setEncoding(encoding: BufferEncoding) { this.encoding = encoding; return this; }
  setRawMode(enable: boolean) { this.rawMode = enable; return this; }
  read() { return this.#queue.shift() ?? null; }
  /** Delivers one chunk the way a terminal does: queue it, then announce it. */
  send(chunk: string) { this.#queue.push(chunk); this.emit("readable"); }
}

/** A TTY stdout that keeps every write, so a test can read the frame ink rendered. */
class FakeStdout extends EventEmitter {
  isTTY = true;
  columns = 100;
  rows = 40;
  writes: string[] = [];
  write(chunk: string, callback?: (error?: Error | null) => void) {
    if (chunk) this.writes.push(chunk);
    if (typeof callback === "function") callback();
    return true;
  }
  /** The last frame written: `debug` makes ink write whole frames instead of diffs. */
  screen() {
    const frame = this.writes.map(write => stripVTControlCharacters(write)).filter(text => text.includes(PROMPT)).at(-1);
    return frame ?? "";
  }
}

/** The dropdown rows on screen, in registry order; a row is recognised by its description. */
const listed = (screen: string) => COMMANDS
  .filter(command => screen.split("\n").some(line => line.includes(command.description)))
  .map(command => command.name);

/** The command the dropdown's ❯ pointer sits on. */
const highlighted = (screen: string) => COMMANDS
  .filter(command => screen.split("\n").some(line => line.includes("❯") && line.includes(command.description)))
  .map(command => command.name);

/** The text in the input row: the ❯ line that does not carry a dropdown description. */
const typed = (screen: string) => (screen.split("\n")
  .filter(line => line.trimStart().startsWith(PROMPT))
  .filter(line => !COMMANDS.some(command => line.includes(command.description)))
  .at(-1) ?? "").replace(/^.*❯ /, "").trimEnd();

type Harness = {
  stdin: FakeStdin;
  submitted: string[];
  suggesting: boolean[];
  screen: () => string;
  /** One keypress: push it, then let ink, React and the parser catch up. */
  press: (keys: string) => Promise<void>;
  /** Text as the user types it, one keypress per character. */
  type: (text: string) => Promise<void>;
};

/** Mounts the real `PromptInput` on a fake terminal and runs `body` against it, then unmounts. */
async function withPrompt(body: (prompt: Harness) => Promise<void>) {
  const stdin = new FakeStdin();
  const stdout = new FakeStdout();
  const submitted: string[] = [];
  const suggesting: boolean[] = [];
  const instance = render(React.createElement(PromptInput, {
    restore: { id: 0, text: "" },
    onSubmit: (message: string) => { submitted.push(message); },
    focus: true,
    placeholder: "Message main…",
    onSuggestingChange: (open: boolean) => { suggesting.push(open); },
  }), {
    stdin: stdin as unknown as NodeJS.ReadableStream,
    stdout: stdout as unknown as NodeJS.WritableStream,
    stderr: { write: () => true } as unknown as NodeJS.WritableStream,
    debug: true,
    exitOnCtrlC: false,
    patchConsole: false,
    interactive: true,
  });
  const press = async (keys: string) => { stdin.send(keys); await sleep(SETTLE_MS); };
  try {
    await sleep(SETTLE_MS);
    await body({ stdin, submitted, suggesting, screen: () => stdout.screen(), press,
      type: async text => { for (const character of text) await press(character); } });
  } finally {
    instance.unmount();
  }
}

test("typing / opens the dropdown with every command and tells the host the list is open", async () => {
  await withPrompt(async prompt => {
    assert.deepEqual(listed(prompt.screen()), [], "no list before the slash");
    assert.equal(prompt.suggesting.at(-1), false, "the host starts with the list closed");
    await prompt.type("/");
    assert.deepEqual(listed(prompt.screen()), COMMANDS.map(command => command.name));
    assert.equal(prompt.suggesting.at(-1), true, "the host was told the list opened");
    assert.match(prompt.screen(), /↑↓ choose · Tab complete · Enter run · Esc close/);
    assert.deepEqual(prompt.submitted, []);
  });
});

test("typing ag next to the slash narrows the list to agent and agents", async () => {
  await withPrompt(async prompt => {
    await prompt.type("/ag");
    assert.deepEqual(listed(prompt.screen()), ["agent", "agents"]);
    assert.deepEqual(highlighted(prompt.screen()), ["agent"], "the first match is highlighted");
    assert.equal(typed(prompt.screen()), "/ag");
    assert.equal(prompt.suggesting.at(-1), true);
  });
});

test("↓ moves the highlight, the list stays open, and Enter runs the canonical /agents", async () => {
  await withPrompt(async prompt => {
    await prompt.type("/ag");
    assert.deepEqual(highlighted(prompt.screen()), ["agent"]);
    await prompt.press(KEY.down);
    assert.deepEqual(listed(prompt.screen()), ["agent", "agents"], "the list is still open after ↓");
    assert.equal(prompt.suggesting.at(-1), true);
    assert.deepEqual(highlighted(prompt.screen()), ["agents"], "↓ moved the pointer");
    assert.deepEqual(prompt.submitted, [], "moving the highlight submits nothing");
    await prompt.press(KEY.enter);
    assert.deepEqual(prompt.submitted, ["/agents"], "the highlighted command, not the raw /ag");
    assert.deepEqual(listed(prompt.screen()), [], "the list closes once the command ran");
  });
});

test("↑ wraps to the last match and shift+Tab steps back through the matches", async () => {
  await withPrompt(async prompt => {
    await prompt.type("/ag");
    await prompt.press(KEY.up);
    assert.deepEqual(highlighted(prompt.screen()), ["agents"], "↑ wraps from the first match to the last");
    await prompt.press(KEY.shiftTab);
    assert.deepEqual(highlighted(prompt.screen()), ["agent"], "shift+Tab steps back up");
    assert.deepEqual(prompt.submitted, [], "neither key submits");
    await prompt.press(KEY.enter);
    assert.deepEqual(prompt.submitted, ["/agent"], "the exact command name, not the raw /ag");
  });
});

test("Enter runs the highlighted command: /sta submits /stats, and an alias submits its canonical name", async () => {
  await withPrompt(async prompt => {
    await prompt.type("/sta");
    assert.deepEqual(listed(prompt.screen()), ["stats"]);
    await prompt.press(KEY.enter);
    assert.deepEqual(prompt.submitted, ["/stats"], "the canonical /stats, not the typed /sta");
    await prompt.type("/qui");
    assert.deepEqual(highlighted(prompt.screen()), ["exit"], "the alias matches exit");
    await prompt.press(KEY.enter);
    assert.deepEqual(prompt.submitted, ["/stats", "/exit"], "the alias runs /exit, not /qui");
  });
});

test("Tab completes the highlighted command into the input without submitting", async () => {
  await withPrompt(async prompt => {
    await prompt.type("/ag");
    await prompt.press(KEY.tab);
    // ink trims trailing whitespace, so the trailing space of "/agent " is proven below:
    // "planner" lands after it, giving "/agent planner" and not "/agentplanner".
    assert.equal(typed(prompt.screen()), "/agent");
    assert.deepEqual(listed(prompt.screen()), [], "completing the name closes the list");
    assert.equal(prompt.suggesting.at(-1), false);
    assert.deepEqual(prompt.submitted, [], "Tab does not submit");
    await prompt.type("planner");
    assert.equal(typed(prompt.screen()), "/agent planner");
    await prompt.press(KEY.enter);
    assert.deepEqual(prompt.submitted, ["/agent planner"]);
  });
});

test("Esc closes the dropdown without submitting and keeps the text", async () => {
  await withPrompt(async prompt => {
    await prompt.type("/ag");
    assert.deepEqual(listed(prompt.screen()), ["agent", "agents"]);
    await prompt.press(KEY.escape);
    await sleep(ESCAPE_FLUSH_MS);
    assert.equal(prompt.suggesting.at(-1), false, "Esc told the host the list closed");
    assert.deepEqual(listed(prompt.screen()), []);
    assert.equal(typed(prompt.screen()), "/ag", "the text stays in the input");
    assert.deepEqual(prompt.submitted, [], "Esc never submits");
  });
});

test("a space ends the command name, so /agent foo keeps the list closed", async () => {
  await withPrompt(async prompt => {
    await prompt.type("/agent");
    assert.deepEqual(listed(prompt.screen()), ["agent", "agents"], "open on the exact command name");
    assert.deepEqual(highlighted(prompt.screen()), ["agent"], "the exact match is highlighted");
    await prompt.press(" ");
    assert.deepEqual(listed(prompt.screen()), [], "the space closes the list");
    assert.equal(prompt.suggesting.at(-1), false);
    await prompt.type("foo");
    assert.deepEqual(listed(prompt.screen()), [], "typing the argument keeps it closed");
    assert.equal(typed(prompt.screen()), "/agent foo");
    assert.equal(prompt.suggesting.at(-1), false);
    assert.deepEqual(prompt.submitted, []);
  });
});

test("Ctrl+U clears the line, with the list open too, and typing starts again from an empty input", async () => {
  await withPrompt(async prompt => {
    await prompt.type("hello world");
    await prompt.press(KEY.ctrlU);
    assert.equal(typed(prompt.screen()), "Message main…", "the placeholder is back: no text, no typed u");
    // Tab remounts the input, which changes the order the key listeners run in.
    await prompt.type("/ag");
    await prompt.press(KEY.tab);
    await prompt.press(KEY.ctrlU);
    assert.equal(typed(prompt.screen()), "Message main…");
    await prompt.type("/ag");
    await prompt.press(KEY.ctrlU);
    assert.deepEqual(listed(prompt.screen()), [], "clearing closes the list");
    assert.equal(prompt.suggesting.at(-1), false);
    await prompt.type("hi");
    await prompt.press(KEY.enter);
    assert.deepEqual(prompt.submitted, ["hi"]);
  });
});
