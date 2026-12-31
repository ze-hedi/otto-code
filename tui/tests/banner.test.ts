import assert from "node:assert/strict";
import test from "node:test";
import { bannerFrame } from "../src/banner.js";

const text = (row: { text: string }[]) => row.map(segment => segment.text).join("");

test("banner frames keep their shape while the comets move", () => {
  const first = bannerFrame(0);
  const later = bannerFrame(40);
  assert.equal(first.length, 8);
  assert.ok(first.every(row => text(row).length === text(first[0]).length));
  assert.notDeepEqual(first, later);
  assert.equal(first.flat().filter(segment => segment.text.includes("●")).length, 2);
});

test("meri is blue and code is gold away from the comets", () => {
  // At tick 0 the comets sit at the top-left and bottom-right corners; row 3 left of centre is dark.
  const row = bannerFrame(0)[3];
  const colorAt = (column: number) => {
    let x = 0;
    for (const segment of row) {
      if (column < x + segment.text.length) return segment.color;
      x += segment.text.length;
    }
  };
  assert.equal(colorAt(3 + 20), "#5b9cf5");
  assert.equal(colorAt(3 + 47), "#dfb65e");
});
