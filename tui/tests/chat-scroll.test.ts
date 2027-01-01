import assert from "node:assert/strict";
import test from "node:test";
import { scrollStep, transcriptTop } from "../src/app.js";

// What the transcript does while a turn streams (waitingId is set): a message sent from a
// scrolled-up position brings the view back to the newest output, the view stays there while
// the turn runs, and scrolling works again once it ends.

test("the top row is the newest output while a turn streams, and the user's row otherwise", () => {
  assert.equal(transcriptTop(null, 300, false), 300, "null follows the newest output");
  assert.equal(transcriptTop(120, 300, false), 120, "a scrolled-up row is kept while idle");
  assert.equal(transcriptTop(500, 300, false), 300, "a row past the end is clamped");
  assert.equal(transcriptTop(120, 300, true), 300, "a streaming turn jumps back to the newest output");
  assert.equal(transcriptTop(null, 300, true), 300, "and keeps following it");
});

test("one scroll clamps between the start and the end, and reaching the end follows again", () => {
  assert.equal(scrollStep(null, 300, -3, false), 297, "scrolling up from the end starts the user's own position");
  assert.equal(scrollStep(120, 300, -3, false), 117);
  assert.equal(scrollStep(0, 300, -3, false), 0, "the top of the transcript is a wall");
  assert.equal(scrollStep(297, 300, 3, false), null, "scrolling back to the end follows the output again");
  assert.equal(scrollStep(120, 0, 3, false), null, "a transcript that fits the screen always follows");
});

test("a streaming turn ignores scrolls, and keeps the position for when it ends", () => {
  assert.equal(scrollStep(null, 300, -3, true), null, "the view stays on the newest output");
  assert.equal(scrollStep(120, 300, -3, true), 120, "and a saved row is left alone");
  assert.equal(scrollStep(120, 300, -3, false), 117, "which is where scrolling resumes after the turn");
});
